import { beforeAll, describe, expect, test } from "vitest";
import { ACCOUNTS, ApiClient } from "./helpers/client";

/**
 * Role architecture gate.
 *
 * Covers: one shared login, role-based redirect targets, page-level route
 * guards for all three trees, server-side authorization independent of those
 * guards, and session termination.
 */

let admin: ApiClient, mgrN: ApiClient, mgrW: ApiClient, n1: ApiClient, n2: ApiClient;
let northId: string, westId: string, n1Id: string, n2Id: string;

beforeAll(async () => {
  admin = new ApiClient("admin");
  mgrN = new ApiClient("mgrN");
  mgrW = new ApiClient("mgrW");
  n1 = new ApiClient("n1");
  n2 = new ApiClient("n2");
  await admin.login(ACCOUNTS.admin);
  await mgrN.login(ACCOUNTS.managerNorth);
  await mgrW.login(ACCOUNTS.managerWest);
  const a = await n1.login(ACCOUNTS.instructorNorth1);
  const b = await n2.login(ACCOUNTS.instructorNorth2);
  n1Id = a.user.instructorId!;
  n2Id = b.user.instructorId!;
  northId = a.user.universityId!;
  const u = await admin.get("/api/universities");
  westId = u.body.universities.find((x: { slug: string }) => x.slug === "westbrook").id;
});

describe("one login, three applications", () => {
  test("all three roles authenticate at the same endpoint", async () => {
    for (const email of [ACCOUNTS.admin, ACCOUNTS.managerNorth, ACCOUNTS.instructorNorth1]) {
      const c = new ApiClient("t");
      const res = await c.post("/api/auth/login", { email, password: "Password123!" });
      expect(res.status).toBe(200);
    }
  });

  test("the login page is reachable without a session", async () => {
    const anon = new ApiClient("anon");
    expect((await anon.request("/login", { method: "GET" })).status).toBe(200);
  });

  test("the role in the response determines the destination", async () => {
    const expectations: Array<[string, string]> = [
      [ACCOUNTS.admin, "ADMIN"],
      [ACCOUNTS.managerNorth, "MANAGER"],
      [ACCOUNTS.instructorNorth1, "INSTRUCTOR"],
    ];
    for (const [email, role] of expectations) {
      const c = new ApiClient("t");
      const { user } = await c.login(email);
      expect(user.role).toBe(role);
    }
  });
});

describe("the instructor's dashboard", () => {
  /* This address has been three things: the instructor's home, then a redirect
   * to the work log after the client's design replaced it, and now a dashboard
   * again — where they stand today and this week, beside the work log rather
   * than instead of it.
   *
   * What has never changed is that the address answers. A 404 here reads as the
   * system having broken rather than as a screen having moved, and the address
   * is in histories and bookmarks either way. */
  test("renders for an instructor", async () => {
    const res = await n1.request("/instructor/dashboard", { method: "GET" });
    expect(res.status, "should render, not redirect and not refuse").toBe(200);
  });

  test("still refuses anyone who is not an instructor", async () => {
    for (const client of [admin, mgrN]) {
      const res = await client.request("/instructor/dashboard", { method: "GET" });
      expect(res.status).toBe(307);
    }
  });
});

describe("page-level route guards", () => {
  const OWN = 200;
  const DENIED = 307; // redirected to /login

  test("each role reaches only its own tree", async () => {
    const matrix: Array<[ApiClient, string, number]> = [
      [admin, "/admin/dashboard", OWN],
      [admin, "/manager/dashboard", DENIED],
      [admin, "/instructor/worklog", DENIED],

      [mgrN, "/admin/dashboard", DENIED],
      [mgrN, "/manager/dashboard", OWN],
      [mgrN, "/instructor/worklog", DENIED],

      [n1, "/admin/dashboard", DENIED],
      [n1, "/manager/dashboard", DENIED],
      [n1, "/instructor/worklog", OWN],
    ];

    for (const [client, path, expected] of matrix) {
      const res = await client.request(path, { method: "GET" });
      expect(res.status, `${client.label} -> ${path}`).toBe(expected);
    }
  });

  test("every role page is closed to anonymous callers", async () => {
    const anon = new ApiClient("anon");
    for (const path of [
      "/admin/dashboard",
      "/admin/universities",
      "/admin/instructors",
      "/admin/reports",
      "/manager/dashboard",
      "/manager/instructors",
      "/manager/deliverables",
      "/manager/reports",
      /* `/instructor/activities` is gone. It was the old typed activity form —
         pick an activity type from a dropdown, give it a clock range — and the
         worklog page replaced it. A page that does not exist redirects too, so
         listing it here would have kept passing while testing nothing. */
      "/instructor/worklog",
    ]) {
      expect((await anon.request(path, { method: "GET" })).status, path).toBe(307);
    }
  });

  test("admin drill-down pages render for admin only", async () => {
    const unis = await admin.get("/api/universities");
    const uniId = unis.body.universities[0].id;
    const instId = (await admin.get("/api/instructors")).body.instructors[0].id;

    expect((await admin.request(`/admin/universities/${uniId}`, { method: "GET" })).status).toBe(200);
    expect((await admin.request(`/admin/instructors/${instId}`, { method: "GET" })).status).toBe(200);
    // Same pages are outside the manager and instructor namespaces entirely.
    expect((await mgrN.request(`/admin/universities/${uniId}`, { method: "GET" })).status).toBe(307);
    expect((await n1.request(`/admin/instructors/${instId}`, { method: "GET" })).status).toBe(307);
  });

  test("navigation targets all resolve for their own role", async () => {
    for (const path of ["/admin/dashboard", "/admin/universities", "/admin/instructors", "/admin/reports"]) {
      expect((await admin.request(path, { method: "GET" })).status, path).toBe(200);
    }
    for (const path of ["/manager/dashboard", "/manager/worklog", "/manager/tracker"]) {
      expect((await mgrN.request(path, { method: "GET" })).status, path).toBe(200);
    }
    for (const path of ["/instructor/worklog"]) {
      expect((await n1.request(path, { method: "GET" })).status, path).toBe(200);
    }
  });
});

