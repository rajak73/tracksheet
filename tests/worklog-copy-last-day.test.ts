import { beforeAll, describe, expect, test } from "vitest";
import { ACCOUNTS, ApiClient } from "./helpers/client";
import { parseActivities } from "@/domain/worklog-activities";
import { addDays } from "@/domain/periods";
import { workDateFor } from "@/server/time/workday";
import { RUN } from "./helpers/fixtures";

/**
 * "Copy last work log" reads the instructor's most recent day before the one
 * being written: `/api/activities?to=<day before>&limit=1`. These pin the two
 * answers the dialog depends on — that day, with its rows, or nothing.
 */

const admin = new ApiClient("copy-last-admin");
const instructor = new ApiClient("copy-last-instructor");
const PASSWORD = "copy-last-password-1234";
let instructorId = "";
let today = "";

beforeAll(async () => {
  await admin.login(ACCOUNTS.admin);
  // Its own instructor, so "the most recent day" is one this file wrote.
  const probe = new ApiClient("copy-last-probe");
  const universityId = (await probe.login(ACCOUNTS.instructorNorth1)).user.universityId!;
  const made = await admin.post("/api/instructors", {
    email: `copylast.${RUN}@fixture.test`,
    name: `Copy Last ${RUN}`,
    password: PASSWORD,
    universityId,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  instructorId = made.body.instructor.id;
  await instructor.login(`copylast.${RUN}@fixture.test`, PASSWORD);
  today = workDateFor(new Date(), "Asia/Kolkata");
});

describe("the day a new work log copies from", () => {
  test("is nothing before the instructor has written a day", async () => {
    const res = await instructor.get(`/api/activities?to=${addDays(today, -1)}&limit=1`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.days).toEqual([]);
  });

  test("is the last day written, with its rows and numbers", async () => {
    const saved = await instructor.post(`/api/instructors/${instructorId}/worklog/entry`, {
      date: today,
      activities: [
        { description: "Live class on graphs", quantity: 2, hr: 2, min: 0 },
        { description: "Doubt clearing", quantity: null, hr: 0, min: 45 },
      ],
      remarks: "Lab closed early",
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);

    // What tomorrow's dialog asks for.
    const res = await instructor.get(`/api/activities?to=${today}&limit=1`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const days = res.body.days as Array<{ logDate: string; activities?: unknown }>;
    expect(days).toHaveLength(1);
    expect(days[0]!.logDate).toBe(today);
    const rows = parseActivities(days[0]!.activities);
    expect(rows!.map((r) => [r.description, r.quantity, r.minutes])).toEqual([
      ["Live class on graphs", 2, 120],
      ["Doubt clearing", null, 45],
    ]);
  });
});
