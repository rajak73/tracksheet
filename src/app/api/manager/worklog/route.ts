import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { withAuth } from "@/server/http/route";
import { toDateOnly } from "@/server/time/workday";
import { ApiError } from "@/server/http/errors";
import { instructorWhere, narrowManager } from "@/server/auth/scope";
import { computeAnalytics } from "@/server/analytics/engine";
import { assertBulkRange } from "@/server/http/date-range";
import { parseLimit, parsePage } from "@/server/http/params";
import { readWorklogCoverage } from "@/server/worklog/coverage";
import {
  coverageState,
  matchesCoverageFilter,
  type CoverageFilter,
} from "@/domain/worklog-coverage";

/**
 * A manager's worklog: who on their roster recorded what, day by day.
 *
 * ── One endpoint, three views ──────────────────────────────────────────────
 * Day, Week and Month differ only in the range asked for. They are not three
 * queries and not three shapes: each instructor comes back with a per-DAY
 * series, and the client sums it however the current view needs. Three
 * endpoints would be three places for "did this person log anything" to end up
 * meaning three different things.
 *
 * ── Status is the product's own capacity rule, not a new threshold ─────────
 * The engine already knows each instructor's contracted capacity for each day,
 * because the whole utilisation model is built on it. So:
 *
 *     no capacity that day        -> not counted at all (weekend, holiday, leave)
 *     nothing recorded            -> missing
 *     recorded, below capacity    -> partial
 *     recorded, at or above       -> complete
 *
 * Nothing here invents a percentage. A manager asking "who has not submitted?"
 * gets an answer derived from the same capacity figure their dashboard uses.
 *
 * ── Scope comes from the session ───────────────────────────────────────────
 * The roster is read using `narrowManager`, which for a manager returns their
 * OWN id and refuses any other. There is no `managerId` parameter a caller
 * could send, and an `instructorId` filter is intersected with that roster
 * rather than trusted — naming somebody else's instructor narrows to nothing
 * rather than widening to them.
 */

type DayCell = {
  date: string;
  hours: number;
  activityCount: number;
  isWorkingDay: boolean;
  capacityHours: number;
  status: "complete" | "partial" | "missing" | "off";
};

function statusOf(day: {
  isWorkingDay: boolean;
  capacityHours: number;
  productiveHours: number;
}): DayCell["status"] {
  if (!day.isWorkingDay || day.capacityHours <= 0) return "off";
  if (day.productiveHours <= 0) return "missing";
  return day.productiveHours >= day.capacityHours ? "complete" : "partial";
}

const round = (n: number) => Math.round(n * 100) / 100;

/**
 * Whether an entry has been confirmed by the person it belongs to.
 *
 * ── Derived, never stored ─────────────────────────────────────────────────
 * There is no "confirmed" column, and there should not be: the fact already
 * exists in the submission that produced the row, and a second copy is a second
 * thing to keep true.
 *
 *     no submission        typed straight in, by the instructor or a manager.
 *                          A person chose every field, so there is nothing for
 *                          anybody to check — CONFIRMED.
 *     awaiting approval    read, but held outside the university's hours and
 *                          not yet decided. (Activities are not written until
 *                          approval, so this is defensive rather than reachable.)
 *     reviewed             the instructor opened what the reader made of their
 *                          sentence and either corrected it or accepted it —
 *                          CONFIRMED.
 *     otherwise            a model's reading that no human has looked at yet.
 *                          NEEDS REVIEW.
 *
 * The distinction matters to a manager precisely because the middle case is a
 * machine's opinion presented as a fact. Marking it "confirmed" because it
 * happens to be in the table would be the one dishonest thing this column
 * could do.
 */

/**
 * The worklogs waiting on this manager, oldest first.
 *
 * Returned alongside the range the page asked for rather than from a second
 * endpoint, because "who is waiting on me" is not a question about a date
 * range: a day held last Tuesday is still held today, and a queue that only
 * showed what the calendar was pointing at would let one sit unseen.
 */
