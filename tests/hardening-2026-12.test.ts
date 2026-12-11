import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@/server/db";
import { rollupUniversityDaily } from "@/server/analytics/rollup";
import { clientIp } from "@/server/http/rate-limit";
import { EnvError, assertNumericEnv, readNumber } from "@/server/env";
import { workDateFor, toDateOnly } from "@/server/time/workday";
import { ApiClient, ACCOUNTS } from "./helpers/client";
import { RUN } from "./helpers/fixtures";

/**
 * Regression tests for the December 2026 hardening pass:
 *
 *   - a schedule slot's course must belong to the instructor's university
 *   - leave created already APPROVED recomputes stored metrics
 *   - concurrent leave requests cannot both pass the overlap check
 *   - deliverable numbers are bounded (no int4 overflow 500s)
 *   - the login limiter's client address comes from the trusted proxy hop
 *   - numeric environment settings are validated
 */

/** A date-time on `date` at `hhmm` India time (the fixture universities' zone). */
function ist(date: string, hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + (h * 60 + m - 330) * 60_000).toISOString();
}

let manager: ApiClient;
let instructor: ApiClient;
let instructorId: string;
let northId: string;
let westId: string;

const courses: string[] = [];
const slots: string[] = [];
const leaves: string[] = [];
const deliverables: string[] = [];

beforeAll(async () => {
  manager = new ApiClient("hardening-mgr");
  const m = await manager.login(ACCOUNTS.managerNorth);
  northId = m.user.universityId!;
  instructor = new ApiClient("hardening-inst");
  await instructor.login(ACCOUNTS.instructorNorth1);
  const me = await instructor.get("/api/auth/me");
  instructorId = me.body.user.instructorId as string;
  const west = new ApiClient("hardening-west");
  const w = await west.login(ACCOUNTS.managerWest);
  westId = w.user.universityId!;
});

afterAll(async () => {
  if (slots.length) await prisma.scheduleSlot.deleteMany({ where: { id: { in: slots } } });
  if (courses.length) await prisma.course.deleteMany({ where: { id: { in: courses } } });
  if (leaves.length) await prisma.leaveRequest.deleteMany({ where: { id: { in: leaves } } });
  if (deliverables.length) {
    await prisma.deliverable.deleteMany({ where: { id: { in: deliverables } } });
  }
});

