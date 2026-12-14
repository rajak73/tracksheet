import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";
import { envNumber } from "@/server/env";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient | undefined;
};

/**
 * How long a query may wait for a free connection before giving up.
 *
 * ── Why this is set at all ────────────────────────────────────────────────
 * node-postgres defaults to no acquisition timeout, which means a query that
 * arrives when every connection is busy waits — not for a while, but for as
 * long as the pool stays busy. Measured directly against this configuration: a
 * waiter with no timeout acquired only when capacity was released, 3,007ms
 * later, and would have waited indefinitely had it not been.
 *
 * That is the wrong failure. A request that hangs holds a socket, a Node
 * handle and a person's attention, gives the platform's own health checks
 * nothing to act on, and turns a brief burst into a queue that outlives it. A
 * request that fails after ten seconds is visible in the logs, visible to the
 * caller, and lets the next one through.
 *
 * ── Why ten seconds, and not one ──────────────────────────────────────────
 * Short waits are normal and must not be broken. The same probe confirmed a
 * bounded timeout only cuts off waits LONGER than the bound: with a five-second
 * timeout and capacity freed after one, the query acquired normally at 1,002ms.
 * Ten seconds sits well above ordinary contention on a ten-connection pool and
 * well below the point where anybody is still waiting for the answer. It is
 * also the same order as the `maxWait` the rollup batches already state, so the
 * two do not disagree about how long waiting is reasonable.
 *
 * The pool `max` is deliberately NOT raised alongside this. See DEPLOYMENT.md:
 * ten connections is sized for one instance on this database plan, and raising
 * it would move a queue from the application into the database rather than
 * removing it. One variable at a time.
 */
const CONNECTION_TIMEOUT_MS = envNumber("DB_CONNECTION_TIMEOUT_MS");

function createClient() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is not set");
  }
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString,
      connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    }),
  });
}

export const prisma = globalForPrisma.prisma ?? createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
