import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db";
import { assertCanManageInstructor } from "@/server/auth/scope";
import { withAuth } from "@/server/http/route";
import { ApiError } from "@/server/http/errors";
import { logAudit } from "@/server/audit/logger";
import { workDateFor } from "@/server/time/workday";
import { recomputeDay } from "@/server/analytics/rollup";

/* ── Resolving a request somebody made ──────────────────────────────────────
 *
 * The instructor's own screen could already CREATE a request, and a manager
 * could already create one that was born approved. What no route could do was
 * resolve a PENDING row — so an instructor's request sat there for ever, and
 * because only APPROVED leave leaves the expected-days calculation, the day
 * they had asked off went on being counted as a worklog they owed.
 *
 * This is the missing half of a workflow that already existed, not a new one:
 * the same authorisation the rest of this file uses, the same statuses the enum
 * already defines, and the same recompute the revoke path already performs.
 */
const Decision = z.object({ status: z.enum(["APPROVED", "REJECTED"]) });

export const PATCH = withAuth<{ id: string; leaveId: string }>(
  async ({ params, scope, req, principal }) => {
    const input = Decision.safeParse(await req.json().catch(() => null));
    if (!input.success) {
      throw new ApiError(400, "BAD_REQUEST", "Decide either APPROVED or REJECTED.");
    }

    const instructor = await prisma.instructor.findUnique({
      where: { id: params.id },
      select: {
        id: true,
        universityId: true,
        managerId: true,
        university: { select: { primaryManagerId: true } },
      },
    });
    if (!instructor) throw new ApiError(404, "NOT_FOUND", "Instructor not found");
    /* Manage, not read — the same line the revoke below draws. Approving leave
       moves an instructor's capacity, and therefore their manager's figures; a
       manager may do that to their own roster and to nobody else's. */
    assertCanManageInstructor(scope, instructor, instructor.university.primaryManagerId);

    /* Scoped by instructorId in the predicate, so a leave id belonging to
       somebody else is unreachable even by guessing it. */
    const leave = await prisma.leaveRequest.findFirst({
      where: { id: params.leaveId, instructorId: instructor.id },
      select: { id: true, status: true, startDate: true, endDate: true },
    });
    if (!leave) throw new ApiError(404, "NOT_FOUND", "Leave request not found");

    /* ── Already decided ──────────────────────────────────────────────────
     * Refused rather than silently re-applied. Two managers with the page open
     * would otherwise both "succeed", the second overwriting the first, and
     * neither would ever know a decision had been reversed. The status is
     * returned so the caller can show what actually happened. */
    if (leave.status !== "PENDING") {
      throw new ApiError(
        409,
        "ALREADY_DECIDED",
        `This request was already ${leave.status.toLowerCase()}.`,
      );
    }

    /* Conditioned on PENDING in the WRITE as well as the read above: two
       requests racing past the check land here, and only the predicate stops
       the second from overwriting the first. */
    const changed = await prisma.leaveRequest.updateMany({
      where: { id: leave.id, instructorId: instructor.id, status: "PENDING" },
      data: { status: input.data.status },
    });
    if (changed.count === 0) {
      throw new ApiError(409, "ALREADY_DECIDED", "This request was already decided.");
    }

    await logAudit(principal, scope, {
      action: input.data.status === "APPROVED" ? "LEAVE_APPROVED" : "LEAVE_REJECTED",
      entityType: "LeaveRequest",
      entityId: leave.id,
      universityId: instructor.universityId,
      metadata: { instructorId: instructor.id, status: input.data.status },
    });

    /* Approving REMOVES those days from capacity, so the stored metrics for
       them are now wrong. The scheduler only recomputes a short trailing
       window, so a request approved for anything older would stay wrong for
       ever — the same reason the revoke below recomputes. A rejection changes
       nothing, and recomputing after one would be work with no result.
       Coverage is unaffected either way: it reads the leave rows live. */
    if (input.data.status === "APPROVED") {
      await recomputeDay(
        instructor.universityId,
        workDateFor(leave.startDate, "UTC"),
        workDateFor(leave.endDate, "UTC"),
      );
    }

    return NextResponse.json({ leave: { id: leave.id, status: input.data.status } });
  },
  { roles: ["ADMIN", "MANAGER"] },
);

/**
 * Revokes a leave request.
 *
 * Management-only for the same reason approval is: removing approved leave puts
 * the day back into available capacity, which changes the instructor's
 * utilisation denominator. The instructor whose leave it is must not be able to
 * do that to their own figures in either direction.
 */
export const DELETE = withAuth<{ id: string; leaveId: string }>(
  async ({ params, scope, principal }) => {
    const instructor = await prisma.instructor.findUnique({
      where: { id: params.id },
      select: {
      id: true,
      universityId: true,
      managerId: true,
      university: { select: { primaryManagerId: true } },
    },
    });
    if (!instructor) throw new ApiError(404, "NOT_FOUND", "Instructor not found");
    /* Manage, not read. Revoking somebody's leave changes their capacity — and
       therefore their manager's figures — so this is a write on that manager's
       roster, not a read of the tenant. */
    assertCanManageInstructor(scope, instructor, instructor.university.primaryManagerId);

    /* Read before deleting, because the days it covered have to be
     * re-summarised afterwards and the row is the only place they are recorded.
     * Scoped by instructorId in the predicate for the same reason the delete is:
     * a leave id belonging to another instructor must not be reachable even by
     * guessing it. */
    const leave = await prisma.leaveRequest.findFirst({
      where: { id: params.leaveId, instructorId: instructor.id },
      select: { startDate: true, endDate: true, status: true },
    });
    if (!leave) throw new ApiError(404, "NOT_FOUND", "Leave request not found");

    const result = await prisma.leaveRequest.deleteMany({
      where: { id: params.leaveId, instructorId: instructor.id },
    });
    if (result.count === 0) throw new ApiError(404, "NOT_FOUND", "Leave request not found");

    await logAudit(principal, scope, {
      action: "LEAVE_REVOKED",
      entityType: "LeaveRequest",
      entityId: params.leaveId,
      universityId: instructor.universityId,
      metadata: { instructorId: instructor.id },
    });

    /* APPROVED leave removes days from capacity, so revoking it puts them back
     * — and the stored metrics for those days are now wrong. The scheduler only
     * recomputes a short trailing window, so leave revoked on anything older
     * than that would have stayed wrong forever. See `recomputeDay`. */
    if (leave.status === "APPROVED") {
      await recomputeDay(
        instructor.universityId,
        workDateFor(leave.startDate, "UTC"),
        workDateFor(leave.endDate, "UTC"),
      );
    }

    return NextResponse.json({ ok: true });
  },
  { roles: ["ADMIN", "MANAGER"] },
);
