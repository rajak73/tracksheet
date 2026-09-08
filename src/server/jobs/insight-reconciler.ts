/**
 * The safety net under `after()`.
 *
 * ── The gap this closes ───────────────────────────────────────────────────
 * A day's insight is refreshed by `after()`, scheduled once the worklog save
 * has been answered. That is a convenience trigger, not a delivery guarantee:
 * the callback runs in the same process that served the request, so a deploy, a
 * crash, an instance scaling down or a container OOM between the commit and the
 * callback loses it silently. The worklog is safe — it was committed before the
 * response — but nothing would ever look at that day again, because the only
 * thing that ever looked was the save itself.
 *
 * The symptom is not an error anywhere. It is a day that stays Pending for
 * ever, on a screen where Pending is a legitimate state, so nobody can tell the
 * lost work from work that is merely waiting.
 *
 * ── Why a scan, and not a queue ───────────────────────────────────────────
 * The database already knows exactly which days need attention, because
 * "needs attention" is not a flag anybody has to remember to set — it is a
 * worklog whose extraction is absent, stale, or failed. That is a query, and a
 * query cannot be lost the way an in-memory callback can.
 *
 * A durable queue would add a dependency, a second delivery mechanism to
 * operate, and its own class of lost-message bugs, to arrive at the same answer
 * this query already has. So there is no queue: there is a periodic scan, and
 * the source of truth for what needs doing is the work itself.
 *
 * ── One generator, not two ────────────────────────────────────────────────
 * Everything below funnels into `refreshDayInsight` — the same function the
 * save path calls. There is no reconciliation-specific generation, so there is
 * no second implementation to drift. Idempotence, the source-hash currentness
 * check, semantic reuse and the per-day lock all come along unchanged, which is
 * why running this against a healthy database costs nothing.
 *
 * ── Overlapping runs are safe ─────────────────────────────────────────────
 * Deliberately no lease. Two instances scanning at once find the same rows and
 * hand them to `summariseDay`, which is single-flight per day and refuses to
 * write a reading whose source has moved on — so the worst case is a little
 * duplicated discovery, bounded by the batch size, not a corrupted row. A lease
 * would be more machinery for a race that is already closed one level down.
 */
import { prisma } from "@/server/db";
import { refreshDayInsight } from "@/server/insights/refresh";
import { contextHash, canonicalJson, modelId, PROMPT_VERSION_EXTRACT } from "@/server/insights/context";
import { buildCanonicalContexts } from "@/server/insights/context";
import { aiInsightsDisabled } from "@/server/ai/kill-switch";

const INTERVAL_MINUTES = Number(process.env.INSIGHT_RECONCILE_INTERVAL_MINUTES ?? 15);

/**
 * How many days one pass will repair.
 *
 * Bounded so a backlog is worked off over several passes rather than in one
 * burst that becomes the request storm this whole phase exists to prevent. At
 * the default cadence a thousand-day backlog clears in about ten hours without
 * ever putting more than the concurrency ceiling in the air at once.
 */
const BATCH = Number(process.env.INSIGHT_RECONCILE_BATCH ?? 25);

/**
 * How far back a pass looks.
 *
 * Recent work first, and old work not at all: a worklog from four months ago
 * whose insight never generated is not what anybody is waiting for, and
 * scanning all of history every quarter hour to find it would cost far more
 * than the answer is worth. A deliberate backfill is a separate, explicit act.
 */
const WINDOW_DAYS = Number(process.env.INSIGHT_RECONCILE_WINDOW_DAYS ?? 14);

/** Exported so the rotation's fairness can be asserted rather than argued. */
export const reconcileWindowDays = () => WINDOW_DAYS;

/**
 * A failed day is left alone for this long before being tried again.
 *
 * Long enough that a provider having a bad minute is over by the time anything
 * asks it again, and long enough that a persistently failing day costs a few
 * calls an hour rather than a tight loop.
 */
const RETRY_BACKOFF_MINUTES = Number(process.env.INSIGHT_RETRY_BACKOFF_MINUTES ?? 20);

/**
 * Why a day was picked up. Reported, so an operator can tell a backlog being
 * discovered from failures being retried.
 */
export type ReconcileReason = "MISSING" | "STALE" | "RETRY_FAILED";

export type ReconcileResult = {
  scanned: number;
  repaired: Array<{ reason: ReconcileReason; count: number }>;
  durationMs: number;
};

const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d;
};

