"use client";

/**
 * Instructor Details — one person, read by somebody who is not them.
 *
 * ── What this replaces ────────────────────────────────────────────────────
 * `InstructorReport`: a name card above `TrackerReport`, which is the weekly
 * deliverable grid. That grid answers "how is the deliverable plan going",
 * which is a real question and still has its own screen; it is not the question
 * a manager opening a person's row is asking. They want what this person
 * recorded, over a period they choose, in the same three readings the person
 * themselves gets — day, week, month.
 *
 * ── The same components the instructor's own screen uses ──────────────────
 * `PeriodMetrics`, `PeriodSummary` and `DayInsightCell` are imported, not
 * reimplemented. A manager and the instructor must be looking at ONE reading of
 * a period; a second component drawing the same period is how a manager's "38
 * hr" ends up over an instructor's "36 hr".
 *
 * ── Read-only, and free ───────────────────────────────────────────────────
 * Every insight on this page comes from `/api/manager/worklog/insights`, which
 * calls no model on any path. `canGenerate` and `autoGenerate` are off
 * everywhere below, so opening somebody's month cannot start a generation.
 * That is the same rule the roster sheet obeys, for the same reason: browsing
 * must not spend the budget.
 *
 * ── And no controls that do not exist ─────────────────────────────────────
 * No Send Reminder, no Add Note, no Contact, no Export Instructor Data. The
 * reference for this screen carries some of them; this repository has no such
 * action reachable from here, and a button that looks real and does nothing is
 * worse than an absent one.
 */

import { useCallback, useMemo, useState } from "react";
import {
  IconClock,
  IconDownload,
  IconInsight,
  IconOverview,
  IconUniversity,
  IconUser,
} from "@/app/_components/icons";
import {
  Avatar,
  Button,
  ButtonLink,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  FilterBar,
  SegmentedTabs,
  StatusPill,
  Table,
  TableSkeleton,
  TableWrap,
  TBody,
  TD,
  THead,
  TR,
} from "@/app/_components/ui";
import {
  PeriodSummary,
  summaryLines,
  coverageLabel,
  coverageMetricLabel,
  formatInsightDuration,
  type Coverage,
} from "@/app/_components/PeriodSummary";
import { CoverageRing } from "@/app/_components/CoverageRing";
import { DayInsightCell, type ServedDay, type ServedPeriod } from "@/app/_components/DayInsightCell";
import { NOTHING, workingHours } from "@/domain/worklog-report";
import { buildDayRow, type DayEntry } from "@/domain/worklog-day-rows";
import { addDays, mondayOf } from "@/domain/periods";
import { formatDayAs } from "@/app/_lib/format";
import { apiGet, apiSend, useLoad } from "@/app/_lib/api";
import { useToast } from "@/app/_components/interactive";
import { useUniversityToday } from "@/app/_lib/zone";

/* ── The period being read ────────────────────────────────────────────────── */

type View = "day" | "week" | "month";

/** The dates a view covers, from the date it is anchored on. */
function rangeOf(view: View, at: string): { from: string; to: string } {
  if (view === "day") return { from: at, to: at };
  if (view === "week") {
    const monday = mondayOf(at);
    return { from: monday, to: addDays(monday, 6) };
  }
  const d = new Date(`${at}T00:00:00.000Z`);
  return {
    from: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10),
    to: new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10),
  };
}

/** One step forward or back, in the unit the view is about. */
function step(view: View, at: string, by: 1 | -1): string {
  if (view === "day") return addDays(at, by);
  if (view === "week") return addDays(at, by * 7);
  const d = new Date(`${at}T00:00:00.000Z`);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + by, 1)).toISOString().slice(0, 10);
}

