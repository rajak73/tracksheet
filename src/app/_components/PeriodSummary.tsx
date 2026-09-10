"use client";

/**
 * A week or a month, read as a period rather than as a stack of days.
 *
 * ── What this replaces ────────────────────────────────────────────────────
 * Weekly was the Day table with seven days pushed into one row: seven raw
 * deliverables in one cell, seven quantity strings in the next, seven hour
 * figures in the third, and the remarks beside them. Every column answered
 * "what exactly happened", seven times over, which is the DAY's question asked
 * in a place where nobody is asking it. A reader wanting to know where the week
 * went had to read forty raw lines and add them up themselves.
 *
 * The three scopes now answer three different questions, and the amount of raw
 * detail falls as the period grows:
 *
 *   DAY     what exactly happened      — raw deliverable, quantity, remarks
 *   WEEK    where did the time go      — activity, topics, time
 *   MONTH   what were the work areas   — work area, main topics, time
 *
 * ── Nothing here decides anything ─────────────────────────────────────────
 * Every figure and every word comes from the canonical insight the server
 * already stored. The action, the subject and the topics arrive as separate
 * fields — they are stored apart precisely so a period can be grouped by
 * arithmetic — so splitting them across two columns is presentation of what is
 * already there, not a second opinion about it. No total is computed here, no
 * topic is inferred, and no activity is invented.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiGet } from "@/app/_lib/api";
import { enqueueInsightFetch } from "@/app/_lib/insight-queue";
import type { InsightItem, ServedPeriod } from "@/app/_components/DayInsightCell";
import { coverageState, type Coverage, type CoverageState } from "@/domain/worklog-coverage";
import { CoverageRing } from "@/app/_components/CoverageRing";
import {
  IconActivity,
  IconAnalytics,
  IconCalendar,
  IconClock,
  IconInsight,
  IconLearning,
  IconOverview,
  IconReport,
  IconUsers,
} from "@/app/_components/icons";
import { HeroIllustration } from "@/app/_components/HeroIllustration";

/**
 * `2 hr`, `45 min`, `1 hr 30 min` — every duration an insight reports.
 *
 * ── One formatter, everywhere an insight prints a time ────────────────────
 * The raw Working Hours column keeps its own `02h 00m`, which is right for a
 * column read straight down and totalled. But an insight line is read as a
 * sentence — "Teaching DSA - 18 hr" — and `18h 00m` inside a sentence reads as
 * a spreadsheet leaking into prose. What must not happen is both forms inside
 * the same summary, which is what a second copy of this function would produce
 * the first time somebody rounded differently.
 *
 * Zero returns an empty string, and that is a meaning rather than a gap: an
 * activity with no duration of its own shares one reported figure with others,
 * and printing `0 min` beside it would state that it took no time.
 */
