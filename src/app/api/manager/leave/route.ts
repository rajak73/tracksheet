import { NextResponse } from "next/server";
import { prisma } from "@/server/db";
import { withAuth } from "@/server/http/route";
import { instructorWhere, narrowManager } from "@/server/auth/scope";
import { ApiError } from "@/server/http/errors";

/**
 * Leave across a roster, in one request.
 *
 * ── Why this exists when a per-instructor route already does ──────────────
 * `/api/instructors/[id]/leave` answers for ONE person, which is what an
 * instructor's own screen needs. A manager deciding requests needs the other
 * question — "who on my roster is waiting on me" — and asking the per-person
 * route once per instructor is a query per row for an answer that is one query.
 *
 * ── The roster is the session's, never the caller's ───────────────────────
 * Read exactly as `/api/manager/worklog/insights` reads it: `narrowManager`
 * pins a manager to their own people from the SESSION, and a global scope
 * widens to the network. There is no parameter here that could widen it — the
 * only thing a caller may send is which statuses they want.
 */

const STATUSES = new Set(["PENDING", "APPROVED", "REJECTED"]);

/** Enough to show a queue without becoming an unbounded scan of leave history. */
const MAX_ROWS = 200;

export const GET = withAuth(
  async ({ scope, req }) => {
    const asked = (req.nextUrl.searchParams.get("status") ?? "PENDING")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    if (asked.some((s) => !STATUSES.has(s))) {
      throw new ApiError(400, "BAD_STATUS", "`status` must be PENDING, APPROVED or REJECTED.");
    }

    /* Inactive people are excluded for the same reason the insight route
       excludes them: a deactivated account has no pending work anybody can act
       on, and their history stays reachable from their own page. */
    const roster = await prisma.instructor.findMany({
      where:
        scope.kind === "global"
          ? { ...instructorWhere(scope), user: { isActive: true } }
          : { ...instructorWhere(scope), ...narrowManager(scope, null), user: { isActive: true } },
      select: { id: true },
    });
    if (roster.length === 0) return NextResponse.json({ leaveRequests: [] });

    const rows = await prisma.leaveRequest.findMany({
      where: {
        instructorId: { in: roster.map((r) => r.id) },
        status: { in: asked as ("PENDING" | "APPROVED" | "REJECTED")[] },
      },
      orderBy: [{ status: "asc" }, { startDate: "asc" }],
      take: MAX_ROWS,
      select: {
        id: true,
        instructorId: true,
        startDate: true,
        endDate: true,
        status: true,
        reason: true,
        createdAt: true,
        instructor: {
          select: {
            employeeCode: true,
            user: { select: { name: true, avatarUrl: true } },
          },
        },
      },
    });

    return NextResponse.json({
      leaveRequests: rows.map((r) => ({
        id: r.id,
        instructorId: r.instructorId,
        name: r.instructor.user.name,
        avatarUrl: r.instructor.user.avatarUrl,
        employeeCode: r.instructor.employeeCode,
        /* Dates as calendar days, not instants: the column is `@db.Date` and
           every screen reads it as the day it names. */
        startDate: r.startDate.toISOString().slice(0, 10),
        endDate: r.endDate.toISOString().slice(0, 10),
        status: r.status,
        reason: r.reason,
        requestedAt: r.createdAt.toISOString(),
      })),
    });
  },
  { roles: ["MANAGER", "ADMIN"] },
);
