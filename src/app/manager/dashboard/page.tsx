"use client";

/**
 * The manager's dashboard: is my team writing their work down, and how much.
 *
 * ── The shape, and why it is this shape ───────────────────────────────────
 * Four figures, then today's picture beside the month's, then the roster. It
 * answers in that order because that is the order the questions arrive: how
 * many people, how many wrote today, how many did not, how much work in total —
 * then who, specifically, and when they last did.
 *
 * ── "Pending" is not an approval ──────────────────────────────────────────
 * There IS an approval concept in this product — a submission written outside
 * the university's hours waits for a manager's decision — and it is NOT what
 * this page means by pending. Here pending is simply: today is a working day
 * for this person and they have not recorded it yet. Approvals live on
 * `/manager/worklog`, where the decision can actually be taken.
 *
 * ── One fetch per month, and everything derived from it ───────────────────
 * Every figure on this page comes from `/api/manager/worklog` over the calendar
 * month, plus the same call for the month before it. Nothing is added up twice
 * from two sources: the KPI row, the chart, the pending list and the table are
 * four readings of one payload, so they cannot disagree with each other the way
 * two endpoints eventually would.
 *
 * ── What is deliberately NOT here ─────────────────────────────────────────
 * The Day/Week/Month roster grid, the period stepper and the CSV export. All
 * three already exist on `/manager/worklog`, in fuller form, with the per
 * activity detail this page's status column only summarises. A dashboard that
 * reproduced them would be a second copy to keep in step.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Badge,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  StatGridSkeleton,
  StatTile,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  THead,
  TR,
} from "@/app/_components/ui";
import { TrendLine, type TrendPoint } from "@/app/_components/charts";

/**
 * The chart's drawing height, which sets how tall this row is.
 *
 * The panel beside it no longer repeats this number — it stretches to whatever
 * the row turns out to be, which is the only way the two stay level when the
 * card headers are different heights. See the panel's own note.
 */
const PANEL_BODY_PX = 150;
import { Avatar } from "@/app/_components/AccountDialogs";
import { apiGet, useLoad } from "@/app/_lib/api";
import { useQueryState } from "@/app/_lib/query-state";
import { useUniversityToday } from "@/app/_lib/zone";
import { formatDayAs, formatHours } from "@/app/_lib/format";
import {
  IconAlert,
  IconCheck,
  IconClock,
  IconUsers,
} from "@/app/_components/icons";
import type { Coverage, CoverageState } from "@/domain/worklog-coverage";
import { coverageLabel } from "@/app/_components/PeriodSummary";

/* ── Shapes ───────────────────────────────────────────────────────────────── */

type DayCell = {
  date: string;
  hours: number;
  activityCount: number;
  isWorkingDay: boolean;
  capacityHours: number;
  status: "complete" | "partial" | "missing" | "off";
};

type Row = {
  instructorId: string;
  name: string;
  avatarUrl: string | null;
  employeeCode: string | null;
  totalHours: number;
  activityCount: number;
  days: DayCell[];
};

type Worklog = {
  period: { from: string; to: string };
  /** Everyone on the roster, including anyone with nothing in this window. */
  rosterTotal: number;
  summary: {
    instructors: number;
    submitted: number;
    missing: number;
    totalHours: number;
    totalActivities: number;
  };
  instructors: Row[];
  /* Already in the response this page fetches — `all=1` returns coverage for
     every row it returns, and the tally over the whole matching roster. No
     second request, and no arithmetic of this page's own: these are the same
     figures the roster sheet and the instructor's own screen print. */
  coverage: Record<string, Coverage | null>;
  coverageTally: Record<CoverageState, number>;
};

/* ── Dates ────────────────────────────────────────────────────────────────── */

/* The CALENDAR month, not the whole-week month the roster grid uses. This page
 * plots a point per day and names the axis by date, so a column belonging to
 * the previous month would be a day of the wrong month sitting under a heading
 * that names this one. */
