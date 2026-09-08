# Deploying to Render

Blueprint: [render.yaml](render.yaml).

## Plan and instance count — read this first

| Setting | Value | Why it matters |
|---|---|---|
| Plan | `starter` or above | **Not free.** Render free web services sleep after inactivity. A sleeping instance stops the rollup timer and clears rate-limit counters on every wake — the exact regression Phase 6.5 exists to prevent. |
| `numInstances` | **1** | Load-bearing, not a cost decision. See below. |
| Region | `oregon` | Any region; keep the database in the same one. |

**Single instance is a correctness requirement today**, for two reasons:

1. **The rollup scheduler is an in-process timer.** Two instances would each
   run it. This is *safe* — the database lease means the second finds the lease
   held and skips — but it is wasted work and doubles the load.
2. **The login rate limiter counts in memory.** Two instances keep separate
   counters, so an attacker would get roughly 2× the intended attempt budget.
   This one is a genuine weakening, not just waste.

**Before raising `numInstances`, move the rate limiter to Redis.** The
scheduler is already multi-instance-safe because of the lease; the rate limiter
is not. `hit()` in [rate-limit.ts](src/server/http/rate-limit.ts) is the only
function that changes.

## Database

Render managed Postgres (`tracksheet-db` in the blueprint), same region as the
web service.

**On the Phase 6.5 pooling bug:** the fix was to stop holding a session-level
advisory lock across the rollup, because under *any* connection pool the lock
and unlock can land on different connections. That fix does not depend on
Render's setup — it removed the assumption entirely rather than tuning around a
particular pool. The lease is claimed inside a single transaction, which is
guaranteed to be one connection wherever it runs.

Render's managed Postgres does not put PgBouncer in front by default, so Prisma
connects directly. If you later add PgBouncer in **transaction** mode, revisit:
prepared statements and session state behave differently there, and
`?pgbouncer=true` must be appended to `DATABASE_URL`.

## Node version and dependency installation

