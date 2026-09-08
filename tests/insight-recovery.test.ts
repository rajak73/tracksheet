import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@/server/db";
import { runInsightReconciliation } from "@/server/jobs/insight-reconciler";
import { summariseDay, toSummaryDay, type DayRow } from "@/server/insights/serve-day";
import {
  buildCanonicalContext,
  canonicalJson,
  contextHash,
  modelId,
  PROMPT_VERSION_EXTRACT,
} from "@/server/insights/context";
import { toDateOnly } from "@/server/time/workday";
import type { ProviderCall } from "@/server/insights/worklog-summary";
import { seedDayRow } from "./helpers/worklog";
import { ACCOUNTS } from "./helpers/client";

/**
 * A worklog can always be read again, even if nothing remembered to ask.
 *
 * ── The gap these protect ─────────────────────────────────────────────────
 * An insight is refreshed by `after()`, scheduled once the save has been
 * answered. That callback lives in the process that served the request, so a
 * deploy, a crash or a scale-down between the commit and the callback loses it
 * — silently, because a day with no reading looks exactly like a day whose
 * reading has not arrived yet.
 *
 * The reconciler is the answer, and these are its contract. The one that would
 * hurt most if it broke is `an older reading cannot land on newer work`: that
 * failure is invisible, permanent, and puts a stale summary on a manager's
 * screen with a hash claiming it is current.
 *
 * ── No provider is reachable from this file ───────────────────────────────
 * Every generation path takes an injected `call`, and the fakes here count what
 * they were asked. A test that reached Cloudflare would be slow, billed and
 * non-deterministic — and the harness empties the credential anyway.
 */

const CTX = { instructorId: "", universityId: "" };

/** Far enough back to be stable, recent enough to sit inside the trailing window. */
const daysAgo = (n: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

const DAY = daysAgo(3);
const OLD = daysAgo(400);

/** A provider that answers plausibly and counts what it was asked. */
function countingProvider() {
  let stageA = 0;
  let stageB = 0;
  const call: ProviderCall = async (_instruction, _system, _schema, label) => {
    if (label?.startsWith("stage=A")) {
      stageA += 1;
      return { ok: true, text: JSON.stringify({ items: [{ activity: "Teaching DSA" }] }) };
    }
    stageB += 1;
    return { ok: true, text: JSON.stringify({ subject: "DSA", topics: ["Binary Search"], subtopics: [] }) };
  };
  return {
    call,
    get stageA() {
      return stageA;
    },
    get stageB() {
      return stageB;
    },
    get total() {
      return stageA + stageB;
    },
  };
}

async function hashFor(date: string) {
  const context = await buildCanonicalContext({
    instructorId: CTX.instructorId,
    periodStart: date,
    periodEnd: date,
  });
  return {
    sourceHash: contextHash(canonicalJson(context), PROMPT_VERSION_EXTRACT, modelId()),
    row: context.days[0] as DayRow,
  };
}

const extraction = (date: string) =>
  prisma.dayExtraction.findUnique({
    where: {
      instructorId_logDate: { instructorId: CTX.instructorId, logDate: toDateOnly(date) },
    },
  });

beforeAll(async () => {
  const instructor = await prisma.instructor.findFirstOrThrow({
    where: { user: { email: ACCOUNTS.instructorNorth2 } },
    select: { id: true, universityId: true },
  });
  CTX.instructorId = instructor.id;
  CTX.universityId = instructor.universityId;
});

afterAll(async () => {
  for (const date of [DAY, OLD]) {
    await prisma.dayExtraction.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: toDateOnly(date) },
    });
    await prisma.worklogEntry.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: toDateOnly(date) },
    });
  }
});

