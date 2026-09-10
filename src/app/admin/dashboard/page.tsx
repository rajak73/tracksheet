"use client";

/**
 * The admin's dashboard: is the institute writing its work down.
 *
 * ── The shape ─────────────────────────────────────────────────────────────
 * Four figures, then the month's curve beside what just happened, then the
 * people who have not filed. It reads top-down as the questions arrive: how
 * many people, how many wrote today, how many did not, how much work
 * altogether — then the trend, then the names.
 *
 * ── One payload ───────────────────────────────────────────────────────────
 * Everything comes from `/api/admin/dashboard`. Four endpoints answering four
 * corners of one screen eventually disagree, because each answers as of its
 * own moment with its own idea of which people count. See the route's own
 * note.
 *
 * ── What is deliberately not here ─────────────────────────────────────────
 * A Remind action on the outstanding list. The client removed it from the
 * manager's dashboard, and an admin nudging somebody else's instructor over
 * their manager's head is the version of it with the least standing.
 *
 * The per-university breakdown, the period picker and the average-hours card
 * moved off this screen rather than being deleted: they answer "which campus"
 * and this one answers "which person". `/admin/universities` still carries
 * them.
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
 * It used to be paired with a hand-kept `max-h-[15.5rem]` on the panel beside
 * it — two numbers that had to agree and did not. The panel now stretches to
 * the row instead of restating this one.
 */
const PANEL_BODY_PX = 170;
import { Avatar } from "@/app/_components/AccountDialogs";
import { apiGet, useLoad } from "@/app/_lib/api";
import { useUniversityToday } from "@/app/_lib/zone";
import { formatDayAs, formatHours } from "@/app/_lib/format";
import {
  IconAlert,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconSettings,
  IconUniversity,
  IconUser,
  IconUsers,
} from "@/app/_components/icons";
import { weekOf } from "@/domain/periods";
import type { CoverageState } from "@/domain/worklog-coverage";

/* ── What the endpoint returns ────────────────────────────────────────────── */

type Dashboard = {
  date: string;
  month: { from: string; to: string };
  totals: {
    employees: number;
    instructors: number;
    /** Additive on the route — counted in the database, never in the browser. */
    managers: number;
    universities: number;
    submittedToday: number;
    pendingToday: number;
    monthHours: number;
    lastMonthHours: number;
  };
  /** `count` is null for a day still ahead — see the route. */
  series: Array<{ date: string; count: number | null }>;
  compare: Array<{ date: string; count: number }>;
  recent: Array<{
    id: string;
    name: string;
    employeeCode: string | null;
    at: string;
    workDate: string;
    label: string;
  }>;
  outstanding: Array<{
    instructorId: string;
    name: string;
    employeeCode: string | null;
    universityName: string;
    lastRecordedOn: string | null;
  }>;
};

const shortDay = (iso: string) => formatDayAs(iso, { day: "numeric", month: "short" });

/** "10 May 2026, 06:15 PM" — when an entry was written, not the day it covers. */
function writtenAt(iso: string): string {
  const at = new Date(iso);
  return `${formatDayAs(at.toISOString().slice(0, 10), { day: "numeric", month: "short", year: "numeric" })}, ${at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: true })}`;
}

/* ── The page ─────────────────────────────────────────────────────────────── */

