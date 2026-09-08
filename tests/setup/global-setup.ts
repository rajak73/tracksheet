import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { config as loadEnv } from "dotenv";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { sweepFixtures } from "./fixture-sweep";
import { RUN_ID_FILE, newRunId } from "../helpers/fixtures";

const testEnv = loadEnv({ path: ".env.test", quiet: true }).parsed ?? {};
const DATABASE_URL = testEnv.DATABASE_URL;

const PORT = Number(process.env.TEST_PORT ?? 3100);
export const BASE_URL = `http://127.0.0.1:${PORT}`;

let server: ChildProcess | undefined;
/** Set the moment the spawned server dies, so waiting can stop rather than time out. */
let serverDied: string | undefined;
/** The tail of the server's stderr, so a death can say what it said on the way out. */
const serverStderr: string[] = [];

/**
 * Is somebody already listening on this port?
 *
 * ── Why the harness has to ask ────────────────────────────────────────────
 * `waitForServer` probes a URL, and a URL cannot tell you WHOSE server answered.
 * When a previous run left an orphan on this port — which happens whenever a
 * run is killed rather than torn down — `next dev` fails with EADDRINUSE, the
 * probe succeeds against the orphan, and the whole suite runs against a server
 * built from WHATEVER CODE THAT ORPHAN STARTED WITH. Tests then pass or fail
 * for reasons that are not in the working tree, which is close to the worst
 * failure a test harness can have: it is not wrong, it is answering a different
 * question.
 *
 * Observed, not theorised: a run reported thirty-eight failures whose only real
 * cause was a stale server holding the port.
 */
function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", (err: NodeJS.ErrnoException) => resolve(err.code === "EADDRINUSE"));
    probe.once("listening", () => probe.close(() => resolve(false)));
    probe.listen(port, "127.0.0.1");
  });
}

/**
 * The dev lock Next writes, and whether anything still owns it.
 *
 * ── The failure this exists for ───────────────────────────────────────────
 * `next dev` records `{pid, port, hostname, appUrl, startedAt}` in
 * `.next/dev/lock` and refuses to start a second server for the same directory
 * while it is there. A run that is KILLED — which is how a run ends whenever
 * somebody frees the port — leaves the file behind, and the next run's server
 * then exits 0 having printed its refusal on stdout, which this harness
 * discards. The suite reported "the test server exited before it was ready
 * (exit code 0). It printed nothing on stderr", which is true and useless.
 *
 * ── Why the pid, and only the pid, decides ────────────────────────────────
 * A lock whose process is gone is provably an artifact and is removed. A lock
 * whose process is alive belongs to somebody — very possibly a developer's own
 * `npm run dev` — and is never touched, never killed, and never worked around.
 * That case is reported instead, because it is a thing a person has to decide
 * about, not a thing a test harness may decide for them.
 *
 * Only the lock FILE is ever removed. Nothing here deletes `.next`, and nothing
 * here signals a process.
 */
type DevLock = { pid?: number; port?: number; appUrl?: string; startedAt?: number };

const DEV_LOCK = join(process.cwd(), ".next", "dev", "lock");

function readDevLock(): DevLock | null {
  try {
    return JSON.parse(readFileSync(DEV_LOCK, "utf8")) as DevLock;
  } catch {
    return null; // Absent, or unreadable — either way there is nothing to act on.
  }
}

/** Is this pid a live process? EPERM means alive and not ours, which still counts. */
function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Clears a lock left by a dead process, or explains why it cannot.
 *
 * Returns nothing and throws nothing on the ordinary paths: an absent lock and
 * a removed stale lock are both simply "carry on".
 */
function resolveStaleDevLock(): void {
  const lock = readDevLock();
  if (!lock?.pid) return;

  if (!processAlive(lock.pid)) {
    rmSync(DEV_LOCK, { force: true });
    console.log(
      `[test] cleared a stale dev lock left by pid ${lock.pid}` +
        (lock.port ? ` on port ${lock.port}` : ""),
    );
    return;
  }

  /* Alive, so it is somebody's server. Refused loudly rather than worked
     around: starting a second one is what Next itself will not do, and killing
     the first is not this harness's decision to make. */
  throw new Error(
    `A Next dev server is already running for this directory ` +
      `(pid ${lock.pid}${lock.port ? `, port ${lock.port}` : ""}).\n` +
      `Next refuses a second dev server per directory, so the suite cannot ` +
      `start its own.\n` +
      `Stop it first — for example:  kill ${lock.pid}`,
  );
}

async function waitForServer(url: string, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/auth/me`);
      // 401 is the correct unauthenticated answer, so it proves routes are live.
      if (res.status === 401 || res.ok) return;
    } catch {
      /* not up yet */
    }
    // Checked AFTER the probe: a server that answered is ready even if the
    // wrapper process has since gone. Checked at all because a dead child
    // otherwise costs the full timeout and then reports the wrong thing.
    if (serverDied) {
      throw new Error(
        `The test server exited before it was ready (${serverDied}).\n` +
          (serverStderr.length ? serverStderr.join("") : "It printed nothing on stderr."),
      );
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Test server did not become ready at ${url}`);
}

