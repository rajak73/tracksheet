"use client";

/**
 * The worklog sheet: what a roster recorded, in the report's own columns.
 *
 * ── One screen, two routes ────────────────────────────────────────────────
 * A manager sees their own roster here and an admin sees every instructor at
 * every university. That difference is decided ENTIRELY on the server —
 * `/api/manager/worklog` narrows by the caller's scope, and `narrowManager`
 * returns the whole network for a global one — so the two roles want the same
 * component, not two that must be kept in step. The only thing either route
 * supplies is the sentence under the title, because "your roster" and "every
 * university" are genuinely different claims.
 *
 * ── A monitoring screen, not an editor ────────────────────────────────────
 * An instructor's dashboard exists to RECORD work. This exists to READ it. So
 * there is no "add workload" and no correction anywhere on the page: a manager
 * filling in somebody else's timesheet would make the record of who did what
 * untrue, and the number a manager is themselves measured on is derived from
 * it. Correcting stays with the person whose record it is.
 *
 * ── The same table the instructor reads ───────────────────────────────────
 * Employee Name and Employee ID lead, and everything after them is computed by
 * the same `rollUp` the instructor's own sheet uses. A manager questioning a
 * figure and the person who recorded it are looking at one number rather than
 * two that happen to agree.
 *
 * ── Approvals sit above the range ─────────────────────────────────────────
 * A day held last Tuesday is still held today, so the queue ignores whatever
 * the calendar is pointing at. Until it is decided, nothing of that day is
 * recorded for the instructor.
 */

import { useCallback, useMemo, useState } from "react";
import {
  NOTHING,
  suppliedOr,
  workingHours,
} from "@/domain/worklog-report";
import {
  Button,
  ButtonLink,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  FilterBar,
  PageHeader,
  Pagination,
  SearchInput,
  SegmentedTabs,
  Select,
  StripStat,
  SummaryStrip,
  TableSkeleton,
} from "@/app/_components/ui";
import {
  IconAlert,
  IconCheck,
  IconDownload,
  IconSettings,
  IconUsers,
} from "@/app/_components/icons";
import { useToast } from "@/app/_components/interactive";
import { formatDayAs, formatDayShort } from "@/app/_lib/format";
import { apiGet, apiSend, fetchMe, useLoad } from "@/app/_lib/api";
import { useUniversityToday } from "@/app/_lib/zone";
import {
  type ManagerPeriod,
  type ManagerPerson,
  type SheetSort,
} from "@/app/_components/ManagerSheet";
import { RosterTable } from "@/app/_components/RosterTable";
import { buildDayRow, type DayEntry } from "@/domain/worklog-day-rows";
import type { ServedDay, ServedPeriod } from "@/app/_components/DayInsightCell";
import {
  formatInsightDuration,
  summaryLines,
  type Coverage,
  type CoverageState,
} from "@/app/_components/PeriodSummary";

/* ── Shapes ───────────────────────────────────────────────────────────────── */

type Row = {
  instructorId: string;
  name: string;
  /** Additive on the route; absent on an older cached payload. */
  email?: string | null;
  avatarUrl?: string | null;
  universityId?: string | null;
  universityName?: string | null;
  managerId?: string | null;
  managerName?: string | null;
  employeeCode: string | null;
  /** The engine's hours: recorded minutes with capacity rules applied. */
  totalHours: number;
  /** What people actually wrote down, and what the server sorts by. */
  recordedMinutes?: number;
  notes: Record<string, string>;
  /** What each office day was about, decided server-side — see `ManagerSheet`. */
  subjectByDate: Record<string, { code: string; label: string; carriedFrom: string | null } | null>;
  /**
   * One entry per DAY, in the four fields the form collects.
   *
   * The route still calls this `activities` and still sends day rows under it;
   * the name is the last thing left of a shape that used to be a list of clock
   * ranges each carrying a category, a parsed quantity and a review state.
   */
  activities: Array<DayEntry & { date: string }>;
};

type Approval = {
  id: string;
  workDate: string;
  submittedAt: string;
  instructorId: string;
  instructorName: string;
  employeeCode: string | null;
  bullets: string[];
};

type Worklog = {
  approvals: Approval[];
  period: { from: string; to: string };
  timezone: string | null;
  /** The authorised roster, before any narrowing — what a count is "of". */
  rosterTotal: number;
  /** Everyone the search, status and coverage filters left. Not this page. */
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  summary: { instructors: number };
  /* What the two organisation selects may offer, from the caller's own
     authorised roster. Optional so a response predating it still renders. */
  filters?: {
    universities: Array<{ id: string; name: string }>;
    managers: Array<{ id: string; name: string }>;
    hasUnassigned: boolean;
  };
  instructors: Row[];
  /** Coverage for the rows on this page, from the server's one reader. */
  coverage: Record<string, Coverage | null>;
  /** What the whole filtered roster looks like — never just this page. */
  coverageTally: Record<CoverageState, number>;
};


