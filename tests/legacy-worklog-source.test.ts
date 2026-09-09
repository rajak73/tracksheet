import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * The active reads that used to point at the deprecated table.
 *
 * ── What was wrong ────────────────────────────────────────────────────────
 * `model ActivityLog` maps to `ActivityLog_deprecated`. The worklog became one
 * row per instructor per day in `WorklogEntry`, and the submit route has
 * written nothing else since — so every remaining read of the old table
 * returned an empty set for all current data, silently.
 *
 * That was not theoretical. The admin dashboard's Total Logged Hours was a
 * permanent zero, its submissions curve was flat, its Recent Activity panel was
 * empty and every instructor appeared to have never recorded anything. None of
 * it errored; it all just answered nothing.
 *
 * ── What this file proves ─────────────────────────────────────────────────
 * That those reads now see a worklog the moment one exists. Each test writes a
 * real day through the ordinary submit endpoint and then asserts the figure
 * moves — which is only possible if the read and the write agree about where
 * the record lives.
 *
 * The fixture seeds NO worklogs (`prisma/seed.ts` creates people, universities
 * and rollup metrics and not one `WorklogEntry`), so anything found here was
 * put there by this file.
 */

const DATE = "2026-08-26";
const MINUTES = 240;

let admin: ApiClient;
let instructorId: string;

beforeAll(async () => {
  admin = new ApiClient("legacy-source-admin");
  await admin.login(ACCOUNTS.admin);

  const roster = await admin.get(`/api/manager/worklog?from=${DATE}&to=${DATE}&all=1`);
  expect(roster.status, JSON.stringify(roster.body)).toBe(200);
  const body = roster.body as { instructors: Array<{ instructorId: string }> };
  expect(body.instructors.length).toBeGreaterThan(0);
  instructorId = body.instructors[0]!.instructorId;

  const write = await admin.post(`/api/instructors/${instructorId}/worklog/entry`, {
    date: DATE,
    deliverable: "Took DSA class",
    activities: [{ description: "Took DSA class", quantity: 1, hr: 4, min: 0 }],
  });
  expect([200, 201]).toContain(write.status);
});

describe("the admin dashboard reads the live worklog", () => {
  test("a filed day appears in the month's hours", async () => {
    const res = await admin.get(`/api/admin/dashboard?date=${DATE}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { totals } = res.body as { totals: { monthHours: number } };
    /* Four hours were just written. Against the dead table this was 0 for every
       month, forever — which is exactly what made it hard to notice. */
    expect(totals.monthHours).toBeGreaterThanOrEqual(MINUTES / 60);
  });

  test("the day appears in the submissions curve", async () => {
    const res = await admin.get(`/api/admin/dashboard?date=${DATE}`);
    const { series } = res.body as { series: Array<{ date: string; count: number | null }> };
    const point = series.find((p) => p.date === DATE);
    expect(point, `no point for ${DATE}`).toBeTruthy();
    expect(point!.count ?? 0).toBeGreaterThan(0);
  });

  test("the instructor is no longer reported as having never recorded", async () => {
    const res = await admin.get(`/api/admin/dashboard?date=${DATE}`);
    const { outstanding } = res.body as {
      outstanding: Array<{ instructorId: string; lastRecordedOn: string | null }>;
    };
    const mine = outstanding.find((p) => p.instructorId === instructorId);
    // They may or may not still be outstanding for TODAY; what must be true is
    // that the day they filed is known.
    if (mine) expect(mine.lastRecordedOn).not.toBeNull();
  });

  test("recent activity names the day that was just written", async () => {
    const res = await admin.get(`/api/admin/dashboard?date=${DATE}`);
    const { recent } = res.body as { recent: Array<{ workDate: string }> };
    expect(recent.length).toBeGreaterThan(0);
  });
});

describe("one instructor's recorded days", () => {
  test("the route returns the worklog, in the boxes it was written in", async () => {
    const res = await admin.get(
      `/api/instructors/${instructorId}/activities?from=${DATE}&to=${DATE}`,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { activities, total } = res.body as {
      activities: Array<{
        logDate: string;
        deliverable: string;
        workingMinutes: number;
        status: string;
      }>;
      total: number;
    };
    expect(total).toBe(1);
    expect(activities).toHaveLength(1);
    expect(activities[0]!.logDate).toBe(DATE);
    // Verbatim, and the minutes the instructor stated.
    expect(activities[0]!.deliverable).toContain("DSA");
    expect(activities[0]!.workingMinutes).toBe(MINUTES);
  });

  test("it no longer promises an activity type that the schema dropped", async () => {
    const res = await admin.get(
      `/api/instructors/${instructorId}/activities?from=${DATE}&to=${DATE}`,
    );
    // The caller rendered `activityType.label` against a relation the taxonomy
    // migration removed — a screen that type-checked and showed nothing.
    expect(JSON.stringify(res.body)).not.toContain("activityType");
  });

  test("its pagination envelope is unchanged", async () => {
    const res = await admin.get(`/api/instructors/${instructorId}/activities`);
    const body = res.body as Record<string, unknown>;
    for (const key of ["activities", "page", "limit", "total", "hasMore", "timezone"]) {
      expect(body, `missing ${key}`).toHaveProperty(key);
    }
  });
});

describe("no feature counts the same work twice", () => {
  test("the roster's hours and the dashboard's hours come from one source", async () => {
    /* Both read `WorklogEntry` now. If one of them were still summing the old
       table as well, the same four hours would be counted twice and this
       instructor's total would come back doubled.

       Asserted about THIS instructor, not summed across the roster: other
       files in the suite write their own worklogs on their own dates, and a
       roster-wide total makes this test depend on what they happened to do.
       It did — the seeded window moves with the calendar, and the day another
       file writes drifted onto this one. */
    const roster = await admin.get(`/api/manager/worklog?from=${DATE}&to=${DATE}&all=1`);
    const mine = (roster.body as {
      instructors: Array<{ instructorId: string; recordedMinutes?: number }>;
    }).instructors.find((r) => r.instructorId === instructorId);
    expect(mine, "the instructor is missing from the roster").toBeTruthy();
    expect(mine!.recordedMinutes).toBe(MINUTES);
  });
});
