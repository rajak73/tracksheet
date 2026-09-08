import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * The two counts the Admin Dashboard's reference tiles print.
 *
 * ── Why they are on this endpoint ─────────────────────────────────────────
 * The alternative was the browser fetching `/api/managers` and
 * `/api/universities` and taking `.length` of each — two list responses, sized
 * by the network, to produce two integers, and both would have been capped by
 * their own pagination and quietly wrong on a large deployment.
 *
 * They are `prisma.count`s inside the `Promise.all` the dashboard already runs,
 * so they add no round trip.
 */

/* The endpoint requires a date — it answers "as of" a day, and refuses to pick
   one for the caller. Any valid date will do; the two counts below are about
   the network rather than about the day. */
const DATE = "2026-09-02";

let admin: ApiClient;
let manager: ApiClient;

type Dashboard = {
  totals: {
    employees: number;
    instructors: number;
    managers: number;
    universities: number;
    submittedToday: number;
    pendingToday: number;
    monthHours: number;
    lastMonthHours: number;
  };
};

beforeAll(async () => {
  admin = new ApiClient("dash-counts-admin");
  await admin.login(ACCOUNTS.admin);
  manager = new ApiClient("dash-counts-manager");
  await manager.login(ACCOUNTS.managerNorth);
});

describe("the dashboard carries a manager count and a university count", () => {
  test("both are present and are numbers", async () => {
    const res = await admin.get(`/api/admin/dashboard?date=${DATE}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const { totals } = res.body as Dashboard;
    expect(typeof totals.managers).toBe("number");
    expect(typeof totals.universities).toBe("number");
    expect(totals.managers).toBeGreaterThan(0);
    expect(totals.universities).toBeGreaterThan(0);
  });

  test("the university count agrees with the universities endpoint", async () => {
    const dash = (await admin.get(`/api/admin/dashboard?date=${DATE}`)).body as Dashboard;
    const list = await admin.get("/api/universities?limit=200");
    expect(list.status).toBe(200);
    const { total } = list.body as { total: number };
    // One number, two readers. A dashboard that disagrees with the page it
    // links to is worse than a dashboard with no number on it.
    expect(dash.totals.universities).toBe(total);
  });

  test("the manager count agrees with the managers endpoint", async () => {
    const dash = (await admin.get(`/api/admin/dashboard?date=${DATE}`)).body as Dashboard;
    const list = await admin.get("/api/managers?status=active");
    expect(list.status).toBe(200);
    const { managers } = list.body as { managers: unknown[] };
    expect(dash.totals.managers).toBe(managers.length);
  });

  test("the fields that were already here still are", async () => {
    const { totals } = (await admin.get(`/api/admin/dashboard?date=${DATE}`)).body as Dashboard;
    for (const key of [
      "employees",
      "instructors",
      "submittedToday",
      "pendingToday",
      "monthHours",
      "lastMonthHours",
    ] as const) {
      expect(totals, `missing ${key}`).toHaveProperty(key);
    }
  });

  test("it is still an admin-only endpoint", async () => {
    // The counts describe the whole network, so who may read them did not
    // widen when they were added.
    const res = await manager.get(`/api/admin/dashboard?date=${DATE}`);
    expect([401, 403, 404]).toContain(res.status);
  });
});