function monthBounds(iso: string): { from: string; to: string } {
  const [y, m] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${iso.slice(0, 7)}-01`, to: `${iso.slice(0, 7)}-${String(last).padStart(2, "0")}` };
}

function previousMonthOf(iso: string): string {
  const [y, m] = [Number(iso.slice(0, 4)), Number(iso.slice(5, 7))];
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 10);
}

function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00.000Z`); d.toISOString().slice(0, 10) <= to; ) {
    out.push(d.toISOString().slice(0, 10));
    d = new Date(d.getTime() + 86_400_000);
  }
  return out;
}

/* ── Reading one day ──────────────────────────────────────────────────────── */

const cellOn = (row: Row, date: string): DayCell | null =>
  row.days.find((d) => d.date === date) ?? null;

/** Did they write anything down? `complete` and `partial` both did. */
const recorded = (cell: DayCell | null): boolean =>
  cell !== null && (cell.status === "complete" || cell.status === "partial");

/**
 * Are they late, or is it simply not their working day?
 *
 * `off` is a Sunday or a holiday and must not count as pending — a roster shown
 * as "16 pending" every weekend teaches the reader to ignore the figure.
 */
const owing = (cell: DayCell | null): boolean => cell !== null && cell.status === "missing";

/** The last day in the window they recorded on, or null if they never did. */
function lastRecorded(row: Row): string | null {
  for (let i = row.days.length - 1; i >= 0; i -= 1) {
    if (recorded(row.days[i]!)) return row.days[i]!.date;
  }
  return null;
}

/* ── The page ─────────────────────────────────────────────────────────────── */

