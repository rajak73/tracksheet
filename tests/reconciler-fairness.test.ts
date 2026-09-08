import { beforeAll, describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { ApiClient, ACCOUNTS } from "./helpers/client";
import { RUN } from "./helpers/fixtures";
import { prisma } from "@/server/db";
import {
  runInsightReconciliation,
  staleSliceOffset,
  sliceBounds,
  reconcileWindowDays,
} from "@/server/jobs/insight-reconciler";
import { toDateOnly } from "@/server/time/workday";
import { modelId, PROMPT_VERSION_EXTRACT } from "@/server/insights/context";

/**
 * The reconciler reaches the whole window, and keeps reaching it.
 *
 * ── The bug this file exists to prevent coming back ───────────────────────
 * The candidate scan read recent worklogs with `take: 2_000`, newest first,
 * across a declared fourteen-day window. At this deployment's roster size two
 * thousand rows is about the newest two days. Days three to fourteen were not
 * truncated in the sense of "some were missed" — no pass ever reached them, so
 * a day whose reading was lost a week ago stayed lost for ever while the
 * reconciler reported having scanned two thousand rows and found nothing.
 *
 * The failure was invisible from every direction: the numbers looked healthy,
 * the cells said Pending, and Pending is a legitimate state.
 *
 * So there are two properties to hold, and they are different:
 *   · REACH — the whole window is eligible, not a prefix of it
 *   · FAIRNESS — repeated passes work through a backlog rather than
 *     re-inspecting the newest rows for ever
 */

const instructorIds: string[] = [];
let instructorId = "";

/** Days back from today, inside the window and comfortably clear of its edge. */
const OFFSETS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

const dayAt = (back: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  const admin = new ApiClient("reconciler-admin");
  await admin.login(ACCOUNTS.admin);
  const probe = new ApiClient("reconciler-probe");
  const universityId = (await probe.login(ACCOUNTS.instructorNorth1)).user.universityId!;

  const made = await admin.post("/api/instructors", {
    email: `reconciler.${RUN}@fixture.test`,
    name: `Reconciler ${RUN}`,
    password: "reconciler-test-pw-1234",
    universityId,
  });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  instructorId = made.body.instructor.id;
  instructorIds.push(instructorId);

  /* Written straight to the table. Going through the save endpoint would
     schedule an `after()` refresh for each day, which is the very thing whose
     ABSENCE this file is about — the rows must start with no reading at all. */
  await prisma.worklogEntry.createMany({
    data: OFFSETS.map((back) => ({
      instructorId,
      universityId,
      logDate: toDateOnly(dayAt(back)),
      deliverable: "Reconciler fixture",
      workingMinutes: 120,
      remarks: "reconciler fixture",
    })),
    skipDuplicates: true,
  });
  await prisma.dayExtraction.deleteMany({ where: { instructorId } });

  /* ── Everyone else's days, given a reading ───────────────────────────────
   *
   * The reconciler answers for the WHOLE database, so in a full suite run its
   * backlog contains every day every other file happened to file. This test is
   * about which days a pass can REACH, not about how many exist, and a fixed
   * number of passes against an unknown backlog measures the run order rather
   * than the reconciler.
   *
   * So every other worklog in the window is given a reading first, leaving this
   * instructor's twelve days as the entire missing set. Written at the current
   * prompt and model so they do not read as stale-by-version, which would put
   * them back in the queue by another route. */
  const window = reconcileWindowDays();
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - window);

  const others = await prisma.worklogEntry.findMany({
    where: { logDate: { gte: since }, instructorId: { not: instructorId } },
    select: { instructorId: true, logDate: true },
  });
  const already = await prisma.dayExtraction.findMany({
    where: { logDate: { gte: since } },
    select: { instructorId: true, logDate: true },
  });
  const seen = new Set(
    already.map((r) => `${r.instructorId}\u0000${r.logDate.toISOString().slice(0, 10)}`),
  );
  const fill = others.filter(
    (r) => !seen.has(`${r.instructorId}\u0000${r.logDate.toISOString().slice(0, 10)}`),
  );
  if (fill.length > 0) {
    await prisma.dayExtraction.createMany({
      data: fill.map((r) => ({
        instructorId: r.instructorId,
        logDate: r.logDate,
        sourceHash: "e".repeat(64),
        rawContext: {},
        items: [],
        unallocatedMinutes: 0,
        status: "READY" as const,
        promptVersion: PROMPT_VERSION_EXTRACT,
        modelId: modelId(),
      })),
      skipDuplicates: true,
    });
  }
});