function periodLabel(view: View, at: string): string {
  const { from, to } = rangeOf(view, at);
  if (view === "day") {
    return formatDayAs(from, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  }
  if (view === "month") return formatDayAs(from, { month: "long", year: "numeric" });
  return `${formatDayAs(from, { day: "numeric", month: "short" })} – ${formatDayAs(to, {
    day: "numeric",
    month: "short",
    year: "numeric",
  })}`;
}

/** "Tue, 26 Aug 2025" — a missing day is named in full, because it is acted on. */
const longDay = (iso: string) =>
  formatDayAs(iso, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

/* ── Shapes ───────────────────────────────────────────────────────────────── */

/** The one row of `/api/manager/worklog` this page asks for. */
type RosterRow = {
  instructorId: string;
  notes: Record<string, string>;
  activities: Array<DayEntry & { date: string }>;
};

export type DetailInstructor = {
  id: string;
  /** For the per-instructor CSV, which is a university-scoped export. */
  universityId: string;
  employeeCode: string | null;
  universityName: string | null;
  managerName: string | null;
  user: { name: string; email: string; isActive: boolean; avatarUrl?: string | null };
};

/* ── The screen ───────────────────────────────────────────────────────────── */

export function InstructorDetails({ instructor }: { instructor: DetailInstructor }) {
  const today = useUniversityToday();
  const [view, setView] = useState<View>("week");
  const [anchor, setAnchor] = useState<string | null>(null);
  const at = anchor ?? today;

  const { from, to } = useMemo(() => rangeOf(view, at), [view, at]);
  const scope = view === "day" ? "DAY" : view === "week" ? "WEEK" : "MONTH";
  const id = instructor.id;

  /* ── Coverage ───────────────────────────────────────────────────────────
   * Its own read, deliberately — arithmetic over the record and the calendar,
   * no model on any path, and it must be right even when the insight is pending
   * or failed. The endpoint answers for the whole authorised roster and this
   * page takes the one person out of it, which is exactly what the period card
   * does when it is left to read its own. */
  const coverageLoad = useCallback(
    () =>
      apiGet<{ coverage: Record<string, Coverage> }>(
        `/api/worklog/coverage?from=${from}&to=${to}`,
        "Could not read coverage.",
      ).catch(() => ({ coverage: {} as Record<string, Coverage> })),
    [from, to],
  );
  const coverageData = useLoad(coverageLoad, `instructor-details-cover:${id}:${from}:${to}`);
  const coverage = coverageData.data?.coverage?.[id] ?? null;

  /* ── The insight, READ-ONLY ─────────────────────────────────────────────
   * `/api/manager/worklog/insights` never calls a model, on any path. Asking
   * `/api/instructors/:id/insight` instead would be a generation for a WEEK or
   * a MONTH — the matrix in `insights/access` permits a manager one — and
   * opening somebody's page must not spend the budget. `ids=` narrows the bulk
   * read to this one person; it is intersected with the caller's roster on the
   * server, so it can never widen anything. */
  const insightLoad = useCallback(
    () =>
      apiGet<{ insights: Record<string, ServedDay | ServedPeriod> }>(
        `/api/manager/worklog/insights?scope=${scope}&from=${from}&to=${to}&ids=${id}`,
        "Could not read this period.",
      ).catch(() => ({ insights: {} as Record<string, ServedDay | ServedPeriod> })),
    [scope, from, to, id],
  );
  const insightData = useLoad(insightLoad, `instructor-details-insight:${id}:${scope}:${from}`);
  const served = insightData.data?.insights?.[id] ?? null;

  /* ── The raw day, for the Day view only ─────────────────────────────────
   * The four boxes the instructor filled in, exactly as they were filed. A week
   * or a month never asks for them: that is the whole point of the three
   * scopes, and fetching a month of raw rows to show a summary of them would be
   * work nobody reads. */
  const daysLoad = useCallback(async () => {
    if (view !== "day") return null;
    const res = await apiGet<{ instructors: RosterRow[] }>(
      `/api/manager/worklog?from=${from}&to=${to}&instructorId=${id}&limit=1`,
      "Could not read this day.",
    );
    return res.instructors[0] ?? null;
  }, [view, from, to, id]);
  const daysData = useLoad(daysLoad, `instructor-details-day:${id}:${from}:${view}`);

  /* ── Where the hours figure comes from, per scope ───────────────────────
   * A WEEK or a MONTH takes it from the stored period insight, which is the
   * only place a period's total exists.
   *
   * A DAY takes it from the RAW record instead — the same `workingMinutes` the
   * Worklog Details table below prints and totals. The day's insight would be a
   * second source, and a worse one: an unread day is PENDING with
   * `total_minutes` of zero, which would put "0 hr" in the metric card above a
   * table showing eight hours of work. The raw record is true whether or not
   * anything has read it. */
  const recordedMinutes =
    scope === "DAY"
      ? (daysData.data?.activities ?? []).reduce((n, a) => n + a.workingMinutes, 0)
      : ((served as ServedPeriod | null)?.insight?.total_minutes ?? 0);
  const daysLogged = scope === "DAY" ? 0 : ((served as ServedPeriod | null)?.insight?.days_logged ?? 0);

  const missing = coverage?.missingDates ?? [];

  /* The heaviest few lines of the stored period insight, in the order the
     aggregation already returns them. Nothing is re-ranked here. */
  const topActivities = useMemo(() => {
    const period = served as ServedPeriod | null;
    if (scope === "DAY" || period?.status !== "READY") return [];
    return summaryLines(period.insight?.items ?? [], scope === "MONTH" ? "MONTH" : "WEEK")
      .filter((l) => l.minutes > 0)
      .slice(0, 3);
  }, [served, scope]);
  const topMax = Math.max(1, ...topActivities.map((l) => l.minutes));
  /* "This Week" / "This Month" / "This Day" reads wrong on a period the reader
     has stepped away from, so the noun names the UNIT rather than claiming it
     is the current one. */
  const periodNoun = view === "day" ? "This Day" : view === "week" ? "This Week" : "This Month";

  return (
    <div className="flex flex-col gap-4">
      {/* ── Who this is, and how their period went ───────────────────────
          One row, as the reference draws it: the person on the left, then the
          two facts that place them in the organisation, then the period's two
          figures — each block separated by a thin vertical rule rather than by
          a gap alone. */}
      <Card>
        <div className="flex flex-wrap items-center gap-y-5 px-6 py-5 [&>*+*]:border-l [&>*+*]:border-ref-line [&>*+*]:pl-7 [&>*]:pr-7">
          <div className="flex min-w-[15rem] flex-1 items-center gap-4">
            <Avatar
              name={instructor.user.name}
              avatarUrl={instructor.user.avatarUrl ?? null}
              size={68}
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="truncate text-[1.35rem] font-extrabold tracking-tight text-ref-ink">
                  {instructor.user.name}
                </h2>
                {!instructor.user.isActive ? <StatusPill status="FORMER" /> : null}
              </div>
              <p className="text-[0.88rem] text-ref-ink-2">Instructor</p>
              {instructor.employeeCode ? (
                <p className="tabular mt-1.5 inline-block rounded-[0.4rem] bg-ref-page px-2.5 py-1 text-[0.78rem] font-semibold text-ref-ink-2">
                  {instructor.employeeCode}
                </p>
              ) : null}
            </div>
          </div>

          <IdentityFact
            icon={<IconUser size={20} />}
            label="Manager"
            value={instructor.managerName ?? "Unassigned"}
          />
          <IdentityFact
            icon={<IconUniversity size={20} />}
            label="University"
            value={instructor.universityName ?? "\u2014"}
          />
          <IdentityFact
            icon={<IconClock size={20} />}
            label={`Total Hours ${periodNoun}`}
            value={formatInsightDuration(recordedMinutes) || "0 hr"}
          />

          <div className="flex items-center gap-3.5">
            <CoverageRing coverage={coverage} size={52} showPercent={false} />
            <div>
              <p className="text-[0.82rem] font-medium text-ref-ink-2">
                {coverageMetricLabel(coverage)}
              </p>
              <p className="tabular text-[1.25rem] font-extrabold leading-tight text-ref-ink">
                {coverageLabel(coverage, daysLogged)}
              </p>
              <p className="text-[0.78rem] text-ref-ink-3">
                {missing.length === 0
                  ? "nothing missing"
                  : missing.length === 1
                    ? "1 day missing"
                    : `${missing.length} days missing`}
              </p>
            </div>
          </div>
        </div>
        {!instructor.user.isActive ? (
          <div className="border-t border-ref-line px-6 py-3 text-[0.88rem] text-ref-ink-2">
            This person no longer has an active account. Their historical records are shown in
            full — leaving the organisation does not remove work they already did.
          </div>
        ) : null}
      </Card>

      {/* ── Which reading, over which period ─────────────────────────────
          The same bar every list screen in the product carries, holding the
          same segmented switch the instructor's own worklog uses. */}
      <FilterBar>
        <Field label="View">
          <SegmentedTabs
            label="View"
            value={view}
            onChange={(next) => {
              /* A view change is a change of question, and a new question is
                 asked about now — so the calendar returns to today rather than
                 carrying a date chosen while asking a different one. */
              setView(next);
              setAnchor(null);
            }}
            options={[
              { value: "day", label: "Day" },
              { value: "week", label: "Week" },
              { value: "month", label: "Month" },
            ]}
          />
        </Field>

        <Field label="Date range">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Previous ${view}`}
              onClick={() => setAnchor(step(view, at, -1))}
            >
              ←
            </Button>
            <span className="min-w-[13rem] text-center text-sm font-semibold text-content">
              {periodLabel(view, at)}
            </span>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Next ${view}`}
              onClick={() => setAnchor(step(view, at, 1))}
            >
              →
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setAnchor(today)}>
              Today
            </Button>
          </div>
        </Field>
      </FilterBar>

      {/* ── The period, and the two panels beside it ──────────────────────
          The reference puts the summary in a wide left column with a narrow
          right rail carrying what needs doing about it. */}
      {/* Column widths measured off 07-instructor-details: 632 / 400 / 285 of
          the 1316-wide content area. The middle column used to be wider at the
          summary's expense, which squeezed the activity table until its Time
          column was clipped by the card's own edge. */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.55fr)_minmax(0,0.98fr)_minmax(0,0.7fr)]">
        <div className="min-w-0">
          {view === "day" ? (
            <DayView
              instructorId={id}
              date={from}
              row={daysData.data ?? null}
              today={today}
              loading={daysData.loading && !daysData.data}
              error={daysData.error}
              onRetry={daysData.reload}
              served={(served as ServedDay | null) ?? null}
            />
          ) : (
            <Card>
              <CardHeader
                title={view === "week" ? "Weekly Summary" : "Monthly Summary"}
                description={`A breakdown of this instructor's ${
                  view === "week" ? "activities" : "work areas"
                }.`}
              />
              <CardBody>
                {insightData.loading && !insightData.data ? (
                  <TableSkeleton rows={4} cols={3} />
                ) : (
                  /* `canGenerate` off: this page reads what is stored and never
                     asks for one to be made. `served` is what the read-only bulk
                     endpoint returned, so the card renders it without a second
                     request of its own. */
                  <PeriodSummary
                    instructorId={id}
                    level={view === "week" ? "WEEK" : "MONTH"}
                    from={from}
                    to={to}
                    canGenerate={false}
                    served={(served as ServedPeriod | null) ?? null}
                    coverage={coverage}
                    showMetrics={false}
                  />
                )}
              </CardBody>
            </Card>
          )}
        </div>

        {/* ── The reading, and what the period leaned on ─────────────────
            The reference's centre column. Both halves come from the stored
            canonical insight this page already read — no second request, and
            nothing generated by opening the screen. */}
        <div className="flex min-w-0 flex-col gap-5">
          <Card>
            <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
              <div className="flex items-center gap-2.5">
                <IconInsight size={20} className="text-ref-primary" />
                <h2 className="text-[1.05rem] font-bold tracking-tight text-ref-ink">AI Insight</h2>
              </div>
              <span className="rounded-ref-control border border-ref-line px-3 py-1.5 text-[0.8rem] font-medium text-ref-ink-2">
                {periodNoun}
              </span>
            </div>
            <div className="px-6 pb-6 pt-2">
              <div className="flex gap-3 rounded-ref-card bg-ref-blue px-4 py-4">
                <span aria-hidden className="mt-0.5 shrink-0 text-ref-primary">
                  <IconOverview size={20} />
                </span>
                <p className="text-[0.9rem] leading-relaxed text-ref-ink-2">
                  <span className="tabular font-bold text-ref-ink">
                    {coverageLabel(coverage, daysLogged)}
                  </span>{" "}
                  {coverageMetricLabel(coverage).toLowerCase()} with{" "}
                  <span className="tabular font-bold text-ref-ink">
                    {formatInsightDuration(recordedMinutes) || "0 hr"}
                  </span>{" "}
                  recorded.
                </p>
              </div>

              {topActivities.length > 0 ? (
                <>
                  <p className="mt-5 text-[0.95rem] font-bold text-ref-ink">Top Activities</p>
                  <ol className="mt-3 flex flex-col gap-3">
                    {topActivities.map((line, i) => (
                      <li key={`${line.head}-${i}`} className="flex items-center gap-3">
                        <span className="tabular w-4 shrink-0 text-[0.85rem] text-ref-ink-3">
                          {i + 1}
                        </span>
                        <span
                          aria-hidden
                          className={`grid size-8 shrink-0 place-items-center rounded-[0.4rem] ${TOP_CHIP[i % TOP_CHIP.length]}`}
                        >
                          <IconInsight size={16} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[0.88rem] font-semibold text-ref-ink">
                            {line.head}
                          </span>
                          {/* A bar in proportion to the heaviest line, which is
                              the order the aggregation already returns. */}
                          <span className="mt-1 block h-1.5 w-full overflow-hidden rounded-full bg-ref-page">
                            <span
                              className={`block h-full rounded-full ${TOP_BAR[i % TOP_BAR.length]}`}
                              style={{
                                width: `${Math.max(6, Math.round((line.minutes / topMax) * 100))}%`,
                              }}
                            />
                          </span>
                        </span>
                        <span className="tabular shrink-0 text-[0.88rem] font-bold text-ref-ink">
                          {formatInsightDuration(line.minutes)}
                        </span>
                      </li>
                    ))}
                  </ol>
                </>
              ) : null}
            </div>
          </Card>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          {/* ── The days that were expected and are not there ────────────
              Only when there are some. A holiday, a weekly off, a leave day, a
              day before somebody started or after they left is not missing — it
              was never asked for, and `readWorklogCoverage` has already
              excluded it. */}
          {missing.length > 0 ? (
            <Card>
              <CardHeader
                title="Missing Worklog"
                description={`${missing.length} expected ${
                  missing.length === 1 ? "day has" : "days have"
                } no worklog in this period.`}
              />
              <CardBody>
                <ul className="flex flex-col gap-2">
                  {missing.map((d) => (
                    <li
                      key={d}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-danger/30 bg-danger-subtle px-3 py-2"
                    >
                      <span className="tabular text-sm font-semibold text-danger-text">
                        {longDay(d)}
                      </span>
                      {/* ── A real action ──────────────────────────────────
                          `POST /api/instructors/:id/remind` writes a
                          notification and nothing else: it creates no activity,
                          changes no hours and files no worklog. It refuses a day
                          that is already in, and its dedupe key carries the
                          date, so pressing it twice leaves one message.

                          It was omitted from this screen in an earlier pass on
                          the belief that it did not exist. It does. */}
                      <SendReminder instructorId={id} date={d} />
                    </li>
                  ))}
                </ul>
                <p className="mt-3 text-xs text-muted">
                  A reminder notifies the instructor. It does not submit or change anything on
                  their behalf.
                </p>
              </CardBody>
            </Card>
          ) : null}

          {/* ── Quick actions ───────────────────────────────────────────
              ONLY what this repository can actually do. The reference's rail
              also offers View Raw Worklog, View Full Logs and Add Note: the
              first two are this page's own Day tab under other names, and a
              manager may not write an instructor's day note — the server
              restricts that to the person themselves and to an admin — so
              neither is drawn. */}
          <Card>
            <CardHeader title="Quick Actions" />
            <CardBody>
              <div className="flex flex-col gap-2">
                <Button
                  variant="secondary"
                  onClick={() => setView("day")}
                  className="justify-start"
                >
                  <IconOverview size={16} />
                  View raw worklog by day
                </Button>
                {/* The tracker's own CSV, narrowed to this instructor by the
                    same `instructorId` the server authorises every other
                    instructor-scoped read with. `external` because a download
                    needs a real document request. */}
                <ButtonLink
                  external
                  variant="secondary"
                  href={`/api/universities/${instructor.universityId}/tracker?instructorId=${id}&month=${from.slice(0, 7)}&export=csv`}
                  className="justify-start"
                >
                  <IconDownload size={16} />
                  Export instructor data
                </ButtonLink>
              </div>
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}