describe("schedule slots only accept a course from the instructor's own university", () => {
  const DAY = "2031-03-04";
  const slotBody = (courseId: string) => ({
    date: DAY,
    activityTypeCode: "TEACHING",
    startTime: ist(DAY, "10:00"),
    endTime: ist(DAY, "11:00"),
    courseId,
  });

  let ownCourse: string;
  let foreignCourse: string;
  let deletedCourse: string;

  beforeAll(async () => {
    const make = async (universityId: string, suffix: string, deleted = false) => {
      const c = await prisma.course.create({
        data: {
          universityId,
          code: `HARD-${suffix}-${RUN}`,
          title: `Hardening ${suffix}`,
          deletedAt: deleted ? new Date() : null,
        },
      });
      courses.push(c.id);
      return c.id;
    };
    ownCourse = await make(northId, "OWN");
    foreignCourse = await make(westId, "FOREIGN");
    deletedCourse = await make(northId, "DELETED", true);
  });

  test("a course from another university is refused with 400, not linked", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/schedule`, slotBody(foreignCourse));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error.code).toBe("INVALID_COURSE");
  });

  test("an unknown course id is a 400, not a foreign-key 500", async () => {
    const res = await manager.post(
      `/api/instructors/${instructorId}/schedule`,
      slotBody("does-not-exist"),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(res.body.error.code).toBe("INVALID_COURSE");
  });

  test("a soft-deleted course is refused", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/schedule`, slotBody(deletedCourse));
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });

  test("the instructor's own live course is accepted", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/schedule`, slotBody(ownCourse));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    slots.push(res.body.slot.id);
    expect(res.body.slot.courseId).toBe(ownCourse);
  });
});

describe("leave", () => {
  test("leave created already APPROVED recomputes that day's stored metrics", async () => {
    // A past day, so the scheduler's trailing window is not what fixes it.
    const day = workDateFor(new Date(Date.now() - 20 * 86_400_000), "UTC");
    await rollupUniversityDaily(northId, day, day);

    /* Plant a value no rollup would ever write. If the route recomputes, the
       upsert overwrites it; if it does not, it survives. */
    const SENTINEL = 987_654;
    await prisma.instructorDailyMetric.upsert({
      where: { instructorId_metricDate: { instructorId, metricDate: toDateOnly(day) } },
      create: {
        universityId: northId,
        instructorId,
        metricDate: toDateOnly(day),
        capacityMinutes: SENTINEL,
      },
      update: { capacityMinutes: SENTINEL },
    });

    const res = await manager.post(`/api/instructors/${instructorId}/leave`, {
      startDate: day,
      endDate: day,
      status: "APPROVED",
      reason: "hardening test",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    leaves.push(res.body.leave.id);

    const row = await prisma.instructorDailyMetric.findUnique({
      where: { instructorId_metricDate: { instructorId, metricDate: toDateOnly(day) } },
      select: { capacityMinutes: true },
    });
    expect(row?.capacityMinutes).not.toBe(SENTINEL);

    // Put the day back as the rest of the suite expects to find it.
    await prisma.leaveRequest.deleteMany({ where: { id: res.body.leave.id } });
    await rollupUniversityDaily(northId, day, day);
  });

  test("concurrent overlapping requests: exactly one is created", async () => {
    const body = { startDate: "2032-05-10", endDate: "2032-05-12", reason: "race" };
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        instructor.post(`/api/instructors/${instructorId}/leave`, body),
      ),
    );
    for (const r of results) if (r.status === 201) leaves.push(r.body.leave.id);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses, JSON.stringify(results.map((r) => r.body))).toEqual([201, 409, 409, 409, 409]);
  });
});

describe("deliverable numbers are bounded", () => {
  let deliverableId: string;

  beforeAll(async () => {
    const created = await manager.post(`/api/instructors/${instructorId}/deliverables`, {
      title: "Hardening bounds",
      targetQuantity: 5,
      targetHours: 6,
      dueDate: "2031-06-30",
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    deliverableId = created.body.deliverable.id;
    deliverables.push(deliverableId);
  });

  test("a target beyond the bound is a 400", async () => {
    const res = await manager.post(`/api/instructors/${instructorId}/deliverables`, {
      title: "Too big",
      targetQuantity: 2 ** 31,
      targetHours: 6,
      dueDate: "2031-06-30",
    });
    expect(res.status).toBe(400);
  });

  test.each([
    ["hours over a day", { quantityCompleted: 1, hoursSpent: 25 }],
    ["quantity beyond int4", { quantityCompleted: 2 ** 31, hoursSpent: 1 }],
  ])("%s is a 400", async (_label, numbers) => {
    const res = await instructor.post(
      `/api/instructors/${instructorId}/deliverables/${deliverableId}/logs`,
      { workDate: "2031-06-02", ...numbers },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(400);
  });
});

describe("client address for rate limiting", () => {
  const h = (xff?: string, realIp?: string) => {
    const headers = new Headers();
    if (xff !== undefined) headers.set("x-forwarded-for", xff);
    if (realIp !== undefined) headers.set("x-real-ip", realIp);
    return headers;
  };

  test("behind one proxy, the proxy-appended (rightmost) entry is used", () => {
    expect(clientIp(h("6.6.6.6, 203.0.113.7"), 1)).toBe("203.0.113.7");
  });

  test("a client cannot pick its bucket by rotating a spoofed leftmost entry", () => {
    expect(clientIp(h("1.1.1.1, 203.0.113.7"), 1)).toBe(clientIp(h("2.2.2.2, 203.0.113.7"), 1));
  });

  test("two proxies: the entry the outer proxy appended", () => {
    expect(clientIp(h("6.6.6.6, 203.0.113.7, 10.0.0.2"), 2)).toBe("203.0.113.7");
  });

  test("zero trusted hops ignores forwarded headers entirely", () => {
    expect(clientIp(h("203.0.113.7", "203.0.113.8"), 0)).toBe("unknown");
  });

  test("falls back to x-real-ip, then unknown", () => {
    expect(clientIp(h(undefined, "203.0.113.8"), 1)).toBe("203.0.113.8");
    expect(clientIp(h(), 1)).toBe("unknown");
  });
});

describe("numeric environment settings are validated", () => {
  const rule = { default: 12, min: 1, max: 100, integer: true };

  test("unset or blank uses the default", () => {
    expect(readNumber("X", rule, {})).toBe(12);
    expect(readNumber("X", rule, { X: "  " })).toBe(12);
  });

  test("a valid value is used", () => {
    expect(readNumber("X", rule, { X: "24" })).toBe(24);
  });

  test.each(["12h", "abc", "NaN", "0", "101", "1.5"])("%s is refused", (value) => {
    expect(() => readNumber("X", rule, { X: value })).toThrow(EnvError);
  });

  test("assertNumericEnv names every bad setting at once", () => {
    let message = "";
    try {
      assertNumericEnv({ SESSION_TTL_HOURS: "12h", RATE_LIMIT_LOGIN_IP: "-1" });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("SESSION_TTL_HOURS");
    expect(message).toContain("RATE_LIMIT_LOGIN_IP");
  });

  test("the defaults themselves are valid", () => {
    expect(() => assertNumericEnv({})).not.toThrow();
  });
});
