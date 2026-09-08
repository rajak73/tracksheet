import { ApiError } from "@/server/http/errors";
import { assertValidDate } from "@/server/time/schedule-windows";

/**
 * The one place a bulk date range is checked.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 * `/api/manager/worklog` has always capped its range at 62 days, with the
 * constant and the arithmetic written inline. The two endpoints that grew up
 * beside it — `/api/manager/worklog/insights` and `/api/worklog/coverage` —
 * validated the SHAPE of the dates and never their LENGTH.
 *
 * That asymmetry is an amplification path rather than a cosmetic gap. All three
 * answer for the whole authorised roster, so on a large deployment one
 * authenticated request could ask for twelve hundred people across years of
 * dates: the coverage reader walks every date in the range for every person,
 * and the insight reader builds a canonical context over all of them. The
 * endpoint that does the least work was the only one with a limit.
 *
 * So the limit lives here and the routes call it. Three copies of a number is
 * how two of them come to disagree.
 *
 * ── Why the range is rejected rather than trimmed ─────────────────────────
 * Silently narrowing somebody's range answers a question they did not ask, and
 * the answer looks legitimate — a month of data returned for a year's request
 * reads as "that is all there is". A 400 says what happened.
 */

/** `YYYY-MM-DD`, the only shape any of these endpoints accept. */
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A month of a large roster is the widest any of these are meant to serve.
 *
 * Inherited from `/api/manager/worklog`, which has used 62 days since before
 * the other two existed — long enough for the Month view's full grid (a
 * calendar month plus the partial weeks either side) with room to spare, and
 * short enough that the widest legitimate request is still bounded work.
 */
export const MAX_RANGE_DAYS = 62;

/**
 * Whole days from `from` to `to`, inclusive of both ends.
 *
 * ── Timezone safety ───────────────────────────────────────────────────────
 * Both ends are pinned to UTC midnight before subtracting, so this measures a
 * count of CALENDAR DATES and nothing else. That matters because these are
 * date-only strings with no zone of their own: parsing them in local time would
 * make the span shift by a day across a DST boundary, and a 62-day range would
 * be accepted or refused depending on the month it fell in.
 *
 * This is the same arithmetic `/api/manager/worklog` already used; it is moved
 * here rather than reinvented.
 */
export function spanDays(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00.000Z`);
  const b = Date.parse(`${to}T00:00:00.000Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

/**
 * Validates a bulk range and returns it, or throws a 400.
 *
 * Checks in the order a reader would: is it a date at all, is it a real date on
 * the calendar, do the two ends run forwards, and is it short enough to serve.
 */
export function assertBulkRange(from: string, to: string): { from: string; to: string } {
  /* `INVALID_PERIOD` and `INVALID_DATE` are the codes this product already
     answers a bad range with, in a dozen other places. A new code invented here
     would make the same mistake read differently depending on which endpoint
     the client happened to call. */
  if (!DAY.test(from) || !DAY.test(to)) {
    throw new ApiError(400, "INVALID_PERIOD", "Provide `from` and `to` as YYYY-MM-DD.");
  }
  if (from > to) {
    throw new ApiError(400, "INVALID_PERIOD", "`from` must not be after `to`.");
  }

  /* Shape is not a calendar: `2026-02-31` matches the pattern above. */
  assertValidDate(from);
  assertValidDate(to);

  const span = spanDays(from, to);
  if (span > MAX_RANGE_DAYS) {
    throw new ApiError(
      400,
      "PERIOD_TOO_LONG",
      `Ask for at most ${MAX_RANGE_DAYS} days at a time.`,
    );
  }

  return { from, to };
}
