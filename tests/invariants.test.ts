import { beforeAll, describe, expect, test } from "vitest";
import { ACCOUNTS, ApiClient } from "./helpers/client";
import { prisma } from "@/server/db";
import { toDateOnly } from "@/server/time/workday";
import { daysAgo, seedDayRow } from "./helpers/worklog";
import { RUN } from "./helpers/fixtures";

/**
 * Relationships that must hold no matter which table anything reads from.
 *
 * ── Why these exist, and why now ──────────────────────────────────────────
 * `workingHours <= recordedHours` caught a defect no unit test would have:
 * two names for one number, read from two different tables, one of which had
 * moved to `WorklogEntry` and one of which had not. Nothing was individually
 * wrong — each query returned exactly what it asked for. The bug was only
 * visible in the RELATIONSHIP between two answers.
 *
 * That is the characteristic bug of a table migration, and consumers are still
 * moving. An invariant added after a migration confirms the final state; one
 * added during it fails on the step that breaks it, while the cause is still a
 * single commit wide. So these are written mid-flight, deliberately.
 *
 * Every figure here is checked against the raw sum of `working_hours` over the
 * period's rows — the record itself, read directly, never through the code
 * under test.
 */

const admin = new ApiClient("invariants-admin");

let northId: string;
/** Seeded with a known week. */
let withDays: string;
/** Deliberately never given a single WorklogEntry row. */
let noDays: string;

/* A window entirely in the past, so no cell is "not yet reached" and every
 * absence is a real absence rather than a date that has not happened. */
const FROM = daysAgo(10);
const TO = daysAgo(4);

/**
 * The seeded days, chosen so they always land on days that HAVE capacity.
 *
 * ── Why this is not simply `daysAgo(9)`, `daysAgo(8)`, `daysAgo(7)` ───────
 * It was, and it made invariant 4 depend on which weekday the suite happened to
 * run. Capacity exists only on configured working days, so a fixture day that
 * lands on a Saturday contributes productive hours against no capacity at all —
 * and the decomposition then exceeds the whole by exactly that day's hours.
 *
 * Run on a Sunday, `daysAgo(8)` is a Saturday, and its 2.5 hours made
 * `productive + unutilized + missing` come to 42.5 against a capacity of 40.
 * Run on a Wednesday the same fixture sits inside the working week and passes.
 * That is a fixture that is right five days in seven, which is worse than one
 * that is wrong every day: it fails for a reason nobody can reproduce.
 *
 * So the days are picked by weekday rather than by offset. The seeded
 * university works Monday to Friday, and the window is ten to four days back —
 * always at least five working days, so three are always available.
 */
const WORKING_DAYS_BACK = (() => {
  const out: string[] = [];
  for (let n = 9; n >= 5 && out.length < 3; n -= 1) {
    const date = daysAgo(n);
    // `en-CA` gives YYYY-MM-DD; read the weekday back in UTC to avoid a second
    // timezone conversion disagreeing with the first.
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) out.push(date);
  }
  return out;
})();

const SEEDED: Array<{ date: string; minutes: number }> = [
  { date: WORKING_DAYS_BACK[0]!, minutes: 180 },
  { date: WORKING_DAYS_BACK[1]!, minutes: 150 },
  // Filed, and explicitly zero. Not the same as never filed, and the
  // difference is exactly what invariant 5 is about.
  { date: WORKING_DAYS_BACK[2]!, minutes: 0 },
];
const RAW_MINUTES = 330;

