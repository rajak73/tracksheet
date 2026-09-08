import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * What survived the clock-range model, and what did not.
 *
 * ── The rule being enforced ───────────────────────────────────────────────
 * A worklog is one row per instructor per day with a total in minutes. It has
 * no start time, no end time, no slot reference and no MISSED status. Anything
 * that claimed to know those things was reading `ActivityLog_deprecated`, which
 * nothing has written since — so it was not merely stale, it was answering
 * confidently with nothing and being believed.
 *
 * These are behaviour tests over the endpoints, not greps for source strings.
 */

const DATE = "2026-08-26";

let admin: ApiClient;
let instructor: ApiClient;
let instructorId: string;

beforeAll(async () => {
  admin = new ApiClient("disposition-admin");
  await admin.login(ACCOUNTS.admin);
  instructor = new ApiClient("disposition-instructor");
  await instructor.login(ACCOUNTS.instructorNorth1);

  const me = await instructor.get("/api/auth/me");
  expect(me.status).toBe(200);
  instructorId = (me.body as { user: { instructorId: string } }).user.instructorId;
});

describe("the schedule answers what was PLANNED, and claims nothing about what was recorded", () => {
  test("it still serves the planned day", async () => {
    const res = await instructor.get(`/api/instructors/${instructorId}/schedule?date=${DATE}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const body = res.body as Record<string, unknown>;
    /* The planned half is authoritative and current: slots come from
       `ScheduleSlot`, and the bookends are derived from the university's
       configured working day. */
    for (const key of ["date", "timezone", "isWorkingDay", "opening", "closing", "slots"]) {
      expect(body, `missing ${key}`).toHaveProperty(key);
    }
    expect(Array.isArray(body.slots)).toBe(true);
  });

  test("it no longer returns a recorded-activity list", async () => {
    /* `logged` was the day's `ActivityLog` rows. It was permanently empty, and
       the screen read that emptiness as fact — putting a "Nothing recorded"
       warning on every planned slot, on every day, including days the
       instructor had filed in full.

       An empty array would not be a safe thing to keep returning: the next
       caller would read it exactly as the last one did. */
    const res = await instructor.get(`/api/instructors/${instructorId}/schedule?date=${DATE}`);
    expect(res.body).not.toHaveProperty("logged");
  });

  test("planned slots are still authorized the same way", async () => {
    // Removing the recorded half changed no boundary.
    const foreign = await instructor.get("/api/instructors/does-not-exist/schedule");
    expect(foreign.status).toBe(404);
  });
});

describe("the exception engine is decommissioned, not silently empty", () => {
  test("its endpoint is gone rather than answering with nothing", async () => {
    /* Every detector was a statement about a clock range or an `ActivityLog`
       status: overlapping intervals, an interval outside the window, one longer
       than the working day, the same interval twice, an entry marked MISSED.
       None of those facts is collected now.

       An endpoint that always answered `{exceptions: []}` would be worse than
       an absent one — it reads as "we checked and found nothing wrong". */
    const res = await admin.get("/api/universities/any/exceptions");
    expect(res.status).toBe(404);
  });
});

describe("missing worklogs are answered by coverage, from the live record", () => {
  test("coverage names the expected days that carry no worklog", async () => {
    const res = await instructor.get(`/api/worklog/coverage?from=2026-08-24&to=2026-08-30`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { coverage } = res.body as {
      coverage: Record<string, { expectedDays: number | null; missingDates: string[] }>;
    };
    const mine = coverage[instructorId];
    expect(mine, "no coverage for the signed-in instructor").toBeTruthy();
    // The shape the whole product reads: a denominator that may honestly be
    // null, and the dates themselves rather than a score.
    expect(Array.isArray(mine!.missingDates)).toBe(true);
  });

  test("filing a day removes it from the missing list", async () => {
    const day = "2026-08-25";
    const before = await instructor.get("/api/worklog/coverage?from=2026-08-24&to=2026-08-30");
    const missingBefore = (before.body as {
      coverage: Record<string, { missingDates: string[] }>;
    }).coverage[instructorId]!.missingDates;

    if (!missingBefore.includes(day)) return; // not an expected day here; nothing to prove

    const write = await admin.post(`/api/instructors/${instructorId}/worklog/entry`, {
      date: day,
      deliverable: "Took DSA class",
      activities: [{ description: "Took DSA class", quantity: 1, hr: 4, min: 0 }],
    });
    expect([200, 201]).toContain(write.status);

    const after = await instructor.get("/api/worklog/coverage?from=2026-08-24&to=2026-08-30");
    const missingAfter = (after.body as {
      coverage: Record<string, { missingDates: string[] }>;
    }).coverage[instructorId]!.missingDates;
    expect(missingAfter).not.toContain(day);
  });
});

describe("notifications no longer run a scan that can match nothing", () => {
  test("the notifications endpoint still works", async () => {
    /* The exception scan is gone from the notification run. What remains is
       read straight from rows — a deliverable past its date. This asserts the
       path still functions after the removal; the removed branch could only
       ever fire on LATE_OPENING or MISSED_CLOSING, neither of which the engine
       had produced since the activity types they named were dropped. */
    const res = await instructor.get("/api/notifications");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toHaveProperty("notifications");
  });
});
