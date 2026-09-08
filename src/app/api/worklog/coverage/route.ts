import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { withAuth } from "@/server/http/route";
import { instructorWhere, narrowManager } from "@/server/auth/scope";
import { assertBulkRange } from "@/server/http/date-range";
import { readWorklogCoverage } from "@/server/worklog/coverage";

/**
 * Worklog coverage for a period: expected days against filed days.
 *
 * ── One endpoint, because there is one calculation ────────────────────────
 * An instructor asking about themselves and a manager asking about a roster get
 * the same numbers from the same function. There is no manager coverage and no
 * admin coverage — the role decides WHO can be asked about, never what the
 * answer is, which is the same split the canonical insight readers use.
 *
 * The roster comes from the SESSION. `narrowManager` pins a manager to their
 * own people; a global scope widens to the network; an instructor is pinned to
 * themselves. There is no id a caller can send to widen any of that.
 *
 * ── Deterministic, and free ───────────────────────────────────────────────
 * Nothing here calls a model on any path, and nothing reads `DayExtraction` or
 * `AiInsightCache`. Coverage is arithmetic over the record and the calendar.
 */


export const GET = withAuth(async ({ scope, req }) => {
  const sp = req.nextUrl.searchParams;
  const from = sp.get("from") ?? "";
  const to = sp.get("to") ?? "";

  /* Shape, calendar validity AND length, from the one place that decides it.
     This endpoint answers for the whole authorised roster, so an unbounded
     range here is a request that walks every date for every person. */
  assertBulkRange(from, to);

  /* One query for the roster, whoever is asking. An instructor's own scope
     resolves to themselves through `instructorWhere`, so the self case is the
     roster case with one row rather than a second code path. */
  const roster = await prisma.instructor.findMany({
    where:
      scope.kind === "global"
        ? { ...instructorWhere(scope), user: { isActive: true } }
        : { ...instructorWhere(scope), ...narrowManager(scope, null), user: { isActive: true } },
    select: { id: true },
  });

  const instructorIds = roster.map((r) => r.id);
  if (instructorIds.length === 0) return NextResponse.json({ coverage: {} });

  const read = await readWorklogCoverage({
    instructorIds,
    periodStart: from,
    periodEnd: to,
  });

  const coverage: Record<string, unknown> = {};
  for (const [instructorId, value] of read) coverage[instructorId] = value;

  return NextResponse.json({ coverage });
});
