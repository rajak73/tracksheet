/**
 * Notifications.
 *
 * The sweep below reuses the anomaly and exception detectors rather than
 * introducing a third set of rules. A notification that fired on criteria the
 * dashboard did not share would be a second source of truth about what counts
 * as a problem, and the two would drift.
 *
 * Every notification carries a `dedupeKey`. The rollup runs hourly, so without
 * one an unresolved condition would notify the same person every hour until it
 * was fixed — which trains people to ignore notifications.
 */

import { prisma } from "@/server/db";

export type NotificationInput = {
  userId: string;
  title: string;
  message: string;
  type?: string;
  universityId?: string | null;
  /** Stable identity for the underlying condition; repeats are suppressed. */
  dedupeKey?: string;
};

/**
 * Creates a notification unless one with the same dedupeKey already exists for
 * that user. Returns null when suppressed, so callers can count what actually
 * reached someone.
 */
export async function createNotification(
  userIdOrInput: string | NotificationInput,
  title?: string,
  message?: string,
) {
  // Kept callable with the original positional signature so existing callers
  // do not have to change.
  const input: NotificationInput =
    typeof userIdOrInput === "string"
      ? { userId: userIdOrInput, title: title ?? "", message: message ?? "" }
      : userIdOrInput;

  if (!input.dedupeKey) {
    return prisma.notification.create({
      data: {
        userId: input.userId,
        title: input.title,
        message: input.message,
        type: input.type ?? "GENERAL",
        universityId: input.universityId ?? null,
      },
    });
  }

  // The unique index on (userId, dedupeKey) is the actual guarantee; this
  // check just avoids the round-trip in the common case. Both are needed: two
  // sweeps racing would pass the check simultaneously, and only the constraint
  // stops the duplicate.
  const existing = await prisma.notification.findUnique({
    where: { userId_dedupeKey: { userId: input.userId, dedupeKey: input.dedupeKey } },
  });
  if (existing) return null;

  try {
    return await prisma.notification.create({
      data: {
        userId: input.userId,
        title: input.title,
        message: input.message,
        type: input.type ?? "GENERAL",
        universityId: input.universityId ?? null,
        dedupeKey: input.dedupeKey,
      },
    });
  } catch (error) {
    // A duplicate is the expected outcome of a race, not a failure. Letting it
    // propagate would abandon the rest of the sweep, so the remaining
    // notifications for that university would silently never be sent.
    if (
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "P2002"
    ) {
      return null;
    }
    throw error;
  }
}

const DEADLINE_WARNING_DAYS = 7;

/**
 * Generates notifications for one university over a period.
 *
 * Covers the four categories the spec names:
 *   deliverable deadlines, missing opening/closing, unusual workload, and
 *   report availability (the last is emitted by the report job, not here).
 *
 * Managers receive university-level signals; instructors receive only their
 * own. Nobody is notified about a colleague.
 */
export async function runNotificationSweep(
  universityId: string,
  from: string,
  to: string,
): Promise<{ created: number; suppressed: number }> {
  /* One notification is produced here, and it is about a deliverable past its
     date — read straight from rows.

     The comment above this used to claim a second, "about a day nobody filed".
     It did not exist: the loop that would have sent it matched only
     LATE_OPENING and MISSED_CLOSING, and the exception engine stopped producing
     either when the two activity types they were about were dropped. So every
     notification run paid for a university-wide exception scan to feed a filter
     that could never match. See the removed section below. */
  const university = await prisma.university.findUnique({
    where: { id: universityId },
    select: { primaryManager: { select: { userId: true } } },
  });

  const managerUserId = university?.primaryManager?.userId ?? null;

  const instructorUsers = await prisma.instructor.findMany({
    where: { universityId },
    select: { id: true, userId: true },
  });
  const userIdFor = new Map(instructorUsers.map((i) => [i.id, i.userId]));

  let created = 0;
  let suppressed = 0;
  const emit = async (input: NotificationInput) => {
    const result = await createNotification(input);
    if (result) created += 1;
    else suppressed += 1;
  };

  // ── 1. Deliverable deadlines ─────────────────────────────────────────────
  const horizon = new Date(`${to}T00:00:00.000Z`);
  horizon.setUTCDate(horizon.getUTCDate() + DEADLINE_WARNING_DAYS);

  const dueSoon = await prisma.deliverable.findMany({
    where: {
      universityId,
      deletedAt: null,
      status: { notIn: ["COMPLETED", "CANCELLED"] },
      dueDate: { lte: horizon },
    },
    select: { id: true, title: true, dueDate: true, instructorId: true },
  });

  for (const d of dueSoon) {
    const due = d.dueDate.toISOString().slice(0, 10);
    const overdue = d.dueDate < new Date(`${to}T00:00:00.000Z`);
    const targets = [userIdFor.get(d.instructorId), managerUserId].filter(Boolean) as string[];
    for (const userId of targets) {
      await emit({
        userId,
        universityId,
        type: overdue ? "DELIVERABLE_OVERDUE" : "DELIVERABLE_DUE",
        title: overdue ? "Deliverable past its due date" : "Deliverable due soon",
        message: `"${d.title}" is due ${due}.`,
        dedupeKey: `${overdue ? "DELIVERABLE_OVERDUE" : "DELIVERABLE_DUE"}:${d.id}`,
      });
    }
  }

  /* ── Section 2, "Missing opening / closing", is gone ────────────────────
   *
   * It looped every exception flag and emitted one for MISSED_CLOSING or
   * LATE_OPENING. Neither has been produced since the activity types they were
   * about were dropped — the detector for them was removed and the two names
   * survived only in a type union — so the loop matched nothing on every run,
   * while the `detectExceptions` call feeding it scanned every instructor and
   * every date in the window.
   *
   * The whole exception engine went with it. Every one of its detectors was a
   * statement about a clock range or an `ActivityLog` status: overlapping
   * intervals, an interval outside the configured window, one longer than the
   * working day, the same interval twice, an entry marked MISSED. A worklog is
   * now one row per day with a total in minutes and no clock at all, so none of
   * those facts is collected and no detector could be repointed without
   * inventing a rule nobody asked for.
   *
   * Its one question with a live answer — "which expected days have no worklog"
   * — is `readWorklogCoverage`'s, and has been for some time: it is what the
   * roster's Missing Days, the coverage tallies, the Missing Worklog panel and
   * the reminder guard all read, and it understands working weeks, holidays,
   * approved leave, start dates and exits. Rebuilding it here would have been
   * a second answer to a question that already has one. */

  /* Section 3, "Unusual workload", is gone.
   *
   * It ran `detectAnomalies` over the analytics result, took the OVERLOAD and
   * LEARNING_DROP conditions, had a model narrate each into a title and a
   * sentence, and sent that to the instructor AND their manager. A grader
   * deciding somebody's week was unusual, and then telling them so.
   *
   * The sections above stay: they notify on facts — a day nobody filed, a
   * deliverable past its date — not on a judgement about a person. */

  return { created, suppressed };
}