/**
 * Find the days that need a reading, and give them one.
 *
 * ── What is deliberately NOT eligible ─────────────────────────────────────
 * A READY row whose stored hash equals the hash its current source produces is
 * healthy and is skipped without a single provider call. That is the common
 * case by an enormous margin — a reconciliation scan must never mean "regenerate
 * everything", or a roster of twelve hundred people becomes a bill every
 * quarter of an hour.
 *
 * A day that failed its STRUCTURE checks is also skipped. The model answered
 * and the checks refused what it said about text that has not changed since, so
 * asking again is asking the same question of the same words and paying for the
 * same answer. Those days recover when somebody edits the entry — which changes
 * the hash — or when a prompt version moves.
 */
/**
 * The slice of the window this pass hash-checks for staleness.
 *
 * ── Why a slice, and why the clock chooses it ────────────────────────────
 * Two of the three things a pass looks for can be ASKED FOR directly: a worklog
 * with no reading is a join, and a failed reading worth retrying is a filter.
 * The third cannot. A READY row is stale when the text underneath it has
 * changed, and that is only knowable by rebuilding the day's canonical context
 * and hashing it — so discovering it means reading days rather than selecting
 * them.
 *
 * Reading the WHOLE window every pass is what the old scan tried to do, and its
 * `take: 2_000` is what stopped it: at a thousand instructors, two thousand rows
 * is about the newest two days of a fourteen-day window, ordered newest first.
 * Days three to fourteen were not merely truncated — no pass ever reached them,
 * so a day whose worklog was edited a week ago stayed stale for ever while the
 * scan reported having looked.
 *
 * So each pass hash-checks ONE day of the window, and the day advances with the
 * clock: pass N takes offset N mod WINDOW_DAYS. Every day of the window is
 * therefore visited once per WINDOW_DAYS passes — three and a half hours at the
 * default cadence — and the choice is derived from the wall clock rather than
 * held in memory, so a restart does not send the rotation back to the beginning
 * and strand the far end of the window again.
 *
 * ── Why one day a pass, when a slice is cheap ────────────────────────────
 * Measured at 1,200 instructors: a one-day slice is about 1,100 rows and costs
 * 38ms to rebuild and hash. Scanning several days a pass would be nearly free,
 * and the worst-case discovery time is deliberately left at one rotation
 * anyway, because the number it improves is not a number anybody is waiting on.
 *
 * This scan is a SAFETY NET, not the refresh path. Saving a worklog refreshes
 * that day immediately; this only catches a day whose refresh was lost — a
 * deploy or a crash between the commit and the callback — and whose text has
 * since changed. Three and a half hours to notice one of those is not a
 * user-visible delay, it is the difference between a stale reading being
 * corrected this afternoon or this morning. Shrinking it would trade real
 * database work every quarter of an hour for a smaller number in a document.
 *
 * The coupling is worth knowing when tuning: discovery time is
 * INSIGHT_RECONCILE_WINDOW_DAYS x INSIGHT_RECONCILE_INTERVAL_MINUTES. Widening
 * the window without shortening the interval stretches it proportionally.
 */
export function staleSliceOffset(now: number): number {
  const tick = Math.max(1, INTERVAL_MINUTES) * 60_000;
  /* Floor of a positive quotient, so consecutive passes take consecutive
     offsets and a manual pass lands somewhere valid rather than nowhere. */
  return Math.floor(now / tick) % Math.max(1, WINDOW_DAYS);
}

/** The UTC day `offset` days back, as the half-open range `[start, end)`. */
export function sliceBounds(offset: number): { start: Date; end: Date } {
  const end = daysAgo(offset);
  end.setUTCHours(0, 0, 0, 0);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - 1);
  return { start, end };
}

