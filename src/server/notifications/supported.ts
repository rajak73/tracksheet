/**
 * Which notification types this product still produces.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 * `Notification.type` is free text with a `GENERAL` default, so the database
 * happily holds types that nothing writes any more. It does: the local dataset
 * carries 41 rows of `MISSED_CLOSING` — "Daily closing not recorded" — from the
 * exception engine that was decommissioned along with the two activity types it
 * watched. An instructor opening the bell met a column of alerts about a
 * concept the product no longer has, and there was nothing they could do about
 * any of them.
 *
 * A notification is a request to act. One whose feature no longer exists is not
 * a notification; it is a record. So the rows stay — history is not rewritten
 * to tidy a list — and the bell shows what a person can still act on.
 *
 * ── Why a list, and why it lives here ─────────────────────────────────────
 * Every entry below was established by finding its WRITER, not by reading its
 * name. The four producers are:
 *
 *   WORKLOG_REMINDER      `/api/instructors/[id]/remind`, when a manager nudges
 *   DELIVERABLE_DUE       `runNotificationSweep`, deliverable inside the warning
 *   DELIVERABLE_OVERDUE   `runNotificationSweep`, deliverable past its date
 *   REPORT_READY          `/api/universities/[id]/reports`, export finished
 *
 * `GENERAL` is here for a different reason: it is the column default and the
 * fallback in `createNotification` for any caller that omits a type. No current
 * caller omits one — but a future caller that does must reach the bell rather
 * than vanish into a filter nobody remembered to update. Silence is the one
 * failure mode a notification system must not have.
 *
 * One module, imported by the route. A second copy of this list somewhere else
 * is how a type ends up supported in the query and hidden in the badge.
 */

export const SUPPORTED_NOTIFICATION_TYPES = [
  "GENERAL",
  "WORKLOG_REMINDER",
  "DELIVERABLE_DUE",
  "DELIVERABLE_OVERDUE",
  "REPORT_READY",
] as const;

export type SupportedNotificationType = (typeof SUPPORTED_NOTIFICATION_TYPES)[number];

/** Whether a stored row describes something this product still does. */
export function isSupportedNotificationType(type: string): boolean {
  return (SUPPORTED_NOTIFICATION_TYPES as readonly string[]).includes(type);
}

/**
 * The Prisma clause that narrows a query to what a person can act on.
 *
 * Exported as a value rather than spelled out at each call site, so the bell's
 * list and its unread count cannot disagree about which rows exist.
 */
export const supportedNotificationWhere = {
  type: { in: [...SUPPORTED_NOTIFICATION_TYPES] },
};