async function pendingApprovals(
  where: Record<string, unknown>,
  /** Also show instructors nobody leads. See below. */
  includeUnassigned: boolean,
) {
  const rows = await prisma.worklogSubmission.findMany({
    where: {
      approval: "PENDING",
      supersededAt: null,
      instructor: includeUnassigned
        ? { OR: [where, { ...where, managerId: null }] }
        : where,
    },
    orderBy: { submittedAt: "asc" },
    take: 50,
    select: {
      id: true,
      workDate: true,
      submittedAt: true,
      rawBullets: true,
      exceptionReason: true,
      instructor: {
        select: { id: true, employeeCode: true, user: { select: { name: true } } },
      },
    },
  });

  return rows.map((r) => ({
    id: r.id,
    workDate: r.workDate.toISOString().slice(0, 10),
    submittedAt: r.submittedAt.toISOString(),
    exceptionReason: r.exceptionReason,
    instructorId: r.instructor.id,
    instructorName: r.instructor.user.name,
    employeeCode: r.instructor.employeeCode,
    // The sentences themselves: a manager cannot decide a day they cannot read.
    bullets: Array.isArray(r.rawBullets) ? (r.rawBullets as string[]) : [],
  }));
}

/**
 * How many people a page of the roster shows.
 *
 * The same default and ceiling `/api/instructors` uses, because it is the same
 * kind of list — a roster, read by the same people, with the same `Pagination`
 * control under it. A second convention would only be a second thing to learn.
 */
const ROSTER_PAGE = { fallback: 50, max: 200 } as const;

const SORTS = new Set(["roster", "name", "total-desc", "total-asc"]);
const COVERAGE_FILTERS = new Set(["all", "missing", "complete"]);

/** `?all=1` — every row that matched, page controls ignored. See below. */
const affirmative = (raw: string | null) => raw === "1" || raw === "true";