/**
 * "You have not written up this day yet."
 *
 * One button, one call, and it reports what actually happened rather than
 * turning optimistic the moment it is pressed: the server refuses a day that
 * has since been filed, and a button that said "Sent" over that refusal would
 * be lying about a message nobody received.
 */
function SendReminder({ instructorId, date }: { instructorId: string; date: string }) {
  const toast = useToast();
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");

  return (
    <Button
      size="sm"
      variant="secondary"
      disabled={state !== "idle"}
      onClick={async () => {
        setState("sending");
        try {
          await apiSend(
            `/api/instructors/${instructorId}/remind`,
            "POST",
            { workDate: date },
            "Could not send that reminder.",
          );
          setState("sent");
          toast("success", `Reminder sent for ${longDay(date)}.`);
        } catch (e) {
          setState("idle");
          toast("danger", e instanceof Error ? e.message : "Could not send that reminder.");
        }
      }}
    >
      {state === "sent" ? "Reminder sent" : state === "sending" ? "Sending\u2026" : "Send Reminder"}
    </Button>
  );
}

/** One labelled fact in the identity row: a tinted icon, a label, a value. */
function IdentityFact({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center gap-3.5">
      <span
        aria-hidden
        className="grid size-11 shrink-0 place-items-center rounded-full bg-ref-primary-soft text-ref-primary"
      >
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-[0.82rem] font-medium text-ref-ink-2">{label}</p>
        <p className="truncate text-[1rem] font-bold text-ref-ink">{value}</p>
      </div>
    </div>
  );
}

