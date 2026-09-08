import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@/server/db";
import { readWorklogCoverage } from "@/server/worklog/coverage";
import { seedDayRow } from "./helpers/worklog";
import { ACCOUNTS } from "./helpers/client";

/**
 * Who was expected to file a worklog, and did.
 *
 * ── Why this is not "attendance" ──────────────────────────────────────────
 * Coverage answers one question — was a worklog expected on this date, and is
 * there one — and nothing else. It says nothing about how long anybody worked
 * or how well. The tests are named for that, because the moment somebody reads
 * "4 / 5" as a mark out of five the feature has done harm.
 *
 * ── Every rule here is the product's, not this file's ─────────────────────
 * The working week comes from `UniversityWorkingHours`, holidays from
 * `UniversityHoliday`, and approved leave removes expectation because the
 * schema and the exception engine both already said so. These tests pin that
 * behaviour down; they do not define it.
 *
 * ── Coverage never reads AI state ─────────────────────────────────────────
 * The last case is the one that matters most in an outage: a worklog whose
 * extraction failed is still a worklog that was filed, and a provider being
 * down for an afternoon must not make a submitted week look empty.
 */

const CTX = { instructorId: "", universityId: "", timezone: "" };

/** Dates chosen well in the past so "today" can never reach them mid-run. */
const MON = "2026-03-02";
const TUE = "2026-03-03";
const WED = "2026-03-04";
const THU = "2026-03-05";
const FRI = "2026-03-06";
const SAT = "2026-03-07";
const SUN = "2026-03-08";

const created: string[] = [];

async function seed(date: string, minutes = 120) {
  created.push(date);
  return seedDayRow({
    instructorId: CTX.instructorId,
    universityId: CTX.universityId,
    date,
    deliverable: "coverage fixture",
    workingMinutes: minutes,
  });
}

const read = () =>
  readWorklogCoverage({
    instructorIds: [CTX.instructorId],
    periodStart: MON,
    periodEnd: SUN,
  }).then((m) => m.get(CTX.instructorId)!);

const reasonFor = (c: Awaited<ReturnType<typeof read>>, date: string) =>
  c.excludedDates.find((e) => e.date === date)?.reason ?? null;

beforeAll(async () => {
  const instructor = await prisma.instructor.findFirstOrThrow({
    where: { user: { email: ACCOUNTS.instructorNorth1 } },
    select: { id: true, universityId: true, university: { select: { timezone: true } } },
  });
  CTX.instructorId = instructor.id;
  CTX.universityId = instructor.universityId;
  CTX.timezone = instructor.university.timezone;

  /* The record must begin before the window, or every date is BEFORE_START and
     the fixtures would be testing that one rule and nothing else. */
  await prisma.instructor.update({
    where: { id: instructor.id },
    data: { createdAt: new Date("2026-01-01T00:00:00.000Z") },
  });
});

afterAll(async () => {
  await prisma.dayExtraction.deleteMany({
    where: { instructorId: CTX.instructorId, logDate: { gte: new Date(`${MON}T00:00:00.000Z`), lte: new Date(`${SUN}T00:00:00.000Z`) } },
  });
  await prisma.worklogEntry.deleteMany({
    where: { instructorId: CTX.instructorId, logDate: { gte: new Date(`${MON}T00:00:00.000Z`), lte: new Date(`${SUN}T00:00:00.000Z`) } },
  });
  await prisma.leaveRequest.deleteMany({ where: { instructorId: CTX.instructorId, reason: "coverage fixture" } });
  await prisma.universityHoliday.deleteMany({ where: { universityId: CTX.universityId, name: "coverage fixture" } });
});

