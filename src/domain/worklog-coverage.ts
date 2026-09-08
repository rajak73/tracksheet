/**
 * What a period's worklog coverage amounts to, in one word.
 *
 * ── Why this is its own module ────────────────────────────────────────────
 * The classification used to live beside the cards that render it, in a client
 * component. That was fine while the only thing that classified coverage was
 * the browser. It stopped being fine when the ROSTER FILTER moved to the
 * server: a route deciding "missing" by one rule while a card renders "complete"
 * by another is a screen that argues with itself, and the row would be filtered
 * off a list it visibly belongs on.
 *
 * So the rule lives here — pure, with no database and no React — and both sides
 * import it. `PeriodSummary` re-exports it so the components that already read
 * it need not care where it moved.
 *
 * This is a CLASSIFICATION and not a calculation. Nothing here knows about
 * holidays, leave, working weeks, start dates or future dates: those belong to
 * `readWorklogCoverage`, which remains the single place that decides what was
 * expected of somebody. This only reads the counts that reader produced.
 */

export type Coverage = {
  /** Every filed day in the period, expected or not. */
  loggedDays: number;
  /** Filed days that were expected — the numerator when there is a denominator. */
  coveredDays: number;
  expectedDays: number | null;
  missingDates: string[];
  /** Filed dates nobody expected. Neutral: a Saturday somebody worked. */
  extraSubmittedDates?: string[];
};

/**
 * ── Four states, because three would have to lie ──────────────────────────
 * `UNKNOWN` is a university with no configured working week. It is NOT
 * complete — nothing has been checked — and it is NOT missing, since no date
 * was ever expected. Folding it into either would report a configuration gap as
 * a person's behaviour.
 *
 * `NONE_EXPECTED` is a real period with nothing expected in it yet: a future
 * week, or a week entirely before somebody's record began. Calling that
 * "complete coverage" would congratulate somebody for a week that has not
 * happened, so it is its own answer and appears under neither filter.
 *
 * Derived, never stored. It is a function of two fields that already exist and
 * would only be a second version of them in a column.
 */
export type CoverageState = "UNKNOWN" | "NONE_EXPECTED" | "COMPLETE" | "MISSING";

export function coverageState(coverage: Coverage | null | undefined): CoverageState {
  if (!coverage || coverage.expectedDays === null) return "UNKNOWN";
  if (coverage.expectedDays === 0) return "NONE_EXPECTED";
  return coverage.missingDates.length > 0 ? "MISSING" : "COMPLETE";
}

/**
 * The two states the roster filter offers, and the word each is asked for by.
 *
 * `UNKNOWN` and `NONE_EXPECTED` match NEITHER option, deliberately: a filter
 * called "missing worklogs" that swept up every university without a configured
 * working week would name a configuration gap as a person's failure.
 */
export type CoverageFilter = "all" | "missing" | "complete";

export function matchesCoverageFilter(state: CoverageState, filter: CoverageFilter): boolean {
  if (filter === "all") return true;
  return filter === "missing" ? state === "MISSING" : state === "COMPLETE";
}
