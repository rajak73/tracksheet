import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * The organisation fields and the two filters built on them.
 *
 * ── Why these exist ───────────────────────────────────────────────────────
 * The Organization Worklogs screen names the manager and the university a row
 * belongs to, and narrows by either. Neither fact was in the response: the
 * roster query selected the university only for its timezone and did not join
 * the manager at all. Both were added to that ONE roster query — additively,
 * beside the fields that were already there — rather than fetched per row.
 *
 * ── What must not be true ─────────────────────────────────────────────────
 * These are NARROWINGS of an already-authorised roster, never a way to reach
 * one. A manager sending another university's id must not see that university,
 * and the two filters must be applied BEFORE the count and the page — otherwise
 * "showing 3 of 28" would describe a roster the table is no longer showing.
 *
 * Nothing here reaches a provider: `/api/manager/worklog` calls no model on any
 * path, and these tests only read it.
 */

const FROM = "2026-08-24";
const TO = "2026-08-30";
const RANGE = `from=${FROM}&to=${TO}`;

type Row = {
  instructorId: string;
  name: string;
  totalHours?: number;
  recordedMinutes?: number;
  email?: string | null;
  universityId?: string | null;
  universityName?: string | null;
  managerId?: string | null;
  managerName?: string | null;
};

type Body = {
  instructors: Row[];
  total: number;
  rosterTotal: number;
  page: number;
  limit: number;
  hasMore: boolean;
  summary: { instructors: number };
  coverageTally: Record<string, number>;
  filters?: {
    universities: Array<{ id: string; name: string }>;
    managers: Array<{ id: string; name: string }>;
    hasUnassigned: boolean;
  };
};

let admin: ApiClient;
let managerNorth: ApiClient;

beforeAll(async () => {
  admin = new ApiClient("org-filter-admin");
  await admin.login(ACCOUNTS.admin);
  managerNorth = new ApiClient("org-filter-manager");
  await managerNorth.login(ACCOUNTS.managerNorth);
});

