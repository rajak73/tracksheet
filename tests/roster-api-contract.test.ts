import { beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * The shape `/api/manager/worklog` promises, stated as assertions.
 *
 * ── Why a contract file, separate from the pagination behaviour file ──────
 * `roster-pagination` proves the endpoint COUNTS and FILTERS correctly. This
 * one proves it cannot be MISREAD: that a caller receiving page one is told, in
 * the response itself, that there is more — and that the explicit full-result
 * mode is bounded by exactly the same authorisation and range rules as the
 * paginated one.
 *
 * That distinction matters because this endpoint used to return the entire
 * authorised roster and now does not. Every consumer inside this repository was
 * updated, and none could be found outside it, but "none could be found" is not
 * "none exists". A client that reads `instructors` and ignores everything else
 * gets fifty people where it used to get twelve hundred, and nothing about the
 * array itself says so. The fields below are what make that discoverable, so
 * they are asserted rather than assumed.
 */

const FROM = "2026-08-24";
const TO = "2026-08-30";
const RANGE = `from=${FROM}&to=${TO}`;

let admin: ApiClient;
let manager: ApiClient;

beforeAll(async () => {
  admin = new ApiClient("contract-admin");
  await admin.login(ACCOUNTS.admin);
  manager = new ApiClient("contract-manager");
  await manager.login(ACCOUNTS.managerNorth);
});

const get = async (query: string, client?: ApiClient) => {
  const res = await (client ?? admin).get(`/api/manager/worklog?${RANGE}&${query}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as {
    instructors: Array<{ instructorId: string }>;
    page: number;
    limit: number;
    total: number;
    rosterTotal: number;
    hasMore: boolean;
    summary: { instructors: number };
    coverage: Record<string, unknown>;
    coverageTally: Record<string, number>;
  };
};

describe("a default request is paginated, and says so", () => {
  test("the page carries every field needed to know it is a page", async () => {
    /* The project's established pagination shape — the same four sibling fields
       `/api/instructors` and the other paginated lists use, beside the array
       they already returned. A client cannot mistake page one for the whole
       roster without ignoring all of them. */
    const body = await get("");
    for (const field of ["page", "limit", "total", "hasMore"]) {
      expect(body, `a paginated response must expose ${field}`).toHaveProperty(field);
    }
    expect(typeof body.page).toBe("number");
    expect(typeof body.limit).toBe("number");
    expect(typeof body.total).toBe("number");
    expect(typeof body.hasMore).toBe("boolean");

    /* And `rosterTotal`, which is what the count is OF — the authorised roster
       before any narrowing. `total` alone cannot tell you what it is a subset
       of, which is the whole reason both exist. */
    expect(typeof body.rosterTotal).toBe("number");
    expect(body.rosterTotal).toBeGreaterThanOrEqual(body.total);
  });

  test("the default page size is the project's default, not unlimited", async () => {
    const body = await get("");
    expect(body.limit).toBe(50);
    expect(body.page).toBe(1);
  });

  test("`hasMore` is what says there is more, not a client-computed guess", async () => {
    const body = await get("limit=1");
    expect(body.instructors.length).toBeLessThanOrEqual(1);
    expect(body.hasMore).toBe(body.total > 1);
  });

  test("an explicit page and limit is deterministic", async () => {
    /* Same request, same rows, in the same order — twice. A page that reshuffles
       between requests silently drops and duplicates people as somebody pages. */
    const first = await get("limit=2&page=1&sort=name");
    const again = await get("limit=2&page=1&sort=name");
    expect(again.instructors.map((r) => r.instructorId)).toEqual(
      first.instructors.map((r) => r.instructorId),
    );

    const second = await get("limit=2&page=2&sort=name");
    for (const row of second.instructors) {
      expect(first.instructors.some((r) => r.instructorId === row.instructorId)).toBe(false);
    }
  });

  test("an oversized limit is clamped, never honoured verbatim", async () => {
    /* Otherwise `limit=100000` is a way to ask for the whole roster without
       saying `all=1`, and the cap stops being a cap. */
    const body = await get("limit=5000");
    expect(body.limit).toBe(200);
  });
});

describe("all=1 is the supported full-result mode, and is bounded", () => {
  test("it returns the complete matching set and says it is complete", async () => {
    const paged = await get("limit=1");
    const every = await get("all=1");
    expect(every.instructors).toHaveLength(every.total);
    expect(every.total).toBe(paged.total);
    expect(every.hasMore).toBe(false);
  });

  test("it is still narrowed by search", async () => {
    /* `all=1` means "every row that MATCHED", not "every row". A full-result
       mode that ignored the filters would be a way to read past them. */
    const every = await get("all=1");
    const someone = every.instructors[0]!.instructorId;
    const narrowed = await get(`all=1&instructorId=${someone}`);
    expect(narrowed.total).toBe(1);
    expect(narrowed.instructors[0]!.instructorId).toBe(someone);
  });

  test("it is still bounded by the caller's authorised roster", async () => {
    /* A manager asking for everything gets everything THEY may see, which is
       fewer people than an admin asking the same question. */
    const asAdmin = await get("all=1");
    const asManager = await get("all=1", manager);
    expect(asManager.rosterTotal).toBeLessThan(asAdmin.rosterTotal);

    const mine = new Set(asManager.instructors.map((r) => r.instructorId));
    const theirs = asAdmin.instructors.filter((r) => !mine.has(r.instructorId));
    expect(theirs.length, "an admin sees people this manager does not").toBeGreaterThan(0);
  });

  test("it cannot be used to widen to somebody else's instructor", async () => {
    const asAdmin = await get("all=1");
    const asManager = await get("all=1", manager);
    const mine = new Set(asManager.instructors.map((r) => r.instructorId));
    const outsider = asAdmin.instructors.find((r) => !mine.has(r.instructorId))!;

    /* Naming them narrows to nothing rather than widening to them. */
    const attempt = await get(`all=1&instructorId=${outsider.instructorId}`, manager);
    expect(attempt.total).toBe(0);
    expect(attempt.instructors).toHaveLength(0);
  });

  test("it does NOT bypass the 62-day range cap", async () => {
    /* The full-result mode is the most expensive path this endpoint has. If it
       were also the one that skipped the length check, one request could ask
       for years of dates for every person the caller may see. */
    const res = await admin.get("/api/manager/worklog?from=2026-01-01&to=2026-12-31&all=1");
    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe("PERIOD_TOO_LONG");
  });

  test("and the range is refused before any roster work is done", async () => {
    /* Cheap to assert and worth asserting: the validator runs at the top of the
       handler, so an abusive range costs a string comparison rather than an
       engine pass over the whole network. */
    const started = Date.now();
    const res = await admin.get("/api/manager/worklog?from=2020-01-01&to=2026-12-31&all=1");
    expect(res.status).toBe(400);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe("what the counts mean", () => {
  test("the summary counts the whole matching set, not the page", async () => {
    const page = await get("limit=1");
    const every = await get("all=1");
    expect(page.summary).toEqual(every.summary);
    expect(page.summary.instructors).toBe(page.total);
  });

  test("coverage arrives for the page's rows; the tally is for everyone", async () => {
    const page = await get("limit=1");
    expect(Object.keys(page.coverage)).toHaveLength(page.instructors.length);

    const tallied = Object.values(page.coverageTally).reduce((n, v) => n + v, 0);
    expect(tallied).toBe(page.total);
  });
});