export function formatInsightDuration(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  if (total === 0) return "";
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`;
}

/* Worklog coverage, as the server computes it — see `server/worklog/coverage`.
 * `expectedDays` is null when the university has not configured a working week,
 * and null must survive all the way to the screen: the denominator is dropped
 * rather than replaced with the number of days in the period.
 *
 * The type and its classification live in `@/domain/worklog-coverage` and are
 * re-exported here, so every existing reader of this module is unaffected by
 * where they moved. They moved when the roster filter moved to the server: one
 * rule, imported by the route that filters and by the cards that render, rather
 * than two that can disagree about the same person. */
export type { Coverage, CoverageState };
export { coverageState };

/**
 * `4 / 5`, or a bare count when nothing authoritative says what to divide by.
 *
 * ── What the numerator is, and why the label had to change ────────────────
 * It is expected dates that have a worklog — NOT filed days. Somebody working
 * Monday to Friday who also filed the Saturday has six filed days and five
 * expected ones, and the honest pair is `4 / 5` with a missing Wednesday, not
 * `6 / 5`. But under the old heading "Logged Days" that reads as a
 * contradiction: they logged six days and the card says four.
 *
 * So the metric says what it actually measures. "Worklog Coverage" is a claim
 * about expected submissions and nothing else — not attendance, not compliance,
 * not a score — and the six filed days are reported separately underneath.
 *
 * Deliberately not a percentage. Two counts side by side assert nothing about
 * whether the gap between them is acceptable; that judgement belongs to whoever
 * reads it, not to a figure on a card.
 */
export function coverageLabel(coverage: Coverage | null, fallbackLogged: number): string {
  if (!coverage) return String(fallbackLogged);
  return coverage.expectedDays === null
    ? String(coverage.loggedDays)
    : `${coverage.coveredDays} / ${coverage.expectedDays}`;
}

/** What the metric is called, which depends on whether it is a ratio. */
export const coverageMetricLabel = (coverage: Coverage | null) =>
  !coverage || coverage.expectedDays === null ? "Submitted Days" : "Worklog Coverage";

/** One row of the period table: what the work was, what it covered, how long. */
export type SummaryLine = {
  /** The activity or work area — the heading half of the canonical label. */
  head: string;
  /** What it covered. Empty when the head already names it. */
  context: string[];
  minutes: number;
};

/**
 * The canonical item, split into the two columns a period reads in.
 *
 * ── Why this is a split and not a decision ────────────────────────────────
 * `aggregatePeriod` writes the label by joining the action, the subject and the
 * topics — "Teaching DSA: Binary Search, Binary Tree and Hashing" — and stores
 * all three separately beside it. Reading them back apart is undoing a join,
 * not making a judgement: every string below was written by the aggregation and
 * none is derived here.
 *
 * When there is no subject the topics ARE the label — "Teaching Sets", "Doubt
 * Binary Search" — so the context column stays empty rather than repeating in
 * the second column what the first column just said.
 *
 * A week keeps the subtopics, because a week is where "OOP, Inheritance,
 * Polymorphism" is still worth reading. A month keeps the topics alone, which
 * is the compression the aggregation already applies; nothing is dropped here
 * that the month did not already mean to drop.
 */
export function summaryLines(items: InsightItem[], level: "WEEK" | "MONTH"): SummaryLine[] {
  return items.map((item) => {
    const action = item.action?.trim();
    const subject = item.subject?.trim();
    const topics = item.topics ?? [];
    const subtopics = item.subtopics ?? [];

    if (action && subject) {
      return {
        head: `${action} ${subject}`,
        context: level === "WEEK" ? [...topics, ...subtopics] : topics,
        minutes: item.durationMinutes,
      };
    }
    return { head: item.activity, context: [], minutes: item.durationMinutes };
  });
}

/** `2026-09-03` → `03 Sep`. Read as a list, so the year is noise. */
function shortDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  const month = new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1)).toLocaleString("en-GB", {
    month: "short",
    timeZone: "UTC",
  });
  return `${String(d).padStart(2, "0")} ${month}`;
}

/* ── The pieces ─────────────────────────────────────────────────────────── */

/** One metric beside the period's title. Figures only — never a count of rows. */
/* `Metric` is gone: the period's figures use `StatTile`, the product's one
   metric card, rather than a second card of this file's own. */

/**
 * The activity table: what the work was, what it covered, how long it took.
 *
 * Long labels wrap rather than truncate. A semantic phrase is the one thing on
 * this screen a person cannot reconstruct from anything else, so cutting it off
 * to protect a column would hide the answer to keep the shape — and the phrase
 * itself is never edited to fit, which is the rule this obeys from the other
 * side.
 */
function SummaryTable({ lines, level }: { lines: SummaryLine[]; level: "WEEK" | "MONTH" }) {
  const [showRest, setShowRest] = useState(false);

  /* ── A month leads with the work that has time behind it ────────────────
   *
   * The aggregation returns every activity the month named, heaviest first,
   * and a busy month names twenty. A week of twenty lines is still a week; a
   * MONTH of twenty is the spreadsheet the period views exist to stop being,
   * and the question a month answers — what were the main work areas — is not
   * answered by a list nobody reaches the end of.
   *
   * The lines held back are exactly those with no duration of their own: work
   * that came from a raw line reporting one combined figure. Their time is
   * already accounted for, under the combined-duration line below the table, so
   * nothing is hidden by holding them back and nothing is double counted by
   * showing them. The count names them and one click opens them.
   *
   * A week keeps all of its lines. A week is the medium-detail scope, and
   * hiding work from it would make it a second month. */
  const timed = lines.filter((l) => l.minutes > 0);
  const untimed = lines.filter((l) => l.minutes === 0);
  const collapse = level === "MONTH" && timed.length > 0 && untimed.length > 0;
  const shown = collapse && !showRest ? timed : lines;

  return (
    <div className="overflow-x-auto">
      {/* 30rem, not 34: this table also renders in the instructor detail
          page's left column, and 34rem overflowed it — the Time column was
          clipped by the card edge with the scroll it fell back to invisible. */}
      <table className="w-full min-w-[30rem] border-collapse text-sm">
        <thead>
          {/* The product's one table-header treatment: the pale blue ground
              and the blue label, exactly as `THead` draws it. This header used
              to be grey on white — the only table in the product whose head did
              not read as a head. */}
          <tr className="border-b border-line">
            <th
              scope="col"
              className="w-[38%] bg-ref-thead px-5 py-3.5 text-left text-[0.85rem] font-semibold text-ref-ink-2"
            >
              {level === "MONTH" ? "Work Area" : "Activity"}
            </th>
            <th
              scope="col"
              className="bg-ref-thead px-5 py-3.5 text-left text-[0.85rem] font-semibold text-ref-ink-2"
            >
              {level === "MONTH" ? "Main Topics" : "Topics / Context"}
            </th>
            <th
              scope="col"
              className="w-[7rem] bg-ref-thead px-5 py-3.5 text-right text-[0.85rem] font-semibold text-ref-ink-2"
            >
              Time
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((line, i) => {
            const time = formatInsightDuration(line.minutes);
            return (
              <tr key={`${line.head}-${i}`} className="border-b border-ref-line last:border-b-0">
                {/* A pastel chip beside each activity, cycling the reference's
                    own order — the renders never repeat one colour twice in a
                    row down these tables. */}
                <td className="px-5 py-3.5 align-middle font-semibold leading-snug text-ref-ink">
                  <span className="flex items-center gap-3">
                    <span
                      aria-hidden
                      className={`grid size-9 shrink-0 place-items-center rounded-ref-control ${ROW_CHIP[i % ROW_CHIP.length]}`}
                    >
                      {(() => {
                        const Glyph = ROW_ICON[i % ROW_ICON.length];
                        return <Glyph size={16} />;
                      })()}
                    </span>
                    {line.head}
                  </span>
                </td>
                <td className="px-5 py-3.5 align-middle leading-snug text-ref-ink-2">
                  {line.context.length > 0 ? (
                    line.context.join(", ")
                  ) : (
                    <span className="text-subtle">&mdash;</span>
                  )}
                </td>
                {/* A line with no figure of its own says so, rather than
                    printing a zero the record never stated. Its time is in the
                    combined-duration line under the table. */}
                <td className="tabular px-5 py-3.5 text-right align-middle font-bold text-ref-ink">
                  {time || <span className="font-normal text-ref-ink-3">&mdash;</span>}
                </td>
              </tr>
            );
          })}
          {collapse ? (
            <tr>
              <td colSpan={3} className="px-3 py-2">
                <button
                  type="button"
                  onClick={() => setShowRest((was) => !was)}
                  aria-expanded={showRest}
                  className="text-xs text-primary-text underline underline-offset-2 hover:no-underline"
                >
                  {showRest
                    ? "Show main work areas only"
                    : `Show ${untimed.length} more with no separate duration`}
                </button>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}

/**
 * The period's two figures, as the product's metric card.
 *
 * ── One pair, wherever a period states its headline numbers ───────────────
 * They were a pair of small bordered chips of this file's own design. They are
 * now `StatTile`, the one metric card the rest of the product uses — same icon
 * chip, same label size, same figure weight — so a week card and a dashboard
 * tile no longer state the same kind of thing two different ways.
 *
 * Lifted out of `PeriodSummary` so the instructor detail screen can place them
 * where its reference puts them, above the Day/Week/Month tabs, WITHOUT owning
 * a second copy. Two copies is how a header saying "38 hr" ends up over a card
 * saying "36 hr".
 *
 * The coverage tile carries the ring, and the ring carries the percentage —
 * beside the two counts, never instead of them. "80%" cannot tell you whether
 * that is four days of five or forty of fifty.
 */
export function PeriodMetrics({
  recordedMinutes,
  coverage,
  daysLogged,
  caption,
}: {
  recordedMinutes: number;
  coverage: Coverage | null;
  /** The fallback numerator when no schedule says what to divide by. */
  daysLogged: number;
  /** The reference's supporting line under the figure. Factual, never praise. */
  caption?: string;
}) {
  const expected = coverage?.expectedDays ?? null;
  const pct =
    expected !== null && expected > 0
      ? Math.round(((coverage?.coveredDays ?? 0) / expected) * 100)
      : null;

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {/* ── Total Working Hours ──────────────────────────────────────────
          The reference gives these two cards a soft wave rising from the
          right — decoration only, drawn behind the figures at very low
          opacity so it never competes with them. */}
      <div className="relative overflow-hidden rounded-ref-card border border-ref-line bg-ref-surface px-6 py-6 shadow-ref">
        <WaveDecoration />
        <div className="relative flex items-center gap-4">
          <span
            aria-hidden
            className="grid size-[3.6rem] shrink-0 place-items-center rounded-full bg-ref-primary-soft text-ref-primary"
          >
            <IconClock size={24} />
          </span>
          <div className="min-w-0">
            <p className="text-[0.95rem] font-medium text-ref-ink-2">Total Working Hours</p>
            <p className="tabular mt-0.5 text-[1.6rem] font-extrabold leading-tight tracking-tight text-ref-ink 2xl:text-[1.9rem]">
              {formatInsightDuration(recordedMinutes) || "0 hr"}
            </p>
            {caption ? <p className="text-[0.83rem] text-ref-ink-3">{caption}</p> : null}
          </div>
        </div>
      </div>

      {/* ── Worklog Coverage ─────────────────────────────────────────────
          Two counts and a ring. The percentage badge appears only when there
          IS a denominator — a university with no configured working week has
          nothing to be a percentage of, and inventing one would state that
          something was expected when nobody has said so. */}
      <div className="relative overflow-hidden rounded-ref-card border border-ref-line bg-ref-surface px-6 py-6 shadow-ref">
        <WaveDecoration />
        <div className="relative flex items-center gap-4">
          <CoverageRing coverage={coverage} size={58} showPercent={false} />
          <div className="min-w-0 flex-1">
            <p className="text-[0.95rem] font-medium text-ref-ink-2">
              {coverageMetricLabel(coverage)}
            </p>
            <p className="tabular mt-0.5 text-[1.6rem] font-extrabold leading-tight tracking-tight text-ref-ink 2xl:text-[1.9rem]">
              {coverageLabel(coverage, daysLogged)}
            </p>
            <p className="text-[0.83rem] text-ref-ink-3">
              {expected === null
                ? "No working week configured for this university."
                : `You logged activity on ${coverage?.coveredDays ?? 0} of ${expected} working days.`}
            </p>
          </div>
          {pct !== null ? (
            <span className="tabular shrink-0 self-start rounded-full bg-ref-success-soft px-3 py-1 text-[0.82rem] font-bold text-ref-success">
              {pct}%
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The reference's soft rising wave, behind a period's headline figures. */
function WaveDecoration() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 320 120"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-y-0 right-0 h-full w-1/2 text-ref-primary"
    >
      <path d="M0 96c60 0 96-22 140-46S240 8 320 4v116H0Z" fill="currentColor" opacity="0.05" />
      <path d="M0 108c70 0 104-18 150-38S248 30 320 26v94H0Z" fill="currentColor" opacity="0.05" />
    </svg>
  );
}

/**
 * One period's insight and coverage, loaded once.
 *
 * ── Why this is a hook and not two copies ─────────────────────────────────
 * Two things now present the same period: the full card, and the row in the
 * multi-period table. They show different amounts of it, but they must never
 * show DIFFERENT amounts — a row saying "38 hr" above a card saying "36 hr" is
 * the failure this file's comments keep warning about, and the way it arrives
 * is a second copy of the fetch that drifts from the first.
 *
 * So the loading lives here, once, and both presentations read what it returns.
 * The row hands its loaded insight and coverage straight to the card when the
 * period is expanded, so opening a row costs no request at all.
 */
function usePeriodData({
  instructorId,
  level,
  from,
  to,
  canGenerate,
  served,
  givenCoverage,
}: {
  instructorId: string | null;
  level: "WEEK" | "MONTH";
  from: string;
  to: string;
  canGenerate: boolean;
  served: ServedPeriod | null;
  givenCoverage: Coverage | null | undefined;
}) {
  const [data, setData] = useState<ServedPeriod | null>(served);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(false);

  /* ── `served` may arrive after the first render ─────────────────────────
   * A `useState` initialiser runs once, and the roster renders as soon as its
   * worklog query resolves — the insight query lands a moment later. Seeding
   * state from the prop and never syncing it is what left a manager's cell on
   * "Pending" over a row the database had marked READY, and it was intermittent
   * because it depended on which query won the race. */
  useEffect(() => {
    /* As in `DayInsightCell`: the same state is also written by this
       component's own fetch, so it cannot be derived from the prop during
       render without throwing that away. */
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (served) setData(served);
  }, [served]);

  const url = `/api/instructors/${instructorId}/insight?scope=${level}&from=${from}&to=${to}`;

  const load = useCallback(async () => {
    if (!instructorId) return;
    setBusy(true);
    try {
      setData(await apiGet<ServedPeriod>(url, "Could not read this period."));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not read this period.");
    } finally {
      setBusy(false);
    }
  }, [instructorId, url]);

  useEffect(() => {
    if (!canGenerate || !instructorId || asked.current || data) return;
    asked.current = true;
    enqueueInsightFetch(load);
  }, [canGenerate, instructorId, data, load]);

  /* ── Coverage, which is not an insight ──────────────────────────────────
   * Its own request, deliberately: coverage is arithmetic over the record and
   * the calendar, it costs no model call, and it must be right even when the
   * insight is pending or failed. Folding it into the insight payload would
   * make a submitted week look empty during a provider outage, which is the
   * one thing this number must never do. */
  const [ownCoverage, setOwnCoverage] = useState<Coverage | null>(null);
  /* ── Guarded by the RANGE, not by a bare flag ──────────────────────────
   * A `useRef(false)` set once never resets, so a card whose period changed
   * would keep showing the previous period's coverage — the same shape of bug
   * as the manager cell that sat on a stale `served`. Remembering WHICH range
   * was asked for makes the guard follow the props instead of outliving them. */
  const askedCoverage = useRef<string | null>(null);
  useEffect(() => {
    const range = `${from}\u0000${to}\u0000${instructorId ?? ""}`;
    if (givenCoverage !== undefined || !instructorId || askedCoverage.current === range) return;
    askedCoverage.current = range;
    void (async () => {
      try {
        const res = await apiGet<{ coverage: Record<string, Coverage> }>(
          `/api/worklog/coverage?from=${from}&to=${to}`,
          "Could not read coverage.",
        );
        /* Only if this is still the range being shown: a fast period change
           can land an older reply after a newer one. */
        if (askedCoverage.current === range) setOwnCoverage(res.coverage[instructorId] ?? null);
      } catch {
        /* Coverage is a secondary metric. Losing it drops the denominator and
           leaves the logged count, which is what the card showed before this
           existed — never an error over the work summary. */
      }
    })();
  }, [givenCoverage, instructorId, from, to]);

  const coverage = givenCoverage !== undefined ? givenCoverage : ownCoverage;

  return { data, coverage, busy, error, load };
}

/**
 * The period, summarised.
 *
 * `served` is what the server already sent with the row; the component fetches
 * for itself only when nothing was handed down AND the viewer is allowed to
 * generate. A manager's roster passes `canGenerate={false}`, so opening a sheet
 * of forty people costs forty reads and no model call.
 */
export function PeriodSummary({
  instructorId,
  level,
  from,
  to,
  canGenerate = true,
  served = null,
  breakdown = null,
  coverage: givenCoverage,
  showMetrics = true,
  chrome = false,
}: {
  instructorId: string | null;
  level: "WEEK" | "MONTH";
  from: string;
  to: string;
  canGenerate?: boolean;
  served?: ServedPeriod | null;
  /** The drill-down under the table. Rendered only when it is opened. */
  breakdown?: React.ReactNode;
  /**
   * Whether the card draws its own two figures.
   *
   * Off for a screen that places them itself — the instructor detail page puts
   * them in the reference's position, above the Day/Week/Month tabs. It renders
   * `PeriodMetrics`, the same component this draws, rather than a second pair
   * that could round differently.
   */
  showMetrics?: boolean;
  /**
   * Whether this draws the reference's own framing around itself: a titled
   * summary card and the AI Insight panel beside it.
   *
   * Off by default. Three of the four callers are already inside a card that
   * has its own heading — a month's week-by-week breakdown, an expanded period
   * row, and the instructor detail page, which also draws its own insight
   * panel. Only the instructor's Week and Month screens render this component
   * as the screen itself, and only they turn it on.
   */
  chrome?: boolean;
  /**
   * Coverage the caller already has. A roster reads every person's in one
   * request and hands it down; a single card left without one reads its own.
   */
  coverage?: Coverage | null;
}) {
  const { data, coverage, busy, error, load } = usePeriodData({
    instructorId,
    level,
    from,
    to,
    canGenerate,
    served,
    givenCoverage,
  });
  const [open, setOpen] = useState(false);
  const [showMissing, setShowMissing] = useState(false);

  const extra = coverage?.extraSubmittedDates ?? [];

  const insight = data?.insight ?? null;
  const items = insight?.items ?? [];
  const recorded = insight?.total_minutes ?? 0;
  const unallocated = insight?.unallocated_minutes ?? 0;
  const attributed = Math.max(0, recorded - unallocated);
  const combined = formatInsightDuration(unallocated);

  const body = () => {
    /* The reader's own words never reach the screen. A failed read is reported
       as an unavailable summary; the reason is in the server log, where whoever
       can act on it will look. */
    if (error) {
      return (
        <p className="px-3 py-4 text-sm text-subtle">No activity summary available</p>
      );
    }
    if (busy && !data) return <p className="px-3 py-4 text-sm text-subtle">Loading&hellip;</p>;

    /* Nobody filed anything in this period. Said plainly: "Pending" would
       promise a summary that is never coming, because there is nothing to
       summarise. */
    if (data?.status === "EMPTY") {
      return <p className="px-3 py-4 text-sm text-subtle">No worklog submitted</p>;
    }
    if (data?.status === "READY" && items.length > 0) {
      return <SummaryTable lines={summaryLines(items, level)} level={level} />;
    }
    if (data?.status === "FAILED") {
      return <p className="px-3 py-4 text-sm text-subtle">Insight unavailable for this period</p>;
    }
    return (
      <div className="flex items-center gap-3 px-3 py-4">
        <span className="text-sm text-subtle">Pending</span>
        {canGenerate && instructorId ? (
          <button
            type="button"
            onClick={() => void load()}
            className="text-xs text-primary-text underline underline-offset-2 hover:no-underline"
          >
            Analyse
          </button>
        ) : null}
      </div>
    );
  };

  /* ── The metrics ─────────────────────────────────────────────────────────
      Two figures, both answering something a reader of a PERIOD actually asks.
      Quantity is deliberately absent: it is raw audit data about individual
      activities and belongs to the day, and a count of classes beside a week's
      hours invites the two to be read as one measurement.

      Built once and rendered by both the collapsed and the full card, so the
      two can never drift into showing the period's headline figures
      differently. */
  return (
    <div className="flex flex-col gap-3">
      {showMetrics ? (
        <PeriodMetrics
          recordedMinutes={recorded}
          coverage={coverage ?? null}
          daysLogged={insight?.days_logged ?? 0}
        />
      ) : null}

      {/* ── The days filed outside what was expected ──────────────────────
          Only when there are some, and stated as a fact rather than a finding.
          Somebody may quite legitimately record work on a Saturday, and the
          coverage figure above deliberately does not count it — so without this
          line "4 / 5" would silently contradict the six days they filed. */}
      {extra.length > 0 ? (
        <p className="text-xs text-muted">
          {coverage?.loggedDays} submitted days in total &middot;{" "}
          {extra.length === 1
            ? "1 on a date that was not expected"
            : `${extra.length} on dates that were not expected`}{" "}
          <span className="tabular text-subtle">({extra.map(shortDay).join(", ")})</span>
        </p>
      ) : null}

      {/* ── The dates that were expected and are not there ────────────────
          Only ever expected dates: a holiday, a weekly off, a leave day, a day
          before somebody started or after they left is not missing, it was
          never asked for. Kept small and below the metrics — the card is about
          the work, and this is a footnote to it. */}
      {coverage && coverage.missingDates.length > 0 ? (
        <div className="flex flex-col gap-1">
          <button
            type="button"
            onClick={() => setShowMissing((was) => !was)}
            aria-expanded={showMissing}
            className="self-start text-xs text-primary-text underline underline-offset-2 hover:no-underline"
          >
            {showMissing
              ? "Hide missing days"
              : `View missing days (${coverage.missingDates.length})`}
          </button>
          {showMissing ? (
            <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted">
              {coverage.missingDates.map((d) => (
                <li key={d} className="tabular">
                  {shortDay(d)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* ── Two columns, as the reference lays this out ───────────────────
          The summary table used to run the full width with nothing beside it,
          which made the card twice as tall as the render and pushed the
          breakdown disclosure off the bottom of the screen. The reference puts
          the table at roughly two thirds and the period's reading beside it, so
          both are above the fold and the drill-down is reachable without
          scrolling.

          Only where this component IS the screen. Three of its four callers
          already draw a card, a heading and — on the instructor detail page —
          an AI Insight panel of their own, so drawing them here as well nested
          a second "Weekly Summary" inside the first. `chrome` is off by
          default for exactly that reason: adding chrome must be opted into by
          the one caller that has none. */}
      <div className={chrome ? "grid gap-4 xl:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]" : "contents"}>
      <div
        className={
          chrome
            ? "rounded-ref-card border border-ref-line bg-ref-surface shadow-ref"
            : "rounded-control border border-line bg-surface"
        }
      >
        {/* The render titles this block and says what it is. Without a heading
            the table read as a bare grid dropped onto the canvas. */}
        {chrome ? (
          <div className="flex items-center gap-3 px-5 pb-3 pt-5">
            <IconOverview size={20} className="text-ref-primary" />
            <div className="min-w-0">
              <h3 className="text-[1.05rem] font-bold tracking-tight text-ref-ink">
                {level === "MONTH" ? "Monthly Summary" : "Weekly Summary"}
              </h3>
              <p className="text-[0.85rem] text-ref-ink-3">
                A breakdown of the activities in this {level === "MONTH" ? "month" : "week"}.
              </p>
            </div>
          </div>
        ) : null}
        {body()}

        {/* ── The time no activity could claim ────────────────────────────
            Shown only when there is some, and stated once for the whole period
            rather than beside any activity in it — the figure belongs to the
            raw lines that never divided it, not to anything the reader can see.
            Quiet on purpose: an older way of writing a day is not an error, and
            a warning here would ask people to fix records that are not broken. */}
        {/* The reference's total strip: a soft blue band under the table,
            stating both halves of the accounting side by side. */}
        {combined ? (
          <div className="mt-3 flex flex-wrap items-center gap-x-10 gap-y-2 rounded-ref-card bg-ref-blue px-5 py-4 text-[0.9rem]">
            <span className="flex items-center gap-2 text-ref-ink-2">
              <IconOverview size={16} className="text-ref-primary" />
              Attributed to activities{" "}
              <span className="tabular font-bold text-ref-ink">
                {formatInsightDuration(attributed) || "0 hr"}
              </span>
            </span>
            <span className="flex items-center gap-2 text-ref-ink-2">
              <IconClock size={16} className="text-ref-primary" />
              Time not split by activity{" "}
              <span className="tabular font-bold text-ref-ink">{combined}</span>
            </span>
          </div>
        ) : null}
      </div>

      {/* ── The period's reading, beside its table ────────────────────────
          The reference calls this AI Insight. It states counts and durations —
          the same figures the card above prints, gathered into one sentence —
          and never a sentence grading the person. */}
      {!chrome ? null : (
      <div className="flex flex-col self-start rounded-ref-card border border-ref-line bg-ref-surface shadow-ref">
        <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-5">
          <div className="flex items-center gap-2.5">
            <IconInsight size={20} className="text-ref-primary" />
            <h3 className="text-[1.05rem] font-bold tracking-tight text-ref-ink">AI Insight</h3>
          </div>
          <span className="rounded-ref-control border border-ref-line px-3 py-1.5 text-[0.82rem] font-medium text-ref-ink-2">
            {level === "MONTH" ? "This Month" : "This Week"}
          </span>
        </div>
        <div className="flex flex-1 flex-col gap-4 px-5 pb-5 pt-2">
          <div className="flex gap-3 rounded-ref-card bg-ref-blue px-4 py-4">
            <span aria-hidden className="mt-0.5 shrink-0 text-ref-primary">
              <IconActivity size={20} />
            </span>
            <p className="text-[0.92rem] leading-relaxed text-ref-ink-2">
              <span className="tabular font-bold text-ref-ink">
                {coverageLabel(coverage ?? null, insight?.days_logged ?? 0)}
              </span>{" "}
              {coverageMetricLabel(coverage ?? null).toLowerCase()}, and{" "}
              <span className="tabular font-bold text-ref-ink">
                {formatInsightDuration(recorded) || "0 hr"}
              </span>{" "}
              recorded.
            </p>
          </div>
          {/* The render carries the instructor illustration under this panel.
              It is decoration, and it is the thing that stops the column
              reading as a half-empty box beside a full table.

              Flush to the card's bottom edge: the crop cuts through the laptop,
              so leaving padding under it would read as a chopped picture rather
              than one running off the card, which is what the render shows. */}
          <HeroIllustration
            variant="panel"
            className="-mx-5 -mb-5 mt-auto hidden h-auto w-[calc(100%+2.5rem)] max-w-none select-none rounded-b-ref-card object-cover object-bottom xl:block"
          />
        </div>
      </div>
      )}
      </div>

      {breakdown ? (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setOpen((was) => !was)}
            aria-expanded={open}
            className="self-start text-xs text-primary-text underline underline-offset-2 hover:no-underline"
          >
            {open
              ? level === "MONTH"
                ? "Hide Weekly Breakdown"
                : "Hide Daily Breakdown"
              : level === "MONTH"
                ? "View Weekly Breakdown"
                : "View Daily Breakdown"}
          </button>
          {/* Mounted only once opened, so a page of period cards costs nothing
              for drill-downs nobody asked for. */}
          {open ? breakdown : null}
        </div>
      ) : null}
    </div>
  );
}

/* ── The multi-period table's row ────────────────────────────────────────── */

/**
 * How much of a period one row shows.
 *
 * Three activity lines, because the aggregation already returns them sorted by
 * time and three is what a reader takes in without stopping to read. The row
 * exists to help somebody find the period worth opening, not to replace opening
 * it — so the rest are counted rather than listed, and nothing is hidden that
 * the row does not admit to hiding.
 *
 * Three missing dates for the same reason: a month can be missing fifteen, and
 * the expanded card lists every one behind "View missing days".
 */
const ROW_LINES = 3;
const ROW_MISSING = 3;

/** Date Wise's body cell, so a period row sits on the same grid as a day row. */
const CELL =
  "border-r border-line last:border-r-0 border-b border-line-subtle px-3 py-2 align-top leading-snug";

/**
 * One period as a row of the periods table.
 *
 * ── Why a row and not a card ──────────────────────────────────────────────
 * Weekly and Monthly used to stack a full card per period, and a range of eight
 * weeks was eight activity tables down a page nobody scrolls to the end of.
 * Date Wise had already solved the same problem for days: one bordered table,
 * one header, a row per thing, detail on demand. These views are the same
 * product looking at a longer unit, so they now use the same table.
 *
 * It loads through `usePeriodData`, the same hook the card uses, and hands what
 * it loaded to the card when the period is opened — so expanding a row is a
 * re-render and costs no request.
 */
export function PeriodRow({
  instructorId,
  level,
  from,
  to,
  label,
  sublabel,
  columns,
  breakdown = null,
  canGenerate = true,
  served = null,
  coverage: givenCoverage,
  expanded,
  onToggle,
}: {
  instructorId: string | null;
  level: "WEEK" | "MONTH";
  from: string;
  to: string;
  /** "31 Aug – 06 Sep 2026", or "September 2026". */
  label: string;
  /** "This week", when the period is the current one. Quiet, beside the label. */
  sublabel?: string | null;
  /** How wide the expanded row has to span. */
  columns: number;
  /** The drill-down inside the expanded card. */
  breakdown?: React.ReactNode;
  canGenerate?: boolean;
  /** Injected by tests; the page lets the row read its own. */
  served?: ServedPeriod | null;
  coverage?: Coverage | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { data, coverage, busy } = usePeriodData({
    instructorId,
    level,
    from,
    to,
    canGenerate,
    served,
    givenCoverage,
  });

  const insight = data?.insight ?? null;
  const lines = data?.status === "READY" ? summaryLines(insight?.items ?? [], level) : [];
  const top = lines.slice(0, ROW_LINES);
  const rest = lines.length - top.length;
  const missing = coverage?.missingDates ?? [];

  /* The work column, in the states a period can be in. EMPTY and FAILED mean
     opposite things — nothing was written, versus something was and could not
     be read — and a row must not turn both into the same dash. */
  const work = () => {
    if (busy && !data) return <span className="text-subtle">Loading&hellip;</span>;
    if (data?.status === "EMPTY") return <span className="text-subtle">No worklog submitted</span>;
    if (data?.status === "FAILED") {
      return <span className="text-subtle">Insight unavailable</span>;
    }
    if (top.length === 0) return <span className="text-subtle">Pending</span>;
    return (
      <ul className="space-y-0.5">
        {top.map((line, i) => {
          const time = formatInsightDuration(line.minutes);
          return (
            <li key={`${line.head}-${i}`} className="text-content">
              <span className="font-medium">{line.head}</span>
              {time ? <span className="tabular text-muted"> &middot; {time}</span> : null}
            </li>
          );
        })}
        {rest > 0 ? <li className="text-subtle">+{rest} more</li> : null}
      </ul>
    );
  };

  return (
    <>
      <tr>
      <td className={`${CELL} text-content`}>
        {label}
        {sublabel ? <span className="ml-2 text-xs text-muted">{sublabel}</span> : null}
      </td>
      <td className={`${CELL} tabular text-content`}>
        {formatInsightDuration(insight?.total_minutes ?? 0) || "0 hr"}
      </td>
      {/* Two counts, never a score — the same pair the card prints, from the
          same coverage read. */}
      <td className={`${CELL} tabular text-content`}>
        {coverageLabel(coverage, insight?.days_logged ?? 0)}
      </td>
      <td className={CELL}>{work()}</td>
      {/* A period missing nothing gets a dash, not a badge: "all present" on
          every row is the repetition this table exists to remove. */}
      <td className={`${CELL} tabular text-muted`}>
        {missing.length === 0
          ? NOTHING_MISSING
          : `${missing.slice(0, ROW_MISSING).map(shortDay).join(", ")}${
              missing.length > ROW_MISSING ? ` +${missing.length - ROW_MISSING}` : ""
            }`}
      </td>
      <td className={CELL}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="text-xs text-primary-text underline underline-offset-2 hover:no-underline"
        >
          {expanded ? "Hide Details" : "View Details"}
        </button>
      </td>
      </tr>

      {/* ── The detail, under the period it describes ─────────────────────
          The existing full card, handed the insight and the coverage this row
          already loaded. That is what makes opening a period free: no second
          read of the same period, and nothing on this path can start a
          generation the collapsed row did not already start. */}
      {expanded ? (
        <tr>
          <td
            colSpan={columns}
            className="border-b border-line-subtle bg-surface px-4 py-4"
          >
            <PeriodSummary
              instructorId={instructorId}
              level={level}
              from={from}
              to={to}
              canGenerate={canGenerate}
              served={data}
              coverage={coverage}
              breakdown={breakdown}
            />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** An em dash, for a period with nothing missing. */
const NOTHING_MISSING = "\u2014";

/* ── The roster's version ────────────────────────────────────────────────── */

/** How many lines a roster row shows before it asks to be opened. */
const ROSTER_LINES = 4;

/**
 * One person's period, small enough to scan a roster of them.
 *
 * ── Why this is capped and the instructor's is not ────────────────────────
 * An instructor opening their own week is reading one period and wants all of
 * it. A manager is reading forty people at once, and a row that renders every
 * line of every summary makes the roster a page of paragraphs — the scan it
 * exists for stops working at about the third person.
 *
 * So the heaviest few lines show and the rest are one click away. Heaviest,
 * not first: the aggregation already returns them sorted by time, so the lines
 * that survive the cap are the ones that account for most of the week. Nothing
 * is hidden that the count does not name.
 *
 * It renders what it was handed and never fetches. The roster reads every
 * insight in one request, and a component that filled its own gap would put
 * that back a row at a time.
 */
export function RosterPeriodSummary({
  served,
  level,
  coverage = null,
}: {
  served: ServedPeriod | null;
  level: "WEEK" | "MONTH";
  /** From the roster's single bulk read — never fetched per row. */
  coverage?: Coverage | null;
}) {
  const [open, setOpen] = useState(false);

  /* ── Coverage first, and separately ──────────────────────────────────────
   * Rendered above the activity lines and outside every branch below, because
   * it is a fact about the RECORD and the branches are about the reading of it.
   * A week whose insight is pending, failed, or absent still has a true answer
   * to "how many days did this person file", and hiding it behind the AI's
   * state is exactly the confusion this feature exists to remove. */
  const state = coverageState(coverage);
  const missing = coverage?.missingDates ?? [];
  const days = coverage ? (
    <span className="flex flex-wrap items-baseline gap-x-2 text-xs">
      <span className="text-muted">
        {coverageMetricLabel(coverage)}{" "}
        <span className="tabular font-medium text-content">
          {coverageLabel(coverage, coverage.loggedDays)}
        </span>
      </span>
      {/* The dates themselves, from the roster's single coverage read — never
          a request per row. Capped, because a month can be missing fifteen and
          a roster row is not the place to list them; the count says how many
          the period view will show. */}
      {missing.length > 0 ? (
        <span className="text-muted">
          Missing{" "}
          <span className="tabular text-content">
            {missing.slice(0, 3).map(shortDay).join(", ")}
            {missing.length > 3 ? ` +${missing.length - 3}` : ""}
          </span>
        </span>
      ) : null}
      {/* Stated, never flagged. Working an unexpected Saturday is not a fault,
          and this line exists so the coverage pair above cannot be read as
          contradicting the number of days they actually filed. */}
      {state !== "UNKNOWN" && (coverage.extraSubmittedDates?.length ?? 0) > 0 ? (
        <span className="text-subtle">
          +{coverage.extraSubmittedDates!.length} outside expected dates
        </span>
      ) : null}
    </span>
  ) : null;
  const withDays = (body: React.ReactNode) =>
    days ? (
      <div className="flex flex-col gap-0.5">
        {days}
        {body}
      </div>
    ) : (
      <>{body}</>
    );

  if (!served) return withDays(<span className="text-sm text-subtle">&mdash;</span>);
  if (served.status === "EMPTY") {
    return withDays(<span className="text-sm text-subtle">No worklog submitted</span>);
  }
  if (served.status === "FAILED") {
    return withDays(<span className="text-sm text-subtle">Insight unavailable</span>);
  }

  const insight = served.insight;
  const items = insight?.items ?? [];
  if (served.status !== "READY" || items.length === 0) {
    /* Read-only here by design: a manager may not generate, so this is a
       statement about the record rather than a control. */
    return withDays(<span className="text-sm text-subtle">Pending</span>);
  }

  const lines = summaryLines(items, level);
  const shown = open ? lines : lines.slice(0, ROSTER_LINES);
  const hidden = lines.length - shown.length;
  const combined = formatInsightDuration(insight?.unallocated_minutes ?? 0);

  return (
    <div className="flex min-w-[15rem] max-w-[22rem] flex-col gap-1">
      {days}
      <ul className="space-y-0.5">
        {shown.map((line, i) => {
          const time = formatInsightDuration(line.minutes);
          return (
            <li key={`${line.head}-${i}`} className="text-sm leading-snug text-content">
              {/* The label wraps rather than being cut: a long semantic phrase
                  is the one thing here a reader cannot reconstruct from
                  anything else on the row. */}
              <span className="font-medium">{line.head}</span>
              {line.context.length > 0 ? (
                <span className="text-muted"> &mdash; {line.context.join(", ")}</span>
              ) : null}
              {time ? <span className="tabular text-muted"> · {time}</span> : null}
            </li>
          );
        })}
      </ul>

      {hidden > 0 || open ? (
        <button
          type="button"
          onClick={() => setOpen((was) => !was)}
          aria-expanded={open}
          className="self-start text-xs text-primary-text underline underline-offset-2 hover:no-underline"
        >
          {open ? "Show less" : `View details (${hidden} more)`}
        </button>
      ) : null}

      {combined ? (
        <span className="text-xs text-subtle">
          Time not split by activity <span className="tabular">{combined}</span>
        </span>
      ) : null}
    </div>
  );
}

/** The reference cycles pastel chips down an activity table. */
const ROW_CHIP = [
  "bg-ref-primary-soft text-ref-primary",
  "bg-ref-success-soft text-ref-success",
  "bg-ref-purple-soft text-ref-purple",
  "bg-ref-warning-soft text-ref-warning",
  "bg-ref-danger-soft text-ref-danger",
];

/* The glyph cycles with the colour, so no two consecutive rows share a chip.
   Decoration, in step with `ROW_CHIP` above: these activity names come out of
   the extraction and are not a fixed vocabulary, so an icon here cannot claim
   to MEAN teaching or learning the way the render's fixed five do. Every row
   carrying the same lightbulb was the thing that read as unfinished. */
const ROW_ICON = [IconLearning, IconUsers, IconReport, IconCalendar, IconAnalytics];