type View = "day" | "week" | "month";

/* ── Dates ────────────────────────────────────────────────────────────────── */

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00.000Z`);
  return addDays(iso, -((d.getUTCDay() + 6) % 7));
}

function monthGrid(iso: string): { from: string; to: string } {
  const d = new Date(`${iso}T00:00:00.000Z`);
  const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  // Whole weeks: a week cut off at the 1st is not comparable to the one beside it.
  return { from: mondayOf(first), to: addDays(mondayOf(last), 6) };
}



const shortDate = formatDayShort;

/* ── The page ─────────────────────────────────────────────────────────────── */

/**
 * A server row as the sheet wants it.
 *
 * Shared by the screen and by the export, which fetches its own rows: two
 * copies of this mapping would be two ways for a spreadsheet to disagree with
 * the table it was exported from.
 */
function toPeople(rows: Row[]): ManagerPerson[] {
  return rows.map((r) => ({
    instructorId: r.instructorId,
    name: r.name,
    employeeCode: r.employeeCode,
    notes: r.notes ?? {},
    subjectByDate: r.subjectByDate ?? {},
    // One row per date. An instructor with nothing filed still appears, with an
    // empty row, rather than vanishing from the roster.
    daysByDate: r.activities.reduce<Record<string, DayEntry>>((acc, a) => {
      acc[a.date] = { ...a, logDate: a.date };
      return acc;
    }, {}),
  }));
}

export function WorklogScreen({
  /** What the page is called. A manager reads their team, an admin the network. */
  title,
  /** What this screen covers, in the caller's own words. See the note above. */
  description,
  /**
   * Which roster this is.
   *
   * `organization` adds the Manager and University columns and the two selects
   * that filter on them. A manager's own roster is one university and one
   * manager by definition, so on `team` both would be a constant column and a
   * select with one option in it.
   *
   * It changes presentation only. WHO is in the answer is decided entirely by
   * the session's scope on the server — this prop cannot widen anything.
   */
  scope = "team",
}: {
  title: string;
  description: string;
  scope?: "team" | "organization";
}) {
  const [view, setView] = useState<View>("day");
  /* Today in the UNIVERSITY's zone. This read the BROWSER's, through a
   * hand-rolled `todayIso` the timezone audit missed — it searched for the name
   * `todayISO`, and this was spelled differently and defined locally. */
  const today = useUniversityToday();
  const [anchor, setAnchor] = useState<string | null>(null);
  /** The day being looked at: whatever was navigated to, else today. */
  const at = anchor ?? today;
  const [search, setSearch] = useState("");
  /**
   * Which coverage states the sheet is narrowed to.
   *
   * Local state beside `search` and `sort`, which is the convention this page
   * already uses — none of the three is in the URL, and putting one of them
   * there alone would make the page half-restorable in a way that reads as a
   * bug the first time a reader shares a link.
   */
  const [coverageFilter, setCoverageFilter] = useState<"all" | "missing" | "complete">("all");
  /* Name first, because a roster is usually read looking for somebody. Total
   * hours is the other question — who is light, who is buried — and the header
   * cycles through descending, ascending and back to name. */
  const [sort, setSort] = useState<SheetSort>("name");
  /**
   * Which page of the roster is on screen.
   *
   * ── Why the sheet pages at all ──────────────────────────────────────────
   * An administrator's authorised roster is the whole network. A month for all
   * of it was one JSON body carrying every person's every filed day and every
   * remark they wrote, to draw a table nobody scrolls to the end of.
   *
   * ── And why paging does not make any number on this screen smaller ──────
   * The search, the coverage filter, the sort and every count are computed by
   * the server over the WHOLE authorised roster, before the page is cut. What
   * arrives here is the rows to draw; what the page says about the roster comes
   * from `total` and `coverageTally`, which describe all of it. This component
   * no longer narrows or reorders anything, precisely so that it cannot narrow
   * a page and present the result as the roster.
   */
  const [page, setPage] = useState(1);
  /* Empty string means "all", which is what the select's own first option
     sends. Kept out of the query entirely rather than sent as a blank. */
  const [universityFilter, setUniversityFilter] = useState("");
  const [managerFilter, setManagerFilter] = useState("");
  const toast = useToast();

  const range = useMemo(() => {
    if (view === "day") return { from: at, to: at };
    if (view === "week") {
      const monday = mondayOf(at);
      return { from: monday, to: addDays(monday, 6) };
    }
    return monthGrid(at);
  }, [view, at]);

  /* Every narrowing goes to the server, because between them they decide which
   * instructors are in the answer at all — and therefore what "showing 3 of 28"
   * counts, which of them the totals are over, and who is on this page. */
  const narrowing = useMemo(() => {
    const p = new URLSearchParams({ from: range.from, to: range.to });
    if (search.trim()) p.set("search", search.trim());
    if (coverageFilter !== "all") p.set("coverage", coverageFilter);
    /* Server-side, with everything else here. They are part of what decides who
       is in the answer, so they must be applied before the count and before the
       page — a filter applied in the browser would leave "showing 50 of 1,200"
       describing a roster the table is no longer showing. */
    if (universityFilter) p.set("universityId", universityFilter);
    if (managerFilter) p.set("managerId", managerFilter);
    p.set("sort", sort);
    return p;
  }, [range, search, coverageFilter, sort, universityFilter, managerFilter]);

  const query = useMemo(() => {
    const p = new URLSearchParams(narrowing);
    p.set("page", String(page));
    return p.toString();
  }, [narrowing, page]);

  /* Back to the first page whenever the question changes. Staying on page four
     of a list that has just been re-filtered shows an empty table and reads as
     "nobody matched", which is a different answer from "not on this page".

     Adjusted during render rather than in an effect. An effect would render the
     new question against the old page number first and correct it afterwards —
     one wasted request for a page that may not exist, and a visible flash of
     the wrong rows. This is React's documented pattern for resetting state when
     a prop or a derived key changes, and it covers period navigation too,
     because the range is part of the key. */
  const narrowingKey = narrowing.toString();
  const [pagedFor, setPagedFor] = useState(narrowingKey);
  if (pagedFor !== narrowingKey) {
    setPagedFor(narrowingKey);
    setPage(1);
  }

  const load = useCallback(
    () => apiGet<Worklog>(`/api/manager/worklog?${query}`, "Could not load the worklog."),
    [query],
  );
  const { data, error, loading, reload } = useLoad(load, `worklog:${query}`);

  /* ── The insights for the people on this page, in ONE request ───────────
   *
   * An insight belongs to the person whose worklog it summarises, not to
   * whoever is looking at it, so this reads the canonical rows and hands them
   * to the sheet. The cells render what they were given without a request each
   * — a roster of hundreds would otherwise be hundreds of them.
   *
   * It asks about the rows actually being drawn. The server intersects those
   * ids with the caller's authorised roster before reading anything, so naming
   * somebody else's instructor narrows the answer rather than widening it.
   *
   * Read-only on the server: nothing on this path can start a generation,
   * whatever the viewer's role. */
  const insightScope: "DAY" | "WEEK" | "MONTH" =
    view === "day" ? "DAY" : view === "week" ? "WEEK" : "MONTH";
  const pageIds = useMemo(
    () => (data?.instructors ?? []).map((r) => r.instructorId).join(","),
    [data],
  );
  const insightLoad = useCallback(
    () =>
      pageIds === ""
        ? Promise.resolve({ insights: {} as Record<string, ServedDay | ServedPeriod> })
        : apiGet<{ insights: Record<string, ServedDay | ServedPeriod> }>(
            `/api/manager/worklog/insights?from=${range.from}&to=${range.to}&scope=${insightScope}&ids=${pageIds}`,
            "Could not load the insights.",
          ).catch(() => ({ insights: {} as Record<string, ServedDay | ServedPeriod> })),
    [range.from, range.to, insightScope, pageIds],
  );
  const { data: insightData } = useLoad(
    insightLoad,
    `worklog-insights:${range.from}:${range.to}:${insightScope}:${pageIds}`,
  );

  /* ── Coverage arrives with the roster, not beside it ─────────────────────
   *
   * It used to be a second request for the whole roster, filtered and tallied
   * here. Both of those moved to the server when the sheet started paging: a
   * filter applied to one page is not a filter on the roster, and a tally over
   * one page is not what the roster looks like.
   *
   * So the same response that decides who is on this page also carries their
   * coverage and the tally over everyone who matched. `readWorklogCoverage`
   * remains the only thing that computes it — `/api/worklog/coverage` still
   * serves an instructor asking about themselves, from that same reader. */
  const coverageByPerson = data?.coverage ?? {};

  /* Where a row's View Details goes. Each role has its own instructor route,
     and both are authorised on the server — an admin's link from a network
     sheet must not point a manager's session at an admin path. */
  const detailHref = useCallback(
    (instructorId: string) =>
      scope === "organization"
        ? `/admin/instructors/${instructorId}/report`
        : `/manager/instructors/${instructorId}/report`,
    [scope],
  );

  const [universityId, setUniversityId] = useState<string | null>(null);
  const meLoad = useCallback(async () => {
    const me = await fetchMe();
    setUniversityId(me.user.universityId ?? null);
    return me.user.universityId ?? null;
  }, []);
  useLoad(meLoad, "worklog-university");

  const filtersOn = Boolean(search.trim()) || coverageFilter !== "all";

  /* ── The rows under each name ────────────────────────────────────────────
   * Day gives one row per person, Week seven, Month the weeks the month
   * touches — the same shape the instructor reads about themselves. */
  const periods: ManagerPeriod[] = useMemo(() => {


    if (view === "month") {
      const out: ManagerPeriod[] = [];
      for (let start = range.from, i = 1; start <= range.to; start = addDays(start, 7), i++) {
        const dates = Array.from({ length: 7 }, (_, d) => addDays(start, d));
        out.push({
          dates,
          label: `${shortDate(start)} – ${shortDate(addDays(start, 6))}`,
          sublabel: `Week ${i}`,
          isCurrent: dates.includes(today),
        });
      }
      // Left to right like a calendar, unlike the instructor's sheet where the
      // newest period is the one they came to check.
      return out;
    }

    if (view === "week") {
      /* ONE column, summed across the week.
       *
       * It used to be seven — a column per day — which turned the manager's
       * week into a forty-cell grid to read sideways. A manager scanning a
       * roster is asking who logged what this week, not what each of them did
       * on Wednesday; the day-by-day answer is the Day view, one click away. */
      const dates = Array.from({ length: 7 }, (_, i) => addDays(range.from, i));
      return [
        {
          dates,
          label: `${shortDate(range.from)} – ${shortDate(dates.at(-1)!)}`,
          sublabel: "This week",
          isCurrent: dates.includes(today),
        },
      ];
    }

    return [
      {
        dates: [range.from],
        label: formatDayAs(range.from, { day: "numeric", month: "short" }),
        sublabel: formatDayAs(range.from, { weekday: "long" }),
        isCurrent: range.from === today,
      },
    ];
  }, [view, range.from, range.to, today]);

  /* ── The rows to draw, in the order the server put them in ──────────────
   *
   * No sorting and no filtering happen here any more. Both moved to the server
   * when the sheet started paging, and they had to move together: a sort
   * applied to one page orders fifty people out of a thousand, and a filter
   * applied to one page is not a filter on the roster. This maps what arrived
   * and nothing else. */
  const people: ManagerPerson[] = useMemo(() => toPeople(data?.instructors ?? []), [data]);

  /* What the roster looks like as a whole, counted by the server over everyone
     the search and status filters left — not over this page, and not narrowed
     by the coverage filter itself. Descriptive counts, not percentages and not
     a score: the page says how many people are in each state and stops there. */
  const rosterCoverage = data?.coverageTally ?? {
    MISSING: 0,
    COMPLETE: 0,
    UNKNOWN: 0,
    NONE_EXPECTED: 0,
  };

  const step = (direction: -1 | 1) => {
    if (view === "day") return setAnchor(addDays(at, direction));
    if (view === "week") return setAnchor(addDays(mondayOf(at), direction * 7));
    const d = new Date(`${at}T00:00:00.000Z`);
    d.setUTCMonth(d.getUTCMonth() + direction, 1);
    setAnchor(d.toISOString().slice(0, 10));
  };

  const periodLabel =
    view === "day"
      ? formatDayAs(at, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
      : view === "week"
        ? `${shortDate(range.from)} – ${shortDate(range.to)}`
        : formatDayAs(at, { month: "long", year: "numeric" });

  /**
   * The same period, short enough for the filter bar.
   *
   * A day spelled out as "Wednesday, 9 September 2026" is 130px wider than the
   * render's date pill, and those 130px were what pushed Export off the row
   * onto a line of its own. `periodLabel` is left exactly as it was because it
   * also names the period inside the CSV, whose column contract is fixed.
   */
  const periodLabelShort =
    view === "day" ? formatDayAs(at, { day: "numeric", month: "short", year: "numeric" }) : periodLabel;

  /**
   * Rows to a downloaded file.
   *
   * Quoted defensively: a remark is free text and will eventually contain a
   * comma, a quote or a newline, and a CSV that breaks on one is worse than no
   * CSV at all. Shared by both export shapes so the quoting cannot be right in
   * one and wrong in the other.
   */
  const download = (rows: string[][]) => {
    const csv = rows.map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob([`\ufeff${csv}`], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `worklog-${range.from}-to-${range.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  /**
   * Everything the current search and filters match, as a spreadsheet.
   *
   * ── Why this fetches instead of exporting what is rendered ──────────────
   * Export has always meant "the people I am looking at", and while the whole
   * roster was on screen those were the same set. Once the sheet pages they are
   * not, and quietly exporting fifty rows out of a matching four hundred would
   * be a changed deliverable dressed up as a performance improvement — the kind
   * of change somebody discovers a month later, in a spreadsheet they had
   * already sent on.
   *
   * So the export asks the server for every row matching the SAME narrowing the
   * screen is showing — the same search, coverage filter and sort, with the page
   * dropped — and builds the file from that. It is one request, made only when
   * somebody clicks, bounded by the same authorised roster and the same 62-day
   * range as every other read on this screen.
   */
  const [exporting, setExporting] = useState(false);
  const exportCsv = async () => {
    if (!data || data.total === 0) {
      toast("danger", "There is nothing to export.");
      return;
    }

    setExporting(true);
    let people: ManagerPerson[];
    let coverageByPerson: Record<string, Coverage | null | undefined>;
    let insights: Record<string, ServedDay | ServedPeriod>;
    try {
      const everyRow = new URLSearchParams(narrowing);
      everyRow.set("all", "1");
      /* ── A period export never reads a single day's detail ───────────────
       * At WEEK and MONTH the spreadsheet is built from the period INSIGHTS
       * and the coverage counts; it does not touch `daysByDate`, which is what
       * the per-day deliverables and remarks become. Asking for them anyway
       * cost, measured on a 1,200-person month, 11.9 MB where 2.4 MB carries
       * everything the file actually uses.
       *
       * The Day export is the one that needs them, and a Day export is one
       * date — the whole payload for it is a couple of hundred kilobytes. */
      if (insightScope !== "DAY") everyRow.set("rows", "cells");
      const full = await apiGet<Worklog>(
        `/api/manager/worklog?${everyRow.toString()}`,
        "Could not build the export.",
      );
      people = toPeople(full.instructors);
      coverageByPerson = full.coverage ?? {};

      /* The insights for everyone the viewer may see, in the one request this
         endpoint has always answered. `ids` is omitted deliberately: the export
         set can be the whole roster, and a thousand identifiers in a URL is the
         kind of thing something in the middle truncates. Rows for people the
         export does not include are simply never looked up. */
      insights =
        insightScope === "DAY"
          ? {}
          : (
              await apiGet<{ insights: Record<string, ServedDay | ServedPeriod> }>(
                `/api/manager/worklog/insights?from=${range.from}&to=${range.to}&scope=${insightScope}`,
                "Could not load the insights.",
              ).catch(() => ({ insights: {} as Record<string, ServedDay | ServedPeriod> }))
            ).insights;
    } catch {
      toast("danger", "Could not build the export.");
      setExporting(false);
      return;
    }
    setExporting(false);

    if (people.length === 0) {
      toast("danger", "There is nothing to export.");
      return;
    }
    /* ── A period exports what a period shows ─────────────────────────────
     *
     * The raw export is a Day export: one row per person per period, with each
     * day's deliverable and each day's quantity joined by semicolons into a
     * single cell. That is readable for one day and ambiguous for seven — the
     * two joined columns only line up if the reader counts along both, which is
     * the pairing failure the form itself exists to prevent, arriving in a
     * spreadsheet.
     *
     * At WEEK and MONTH the export therefore carries the structured summary the
     * screen carries: one row per ACTIVITY, with its topics and its duration.
     * It comes from the insights already loaded for the sheet, so exporting
     * costs no request and cannot disagree with what is on screen. */
    if (insightScope !== "DAY") {
    /* Coverage columns only when there is something authoritative to divide
       by. A spreadsheet column headed "Expected Working Days" holding blanks
       reads as zero expected, which is a stronger claim than "not configured"
       — so where no university on this roster has a working week, the columns
       are absent rather than empty. */
      const withExpected = people.some(
        (p) => (coverageByPerson[p.instructorId]?.expectedDays ?? null) !== null,
      );
      /* ── Named for what they each count ─────────────────────────────
       * "Logged Days" alone was ambiguous the moment coverage existed: it
       * could mean days filed or days filed when asked, and those differ for
       * anybody who worked a Saturday. So the spreadsheet says both.
       *
       *   Submitted Days         every date filed in the period
       *   Covered Expected Days  expected dates that were filed
       *   Expected Working Days  dates a worklog was expected on
       *   Missing Worklog Days   expected dates with nothing filed
       *
       * `Covered + Missing = Expected` holds on every row, so a reader can
       * check the columns against each other. `Submitted` may exceed
       * `Expected`, and that is a real state, not an error. */
      const rows: string[][] = [
        [
          "Employee Name",
          "Employee ID",
          "Period",
          "Activity",
          "Topics",
          "Duration",
          "Submitted Days",
          ...(withExpected
            ? ["Covered Expected Days", "Expected Working Days", "Missing Worklog Days"]
            : []),
        ],
      ];
      for (const person of people) {
        const served = insights[person.instructorId] as ServedPeriod | undefined;
        const cover = coverageByPerson[person.instructorId];
        /* Repeated on every row of a person's block. A spreadsheet is filtered
           and sorted, and a figure written once at the top of a group is the
           first thing a sort detaches from the rows it belonged to. */
        /* A person whose university has no configured working week gets the
           submitted count and a dash for the rest — never a zero, which would
           claim nothing was expected of them rather than that nobody said. */
        const known = cover != null && cover.expectedDays !== null;
        const coverCells = [
          cover ? String(cover.loggedDays) : NOTHING,
          ...(withExpected
            ? known
              ? [
                  String(cover!.coveredDays),
                  String(cover!.expectedDays),
                  String(cover!.missingDates.length),
                ]
              : [NOTHING, NOTHING, NOTHING]
            : []),
        ];
        const items = served?.status === "READY" ? (served.insight?.items ?? []) : [];
        for (const line of summaryLines(items, insightScope)) {
          rows.push([
            suppliedOr(person.name),
            suppliedOr(person.employeeCode),
            periodLabel,
            line.head,
            line.context.length ? line.context.join(", ") : NOTHING,
            formatInsightDuration(line.minutes) || NOTHING,
            ...coverCells,
          ]);
        }
        /* Carried into the spreadsheet for the same reason it is on screen:
           without it the activity rows appear to account for the whole period,
           and somebody totalling the Duration column finds it short of the
           hours with no row explaining the difference. */
        const unallocated = served?.insight?.unallocated_minutes ?? 0;
        if (unallocated > 0) {
          rows.push([
            suppliedOr(person.name),
            suppliedOr(person.employeeCode),
            periodLabel,
            "Time not split by activity",
            NOTHING,
            formatInsightDuration(unallocated),
            ...coverCells,
          ]);
        }
      }
      download(rows);
      return;
    }

    const rows: string[][] = [
      [
        "Employee Name",
        "Employee ID",
        "Period",
        "Deliverable",
        "Deliverable Quantity",
        "Working Hours",
        "Remarks",
      ],
    ];
    for (const person of people) {
      for (const period of periods) {
        /* The SAME builder the sheet on screen uses, so the export and the
           screenshot cannot say different things.

           The Broad Category column is gone from both. It was derived by
           matching each entry's label against a closed list; there is no list,
           and a column that can only ever be blank is worse in a spreadsheet
           than an absent one, because it reads as "none" rather than "not
           asked". */
        const row = buildDayRow({
          key: period.label,
          label: period.label,
          dates: period.dates,
          days: period.dates.flatMap((d) => person.daysByDate[d] ?? []),
          dayNotes: person.notes,
          today,
        });
        const note = period.dates.length === 1 ? (person.notes[period.dates[0]!] ?? "") : "";
        /* Days joined with semicolons rather than merged. A week's cell has to
           be readable back to the day it came from, and the quantity column
           only lines up with the deliverable column if neither is folded. */
        const join = (parts: readonly string[]) => (parts.length ? parts.join("; ") : NOTHING);
        rows.push([
          suppliedOr(person.name),
          suppliedOr(person.employeeCode),
          `${period.label} (${period.sublabel})`,
          join(row.days.map((d) => d.deliverable)),
          // Verbatim. "1, 1, 12, 1, 1" is what was recorded.
          join(row.days.map((d) => d.deliverableQuantity ?? "?")),
          workingHours(row.totalMinutes),
          note || row.remarks || NOTHING,
        ]);
      }
    }
    download(rows);
  };

  return (
    <div className="space-y-5">
      <PageHeader title={title} description={description} />

      {/* ── One filter bar, always visible ──────────────────────────────────
       * The narrowing controls used to sit behind a "Filters" toggle, with the
       * period switch and the date arrows in a separate row below. Two rows and
       * a disclosure for six controls that belong to one question — who am I
       * looking at, over what period.
       *
       * Every control here narrows on the SERVER. Search, coverage and sort all
       * go into the query; the roster is counted and cut there, and this bar
       * sends the question rather than answering it. */}
      <FilterBar
        isFiltered={filtersOn || Boolean(universityFilter || managerFilter)}
        clearLabel="Clear"
        onClear={() => {
          setSearch("");
          setCoverageFilter("all");
          setUniversityFilter("");
          setManagerFilter("");
        }}
        actions={
          /* The monthly sheet exports itself, server-side, in the client's own
             column layout. Day and week are built from what is here. */
          view === "month" && universityId ? (
            <ButtonLink
              external
              size="sm"
              href={`/api/universities/${universityId}/tracker?month=${at.slice(0, 7)}&export=csv`}
            >
              <IconDownload size={16} />
              Export
            </ButtonLink>
          ) : (
            <Button size="sm" onClick={exportCsv} disabled={exporting}>
              <IconDownload size={16} />
              {exporting ? "Preparing…" : "Export"}
            </Button>
          )
        }
      >
          {/* ── Labelled, like everything beside it ──────────────────────
              `SearchInput` carries an `aria-label` and draws nothing, so in a
              row of `Field`s this box lined its INPUT up with their LABELS and
              left the whole bar sitting a step out of true. The render labels
              this control the same as the rest of them. */}
          <div className="min-w-[14rem] max-w-[20rem] flex-1">
            <Field label="Search Instructors">
              <SearchInput
                label="Search instructors"
                value={search}
                onChange={setSearch}
                placeholder="Search by name, email or ID..."
              />
            </Field>
          </div>

          {/* ── Organisation, for a network view only ─────────────────────
              A manager's roster is one university and one manager, so on their
              screen these would be a constant column and a select offering one
              option. Both lists come from the response, built from the caller's
              OWN authorised roster, so neither can name a university or a
              manager they may not see. */}
          {scope === "organization" ? (
            <>
              <Field label="University">
                <Select
                  value={universityFilter}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setUniversityFilter(e.target.value)
                  }
                  className="min-w-44"
                >
                  <option value="">All Universities</option>
                  {(data?.filters?.universities ?? []).map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="Manager">
                <Select
                  value={managerFilter}
                  onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                    setManagerFilter(e.target.value)
                  }
                  className="min-w-44"
                >
                  <option value="">All Managers</option>
                  {(data?.filters?.managers ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                  {/* Offered only when there is somebody in it. An empty bucket
                      in a filter list is a dead end. */}
                  {data?.filters?.hasUnassigned ? (
                    <option value="unassigned">Unassigned</option>
                  ) : null}
                </Select>
              </Field>
            </>
          ) : null}

          <Field label="Period">
            <SegmentedTabs
              label="Period"
              /* 44px, so it matches the inputs beside it rather than being the
                 tallest thing in the row. */
              size="sm"
              value={view}
              onChange={setView}
              options={[
                { value: "day", label: "Day" },
                { value: "week", label: "Week" },
                { value: "month", label: "Month" },
              ]}
            />
          </Field>

          {/* Only for a period. A single day needs no denominator, and a
              coverage filter over one date would just be "did they file today",
              which the row already says.

              Three options and no fourth: people whose university has no
              configured working week are in neither Missing nor Complete —
              nothing has been checked for them, and sorting a configuration gap
              into either bucket would report it as somebody's behaviour. */}
          {insightScope === "DAY" ? null : (
            <Field label="Worklog Coverage">
              <Select
                value={coverageFilter}
                onChange={(e: React.ChangeEvent<HTMLSelectElement>) =>
                  setCoverageFilter(e.target.value as "all" | "missing" | "complete")
                }
              >
                <option value="all">All instructors</option>
                <option value="missing">Missing worklogs</option>
                <option value="complete">Complete coverage</option>
              </Select>
            </Field>
          )}

          <Field label="Date range">
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" aria-label={`Previous ${view}`} onClick={() => step(-1)}>
                ←
              </Button>
              <span className="min-w-[9rem] text-center text-sm font-semibold text-content">
                {periodLabelShort}
              </span>
              <Button size="sm" variant="ghost" aria-label={`Next ${view}`} onClick={() => step(1)}>
                →
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setAnchor(today)}>
                Today
              </Button>
            </div>
          </Field>

          <Field label="Sort by">
            <Select value={sort} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setSort(e.target.value as SheetSort)}>
              <option value="name">Name</option>
              <option value="total-desc">Total hours, high to low</option>
              <option value="total-asc">Total hours, low to high</option>
            </Select>
          </Field>

      </FilterBar>

      {error ? <ErrorState message="Unable to load the worklog" detail={error} /> : null}

      {(data?.approvals.length ?? 0) > 0 ? (
        <Card>
          <CardHeader
            title={`${data!.approvals.length} ${
              data!.approvals.length === 1 ? "worklog is" : "worklogs are"
            } waiting for you`}
            description="Nothing is recorded for the instructor until you decide."
          />
          <div className="divide-y divide-line">
            {data!.approvals.map((a) => (
              <ApprovalRow key={a.id} approval={a} onDecided={reload} />
            ))}
          </div>
        </Card>
      ) : null}

      {loading && !data ? <TableSkeleton cols={7} /> : null}

      {data ? (
        <div className="space-y-2">
          {/* ── The summary strip ────────────────────────────────────────
           * Four figures about the roster as a whole, from the coverage the
           * response already carries — no request, and no per-person query.
           *
           * Counts, never a score. "Missing worklogs" is a number of people
           * with an expected day they have not filed; it is not a ranking and
           * not a mark out of ten. And "schedule not configured" is its own
           * figure precisely so a configuration gap is never counted as
           * somebody's behaviour.
           *
           * `data.total` is everyone who matched the search and the filters,
           * counted on the server over the whole authorised roster — not the
           * rows on this page. Counting the rendered rows would answer "twelve
           * of twelve hundred" for a filter that matched four hundred. */}
          <SummaryStrip>
            <StripStat
              icon={<IconUsers size={24} />}
              chip="primary"
              value={scope === "organization" ? `Showing ${data.total} of ${data.rosterTotal}` : data.total}
              label={data.rosterTotal === 1 ? "instructor" : "instructors"}
              sublabel={scope === "organization" ? undefined : "Across your team"}
            />

            {insightScope === "DAY" ? null : (
              <>
                <StripStat
                  icon={<IconCheck size={24} />}
                  chip="success"
                  value={rosterCoverage.COMPLETE}
                  label="complete coverage"
                  sublabel="Submitted all worklogs"
                />
                <StripStat
                  icon={<IconAlert size={24} />}
                  chip={rosterCoverage.MISSING > 0 ? "warning" : "neutral"}
                  value={rosterCoverage.MISSING}
                  label="missing worklogs"
                  sublabel="Need follow up"
                />
                <StripStat
                  icon={<IconSettings size={24} />}
                  chip="neutral"
                  value={rosterCoverage.UNKNOWN}
                  label="schedule not configured"
                  sublabel="Not yet set up"
                />
              </>
            )}
          </SummaryStrip>

          {people.length === 0 ? (
            <Card>
              <EmptyState
                title={filtersOn ? "No matching instructors" : "Nobody on your roster yet"}
                description={
                  filtersOn
                    ? "Clear a filter to widen the search."
                    : "Instructors assigned to you appear here with what they recorded."
                }
              />
            </Card>
          ) : (
            <>
              {/* ── An overview, not the per-period sheet ──────────────────
                  One row per person with the six things that decide who needs
                  looking at. The raw Deliverable / Quantity / Remarks fields
                  are not lost: they are on Instructor Details, which every row
                  links to, and in the CSV export, whose column contract is
                  untouched. */}
              <Card>
                <RosterTable
                  people={(data.instructors ?? []).map((r) => ({
                    instructorId: r.instructorId,
                    name: r.name,
                    email: r.email ?? null,
                    avatarUrl: r.avatarUrl ?? null,
                    employeeCode: r.employeeCode,
                    managerName: r.managerName ?? null,
                    universityName: r.universityName ?? null,
                    /* The server's own figure — the same minutes it sorts by,
                       and the same ones the sheet's hours column summed. Not
                       `totalHours`, which is the engine's capacity-adjusted
                       number: printing that while the list is ordered by this
                       one is the mismatch the route's own note forbids. */
                    recordedMinutes: r.recordedMinutes ?? 0,
                  }))}
                  coverage={coverageByPerson}
                  insights={insightData?.insights ?? {}}
                  level={insightScope}
                  showOrganisation={scope === "organization"}
                  detailHref={detailHref}
                  sort={
                    sort === "name"
                      ? { key: "name", direction: "asc" }
                      : { key: "total", direction: sort === "total-desc" ? "desc" : "asc" }
                  }
                  onSort={(key) =>
                    setSort(
                      key === "name"
                        ? "name"
                        : sort === "total-desc"
                          ? "total-asc"
                          : "total-desc",
                    )
                  }
                />
              </Card>
              {/* Renders nothing at all when everything already fits on one
                  page, so a university with twenty-eight instructors sees the
                  sheet it has always seen. It appears for the rosters that need
                  it — which, for an administrator, is the whole network. */}
              <Pagination
                page={data.page}
                limit={data.limit}
                total={data.total}
                hasMore={data.hasMore}
                onPageChange={setPage}
              />
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** One held worklog, with the sentences it holds and the two ways out. */
function ApprovalRow({ approval, onDecided }: { approval: Approval; onDecided: () => void }) {
  const [busy, setBusy] = useState(false);
  const toast = useToast();

  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      await apiSend(
        `/api/manager/worklog/${approval.id}`,
        "PATCH",
        { approve },
        "That decision could not be saved.",
      );
      toast("success", approve ? "Approved — the day is now recorded." : "Not approved.");
      onDecided();
    } catch (e) {
      toast("danger", e instanceof Error ? e.message : "That decision could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-start gap-4 px-4 py-4">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-content">
          {approval.instructorName}
          {approval.employeeCode ? (
            <span className="tabular ml-2 text-xs text-muted">{approval.employeeCode}</span>
          ) : null}
          <span className="ml-2 text-xs text-muted">{shortDate(approval.workDate)}</span>
        </p>

        {/* Their own words. A manager cannot fairly decide a day they cannot read. */}
        <ol className="mt-2 space-y-1">
          {approval.bullets.map((line, i) => (
            <li key={i} className="flex gap-2 text-sm text-muted">
              <span className="tabular w-4 shrink-0 text-right text-subtle">{i + 1}.</span>
              <span className="min-w-0">{line}</span>
            </li>
          ))}
        </ol>
      </div>

      <div className="flex shrink-0 gap-2">
        <Button size="sm" disabled={busy} onClick={() => decide(true)}>
          {busy ? "Saving…" : "Approve"}
        </Button>
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => decide(false)}>
          Not approved
        </Button>
      </div>
    </div>
  );
}
