"use client";

/**
 * The manager's dashboard: is my team writing their work down, and on what.
 *
 * ── The shape, and why it is this shape ───────────────────────────────────
 * Four figures, then who needs chasing beside what the team actually worked on,
 * then the roster. It answers in that order because that is the order the
 * questions arrive: how many people, how many are in, how many are not, how
 * much work — then WHO specifically, then WHAT the week was spent on, then the
 * whole roster in one table.
 *
 * ── The week, not the month ───────────────────────────────────────────────
 * Every figure here is about the CURRENT WEEK. The month view, the day/week/
 * month stepper and the CSV export all live on `/manager/worklog`, in fuller
 * form; a dashboard that reproduced them would be a second copy to keep in
 * step. What this page adds is the two readings that sheet cannot give at a
 * glance: who is behind, and where the hours went.
 *
 * ── Two reads, both already authorised, neither generative ────────────────
 * `/api/manager/worklog` gives the roster, the coverage and the hours.
 * `/api/manager/worklog/insights` gives whatever weekly insight each person
 * ALREADY has — it reads stored rows and calls no model on any path, which is
 * what lets a roster of twelve hundred people render without starting twelve
 * hundred generations. Team Focus is those stored lines added up here.
 *
 * Both narrow to this manager's own roster on the server, from the session.
 * There is no id this page could send to widen either one.
 *
 * ── "Pending" is not an approval ──────────────────────────────────────────
 * There IS an approval concept in this product — a submission written outside
 * the university's hours waits for a manager's decision — and it is NOT what
 * this page means by a missing worklog. Here missing is simply: the week
 * expected a day from this person and they have not recorded it. Approvals
 * live on `/manager/worklog`, where the decision can actually be taken.
 */

