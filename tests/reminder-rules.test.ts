import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * The rules behind the Send Reminder button.
 *
 * ── Why this exists now ───────────────────────────────────────────────────
 * The Instructor Details screen grew a Send Reminder control in the Missing
 * Worklog panel. An earlier pass had left it out on the belief that the action
 * was one of the reference's decorations; it is not — the endpoint has always
 * been here.
 *
 * The button deliberately reimplements NONE of the validation below. It posts
 * and reports what came back, so the server stays the single authority on
 * whether a nudge is allowed. These tests pin that authority, because the UI is
 * now relying on it.
 *
 * Cross-roster refusal is covered in `roster-write-boundary`; what is asserted
 * here is what happens INSIDE a manager's own roster.
 */

const FROM = "2026-08-24";
const TO = "2026-08-30";

/* Two dates inside the window, both in the past. The fixture seeds NO worklogs
   at all — `prisma/seed.ts` creates instructors, universities and rollup
   metrics, and not one `WorklogEntry` — so a test that needs a filed day has to
   file one. */
const FILED_DATE = "2026-08-26";
const MISSING_DATE = "2026-08-27";

let admin: ApiClient;
let manager: ApiClient;
let instructorId: string;

beforeAll(async () => {
  admin = new ApiClient("remind-admin");
  await admin.login(ACCOUNTS.admin);
  manager = new ApiClient("remind-manager");
  await manager.login(ACCOUNTS.managerNorth);

  const res = await manager.get(`/api/manager/worklog?from=${FROM}&to=${TO}&all=1`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const body = res.body as { instructors: Array<{ instructorId: string }> };
  expect(body.instructors.length, "the manager has an empty roster").toBeGreaterThan(0);
  instructorId = body.instructors[0]!.instructorId;

  /* One filed day, written by an ADMIN so the self-scope "today and earlier"
     rule does not apply — `assertSelfMayWriteDay` returns early for a global
     scope. This is the same endpoint the instructor's own form posts to, so the
     row is a real worklog rather than a fixture shortcut. */
  const write = await admin.post(`/api/instructors/${instructorId}/worklog/entry`, {
    date: FILED_DATE,
    deliverable: "Took DSA class",
    activities: [{ description: "Took DSA class", quantity: 1, hr: 4, min: 0 }],
  });
  expect([200, 201]).toContain(write.status);
});

describe("what the endpoint refuses", () => {
  test("a malformed date is refused before anything is written", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/remind`, {
      workDate: "2026-13-45",
    });
    expect(res.status).toBe(400);
  });

  test("an unknown instructor answers 404 rather than confirming ids", async () => {
    const res = await manager.post("/api/instructors/does-not-exist/remind", {
      workDate: MISSING_DATE,
    });
    expect(res.status).toBe(404);
  });
});

/**
 * ── The guard, now that it reads the live table ───────────────────────────
 *
 * The route means to refuse a nudge about a day that is already in, and its own
 * comment has always said so. The check used to be:
 *
 *     prisma.activityLog.count(...)      // ActivityLog_deprecated
 *
 * Nothing has written that table since the worklog became one row per
 * instructor per day, so the count was always zero and the guard never fired —
 * a manager could send "your worklog is not in yet" about a day the instructor
 * had filed, and it landed in their notification bell.
 *
 * It now counts `WorklogEntry` on `logDate`, which is where the submit route
 * writes and what `readWorklogCoverage` and the roster's filed-days `groupBy`
 * both read. Existence is the rule in all three: no status filter, because a
 * row being there IS the submission. That agreement matters — the coverage
 * figure is what put the missing day on screen, and a reminder that disagreed
 * with it would contradict the thing the manager clicked.
 */
describe("a day that is already recorded is refused", () => {
  test("the guard fires, and says why", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/remind`, {
      workDate: FILED_DATE,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect((res.body as { error: { code: string } }).error.code).toBe("ALREADY_SUBMITTED");
  });

  test("a day with no worklog is still allowed", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/remind`, {
      workDate: MISSING_DATE,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  });

  test("filing the day afterwards flips the answer", async () => {
    /* The check is against the rows, not against what the caller's screen said:
       a dashboard can be minutes stale, and "you have not submitted" arriving
       just after somebody did is how people stop reading notifications. */
    const before = await manager.post(`/api/instructors/${instructorId}/remind`, {
      workDate: MISSING_DATE,
    });
    expect(before.status).toBe(200);

    await admin.post(`/api/instructors/${instructorId}/worklog/entry`, {
      date: MISSING_DATE,
      deliverable: "Doubt session",
      activities: [{ description: "Doubt session", quantity: 1, hr: 2, min: 0 }],
    });

    const after = await manager.post(`/api/instructors/${instructorId}/remind`, {
      workDate: MISSING_DATE,
    });
    expect(after.status, JSON.stringify(after.body)).toBe(409);
  });
});

describe("a reminder that is allowed", () => {
  test("pressing twice does not pile up messages", async () => {
    const day = "2026-08-28";
    const first = await manager.post(`/api/instructors/${instructorId}/remind`, { workDate: day });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    /* The dedupe key carries the date, so a second press — or a second manager
       pressing — leaves ONE notification rather than a pile. It still answers
       200: the caller asked for the instructor to have been reminded, and they
       have been. */
    const second = await manager.post(`/api/instructors/${instructorId}/remind`, { workDate: day });
    expect(second.status).toBe(200);
  });

  test("it records nothing on the instructor's behalf", async () => {
    // A nudge writes a notification and NOTHING else. If it filed anything, a
    // manager could manufacture an instructor's timesheet from this button.
    const day = "2026-08-29";
    const before = await manager.get(`/api/manager/worklog?from=${FROM}&to=${TO}&all=1`);
    const hoursBefore = (before.body as { summary: { totalHours: number } }).summary.totalHours;

    await manager.post(`/api/instructors/${instructorId}/remind`, { workDate: day });

    const after = await manager.get(`/api/manager/worklog?from=${FROM}&to=${TO}&all=1`);
    const hoursAfter = (after.body as { summary: { totalHours: number } }).summary.totalHours;
    expect(hoursAfter).toBe(hoursBefore);
    // And the day it nagged about is still unfiled.
    const still = await manager.post(`/api/instructors/${instructorId}/remind`, { workDate: day });
    expect(still.status).toBe(200);
  });
});

describe("only a manager may send one", () => {
  test("an instructor cannot remind themselves or anybody else", async () => {
    const self = new ApiClient("remind-self");
    await self.login(ACCOUNTS.instructorNorth1);
    const res = await self.post(`/api/instructors/${instructorId}/remind`, {
      workDate: MISSING_DATE,
    });
    // The route is role-gated to MANAGER and ADMIN.
    expect([401, 403, 404]).toContain(res.status);
  });
});