describe("a reading that was never taken can be recovered", () => {
  test("a worklog with no extraction is found and read, with no page view involved", async () => {
    await seedDayRow({
      instructorId: CTX.instructorId,
      universityId: CTX.universityId,
      date: DAY,
      deliverable: "took dsa class",
      workingMinutes: 240,
    });
    await prisma.dayExtraction.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: toDateOnly(DAY) },
    });
    expect(await extraction(DAY)).toBeNull();

    const result = await runInsightReconciliation(50);
    expect(result.repaired.find((r) => r.reason === "MISSING")?.count ?? 0).toBeGreaterThan(0);

    const after = await extraction(DAY);
    expect(after).not.toBeNull();
  });

  test("running again on healthy rows repairs nothing and asks nothing", async () => {
    /* The property that makes a scan affordable at twelve hundred instructors:
       a READY row whose hash matches its source is skipped outright. */
    const first = await runInsightReconciliation(50);
    const second = await runInsightReconciliation(50);
    expect(second.repaired.reduce((n, r) => n + r.count, 0)).toBeLessThanOrEqual(
      first.repaired.reduce((n, r) => n + r.count, 0),
    );
    const third = await runInsightReconciliation(50);
    expect(third.repaired).toEqual([]);
  });

  test("work outside the trailing window is left alone", async () => {
    await seedDayRow({
      instructorId: CTX.instructorId,
      universityId: CTX.universityId,
      date: OLD,
      deliverable: "ancient history",
      workingMinutes: 120,
    });
    await runInsightReconciliation(50);
    /* A worklog from over a year ago is not what anybody is waiting for, and
       scanning all of history every quarter hour would cost more than the
       answer is worth. */
    expect(await extraction(OLD)).toBeNull();
  });
});

describe("which failures are worth asking again", () => {
  const failed = async (kind: "provider" | "structure", updatedAt: Date) => {
    const { sourceHash } = await hashFor(DAY);
    await prisma.dayExtraction.upsert({
      where: {
        instructorId_logDate: { instructorId: CTX.instructorId, logDate: toDateOnly(DAY) },
      },
      create: {
        instructorId: CTX.instructorId,
        logDate: toDateOnly(DAY),
        sourceHash,
        rawContext: {},
        status: "FAILED",
        failureKind: kind,
        lastError: `${kind}: simulated`,
        promptVersion: PROMPT_VERSION_EXTRACT,
        modelId: modelId(),
      },
      update: { status: "FAILED", failureKind: kind, sourceHash, lastError: `${kind}: simulated` },
    });
    /* `updatedAt` is managed, so the backoff is exercised by moving it directly
       rather than by waiting twenty minutes in a test. */
    await prisma.$executeRaw`UPDATE "DayExtraction" SET "updatedAt" = ${updatedAt}
      WHERE "instructorId" = ${CTX.instructorId} AND "logDate" = ${toDateOnly(DAY)}`;
  };

  test("a provider failure past the backoff is retried", async () => {
    await failed("provider", new Date(Date.now() - 6 * 60 * 60_000));
    const result = await runInsightReconciliation(50);
    expect(result.repaired.find((r) => r.reason === "RETRY_FAILED")?.count ?? 0).toBe(1);
  });

  test("a provider failure inside the backoff is left to settle", async () => {
    await failed("provider", new Date());
    const result = await runInsightReconciliation(50);
    /* A provider having a bad minute should be over before anything asks
       again; retrying immediately is a tight loop against a service that is
       already struggling. */
    expect(result.repaired.find((r) => r.reason === "RETRY_FAILED")?.count ?? 0).toBe(0);
  });

  test("a structure failure on unchanged text is never retried", async () => {
    await failed("structure", new Date(Date.now() - 6 * 60 * 60_000));
    const result = await runInsightReconciliation(50);
    /* The model answered and the checks refused it. The words have not changed,
       so asking again is paying for the same answer. It recovers when somebody
       edits the entry, or when a prompt version moves. */
    expect(result.repaired.find((r) => r.reason === "RETRY_FAILED")?.count ?? 0).toBe(0);
    expect((await extraction(DAY))!.status).toBe("FAILED");
  });
});

