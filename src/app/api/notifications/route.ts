import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/server/http/route";
import { prisma } from "@/server/db";
import { ApiError } from "@/server/http/errors";
import { supportedNotificationWhere } from "@/server/notifications/supported";

/**
 * Unread notifications.
 *
 * Filters on `readAt IS NULL`, not on `isRead`. The schema documents the
 * unread query as `(userId, readAt, createdAt)` and carries exactly that
 * index — but the code filtered `isRead`, a different column, so the index
 * was never used (lifetime idx_scan = 0) and every badge fetch degenerated
 * into a filter plus a separate sort. Worse, `readAt` was never written by
 * anything, so the column that exists to answer "when was this read" was
 * permanently NULL.
 *
 * `isRead` is kept in sync on write below so the boolean stays truthful for
 * any future reader, but `readAt` is now the column the query and the index
 * agree on.
 */
export const GET = withAuth(async ({ principal }) => {
  /* ── Only what the product still produces ───────────────────────────────
   * Narrowed by type as well as by reader. The stored rows include types whose
   * feature was removed — 41 of the 64 here are `MISSED_CLOSING`, from an
   * exception engine that no longer exists — and a bell full of alerts nobody
   * can act on is a bell people stop opening.
   *
   * The rows are NOT deleted. They are history, and this is a view of the
   * history that is still actionable. See `supported.ts` for how each type was
   * classified: by finding its writer, never by reading its name. */
  const notifications = await prisma.notification.findMany({
    where: { userId: principal.userId, readAt: null, ...supportedNotificationWhere },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ notifications });
});

const PatchInput = z.object({ action: z.literal("MARK_ALL_READ") });

export const PATCH = withAuth(async ({ req, principal }) => {
  // `.catch(() => null)`, matching every other write route: a malformed body
  // must fail zod's 400 rather than reach `.action` on `undefined` and 500.
  const body = PatchInput.safeParse(await req.json().catch(() => null));
  if (!body.success) {
    throw new ApiError(400, "BAD_REQUEST", "Invalid action");
  }

  /* The same narrowing the GET uses. "Mark all read" means the list the reader
     was shown — marking rows they were never given a chance to see would be the
     button quietly reaching past its own label. */
  await prisma.notification.updateMany({
    where: { userId: principal.userId, readAt: null, ...supportedNotificationWhere },
    // Both, deliberately: `readAt` is what the unread query and its index use
    // and records WHEN; `isRead` is kept consistent so the boolean never
    // contradicts the timestamp.
    data: { isRead: true, readAt: new Date() },
  });
  return NextResponse.json({ success: true });
});