export const GET = withAuth(async ({ scope, req }) => {
  const sp = req.nextUrl.searchParams;
  /* Shape, calendar validity and length, from the one place that decides them
     for every bulk range in the product. The cap and the arithmetic used to
     live here; they moved so that the two endpoints that grew up beside this
     one could not disagree with it. */
  const { from, to } = assertBulkRange(sp.get("from") ?? "", sp.get("to") ?? "");

  /* ── Why this endpoint pages, and what pages ────────────────────────────
   *
   * An administrator's authorised roster is the whole network — on this
   * deployment, of the order of a thousand instructors. A month for all of them
   * carried every person's every filed day, with their remarks, in one JSON
   * body. That is tens of megabytes to build, serialise and parse so that a
   * screen can show fifty rows.
   *
   * What pages is the RENDERED ROWS, and nothing else. Every narrowing and
   * every count below is computed over the whole authorised roster before the
   * page is cut:
   *
   *     search   → server-side, over the roster
   *     status   → server-side, from the engine's own capacity rule
   *     coverage → server-side, from `readWorklogCoverage`
   *     sort     → server-side, over everyone who survived those
   *     counts   → over everyone who survived those, never over the page
   *
   * That ordering is the whole design. A filter applied to one page and
   * presented as the roster is the version of this feature that lies, and
   * "showing 12 of 1,200" has to mean twelve of the twelve hundred rather than
   * twelve of the fifty that happened to be fetched.
   *
   * The query COUNT does not grow with the roster: the engine pass, the filed-day
   * aggregate, the coverage read and the approval queue are each one bulk read
   * whatever the size. Only the per-row detail — the days themselves and their
   * remarks — is fetched for the page, and that is the part that was large.
   */
  const page = parsePage(sp.get("page"));
  const limit = parseLimit(sp.get("limit"), ROSTER_PAGE);

  /* ── `all=1`, and why it is not a hole ──────────────────────────────────
   *
   * Export means "everything matching what I am looking at" and always has, so
   * it must keep meaning that — silently exporting the current page would be a
   * changed deliverable dressed as a performance fix. The manager dashboard
   * likewise reads the whole roster to count submissions per day.
   *
   * So both ask for every matching row explicitly. This is exactly the response
   * this endpoint gave before it paged, bounded by exactly the same things:
   * the caller's authorised roster and the 62-day range cap. It widens nothing.
   */
  const everyRow = affirmative(sp.get("all"));

  const sort = sp.get("sort") ?? "roster";
  if (!SORTS.has(sort)) {
    throw new ApiError(400, "INVALID_SORT", "`sort` must be name, total-desc or total-asc.");
  }
  const coverageWanted = sp.get("coverage") ?? "all";
  if (!COVERAGE_FILTERS.has(coverageWanted)) {
    throw new ApiError(400, "INVALID_COVERAGE", "`coverage` must be all, missing or complete.");
  }
  /* `rows=cells` drops the per-day detail — the deliverable, the quantity and
     the remark — and keeps the day cells. The dashboard counts submissions and
     sums hours; it renders nobody's sentences, and it should not carry a
     thousand people's month of them across the network to do arithmetic. */
  const detail = (sp.get("rows") ?? "full") !== "cells";

  // The roster, from the session. `narrowManager` throws for an instructor and
  // pins a manager to their own id.
  /* ── Who a manager answers for ───────────────────────────────────────────
   * Their own roster, plus — if they are the university's PRIMARY manager —
   * the instructors nobody leads yet. An unassigned instructor is in nobody's
   * roster by definition, so without this their work appears on no manager's
   * screen at all: they record a day and it is seen only by an admin. Their
   * notifications and their held worklogs already go to the primary manager,
   * so their rows do too.
   */
  /* The primary manager OF THIS CALLER'S UNIVERSITY.
   *
   * This was `findFirst({ where: { primaryManagerId: { not: null } } })` with a
   * tenant filter that expanded to `{}` in both branches — so on a multi-tenant
   * install it returned whichever university happened to sort first, and a
   * primary manager of any OTHER university failed the comparison below. Their
   * unassigned instructors then belonged to no roster at all: absent from the
   * table, the counts and the approval queue, with nothing to say so. */
  const primary =
    scope.kind === "university"
      ? await prisma.university.findUnique({
          where: { id: scope.universityId },
          select: { id: true, primaryManagerId: true },
        })
      : null;
  const answersForUnassigned =
    scope.kind === "global" ||
    (scope.kind === "university" &&
      primary?.primaryManagerId != null &&
      primary.primaryManagerId === scope.managerId);

  const mine = { ...instructorWhere(scope), ...narrowManager(scope, null), user: { isActive: true } };

  const roster = await prisma.instructor.findMany({
    where: answersForUnassigned
      ? { OR: [mine, { ...instructorWhere(scope), managerId: null, user: { isActive: true } }] }
      : mine,
    select: {
      id: true,
      employeeCode: true,
      // The assigned Broad Category, which is what the sheet's column prints.
      universityId: true,
      // The photo, so a manager scanning twenty rows recognises a face before
      // they read a name — which is how people actually find somebody in a list.
      /* `email` beside the name: the reference roster identifies a person by
         name over email, and it is one more scalar on a join that is already
         being made. Employee ID is unchanged and still returned below. */
      user: { select: { name: true, email: true, avatarUrl: true } },
      /* ── The organisation a row belongs to ────────────────────────────
       * `id` and `name` beside the timezone, and the manager beside them, so
       * an admin's sheet can name the university and the manager a row belongs
       * to and can offer them as filters.
       *
       * Additive on an existing join: the university was already selected for
       * its timezone and the instructor row already carries `managerId`, so
       * this adds two scalars and one small join to a query that runs ONCE for
       * the whole roster. There is no per-row query here and no N+1. */
      university: { select: { id: true, name: true, timezone: true } },
      manager: { select: { id: true, user: { select: { name: true } } } },
    },
    orderBy: { createdAt: "asc" },
  });

  const emptyTally = { MISSING: 0, COMPLETE: 0, UNKNOWN: 0, NONE_EXPECTED: 0 };

  if (roster.length === 0) {
    // The SAME shape as the loaded response. It used to omit `approvals` and
    // `rosterTotal`, so a manager with an empty roster got an object the page
    // then read `.approvals.length` from — an empty roster crashed the screen
    // that exists to tell you it is empty.
    return NextResponse.json({
      approvals: [],
      period: { from, to },
      timezone: null,
      rosterTotal: 0,
      page: 1,
      limit,
      total: 0,
      hasMore: false,
      summary: { instructors: 0, submitted: 0, missing: 0, totalHours: 0, totalActivities: 0 },
      instructors: [],
      // Same shape on the empty path as on the full one — including `filters`,
      // for exactly the reason the note below gives.
      filters: { universities: [], managers: [], hasUnassigned: false },
      // Same shape on the empty path as on the full one: a screen that reads
      // `insights[id]` must not have to check whether the key exists at all.
      insights: {},
      coverage: {},
      coverageTally: emptyTally,
    });
  }


  /* ── Narrowed before anything expensive, and before the page ────────────
   * Search used to run after the engine and the worklog read, on rows that had
   * already been built for everybody. It decides who is in the answer at all,
   * so it belongs at the front: it is what "showing 3 of 28" counts. */
  const search = (sp.get("search") ?? "").trim().toLowerCase();
  const wantedInstructor = sp.get("instructorId");
  const wantedStatus = sp.get("status");
  /* ── University and manager, as NARROWINGS of the authorised roster ─────
   * Applied here, with the search, which is before the engine pass, before the
   * coverage read, before the tally and before the page. So `total`, `summary`
   * and `coverageTally` all describe the filtered roster rather than a page of
   * it, exactly as they already did for search and status.
   *
   * They cannot widen anything. `roster` is what the SESSION authorises —
   * `narrowManager` pins a manager to their own people — and these only remove
   * rows from it. An id belonging to another tenant matches nothing rather
   * than being refused with an error that would confirm it exists. */
  const wantedUniversity = sp.get("universityId");
  const wantedManager = sp.get("managerId");

  const searched = roster
    .filter((i) => !wantedInstructor || i.id === wantedInstructor)
    .filter((i) => !wantedUniversity || i.universityId === wantedUniversity)
    /* `"unassigned"` is a real answer, not a missing one: a manager-less
       instructor is somebody an admin has to place, and "All managers" would
       bury them. */
    .filter(
      (i) =>
        !wantedManager ||
        (wantedManager === "unassigned" ? i.manager === null : i.manager?.id === wantedManager),
    )
    // Name or employee code — the two things somebody actually types.
    .filter(
      (i) =>
        !search ||
        i.user.name.toLowerCase().includes(search) ||
        (i.employeeCode ?? "").toLowerCase().includes(search),
    );

  /* ── One engine pass per UNIVERSITY on the roster ────────────────────────
   *
   * The engine produces the per-instructor, per-day capacity and productive
   * hours every view below needs, and it answers for one university at a time
   * because capacity is a property of one: its working week, its holidays, its
   * break rule.
   *
   * This used to be a single pass for `roster[0].universityId`. For a manager
   * that is the whole roster and the same thing. For an ADMINISTRATOR, whose
   * roster is the network, it silently meant one university: every instructor
   * of every other one came back with no days, no capacity and no hours, and
   * therefore counted as "off" — present in the table with nothing in the row,
   * absent from the submitted and missing counts, and worth zero hours in the
   * totals. Which university was the lucky one depended on who happened to be
   * created first.
   *
   * The passes are per university and not per person, so the query count still
   * does not grow with the roster: a tenant more is a pass more, a thousand
   * instructors more is not.
   */
  const universityIds = [...new Set(searched.map((i) => i.universityId))];
  const passes = await Promise.all(
    universityIds.map((id) => computeAnalytics({ universityId: id, from, to })),
  );
  /* Indexed rather than scanned. This was `analytics.instructors.find(...)`
     inside the row loop — a linear search per person, so a thousand-person
     roster did a million comparisons to build one page. */
  const engineById = new Map(
    passes.flatMap((pass) => pass.instructors.map((r) => [r.instructorId, r] as const)),
  );

  const searchedIds = searched.map((i) => i.id);

  /* ── Which dates were filed, for everybody, without their text ───────────
   * One grouped read over the range. The counts are needed for every person who
   * survived the search — the summary totals below are over all of them, not
   * over the page — and none of that needs a single remark. The remarks are
   * fetched separately, for the page only, further down. */
  const filed =
    searchedIds.length === 0
      ? []
      : await prisma.worklogEntry.groupBy({
          by: ["instructorId", "logDate"],
          where: {
            instructorId: { in: searchedIds },
            logDate: { gte: toDateOnly(from), lte: toDateOnly(to) },
          },
          _count: { _all: true },
          /* The minutes as well as the count, because the sheet's hours column
             and the sort that orders by it are both the sum of what people
             recorded. See the sort below for why that is not the engine's
             figure. */
          _sum: { workingMinutes: true },
          /* When the day was last written, for the dashboard's "Last Activity"
             column. Folded into the grouped read that was already happening, so
             it costs no extra query and cannot become an N+1. Additive: no
             existing caller reads it and no existing figure moves. */
          _max: { updatedAt: true },
        });

  const filedByInstructor = new Map<string, Map<string, number>>();
  const recordedMinutes = new Map<string, number>();
  const lastRecordedAt = new Map<string, Date>();
  for (const row of filed) {
    const bucket = filedByInstructor.get(row.instructorId) ?? new Map<string, number>();
    bucket.set(row.logDate.toISOString().slice(0, 10), row._count._all);
    filedByInstructor.set(row.instructorId, bucket);
    recordedMinutes.set(
      row.instructorId,
      (recordedMinutes.get(row.instructorId) ?? 0) + (row._sum.workingMinutes ?? 0),
    );
    const at = row._max.updatedAt;
    const seen = lastRecordedAt.get(row.instructorId);
    if (at && (!seen || at > seen)) lastRecordedAt.set(row.instructorId, at);
  }

  /* Every person who survived the search, as the numbers the filters and the
     counts are decided on. No remarks, no notes, no per-day rows — those are
     read for the page once the page is known. */
  const measured = searched.map((instructor) => {
    const engineRow = engineById.get(instructor.id);
    const filedDates = filedByInstructor.get(instructor.id);

    const days: DayCell[] = (engineRow?.days ?? []).map((day) => ({
      date: day.date,
      hours: round(day.productiveHours),
      activityCount: filedDates?.get(day.date) ?? 0,
      isWorkingDay: day.isWorkingDay,
      capacityHours: round(day.capacityHours),
      status: statusOf(day),
    }));

    /* The engine's own total, not a re-sum of the rounded day cells.
     *
     * `d.hours` is each day rounded to two places, so adding them back up
     * rounds first and sums second: three twenty-minute days came to 0.99
     * here while every other surface said 1. The engine accumulates raw and
     * rounds once, which is the same arithmetic the analytics screen shows —
     * and one number should have one computation. */
    const totalHours = engineRow?.productiveHours ?? 0;
    let activityCount = 0;
    if (filedDates) for (const n of filedDates.values()) activityCount += n;

    // Across the range: missing if not one working day was recorded, complete
    // if every working day was, partial in between.
    const working = days.filter((d) => d.status !== "off");
    const recorded = working.filter((d) => d.status !== "missing").length;
    const status: DayCell["status"] =
      working.length === 0
        ? "off"
        : recorded === 0
          ? "missing"
          : recorded === working.length && working.every((d) => d.status === "complete")
            ? "complete"
            : "partial";

    return {
      instructor,
      days,
      totalHours,
      /* What the sheet's hours column prints, which is not always what the
         engine reports: the column sums the minutes people recorded, and the
         engine applies the university's capacity rules to them. Ordering a
         list by one number while displaying another is how a list stops making
         sense, so the sort below uses this one. */
      recordedMinutes: recordedMinutes.get(instructor.id) ?? 0,
      lastRecordedAt: lastRecordedAt.get(instructor.id)?.toISOString() ?? null,
      activityCount,
      status,
    };
  })
    // Status is filtered here for the same reason it was filtered last before:
    // it is a property of what the range contains, and the counts must reflect
    // what is on screen.
    .filter((row) => !wantedStatus || row.status === wantedStatus);

  /* ── Coverage, from the one reader that computes it ─────────────────────
   * Not recomputed here and not approximated. `readWorklogCoverage` is the only
   * thing in this product that knows about working weeks, holidays, approved
   * leave, start dates, exits and dates the calendar has not reached; this route
   * reads its answer and classifies it with the same function the cards use.
   *
   * Bulk, and needed anyway: the filter below and the tally beside it are both
   * about the whole filtered roster rather than the page. */
  const coverage = await readWorklogCoverage({
    instructorIds: measured.map((r) => r.instructor.id),
    periodStart: from,
    periodEnd: to,
  });

  /* What the roster looks like as a whole — over everyone the search and the
     status filter left, NOT over the coverage-filtered subset and NOT over the
     page. Asking "who is missing a worklog?" must not change the number of
     people said to be missing one. */
  const coverageTally = { ...emptyTally };
  for (const row of measured) {
    coverageTally[coverageState(coverage.get(row.instructor.id) ?? null)] += 1;
  }

  const filtered = measured.filter((row) =>
    matchesCoverageFilter(
      coverageState(coverage.get(row.instructor.id) ?? null),
      coverageWanted as CoverageFilter,
    ),
  );

  /* Ordered before the page is cut, or the page would be a slice of an
     arbitrary order. `roster` is the order the rows were created in, which is
     what this endpoint answered with before it sorted anything — a caller that
     names no sort still gets exactly that. */
  if (sort === "name") {
    filtered.sort((a, b) => a.instructor.user.name.localeCompare(b.instructor.user.name));
  } else if (sort !== "roster") {
    // Sorted on the SAME figure the last column shows — see `recordedMinutes`.
    filtered.sort((a, b) =>
      sort === "total-desc"
        ? b.recordedMinutes - a.recordedMinutes
        : a.recordedMinutes - b.recordedMinutes,
    );
  }

  const total = filtered.length;
  const pageRows = everyRow ? filtered : filtered.slice((page - 1) * limit, page * limit);
  const pageIds = pageRows.map((r) => r.instructor.id);

  /* ── The part that is fetched for the page, and only for the page ────────
   *
   * This read `ActivityLog` and returned a list of ACTIVITIES per instructor —
   * each with a clock range, a named deliverable, a category and a parsed
   * quantity. There is one row per instructor per day now, and the four fields
   * it holds are the four the form collects.
   *
   * `submission` went with it: the narrative submission workflow is gone, so
   * there is nothing to read a review state from. */
  const logs =
    detail && pageIds.length > 0
      ? await prisma.worklogEntry.findMany({
          where: {
            instructorId: { in: pageIds },
            logDate: { gte: toDateOnly(from), lte: toDateOnly(to) },
          },
          select: {
            id: true,
            instructorId: true,
            logDate: true,
            deliverable: true,
            deliverableQuantity: true,
            workingMinutes: true,
            remarks: true,
            status: true,
            source: true,
          },
          orderBy: [{ logDate: "asc" }],
        })
      : [];

  /* Their own remarks about each day. Read alongside the activities because a
   * manager reading a row wants what the person SAID about it, not a summary
   * assembled from the topics the reader happened to extract. */
  const notes =
    detail && pageIds.length > 0
      ? await prisma.worklogDayNote.findMany({
          where: {
            instructorId: { in: pageIds },
            workDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) },
          },
          select: { instructorId: true, workDate: true, note: true },
        })
      : [];

  const notesByInstructor = new Map<string, Record<string, string>>();
  for (const n of notes) {
    const bucket = notesByInstructor.get(n.instructorId) ?? {};
    bucket[n.workDate.toISOString().slice(0, 10)] = n.note;
    notesByInstructor.set(n.instructorId, bucket);
  }

  const byInstructor = new Map<string, typeof logs>();
  for (const log of logs) {
    const bucket = byInstructor.get(log.instructorId);
    if (bucket) bucket.push(log);
    else byInstructor.set(log.instructorId, [log]);
  }

  const rows = pageRows.map((row) => ({
    instructorId: row.instructor.id,
    name: row.instructor.user.name,
    email: row.instructor.user.email,
    avatarUrl: row.instructor.user.avatarUrl,
    employeeCode: row.instructor.employeeCode,
    /* Additive. Nothing that already read this row is affected, and no existing
       key changed meaning. */
    universityId: row.instructor.universityId,
    universityName: row.instructor.university.name,
    managerId: row.instructor.manager?.id ?? null,
    /* Null is a real state — an admin has not placed them yet — and the sheet
       renders it as "Unassigned" rather than hiding the row. */
    managerName: row.instructor.manager?.user.name ?? null,
    totalHours: row.totalHours,
    /* ── The figure the roster's Total Hours column prints ────────────────
     * Additive, and it closes a mismatch rather than adding a preference.
     *
     * `totalHours` is the ENGINE's number: recorded minutes with the
     * university's capacity rules applied. `recordedMinutes` is what people
     * actually wrote down, and it is what this endpoint has always SORTED by —
     * see the note where it is computed. The old sheet summed the same minutes
     * itself, from the day rows it was given, so the column and the sort agreed.
     *
     * The overview table has no day rows to sum, so without this it would have
     * had to print the engine's figure while the server ordered the list by a
     * different one — "sorting by one number while displaying another", which
     * is exactly what that note exists to forbid. Both are returned; nothing
     * that read `totalHours` is affected. */
    recordedMinutes: row.recordedMinutes,
    /* When this person last wrote a day in the range. The manager dashboard's
       "Last Activity" column; nothing else reads it. */
    lastRecordedAt: row.lastRecordedAt,
    activityCount: row.activityCount,
    status: row.status,
    days: row.days,
    notes: notesByInstructor.get(row.instructor.id) ?? {},
    /* One row per day, in the four fields the form collects.

       This was a list of ACTIVITIES: each with a clock range, a named
       deliverable, a category, a parsed quantity, and a review state read
       off the submission that produced it. None of those exist. The key
       stays `activities` so the sheet's own shape does not have to change
       in the same edit — it is renamed when the sheet moves. */
    activities: (byInstructor.get(row.instructor.id) ?? []).map((day) => ({
      id: day.id,
      date: day.logDate.toISOString().slice(0, 10),
      deliverable: day.deliverable,
      deliverableQuantity: day.deliverableQuantity,
      workingMinutes: day.workingMinutes,
      remarks: day.remarks,
      status: day.status,
      source: day.source,
    })),
  }));

  /* ── Who answers for an instructor nobody leads ─────────────────────────
   * An unassigned instructor's held day would otherwise belong to no queue at
   * all: `narrowManager` pins a manager to their own roster, and nobody's
   * roster contains them. Their notification already goes to the university's
   * primary manager, so their approval does too — the alternative is a day
   * that stays unrecorded because the person who could decide it was never
   * shown it.
   */
  // Same rule as the roster above, so the queue and the table agree about who
  // this manager answers for.
  const approvals = await pendingApprovals(mine, answersForUnassigned);

  return NextResponse.json({
    approvals,
    period: { from, to },
    timezone: roster[0]!.university.timezone,
    // The size of the roster BEFORE any filter, so the page can say "showing 3
    // of 28" — a filtered count on its own cannot tell you what it is 3 of.
    rosterTotal: roster.length,
    /* The page, and what it is a page of. `total` is every person who matched
       the search, the status and the coverage filter — not the page, and not
       the roster. `Pagination` renders nothing at all when everything fits, so
       a roster of twenty-eight looks exactly as it did. */
    page: everyRow ? 1 : page,
    limit: everyRow ? Math.max(total, 1) : limit,
    total,
    hasMore: everyRow ? false : page * limit < total,
    /* Every figure here is over the FULL filtered roster. A summary that
       described the page would change when somebody turned to page two. */
    summary: {
      instructors: total,
      submitted: filtered.filter((r) => r.status !== "missing" && r.status !== "off").length,
      missing: filtered.filter((r) => r.status === "missing").length,
      totalHours: round(filtered.reduce((n, r) => n + r.totalHours, 0)),
      totalActivities: filtered.reduce((n, r) => n + r.activityCount, 0),
    },
    instructors: rows,
    /* ── What the two organisation filters may offer ────────────────────
     * Derived from the AUTHORISED roster already in memory, so the dropdowns
     * cost no query and can never list a university or a manager the caller
     * may not see. Sorted by name because a select is read, not scanned.
     *
     * Over the whole roster, deliberately — not over the current filter — so
     * picking a university does not empty the manager list beside it. */
    filters: {
      universities: [
        ...new Map(roster.map((i) => [i.university.id, i.university.name])).entries(),
      ]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      managers: [
        ...new Map(
          roster.filter((i) => i.manager).map((i) => [i.manager!.id, i.manager!.user.name]),
        ).entries(),
      ]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      /* Stated rather than inferred: a sheet showing nobody unassigned and a
         sheet whose roster has no unassigned people look identical otherwise. */
      hasUnassigned: roster.some((i) => !i.manager),
    },
    /* Coverage for the rows being shown, so the cards need no second request,
       and the tally for the whole filtered roster, so the line above them
       describes the roster rather than the page. */
    coverage: Object.fromEntries(pageIds.map((id) => [id, coverage.get(id) ?? null])),
    coverageTally,
  });
}, { roles: ["MANAGER", "ADMIN"] });