describe("an older reading cannot land on newer work", () => {
  test("a refresh whose source changed under it is discarded", async () => {
    await seedDayRow({
      instructorId: CTX.instructorId,
      universityId: CTX.universityId,
      date: DAY,
      deliverable: "first version of the day",
      workingMinutes: 180,
    });
    /* Start from nothing stored, so what this asserts is what THIS refresh did
       rather than what an earlier block happened to leave behind. */
    await prisma.dayExtraction.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: toDateOnly(DAY) },
    });
    const before = await hashFor(DAY);

    /* The race, made deterministic: the provider call is where the old
       implementation spent up to sixty seconds, so the source is changed from
       inside it — exactly the window a second save would land in. */
    let swapped = false;
    const racing: ProviderCall = async (_i, _s, _sc, label) => {
      if (!swapped) {
        swapped = true;
        await seedDayRow({
          instructorId: CTX.instructorId,
          universityId: CTX.universityId,
          date: DAY,
          deliverable: "second and newer version of the day",
          workingMinutes: 300,
        });
      }
      return label?.startsWith("stage=A")
        ? { ok: true, text: JSON.stringify({ items: [{ activity: "Teaching Stale" }] }) }
        : { ok: true, text: JSON.stringify({ subject: null, topics: [], subtopics: [] }) };
    };

    const written = await summariseDay({
      instructorId: CTX.instructorId,
      logDate: toDateOnly(DAY),
      row: before.row,
      sourceHash: before.sourceHash,
      call: racing,
    });

    /* The contract is that the stale reading is NOT PERSISTED. `summariseDay`
       answers with whatever is stored for the day — which is nothing here,
       because the day had no reading before this one was discarded.
       
       Before this guard existed the stale result landed, and its hash then
       claimed to describe a version of the day that no longer existed, so
       nothing ever corrected it. */
    expect(written).toBeNull();

    const stored = await extraction(DAY);
    expect(stored).toBeNull();

    /* The newer source can still be read, and that reading is the one kept. */
    const after = await hashFor(DAY);
    expect(after.sourceHash).not.toBe(before.sourceHash);
    const fresh = countingProvider();
    const now = await summariseDay({
      instructorId: CTX.instructorId,
      logDate: toDateOnly(DAY),
      row: after.row,
      sourceHash: after.sourceHash,
      call: fresh.call,
    });
    expect(now).not.toBeNull();
    expect(now!.sourceHash).toBe(after.sourceHash);
  });

  test("two refreshes of one day produce one row and one set of calls", async () => {
    const { sourceHash, row } = await hashFor(DAY);
    await prisma.dayExtraction.deleteMany({
      where: { instructorId: CTX.instructorId, logDate: toDateOnly(DAY) },
    });

    const fake = countingProvider();
    const [a, b] = await Promise.all([
      summariseDay({ instructorId: CTX.instructorId, logDate: toDateOnly(DAY), row, sourceHash, call: fake.call }),
      summariseDay({ instructorId: CTX.instructorId, logDate: toDateOnly(DAY), row, sourceHash, call: fake.call }),
    ]);

    expect(a?.id).toBe(b?.id);
    const rows = await prisma.dayExtraction.count({
      where: { instructorId: CTX.instructorId, logDate: toDateOnly(DAY) },
    });
    expect(rows).toBe(1);

    /* Single-flight: the second ask waits on the first rather than buying a
       second set of answers to an identical question. */
    expect(fake.stageA).toBe(1);
  });

  test("a day already current is returned without asking anything", async () => {
    const { sourceHash, row } = await hashFor(DAY);
    const fake = countingProvider();
    await summariseDay({ instructorId: CTX.instructorId, logDate: toDateOnly(DAY), row, sourceHash, call: fake.call });
    expect(fake.total).toBe(0);
  });
});

describe("the day handed to the summariser", () => {
  test("a row's own note travels with it; the day's remarks do not", () => {
    const day = toSummaryDay({
      log_date: DAY,
      deliverable: "meeting with manager",
      deliverable_quantity: null,
      working_minutes: 60,
      remarks: "power cut in the afternoon",
      activities: [{ description: "meeting with manager", quantity: 1, minutes: 60, remark: "student attendance" }],
    });
    expect(day.activities[0]!.remark).toBe("student attendance");
    /* The day's remark stays on the day. Attaching it to each activity would
       put "power cut in the afternoon" into the label for a morning class. */
    expect(day.remarks).toBe("power cut in the afternoon");
    expect(day.activities.some((a) => a.remark === day.remarks)).toBe(false);
  });

  test("a free-text day becomes one activity carrying the whole recorded total", () => {
    const day = toSummaryDay({
      log_date: DAY,
      deliverable: "java class, doubt session, mentor meeting",
      deliverable_quantity: null,
      working_minutes: 300,
      remarks: null,
      activities: null,
    });
    expect(day.activities).toHaveLength(1);
    expect((day.activities[0]!.hours ?? 0) * 60 + (day.activities[0]!.minutes ?? 0)).toBe(300);
  });
});
