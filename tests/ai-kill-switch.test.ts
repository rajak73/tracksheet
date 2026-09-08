import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { ApiClient, ACCOUNTS } from "./helpers/client";
import { RUN } from "./helpers/fixtures";
import { prisma } from "@/server/db";
import { aiInsightsDisabled } from "@/server/ai/kill-switch";
import { refreshDayInsight } from "@/server/insights/refresh";
import { runInsightReconciliation } from "@/server/jobs/insight-reconciler";
import { workersAiCallCount } from "@/server/ai/workers-ai";
import { geminiCallCount } from "@/server/ai/gemini";
import { providerMetrics } from "@/server/ai/metrics";
import { readWorklogCoverage } from "@/server/worklog/coverage";
import { toDateOnly } from "@/server/time/workday";

/**
 * The emergency stop: no model calls, and everything else untouched.
 *
 * ── Why the generation half runs in this process ──────────────────────────
 * The suite shares ONE server for every file, started once with one
 * environment. A flag that must be ON for four assertions and OFF for the rest
 * of the suite cannot be set there without changing what every other file is
 * testing.
 *
 * So the generation guarantees are asserted against the real functions, in this
 * process, where the variable can be turned on and off around each one:
 * `refreshDayInsight` is exactly what the save path's `after()` calls and
 * exactly what the reconciler calls, so proving it generates nothing proves
 * both paths at once. The provider counters are process counters, which is why
 * they can be read here and mean something.
 *
 * The "everything else keeps working" half goes over HTTP, because that half is
 * about the product rather than the switch: a raw save and its coverage must
 * not depend on any of this, and the way to show that is to use them.
 */

const DAY = "2026-08-26";

let admin: ApiClient;
let theirs: ApiClient;
let instructorId = "";

const email = `kill-switch.${RUN}@fixture.test`;
const password = "kill-switch-test-pw-1234";

