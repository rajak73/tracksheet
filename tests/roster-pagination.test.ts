import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";
import { RUN } from "./helpers/fixtures";

/**
 * The roster pages, and nothing the page says about the roster comes from the
 * page.
 *
 * ── What this file is really guarding ─────────────────────────────────────
 * Paginating a list is easy. Paginating a list that also SEARCHES, SORTS,
 * FILTERS BY COVERAGE, reports "showing X of Y", tallies the roster's coverage
 * and exports is where it goes wrong — and it goes wrong quietly, because a
 * filter applied to fifty rows out of a thousand returns a plausible-looking
 * answer to a question nobody asked.
 *
 * So almost every assertion here is a comparison between a PAGE and the same
 * request with `all=1`: the page must be a slice of exactly what the whole
 * answer would have been, and every count must equal what the whole answer
 * says. Nothing is hardcoded against the fixture, so these keep their meaning
 * when the seed changes.
 */

type Row = {
  instructorId: string;
  name: string;
  totalHours: number;
  status: string;
  days: Array<{ date: string; hours: number }>;
  activities: unknown[];
  notes: Record<string, string>;
};

type Roster = {
  rosterTotal: number;
  total: number;
  page: number;
  limit: number;
  hasMore: boolean;
  summary: {
    instructors: number;
    submitted: number;
    missing: number;
    totalHours: number;
    totalActivities: number;
  };
  instructors: Row[];
  coverage: Record<string, { expectedDays: number | null; missingDates: string[] } | null>;
  coverageTally: Record<"MISSING" | "COMPLETE" | "UNKNOWN" | "NONE_EXPECTED", number>;
};

/* A week the seed fills. Well inside the range cap, and the same for every
   test here so a page and its `all=1` twin describe the same period. */
const FROM = "2026-08-24";
const TO = "2026-08-30";
const RANGE = `from=${FROM}&to=${TO}`;

let admin: ApiClient;
let manager: ApiClient;

