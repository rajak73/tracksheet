/**
 * Worklog coverage: how many days somebody was expected to file, and did.
 *
 * ── This is not a score ───────────────────────────────────────────────────
 * It answers one question — "was a worklog expected on this date, and is there
 * one?" — and nothing else. It says nothing about how long anybody worked, how
 * well, or whether thirty hours in a week is a lot. Coverage and hours are two
 * dimensions and the UI keeps them apart; mixing them is how "4 / 6" starts
 * being read as a mark out of six.
 *
 * ── Every rule here already existed ───────────────────────────────────────
 * None of the policy below is invented. The product had already decided what a
 * working day is and when nothing is expected:
 *
 *   `resolveWorkingDay`  the day-of-week must be configured as a working day,
 *                        and the date must not be a university holiday.
 *
 * and the schema says the same about leave: "Approved leave REMOVES a day from
 * available capacity, so an instructor is never penalised ... for a day they
 * were not expected to work."
 *
 * So this reuses `resolveWorkingDay` rather than re-deciding, and adds approved
 * leave on top of it.
 *
 * ── It is now the ONLY answer to "which days are missing" ─────────────────
 * The exception engine used to ask the same question from the other side, over
 * `ActivityLog`, under the name MISSING_ACTIVITY. It is gone: every one of its
 * detectors was a statement about a clock range or an `ActivityLog` status, and
 * a worklog is now one row per day with neither. This file is what the roster's
 * Missing Days, the coverage tallies, the Missing Worklog panel and the
 * reminder guard all read.
 *
 * ── Coverage reads the RECORD, never the reading of it ────────────────────
 * A logged day is a `WorklogEntry` that exists. Nothing here touches
 * `DayExtraction` or `AiInsightCache`, and no model is called on any path: a
 * worklog whose extraction failed is still a worklog that was filed, and an
 * outage at the provider must never make somebody's submitted week look empty.
 *
 * ── Bulk, because a roster is twelve hundred people ───────────────────────
 * Four queries, whatever the roster size — instructors, their universities'
 * calendars, the worklogs in range, the approved leave in range — and then the
 * arithmetic in memory. A per-person query here would be a per-person query on
 * a screen that renders twelve hundred rows.
 */
import { prisma } from "@/server/db";
import { resolveWorkingDay, type UniversityTimeConfig } from "@/server/time/schedule-windows";
import { addDays } from "@/domain/periods";
import { toDateOnly, workDateFor } from "@/server/time/workday";

/** Why a date in the period was not expected to carry a worklog. */
export type ExclusionReason =
  /** The day of the week is not configured as a working day. */
  | "NOT_A_WORKING_DAY"
  /** A university holiday. */
  | "HOLIDAY"
  /** Approved leave covering this date. */
  | "APPROVED_LEAVE"
  /** Before this person's record begins — see `startOf`. */
  | "BEFORE_START"
  /** After the date they left. */
  | "AFTER_EXIT"
  /** Today has not reached it yet. */
  | "NOT_YET_REACHED";

export type WorklogCoverage = {
  /**
   * Every date in the period carrying a worklog. Never depends on AI status.
   *
   * Includes days nobody expected — somebody who filed on a Saturday filed on a
   * Saturday, and the record says so. This is what the card shows when there is
   * no denominator to pair it with.
   */
  loggedDays: number;
  /**
   * Filed days that were EXPECTED — the numerator whenever a denominator
   * exists.
   *
   * ── Why the pair is not `loggedDays / expectedDays` ───────────────────
   * An instructor working Mon–Fri who also filed the Saturday has six filed
   * days against five expected ones, and "6 / 5" is not a sentence anybody can
   * read: it looks like an error, and the missing Wednesday it conceals is the
   * one thing the metric exists to show. Counting submissions against the dates
   * they were asked for keeps the pair coherent — and keeps the arithmetic
   * closed, since `coveredDays + missingDates.length === expectedDays` always.
   *
   * The Saturday is not lost: it is in `loggedDays`, in the day view, and in
   * the hours the same card reports.
   */
  coveredDays: number;
  /**
   * Dates a worklog was expected on, or NULL when that cannot be derived.
   *
   * Null is a real answer and must stay one. A university with no working-week
   * configuration has not told us which days it works, and the number of days
   * in a calendar week is not an answer to that — printing "6 / 7" would state
   * an expectation nobody configured. The UI drops the denominator instead.
   */
  expectedDays: number | null;
  /** Expected dates with no worklog. Empty when `expectedDays` is null. */
  missingDates: string[];
  /**
   * Filed dates that were not expected — a Saturday, a holiday, a leave day.
   *
   * Neutral, and deliberately not called anything else. Somebody may quite
   * legitimately record work on a day nobody asked them to, and the record
   * saying so is not an error, a violation or a compliance signal. It is here
   * so the difference between `loggedDays` and `coveredDays` can be stated as
   * dates rather than left as an unexplained gap between two numbers.
   *
   * Free: the loop below has already decided, for every date in the period,
   * whether it was expected and whether it was filed.
   */
  extraSubmittedDates: string[];
  /** Every date the period covers that was not expected, and why. */
  excludedDates: Array<{ date: string; reason: ExclusionReason }>;
};

