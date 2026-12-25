import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "@/server/db";
import { workDateFor } from "@/server/time/workday";
import { addDays } from "@/domain/periods";
import { LoadMore } from "@/app/_components/ui/forms";
import { ACCOUNTS, ApiClient } from "./helpers/client";

/**
 * Overdue is read off the calendar, and a long list says how long it is.
 *
 * Nothing ever wrote OVERDUE, so the instructor's Overdue tile counted zero for
 * work months past its due date. The deliverables route now reports open work
 * whose due date is before the university's today as OVERDUE — the rule the
 * deadline sweep already notified on — without storing it.
 */

const manager = new ApiClient("overdue-mgr");
const instructor = new ApiClient("overdue-inst");
let instructorId = "";
let today = "";
const created: string[] = [];

beforeAll(async () => {
  await manager.login(ACCOUNTS.managerNorth);
  await instructor.login(ACCOUNTS.instructorNorth1);
  instructorId = (await instructor.get("/api/auth/me")).body.user.instructorId as string;
  // The fixture universities run on India time.
  today = workDateFor(new Date(), "Asia/Kolkata");
});

afterAll(async () => {
  if (created.length) await prisma.deliverable.deleteMany({ where: { id: { in: created } } });
});

async function assign(title: string, dueDate: string): Promise<string> {
  const res = await manager.post(`/api/instructors/${instructorId}/deliverables`, {
    title,
    targetQuantity: 2,
    targetHours: 2,
    dueDate,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  created.push(res.body.deliverable.id);
  return res.body.deliverable.id as string;
}

/** The status the instructor's own page is given for one deliverable. */
async function statusOf(id: string): Promise<string | undefined> {
  const res = await instructor.get(`/api/instructors/${instructorId}/deliverables?limit=200`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.deliverables as Array<{ id: string; status: string }>).find((d) => d.id === id)
    ?.status;
}

describe("GET /api/instructors/[id]/deliverables reports OVERDUE", () => {
  test("open work due yesterday is overdue", async () => {
    expect(await statusOf(await assign("Overdue: yesterday", addDays(today, -1)))).toBe("OVERDUE");
  });

  test("work due today, or later, is not", async () => {
    expect(await statusOf(await assign("Overdue: today", today))).toBe("NOT_STARTED");
    expect(await statusOf(await assign("Overdue: next week", addDays(today, 7)))).toBe(
      "NOT_STARTED",
    );
  });

  test("finished work stays COMPLETED after its due date", async () => {
    const id = await assign("Overdue: finished late", addDays(today, -3));
    const logged = await instructor.post(
      `/api/instructors/${instructorId}/deliverables/${id}/logs`,
      { workDate: today, quantityCompleted: 2, hoursSpent: 1 },
    );
    expect(logged.status, JSON.stringify(logged.body)).toBe(201);
    expect(await statusOf(id)).toBe("COMPLETED");
  });

  test("progress on overdue work keeps it overdue, and nothing is written", async () => {
    const id = await assign("Overdue: half done", addDays(today, -2));
    await instructor.post(`/api/instructors/${instructorId}/deliverables/${id}/logs`, {
      workDate: today,
      quantityCompleted: 1,
      hoursSpent: 1,
    });
    expect(await statusOf(id)).toBe("OVERDUE");
    const stored = await prisma.deliverable.findUniqueOrThrow({ where: { id } });
    expect(stored.status).toBe("IN_PROGRESS");
  });
});

describe("LoadMore", () => {
  const render = (shown: number, total: number) =>
    renderToStaticMarkup(createElement(LoadMore, { shown, total, loading: false, onMore: () => {} }));

  test("says how many of how many are shown, with a way to see the rest", () => {
    const html = render(50, 63);
    expect(html).toContain("Showing 50 of 63");
    expect(html).toContain("Load more");
  });

  test("is not there once every row is on screen", () => {
    expect(render(63, 63)).toBe("");
    expect(render(0, 0)).toBe("");
  });
});
