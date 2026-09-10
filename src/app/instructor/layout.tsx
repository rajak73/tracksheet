import { redirect } from "next/navigation";
import { getPrincipal } from "@/server/auth/session";
import { prisma } from "@/server/db";
import { AppShell } from "@/app/_components/AppShell";
import { TimeZoneProvider } from "@/app/_lib/zone";

/**
 * Server-side role guard for the entire /instructor tree. This runs before any
 * page renders; the API layer enforces the same boundary independently, so a
 * route guard is never the only thing standing between a role and another's
 * data.
 *
 * Every role shares one shell. The instructor tree used to have its own —
 * a top bar and no rail, on the reasoning that a person logging an hour of work
 * should not first choose between eight destinations. That reasoning survives
 * in the nav itself, which is three items long; what it no longer justifies is
 * a second chrome, because two shells is two of everything to keep in step.
 */
export default async function INSTRUCTORLayout({ children }: { children: React.ReactNode }) {
  const principal = await getPrincipal();

  if (!principal || principal.role !== "INSTRUCTOR") {
    redirect("/login");
  }

  /* Resolved here, once, because this component already holds the principal —
   * so every screen below can say what day it is where the WORK happens
   * without a request of its own. See `TimeZoneProvider`. */
  const university = principal.universityId
    ? await prisma.university.findUnique({
        where: { id: principal.universityId },
        select: { name: true, timezone: true },
      })
    : null;

  return (
    <TimeZoneProvider timeZone={university?.timezone ?? null}>
      <AppShell
      role="INSTRUCTOR"
      userName={principal.name}
      universityName={university?.name ?? null}
    >
        {children}
      </AppShell>
    </TimeZoneProvider>
  );
}