/** Every date from `from` to `to` inclusive, ascending. */
function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * The first date this person could have been expected to file.
 *
 * `Instructor.createdAt` is the date their record begins, and the product
 * already treats it as the floor for their worklog: the instructor's own sheet
 * clamps both date filters to it, so a range reaching further back has never
 * been able to show anything. Reusing it keeps one answer to "when does this
 * person's record start" rather than adding a second.
 *
 * It is a record-creation date rather than an employment start date, and the
 * schema has no separate joining date. That distinction matters for anyone
 * whose record was created after they joined — coverage will not expect days
 * before their record existed, which is the safe direction to be wrong in: it
 * never reports a missing worklog for a day the system could not have accepted
 * one.
 */
const startOf = (instructor: { createdAt: Date }, timezone: string) =>
  workDateFor(instructor.createdAt, timezone);

/**
 * Coverage for each of these people over this period.
 *
 * The singular case passes a list of one. Written this way round on purpose:
 * a singular function plus a loop is exactly how a roster screen becomes a
 * query per row.
 */
export async function readWorklogCoverage(input: {
  instructorIds: string[];
  periodStart: string;
  periodEnd: string;
}): Promise<Map<string, WorklogCoverage>> {
  const out = new Map<string, WorklogCoverage>();
  if (input.instructorIds.length === 0) return out;

  const fromDate = toDateOnly(input.periodStart);
  const toDate = toDateOnly(input.periodEnd);

  const instructors = await prisma.instructor.findMany({
    where: { id: { in: input.instructorIds } },
    select: {
      id: true,
      universityId: true,
      createdAt: true,
      /* When they left, if they did. The soft-delete column is the leavers
         list — `isActive` alone answers "can they sign in", which is a
         different question from "were they still here that week". */
      user: { select: { deletedAt: true } },
    },
  });

  const universityIds = [...new Set(instructors.map((i) => i.universityId))];

  const [universities, entries, leaves] = await Promise.all([
    prisma.university.findMany({
      where: { id: { in: universityIds } },
      select: {
        id: true,
        timezone: true,
        openingDurationMin: true,
        closingDurationMin: true,
        workingHours: {
          orderBy: { dayOfWeek: "asc" },
          select: { dayOfWeek: true, isWorkingDay: true, startMinute: true, endMinute: true },
        },
        holidays: {
          where: { date: { gte: fromDate, lte: toDate } },
          select: { date: true, name: true },
        },
      },
    }),
    /* The record itself. Ids and dates only: coverage counts submissions and
       has no business reading what anybody wrote. */
    prisma.worklogEntry.findMany({
      where: {
        instructorId: { in: input.instructorIds },
        logDate: { gte: fromDate, lte: toDate },
      },
      select: { instructorId: true, logDate: true },
    }),
    /* APPROVED only, and overlapping the period. A pending request has not
       removed anything. */
    prisma.leaveRequest.findMany({
      where: {
        instructorId: { in: input.instructorIds },
        status: "APPROVED",
        startDate: { lte: toDate },
        endDate: { gte: fromDate },
      },
      select: { instructorId: true, startDate: true, endDate: true },
    }),
  ]);

  const configById = new Map<string, UniversityTimeConfig>(
    universities.map((u) => [
      u.id,
      {
        id: u.id,
        timezone: u.timezone,
        openingDurationMin: u.openingDurationMin,
        closingDurationMin: u.closingDurationMin,
        workingHours: u.workingHours,
        holidays: u.holidays.map((h) => ({
          // A holiday is a local-calendar concept and the column is DATE.
          date: h.date.toISOString().slice(0, 10),
          name: h.name,
        })),
      },
    ]),
  );

  const loggedByInstructor = new Map<string, Set<string>>();
  for (const entry of entries) {
    const date = entry.logDate.toISOString().slice(0, 10);
    const set = loggedByInstructor.get(entry.instructorId) ?? new Set<string>();
    set.add(date);
    loggedByInstructor.set(entry.instructorId, set);
  }

  const leaveByInstructor = new Map<string, Array<{ start: string; end: string }>>();
  for (const leave of leaves) {
    const list = leaveByInstructor.get(leave.instructorId) ?? [];
    list.push({
      start: leave.startDate.toISOString().slice(0, 10),
      end: leave.endDate.toISOString().slice(0, 10),
    });
    leaveByInstructor.set(leave.instructorId, list);
  }

  const period = datesBetween(input.periodStart, input.periodEnd);

  for (const instructor of instructors) {
    const logged = loggedByInstructor.get(instructor.id) ?? new Set<string>();
    const loggedInPeriod = period.filter((d) => logged.has(d)).length;
    const config = configById.get(instructor.universityId);

    /* ── Nothing authoritative to divide by ──────────────────────────────
     * No configuration, or one that names no working days. Either way the
     * university has not said which days it works, and a calendar-day count is
     * not a substitute for that answer — so there is no denominator and the UI
     * shows the count alone. */
    if (!config || config.workingHours.length === 0) {
      out.set(instructor.id, {
        loggedDays: loggedInPeriod,
        coveredDays: loggedInPeriod,
        expectedDays: null,
        missingDates: [],
        extraSubmittedDates: [],
        excludedDates: [],
      });
      continue;
    }

    const today = workDateFor(new Date(), config.timezone);
    const start = startOf(instructor, config.timezone);
    const exit = instructor.user?.deletedAt
      ? workDateFor(instructor.user.deletedAt, config.timezone)
      : null;
    const leave = leaveByInstructor.get(instructor.id) ?? [];

    const missingDates: string[] = [];
    const extraSubmittedDates: string[] = [];
    const excludedDates: Array<{ date: string; reason: ExclusionReason }> = [];
    let expected = 0;
    let covered = 0;

    for (const date of period) {
      /* ── The future is not missing ───────────────────────────────────
       * A month in progress must not report its remaining days as absent
       * worklogs, and a period the reader has navigated forward into must not
       * report all of itself as absent. Today is still expected: the day has
       * arrived, and a day nobody has filed yet is exactly what this is for. */
      /* Excluded from expectation, in one place, so a date can only ever leave
         this loop by one door. A filing on such a date is recorded as an extra
         submission rather than silently dropped — that is the whole difference
         between `loggedDays` and `coveredDays`, and it should be nameable. */
      const exclude = (reason: ExclusionReason) => {
        excludedDates.push({ date, reason });
        if (logged.has(date)) extraSubmittedDates.push(date);
      };

      if (date > today) {
        exclude("NOT_YET_REACHED");
        continue;
      }
      if (date < start) {
        exclude("BEFORE_START");
        continue;
      }
      if (exit && date > exit) {
        exclude("AFTER_EXIT");
        continue;
      }

      const resolved = resolveWorkingDay(config, date);
      if (!resolved.isWorkingDay) {
        exclude(resolved.nonWorkingReason === "HOLIDAY" ? "HOLIDAY" : "NOT_A_WORKING_DAY");
        continue;
      }

      if (leave.some((l) => date >= l.start && date <= l.end)) {
        exclude("APPROVED_LEAVE");
        continue;
      }

      expected += 1;
      /* Presence of the record, not its contents. A worklog recording zero
         minutes is a worklog somebody filed, and treating it as absent would
         report a submitted day as missing. */
      if (logged.has(date)) covered += 1;
      else missingDates.push(date);
    }

    out.set(instructor.id, {
      loggedDays: loggedInPeriod,
      coveredDays: covered,
      expectedDays: expected,
      missingDates,
      extraSubmittedDates,
      excludedDates,
    });
  }

  /* An id that matched no instructor still gets an answer, so a caller reading
     the map by id never has to tell "absent" from "nothing expected". */
  for (const id of input.instructorIds) {
    if (!out.has(id)) {
      out.set(id, {
        loggedDays: 0,
        coveredDays: 0,
        expectedDays: null,
        missingDates: [],
        extraSubmittedDates: [],
        excludedDates: [],
      });
    }
  }

  return out;
}
