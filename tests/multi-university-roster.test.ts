import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * An administrator's roster spans universities, and every one of them must get
 * its OWN calendar.
 *
 * ── The defect this exists to prevent returning ───────────────────────────
 * The roster endpoint ran the analytics engine once, for
 * `roster[0].universityId`. The engine answers for one university at a time,
 * because capacity is a property of one: its working week, its holidays, its
 * break rule. So a manager — whose roster is one university — got correct rows,
 * and an ADMINISTRATOR got correct rows for whichever university happened to
 * sort first and empty ones for every other.
 *
 * Empty, not wrong-looking: no day cells, no capacity, no hours, and a range
 * status of "off". Those people appeared in the table with nothing in the row,
 * counted as neither submitted nor missing, and contributed zero to the totals.
 * Which university was the lucky one depended on who was created first.
 *
 * ── Why this test cannot pass by accident ─────────────────────────────────
 * It asserts on BOTH universities, and on figures that differ BETWEEN them.
 * A regression to a single engine pass gives one of them empty days, whichever
 * order the roster comes back in — so there is no ordering under which a
 * single-university implementation satisfies both halves.
 */

/* A Monday-to-Sunday week the seed's rollup covers. */
const FROM = "2026-08-24";
const TO = "2026-08-30";

type Row = {
  instructorId: string;
  days: Array<{ date: string; isWorkingDay: boolean; capacityHours: number }>;
};

let admin: ApiClient;
let north = "";
let west = "";

beforeAll(async () => {
  admin = new ApiClient("multi-uni-admin");
  await admin.login(ACCOUNTS.admin);

  /* The two seeded universities differ in every way that matters here:
       Northfield  Asia/Kolkata,    60-minute break, 5-day week, 9h day
       Westbrook   America/New_York, 30-minute break, 6-day week, 8h day */
  const n = new ApiClient("multi-uni-north");
  north = (await n.login(ACCOUNTS.instructorNorth1)).user.instructorId!;
  const w = new ApiClient("multi-uni-west");
  west = (await w.login(ACCOUNTS.instructorWest1)).user.instructorId!;
  expect(north).toBeTruthy();
  expect(west).toBeTruthy();
});

const rosterRow = async (instructorId: string): Promise<Row> => {
  /* Narrowed by id rather than searched out of a page: the admin roster is
     every active instructor on the platform, and by the end of a suite run that
     is well past one page. */
  const res = await admin.get(
    `/api/manager/worklog?from=${FROM}&to=${TO}&instructorId=${instructorId}`,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const rows = (res.body as { instructors: Row[] }).instructors;
  expect(rows, `no row came back for ${instructorId}`).toHaveLength(1);
  return rows[0]!;
};

describe("every university on an admin's roster gets its own calendar", () => {
  test("both universities return real day cells, not empty rows", async () => {
    const a = await rosterRow(north);
    const b = await rosterRow(west);
    /* Seven dates each. The old defect gave one of them zero. */
    expect(a.days.length, "Northfield row has no day cells").toBe(7);
    expect(b.days.length, "Westbrook row has no day cells").toBe(7);
  });

  test("each gets its own working week, and they differ", async () => {
    const a = await rosterRow(north);
    const b = await rosterRow(west);

    const workingDays = (r: Row) => r.days.filter((d) => d.isWorkingDay).length;
    expect(workingDays(a), "Northfield works a five-day week").toBe(5);
    expect(workingDays(b), "Westbrook works a six-day week").toBe(6);
    expect(workingDays(a)).not.toBe(workingDays(b));
  });

  test("each gets its own capacity, computed from its own break rule", async () => {
    const a = await rosterRow(north);
    const b = await rosterRow(west);

    const capacities = (r: Row) =>
      [...new Set(r.days.filter((d) => d.isWorkingDay).map((d) => d.capacityHours))];

    /* Northfield: a 9-hour day less a 60-minute break. */
    expect(capacities(a)).toEqual([8]);
    /* Westbrook: an 8-hour day less a 30-minute break. */
    expect(capacities(b)).toEqual([7.5]);
  });

  test("a non-working day carries no capacity, in whichever week it falls", async () => {
    /* Saturday is a working day at Westbrook and not at Northfield. The two
       therefore disagree about the same date, which is the point: a single
       engine pass cannot produce both answers. */
    const a = await rosterRow(north);
    const b = await rosterRow(west);
    const saturday = "2026-08-29";

    const dayOf = (r: Row) => r.days.find((d) => d.date === saturday)!;
    expect(dayOf(a).isWorkingDay, "Saturday is not a Northfield working day").toBe(false);
    expect(dayOf(a).capacityHours).toBe(0);
    expect(dayOf(b).isWorkingDay, "Saturday IS a Westbrook working day").toBe(true);
    expect(dayOf(b).capacityHours).toBeGreaterThan(0);
  });

  test("and the whole-roster read agrees with the narrowed one", async () => {
    /* The narrowing above is a convenience for the test. The same rows have to
       be right when the admin asks for everybody, which is the path a person
       actually uses. */
    const res = await admin.get(`/api/manager/worklog?from=${FROM}&to=${TO}&all=1&rows=cells`);
    expect(res.status).toBe(200);
    const rows = (res.body as { instructors: Row[] }).instructors;

    const a = rows.find((r) => r.instructorId === north)!;
    const b = rows.find((r) => r.instructorId === west)!;
    expect(a, "Northfield instructor missing from the full roster").toBeTruthy();
    expect(b, "Westbrook instructor missing from the full roster").toBeTruthy();
    expect(a.days.filter((d) => d.isWorkingDay)).toHaveLength(5);
    expect(b.days.filter((d) => d.isWorkingDay)).toHaveLength(6);
  });
});
