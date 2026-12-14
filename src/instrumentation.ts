/**
 * Next.js runs `register()` once when the server process starts. This is where
 * the metric rollup scheduler is attached, so summary tables stay current
 * without anyone triggering them by hand.
 *
 * Guarded to the Node.js runtime: the edge runtime has no timers of this kind
 * and no database connection.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  /* Fail fast on a mistyped numeric setting (e.g. SESSION_TTL_HOURS=12h).
     Without this the bad value only surfaced as a 500 on the first request
     that read it. */
  const { assertNumericEnv } = await import("@/server/env");
  assertNumericEnv();

  const { startMetricsScheduler } = await import("@/server/jobs/metrics-scheduler");
  startMetricsScheduler();

  /* The safety net under `after()`. A worklog save schedules its own insight
     refresh, but that callback lives in the process that served the request, so
     a deploy or a crash between the commit and the callback loses it — and the
     day then stays Pending for ever, because the only thing that ever looked at
     it was the save. This scans for those days and repairs them. */
  const { startInsightReconciler } = await import("@/server/jobs/insight-reconciler");
  startInsightReconciler();
}