export async function runInsightReconciliation(limit = BATCH): Promise<ReconcileResult> {
  const started = Date.now();

  /* The emergency stop. Everything below funnels into `refreshDayInsight`,
     which would decline anyway — but a pass that scanned the database four
     times an hour to discover work it is forbidden to do is pure cost, and an
     operator watching `scanned` climb while nothing is repaired would read it
     as the reconciler being broken rather than switched off. */
  if (aiInsightsDisabled()) {
    return { scanned: 0, repaired: [], durationMs: Date.now() - started };
  }
  const since = daysAgo(WINDOW_DAYS);
  const version = PROMPT_VERSION_EXTRACT;
  const model = modelId();
  const retryFloor = new Date(Date.now() - RETRY_BACKOFF_MINUTES * 60_000);

  const confirmed: Array<{ instructorId: string; date: string; reason: ReconcileReason }> = [];
  let scanned = 0;

  /* ── The budget, and what may spend it ───────────────────────────────────
   *
   * Only CONFIRMED work is capped. Capping the scan instead was a real bug: a
   * READY day is a candidate until its hash proves it healthy, so a batch of
   * twenty-five filled with twenty-five healthy days, all of which were then
   * discarded — and a pass with thirty genuinely missing days in front of it
   * repaired none of them while reporting that it had scanned everything.
   *
   * The classes are asked for in priority order and each takes only what the
   * ones before it left, so a pass never reads more than it can act on. */
  const remaining = () => Math.max(0, limit - confirmed.length);

  /* ── 1. MISSING: a worklog with no reading at all ────────────────────────
   *
   * Either `after()` never ran, or it ran and the process died before it
   * finished. Selected rather than scanned: the whole window is eligible, not
   * whichever rows a row cap happened to reach, and the set DRAINS — a day
   * repaired stops being missing — so newest-first starves nobody. */
  if (remaining() > 0) {
    const missing = await prisma.$queryRaw<Array<{ instructor_id: string; log_date: Date }>>`
      SELECT w."instructorId" AS instructor_id, w."logDate" AS log_date
        FROM "WorklogEntry" w
   LEFT JOIN "DayExtraction" d
          ON d."instructorId" = w."instructorId" AND d."logDate" = w."logDate"
       WHERE w."logDate" >= ${since}
         AND d."id" IS NULL
    ORDER BY w."logDate" DESC, w."instructorId" ASC
       LIMIT ${remaining()}
    `;
    scanned += missing.length;
    for (const row of missing) {
      confirmed.push({
        instructorId: row.instructor_id,
        date: row.log_date.toISOString().slice(0, 10),
        reason: "MISSING",
      });
    }
  }

  /* ── 2. RETRY_FAILED: a transient failure worth another try ──────────────
   *
   * Only provider failures. `structure` means the model answered and the checks
   * refused it, so asking again is asking the same question of the same words
   * and paying for the same answer; those recover when somebody edits the entry
   * or when a prompt version moves. */
  if (remaining() > 0) {
    const failed = await prisma.dayExtraction.findMany({
      where: {
        logDate: { gte: since },
        status: "FAILED",
        failureKind: "provider",
        updatedAt: { lt: retryFloor },
      },
      select: { instructorId: true, logDate: true },
      orderBy: [{ logDate: "desc" }, { instructorId: "asc" }],
      take: remaining(),
    });
    scanned += failed.length;
    for (const row of failed) {
      confirmed.push({
        instructorId: row.instructorId,
        date: row.logDate.toISOString().slice(0, 10),
        reason: "RETRY_FAILED",
      });
    }
  }

  /* ── 3a. STALE by version: a reading this build no longer speaks ─────────
   *
   * A prompt or model bump makes every stored row stale at once, and that is
   * knowable without hashing anything: the row records which it was generated
   * under. Asked for directly so a version rollout is worked through from a
   * query rather than discovered a slice at a time. */
  if (remaining() > 0) {
    const outdated = await prisma.dayExtraction.findMany({
      where: {
        logDate: { gte: since },
        status: "READY",
        OR: [{ promptVersion: { not: version } }, { modelId: { not: model } }],
      },
      select: { instructorId: true, logDate: true },
      orderBy: [{ logDate: "desc" }, { instructorId: "asc" }],
      take: remaining(),
    });
    scanned += outdated.length;
    for (const row of outdated) {
      confirmed.push({
        instructorId: row.instructorId,
        date: row.logDate.toISOString().slice(0, 10),
        reason: "STALE",
      });
    }
  }

  /* ── 3b. STALE by content: the text underneath a reading has changed ─────
   *
   * The one class that cannot be selected, so it is read — one day of the
   * window per pass, rotating. See `staleSliceOffset`. */
  if (remaining() > 0) {
    const { start, end } = sliceBounds(staleSliceOffset(Date.now()));

    const slice = await prisma.dayExtraction.findMany({
      where: { logDate: { gte: start, lt: end }, status: "READY" },
      select: { instructorId: true, logDate: true, sourceHash: true },
      orderBy: [{ instructorId: "asc" }],
    });
    scanned += slice.length;

    if (slice.length > 0) {
      const date = start.toISOString().slice(0, 10);
      /* The canonical context for every row in the slice at once, so
         currentness is decided without a hash query per day. The same builder
         the readers use, so "stale" here means what it means everywhere. */
      const contexts = await buildCanonicalContexts({
        instructorIds: [...new Set(slice.map((r) => r.instructorId))],
        periodStart: date,
        periodEnd: date,
      });

      for (const row of slice) {
        if (remaining() === 0) break;
        const day = contexts.get(row.instructorId)?.days.find((d) => d.log_date === date);
        if (!day) continue;
        /* Hashed over the DAY alone, exactly as the day path hashes it. A hash
           over a whole window would match nothing and mark everything stale. */
        const expected = contextHash(
          canonicalJson({ period_start: date, period_end: date, days: [day] }),
          version,
          model,
        );
        if (row.sourceHash !== expected) {
          confirmed.push({ instructorId: row.instructorId, date, reason: "STALE" });
        }
      }
    }
  }

  if (confirmed.length === 0) {
    return { scanned, repaired: [], durationMs: Date.now() - started };
  }

  /* ── Priority ─────────────────────────────────────────────────────────
   * Days with no reading at all first — those are the lost ones, and somebody
   * is looking at a Pending cell for each. Then transient failures worth
   * another try. Stale-but-READY last: a day showing an older reading of work
   * that has since changed is wrong, but it is showing something, which is a
   * better place to be than showing nothing.
   *
   * Each group arrives newest-first from its own query, so the result is
   * deterministic and a batch boundary falls in the same place on every pass. */
  const rank: Record<ReconcileReason, number> = { MISSING: 0, RETRY_FAILED: 1, STALE: 2 };
  const work = confirmed.sort((a, b) => rank[a.reason] - rank[b.reason]).slice(0, limit);

  /* Sequential. The provider ceiling already bounds what leaves the process,
     but a reconciliation pass is background work with nobody waiting on it, and
     letting it queue behind itself keeps the whole ceiling available to the
     instructors who are actually saving worklogs right now. */
  const tally = new Map<ReconcileReason, number>();
  for (const item of work) {
    /* Only a retry says so. A MISSING or STALE day has no stored answer to
       short-circuit on, and telling every refresh to override failures would
       make a broken provider be asked again by every pass. */
    await refreshDayInsight(item.instructorId, item.date, {
      retryFailed: item.reason === "RETRY_FAILED",
    });
    tally.set(item.reason, (tally.get(item.reason) ?? 0) + 1);
  }

  return {
    scanned,
    repaired: [...tally].map(([reason, count]) => ({ reason, count })),
    durationMs: Date.now() - started,
  };
}

