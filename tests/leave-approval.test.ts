import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@/server/db";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * Deciding a leave request, and what that decides about coverage.
 *
 * ── The gap these tests close ─────────────────────────────────────────────
 * An instructor could always ASK for leave, and a manager could always create
 * one that was born approved. Nothing could resolve a PENDING row. So a request
 * sat there, and because only APPROVED leave leaves the expected-days
 * calculation, the day somebody had asked off went on being counted as a
 * worklog they owed — for ever.
 *
 * The rule itself is untouched and is asserted here rather than restated: the
 * coverage service decides what is expected, this route only changes a status,
 * and the tests read coverage through the same endpoint every screen reads.
 */

let manager: ApiClient;
let instructor: ApiClient;
let other: ApiClient;
let instructorId: string;
/** A past working day this instructor is expected to have filed and has not. */
let missingDay: string;
let originalCreatedAt: Date;

const made: string[] = [];

const coverageFor = async (client: ApiClient, day: string) => {
  const res = await client.get(`/api/worklog/coverage?from=${day}&to=${day}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.coverage[instructorId] as {
    expectedDays: number | null;
    coveredDays: number;
    missingDates: string[];
    excludedDates: Array<{ date: string; reason: string }>;
  };
};

const request = async (day: string) => {
  const res = await instructor.request(`/api/instructors/${instructorId}/leave`, {
    method: "POST",
    body: JSON.stringify({ startDate: day, endDate: day, reason: "leave-approval test" }),
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  made.push(res.body.leave.id);
  return res.body.leave.id as string;
};

beforeAll(async () => {
  manager = new ApiClient("leave-mgr");
  await manager.login(ACCOUNTS.managerNorth);
  instructor = new ApiClient("leave-inst");
  await instructor.login(ACCOUNTS.instructorNorth1);
  other = new ApiClient("leave-other-mgr");
  await other.login(ACCOUNTS.managerWest);

  const me = await instructor.get("/api/auth/me");
  instructorId = me.body.user.instructorId as string;

  /* ── The fixture has to be given a past to have ────────────────────────
   * Coverage excludes every date before an instructor's own start — a day
   * before somebody joined was never expected of them — and the fixture builds
   * its people fresh on the day the suite runs. So without this there is no
   * past working day to be missing, and the whole file would pass by testing
   * nothing.
   *
   * Backdated here and restored in `afterAll`, so the condition is the same
   * whichever day the suite happens to run on. */
  originalCreatedAt = (
    await prisma.instructor.findUniqueOrThrow({
      where: { id: instructorId },
      select: { createdAt: true },
    })
  ).createdAt;
  await prisma.instructor.update({
    where: { id: instructorId },
    data: { createdAt: new Date(Date.now() - 60 * 86400000) },
  });

  /* Found rather than hardcoded: whichever day coverage ITSELF calls missing is
     by definition a working day, after the start, not a holiday, not on leave,
     and with no worklog. Asking the service beats reimplementing its calendar
     here and then disagreeing with it. */
  const today = new Date();
  const from = new Date(today.getTime() - 30 * 86400000).toISOString().slice(0, 10);
  const to = new Date(today.getTime() - 1 * 86400000).toISOString().slice(0, 10);
  const res = await manager.get(`/api/worklog/coverage?from=${from}&to=${to}`);
  const missing = res.body.coverage[instructorId]?.missingDates ?? [];
  expect(missing.length, "the fixture has no missing working day to test with").toBeGreaterThan(0);
  missingDay = missing[missing.length - 1];
});

afterEach(async () => {
  // Only rows this file created, by id.
  if (made.length) {
    await prisma.leaveRequest.deleteMany({ where: { id: { in: made.splice(0) } } });
  }
});

afterAll(async () => {
  // The fixture is put back exactly as it was found.
  if (originalCreatedAt) {
    await prisma.instructor.update({
      where: { id: instructorId },
      data: { createdAt: originalCreatedAt },
    });
  }
});

describe("a request nobody has decided", () => {
  test("does not change what the day expects", async () => {
    const before = await coverageFor(manager, missingDay);
    expect(before.missingDates).toContain(missingDay);

    await request(missingDay);

    /* PENDING is a question, not an answer. Until somebody decides it the day
       is still owed, which is the rule this route must not quietly soften. */
    const after = await coverageFor(manager, missingDay);
    expect(after.expectedDays).toBe(before.expectedDays);
    expect(after.missingDates).toContain(missingDay);
  });

  test("appears in its own manager's queue and nobody else's", async () => {
    await request(missingDay);

    const mine = await manager.get("/api/manager/leave?status=PENDING");
    expect(mine.status).toBe(200);
    expect(
      (mine.body.leaveRequests as Array<{ instructorId: string }>).some(
        (r) => r.instructorId === instructorId,
      ),
    ).toBe(true);

    /* A manager at another university reads their OWN roster from the session.
       There is no parameter on this endpoint that could widen it. */
    const theirs = await other.get("/api/manager/leave?status=PENDING");
    expect(theirs.status).toBe(200);
    expect(
      (theirs.body.leaveRequests as Array<{ instructorId: string }>).some(
        (r) => r.instructorId === instructorId,
      ),
    ).toBe(false);
  });
});

describe("approving", () => {
  test("stops the day being expected", async () => {
    const id = await request(missingDay);

    const res = await manager.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "APPROVED" }),
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    /* Read back through the coverage service, not recomputed here. A second
       implementation of this rule in a test is a second thing to keep in step
       with the first. */
    const after = await coverageFor(manager, missingDay);
    expect(after.missingDates).not.toContain(missingDay);
    expect(after.excludedDates.map((e) => e.reason)).toContain("APPROVED_LEAVE");
  });

  test("cannot be done twice", async () => {
    const id = await request(missingDay);
    const first = await manager.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "APPROVED" }),
    });
    expect(first.status).toBe(200);

    /* Two managers with the page open must not both "succeed", the second
       silently reversing the first. */
    const second = await manager.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "REJECTED" }),
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("ALREADY_DECIDED");
  });
});

describe("rejecting", () => {
  test("leaves the day expected", async () => {
    const id = await request(missingDay);

    const res = await manager.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "REJECTED" }),
    });
    expect(res.status).toBe(200);

    const after = await coverageFor(manager, missingDay);
    expect(after.missingDates).toContain(missingDay);
    expect(after.excludedDates.map((e) => e.reason)).not.toContain("APPROVED_LEAVE");
  });
});

describe("who may decide", () => {
  test("the instructor may not decide their own", async () => {
    const id = await request(missingDay);
    const res = await instructor.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "APPROVED" }),
    });
    expect(res.status).toBe(403);
  });

  test("a manager may not decide another roster's", async () => {
    const id = await request(missingDay);
    const res = await other.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "APPROVED" }),
    });
    /* 404, not 403: an off-roster id answers exactly as an unknown one does, so
       the response cannot be used to confirm that the id exists. */
    expect(res.status).toBe(404);
  });

  test("a decision that is not one is refused", async () => {
    const id = await request(missingDay);
    const res = await manager.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "MAYBE" }),
    });
    expect(res.status).toBe(400);
  });
});

describe("the instructor's own history", () => {
  test("shows the decision that was made", async () => {
    const id = await request(missingDay);
    await manager.request(`/api/instructors/${instructorId}/leave/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "REJECTED" }),
    });

    const res = await instructor.get(`/api/instructors/${instructorId}/leave`);
    expect(res.status).toBe(200);
    const row = (res.body.leaveRequests as Array<{ id: string; status: string }>).find(
      (r) => r.id === id,
    );
    expect(row?.status).toBe("REJECTED");
  });
});