describe("signing out terminates the session server-side", () => {
  test("a captured cookie stops working after logout", async () => {
    const c = new ApiClient("signout");
    await c.login(ACCOUNTS.managerNorth);
    expect((await c.get("/api/auth/me")).status).toBe(200);

    // Capture the cookie BEFORE logging out, exactly as an attacker who had
    // copied it would hold it.
    const stolen = c.captureCookie();
    expect(stolen).toBeTruthy();

    expect((await c.post("/api/auth/logout")).status).toBe(200);

    // Replay the captured cookie. Clearing the client's cookie is not enough —
    // the session must be dead on the server.
    const replay = new ApiClient("replay");
    replay.restoreCookie(stolen);
    expect((await replay.get("/api/auth/me")).status).toBe(401);
    expect((await replay.request("/manager/dashboard", { method: "GET" })).status).toBe(307);
  });

  test("merely visiting /login does NOT end the session", async () => {
    // Documents the real behaviour so the fix cannot silently regress into a
    // link again: only the logout endpoint terminates a session.
    const c = new ApiClient("nav");
    await c.login(ACCOUNTS.managerNorth);
    await c.request("/login", { method: "GET" });
    expect((await c.get("/api/auth/me")).status).toBe(200);

    await c.post("/api/auth/logout");
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });
});

describe("backend authorization is independent of the UI", () => {
  test("admin has global scope", async () => {
    expect((await admin.get("/api/admin/overview")).status).toBe(200);
    expect((await admin.get(`/api/universities/${northId}/analytics`)).status).toBe(200);
    expect((await admin.get(`/api/universities/${westId}/analytics`)).status).toBe(200);
  });

  test("manager is confined to one university", async () => {
    expect((await mgrN.get(`/api/universities/${northId}/analytics`)).status).toBe(200);
    expect((await mgrN.get(`/api/universities/${westId}/analytics`)).status).toBe(403);
    expect((await mgrW.get(`/api/universities/${northId}/analytics`)).status).toBe(403);
    expect((await mgrN.get("/api/admin/overview")).status).toBe(403);
  });

  test("instructor is confined to themselves", async () => {
    expect((await n1.get(`/api/instructors/${n1Id}/activities`)).status).toBe(200);
    expect((await n1.get(`/api/instructors/${n2Id}/activities`)).status).toBe(404);
    expect((await n1.get("/api/admin/overview")).status).toBe(403);
  });

  test("only an admin can change university configuration", async () => {
    const body = { openingDurationMin: 15 };
    expect((await mgrN.request(`/api/universities/${northId}/config`, { method: "PATCH", body: JSON.stringify(body) })).status).toBe(403);
    expect((await n1.request(`/api/universities/${northId}/config`, { method: "PATCH", body: JSON.stringify(body) })).status).toBe(403);
    expect((await admin.request(`/api/universities/${northId}/config`, { method: "PATCH", body: JSON.stringify(body) })).status).toBe(200);
  });
});

describe("instructor self-service permissions", () => {
  test("an instructor may submit a leave request for themselves", async () => {
    const res = await n1.post(`/api/instructors/${n1Id}/leave`, {
      startDate: "2027-05-03",
      endDate: "2027-05-03",
      reason: "Personal",
    });
    expect(res.status).toBe(201);
    // Forced to PENDING regardless of intent.
    expect(res.body.leave.status).toBe("PENDING");
  });

  test("an instructor cannot approve their own leave", async () => {
    const res = await n1.post(`/api/instructors/${n1Id}/leave`, {
      startDate: "2027-05-04",
      endDate: "2027-05-04",
      status: "APPROVED",
    });
    expect(res.status).toBe(403);
  });

  test("an instructor cannot submit leave for a colleague", async () => {
    const res = await n1.post(`/api/instructors/${n2Id}/leave`, {
      startDate: "2027-05-05",
      endDate: "2027-05-05",
    });
    expect(res.status).toBe(404);
  });

  test("a manager can approve leave in their own university", async () => {
    const res = await mgrN.post(`/api/instructors/${n1Id}/leave`, {
      startDate: "2027-05-06",
      endDate: "2027-05-06",
      status: "APPROVED",
    });
    expect(res.status).toBe(201);
    expect(res.body.leave.status).toBe("APPROVED");
  });

  /* "personal insights are self-scoped and never expose a colleague" was
     deleted with the route it read. `/api/instructors/:id/insights` served
     generated findings ABOUT that instructor — graded, and stored against their
     record — and the generation is gone. The self-scoping that still holds is
     asserted against the routes that still exist. */
});
