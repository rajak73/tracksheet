import { describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";
import { assertBulkRange, spanDays, MAX_RANGE_DAYS } from "@/server/http/date-range";
import { ApiError } from "@/server/http/errors";

/**
 * The one bulk-range rule, and the three endpoints that must all obey it.
 *
 * ── Why this file exists ──────────────────────────────────────────────────
 * `/api/manager/worklog` capped its range at 62 days from the beginning. The
 * two endpoints that grew up beside it — the roster insight reader and the
 * coverage reader — checked that the dates were SHAPED like dates and never
 * that there were few enough of them. All three answer for a whole authorised
 * roster, and the two without a cap do the MORE expensive work: coverage walks
 * every date in the range for every person, and the insight reader builds a
 * canonical context over all of them.
 *
 * So the interesting assertions here are not that a long range is refused. They
 * are that the same long range is refused by all three, with the same code, at
 * the same boundary — the failure this guards against is one endpoint quietly
 * keeping its own copy of the number.
 */

const err = (fn: () => unknown): ApiError => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ApiError) return e;
    throw e;
  }
  throw new Error("expected the range to be refused, and it was accepted");
};

describe("how long a range is", () => {
  test("a single day is one day, not zero", () => {
    /* Both ends are inclusive: asking for Monday to Monday asks about Monday.
       An exclusive reading would make the Day view a zero-day request. */
    expect(spanDays("2026-09-07", "2026-09-07")).toBe(1);
  });

  test("a week is seven days", () => {
    expect(spanDays("2026-09-07", "2026-09-13")).toBe(7);
  });

  test("a calendar month is its own length", () => {
    expect(spanDays("2026-09-01", "2026-09-30")).toBe(30);
    expect(spanDays("2026-08-01", "2026-08-31")).toBe(31);
    expect(spanDays("2026-02-01", "2026-02-28")).toBe(28);
    /* 2028 is a leap year; February has the extra date and the count says so. */
    expect(spanDays("2028-02-01", "2028-02-29")).toBe(29);
  });

  test("a year boundary is not a special case", () => {
    expect(spanDays("2026-12-31", "2027-01-01")).toBe(2);
  });
});