import { useCallback, useMemo } from "react";
import {
  ButtonLink,
  Card,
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
import { Avatar } from "@/app/_components/AccountDialogs";
import { apiGet, useLoad } from "@/app/_lib/api";
import { useUniversityToday } from "@/app/_lib/zone";
import { formatDayAs } from "@/app/_lib/format";
import {
  IconActivity,
  IconAlert,
  IconAnalytics,
  IconCalendar,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconLearning,
  IconOverview,
  IconReport,
  IconUsers,
} from "@/app/_components/icons";
import type { Coverage, CoverageState } from "@/domain/worklog-coverage";
import { coverageState } from "@/domain/worklog-coverage";
import { formatInsightDuration } from "@/app/_components/PeriodSummary";
import type { InsightItem } from "@/app/_components/DayInsightCell";
import { weekOf } from "@/domain/periods";

/* ── Shapes ───────────────────────────────────────────────────────────────── */

type Row = {
  instructorId: string;
  name: string;
  avatarUrl: string | null;
  employeeCode: string | null;
  /** What people actually wrote down — the figure the sheet's hours column shows. */
  recordedMinutes: number;
  /** When they last wrote a day in this range, or null if they wrote none. */
  lastRecordedAt: string | null;
};

type Worklog = {
  period: { from: string; to: string };
  /** Everyone on the roster, including anyone with nothing in this window. */
  rosterTotal: number;
  instructors: Row[];
  /* Already in the response — `all=1` returns coverage for every row it returns
     and the tally over the whole matching roster. No second request, and no
     arithmetic of this page's own: these are the same figures the roster sheet
     and the instructor's own screen print. */
  coverage: Record<string, Coverage | null>;
  coverageTally: Record<CoverageState, number>;
};

/** What the read-only bulk insight endpoint answers with, per instructor. */
type ServedWeek = {
  status: "READY" | "PENDING" | "FAILED" | "EMPTY";
  insight: { items?: InsightItem[] | null; total_minutes?: number | null } | null;
};

type Insights = { insights: Record<string, ServedWeek | undefined> };

/* ── Reference decoration ─────────────────────────────────────────────────── */

/**
 * The pastel chip a Team Focus line carries.
 *
 * Cycled with the rank, exactly as the period tables cycle theirs. These
 * activity names come out of the extraction and are not a fixed vocabulary, so
 * an icon here cannot claim to MEAN teaching or preparation the way the
 * render's fixed five do — it is decoration that makes the list scannable.
 */
const FOCUS_CHIP = [
  "bg-ref-primary-soft text-ref-primary",
  "bg-ref-success-soft text-ref-success",
  "bg-ref-purple-soft text-ref-purple",
  "bg-ref-warning-soft text-ref-warning",
  "bg-ref-danger-soft text-ref-danger",
];
const FOCUS_ICON = [IconLearning, IconUsers, IconReport, IconCalendar, IconAnalytics];

/** How many rows each panel draws, matching the render. */
const ATTENTION_ROWS = 3;
const FOCUS_ROWS = 5;
const ACTIVITY_ROWS = 5;

/* ── The page ─────────────────────────────────────────────────────────────── */

export default function ManagerDashboardPage() {
  const today = useUniversityToday();

  /* The product's week everywhere: Monday to Sunday, from the one helper that
     decides it. A dashboard with its own idea of where a week starts would
     disagree with the sheet it links to. */
  const week = useMemo(() => weekOf(today), [today]);
  const from = week[0]!;
  const to = week[week.length - 1]!;

  const loadRoster = useCallback(
    () =>
      apiGet<Worklog>(
        `/api/manager/worklog?from=${from}&to=${to}&all=1&rows=cells`,
        "Could not load your team.",
      ),
    [from, to],
  );
  const roster = useLoad(loadRoster, `mgr-week:${from}`);

  /* Whatever weekly insight the roster ALREADY has. Read-only by construction:
     this endpoint calls no model on any path, so opening the dashboard cannot
     start a generation for anybody. A person with no stored week simply
     contributes nothing to the totals below, which is the honest answer. */
  const loadInsights = useCallback(
    () =>
      apiGet<Insights>(
        `/api/manager/worklog/insights?scope=WEEK&from=${from}&to=${to}`,
        "Could not read this week's insights.",
      ).catch(() => ({ insights: {} }) as Insights),
    [from, to],
  );
  const insightData = useLoad(loadInsights, `mgr-week-insights:${from}`);

  const rows = useMemo(() => roster.data?.instructors ?? [], [roster.data]);
  const coverage = useMemo(() => roster.data?.coverage ?? {}, [roster.data]);
  const insights = useMemo(() => insightData.data?.insights ?? {}, [insightData.data]);

  /* ── The four figures ───────────────────────────────────────────────────
   * Every one of them is read from the payload rather than counted here.
   * `coverageTally` is computed server-side over the WHOLE matching roster, so
   * it does not change when the page size does. */
  const tally = roster.data?.coverageTally ?? null;
  const teamHours = useMemo(
    () => rows.reduce((n, r) => n + (r.recordedMinutes ?? 0), 0),
    [rows],
  );

  /* ── Who needs chasing ──────────────────────────────────────────────────
   * Everybody the week expected a day from who has not filed one, worst first.
   * Nobody is invented and nobody is filtered out for looking inactive: the
   * coverage service has already excluded holidays, leave, non-working days and
   * anyone who had left, so a name here is a name that genuinely owes a day. */
  const attention = useMemo(() => {
    return rows
      .map((row) => ({ row, cover: coverage[row.instructorId] ?? null }))
      .filter((x) => (x.cover?.missingDates.length ?? 0) > 0)
      .sort(
        (a, b) =>
          (b.cover?.missingDates.length ?? 0) - (a.cover?.missingDates.length ?? 0) ||
          a.row.name.localeCompare(b.row.name),
      )
      .slice(0, ATTENTION_ROWS);
  }, [rows, coverage]);

  /* ── Where the week went ────────────────────────────────────────────────
   * The team's activity lines, added up.
   *
   * Every line comes from a stored weekly insight that already existed; the
   * durations are summed here by activity name and nothing else is derived.
   * This is arithmetic over data the roster sheet already shows per person —
   * not a new reading of anybody's work, and not a new source of truth. */
  const focus = useMemo(() => {
    const byActivity = new Map<string, number>();
    for (const row of rows) {
      const served = insights[row.instructorId];
      if (served?.status !== "READY") continue;
      for (const item of served.insight?.items ?? []) {
        const name = item.activity?.trim();
        if (!name) continue;
        byActivity.set(name, (byActivity.get(name) ?? 0) + (item.durationMinutes ?? 0));
      }
    }
    return [...byActivity.entries()]
      .map(([activity, minutes]) => ({ activity, minutes }))
      .filter((x) => x.minutes > 0)
      .sort((a, b) => b.minutes - a.minutes || a.activity.localeCompare(b.activity))
      .slice(0, FOCUS_ROWS);
  }, [rows, insights]);

  /* The bar is a proportion of the BIGGEST line, not of the week's total. It
     exists to make the ranking readable at a glance; the hours beside it are
     the fact. Never a score. */
  const focusMax = focus.length > 0 ? focus[0]!.minutes : 0;

  /* ── The roster, by what they recorded ──────────────────────────────────
   * Only people who wrote something this week: a row of dashes says nothing the
   * Needs Attention panel above has not already said better. */
  const recent = useMemo(() => {
    return rows
      .filter((r) => (r.recordedMinutes ?? 0) > 0)
      .sort((a, b) => b.recordedMinutes - a.recordedMinutes || a.name.localeCompare(b.name))
      .slice(0, ACTIVITY_ROWS)
      .map((row) => {
        const served = insights[row.instructorId];
        const top =
          served?.status === "READY"
            ? [...(served.insight?.items ?? [])].sort(
                (a, b) => (b.durationMinutes ?? 0) - (a.durationMinutes ?? 0),
              )[0]?.activity
            : undefined;
        return { row, cover: coverage[row.instructorId] ?? null, top: top ?? null };
      });
  }, [rows, coverage, insights]);

  if (roster.error && !roster.data) {
    return (
      <div>
        <PageHeader
          title="Manager Dashboard"
          description="Monitor your team. Spot gaps. Support instructors."
        />
        <ErrorState message={roster.error} onRetry={roster.reload} />
      </div>
    );
  }

  const loading = roster.loading && !roster.data;

  return (
    /* ── Gutters, page-locally ─────────────────────────────────────────────
     * The shell lays every screen out on a 40px gutter and 28px of top
     * padding. The render this page was built against uses 32px and 21px.
     *
     * 16px, not 32: the owner looked at the real thing on a laptop and the band
     * down each side read as waste rather than as margin. The render is 1672px
     * wide, where 32px is a fifth of a card's width; on a 1440px screen the
     * same 32px is a quarter of one, and the cards are what people are trying
     * to read. So the gutter is halved and the width goes to them.
     *
     * Done by pulling this page back out rather than by changing the shell,
     * which would move every other screen in the product. */
    <div className="lg:-mx-6 lg:-mt-[9px]">
      {/* On desktop the bar draws the title and this renders an empty spacer,
          whose margin pushed the whole page 16px below the render. Cancelled
          here only — `PageHeader` is shared and every other screen keeps it. */}
      <div className="lg:-mb-4">
        <PageHeader
          title="Manager Dashboard"
          description="Monitor your team. Spot gaps. Support instructors."
        />
      </div>

      {/* ── The four figures ─────────────────────────────────────────────
          Roster size first because every other number on the row is read
          against it, then the week split into in and outstanding, then the
          hours behind it.

          Note what is NOT claimed: the hours card carries no month comparison.
          This row is about THIS WEEK, and a "vs last month" line under a weekly
          figure is two periods in one card. */}
      {loading ? (
        <StatGridSkeleton tiles={4} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatTile
            size="lg"
            icon={<IconUsers size={28} />}
            chip="primary"
            label="Team Members"
            value={roster.data?.rosterTotal ?? 0}
            hint="Active instructors"
          />
          <StatTile
            size="lg"
            icon={<IconCheck size={28} />}
            chip="success"
            label="Complete Worklogs"
            value={tally?.COMPLETE ?? 0}
            hint="Submitted this week"
          />
          <StatTile
            size="lg"
            icon={<IconAlert size={28} />}
            chip="warning"
            label="Missing Worklogs"
            value={tally?.MISSING ?? 0}
            hint="Haven&rsquo;t submitted"
          />
          <StatTile
            size="lg"
            icon={<IconClock size={28} />}
            chip="purple"
            label="Total Team Hours"
            value={formatInsightDuration(teamHours) || "0 hr"}
            hint="This week"
          />
        </div>
      )}

      {/* ── Who needs chasing, and what the week went on ──────────────────
          Roughly 56/42 in the render, which is the split that lets an
          instructor row read on one line on the left while the focus list
          keeps its bars readable on the right. */}
      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.34fr)_minmax(0,1fr)]">
        {/* ── Needs Attention ───────────────────────────────────────────── */}
        <Card className="flex flex-col">
          <div className="flex items-center justify-between gap-3 px-6 pb-3 pt-4">
            <div className="flex items-center gap-2.5">
              <IconAlert size={20} className="text-ref-danger" />
              <h2 className="text-[1.12rem] font-bold tracking-tight text-ref-ink">
                Needs Attention
              </h2>
            </div>
            <ButtonLink
              href="/manager/worklog"
              variant="ghost"
              size="sm"
              className="text-ref-primary"
            >
              View All
            </ButtonLink>
          </div>

          <div className="flex flex-col gap-3 px-6 pb-5">
            {loading ? (
              <TableSkeleton rows={3} cols={1} />
            ) : attention.length === 0 ? (
              <NothingToDo
                icon={<IconCheck size={24} />}
                title="No worklogs need attention"
                body="Everyone the week expected a day from has filed it."
              />
            ) : (
              attention.map(({ row, cover }) => {
                const missing = cover?.missingDates ?? [];
                return (
                  <div
                    key={row.instructorId}
                    className="flex items-center gap-3 rounded-ref-card border border-ref-line px-3.5 py-3 2xl:gap-4 2xl:px-4 2xl:py-3.5"
                  >
                    {/* 44px, not the render's 48: `Avatar` sizes itself with an
                        inline style, so a responsive utility class cannot win
                        against it, and one size that fits both widths beats a
                        class that silently does nothing. */}
                    <Avatar name={row.name} avatarUrl={row.avatarUrl} size={44} />

                    {/* ── Sized by its CONTENT, not by a share ──────────────
                        This block was a hard 10.5rem, then a flex share. Both
                        were wrong for the same reason: a name is short, so the
                        column kept whatever it did not use and left a band of
                        empty space between "0 of 5 worklogs" and the pill —
                        while the pill, which is the longest thing in the row,
                        wrapped for want of exactly that width.

                        It now takes what it needs and no more, capped so a very
                        long name truncates rather than pushing the pill out.
                        Everything left over goes to the block that has
                        something to say with it. */}
                    <div className="min-w-0 max-w-[11rem] shrink-0">
                      <p className="truncate text-[0.97rem] font-bold text-ref-ink 2xl:text-[1.02rem]">
                        {row.name}
                      </p>
                      <p className="tabular text-[0.88rem] text-ref-ink-2">
                        {cover?.coveredDays ?? 0} of {cover?.expectedDays ?? 0} worklogs
                      </p>
                    </div>

                    <div className="min-w-0 flex-1">
                      {/* ── As many dates as the render shows, and no more ───
                          One missing day is named. Two are both named. Three or
                          more name the FIRST and count the rest — which is what
                          keeps the pill on one line.

                          Listing two of five instead ran the pill onto a second
                          line at laptop widths, and a two-line pill pushes every
                          row taller for no extra information: the line beneath
                          already says how many are pending, and the dates
                          themselves are one click away. */}
                      <span className="inline-flex items-center rounded-full bg-ref-danger-soft px-2.5 py-1 text-[0.82rem] font-semibold leading-snug text-ref-danger 2xl:px-3 2xl:text-[0.86rem]">
                        Missing{" "}
                        {missing.length <= 2
                          ? missing.map(shortDay).join(", ")
                          : `${shortDay(missing[0]!)} +${missing.length - 1}`}
                      </span>
                      <p className="mt-1.5 text-[0.82rem] leading-snug text-ref-ink-3 2xl:text-[0.85rem]">
                        {missing.length === 1
                          ? "1 worklog pending this week."
                          : `${missing.length} worklogs pending this week.`}
                      </p>
                    </div>

                    <ButtonLink
                      href={`/manager/instructors/${row.instructorId}/report`}
                      variant="secondary"
                      size="sm"
                      className="shrink-0 border-ref-primary/25 bg-ref-primary-soft/40 font-semibold text-ref-primary"
                    >
                      View Worklog
                    </ButtonLink>
                  </div>
                );
              })
            )}
          </div>
        </Card>

        {/* ── Team Focus This Week ──────────────────────────────────────── */}
        <Card className="flex flex-col">
          <div className="flex items-center justify-between gap-3 px-6 pb-3 pt-4">
            <div className="flex items-center gap-2.5">
              <IconAnalytics size={20} className="text-ref-primary" />
              <h2 className="text-[1.12rem] font-bold tracking-tight text-ref-ink">
                Team Focus This Week
              </h2>
            </div>
            {/* The period this panel covers. Stated rather than selectable:
                the whole page is this week, and a control that changed only
                this card would put two periods on one screen. */}
            <span className="shrink-0 rounded-ref-control border border-ref-line px-3 py-1.5 text-[0.84rem] font-medium text-ref-ink-2">
              This Week
            </span>
          </div>

          <div className="flex flex-1 flex-col justify-center gap-0.5 px-6 pb-5">
            {loading || insightData.loading ? (
              <TableSkeleton rows={5} cols={1} />
            ) : focus.length === 0 ? (
              <NothingToDo
                icon={<IconOverview size={24} />}
                title="No team activity recorded this week"
                body="Activities appear here once this week's worklogs have been read."
              />
            ) : (
              focus.map((line, i) => {
                const Glyph = FOCUS_ICON[i % FOCUS_ICON.length]!;
                const pct = focusMax > 0 ? Math.max(6, (line.minutes / focusMax) * 100) : 0;
                return (
                  <div key={line.activity} className="flex items-center gap-3.5 py-2">
                    <span
                      aria-hidden
                      className="tabular grid size-8 shrink-0 place-items-center rounded-full border border-ref-line text-[0.85rem] font-semibold text-ref-ink-2"
                    >
                      {i + 1}
                    </span>
                    <span
                      aria-hidden
                      className={`grid size-11 shrink-0 place-items-center rounded-full ${FOCUS_CHIP[i % FOCUS_CHIP.length]}`}
                    >
                      <Glyph size={20} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-3">
                        <p className="truncate text-[0.98rem] font-semibold text-ref-ink">
                          {line.activity}
                        </p>
                        <span className="tabular shrink-0 text-[1.02rem] font-bold text-ref-ink">
                          {formatInsightDuration(line.minutes)}
                        </span>
                      </div>
                      {/* Decoration, not a score: width is this line against the
                          biggest line, and the hours beside it are the fact. */}
                      <span
                        aria-hidden
                        className="mt-1.5 block h-2 w-full overflow-hidden rounded-full bg-ref-line"
                      >
                        <span
                          className="block h-full rounded-full bg-ref-primary"
                          style={{ width: `${pct}%` }}
                        />
                      </span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Card>
      </div>

      {/* ── The roster, in one table ──────────────────────────────────────── */}
      <Card className="mt-4">
        <div className="flex items-center justify-between gap-3 px-6 pb-3 pt-4">
          <div className="flex items-center gap-2.5">
            <IconActivity size={20} className="text-ref-primary" />
            <h2 className="text-[1.12rem] font-bold tracking-tight text-ref-ink">
              Recent Team Activity
            </h2>
          </div>
          <ButtonLink
            href="/manager/worklog"
            variant="ghost"
            size="sm"
            className="text-ref-primary"
          >
            View All Activity
            <IconChevronRight size={16} />
          </ButtonLink>
        </div>

        {loading ? (
          <TableSkeleton rows={5} cols={5} />
        ) : recent.length === 0 ? (
          <div className="px-6 pb-6">
            <NothingToDo
              icon={<IconOverview size={24} />}
              title="Nothing recorded this week"
              body="Days appear here as your team writes them up."
            />
          </div>
        ) : (
          <TableWrap>
            <Table
              caption="What each instructor recorded this week, highest first."
              stickyFirstColumn={false}
            >
              <THead
                columns={[
                  { label: "Name" },
                  { label: "Hours" },
                  { label: "Coverage" },
                  { label: "Top Work" },
                  { label: "Last Activity" },
                ]}
              />
              <TBody>
                {recent.map(({ row, cover, top }) => (
                  <TR key={row.instructorId}>
                    <TD strong>
                      <span className="flex items-center gap-3">
                        <Avatar name={row.name} avatarUrl={row.avatarUrl} size={32} />
                        <span className="truncate">{row.name}</span>
                      </span>
                    </TD>
                    <TD>
                      <span className="tabular font-semibold">
                        {formatInsightDuration(row.recordedMinutes) || "0 hr"}
                      </span>
                    </TD>
                    {/* Worklog coverage — the same two counts every other screen
                        prints, never an attendance or performance figure. */}
                    <TD>
                      <span className="flex items-center gap-3">
                        <span className="tabular shrink-0 whitespace-nowrap text-ref-ink-2">
                          {cover?.coveredDays ?? 0} of {cover?.expectedDays ?? 0}
                        </span>
                        <CoverageBar cover={cover} />
                      </span>
                    </TD>
                    <TD>
                      {top ? (
                        <span className="truncate text-ref-ink-2">{top}</span>
                      ) : (
                        <span className="text-ref-ink-3">&mdash;</span>
                      )}
                    </TD>
                    <TD>
                      {row.lastRecordedAt ? (
                        <span className="tabular whitespace-nowrap text-ref-ink-2">
                          {writtenAt(row.lastRecordedAt)}
                        </span>
                      ) : (
                        <span className="text-ref-ink-3">&mdash;</span>
                      )}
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

/* ── Pieces ───────────────────────────────────────────────────────────────── */

/**
 * A panel with nothing in it, at the size it would have had something.
 *
 * The two cards on the second row sit side by side, and a card that shrank to
 * its message would drag the other one's height with it. So an empty panel
 * keeps the row's shape and says plainly why it is empty.
 */
function NothingToDo({
  icon,
  title,
  body,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
}) {
  return (
    <div className="flex min-h-[16rem] flex-col items-center justify-center gap-2 px-6 text-center">
      <span
        aria-hidden
        className="grid size-14 place-items-center rounded-full bg-ref-primary-soft text-ref-primary"
      >
        {icon}
      </span>
      <p className="mt-1 text-[1rem] font-bold text-ref-ink">{title}</p>
      <p className="max-w-[22rem] text-[0.88rem] leading-relaxed text-ref-ink-3">{body}</p>
    </div>
  );
}

/**
 * The coverage bar beside the counts.
 *
 * Colour carries the state the counts already state — complete, short, or no
 * configured week — so the row does not depend on colour alone to be read.
 */
function CoverageBar({ cover }: { cover: Coverage | null }) {
  const expected = cover?.expectedDays ?? 0;
  const pct = expected > 0 ? Math.min(100, ((cover?.coveredDays ?? 0) / expected) * 100) : 0;
  const state = coverageState(cover);
  const fill =
    state === "COMPLETE" ? "bg-ref-success" : state === "MISSING" ? "bg-ref-warning" : "bg-ref-line";
  return (
    <span
      aria-hidden
      className="block h-2 w-[10.5rem] shrink-0 overflow-hidden rounded-full bg-ref-line"
    >
      <span className={`block h-full rounded-full ${fill}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

/* ── Formatting ───────────────────────────────────────────────────────────── */

const shortDay = (iso: string) =>
  formatDayAs(iso, { weekday: "short", day: "numeric", month: "short" });

/** "5 Sept 2026, 10:25 am" — when the day was last written, not the day it covers. */
function writtenAt(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "—";
  const day = formatDayAs(at.toISOString().slice(0, 10), {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  const time = at.toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  });
  return `${day}, ${time}`;
}