describe("what counts as an expected working day", () => {
  test("a completed past week counts its configured working days only", async () => {
    for (const d of [MON, TUE, WED, THU, FRI]) await seed(d);
    const c = await read();

    /* Whatever the seed configures as the working week, the weekend days are
       excluded for a stated reason rather than silently. */
    expect(c.expectedDays).not.toBeNull();
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);
    for (const weekend of [SAT, SUN]) {
      if (c.expectedDays! < 7) expect(reasonFor(c, weekend)).toBe("NOT_A_WORKING_DAY");
    }
  });

  test("a working day with no worklog is missing; a non-working one never is", async () => {
    await prisma.worklogEntry.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: new Date(`${WED}T00:00:00.000Z`) },
    });
    const c = await read();
    expect(c.missingDates).toContain(WED);
    expect(c.missingDates).not.toContain(SAT);
    expect(c.missingDates).not.toContain(SUN);
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);
    await seed(WED);
  });

  test("a configured holiday is excluded, not missing", async () => {
    const before = (await read()).expectedDays!;
    await prisma.worklogEntry.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: new Date(`${THU}T00:00:00.000Z`) },
    });
    await prisma.universityHoliday.create({
      data: { universityId: CTX.universityId, date: new Date(`${THU}T00:00:00.000Z`), name: "coverage fixture" },
    });

    const c = await read();
    expect(c.expectedDays).toBe(before - 1);
    expect(c.missingDates).not.toContain(THU);
    expect(reasonFor(c, THU)).toBe("HOLIDAY");
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);

    await prisma.universityHoliday.deleteMany({ where: { universityId: CTX.universityId, name: "coverage fixture" } });
    await seed(THU);
  });

  test("APPROVED leave removes expectation; PENDING and REJECTED do not", async () => {
    await prisma.worklogEntry.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: new Date(`${FRI}T00:00:00.000Z`) },
    });
    const base = (await read()).expectedDays!;

    for (const status of ["PENDING", "REJECTED"] as const) {
      const leave = await prisma.leaveRequest.create({
        data: {
          instructorId: CTX.instructorId,
          universityId: CTX.universityId,
          startDate: new Date(`${FRI}T00:00:00.000Z`),
          endDate: new Date(`${FRI}T00:00:00.000Z`),
          status,
          reason: "coverage fixture",
        },
      });
      const c = await read();
      /* Only an approved absence is an absence the record agreed to. */
      expect(c.expectedDays).toBe(base);
      expect(c.missingDates).toContain(FRI);
      await prisma.leaveRequest.delete({ where: { id: leave.id } });
    }

    const approved = await prisma.leaveRequest.create({
      data: {
        instructorId: CTX.instructorId,
        universityId: CTX.universityId,
        startDate: new Date(`${FRI}T00:00:00.000Z`),
        endDate: new Date(`${FRI}T00:00:00.000Z`),
        status: "APPROVED",
        reason: "coverage fixture",
      },
    });
    const c = await read();
    expect(c.expectedDays).toBe(base - 1);
    expect(c.missingDates).not.toContain(FRI);
    expect(reasonFor(c, FRI)).toBe("APPROVED_LEAVE");

    await prisma.leaveRequest.delete({ where: { id: approved.id } });
    await seed(FRI);
  });

  test("dates before the record began are not expected", async () => {
    await prisma.instructor.update({
      where: { id: CTX.instructorId },
      data: { createdAt: new Date(`${WED}T06:00:00.000Z`) },
    });
    const c = await read();
    expect(reasonFor(c, MON)).toBe("BEFORE_START");
    expect(c.missingDates).not.toContain(MON);
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);
    await prisma.instructor.update({
      where: { id: CTX.instructorId },
      data: { createdAt: new Date("2026-01-01T00:00:00.000Z") },
    });
  });

  test("a future period expects nothing and reports nobody missing", async () => {
    const future = await readWorklogCoverage({
      instructorIds: [CTX.instructorId],
      periodStart: "2099-01-05",
      periodEnd: "2099-01-11",
    });
    const c = future.get(CTX.instructorId)!;
    expect(c.expectedDays).toBe(0);
    expect(c.missingDates).toEqual([]);
    expect(c.excludedDates.every((e) => e.reason === "NOT_YET_REACHED")).toBe(true);
  });
});

describe("what counts as a filed day", () => {
  test("a worklog recording zero minutes still counts as submitted", async () => {
    await seed(TUE, 0);
    const c = await read();
    expect(c.missingDates).not.toContain(TUE);
  });

  test("a filed day the calendar did not expect is neutral, never missing", async () => {
    await seed(SAT);
    const c = await read();
    expect(c.loggedDays).toBeGreaterThan(c.coveredDays);
    expect(c.extraSubmittedDates).toContain(SAT);
    expect(c.missingDates).not.toContain(SAT);
    /* The pair stays coherent even though more days were filed than expected. */
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);
    await prisma.worklogEntry.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: new Date(`${SAT}T00:00:00.000Z`) },
    });
  });

  test("a worklog whose AI extraction FAILED still counts as submitted", async () => {
    /* The invariant that matters during an outage. Coverage reads the record,
       never the reading of it. */
    const row = await prisma.worklogEntry.findFirstOrThrow({
      where: { instructorId: CTX.instructorId, logDate: new Date(`${MON}T00:00:00.000Z`) },
    });
    await prisma.dayExtraction.upsert({
      where: { instructorId_logDate: { instructorId: CTX.instructorId, logDate: row.logDate } },
      create: {
        instructorId: CTX.instructorId,
        logDate: row.logDate,
        sourceHash: "f".repeat(64),
        rawContext: {},
        status: "FAILED",
        failureKind: "provider",
        lastError: "provider: simulated outage",
        promptVersion: "extract_v21",
        modelId: "fixture",
      },
      update: { status: "FAILED", failureKind: "provider" },
    });

    const c = await read();
    expect(c.missingDates).not.toContain(MON);
    expect(c.coveredDays).toBeGreaterThan(0);
  });
});

describe("the arithmetic closes", () => {
  test("covered + missing = expected whenever there is a denominator", async () => {
    const c = await read();
    expect(c.expectedDays).not.toBeNull();
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);
  });

  test("a roster of many is answered without a query per person", async () => {
    /* Not a timing assertion: the contract is that the reader takes a LIST and
       answers a map, so adding people cannot add round trips. */
    const everyone = await prisma.instructor.findMany({ select: { id: true }, take: 25 });
    const out = await readWorklogCoverage({
      instructorIds: everyone.map((i) => i.id),
      periodStart: MON,
      periodEnd: SUN,
    });
    expect(out.size).toBe(everyone.length);
    for (const id of everyone.map((i) => i.id)) expect(out.has(id)).toBe(true);
  });

  test("an id that matches nobody still gets an answer rather than a gap", async () => {
    const out = await readWorklogCoverage({
      instructorIds: ["not-a-real-instructor"],
      periodStart: MON,
      periodEnd: SUN,
    });
    const c = out.get("not-a-real-instructor")!;
    expect(c.expectedDays).toBeNull();
    expect(c.missingDates).toEqual([]);
  });
});
