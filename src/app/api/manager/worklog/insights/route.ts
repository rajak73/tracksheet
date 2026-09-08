import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { withAuth } from "@/server/http/route";
import { ApiError } from "@/server/http/errors";
import { instructorWhere, narrowManager } from "@/server/auth/scope";
import { assertBulkRange } from "@/server/http/date-range";
import { readCanonicalDays, readCanonicalPeriods } from "@/server/insights/canonical";

/**
 * Every insight a roster already has, in one request.
 *
 * ── The bug this exists to fix ────────────────────────────────────────────
 * A manager's sheet passed `canGenerate={false}` to the insight cell, and the
 * cell's mount effect returns early on that flag — so it never fetched at all
 * and every row fell through to the "Pending" fallback. "Pending" was not a
 * generation state; it was the UI saying nobody had asked.
 *
 * ── The same read the instructor's own page does ──────────────────────────
 * `readCanonicalDays` / `readCanonicalPeriods` are what `serveDayInsight` reads
 * through too, so there is one place that decides whether a stored row is the
 * current answer. The first version of this endpoint re-derived that itself and
 * was a second implementation of the same rule — two places to disagree about
 * whether a day is stale, which is how a roster ends up contradicting the page
 * it links to.
 *
 * ── Read-only, and bulk ───────────────────────────────────────────────────
 * Nothing here calls a model, on any path. A roster of twelve hundred people
 * cannot start twelve hundred generations because somebody opened a page, and
 * it does not cost twelve hundred queries either: the roster, the worklog rows
 * and the stored insights are three queries however many people are shown.
 *
 * Authorisation happens before the read and never changes the answer. A missing
 * or stale row is PENDING until somebody permitted to generate it opens the
 * period; a period nobody filed is EMPTY, which is a different thing and says
 * so.
 */

const SCOPES = new Set(["DAY", "WEEK", "MONTH"]);

/**
 * The most people one request may name.
 *
 * Comfortably above the largest page the roster sheet draws, and far below the
 * length at which a URL starts being truncated by something in the middle. A
 * caller wanting more than that omits `ids` and gets the whole roster.
 */
const MAX_IDS = 250;

export const GET = withAuth(async ({ scope, req }) => {
  const sp = req.nextUrl.searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";
  const scopeType = (sp.get("scope") ?? "").toUpperCase();

  /* Shape, calendar validity AND length, from the one place that decides it.
     This endpoint answers for the whole authorised roster, so an unbounded
     range here is a request that walks every date for every person. */
  assertBulkRange(from, to);
  if (!SCOPES.has(scopeType)) {
    throw new ApiError(400, "BAD_SCOPE", "`scope` must be DAY, WEEK or MONTH.");
  }

  /* The roster from the SESSION, exactly as `/api/manager/worklog` reads it:
     `narrowManager` pins a manager to their own people and refuses any other,
     and a global scope widens to the network. There is no id a caller could
     send to widen it. */
  const roster = await prisma.instructor.findMany({
    where:
      scope.kind === "global"
        ? { ...instructorWhere(scope), user: { isActive: true } }
        : { ...instructorWhere(scope), ...narrowManager(scope, null), user: { isActive: true } },
    select: { id: true },
  });

  /* ── Asking for the people on screen, and only them ──────────────────────
   *
   * The roster sheet pages: it shows fifty people out of an administrator's
   * thousand, and reading a thousand periods to render fifty cells is work
   * nobody asked for. So the caller may name the ids it is about to draw.
   *
   * ── The ids are a NARROWING, never a widening ────────────────────────────
   * The authorised roster is read first, from the session, exactly as it was
   * before this parameter existed. What the caller sends is then INTERSECTED
   * with it. An id belonging to somebody else's roster is not refused with an
   * error that would confirm the id exists — it simply is not in the answer,
   * which is the same thing that happens to an id that never existed.
   *
   * Omitting the parameter still answers for the whole authorised roster, which
   * is what the export path wants: everything the viewer may see, in one read,
   * rather than a thousand ids in a URL. */
  const authorised = new Set(roster.map((r) => r.id));
  const asked = (sp.get("ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);

  if (asked.length > MAX_IDS) {
    throw new ApiError(
      400,
      "TOO_MANY_IDS",
      `Ask about at most ${MAX_IDS} people at a time, or omit \`ids\` for the whole roster.`,
    );
  }

  const instructorIds =
    asked.length > 0 ? asked.filter((id) => authorised.has(id)) : [...authorised];

  if (instructorIds.length === 0) return NextResponse.json({ insights: {} });

  const read =
    scopeType === "DAY"
      ? await readCanonicalDays({ instructorIds, date: from })
      : await readCanonicalPeriods({
          instructorIds,
          scopeType: scopeType as "WEEK" | "MONTH",
          periodStart: from,
          periodEnd: to,
        });

  /* Shaped for the cell, which reads a period's items one level down — the same
     shape `/api/instructors/[id]/insight` answers with, so the sheet and the
     page hand the component identical data. */
  const insights: Record<string, unknown> = {};
  for (const [instructorId, value] of read) {
    insights[instructorId] =
      scopeType === "DAY" ? value : { status: value.status, insight: value, generated_at: value.generated_at };
  }

  return NextResponse.json({ insights });
});