const roster = async (client: ApiClient, query: string): Promise<Roster> => {
  const res = await client.get(`/api/manager/worklog?${RANGE}&${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as Roster;
};

beforeAll(async () => {
  admin = new ApiClient("pagination-admin");
  await admin.login(ACCOUNTS.admin);
  manager = new ApiClient("pagination-manager");
  await manager.login(ACCOUNTS.managerNorth);
});

describe("a page is a page OF something", () => {
  test("the pages together are the whole roster, once each", async () => {
    /* No gaps and no repeats. An off-by-one in the slice hides a person from
       every page at once, and nothing on screen would say so. */
    const everyone = await roster(admin, "all=1");
    const seen: string[] = [];

    for (let page = 1; ; page++) {
      const body = await roster(admin, `limit=1&page=${page}`);
      expect(body.total).toBe(everyone.total);
      seen.push(...body.instructors.map((r) => r.instructorId));
      if (!body.hasMore) break;
      expect(page).toBeLessThan(50); // a runaway loop is a failure, not a hang
    }

    expect(seen).toHaveLength(everyone.total);
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual([...everyone.instructors.map((r) => r.instructorId)].sort());
  });

  test("`total` is the roster that matched, never the rows returned", async () => {
    const everyone = await roster(admin, "all=1");
    const firstPage = await roster(admin, "limit=1&page=1");

    expect(firstPage.instructors).toHaveLength(1);
    expect(firstPage.total).toBe(everyone.total);
    expect(firstPage.rosterTotal).toBe(everyone.rosterTotal);
    expect(firstPage.hasMore).toBe(everyone.total > 1);
  });

  test("`all=1` says it is everything", async () => {
    const everyone = await roster(admin, "all=1");
    expect(everyone.instructors).toHaveLength(everyone.total);
    expect(everyone.hasMore).toBe(false);
    expect(everyone.page).toBe(1);
  });
});

describe("the counts describe the roster, not the page", () => {
  test("the summary is identical on a page and on the whole answer", async () => {
    /* This is the assertion that would have caught the naive version: a summary
       computed after the slice changes when somebody turns to page two. */
    const everyone = await roster(admin, "all=1");
    const page = await roster(admin, "limit=1&page=1");
    expect(page.summary).toEqual(everyone.summary);
    expect(page.summary.instructors).toBe(everyone.total);
  });

  test("the coverage tally counts everyone who matched", async () => {
    const everyone = await roster(admin, "all=1");
    const page = await roster(admin, "limit=1&page=1");
    expect(page.coverageTally).toEqual(everyone.coverageTally);

    const tallied = Object.values(everyone.coverageTally).reduce((n, v) => n + v, 0);
    expect(tallied).toBe(everyone.total);
  });

  test("coverage arrives for the rows on the page, and only those", async () => {
    /* The cards need a denominator per row and no second request. Carrying the
       whole roster's coverage on every page would put the thing this endpoint
       just stopped sending back into the response by another door. */
    const page = await roster(admin, "limit=1&page=1");
    expect(Object.keys(page.coverage).sort()).toEqual(
      page.instructors.map((r) => r.instructorId).sort(),
    );
  });
});

describe("narrowing happens before the page is cut", () => {
  test("search decides what the count is of", async () => {
    const everyone = await roster(manager, "all=1");
    const someone = everyone.instructors[0]!;

    const found = await roster(manager, `search=${encodeURIComponent(someone.name)}&limit=1`);
    expect(found.total).toBe(1);
    expect(found.instructors[0]!.instructorId).toBe(someone.instructorId);
    /* The roster it is 1 OF has not changed. "Showing 1 of 1" would tell a
       manager their roster had shrunk to the person they searched for. */
    expect(found.rosterTotal).toBe(everyone.rosterTotal);
  });

  test("the coverage filter narrows the roster, not the page", async () => {
    const everyone = await roster(admin, "all=1");
    const missing = await roster(admin, "coverage=missing&limit=1");

    /* Exactly as many as the unfiltered tally said were missing — computed over
       everyone, not over whoever happened to be on page one. */
    expect(missing.total).toBe(everyone.coverageTally.MISSING);

    /* And the tally itself does not move: asking "who is missing a worklog?"
       must not change how many people are said to be missing one. */
    expect(missing.coverageTally).toEqual(everyone.coverageTally);
  });

  test("every row a coverage filter returns really is in that state", async () => {
    const missing = await roster(admin, "coverage=missing&all=1");
    for (const row of missing.instructors) {
      const cover = missing.coverage[row.instructorId];
      expect(cover, `${row.name} was returned with no coverage at all`).toBeTruthy();
      expect(cover!.expectedDays, `${row.name} has no expectation to miss`).not.toBeNull();
      expect(cover!.missingDates.length, `${row.name} is missing nothing`).toBeGreaterThan(0);
    }

    const complete = await roster(admin, "coverage=complete&all=1");
    for (const row of complete.instructors) {
      expect(complete.coverage[row.instructorId]!.missingDates).toHaveLength(0);
    }
  });

  test("a filtered roster still pages over the filtered roster", async () => {
    const missing = await roster(admin, "coverage=missing&all=1");
    if (missing.total < 2) return; // nothing to page through in this fixture

    const first = await roster(admin, "coverage=missing&limit=1&page=1");
    const second = await roster(admin, "coverage=missing&limit=1&page=2");
    expect(first.instructors[0]!.instructorId).not.toBe(second.instructors[0]!.instructorId);
    expect(second.total).toBe(missing.total);
  });
});

describe("sorting orders the roster, not the page", () => {
  const hours = (r: Row) => r.days.reduce((n, d) => n + d.hours, 0);

  test("the first page under a descending sort holds the largest, not the first fifty's largest", async () => {
    const everyone = await roster(admin, "sort=total-desc&all=1");
    const ordered = everyone.instructors.map(hours);
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i - 1]!).toBeGreaterThanOrEqual(ordered[i]!);
    }

    const page = await roster(admin, "sort=total-desc&limit=1&page=1");
    expect(page.instructors[0]!.instructorId).toBe(everyone.instructors[0]!.instructorId);
  });

  test("ascending is the same list the other way up", async () => {
    const down = await roster(admin, "sort=total-desc&all=1");
    const up = await roster(admin, "sort=total-asc&all=1");
    expect(up.instructors.map(hours)).toEqual([...down.instructors.map(hours)].reverse());
  });

  test("by name, across pages", async () => {
    const everyone = await roster(admin, "sort=name&all=1");
    const names = everyone.instructors.map((r) => r.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));

    const page = await roster(admin, "sort=name&limit=1&page=2");
    expect(page.instructors[0]!.name).toBe(names[1]);
  });
});

describe("what a row carries, and what it need not", () => {
  test("`rows=cells` drops the sentences and keeps the arithmetic", async () => {
    /* The dashboard counts submissions and sums hours across the whole roster.
       It renders nobody's remarks, and it should not carry a roster's month of
       them across the network to do arithmetic. */
    const full = await roster(admin, "all=1");
    const cells = await roster(admin, "all=1&rows=cells");

    expect(cells.summary).toEqual(full.summary);
    expect(cells.instructors.map((r) => r.instructorId)).toEqual(
      full.instructors.map((r) => r.instructorId),
    );
    for (let i = 0; i < cells.instructors.length; i++) {
      const a = cells.instructors[i]!;
      const b = full.instructors[i]!;
      // The cells are the same cells, day counts included.
      expect(a.days).toEqual(b.days);
      expect(a.totalHours).toBe(b.totalHours);
      expect(a.status).toBe(b.status);
      // And the text is simply not there.
      expect(a.activities).toHaveLength(0);
      expect(Object.keys(a.notes)).toHaveLength(0);
    }
  });

  test("a full row carries the day detail the sheet renders", async () => {
    /* Its own instructor and its own filed day, rather than an assumption about
       the seed: the seed files no worklogs at all, and a day written for a
       shared account is upserted out from under whoever else wrote it — there
       is one row per instructor per day and nowhere for a second copy to hide.

       Narrowed by search to that one person, so this says nothing about how
       many other rows exist and cannot be broken by another file's fixture. */
    const probe = new ApiClient("pagination-probe");
    const universityId = (await probe.login(ACCOUNTS.instructorNorth1)).user.universityId!;
    const name = `Detail ${RUN}`;
    const email = `pagination-detail.${RUN}@fixture.test`;
    const password = "pagination-detail-pw-1234";

    const made = await admin.post("/api/instructors", { email, name, password, universityId });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = made.body.instructor.id as string;

    const theirs = new ApiClient("pagination-detail");
    await theirs.login(email, password);
    const filed = await theirs.post(`/api/instructors/${id}/worklog/entry`, {
      date: FROM,
      activities: [{ description: "Live class on binary search", quantity: 2, hr: 3, min: 30 }],
      remarks: "roster pagination detail",
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);

    const narrowed = await roster(admin, `search=${encodeURIComponent(name)}&all=1`);
    expect(narrowed.total).toBe(1);
    const row = narrowed.instructors[0]!;
    expect(row.instructorId).toBe(id);
    expect(row.activities.length).toBeGreaterThan(0);
    expect(row.days.find((d) => d.date === FROM)?.hours).toBeCloseTo(3.5, 2);

    /* And the same row, asked for without its text, keeps the arithmetic. */
    const cells = await roster(admin, `search=${encodeURIComponent(name)}&all=1&rows=cells`);
    expect(cells.instructors[0]!.activities).toHaveLength(0);
    expect(cells.instructors[0]!.days).toEqual(row.days);
  });
});

describe("a malformed request is a 400, not a surprise", () => {
  const bad = async (query: string, code: string) => {
    const res = await admin.get(`/api/manager/worklog?${RANGE}&${query}`);
    expect(res.status, `${query} returned ${res.status}`).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe(code);
  };

  test("an unknown sort is refused rather than ignored", async () => {
    /* Ignoring it would answer in an order the caller did not ask for and give
       no sign of it. The inherited-property names are the ones a whitelist is
       actually for. */
    for (const key of ["hours", "__proto__", "constructor"]) {
      await bad(`sort=${encodeURIComponent(key)}`, "INVALID_SORT");
    }
  });

  test("an unknown coverage state is refused", async () => {
    await bad("coverage=partial", "INVALID_COVERAGE");
    await bad("coverage=MISSING", "INVALID_COVERAGE");
  });

  test("a page or a limit that is not one is refused", async () => {
    await bad("page=0", "INVALID_PAGE");
    await bad("page=abc", "INVALID_PAGE");
    await bad("limit=0", "INVALID_LIMIT");
  });
});

describe("the insight reader narrows by id, and never widens", () => {
  const insights = async (client: ApiClient, extra: string) => {
    const res = await client.get(
      `/api/manager/worklog/insights?${RANGE}&scope=WEEK${extra}`,
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body as { insights: Record<string, unknown> }).insights;
  };

  test("asking about the page asks about the page", async () => {
    const page = await roster(admin, "limit=1&page=1");
    const id = page.instructors[0]!.instructorId;
    const answered = await insights(admin, `&ids=${id}`);
    expect(Object.keys(answered).every((k) => k === id)).toBe(true);
  });

  test("naming somebody outside the caller's roster narrows, it does not widen", async () => {
    /* The security property, stated as a test: the authorised roster is read
       from the session first and the ids are intersected with it. A manager
       naming an instructor of another university gets nothing back for them —
       not an error that would confirm the id exists. */
    const everyone = await roster(admin, "all=1");
    const mine = await roster(manager, "all=1");
    const minesIds = new Set(mine.instructors.map((r) => r.instructorId));
    const outsider = everyone.instructors.find((r) => !minesIds.has(r.instructorId));
    expect(outsider, "the fixture has no instructor outside this manager's roster").toBeTruthy();

    const answered = await insights(manager, `&ids=${outsider!.instructorId}`);
    expect(answered[outsider!.instructorId]).toBeUndefined();
    expect(Object.keys(answered)).toHaveLength(0);
  });

  test("omitting the ids still answers for the whole authorised roster", async () => {
    /* Which is what the export path needs: everything the viewer may see, in
       one read, rather than a thousand identifiers in a URL. */
    const mine = await roster(manager, "all=1");
    const answered = await insights(manager, "");
    for (const id of Object.keys(answered)) {
      expect(mine.instructors.some((r) => r.instructorId === id)).toBe(true);
    }
  });

  test("too many ids at once is refused", async () => {
    const many = Array.from({ length: 251 }, (_, i) => `id-${i}`).join(",");
    const res = await admin.get(`/api/manager/worklog/insights?${RANGE}&scope=WEEK&ids=${many}`);
    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe("TOO_MANY_IDS");
  });
});