describe("the rotation reaches every day of the window", () => {
  test("consecutive passes take consecutive slices, and cover the window exactly once", () => {
    /* The stale check is the one class that cannot be selected with a query —
       a reading is stale when the text under it changed, which is only knowable
       by rebuilding and hashing. So it is read a slice at a time, and the slice
       has to walk the whole window rather than sitting on the newest day. */
    const window = reconcileWindowDays();
    const tick = 15 * 60_000;
    const base = Date.UTC(2026, 8, 7, 0, 0, 0);

    const seen = new Set<number>();
    for (let i = 0; i < window; i++) seen.add(staleSliceOffset(base + i * tick));

    expect(seen.size, "a full cycle must visit every day of the window").toBe(window);
    expect([...seen].sort((a, b) => a - b)).toEqual(
      Array.from({ length: window }, (_, i) => i),
    );
  });

  test("the choice comes from the clock, so a restart does not reset the rotation", () => {
    /* A counter held in memory would send the rotation back to day zero on
       every deploy, and a deployment that restarts often would never reach the
       far end of its own window — the original bug, wearing a different hat. */
    const tick = 15 * 60_000;
    const t = Date.UTC(2026, 8, 7, 3, 0, 0);
    expect(staleSliceOffset(t)).toBe(staleSliceOffset(t));
    expect(staleSliceOffset(t + tick)).not.toBe(staleSliceOffset(t));
  });

  test("a slice is exactly one day, and the offset moves it back", () => {
    const today = sliceBounds(0);
    const yesterday = sliceBounds(1);
    const oneDay = 24 * 60 * 60 * 1000;

    expect(today.end.getTime() - today.start.getTime()).toBe(oneDay);
    expect(today.start.getTime() - yesterday.start.getTime()).toBe(oneDay);
  });
});

describe("a backlog across the window is worked off, oldest included", () => {
  test("every day is eventually discovered, not just the newest few", async () => {
    /* The anti-starvation property, asserted by running the thing repeatedly
       rather than by reading the query. Each pass takes a small budget, so no
       single pass can clear the backlog — if the scan were pinned to the newest
       rows, the oldest day would still have no reading at the end. */
    const budget = 3;
    /* Deliberately more passes than the backlog needs, so the assertion is
       "everything was reached" rather than "everything was reached in exactly
       four". A pass that has run out of missing days repairs nothing. */
    const passes = Math.ceil(OFFSETS.length / budget) + 3;

    let scannedTotal = 0;
    let repairedMissing = 0;
    for (let i = 0; i < passes; i++) {
      const result = await runInsightReconciliation(budget);
      scannedTotal += result.scanned;
      repairedMissing += result.repaired.find((r) => r.reason === "MISSING")?.count ?? 0;
    }

    expect(scannedTotal, "no pass looked at anything").toBeGreaterThan(0);
    expect(repairedMissing, "no missing day was repaired").toBeGreaterThanOrEqual(
      OFFSETS.length,
    );

    const rows = await prisma.dayExtraction.findMany({
      where: { instructorId },
      select: { logDate: true },
    });
    const covered = new Set(rows.map((r) => r.logDate.toISOString().slice(0, 10)));

    /* The oldest day in the backlog is the one a newest-first scan with a hard
       row cap would never have reached. */
    const oldest = dayAt(Math.max(...OFFSETS));
    expect(covered.has(oldest), `the oldest day (${oldest}) was never picked up`).toBe(true);

    const missed = OFFSETS.map(dayAt).filter((d) => !covered.has(d));
    expect(missed, "days left with no reading at all").toEqual([]);
  });

  test("and once they are covered, no pass finds them missing again", async () => {
    /* The set DRAINS. That is what makes newest-first ordering safe: a day the
       reconciler repairs stops being a candidate, so a backlog is worked off
       rather than re-inspected. A pass that kept rediscovering the same days
       would be a bill every quarter of an hour and a queue that never empties.

       Asserted about MISSING specifically rather than about the whole tally: a
       pass may still legitimately find a stale reading somewhere else in the
       database, and this test does not own those rows. */
    const result = await runInsightReconciliation(5);
    const missing = result.repaired.find((r) => r.reason === "MISSING");
    expect(missing, "a day was rediscovered as missing after being repaired").toBeUndefined();
  });
});

describe("the deploy path no longer references what was deleted", () => {
  /* `db:reference-data` seeded the activity and deliverable taxonomy. The
     taxonomy is gone; a deploy command still calling its script would fail the
     release at the pre-deploy step, which is the worst place to discover it. */
  test("neither the blueprint nor the container entrypoint runs it", () => {
    /* Asserted against what EXECUTES, not against the text of the file. Both
       files carry a comment explaining that the step was removed and why, and
       that comment is the useful part of the change — a test that forbade the
       words would delete the explanation to make itself pass. */
    const executable = (text: string, comment: string) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith(comment))
        .join("\n");

    expect(
      executable(readFileSync("render.yaml", "utf8"), "#"),
      "render.yaml runs the deleted reference-data seed",
    ).not.toContain("db:reference-data");

    expect(
      executable(readFileSync("docker-entrypoint.sh", "utf8"), "#"),
      "docker-entrypoint.sh runs the deleted reference-data seed",
    ).not.toContain("db:reference-data");
  });

  test("and the migration command is the one that belongs in a deploy", () => {
    /* `migrate deploy` applies what is committed and nothing else. `migrate
       dev` would try to author a migration against production, and `db push`
       would silently reshape it. */
    const render = readFileSync("render.yaml", "utf8");
    expect(render).toContain("prisma migrate deploy");
    expect(render).not.toContain("migrate dev");
    expect(render).not.toContain("db push");
  });
});