Node is pinned in two places that must agree: `engines` in
[package.json](package.json) states the supported range (`>=20.9.0 <25` — Next
16.3's floor, and the majors the suite is verified on), and `NODE_VERSION` in
[render.yaml](render.yaml) pins the deployed runtime to `24.11.1`, so a redeploy
cannot silently move to a new major.

**The build must install devDependencies, and the blueprint says so explicitly:**

```bash
npm ci --include=dev && npx prisma generate && npm run build
```

`--include=dev` is load-bearing. `NODE_ENV=production` is set on the service, and
npm reads that as `omit=dev` — a plain `npm ci` would skip devDependencies, and
`next build` then fails because PostCSS cannot resolve `@tailwindcss/postcss`.
Verify it yourself with `NODE_ENV=production npm config get omit`, which prints
`dev`.

Two packages are deliberately **not** devDependencies, because an operator needs
them on the host after the build:

| Package | Needed by | Why it is a runtime dependency |
|---|---|---|
| `dotenv` | `npx prisma migrate deploy` | [prisma.config.ts](prisma.config.ts) imports it, and the prisma CLI loads that config on every invocation |
| `tsx` | `npm run admin:create` | the command that creates the first administrator runs a TypeScript file directly |

Build-only tools — `typescript`, `tailwindcss`, `@tailwindcss/postcss`, `eslint`,
`vitest` — stay in devDependencies where they belong.

## Migrations

```
preDeployCommand: npx prisma migrate deploy
```

It runs **before** the new instance serves traffic. Never `migrate dev`, never
`db push`, never `db seed`. `migrate dev` tries to author a migration against
the database it is pointed at; `db push` reshapes the schema without recording
what it did; `db seed` is covered by the prohibition below.

### The `DayExtraction(logDate)` index

This release adds one index. It is built with a plain `CREATE INDEX ... IF NOT
EXISTS`, which takes a lock that blocks writes to that table while it runs.
Measured on a 500,400-row copy (132 MB — roughly eighteen months of production
at a 1,200-instructor roster):

| | Duration | Blocks writes |
|---|---|---|
| `CREATE INDEX` | 2.8 s | yes |
| `CREATE INDEX CONCURRENTLY` | 16.1 s | no |

`CONCURRENTLY` **is** available here — `prisma migrate deploy` does not wrap this
migration in a transaction, verified by running exactly that statement through
it. It is still not what ships. It costs 5.7× longer to save under three seconds
of blocked writes during a pre-deploy step, and a `CONCURRENTLY` build that fails
leaves an INVALID index behind, records the migration as failed, and stops the
deploy until somebody drops the index by hand and runs `prisma migrate resolve`.
Trading a three-second stall for a manual recovery path is the wrong way round.

**If this table is already very large** (several million rows) when you deploy,
build the index by hand first and tell Prisma it is done:

```
CREATE INDEX CONCURRENTLY "DayExtraction_logDate_idx" ON "DayExtraction"("logDate");
npx prisma migrate resolve --applied 20260907120000_day_extraction_log_date_index
```

**Retries are safe either way.** `migrate deploy` skips migrations already
recorded as applied, and the statement itself is `IF NOT EXISTS`, so it succeeds
whether the index is absent, present from a manual build, or present from a
previous attempt whose app deployment then failed. Verified: with the index
already in place, re-applying the migration completed normally.

### There is no reference-data step any more

Earlier versions of this file said `npm run db:reference-data` was **required,
not optional**, and the deploy command ran it after the migration. That was true
while `ActivityType` and `DeliverableType` existed: they were global reference
data that every activity pointed at, and a migrated-but-unprovisioned database
could not record an hour of work.

Both tables were dropped, along with the script that filled them. The npm script
no longer exists, so the old two-part command now fails at the second half —
`npm run db:reference-data` exits 1 with "Missing script", and because the two
halves were joined with `&&` in a `preDeployCommand`, **that failed the whole
deploy** after the migration had already been applied. If you are restoring an
older `render.yaml` from history, this is the line to fix first.

Nothing replaces it. A migrated database is a usable database; the only thing it
still needs is an account to sign in with, which is the next section.

## The first administrator

A freshly migrated database has no accounts, so nobody can sign in — and every
provisioning route requires an authenticated ADMIN. One command closes that gap,
and it is the **only** supported way to create the first production account:

```bash
npm run admin:create -- --email you@org.com --name "Your Name"
```

Run it once, by hand, against the intended production `DATABASE_URL`. It is a
one-time bootstrap operation; everything after it happens through the
application.

What it does:

- **Interactive.** The password is prompted for, never passed as an argument, so
  it does not reach shell history, `ps` output, or CI logs. Echo is suppressed
  while typing, and the value is asked for twice and compared.
- **Minimum 12 characters**, the same floor the provisioning routes enforce.
- **Hashed with the application's existing scrypt implementation** — the same
  `hashPassword` every other account uses. The plaintext is never stored,
  logged, or returned.
- **Deletes nothing.** No code path removes or modifies an existing row.
- **Refuses if the database already has an ADMIN**, so it cannot be used to
  quietly mint a second global account. Create further admins through the
  application.
- **Refuses a duplicate email**, backed by the unique index on `User.email`.
- **Not an HTTP endpoint.** There is no public bootstrap route to defend, and
  the module is imported by nothing the server loads at startup.

It prints the target host and database before prompting — check that line is the
database you meant before typing anything.

## PRISMA SEED MUST NEVER BE RUN AGAINST PRODUCTION

`npx prisma db seed` and `npx prisma migrate reset` are **development and test
commands only**. Neither belongs anywhere near a production database:

- The seed opens with fourteen unconditional `deleteMany()` calls — sessions,
  users, universities, activity logs, deliverables, audit logs, every tenant
  table. There is no `NODE_ENV` guard and no confirmation prompt. Running it
  against production destroys the data.
- It installs a **development credential that is committed to this repository**
  and prints it to stdout. Any account it creates is publicly known.

`npm run db:reset` wraps `prisma migrate reset`, which drops and recreates the
schema. Same rule: local and test databases only.

Use `admin:create` for production. Use the seed for local development, where
losing the data is the point.

## Environment variables

| Variable | Set by | Notes |
|---|---|---|
| `DATABASE_URL` | Blueprint, from the managed database | — |
| `NODE_ENV` | Blueprint (`production`) | Makes session cookies `secure` |
| `SESSION_COOKIE_NAME` | Blueprint | — |
| `SESSION_TTL_HOURS` | Blueprint (`12`) | — |
| `GEMINI_API_KEY` | **Dashboard, `sync: false`** | Never committed. Absent ⇒ deterministic narration |
| `GEMINI_MODEL` | Blueprint | `gemini-2.0-flash` |
| `ROLLUP_INTERVAL_MINUTES` | Blueprint (`60`) | Tunable without a code deploy |
| `ROLLUP_WINDOW_DAYS` | Blueprint (`3`) | Trailing recompute window |
| `RATE_LIMIT_LOGIN_IP` | Optional | Defaults to 30 per 5 min |
| `RATE_LIMIT_LOGIN_EMAIL` | Optional | Defaults to 10 per 5 min |

## Derived insights: providers, limits and the emergency stop

Every worklog insight is produced by a two-stage model call. This section is what
an operator needs to run that, and to stop it.

### Choosing a provider

`SUMMARY_PROVIDER` selects which provider answers Stage A and Stage B. Anything
other than the exact string `gemini` means Workers AI, which is the default and
the configuration this deployment is built around.

| Provider | Variables | Notes |
|---|---|---|
| Workers AI (default) | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | both marked `sync: false` in the blueprint, so they are set in the dashboard and never live in the repository |
| Gemini (optional) | `SUMMARY_PROVIDER=gemini`, `GEMINI_API_KEY` | the same two stages, the same checks, a different provider |

With no credentials configured, insight generation fails cleanly and every other
part of the product carries on. Worklogs still save, coverage is still exact, and
days show Pending.

### Limits and timeouts

| Variable | Default | What it bounds |
|---|---|---|
| `AI_MAX_CONCURRENCY` | 6 | outbound provider requests in flight, **per process**. With `numInstances: 1` this is also the global ceiling; raising the instance count multiplies it. |
| `WORKERS_AI_TIMEOUT_MS` | 30000 | how long one provider request may take before it is abandoned |

### The reconciler

`after()` schedules a day's insight once its save has been answered. That is a
convenience trigger, not delivery: a deploy, a crash or a container being
recycled between the commit and the callback loses it silently, and the symptom
is a day that stays Pending for ever — which is indistinguishable from a day that
is merely waiting.

The reconciler is the safety net. It periodically asks the database which days
have no reading, which failed for a transient reason, and which were generated
under a prompt or model this build no longer uses, and it repairs them through
the same refresh the save path uses.

| Variable | Default | Meaning |
|---|---|---|
| `INSIGHT_RECONCILE_INTERVAL_MINUTES` | 15 | how often a pass runs |
| `INSIGHT_RECONCILE_BATCH` | 25 | days repaired per pass — a backlog is worked off over passes, not in one burst |
| `INSIGHT_RECONCILE_WINDOW_DAYS` | 14 | how far back a pass looks |
| `INSIGHT_RETRY_BACKOFF_MINUTES` | 20 | how long a failed day is left alone before another attempt |
| `DISABLE_INSIGHT_RECONCILER=1` | unset | stops **the periodic scan only**. Save-time generation continues. |

**It needs a long-lived process.** The scheduler is an in-process timer, started
from `instrumentation.ts`. On a platform that suspends or recycles the instance
between requests, the timer does not fire and the safety net is not there. That
is the reason for a always-on instance type, and it is not a performance choice.

### The emergency stop

`DISABLE_AI_INSIGHTS=1` stops every model call in the process: both stages on
every path, the save-time refresh, the reconciler, and the manager assistant.

What keeps working: saving a worklog, worklog coverage, every manager and admin
read, and every insight already stored. Nothing is deleted and nothing is hidden.
A day with no current reading shows Pending.

It is read on every call rather than captured at startup, so it takes effect as
instances restart rather than needing a deploy. Turning it back off resumes
normal service, and the reconciler then finds everything missed while it was on,
because a missing reading is exactly what it looks for. Nothing is replayed by
hand.

`DISABLE_INSIGHT_RECONCILER` is **not** this switch, and was deliberately not
widened into it — the name says what it does, and quietly changing its meaning
would alter the behaviour of every deployment already setting it.

### Observing the pipeline

There is no health endpoint and no System Health page. Both were removed at the
owner's request; what they reported was never a product feature, and a screen
that turns an operational question into a dashboard invites it to be read as a
statement about people.

**Nothing they reported was lost — only the way of looking at it over HTTP.**
The reconciler still runs on its interval and still prioritises missing readings
over retryable failures over stale ones; the provider counters still count; the
concurrency ceiling still holds; the stale-write guard, the per-day lock and the
retry rules are all untouched. The boot log announces the reconciler's cadence,
and each pass that repairs anything says what it repaired.

So the operational questions are answered from the logs and the database rather
than from an endpoint:

- **Is the reconciler running?** The boot line — `[insight] reconciler started:
  every 15 min, 25 days per pass, trailing 14 days` — and the per-pass lines
  that follow it whenever a pass repairs something.
- **Is anything stuck?** Count `WorklogEntry` rows in the trailing window with no
  matching `DayExtraction`. That is the same left join the reconciler itself
  uses to find work.
- **Is the provider failing or refusing?** `DayExtraction.failureKind` —
  `provider` means no answer arrived, `structure` means one did and the checks
  refused it. They mean opposite things and only the first is retried.
- **Which prompt and model is a row keyed on?** `DayExtraction.promptVersion`
  and `modelId`. Two builds disagreeing is the usual explanation for a sudden
  wave of stale rows.

### Rotating the Cloudflare token — manual, always

Rotation is a **manual operator action** and is never automated by this
repository or by any deploy step. Issue a new token in the Cloudflare dashboard,
update `CLOUDFLARE_API_TOKEN` in the Render dashboard, and let the service
restart. The variable is `sync: false` precisely so the value lives in one place
that is not this repository.

If a token has ever been pasted into a chat, a terminal transcript, a log or a
ticket, treat it as disclosed and rotate it — a token's blast radius is the
account, not the app.

## Database connections

The Prisma client is constructed with `new PrismaPg({ connectionString })` and no
pool options, so it takes the node-postgres defaults: **max 10 connections**, a
30-second idle timeout, and no connection-acquisition timeout.

That is left as it is, deliberately, and here is the arithmetic behind that:

- `numInstances: 1`, so 10 connections is the whole application's demand.
- The database is `basic-256mb`, whose connection allowance is comfortably above
  10. There is headroom, not pressure.
- Provider calls happen **outside** transactions. An earlier version held a
  connection across both model stages, so six concurrent generations pinned six
  of the ten connections for the length of a network call; that is fixed, and it
  was the only path that could plausibly exhaust this pool.
- The reconciler repairs days sequentially, so it uses one connection at a time.
- Rollup batches state `maxWait: 10_000`, so under load they wait up to ten
  seconds for a connection instead of the two-second default.

**Acquisition is now bounded.** `DB_CONNECTION_TIMEOUT_MS` (default 10,000)
caps how long a query waits for a free connection. Without it a query arriving
when every connection is busy waits for as long as the pool stays busy —
measured directly: a waiter with no timeout acquired only when capacity was
released 3,007 ms later, and would have waited indefinitely otherwise.

A hanging request is the wrong failure. It holds a socket, a Node handle and a
person's attention, gives health checks nothing to act on, and turns a brief
burst into a queue that outlives it. Ten seconds is above ordinary contention
and below the point where anybody is still waiting for the answer, and the same
probe confirmed a bounded timeout only cuts off waits LONGER than the bound: with
a five-second timeout and capacity freed after one, the query acquired normally.

**`max` was deliberately not raised at the same time.** Ten connections is sized
for one instance on this database plan, and a bigger pool moves a queue from the
application into the database rather than removing it. Measured under 16
concurrent roster requests against the 10-connection pool: all 16 returned 200,
the slowest in 11.3 s, and the next request after them was served in 0.23 s — the
pool queued and recovered, which is what it is supposed to do. Raise `max` only
together with the database's own connection allowance, and change one at a time.

Raise the instance count and this whole section changes: connections multiply by
instance, and the per-process AI ceiling does too.

## Login rate limiting and the trusted-proxy question

Two limiters guard `/api/auth/login`, and they are not equally trustworthy.

**The per-email limiter is sound.** It keys off the submitted address, which the
attacker cannot launder, and caps attempts against any single account
(`RATE_LIMIT_LOGIN_EMAIL`, default 10 per 5 minutes). This is the control that
actually stops password guessing against a known user.

**The per-IP limiter is best-effort.** `clientAddress()` in
[rate-limit.ts](src/server/http/rate-limit.ts) reads the first entry of
`X-Forwarded-For`. Behind a proxy that *overwrites* that header, the first entry
is the real client. Behind one that *appends*, the first entry is whatever the
client sent — so an attacker who rotates the header gets a fresh budget each
request. The code cannot tell the two cases apart, and neither can this
repository: it depends on the platform in front of the app.

Do not treat the per-IP number as a security boundary until you have confirmed,
against the platform actually in use, which end of the chain it controls:

- If the proxy **overwrites** `X-Forwarded-For`, the current code is correct.
- If it **appends**, the trustworthy value is the *last* entry, or a
  platform-specific header, and `clientAddress()` must be changed to read that —
  along with the hop count, since a fixed index is only right for a fixed
  topology.
- Do not "fix" this by guessing. Reading the wrong end either leaves the bypass
  open or collapses every user behind the proxy into one bucket, which locks out
  legitimate traffic.

Until that is confirmed, rely on the per-email limit, and treat the per-IP limit
as noise reduction rather than protection.

## Health check

`GET /api/health` — unauthenticated (Render probes without credentials), and
returns only whether the database is reachable. It runs `SELECT 1` rather than
returning a static `ok`, because a process that is up but cannot reach Postgres
is not healthy. It deliberately discloses no counts or tenant names; a health
endpoint is an unauthenticated surface.


## When requests start hanging

In order. Restarting the service is not step one — it clears the symptom, loses
the evidence, and the queue rebuilds within minutes if the cause is still there.

1. **Is it the connection pool?** `GET /api/health` still answering while roster
   and worklog pages hang points at connection starvation rather than the
   process being down. Look for `timeout exceeded when trying to connect` in the
   logs: that is `DB_CONNECTION_TIMEOUT_MS` doing its job, and it names the pool
   as the constraint rather than leaving you guessing.
2. **Is it a transaction deadline?** Search the logs for `P2028`. That is a
   rollup batch running past `BATCH_TX` (30 s). One or two under load is slow
   work; a steady stream means the database is not keeping up with writes, and
   the rollup is the first thing to pause — see `DISABLE_ROLLUP_SCHEDULER`.
3. **Is the rollup the load?** `GET /api/admin/rollup` shows recent runs and
   their durations. A run that overlaps the next one is a scheduler interval set
   shorter than the work takes.
4. **Is the reconciler backed up?** Count worklogs in the trailing window with
   no reading (the left join above). A number that climbs while the reconciler
   is enabled means it is not keeping pace. It repairs 25 days a pass by
   default; a backlog of thousands takes hours by design, and raising
   `INSIGHT_RECONCILE_BATCH` spends database capacity you may be short of. If
   the provider is the problem, `DISABLE_AI_INSIGHTS=1` stops that work entirely
   without touching anything a person is trying to do.
5. **Is it the database itself?** Connections in use against the plan's
   allowance, CPU, and slow queries. If connections are at the ceiling while the
   app's pool is only ten per instance, something other than this app is holding
   them.

Only then consider restarting, and restart one instance rather than the service:
the in-process schedulers restart with it, and a reconciler that has just been
restarted has lost nothing — it rediscovers its work from the database.

## Recommended CI gate

There is no CI in this repository yet, and this phase deliberately did not add
any. When one is set up, it needs to reproduce the local gate exactly:

- an isolated PostgreSQL service container (the suite migrates and seeds it
  itself; it must not be a shared database)
- `npx prisma migrate deploy` against that database
- `npm test`, `npx tsc --noEmit`, `npm run lint`, `npm run build`
- `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` and `GEMINI_API_KEY` set to
  empty strings, so a run can never reach a paid provider — the suite already
  blanks them for the server it starts, and CI should blank them again at the
  job level so the guarantee does not depend on one file
- `DISABLE_INSIGHT_RECONCILER=1`, so a background timer cannot repair the
  database underneath the assertions

## Post-deploy checklist

Section 4's required test, as concrete steps:

1. Deploy — confirm the build succeeds and `migrate deploy` reports applied migrations.
2. `GET /api/health` returns `{"status":"ok"}`.
3. The boot log shows both schedulers starting — `[metrics] scheduler started`
   and `[insight] reconciler started` — which is what confirms the instance is
   long-lived enough to run them.
4. Create the first administrator, once, against the production database:
   `npm run admin:create -- --email you@org.com --name "Your Name"`.
   Do **not** seed. See the section above.
5. Sign in at `/login` with that account. The dashboards are empty at this
   point, which is correct — a new deployment has no tenants yet, and step 6
   creates the first one.
6. Create a university through `/admin/universities/new`, add a manager, sign in
   as them, add an instructor, and log one activity. No database access needed
   at any point.
7. Wait one `ROLLUP_INTERVAL_MINUTES`, then check `GET /api/admin/rollup`: a run
   with `trigger: "SCHEDULED"` and `status: "COMPLETED"` confirms the timer
   fires in the deployed environment as it does locally.
8. Open a worklog day as a manager and confirm its insight generates: the cell
   moves from Pending to the day's activities, and a `DayExtraction` row appears
   for that instructor and date.
9. Confirm the emergency stop works before you need it: set
   `DISABLE_AI_INSIGHTS=1`, restart, save a worklog, and check that the save
   succeeds and coverage counts it, while no new `DayExtraction` row appears and
   the boot log says `all AI generation disabled via DISABLE_AI_INSIGHTS`. Then
   unset it — the reconciler picks up
   everything that was missed, because a missing reading is exactly what it
   looks for.
