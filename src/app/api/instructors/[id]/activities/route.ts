import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { assertCanReadInstructorWork } from "@/server/auth/scope";
import { withAuth } from "@/server/http/route";
import { parseDateParam, parseLimit, parsePage } from "@/server/http/params";

/**
 * Two accepted interval forms (see LogActivityInput in the logger):
 * absolute instants, or the wall-clock fields a person typed, resolved
 * server-side against the UNIVERSITY's timezone. The UI sends the local
 * form — building instants in the browser used `new Date()` in the
 * BROWSER's zone and silently booked work on the wrong university-local day.
 */
/* `POST /activities` is gone, with `ActivityLog` and the taxonomy it wrote.
 *
 * It took an `activityTypeCode`, resolved it against `ActivityType`, enforced
 * that type's `isOncePerDay` flag and wrote a row. None of those three things
 * exists now: the type table is dropped, one row per instructor per day makes
 * once-per-day structurally true, and a day is written through the worklog
 * route. `server/activities/logger.ts` went with it — it had no other caller.
 */

export const GET = withAuth<{ id: string }>(async ({ scope, params, req }) => {
  const instructor = await prisma.instructor.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      universityId: true,
      managerId: true,
      university: { select: { primaryManagerId: true } } } });

  if (!instructor) {
    return NextResponse.json(
      { error: { code: "NOT_FOUND", message: "Instructor not found" } },
      { status: 404 }
    );
  }

  /* Roster-level, not tenant-level: this returns the instructor's own work, and
   * a manager's reach over that is their roster. See the note on
   * `assertCanReadInstructorWork`. An off-roster id answers 404, exactly as an
   * unknown one does. */
  assertCanReadInstructorWork(scope, instructor, instructor.university.primaryManagerId);

  // Optional date filters
  const url = new URL(req.url);
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  // Validated up front so a malformed ?from= is a 400, not a Prisma crash.
  const fromDate = parseDateParam(from, "from");
  const toDate = parseDateParam(to, "to");
  const page = parsePage(url.searchParams.get("page"));
  const limit = parseLimit(url.searchParams.get("limit"), { fallback: 100, max: 500 });

  let dateFilter = {};
  if (fromDate || toDate) {
    dateFilter = {
      logDate: {
        ...(fromDate ? { gte: fromDate } : {}),
        ...(toDate ? { lte: toDate } : {}) } };
  }

  const where = { instructorId: instructor.id, ...dateFilter };

  /* ── One instructor's recorded days ──────────────────────────────────────
   * `WorklogEntry`, which is where the submit route puts them: one row per
   * instructor per day, holding the four fields the form collects.
   *
   * This read `activityLog` — `ActivityLog_deprecated` — a table the
   * application stopped writing when the worklog became one row per day. It
   * therefore returned an empty list for every instructor and every date, and
   * the admin screen that calls it showed "No activity recorded" over days that
   * had been filed. Its caller made the mismatch worse by rendering
   * `activityType.label`, a relation the taxonomy migration dropped.
   *
   * The envelope is unchanged — same keys, same pagination semantics. What
   * changed is the shape of an item, which had to: a day has no clock range to
   * report and no activity type to be labelled by. */
  const [activities, total, university] = await Promise.all([
    prisma.worklogEntry.findMany({
      where,
      orderBy: { logDate: "desc" },
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        logDate: true,
        deliverable: true,
        deliverableQuantity: true,
        workingMinutes: true,
        remarks: true,
        status: true,
        source: true,
      },
    }),
    prisma.worklogEntry.count({ where }),
    prisma.university.findUnique({
      where: { id: instructor.universityId },
      select: { timezone: true } }),
  ]);

  // The zone these instants should be DISPLAYED in. Without it, pages fell
  // back to rendering UTC — an instructor typed 10:00 and read back 04:30.
  return NextResponse.json({
    /* The key is kept so existing callers keep reading the same field; the
       items inside it are worklog days, in the three boxes they were written
       in, verbatim. */
    activities: activities.map((d) => ({
      id: d.id,
      logDate: d.logDate.toISOString().slice(0, 10),
      deliverable: d.deliverable,
      deliverableQuantity: d.deliverableQuantity,
      workingMinutes: d.workingMinutes,
      remarks: d.remarks,
      status: d.status,
      source: d.source,
    })),
    timezone: university?.timezone ?? "UTC",
    page,
    limit,
    total,
    hasMore: page * limit < total });
});