let timer: NodeJS.Timeout | undefined;

/**
 * Starts the periodic reconciliation.
 *
 * Idempotent, because Next may evaluate a module more than once in development
 * and two timers would double every scan.
 */
export function startInsightReconciler(): void {
  if (timer) return;
  if (process.env.DISABLE_INSIGHT_RECONCILER === "1") {
    console.log("[insight] reconciler disabled via DISABLE_INSIGHT_RECONCILER");
    return;
  }
  /* Said once, at startup, so an operator reading the boot log can see which
     of the two switches is on. The pass itself checks again on every tick, so
     the stop can be lifted without a restart. */
  if (aiInsightsDisabled()) {
    console.log("[insight] all AI generation disabled via DISABLE_AI_INSIGHTS");
  }

  const tick = async () => {
    try {
      const result = await runInsightReconciliation();
      /* Silent when there was nothing to do, which is the healthy case and the
         overwhelmingly common one. A line every quarter hour saying "0" trains
         people to stop reading the log it is printed in. */
      if (result.repaired.length > 0) {
        const detail = result.repaired.map((r) => `${r.reason.toLowerCase()}=${r.count}`).join(" ");
        console.log(
          `[insight] reconciled ${detail} from ${result.scanned} recent days in ${result.durationMs}ms`,
        );
      }
    } catch (error) {
      /* Never let one bad pass kill the timer: the next one retries, and a
         reconciler that stops is exactly the failure it exists to prevent. */
      console.error("[insight] reconciliation pass failed", error);
    }
  };

  console.log(
    `[insight] reconciler started: every ${INTERVAL_MINUTES} min, ` +
      `${BATCH} days per pass, trailing ${WINDOW_DAYS} days`,
  );

  /* A little after boot, and after the metrics scheduler's own first tick, so a
     restart repairs anything the previous process lost without waiting a full
     interval — and without the two jobs' first runs landing together. */
  setTimeout(() => void tick(), 20_000).unref?.();
  timer = setInterval(() => void tick(), INTERVAL_MINUTES * 60_000);
  timer.unref?.();
}

/* `reconcilerSettings()` lived here to feed the System Health endpoint, which
   has been removed at the owner's request. It reported the cadence and nothing
   else — no behaviour hung off it — so it goes with its only reader rather than
   staying as an export nobody calls.

   The reconciler ITSELF is untouched: it still starts from `instrumentation`,
   still runs on the same interval, still prioritises MISSING over RETRY_FAILED
   over STALE, and still announces its cadence on the boot line above. What was
   removed was a way to look at it over HTTP, not the thing being looked at. */