export default function AdminDashboardPage() {
  const today = useUniversityToday();

  /* ── The activity card is exactly as tall as the chart card ──────────────
   * Both sit in one grid row, and a grid row is as tall as its tallest item, so
   * whichever card grows decides for both. Left alone the list wins and the
   * chart floats above a stretch of nothing.
   *
   * Capping the list to the chart's DRAWING height does not fix it either: the
   * two card headers are different heights, so a body capped to the same number
   * still leaves a gap under one of them. The chart card is measured instead
   * and this one is told to be that — measured rather than calculated because
   * the only thing that reliably knows how tall a card is, with its header
   * wrapped to however many lines today's text needs, is the card.
   *
   * The manager's dashboard does the same thing for the same reason. */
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

  const load = useCallback(
    () =>
      apiGet<Dashboard>(
        `/api/admin/dashboard?date=${today}`,
        "Could not load the dashboard.",
      ),
    [today],
  );
  const { data, error, loading, reload } = useLoad(load, `admin-dashboard:${today}`);

  /* ── This week's worklog coverage, across the network ───────────────────
   * The same tally the Organization Worklogs screen carries, read from the same
   * endpoint over the same seven days — so the dashboard and the sheet cannot
   * report a different number of missing worklogs. Nothing new is computed
   * server-side for it: `coverageTally` is already in that response.
   *
   * `rows=cells&limit=1` because only the tally is wanted. The tally is counted
   * over the WHOLE authorised roster on the server regardless of the page size,
   * so asking for one row costs one row and still answers for everybody.
   *
   * Allowed to fail quietly. Coverage is a second reading beside the head
   * counts above, and a dashboard that refuses to render because a secondary
   * figure timed out is worse than one that shows the figures it has. */
  const week = useMemo(() => weekOf(today), [today]);
  const coverageLoad = useCallback(
    () =>
      apiGet<{ coverageTally: Record<CoverageState, number> }>(
        `/api/manager/worklog?from=${week[0]}&to=${week[week.length - 1]}&rows=cells&limit=1`,
        "Could not read coverage.",
      ).catch(() => null),
    [week],
  );
  const coverageData = useLoad(coverageLoad, `admin-dashboard-coverage:${week[0]}`);
  const tally = coverageData.data?.coverageTally ?? null;

  /* ── The two percentages the reference prints on those tiles ────────────
   * Out of the people the tally actually classified — COMPLETE plus MISSING —
   * rather than out of the whole roster. Dividing by everybody would let the
   * two figures sum to less than 100% with no visible reason, because the
   * people whose university has no configured week are in neither bucket and
   * are reported separately for exactly that reason. */
  const classified = tally ? tally.COMPLETE + tally.MISSING : 0;
  const coveragePct = classified > 0 ? Math.round((tally!.COMPLETE / classified) * 100) : null;
  const missingPct = classified > 0 ? Math.round((tally!.MISSING / classified) * 100) : null;

  const series = useMemo<TrendPoint[]>(
    () => (data?.series ?? []).map((p) => ({ label: shortDay(p.date), value: p.count })),
    [data],
  );
  const compare = useMemo<TrendPoint[]>(
    () => (data?.compare ?? []).map((p) => ({ label: shortDay(p.date), value: p.count })),
    [data],
  );

  /** Hours this month against last, as a percentage the tile can print. */
  const hoursDelta = useMemo(() => {
    const before = data?.totals.lastMonthHours ?? 0;
    if (!data || before <= 0) return null;
    const pct = Math.round(((data.totals.monthHours - before) / before) * 100);
    return { pct, up: pct >= 0 };
  }, [data]);

  if (error && !data) {
    return (
      <div>
        <PageHeader title="Admin Dashboard" />
        <ErrorState message={error} onRetry={reload} />
      </div>
    );
  }

  const monthName = data ? formatDayAs(data.month.from, { month: "long", year: "numeric" }) : "";

  return (
    <div>
      <PageHeader
        title="Admin Dashboard"
        description={`${formatDayAs(today, { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · ${monthName} to date`}
      />

      {/* ── The four figures ───────────────────────────────────────────────
          Head count first, because the three after it are read against it.

          No "+12 this month" under the head count: nothing in this product
          records when somebody joined, so that comparison could only have been
          invented. The three that CAN be compared say so. */}
      {loading && !data ? (
        <StatGridSkeleton />
      ) : (
        /* ── What the network looks like ──────────────────────────────────
           Instructors and universities are counts the overview already returns;
           the hours are the month's, against last month's.

           There are deliberately no "Managers" or "Universities" tiles. The
           reference has both; this endpoint returns neither figure, and adding
           a query for a dashboard number is exactly the backend work a visual
           pass should not be doing. The Managers and Universities pages count
           them properly, and both are one click away in the rail. */
        /* ── The reference's four ──────────────────────────────────────────
           Instructors, Managers, Universities, Total Logged Hours.

           Managers and Universities are new, and are `prisma.count`s inside the
           dashboard's existing `Promise.all` — not two more client requests,
           and emphatically not the Managers list and the Universities list
           fetched into the browser to have `.length` taken of them.

           "Total employees" is gone from this row: it was instructors plus
           managers, and printing a sum beside both of its own parts is a third
           number that says nothing the first two did not. Today's and pending
           submissions are gone from the row too — the month curve below plots
           the first every day, and the second has its own named section further
           down, where the people behind the number are. */
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            icon={<IconUsers size={20} />}
            chip="primary"
            label="Instructors"
            value={data?.totals.instructors ?? 0}
            hint="Across all universities"
          />
          <StatTile
            icon={<IconUser size={20} />}
            chip="success"
            label="Managers"
            value={data?.totals.managers ?? 0}
            hint="Active managers"
          />
          <StatTile
            icon={<IconUniversity size={20} />}
            chip="primary"
            label="Universities"
            value={data?.totals.universities ?? 0}
            hint="Partner universities"
          />
          <StatTile
            icon={<IconClock size={20} />}
            chip="primary"
            label="Total Logged Hours"
            value={formatHours(data?.totals.monthHours ?? 0)}
            hint={`${formatDayAs(data?.month.from ?? today, { month: "long" })} to date`}
            delta={hoursDelta ? `${hoursDelta.up ? "+" : ""}${hoursDelta.pct}% vs last month` : undefined}
            deltaTone={hoursDelta ? (hoursDelta.up ? "success" : "warning") : undefined}
          />
        </div>
      )}

      {/* ── This week's coverage ───────────────────────────────────────────
          Three counts of PEOPLE, never a score: how many have filed every day
          expected of them this week, how many have not, and how many are in
          neither bucket because their university has no configured working
          week. The third is its own figure precisely so a configuration gap is
          never reported as somebody's behaviour. */}
      {/* ── The reference's second row ─────────────────────────────────────
          The same metric card as the row above it, because the reference draws
          them the same way. Three counts of PEOPLE, never a score: how many
          filed every day expected of them this week, how many did not, and how
          many are in neither bucket because their university has no configured
          working week. The third is its own figure precisely so a configuration
          gap is never reported as somebody's behaviour.

          The reference's fourth tile here reports AI insight counts. It is not
          drawn: a tile counting generated insights is the engineering panel
          this product removed, under a friendlier label. */}
      {tally ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <StatTile
            icon={<IconCheck size={20} />}
            chip="success"
            label="Complete Coverage"
            value={tally.COMPLETE}
            hint="Filed every expected day this week"
            badge={coveragePct === null ? undefined : `${coveragePct}%`}
            badgeTone="success"
          />
          <StatTile
            icon={<IconAlert size={20} />}
            chip={tally.MISSING > 0 ? "warning" : "neutral"}
            label="Missing Worklogs"
            value={tally.MISSING}
            tone={tally.MISSING > 0 ? "warning" : "neutral"}
            hint="Require follow-up"
            badge={missingPct === null ? undefined : `${missingPct}%`}
            badgeTone="warning"
          />
          <StatTile
            icon={<IconSettings size={20} />}
            chip="neutral"
            label="Schedule Not Configured"
            value={tally.UNKNOWN}
            hint="Instructors affected"
          />
        </div>
      ) : null}

      {/* ── The month, and what just happened ──────────────────────────────
          The curve is the shape of the month; the list beside it is the last
          few things anybody wrote. Together they answer "is it working" and
          "is it working right now", which are different questions. */}
      {/* `items-start` so neither card is stretched by the other — the
          activity panel is sized from the measurement above instead. */}
      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div ref={chartCard}>
        <Card>
          <CardHeader
            title="Organization Overview"
            description="How many instructors recorded on each day."
          />
          <div className="px-5 pb-5">
            {loading && !data ? (
              <TableSkeleton rows={4} cols={1} />
            ) : series.length === 0 ? (
              <EmptyState title="Nothing recorded yet" />
            ) : (
              <TrendLine
                points={series}
                seriesLabel="This month"
                compare={{ label: "Last month", points: compare }}
                unit="submissions"
                height={PANEL_BODY_PX}
              />
            )}
          </div>
        </Card>
        </div>

        {/* Exactly the chart card's height. The height sits on a wrapper rather
            than on `Card`, which takes a className but not a style — giving a
            shared primitive an inline-style hatch for one screen is how it
            stops being shared. */}
        <div style={rowHeight ? { height: rowHeight } : undefined}>
        <Card className="flex h-full flex-col">
          {/* ── Who has not filed, beside the chart ─────────────────────────
              The render puts this list in the narrow right column and the
              activity log in a full-width table below. This screen had the two
              the other way round: a five-column table squeezed into a third of
              the width, and a list of names running the whole page. */}
          <CardHeader
            title="Needs Attention"
            description={`Instructors with nothing recorded for ${formatDayAs(today, { day: "numeric", month: "long" })}. Longest silent first.`}
          />
          {/* A fixed box that scrolls, not a list that grows.
            *
            * Eight entries made this card taller than the chart beside it, so
            * the row below was pushed down by however busy the last hour
            * happened to be. Bounded to roughly the chart's height: the panel
            * is now the same size whatever it holds, and the rest is reached by
            * scrolling inside it.
            *
            * `max-h` rather than `h`, so a quiet morning with two entries does
            * not leave a card two thirds empty. */}
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
            {loading && !data ? (
              <TableSkeleton rows={5} cols={1} />
            ) : (data?.outstanding.length ?? 0) === 0 ? (
              <EmptyState
                title="Everybody is up to date"
                description="Every active instructor has recorded today."
              />
            ) : (
              <ul className="divide-y divide-line">
                {data!.outstanding.map((p) => (
                  <li key={p.instructorId} className="flex items-center gap-3 py-2.5">
                    <Avatar name={p.name} avatarUrl={null} size={32} />
                    <Link
                      href={`/admin/instructors/${p.instructorId}/report`}
                      className="min-w-0 flex-1 hover:underline"
                    >
                      {/* Wraps rather than truncates: a person's name cut in
                          half is worse than a name on two lines, and this
                          column is narrow by design. */}
                      <span className="block text-sm font-medium leading-snug text-content">
                        {p.name}
                      </span>
                      {/* Never, which is not the same as a long time ago — one
                          is somebody who has stopped, the other is somebody who
                          never started. */}
                      {/* Wraps rather than truncates. This sits in the row's
                          narrow right-hand column, and "Last recorded 18 Aug ·
                          Westbrook Institute" does not fit on one line there —
                          truncating it cut the university name off exactly
                          where an admin needs it most, since the whole point of
                          this list is which campus is behind. */}
                      <span className="block text-xs leading-snug text-muted">
                        {p.lastRecordedOn
                          ? `Last recorded ${shortDay(p.lastRecordedOn)}`
                          : "Never recorded"}{" "}
                        &middot; {p.universityName}
                      </span>
                    </Link>
                    <Badge tone="warning">Pending</Badge>
                    <IconChevronRight size={16} className="shrink-0 text-ref-ink-3" />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
        </div>
      </div>

      {/* ── The log, full width ───────────────────────────────────────────
          Where the render puts it: a table under the two panels, one row per
          thing that was written.

          Four columns, not the render's five. Its fifth is a Status — Success,
          Warning, Info — and nothing in this payload carries one. A green
          "Success" beside every row would be a badge this product invented
          rather than read, so the column the log CAN fill takes its place: the
          day the entry was written about. */}
      <Card className="mt-4">
        <CardHeader
          title="Recent Operational Activity"
          description="The latest worklogs written."
        />

        {loading && !data ? (
          <TableSkeleton rows={5} cols={4} />
        ) : (data?.recent.length ?? 0) === 0 ? (
          <EmptyState title="Nothing recorded yet" />
        ) : (
          <TableWrap
            /* Bounded and scrolling: the table is as tall as the layout says,
               not as tall as however busy the last hour happened to be. */
            maxHeight="22rem"
          >
            <Table caption="The most recent worklogs written across the organization.">
              <THead
                columns={[
                  { label: "Event" },
                  { label: "Scope" },
                  { label: "Recorded for" },
                  { label: "Written at" },
                ]}
              />
              <TBody>
                {data!.recent.map((r) => (
                  <TR key={r.id}>
                    {/* One sentence, not a verb glued to a constant. `label` is
                        the literal 'Recorded work' the query selects, so this
                        once rendered as "Arun recorded Recorded work". */}
                    <TD strong>Worklog submitted</TD>
                    <TD>
                      <span className="flex items-center gap-2">
                        <Avatar name={r.name} avatarUrl={null} size={28} />
                        <span className="truncate">{r.name}</span>
                      </span>
                    </TD>
                    <TD>
                      <span className="tabular">{shortDay(r.workDate)}</span>
                    </TD>
                    {/* When it was WRITTEN, which is not always the day it is
                        about. A backdated entry filed this morning is this
                        morning's news, and keeping both columns is the
                        difference between that being visible and being a
                        discrepancy somebody has to notice. */}
                    <TD>
                      <span className="tabular">{writtenAt(r.at)}</span>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Card>
    </div>
  );
}