/* ── The day ──────────────────────────────────────────────────────────────── */

/**
 * One day: what was written, then what was read from it.
 *
 * The four boxes are printed verbatim and are never parsed for display — this
 * is the raw record, and the reading of it is the card underneath. Keeping the
 * two apart, in that order, is what lets a manager check an interpretation
 * against the text it came from.
 */
function DayView({
  instructorId,
  date,
  row,
  today,
  loading,
  error,
  onRetry,
  served,
}: {
  instructorId: string;
  date: string;
  row: RosterRow | null;
  today: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  served: ServedDay | null;
}) {
  const day = useMemo(
    () =>
      buildDayRow({
        key: date,
        label: date,
        dates: [date],
        days: (row?.activities ?? []).map((a) => ({ ...a, logDate: a.date })),
        dayNotes: row?.notes ?? {},
        today,
      }),
    [date, row, today],
  );

  if (error) {
    return <ErrorState message="Unable to load this day" detail={error} onRetry={onRetry} />;
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader title="Worklog Details" />
        {loading ? (
          <div className="p-5">
            <TableSkeleton rows={2} cols={4} />
          </div>
        ) : day.days.length === 0 ? (
          <EmptyState
            title="No worklog submitted"
            description={
              day.state === "future"
                ? "This day has not happened yet."
                : "Nothing was recorded for this date."
            }
          />
        ) : (
          <TableWrap maxHeight="32rem">
            <Table caption="What was recorded on this day" stickyFirstColumn={false}>
              <THead
                columns={[
                  { label: "Deliverable" },
                  { label: "Deliverable Quantity", align: "right" },
                  { label: "Working Hours", align: "right" },
                  { label: "Remarks" },
                ]}
              />
              <TBody>
                {day.days.map((d) => (
                  <TR key={d.id}>
                    <TD strong className="whitespace-pre-line">
                      {d.deliverable || NOTHING}
                    </TD>
                    <TD align="right">{d.deliverableQuantity ?? NOTHING}</TD>
                    <TD align="right">{workingHours(d.workingMinutes)}</TD>
                    <TD className="whitespace-pre-line">
                      {(row?.notes?.[d.logDate] ?? d.remarks)?.trim() || NOTHING}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
        {day.days.length > 0 ? (
          <div className="flex items-baseline justify-between gap-3 border-t border-line px-5 py-3 text-sm">
            <span className="text-muted">Total recorded</span>
            <span className="tabular font-semibold text-content">
              {formatInsightDuration(day.totalMinutes) || "0 hr"}
            </span>
          </div>
        ) : null}
      </Card>

      <Card>
        <CardHeader title="AI Insight" />
        <CardBody>
          {/* Read-only on both flags. A manager's day is READ_ONLY in the
              generation matrix on the server too, so this could not generate
              even if it asked — the flags stop the request being made at all. */}
          <DayInsightCell
            instructorId={instructorId}
            scope="DAY"
            from={date}
            to={date}
            initial={null}
            canGenerate={false}
            autoGenerate={false}
            served={served}
          />
        </CardBody>
      </Card>
    </div>
  );
}

/** The reference cycles pastel chips and bars down Top Activities. */
const TOP_CHIP = [
  "bg-ref-primary-soft text-ref-primary",
  "bg-ref-success-soft text-ref-success",
  "bg-ref-purple-soft text-ref-purple",
];
const TOP_BAR = ["bg-ref-primary", "bg-ref-success", "bg-ref-purple"];