export async function setup() {
  if (!DATABASE_URL) throw new Error("DATABASE_URL missing from .env.test");

  // `migrate deploy` + seed, deliberately NOT `migrate reset`. The seed already
  // truncates every table it owns, so the harness gets a clean database without
  // any destructive CLI command in the loop.
  const childEnv = { ...process.env, TEST_ENV: "1" };

  console.log("[test] applying migrations to the test database…");
  execFileSync("npx", ["prisma", "migrate", "deploy"], { env: childEnv, stdio: "inherit" });

  /* Sweep BEFORE the seed, not after the run. `afterAll` is skipped whenever a
   * run is killed to free the port, which is exactly when leftovers appear, so
   * cleanup that only runs on the tidy path is cleanup that is missing when it
   * matters. The seed clears what the seed owns; this clears what it does not. */
  const swept = await sweepFixtures(DATABASE_URL);
  const sweptTotal = swept.reduce((n, r) => n + r.deleted, 0);
  if (sweptTotal > 0) {
    console.log(
      `[test] pre-run sweep removed ${sweptTotal} leftover row(s): ` +
        swept.map((r) => `${r.table}=${r.deleted}`).join(" "),
    );
  } else {
    console.log("[test] pre-run sweep found nothing to remove");
  }

  /* One id per run, shared by every file through tests/helpers/fixtures.ts, so
   * two runs can never ask the database for the same identity. */
  const runId = newRunId();
  mkdirSync(dirname(RUN_ID_FILE), { recursive: true });
  writeFileSync(RUN_ID_FILE, runId, "utf8");
  console.log(`[test] fixture run id: ${runId}`);

  console.log("[test] seeding the test database…");
  execFileSync("npx", ["prisma", "db", "seed"], { env: childEnv, stdio: "inherit" });

  /* Refuse to share the port. Answering "something is listening" is not the
   * same as "our server is listening" — see `portInUse`. */
  if (await portInUse(PORT)) {
    throw new Error(
      `Port ${PORT} is already in use, so the suite would run against a server ` +
        `this harness did not start — probably an orphan from a killed run.\n` +
        `Clear it first:  lsof -ti:${PORT} | xargs kill -9`,
    );
  }

  /* A lock from a killed run would make the spawn below exit 0 with its
     refusal on stdout, which is discarded — see `resolveStaleDevLock`. */
  resolveStaleDevLock();

  console.log(`[test] starting Next.js on ${BASE_URL}…`);
  server = spawn("npx", ["next", "dev", "--port", String(PORT), "--hostname", "127.0.0.1"], {
    // Explicit DATABASE_URL takes precedence over the .env file Next would load,
    // so the server under test can only ever talk to the throwaway database.
    // The periodic rollup is disabled under test: a timer firing mid-suite
    // would race the explicit rollups the tests trigger, and a wall-clock
    // timer is not something a test should wait on. The function the timer
    // calls (runRollup) is exercised directly through the MANUAL and SEED
    // paths; the timer wiring itself is verified separately against a live
    // server, see README.
    env: {
      ...process.env,
      DATABASE_URL,
      DISABLE_ROLLUP_SCHEDULER: "1",
      // No provider, deliberately. With a real GEMINI_API_KEY in .env the server
      // makes real calls to Google during the suite, and those are neither fast
      // nor reliable: a 503 under load took 35 seconds and a cold call 41, which
      // blocked the server long enough to time out every test in whichever file
      // happened to be running. A test suite must not depend on a third party
      // being up. The AI paths are exercised against a FAKE provider that speaks
      // the real protocol (tests/phase10-gemini, ai-narration-integration,
      // ai-assistant, bulk-import-pdf), and the real provider is verified
      // separately — see `npm run ai:sample`.
      GEMINI_API_KEY: "",
      /* ── The other provider, blocked the same way ────────────────────────
       * Granite became the default summariser after this block was written, and
       * its credential was still reaching the server under test: `next dev`
       * loads `.env` from disk, so every Stage A and Stage B call the suite
       * provoked was a real, billed request to Cloudflare — slow, rate-limited,
       * and dependent on a third party being up, which is the exact reason
       * GEMINI_API_KEY is emptied above.
       *
       * Emptied rather than pointed at a stub: `graniteStructured` checks for
       * the credential before it builds a request, so an empty value fails
       * fast, locally, with no socket opened. A test that reaches the provider
       * now fails loudly instead of quietly costing money. */
      CLOUDFLARE_API_TOKEN: "",
      CLOUDFLARE_ACCOUNT_ID: "",
      /* The insight reconciler is a background timer, like the rollup above.
       * Left on, it wakes twenty seconds into the run and starts repairing the
       * seeded database underneath whatever the tests are asserting — and every
       * repair is a provider call. The function it calls is exercised directly
       * by the reconciler tests instead. */
      DISABLE_INSIGHT_RECONCILER: "1",
      // Every test logs in from 127.0.0.1, so the shared per-IP ceiling has to
      // be raised or the suite throttles itself. The per-account limit stays
      // low enough that one test can trip it with a throwaway address, so the
      // limiter is genuinely exercised rather than switched off.
      RATE_LIMIT_LOGIN_IP: "100000",
      RATE_LIMIT_LOGIN_EMAIL: "50",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });

  /* ── Both pipes MUST be drained, or the server freezes ──────────────────
   * `stdio` above makes stdout and stderr pipes. A pipe has a small kernel
   * buffer — tens of kilobytes — and when it fills, the next `write()` by the
   * child BLOCKS until somebody reads. Nothing here read stdout, so Next's
   * ordinary request logging filled it after roughly six hundred tests' worth
   * of lines and the server stopped dead.
   *
   * It stopped in a way that hid the cause completely. The process was alive,
   * the port still accepted TCP connections, Postgres sat idle with no locks,
   * and CPU was flat zero — every symptom of a server waiting politely for
   * work. A stack sample said otherwise: the main thread was inside
   * `uv__try_write → write()`, reached from an HTTP read callback. The event
   * loop was not idle, it was parked mid-log-line, so no request was ever
   * accepted again and every later test failed on its own 30s timeout.
   *
   * Attaching a listener puts the stream in flowing mode, which is the whole
   * fix: the bytes have somewhere to go. stderr is forwarded because a crash
   * or a stack trace is the reason anyone reads this output. stdout is
   * discarded by default — it is compile and request noise that would bury the
   * reporter — but set TEST_SERVER_LOG=1 to see it when a test fails for
   * reasons the assertion cannot explain.
   *
   * The `?.` are load-bearing in the other direction: if `stdio` is ever
   * changed back to "inherit" these are undefined, and the child then writes
   * to the real terminal, which drains itself. */
  /* A death is reported, not waited out. Without this a server that dies —
   * EADDRINUSE, an out-of-memory kill, a crash on boot — showed up as a
   * three-minute timeout and then as dozens of ECONNREFUSED failures in
   * unrelated files, which says nothing about what went wrong. */
  server.on("exit", (code, signal) => {
    serverDied = signal ? `killed by ${signal}` : `exit code ${code}`;
  });
  server.on("error", (err) => {
    serverDied = `could not be spawned: ${err.message}`;
  });

  server.stderr?.on("data", (d) => {
    process.stderr.write(`[next] ${d}`);
    // Kept so a death has something to show. Bounded: the tail is what matters,
    // and an unbounded buffer would be its own leak.
    serverStderr.push(String(d));
    if (serverStderr.length > 50) serverStderr.shift();
  });
  server.stdout?.on("data", (d) => {
    if (process.env.TEST_SERVER_LOG) process.stdout.write(`[next] ${d}`);
  });

  await waitForServer(BASE_URL);

  /* Readiness proves SOMETHING answered on the port; this proves it is the
     process this harness started. `portInUse` already refuses to share the
     port, so the two together close the "answering a different question" hole
     that once produced thirty-eight failures against an orphaned server. */
  const lock = readDevLock();
  if (lock?.pid && server?.pid && lock.pid !== server.pid) {
    /* Next spawns the server under a wrapper, so the pid in the lock is a
       descendant rather than the one spawned here. A MISMATCHED PORT is the
       thing that would be wrong. */
    if (lock.port && lock.port !== PORT) {
      throw new Error(
        `The dev server that came up is serving port ${lock.port}, not ${PORT}. ` +
          `The suite would be testing a server it did not start.`,
      );
    }
  }

  console.log("[test] server ready");
}

export async function teardown() {
  if (server?.pid) {
    try {
      /* The process GROUP, because `next dev` runs under an npx wrapper and
         killing only the wrapper orphans the server that holds the port. */
      process.kill(-server.pid, "SIGKILL");
    } catch {
      server.kill("SIGKILL");
    }
  }

  /* Killing the server is exactly the case that strands its lock, so the run
     that created it clears it. Without this the NEXT run inherits the problem
     this file now detects — better to detect it and not need to.
     
     ── Why the PORT decides here, and the pid decides at startup ───────────
     A pid check alone loses a race: the lock is written by a descendant of the
     spawned wrapper, and SIGKILL has not necessarily reaped it by the time this
     line runs, so `processAlive` can still answer true for a process that is
     already on its way out. Observed exactly that — a run finished, left a lock
     naming a dead pid, and the next run had to clear it at startup instead.
     
     The port is unambiguous in the other direction: `portInUse` refused to
     start unless PORT was free, so a lock claiming PORT after this run can only
     be this run's. A lock naming any other port belongs to somebody else and is
     left alone, exactly as at startup. */
  const lock = readDevLock();
  const ours = lock?.port === PORT;
  const dead = typeof lock?.pid === "number" && !processAlive(lock.pid);
  if (lock && (ours || dead)) rmSync(DEV_LOCK, { force: true });
}