async function makeInstructor(tag: string): Promise<string> {
  const res = await admin.post("/api/instructors", {
    email: `inv.${tag}.${RUN}@fixture.test`,
    name: `Invariant ${tag} ${RUN}`,
    password: "invariants-password-1234",
    universityId: northId,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.instructor.id;
}

/** The record, read directly. Never through anything under test. */
async function rawMinutes(instructorId: string): Promise<number> {
  const agg = await prisma.worklogEntry.aggregate({
    _sum: { workingMinutes: true },
    where: {
      instructorId,
      logDate: { gte: toDateOnly(FROM), lte: toDateOnly(TO) },
    },
  });
  return agg._sum?.workingMinutes ?? 0;
}

/** The same record in the unit the analytics surfaces speak. */
async function rawHours(instructorId: string): Promise<number> {
  return (await rawMinutes(instructorId)) / 60;
}

async function rawDaysLogged(instructorId: string): Promise<number> {
  return prisma.worklogEntry.count({
    where: {
      instructorId,
      logDate: { gte: toDateOnly(FROM), lte: toDateOnly(TO) },
    },
  });
}

type Breakdown = {
  instructorId: string;
  capacityHours: number;
  productiveHours: number;
  unutilizedHours: number;
  missingDataHours: number;
  /* The per-day rows the engine returns. `capacityHours` and `isWorkingDay`
     are what make the decomposition checkable: the identity is over days that
     HAVE capacity, and only these fields say which those are. */
  days: Array<{
    date: string;
    productiveHours: number;
    capacityHours: number;
    isWorkingDay: boolean;
  }>;
};

async function analytics() {
  const res = await admin.get(`/api/universities/${northId}/analytics?from=${FROM}&to=${TO}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.analytics as {
    totals: { productiveHours: number; capacityHours: number };
    instructors: Breakdown[];
  };
}

async function trackerRows() {
  const res = await admin.get(`/api/universities/${northId}/tracker?from=${FROM}&to=${TO}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.tracker.rows as Array<{
    instructorId: string;
    totals: { daysLogged: number; totalMinutes: number; totalWorkingHours: number };
  }>;
}

/**
 * The manager sheet's rows for ONE instructor.
 *
 * Narrowed with `instructorId` rather than fetched whole and searched here. The
 * roster endpoint pages — an administrator's roster is every active instructor
 * on the platform, and by the end of a full suite run the fixtures other files
 * create push any particular person well past the first page. A `.find()` over
 * page one then returns undefined, and the test fails for a reason that has
 * nothing to do with what it is asserting.
 *
 * `instructorId` is intersected with the caller's authorised roster on the
 * server, so this narrows and cannot widen.
 */
async function managerRows(instructorId?: string) {
  const query = instructorId ? `&instructorId=${instructorId}` : "";
  const res = await admin.get(`/api/manager/worklog?from=${FROM}&to=${TO}${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.instructors as Array<{ instructorId: string; totalHours: number }>;
}

beforeAll(async () => {
  await admin.login(ACCOUNTS.admin);
  const north = new ApiClient("invariants-north");
  northId = (await north.login(ACCOUNTS.instructorNorth1)).user.universityId!;

  withDays = await makeInstructor("seeded");
  noDays = await makeInstructor("empty");

  const universityId = northId;
  for (const day of SEEDED) {
    await seedDayRow({
      instructorId: withDays,
      universityId,
      date: day.date,
      deliverable: `Invariant fixture ${day.date}`,
      workingMinutes: day.minutes,
    });
  }
});

describe("invariants that hold regardless of which table a surface reads", () => {
  test("1. a period's hours equal the raw sum of working_hours over its rows", async () => {
    /* Catches a consumer still reading ActivityLog: it would return a number
     * that is defensible on its own and simply not this one. */
    expect(await rawMinutes(withDays)).toBe(RAW_MINUTES);
    const raw = RAW_MINUTES / 60;

    const mine = (await analytics()).instructors.find((i) => i.instructorId === withDays);
    expect(mine, "the seeded instructor must appear in analytics").toBeDefined();
    expect(mine!.productiveHours).toBe(raw);

    const tracked = (await trackerRows()).find((r) => r.instructorId === withDays);
    expect(tracked, "the seeded instructor must appear in the tracker").toBeDefined();
    expect(tracked!.totals.totalWorkingHours).toBe(raw);
  });

  test("2. days logged is between zero and the number of days in the period", async () => {
    /* Catches a period-resolution or timezone error: a day counted twice, or a
     * boundary day attributed to the wrong side, shows up here before it shows
     * up as a wrong total. */
    const spanDays =
      Math.round((Date.parse(`${TO}T00:00:00Z`) - Date.parse(`${FROM}T00:00:00Z`)) / 86_400_000) + 1;

    const tracked = (await trackerRows()).find((r) => r.instructorId === withDays);
    const logged = tracked!.totals.daysLogged;

    expect(logged).toBeGreaterThanOrEqual(0);
    expect(logged).toBeLessThanOrEqual(spanDays);
    expect(logged).toBe(await rawDaysLogged(withDays));
  });

  test("3. no single day exceeds the instructor's total, and no instructor exceeds the university's", async () => {
    // Catches double counting: a day summed into two groups, or an instructor
    // counted under two managers, cannot survive both halves of this.
    const a = await analytics();
    const mine = a.instructors.find((i) => i.instructorId === withDays)!;

    for (const day of mine.days) {
      expect(day.productiveHours).toBeLessThanOrEqual(mine.productiveHours);
    }
    for (const inst of a.instructors) {
      expect(inst.productiveHours).toBeLessThanOrEqual(a.totals.productiveHours);
    }
  });

  test("4. productive + unutilized + missing accounts for the whole capacity", async () => {
    /* Loss or duplication in assembly shows up as a decomposition that no
     * longer adds to the whole.
     *
     * ── What the identity is actually over ──────────────────────────────
     * Capacity exists only on days that HAVE capacity — a configured working
     * day, not a holiday, not approved leave, inside employment. Work recorded
     * on any other day is real productive time with nothing to decompose it
     * against, so it is counted in `productiveHours` and contributes no
     * capacity. Reading the identity across every day therefore compares two
     * different populations, and it exceeds the whole by exactly the
     * out-of-capacity hours.
     *
     * Stated over capacity days, it is exact and holds on every run.
     *
     * `unutilizedHours` is clamped at zero (engine.ts), so overtime inside a
     * capacity day is not carried as negative idle time either — the fixture
     * stays well under capacity so that clamp is never reached here. */
    const mine = (await analytics()).instructors.find((i) => i.instructorId === withDays)!;

    const capacityDays = mine.days.filter((d) => d.capacityHours > 0);
    const productiveOnCapacityDays = capacityDays.reduce((n, d) => n + d.productiveHours, 0);
    const parts = productiveOnCapacityDays + mine.unutilizedHours + mine.missingDataHours;

    expect(Number(parts.toFixed(2))).toBe(Number(mine.capacityHours.toFixed(2)));
  });

  test("4b. hours recorded outside capacity are kept, not silently dropped", async () => {
    /* The other half of the same accounting. Time worked on a Saturday is real
       and must still reach `productiveHours`; it simply has no capacity behind
       it. Losing it would be the opposite defect to double counting, and just
       as invisible. */
    const mine = (await analytics()).instructors.find((i) => i.instructorId === withDays)!;

    const everyDay = mine.days.reduce((n, d) => n + d.productiveHours, 0);
    expect(Number(everyDay.toFixed(2))).toBe(Number(mine.productiveHours.toFixed(2)));

    const capacityDays = mine.days.filter((d) => d.capacityHours > 0);
    const outside =
      mine.productiveHours - capacityDays.reduce((n, d) => n + d.productiveHours, 0);
    /* The fixture deliberately seeds only working days, so there is none —
       and the assertion says so rather than leaving it unstated. */
    expect(Number(outside.toFixed(2))).toBe(0);
  });

  test("4c. a day with no capacity contributes none, whatever was recorded on it", async () => {
    /* The case that used to break invariant 4 depending on the weekday the
       suite ran. Seeded explicitly here instead of by accident: a non-working
       day carrying real work adds productive hours and zero capacity, and the
       capacity-day identity still holds exactly. */
    const saturday = (() => {
      for (let n = 9; n >= 5; n -= 1) {
        const date = daysAgo(n);
        if (new Date(`${date}T00:00:00.000Z`).getUTCDay() === 6) return date;
      }
      return null;
    })();
    if (!saturday) return; // The window holds no Saturday this run.

    await seedDayRow({
      instructorId: withDays,
      universityId: northId,
      date: saturday,
      deliverable: `Invariant weekend fixture ${saturday}`,
      workingMinutes: 150,
    });

    const mine = (await analytics()).instructors.find((i) => i.instructorId === withDays)!;
    const weekend = mine.days.find((d) => d.date === saturday)!;

    expect(weekend.isWorkingDay).toBe(false);
    expect(weekend.capacityHours).toBe(0);
    expect(weekend.productiveHours).toBe(2.5);

    const capacityDays = mine.days.filter((d) => d.capacityHours > 0);
    const parts =
      capacityDays.reduce((n, d) => n + d.productiveHours, 0) +
      mine.unutilizedHours +
      mine.missingDataHours;
    expect(Number(parts.toFixed(2))).toBe(Number(mine.capacityHours.toFixed(2)));

    /* And the weekend hours are still in the person's total — this is the exact
       2.5 that once made the parts come to 42.5 against a capacity of 40. */
    expect(mine.productiveHours).toBeGreaterThan(
      capacityDays.reduce((n, d) => n + d.productiveHours, 0),
    );

    await prisma.worklogEntry.deleteMany({
      where: { instructorId: withDays, logDate: toDateOnly(saturday) },
    });
  });

  test("5. an instructor with no rows reports zero hours and zero days on every surface", async () => {
    /* This is the exact shape of the defect that `workingHours <= recordedHours`
     * caught: one surface read a table where the instructor had a legacy row
     * and reported 1, while the surface that had moved reported 0. Pinned here
     * so it cannot come back through a different consumer. */
    expect(await rawHours(noDays)).toBe(0);
    expect(await rawDaysLogged(noDays)).toBe(0);

    const mine = (await analytics()).instructors.find((i) => i.instructorId === noDays);
    expect(mine, "an instructor with no rows still appears — as a zero, not an absence").toBeDefined();
    expect(mine!.productiveHours).toBe(0);

    const tracked = (await trackerRows()).find((r) => r.instructorId === noDays);
    expect(tracked).toBeDefined();
    expect(tracked!.totals.totalWorkingHours).toBe(0);
    expect(tracked!.totals.daysLogged).toBe(0);

    const managed = (await managerRows(noDays)).find((r) => r.instructorId === noDays);
    expect(managed).toBeDefined();
    expect(managed!.totalHours).toBe(0);
  });

  test("6. the same instructor-period read through any two surfaces returns the same hours", async () => {
    /* ── Restored from worklog-cross-view ────────────────────────────────
     * This was suspended, not dropped: the instructor's views read
     * `WorklogEntry` while the manager's still read `ActivityLog`, so the
     * comparison could only fail for a known reason or — worse — pass because
     * both fixtures had been written and neither side noticed it was reading a
     * different table. A consistency test that cannot tell agreement from
     * coincidence is worse than none, because it is believed.
     *
     * It comes back here because the surfaces have moved. The fixture is
     * written ONCE, to one table, and every surface is then asked the same
     * question — so agreement cannot be manufactured by seeding each side. */
    const raw = await rawHours(withDays);

    const fromAnalytics = (await analytics()).instructors.find((i) => i.instructorId === withDays)!
      .productiveHours;
    const fromTracker = (await trackerRows()).find((r) => r.instructorId === withDays)!.totals
      .totalWorkingHours;
    const fromManager = (await managerRows(withDays)).find((r) => r.instructorId === withDays)!.totalHours;

    expect({ fromAnalytics, fromTracker, fromManager }).toEqual({
      fromAnalytics: raw,
      fromTracker: raw,
      fromManager: raw,
    });
  });
});

/* ── The defect this file was written to catch, now closed ────────────────
 * `regression-audit-findings` failed intermittently with "expected 3 to be
 * 2.99". The cause was the storage unit, not a consumer that had yet to move:
 *
 *   working_hours was Decimal(_,2), so twenty minutes stored as 0.33.
 *   0.33h is 19.8 minutes, not 20.
 *
 *   the record   0.33 + 0.33 + 0.33 + 2      = 2.99
 *   the rollup   Math.round(0.33*60)=20 min  = 3.00
 *
 * The column is `working_minutes Int` now, so twenty minutes is 20 and three
 * of them are 60 — exactly, with nothing left to disagree about. This is the
 * case written out, because a unit is the kind of decision that gets undone by
 * somebody who does not know what it cost. */
describe("three twenty-minute days and one two-hour day", () => {
  let inst = "";

  beforeAll(async () => {
    inst = await makeInstructor("twentymin");
    const days = [
      { date: daysAgo(9), minutes: 20 },
      { date: daysAgo(8), minutes: 20 },
      { date: daysAgo(7), minutes: 20 },
      { date: daysAgo(6), minutes: 120 },
    ];
    for (const d of days) {
      await seedDayRow({
        instructorId: inst,
        universityId: northId,
        date: d.date,
        deliverable: `Twenty minute fixture ${d.date}`,
        workingMinutes: d.minutes,
      });
    }
  });

  test("the record holds 180 minutes, not 179 and not 180.6", async () => {
    expect(await rawMinutes(inst)).toBe(180);
  });

  test("every surface says three hours, with nothing to reconcile", async () => {
    const fromAnalytics = (await analytics()).instructors.find((i) => i.instructorId === inst)!
      .productiveHours;
    const tracked = (await trackerRows()).find((r) => r.instructorId === inst)!;
    const fromManager = (await managerRows(inst)).find((r) => r.instructorId === inst)!.totalHours;

    expect({
      analytics: fromAnalytics,
      trackerHours: tracked.totals.totalWorkingHours,
      trackerMinutes: tracked.totals.totalMinutes,
      manager: fromManager,
    }).toEqual({
      analytics: 3,
      trackerHours: 3,
      trackerMinutes: 180,
      manager: 3,
    });
  });
});
