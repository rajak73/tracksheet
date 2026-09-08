import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db";
import { withAuth } from "@/server/http/route";
import { ApiError } from "@/server/http/errors";
import { assertCanManageInstructor } from "@/server/auth/scope";
import { assertValidDate } from "@/server/time/schedule-windows";
import { toDateOnly } from "@/server/time/workday";
import { createNotification } from "@/server/notifications/service";
import { logAudit } from "@/server/audit/logger";

/**
 * "You have not written up this day yet."
 *
 * ── A nudge, and nothing more ─────────────────────────────────────────────
 * This writes a notification. It creates no activity, changes no hours and
 * touches no submission — a manager who could fill in somebody else's timesheet
 * would make the record of who did what untrue, and the utilisation figure the
 * manager is themselves measured on is derived from that record.
 *
 * ── It refuses to nag about a day that is already in ──────────────────────
 * Checked against the rows rather than against what the caller's screen said,
 * because a dashboard can be a few minutes stale and "you have not submitted"
 * arriving after somebody just did is how people stop reading notifications.
 *
 * ── One per instructor per day ────────────────────────────────────────────
 * The dedupe key carries the date, so pressing the button twice — or two
 * managers pressing it — leaves one message rather than a pile.
 */

const Remind = z.object({
  workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const POST = withAuth<{ id: string }>(
  async ({ scope, params, req, principal }) => {
    const input = Remind.parse(await req.json().catch(() => null));
    // The regex admits 2026-13-45, which becomes an Invalid Date and reaches
    // Prisma as a 500. `assertValidDate` is the one place that says what a real
    // calendar date is; every other dated route already asks it.
    assertValidDate(input.workDate);

    const instructor = await prisma.instructor.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        universityId: true,
        managerId: true,
        university: { select: { primaryManagerId: true } },
        userId: true,
        user: { select: { isActive: true } },
      },
    });
    if (!instructor) throw new ApiError(404, "NOT_FOUND", "Instructor not found");
    /* A reminder is a write on a roster: it puts a notification in somebody's
       bell. A manager may nudge their own people, not a peer's. */
    assertCanManageInstructor(scope, instructor, instructor.university.primaryManagerId);

    if (!instructor.user.isActive) {
      throw new ApiError(400, "INSTRUCTOR_INACTIVE", "That instructor's account is deactivated.");
    }

    /* ── Has this day actually been filed? ──────────────────────────────
     * `WorklogEntry` is the raw worklog: the submit route upserts one row per
     * instructor per day into it and writes nothing else.
     *
     * This counted `activityLog` — `ActivityLog_deprecated` — which the
     * application stopped writing when the worklog moved to one row per day.
     * The count was therefore always zero and the guard below never fired, so
     * a manager could send "your worklog is not in yet" about a day the
     * instructor had filed. That is the opposite of what this endpoint's own
     * comment promises, and the nudge lands in the instructor's bell.
     *
     * Existence IS the rule, with no status filter: that is exactly how
     * `readWorklogCoverage` and the roster's filed-days `groupBy` decide a day
     * was submitted, and a reminder must agree with the coverage figure that
     * put the missing day on screen in the first place. `toDateOnly` is the
     * same date normalisation every other dated read here uses, so this
     * introduces no second interpretation of what a day is. */
    const already = await prisma.worklogEntry.count({
      where: {
        instructorId: instructor.id,
        logDate: toDateOnly(input.workDate),
      },
    });
    if (already > 0) {
      throw new ApiError(
        409,
        "ALREADY_SUBMITTED",
        "That day is already recorded — there is nothing to remind them about.",
      );
    }

    await createNotification({
      userId: instructor.userId,
      universityId: instructor.universityId,
      type: "WORKLOG_REMINDER",
      title: "Your worklog is not in yet.",
      message: `Your manager is waiting on your worklog for ${input.workDate}. Write your day in your own words — it only takes a moment.`,
      dedupeKey: `worklog-reminder:${instructor.id}:${input.workDate}`,
    });

    await logAudit(principal, scope, {
      action: "WORKLOG_REMINDER_SENT",
      entityType: "Instructor",
      entityId: instructor.id,
      universityId: instructor.universityId,
      metadata: { workDate: input.workDate },
    });

    return NextResponse.json({ ok: true });
  },
  { roles: ["MANAGER", "ADMIN"] },
);