describe("the count is calendar dates, whatever zone the server runs in", () => {
  /* These are date-only strings with no zone of their own. Parsing them in the
     server's local time makes the span drift by the offset, and a range that
     crosses a daylight-saving boundary comes out an hour short — which is how a
     62-day request starts being accepted or refused depending on the month it
     falls in, and on which machine is answering.

     The zones below are the two that break naive arithmetic: one with a DST
     transition inside the range, one at a half-hour offset from UTC. */
  const withTZ = (tz: string, fn: () => void) => {
    const before = process.env.TZ;
    process.env.TZ = tz;
    try {
      fn();
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  };

  test("across a spring-forward transition", () => {
    withTZ("America/New_York", () => {
      /* 2026-03-08 is the US spring-forward date: that local day is 23 hours. */
      expect(spanDays("2026-03-07", "2026-03-09")).toBe(3);
      expect(spanDays("2026-01-31", "2026-04-02")).toBe(MAX_RANGE_DAYS);
    });
  });

  test("across an autumn fall-back transition", () => {
    withTZ("America/New_York", () => {
      /* 2026-11-01 is 25 hours long locally. */
      expect(spanDays("2026-10-31", "2026-11-02")).toBe(3);
    });
  });

  test("at a half-hour offset with no transition at all", () => {
    withTZ("Asia/Kolkata", () => {
      expect(spanDays("2026-09-07", "2026-09-07")).toBe(1);
      expect(spanDays("2026-07-01", "2026-08-31")).toBe(62);
    });
  });
});

describe("what the shared validator accepts and refuses", () => {
  test("one day, a week and a month all pass", () => {
    expect(assertBulkRange("2026-09-07", "2026-09-07")).toEqual({
      from: "2026-09-07",
      to: "2026-09-07",
    });
    expect(assertBulkRange("2026-09-07", "2026-09-13").to).toBe("2026-09-13");
    expect(assertBulkRange("2026-09-01", "2026-09-30").to).toBe("2026-09-30");
  });

  test("the boundary itself is allowed, and one more is not", () => {
    /* 62 days is the widest the Month view can need: a calendar month plus the
       partial weeks either side. The boundary is inclusive, so the widest
       legitimate request is served rather than refused by one day. */
    const to = "2026-08-31";
    const from = "2026-07-01";
    expect(spanDays(from, to)).toBe(MAX_RANGE_DAYS);
    expect(() => assertBulkRange(from, to)).not.toThrow();

    const oneMore = "2026-06-30";
    expect(spanDays(oneMore, to)).toBe(MAX_RANGE_DAYS + 1);
    expect(err(() => assertBulkRange(oneMore, to)).code).toBe("PERIOD_TOO_LONG");
  });

  test("a range that runs backwards is refused rather than reordered", () => {
    /* Swapping the ends would answer a question nobody asked, and the answer
       would look legitimate. */
    const e = err(() => assertBulkRange("2026-09-13", "2026-09-07"));
    expect(e.status).toBe(400);
    expect(e.code).toBe("INVALID_PERIOD");
  });

  test("a date that is not on the calendar is refused", () => {
    /* Shape is not a calendar. `2026-02-31` matches the pattern; `Date.parse`
       then gives NaN, every comparison against NaN is false, and the length cap
       is skipped entirely — which is how an unbounded range used to get in. */
    expect(err(() => assertBulkRange("2026-02-31", "2026-03-01")).code).toBe("INVALID_DATE");
    expect(err(() => assertBulkRange("2026-01-01", "2026-13-01")).code).toBe("INVALID_DATE");
  });

  test("a missing or misshapen date is refused", () => {
    expect(err(() => assertBulkRange("", "")).code).toBe("INVALID_PERIOD");
    expect(err(() => assertBulkRange("2026-9-7", "2026-09-13")).code).toBe("INVALID_PERIOD");
    expect(err(() => assertBulkRange("07/09/2026", "13/09/2026")).code).toBe("INVALID_PERIOD");
  });
});

describe("every bulk endpoint obeys the same limit", () => {
  /* One authenticated request should not be able to ask for years of dates for
     a whole roster. Before this, only the first of the three said so. */
  const long = { from: "2026-01-01", to: "2026-12-31" };
  const withinLimit = { from: "2026-07-01", to: "2026-08-31" };

  /* The insights reader also needs a scope. It is sent on every call below,
     including the ones expected to fail, so that a 400 can only be about the
     range — an endpoint refusing a year because the scope was missing would
     pass this file while leaving the hole it exists to close. */
  const endpoints = [
    "/api/manager/worklog",
    "/api/manager/worklog/insights?scope=MONTH",
    "/api/worklog/coverage",
  ] as const;

  const url = (path: string, from: string, to: string) =>
    `${path}${path.includes("?") ? "&" : "?"}from=${from}&to=${to}`;

  test("a year is refused by all of them, with the same code", async () => {
    const manager = new ApiClient("range-manager");
    await manager.login(ACCOUNTS.managerNorth);

    for (const path of endpoints) {
      const res = await manager.get(url(path, long.from, long.to));
      expect(res.status, `${path} should refuse a year`).toBe(400);
      expect((res.body as { error: { code: string } }).error.code, path).toBe("PERIOD_TOO_LONG");
    }
  });

  test("and the widest legitimate range is still served by all of them", async () => {
    const manager = new ApiClient("range-manager-ok");
    await manager.login(ACCOUNTS.managerNorth);

    for (const path of endpoints) {
      const res = await manager.get(url(path, withinLimit.from, withinLimit.to));
      expect(res.status, `${path} should serve 62 days`).toBe(200);
    }
  });

  test("a backwards range is refused by all of them", async () => {
    const manager = new ApiClient("range-manager-reversed");
    await manager.login(ACCOUNTS.managerNorth);

    for (const path of endpoints) {
      const res = await manager.get(url(path, "2026-09-13", "2026-09-07"));
      expect(res.status, `${path} should refuse a backwards range`).toBe(400);
    }
  });

  test("an instructor asking about their own coverage is bounded too", async () => {
    /* Coverage is the one of the three an instructor may call for themselves.
       The limit is a property of the range, not of the role. */
    const instructor = new ApiClient("range-instructor");
    await instructor.login(ACCOUNTS.instructorNorth1);
    const res = await instructor.get(
      `/api/worklog/coverage?from=${long.from}&to=${long.to}`,
    );
    expect(res.status).toBe(400);
    expect((res.body as { error: { code: string } }).error.code).toBe("PERIOD_TOO_LONG");
  });
});