export default function ManagerDashboardPage() {
  const today = useUniversityToday();

  /* Search and sort are on the URL, so a refresh comes back to the same roster
   * and the view can be sent to somebody. See `useQueryState`. */
  const [q, setQ] = useQueryState({ search: "", sort: "name" });
  const search = q.search;
  const sort = (["name", "hours-desc", "hours-asc"].includes(q.sort) ? q.sort : "name") as
    | "name"
    | "hours-desc"
    | "hours-asc";


  /* ── The pending card is exactly as tall as the chart card ──────────────
   * Both sit in one grid row, and a grid row is as tall as its tallest item —
   * so whichever card grows decides for both. Left alone, the pending list won:
   * fifteen names made the row tall and left the chart floating above several
   * hundred pixels of nothing.
   *
   * Capping the list at the chart's DRAWING height did not fix it either. The
   * two card headers are not the same height, so a body capped to the same
   * number still left a gap under one of them.
   *
   * So the chart card is measured and the pending card is told to be that, and
   * its body takes whatever is left after its own header. Measured rather than
   * calculated because the only thing that reliably knows how tall a card is,
   * with its header wrapped to however many lines today's text needs, is the
   * card. `ResizeObserver` re-answers it when the window changes.
   *
   * Zero until the first measurement, which reads as "no constraint" — the card
   * renders at its natural height for one frame rather than collapsing. */
  const chartCard = useRef<HTMLDivElement>(null);
  const [rowHeight, setRowHeight] = useState(0);

  useEffect(() => {
    const el = chartCard.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setRowHeight(entry?.contentRect.height ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const thisMonth = useMemo(() => monthBounds(today), [today]);
  const lastMonth = useMemo(() => monthBounds(previousMonthOf(today)), [today]);

  /* ── `all=1&rows=cells`, and what each half of that is for ──────────────
   *
   * `all=1` because this page is not a list: every figure on it is counted
   * across the whole roster — how many submitted today, how many are owing, how
   * many submissions on each day of the month. A page of fifty would answer
   * every one of those questions wrongly, and quietly.
   *
   * `rows=cells` because none of that arithmetic reads a single sentence
   * anybody wrote. Without it this request carried every person's every filed
   * day, with its deliverable and its remark, for two months, so that the page
   * could count how many days had one. The day cells and the totals are what it
   * uses, and they are all it now asks for.
   */
  const loadThis = useCallback(
    () =>
      apiGet<Worklog>(
        `/api/manager/worklog?from=${thisMonth.from}&to=${thisMonth.to}&all=1&rows=cells`,
        "Could not load your team.",
      ),
    [thisMonth.from, thisMonth.to],
  );
  const current = useLoad(loadThis, `mgr-month:${thisMonth.from}`);

  /* The month before, for the dashed line and the hours comparison. Its failure
   * is not this page's failure: a dashboard that refuses to render because it
   * could not fetch LAST month would be worse than one drawn without the
   * comparison, so this is read defensively everywhere below. */
  const loadPrev = useCallback(
    () =>
      apiGet<Worklog>(
        `/api/manager/worklog?from=${lastMonth.from}&to=${lastMonth.to}&all=1&rows=cells`,
        "Could not load last month.",
      ),
    [lastMonth.from, lastMonth.to],
  );
  const previous = useLoad(loadPrev, `mgr-month:${lastMonth.from}`);

  /* Memoised because `?? []` is a fresh array on every render, and four memos
   * below depend on it — without this they would all recompute continuously. */
  const rows = useMemo(() => current.data?.instructors ?? [], [current.data]);

  /** Today, per person. */

  /**
   * Submissions per day, this month against last.
   *
   * A day in the future is `null`, not `0` — the difference between "nobody
   * recorded" and "it has not happened yet" is the whole point of the gap
   * handling in `TrendLine`, and drawing tomorrow as a zero would put a cliff
   * at the end of every month.
   */
  const series = useMemo((): { points: TrendPoint[]; compare: TrendPoint[] } => {
    const count = (source: Row[], date: string) =>
      source.reduce((n, r) => n + (recorded(cellOn(r, date)) ? 1 : 0), 0);

    const points = datesBetween(thisMonth.from, thisMonth.to).map((date) => ({
      label: formatDayAs(date, { day: "numeric", month: "short" }),
      value: date > today ? null : count(rows, date),
    }));

    const prevRows = previous.data?.instructors ?? [];
    const compare = datesBetween(lastMonth.from, lastMonth.to).map((date) => ({
      label: formatDayAs(date, { day: "numeric", month: "short" }),
      value: count(prevRows, date),
    }));

    return { points, compare };
  }, [rows, previous.data, thisMonth, lastMonth, today]);

  /** Hours this month against last, as the client's own "+10%" reading. */
  const hoursDelta = useMemo(() => {
    const now = current.data?.summary.totalHours ?? 0;
    const before = previous.data?.summary.totalHours ?? 0;
    if (!previous.data || before <= 0) return null;
    const pct = Math.round(((now - before) / before) * 100);
    return { pct, up: pct >= 0 };
  }, [current.data, previous.data]);

  /** Who has not recorded today, soonest-silent first. */
  /**
   * Who genuinely has an expected day with nothing filed.
   *
   * ── Why coverage and not "did they record today" ────────────────────────
   * This list used to be everyone owing TODAY. That answered a narrower
   * question than the card's name: somebody who missed Tuesday and filed
   * Wednesday was not on it, and somebody whose university does not work today
   * could be. Coverage already knows which dates were EXPECTED of each person —
   * minus their holidays, their approved leave, dates before they started and
   * dates the calendar has not reached — so the missing ones are read from it
   * rather than inferred here.
   *
   * Sorted by how much is outstanding, so the person with four missing days is
   * above the person with one.
   */
  const needsAttention = useMemo(() => {
    const byId = current.data?.coverage ?? {};
    return rows
      .map((row) => ({ row, cover: byId[row.instructorId] ?? null }))
      .filter((x) => (x.cover?.missingDates.length ?? 0) > 0)
      .sort(
        (a, b) =>
          (b.cover?.missingDates.length ?? 0) - (a.cover?.missingDates.length ?? 0) ||
          a.row.name.localeCompare(b.row.name),
      );
  }, [rows, current.data]);

  /* The coverage tally as the server counted it, over the whole authorised
     roster — not recounted here. An empty tally before the first response so
     the tiles render zeros rather than blanks. */
  const tally: Record<CoverageState, number> = current.data?.coverageTally ?? {
    COMPLETE: 0,
    MISSING: 0,
    UNKNOWN: 0,
    NONE_EXPECTED: 0,
  };

  /** The roster table: searched, then sorted. */
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const matched = needle
      ? rows.filter(
          (r) =>
            r.name.toLowerCase().includes(needle) ||
            (r.employeeCode ?? "").toLowerCase().includes(needle),
        )
      : rows;

    return [...matched].sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name)
        : sort === "hours-desc"
          ? b.totalHours - a.totalHours
          : a.totalHours - b.totalHours,
    );
  }, [rows, search, sort]);


  if (current.error && !current.data) {
    return (
      <div>
        <PageHeader title="Manager Dashboard" />
        <ErrorState message={current.error} onRetry={current.reload} />
      </div>
    );
  }

  const monthName = formatDayAs(thisMonth.from, { month: "long", year: "numeric" });

  return (
    <div>
      <PageHeader
        title="Manager Dashboard"
        description={`${formatDayAs(today, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${monthName} to date`}
      />

      {/* ── The four figures ───────────────────────────────────────────────
          Team size first because every other number on the row is read against
          it, then today split into done and outstanding, then the month's
          total.

          Note what is NOT claimed: the roster tile carries no "+2 this month".
          Nothing in this product records when somebody joined a roster, so that
          delta could only have been invented. Each of the other three states a
          comparison it can actually make. */}
      {current.loading && !current.data ? (
        <StatGridSkeleton />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            icon={<IconUsers size={20} />}
            chip="primary"
            label="Team members"
            value={current.data?.rosterTotal ?? 0}
            hint="Active instructors"
          />
          <StatTile
            icon={<IconCheck size={20} />}
            chip="success"
            label="Complete coverage"
            value={tally.COMPLETE}
            tone="success"
            hint="Filed every expected day"
          />
          <StatTile
            icon={<IconAlert size={20} />}
            chip={tally.MISSING > 0 ? "warning" : "neutral"}
            label="Missing worklogs"
            value={tally.MISSING}
            tone={tally.MISSING > 0 ? "warning" : "neutral"}
            hint="At least one expected day not filed"
          />
          <StatTile
            icon={<IconClock size={20} />}
            chip="primary"
            label="Total team hours"
            value={formatHours(current.data?.summary.totalHours ?? 0)}
            hint={monthName}
            delta={hoursDelta ? `${hoursDelta.up ? "+" : ""}${hoursDelta.pct}% vs last month` : undefined}
            deltaTone={hoursDelta ? (hoursDelta.up ? "success" : "warning") : undefined}
          />
        </div>
      )}

      {/* Schedule-not-configured is a real state and a different one: nobody has
          said which days that university works, so nothing was expected and
          nothing can be missing. Stated only when it applies, so a correctly
          configured team never reads a line about configuration. */}
      {tally.UNKNOWN > 0 ? (
        <p className="mt-3 text-xs text-muted">
          <span className="tabular font-semibold text-content">{tally.UNKNOWN}</span> of the roster
          have no configured working week, so no coverage is expected of them yet.
        </p>
      ) : null}

      {/* ── Today beside the month ─────────────────────────────────────────
          The chart is how the month has gone; the list is who is outstanding
          right now. Side by side because the second is the reason to look at
          the first: a dip in the line is a question, and the names answer it. */}
      {/* `items-start` so neither card is stretched by the other — the pending
          one is sized from the measurement below instead. */}
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div ref={chartCard}>
        <Card>
          <CardHeader
            title="Team submission overview"
            description="How many of the roster recorded on each day."
          />
          <div className="px-5 pb-5">
            {current.loading && !current.data ? (
              <TableSkeleton rows={4} cols={1} />
            ) : rows.length === 0 ? (
              <EmptyState title="Nobody on your roster yet" />
            ) : (
              <TrendLine
                points={series.points}
                seriesLabel="This month"
                compare={{ label: "Last month", points: series.compare }}
                unit="submissions"
                height={PANEL_BODY_PX}
              />
            )}
          </div>
        </Card>
        </div>

        {/* ── Fills the row, rather than guessing at it ────────────────────
            Capping the list at the chart's body height left the card as tall as
            its neighbour with the list stopping partway down and dead white
            space beneath. The card is a flex column now: the header takes what
            it needs and the list takes ALL the rest, so the space is used and
            the two cards still end level.

            `min-h-0` on the scroller is what makes that work — a flex child
            defaults to `min-height: auto`, which refuses to shrink below its
            content, so without it the list would push the card taller again
            and never scroll. */}
        {/* Exactly the chart card's height, so the pair reads as one row and
            neither leaves dead space. The height sits on a wrapper rather than
            on `Card`, which takes a className but not a style — and giving a
            shared primitive an inline-style hatch for one screen is how it
            stops being shared. `undefined` before the first measurement — see
            the note by `rowHeight`. */}
        <div style={rowHeight ? { height: rowHeight } : undefined}>
        <Card className="flex h-full flex-col">
          <CardHeader
            title="Needs attention"
            description="Expected days with nothing filed."
          />
          {/* ── Bounded to the chart, not to the roster ──────────────────
              A card that grows with its contents does not sit beside one that
              does not: sixteen people pending made this panel twice the height
              of the graph, and the row below it moved depending on how many
              had not filed that morning. Both bodies are now the same fixed
              height, so the pair reads as one row whatever the day holds, and
              the rest of the list is reached by scrolling inside it.

              `max-h` rather than `h`, so a quiet morning with two names does
              not leave two thirds of a card empty. */}
          {/* ── Fills the card, and scrolls inside it ─────────────────────
              Capping this at the chart's height left white space under the last
              visible row: the card stretches to the row, the body did not, and
              the gap between them was dead. `flex-1` hands the body whatever is
              left after the header, so the rows use the whole card and the rest
              of the roster is reached by scrolling.

              The rows are `dense` instead — that is what makes the table small,
              rather than the box it sits in. More people visible before anyone
              has to scroll, and no empty space under them.

              `min-h-0` is load-bearing: a flex child defaults to `min-height:
              auto`, refuses to shrink below its own content, and would push the
              card taller instead of ever scrolling. */}
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-5 pb-5">
            {current.loading && !current.data ? (
              <TableSkeleton rows={4} cols={1} />
            ) : needsAttention.length === 0 ? (
              <EmptyState
                title="Nobody is missing a worklog"
                description="Every expected day on this roster has been filed."
              />
            ) : (
              /* A table, like every other list of people in the product, so it
                 inherits the same header, rules and alignment as the roster
                 underneath rather than being a second shape for one thing. */
              <Table
                dense
                stickyFirstColumn={false}
                caption="Instructors with expected days that have no worklog."
              >
                <THead
                  columns={[
                    { label: "Instructor" },
                    { label: "Worklog Coverage" },
                    { label: "Missing" },
                    { label: "" },
                  ]}
                />
                <TBody>
                  {needsAttention.map(({ row, cover }) => (
                    <TR key={row.instructorId}>
                      <TD strong>
                        <span className="flex items-center gap-2">
                          <Avatar name={row.name} avatarUrl={row.avatarUrl} size={20} />
                          <span className="min-w-0 truncate">{row.name}</span>
                        </span>
                      </TD>
                      <TD>
                        <span className="tabular text-content">
                          {coverageLabel(cover, cover?.loggedDays ?? 0)}
                        </span>
                      </TD>
                      <TD>
                        {/* The dates themselves, capped — a month can be missing
                            fifteen and a dense row is not the place to list them.
                            The count above says how many there are. */}
                        <span className="tabular text-warning-text">
                          {cover!.missingDates
                            .slice(0, 2)
                            .map((d) => formatDayAs(d, { day: "numeric", month: "short" }))
                            .join(", ")}
                          {cover!.missingDates.length > 2
                            ? ` +${cover!.missingDates.length - 2}`
                            : ""}
                        </span>
                      </TD>
                      <TD>
                        <Link
                          href={`/manager/worklog?instructorId=${row.instructorId}`}
                          className="text-xs font-medium text-primary-text underline underline-offset-2 hover:no-underline"
                        >
                          View worklog
                        </Link>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </div>
        </Card>
        </div>
      </div>

      {/* ── The roster ─────────────────────────────────────────────────────── */}
      <Card className="mt-4">
        <CardHeader
          title="Team members status"
          description={`Today's record and the month's hours. ${monthName}.`}
          actions={
            <input
              type="search"
              value={search}
              onChange={(e) => setQ({ search: e.target.value })}
              placeholder="Search name or ID"
              aria-label="Search the roster"
              className="h-9 w-full rounded-control border border-line bg-surface px-3 text-sm text-content sm:w-56"
            />
          }
        />

        {current.loading && !current.data ? (
          <TableSkeleton rows={6} cols={5} />
        ) : visible.length === 0 ? (
          <EmptyState
            title={search.trim() ? "No matching instructors" : "Nobody on your roster yet"}
            description={
              search.trim()
                ? "Clear the search to see the whole roster."
                : "Instructors assigned to you appear here."
            }
          />
        ) : (
          <TableWrap>
            <Table caption="Every instructor on your roster, with today's record and this month's hours.">
              <THead
                columns={[
                  { label: "Employee name", sortKey: "name" },
                  { label: "Employee ID" },
                  { label: "Today's status" },
                  { label: "Last submission" },
                  { label: "Working hours (month)", align: "right", sortKey: "hours" },
                ]}
                sort={
                  sort === "name"
                    ? { key: "name", direction: "asc" }
                    : { key: "hours", direction: sort === "hours-desc" ? "desc" : "asc" }
                }
                onSort={(key) =>
                  setQ({
                    sort:
                      key === "name"
                        ? "name"
                        : sort === "hours-desc"
                          ? "hours-asc"
                          : "hours-desc",
                  })
                }
              />
              <TBody>
                {visible.map((row) => {
                  const cell = cellOn(row, today);
                  const since = lastRecorded(row);
                  return (
                    <TR key={row.instructorId}>
                      <TD strong>
                        <span className="flex items-center gap-2">
                          <Avatar name={row.name} avatarUrl={row.avatarUrl} size={28} />
                          <Link
                            href={`/manager/instructors/${row.instructorId}/report`}
                            className="truncate hover:underline"
                          >
                            {row.name}
                          </Link>
                        </span>
                      </TD>
                      <TD>
                        <span className="tabular">{row.employeeCode ?? "—"}</span>
                      </TD>
                      <TD>
                        {/* Three outcomes, not two. A day off is not a failure
                            to submit, and colouring it like one is how a roster
                            comes to read as half-delinquent every weekend. */}
                        {recorded(cell) ? (
                          <Badge tone="success">Submitted</Badge>
                        ) : owing(cell) ? (
                          <Badge tone="danger">Pending</Badge>
                        ) : (
                          <Badge tone="neutral">Not a working day</Badge>
                        )}
                      </TD>
                      <TD>
                        {since ? (
                          <span className="tabular">
                            {formatDayAs(since, { day: "numeric", month: "short", year: "numeric" })}
                          </span>
                        ) : (
                          <span className="text-subtle">—</span>
                        )}
                      </TD>
                      <TD align="right" strong>
                        {formatHours(row.totalHours)}
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