beforeAll(async () => {
  admin = new ApiClient("kill-switch-admin");
  await admin.login(ACCOUNTS.admin);

  /* Its own instructor and its own day. There is one worklog row per instructor
     per day, so writing to a shared seeded account would be upserted out from
     under whichever other file also wrote it. */
  const probe = new ApiClient("kill-switch-probe");
  const universityId = (await probe.login(ACCOUNTS.instructorNorth1)).user.universityId!;
  const made = await admin.post("/api/instructors", {
    email,
    name: `Kill Switch ${RUN}`,
    password,
    universityId,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  instructorId = made.body.instructor.id;

  theirs = new ApiClient("kill-switch-instructor");
  await theirs.login(email, password);
});

afterEach(() => {
  /* Never leave it on. Another file in this process would silently stop
     generating, and would pass while proving nothing. */
  delete process.env.DISABLE_AI_INSIGHTS;
});

const withStop = async (fn: () => Promise<void>) => {
  process.env.DISABLE_AI_INSIGHTS = "1";
  try {
    await fn();
  } finally {
    delete process.env.DISABLE_AI_INSIGHTS;
  }
};

const providerCalls = () => workersAiCallCount() + geminiCallCount();

describe("the switch is the variable, and only that variable", () => {
  test("off by default, on when set, and never on for any other value", () => {
    expect(aiInsightsDisabled()).toBe(false);

    process.env.DISABLE_AI_INSIGHTS = "1";
    expect(aiInsightsDisabled()).toBe(true);

    /* Explicitly not truthiness. "0" and "false" are what somebody types when
       they mean OFF, and a switch that read them as ON would stop all
       generation at the exact moment an operator was trying to start it. */
    for (const value of ["0", "false", "no", ""]) {
      process.env.DISABLE_AI_INSIGHTS = value;
      expect(aiInsightsDisabled(), `DISABLE_AI_INSIGHTS=${value}`).toBe(false);
    }
  });

  test("it is read on every call, not captured when the module loaded", () => {
    /* An emergency stop that only takes effect on a restart is not one. */
    expect(aiInsightsDisabled()).toBe(false);
    process.env.DISABLE_AI_INSIGHTS = "1";
    expect(aiInsightsDisabled()).toBe(true);
    delete process.env.DISABLE_AI_INSIGHTS;
    expect(aiInsightsDisabled()).toBe(false);
  });

  test("the reconciler's own switch keeps its own meaning", () => {
    /* Widening `DISABLE_INSIGHT_RECONCILER` into "disable all AI" would change
       what an existing deployment does after an upgrade, for a reason nobody
       could see in the name. */
    process.env.DISABLE_INSIGHT_RECONCILER = "1";
    expect(aiInsightsDisabled()).toBe(false);
    delete process.env.DISABLE_INSIGHT_RECONCILER;
  });
});

describe("with the stop on, nothing asks a model", () => {
  test("the raw worklog still saves, and its minutes persist", async () => {
    /* The record is the product. Nothing about switching off the READING of it
       may stop somebody filing their day. */
    const saved = await theirs.post(`/api/instructors/${instructorId}/worklog/entry`, {
      date: DAY,
      activities: [{ description: "Live class on graphs", quantity: 2, hr: 4, min: 0 }],
      remarks: "kill switch test",
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);

    const stored = await prisma.worklogEntry.findUnique({
      where: { instructorId_logDate: { instructorId, logDate: toDateOnly(DAY) } },
      select: { workingMinutes: true },
    });
    expect(stored?.workingMinutes).toBe(240);
  });

  test("coverage sees the submission, because it never asked a model anyway", async () => {
    const read = await readWorklogCoverage({
      instructorIds: [instructorId],
      periodStart: DAY,
      periodEnd: DAY,
    });
    expect(read.get(instructorId)?.loggedDays).toBe(1);
  });

  test("a save-time refresh writes no reading and makes no provider call", async () => {
    /* `refreshDayInsight` is what the save path's `after()` calls. */
    await prisma.dayExtraction.deleteMany({ where: { instructorId } });
    const before = providerCalls();

    await withStop(async () => {
      await refreshDayInsight(instructorId, DAY);
    });

    expect(providerCalls(), "a provider was called with the stop on").toBe(before);
    const rows = await prisma.dayExtraction.count({ where: { instructorId } });
    expect(rows, "a reading was written with the stop on").toBe(0);
  });

  test("and it writes no FAILED row either", async () => {
    /* A day whose insight was never attempted has not failed. Recording one
       would tell an operator the provider is broken, and would make the day
       ineligible for the retry path when the stop is lifted. */
    const failed = await prisma.dayExtraction.count({
      where: { instructorId, status: "FAILED" },
    });
    expect(failed).toBe(0);
  });

  test("the reconciler scans nothing and repairs nothing", async () => {
    const before = providerCalls();
    let result: Awaited<ReturnType<typeof runInsightReconciliation>> | null = null;

    await withStop(async () => {
      result = await runInsightReconciliation(5);
    });

    expect(result!.scanned).toBe(0);
    expect(result!.repaired).toEqual([]);
    expect(providerCalls()).toBe(before);
  });

  test("an insight already stored stays readable", async () => {
    /* Nothing is deleted and nothing is hidden. Written directly because the
       point is what happens to a row that ALREADY exists — how it got there is
       not what this asserts. */
    await prisma.dayExtraction.deleteMany({ where: { instructorId } });
    await prisma.dayExtraction.create({
      data: {
        instructorId,
        logDate: toDateOnly(DAY),
        sourceHash: "f".repeat(64),
        rawContext: {},
        items: [],
        unallocatedMinutes: 0,
        status: "READY",
        promptVersion: "extract_v21",
        modelId: "kill-switch-test",
      },
    });

    await withStop(async () => {
      const still = await prisma.dayExtraction.findUnique({
        where: { instructorId_logDate: { instructorId, logDate: toDateOnly(DAY) } },
      });
      expect(still?.status).toBe("READY");
    });

    /* And a refresh with the stop on leaves it exactly where it is, rather than
       deleting it or marking it stale. */
    const before = providerCalls();
    await withStop(async () => {
      await refreshDayInsight(instructorId, DAY);
    });
    expect(providerCalls()).toBe(before);
    const after = await prisma.dayExtraction.findUnique({
      where: { instructorId_logDate: { instructorId, logDate: toDateOnly(DAY) } },
    });
    expect(after?.status).toBe("READY");

    await prisma.dayExtraction.deleteMany({ where: { instructorId } });
  });
});

describe("operational health tells an operator which provider is answering", () => {
  test("the selected provider's count is the one reported", () => {
    /* This read the Workers AI counter alone, so a deployment running Gemini
       reported zero provider activity — the number that reads as "the
       generator is stuck" to whoever is diagnosing an outage. */
    const before = process.env.SUMMARY_PROVIDER;
    try {
      process.env.SUMMARY_PROVIDER = "gemini";
      const gemini = providerMetrics();
      expect(gemini.selected).toBe("gemini");
      expect(gemini.callsThisProcess).toBe(geminiCallCount());

      process.env.SUMMARY_PROVIDER = "workers-ai";
      const workers = providerMetrics();
      expect(workers.selected).toBe("workers-ai");
      expect(workers.callsThisProcess).toBe(workersAiCallCount());

      /* Anything that is not the string "gemini" is Workers AI, exactly as the
         dispatch decides it — the two must not be able to disagree. */
      delete process.env.SUMMARY_PROVIDER;
      expect(providerMetrics().selected).toBe("workers-ai");
    } finally {
      if (before === undefined) delete process.env.SUMMARY_PROVIDER;
      else process.env.SUMMARY_PROVIDER = before;
    }
  });

  test("both counters are reported, so a recent switch is visible", () => {
    const m = providerMetrics();
    expect(m.byProvider).toHaveProperty("workers-ai");
    expect(m.byProvider).toHaveProperty("gemini");
    expect(typeof m.byProvider["workers-ai"]).toBe("number");
    expect(typeof m.byProvider.gemini).toBe("number");
  });

  test("and the endpoint that used to report it is gone", async () => {
    /* The System Health surface was removed at the owner's request. What it
       REPORTED is not: the counters above still count, the reconciler still
       runs, and the stop still stops. Only the page-facing endpoint went.

       Asserted so the removal cannot quietly come back with a copy-paste. */
    const res = await admin.get("/api/admin/insights/health");
    expect(res.status).toBe(404);
  });
});
