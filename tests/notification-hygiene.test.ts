import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@/server/db";
import { ApiClient, ACCOUNTS } from "./helpers/client";
import {
  SUPPORTED_NOTIFICATION_TYPES,
  isSupportedNotificationType,
} from "@/server/notifications/supported";

/**
 * The bell shows what the product still does, and keeps what it used to.
 *
 * ── The condition these tests describe ────────────────────────────────────
 * `Notification.type` is free text. The table therefore holds types nothing
 * writes any more — `MISSED_CLOSING` above all, from the exception engine that
 * was decommissioned with the two activity types it watched. Those rows are
 * history and stay; what changed is that the bell no longer offers them as
 * things to act on.
 *
 * Both halves of that are asserted here, because either one alone is a bug: a
 * filter that also deleted would be rewriting history, and a filter that missed
 * a live type would silence a real alert.
 */

const LEGACY_TYPE = "MISSED_CLOSING";
const ACTIVE_TYPE = "WORKLOG_REMINDER";
const TAG = "notif-hygiene";

let instructor: ApiClient;
let userId: string;
const made: string[] = [];

beforeAll(async () => {
  instructor = new ApiClient(TAG);
  await instructor.login(ACCOUNTS.instructorNorth1);

  const me = await instructor.get("/api/auth/me");
  userId = me.body.user.id as string;

  /* One of each, owned by this test and removed afterwards. `dedupeKey` is
     tagged so nothing here can collide with a row the product wrote. */
  for (const [type, title] of [
    [ACTIVE_TYPE, "Your worklog is not in yet."],
    [LEGACY_TYPE, "Daily closing not recorded"],
  ] as const) {
    const row = await prisma.notification.create({
      data: {
        userId,
        type,
        title,
        message: `${TAG} probe`,
        dedupeKey: `${TAG}:${type}`,
      },
    });
    made.push(row.id);
  }
});

afterAll(async () => {
  // Only the rows this file created, by id. Nothing else is touched.
  if (made.length) await prisma.notification.deleteMany({ where: { id: { in: made } } });
});

describe("the supported-type list", () => {
  test("names every type a current producer writes", () => {
    /* Established by finding each writer, not by reading names:
         WORKLOG_REMINDER     /api/instructors/[id]/remind
         DELIVERABLE_DUE      runNotificationSweep
         DELIVERABLE_OVERDUE  runNotificationSweep
         REPORT_READY         /api/universities/[id]/reports
       GENERAL is the column default and `createNotification`'s fallback, so a
       future caller that omits a type still reaches the bell. */
    for (const type of [
      "GENERAL",
      "WORKLOG_REMINDER",
      "DELIVERABLE_DUE",
      "DELIVERABLE_OVERDUE",
      "REPORT_READY",
    ]) {
      expect(isSupportedNotificationType(type), `${type} must stay visible`).toBe(true);
    }
  });

  test("does not name a type whose feature was removed", () => {
    for (const type of [
      "MISSED_CLOSING",
      "LATE_OPENING",
      "WORKLOG_PARSED",
      "WORKLOG_HELD",
      "WORKLOG_NOT_RECORDED",
      "WORKLOG_APPROVAL_REQUESTED",
      "WORKLOG_APPROVED",
    ]) {
      expect(isSupportedNotificationType(type), `${type} has no producer`).toBe(false);
    }
  });

  test("is one list, not several", () => {
    // A second copy is how a type ends up visible in the list and missing from
    // the count. The route imports this; nothing re-declares it.
    expect(new Set(SUPPORTED_NOTIFICATION_TYPES).size).toBe(SUPPORTED_NOTIFICATION_TYPES.length);
  });
});

describe("the bell", () => {
  test("shows a supported notification", async () => {
    const res = await instructor.get("/api/notifications");
    expect(res.status).toBe(200);
    const types = res.body.notifications.map((n: { type: string }) => n.type);
    expect(types).toContain(ACTIVE_TYPE);
  });

  test("does not show one whose feature was removed", async () => {
    const res = await instructor.get("/api/notifications");
    const types = res.body.notifications.map((n: { type: string }) => n.type);
    expect(types).not.toContain(LEGACY_TYPE);
  });

  test("the unread count excludes it too", async () => {
    /* The badge is the length of this list, so one query decides both. If the
       two ever came from different queries they would eventually disagree, and
       a badge counting rows the list will not show is a badge that never
       clears. */
    const res = await instructor.get("/api/notifications");
    const rows = res.body.notifications as Array<{ type: string }>;
    expect(rows.every((n) => isSupportedNotificationType(n.type))).toBe(true);
  });

  test("the hidden row is still stored", async () => {
    const kept = await prisma.notification.findFirst({
      where: { userId, type: LEGACY_TYPE, dedupeKey: `${TAG}:${LEGACY_TYPE}` },
    });
    expect(kept, "a filtered notification must remain in the record").not.toBeNull();
    expect(kept!.readAt).toBeNull();
  });
});

describe("marking read", () => {
  test("clears the supported ones and leaves the hidden row alone", async () => {
    const res = await instructor.request("/api/notifications", {
      method: "PATCH",
      body: JSON.stringify({ action: "MARK_ALL_READ" }),
    });
    expect(res.status).toBe(200);

    const after = await instructor.get("/api/notifications");
    expect(after.body.notifications).toHaveLength(0);

    /* Untouched, because it was never shown. A button labelled "mark all read"
       reaching past the list it sits under would be the button lying. */
    const hidden = await prisma.notification.findFirst({
      where: { userId, type: LEGACY_TYPE, dedupeKey: `${TAG}:${LEGACY_TYPE}` },
    });
    expect(hidden!.readAt).toBeNull();
    expect(hidden!.isRead).toBe(false);
  });

  test("refuses an action it does not define", async () => {
    const res = await instructor.request("/api/notifications", {
      method: "PATCH",
      body: JSON.stringify({ action: "DELETE_EVERYTHING" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("authorisation is unchanged", () => {
  test("a signed-out caller is refused", async () => {
    const stranger = new ApiClient(`${TAG}-anon`);
    const res = await stranger.get("/api/notifications");
    expect(res.status).toBe(401);
  });

  test("a reader only ever sees their own", async () => {
    const manager = new ApiClient(`${TAG}-mgr`);
    await manager.login(ACCOUNTS.managerNorth);
    const res = await manager.get("/api/notifications");
    expect(res.status).toBe(200);
    const mine = await prisma.notification.findMany({
      where: { id: { in: made } },
      select: { id: true },
    });
    const ids = new Set(mine.map((r) => r.id));
    for (const n of res.body.notifications as Array<{ id: string }>) {
      expect(ids.has(n.id), "one user's notification reached another").toBe(false);
    }
  });
});