const get = async (query: string, client?: ApiClient): Promise<Body> => {
  const res = await (client ?? admin).get(`/api/manager/worklog?${RANGE}&${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as Body;
};

describe("the organisation fields a row now carries", () => {
  test("every row names its university, and the id agrees with the name", async () => {
    const body = await get("all=1");
    expect(body.instructors.length).toBeGreaterThan(0);

    const namesById = new Map<string, string>();
    for (const row of body.instructors) {
      expect(row.universityId, `${row.name} has no universityId`).toBeTruthy();
      expect(row.universityName, `${row.name} has no universityName`).toBeTruthy();
      // One id, one name — never the same university under two spellings.
      const seen = namesById.get(row.universityId!);
      if (seen) expect(row.universityName).toBe(seen);
      else namesById.set(row.universityId!, row.universityName!);
    }
  });

  test("a manager is named when there is one, and null is left as null", async () => {
    const body = await get("all=1");
    for (const row of body.instructors) {
      // Null is a real state — an admin has not placed them yet. What must not
      // happen is a placeholder standing in for it, which the UI would then
      // print as though somebody were called "Unassigned".
      if (row.managerId === null) expect(row.managerName).toBeNull();
      else expect(typeof row.managerName).toBe("string");
    }
  });

  test("the column the roster prints is the one the server sorts by", async () => {
    /* Two different numbers live on this row. `totalHours` is the engine's:
       recorded minutes with the university's capacity rules applied.
       `recordedMinutes` is what people actually wrote down, and it is what this
       endpoint orders by.

       The overview table has no day rows of its own to sum, so it prints
       whatever the row gives it. Printing the engine's figure while the list is
       ordered by the other one is "sorting by one number while displaying
       another" — the exact thing the route's own note forbids. */
    const body = await get("all=1");
    for (const row of body.instructors) {
      expect(typeof row.recordedMinutes, `${row.name} has no recordedMinutes`).toBe("number");
    }
  });

  test("ordering by hours actually orders by the printed figure", async () => {
    const desc = await get("all=1&sort=total-desc");
    const minutes = desc.instructors.map((r) => r.recordedMinutes ?? 0);
    const sorted = [...minutes].sort((a, b) => b - a);
    expect(minutes).toEqual(sorted);
  });

  test("the existing fields are untouched", async () => {
    const body = await get("all=1");
    const row = body.instructors[0]!;
    // Additive means additive: the keys every existing consumer reads are all
    // still here, with the meanings they had.
    for (const key of ["instructorId", "name", "employeeCode", "activities", "totalHours"]) {
      expect(row, `missing ${key}`).toHaveProperty(key);
    }
  });

  test("the filter lists come back, drawn from the caller's own roster", async () => {
    const body = await get("all=1");
    expect(body.filters).toBeDefined();
    const offered = new Set(body.filters!.universities.map((u) => u.id));
    const present = new Set(body.instructors.map((r) => r.universityId));
    // Every university on the roster is offered, and nothing else is.
    for (const id of present) expect(offered.has(id!)).toBe(true);
    expect(offered.size).toBe(present.size);
  });
});

describe("the university filter narrows before the count and the page", () => {
  test("filtering leaves exactly the rows of that university", async () => {
    const all = await get("all=1");
    const target = all.instructors[0]!.universityId!;
    const expected = all.instructors.filter((r) => r.universityId === target);

    const filtered = await get(`all=1&universityId=${target}`);
    expect(filtered.instructors.every((r) => r.universityId === target)).toBe(true);
    expect(filtered.instructors).toHaveLength(expected.length);
  });

  test("`total` and `summary` describe the filtered roster, not the page", async () => {
    const all = await get("all=1");
    const target = all.instructors[0]!.universityId!;
    const expected = all.instructors.filter((r) => r.universityId === target).length;

    /* One row per page, deliberately: if the filter ran AFTER paging, `total`
       would still report the unfiltered roster and the page would hold whatever
       survived — which is the exact bug this asserts against. */
    const paged = await get(`universityId=${target}&limit=1`);
    expect(paged.total).toBe(expected);
    expect(paged.summary.instructors).toBe(expected);
    expect(paged.instructors).toHaveLength(Math.min(1, expected));
    // The roster it is a fraction OF is unchanged by a filter.
    expect(paged.rosterTotal).toBe(all.rosterTotal);
  });

  test("the coverage tally counts the filtered roster", async () => {
    const all = await get("all=1");
    const target = all.instructors[0]!.universityId!;
    const filtered = await get(`universityId=${target}&limit=1`);
    const tallied = Object.values(filtered.coverageTally).reduce((n, v) => n + v, 0);
    expect(tallied).toBe(filtered.total);
  });

  test("an unknown university matches nobody rather than erroring", async () => {
    // Not a 404: an error would confirm which ids exist.
    const body = await get("universityId=does-not-exist");
    expect(body.total).toBe(0);
    expect(body.instructors).toHaveLength(0);
  });
});

describe("the manager filter", () => {
  test("filtering leaves exactly that manager's people", async () => {
    const all = await get("all=1");
    const withManager = all.instructors.find((r) => r.managerId);
    expect(withManager, "the fixture has nobody on a roster").toBeTruthy();
    const target = withManager!.managerId!;
    const expected = all.instructors.filter((r) => r.managerId === target).length;

    const filtered = await get(`all=1&managerId=${target}`);
    expect(filtered.instructors.every((r) => r.managerId === target)).toBe(true);
    expect(filtered.instructors).toHaveLength(expected);
  });

  test("`unassigned` is a real answer, not a missing one", async () => {
    const all = await get("all=1");
    const expected = all.instructors.filter((r) => !r.managerId).length;
    const filtered = await get("all=1&managerId=unassigned");
    expect(filtered.instructors).toHaveLength(expected);
    expect(filtered.instructors.every((r) => !r.managerId)).toBe(true);
  });
});

describe("the filters cannot reach outside the caller's roster", () => {
  test("a manager filtering by another university sees nobody, not somebody", async () => {
    const network = await get("all=1");
    const mine = await get("all=1", managerNorth);
    expect(mine.instructors.length).toBeGreaterThan(0);

    const myUniversity = mine.instructors[0]!.universityId;
    const other = network.instructors.find((r) => r.universityId !== myUniversity);
    expect(other, "the fixture has only one university").toBeTruthy();

    /* The id is real and the manager may not see it. The answer is an empty
       roster — the same thing an invented id gets — rather than an error that
       would confirm the university exists, and emphatically not its rows. */
    const reach = await get(`all=1&universityId=${other!.universityId}`, managerNorth);
    expect(reach.instructors).toHaveLength(0);
    expect(reach.total).toBe(0);
  });

  test("a manager filtering by another manager's id sees nobody", async () => {
    const network = await get("all=1");
    const mine = await get("all=1", managerNorth);
    const myManagerIds = new Set(mine.instructors.map((r) => r.managerId));
    const foreign = network.instructors.find(
      (r) => r.managerId && !myManagerIds.has(r.managerId),
    );
    expect(foreign, "the fixture has only one manager").toBeTruthy();

    const reach = await get(`all=1&managerId=${foreign!.managerId}`, managerNorth);
    expect(reach.instructors).toHaveLength(0);
  });

  test("a manager's own filter lists name only their own university", async () => {
    const mine = await get("all=1", managerNorth);
    const network = await get("all=1");
    expect(mine.filters!.universities.length).toBeLessThanOrEqual(
      network.filters!.universities.length,
    );
    const mineIds = new Set(mine.instructors.map((r) => r.universityId));
    for (const u of mine.filters!.universities) expect(mineIds.has(u.id)).toBe(true);
  });
});
