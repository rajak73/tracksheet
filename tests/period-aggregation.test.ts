import { describe, expect, test } from "vitest";
import { aggregatePeriod } from "@/server/insights/aggregates";
import { summaryLines, coverageState, coverageLabel, formatInsightDuration } from "@/app/_components/PeriodSummary";
import type { InsightItem } from "@/server/insights/worklog-summary";

/**
 * A week and a month are arithmetic, not a second opinion.
 *
 * ── What this replaces ────────────────────────────────────────────────────
 * `grouping.test.ts` tested a PROMPT: a model was sent the days' labels and
 * asked to say which belonged together. That call is gone. Each day now stores
 * the action, the subject and the topics apart from the phrase, so consolidating
 * a period is a join on those fields and a sum over the minutes — which code
 * does correctly every time and for nothing.
 *
 * `summary-assembly.test.ts` tested a sentence renderer that no longer exists.
 * The duration formatting it protected survives as one shared function, and the
 * part worth keeping — that a period never prints a decimal hour, and that a
 * figure with no duration prints nothing rather than a zero — is asserted here.
 *
 * Nothing in this file calls a model, which is the point: if any of it ever
 * needed one, the period pipeline would have regressed.
 */

const item = (over: Partial<InsightItem> & { activity: string }): InsightItem => ({
  action: null,
  subject: null,
  topics: [],
  subtopics: [],
  durationMinutes: 0,
  ...over,
});

describe("what merges, and what deliberately does not", () => {
  test("same action and same subject become one line", () => {
    const out = aggregatePeriod(
      [
        item({ activity: "Teaching DSA: Arrays", action: "Teaching", subject: "DSA", topics: ["Arrays"], durationMinutes: 120 }),
        item({ activity: "Teaching DSA: Binary Search", action: "Teaching", subject: "DSA", topics: ["Binary Search"], durationMinutes: 240 }),
      ],
      "WEEK",
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.durationMinutes).toBe(360);
    expect(out[0]!.topics).toEqual(expect.arrayContaining(["Arrays", "Binary Search"]));
  });

  test("different actions never merge, however similar the subject", () => {
    const out = aggregatePeriod(
      [
        item({ activity: "Teaching Arrays", action: "Teaching", subject: "DSA", topics: ["Arrays"], durationMinutes: 120 }),
        item({ activity: "Learning Arrays", action: "Learning", subject: "DSA", topics: ["Arrays"], durationMinutes: 60 }),
      ],
      "WEEK",
    );
    expect(out).toHaveLength(2);
    expect(out.map((o) => o.action).sort()).toEqual(["Learning", "Teaching"]);
  });

  test("different subjects never merge, however similar the verb", () => {
    const out = aggregatePeriod(
      [
        item({ activity: "Teaching Java", action: "Teaching", subject: "Java", durationMinutes: 120 }),
        item({ activity: "Teaching Mathematics", action: "Teaching", subject: "Mathematics", durationMinutes: 120 }),
      ],
      "WEEK",
    );
    expect(out).toHaveLength(2);
  });

  test("an item with no subject is not folded into somebody else's", () => {
    /* "Teaching Sets" names a topic and no area. Filing it under a subject
       another activity happened to name would invent the most consequential
       field in the record. */
    const out = aggregatePeriod(
      [
        item({ activity: "Teaching DSA: Arrays", action: "Teaching", subject: "DSA", topics: ["Arrays"], durationMinutes: 120 }),
        item({ activity: "Teaching Sets", action: "Teaching", subject: null, topics: ["Sets"], durationMinutes: 60 }),
      ],
      "WEEK",
    );
    expect(out).toHaveLength(2);
    expect(out.find((o) => o.activity.includes("Sets"))!.subject).toBeNull();
  });

  test("topics union without duplicating, and minutes sum", () => {
    const out = aggregatePeriod(
      [
        item({ activity: "a", action: "Teaching", subject: "DSA", topics: ["Arrays", "Trees"], durationMinutes: 60 }),
        item({ activity: "b", action: "Teaching", subject: "DSA", topics: ["Trees", "Graphs"], durationMinutes: 60 }),
      ],
      "WEEK",
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.durationMinutes).toBe(120);
    expect([...out[0]!.topics].sort()).toEqual(["Arrays", "Graphs", "Trees"]);
  });

  test("a month keeps fewer topics than a week, and the heaviest ones", () => {
    const many = Array.from({ length: 10 }, (_, i) =>
      item({
        activity: `t${i}`,
        action: "Teaching",
        subject: "DSA",
        topics: [`Topic ${i}`],
        durationMinutes: (i + 1) * 10,
      }),
    );
    const week = aggregatePeriod(many, "WEEK")[0]!;
    const month = aggregatePeriod(many, "MONTH")[0]!;

    /* The cap is applied to the LABEL, not to the stored topic list: the item
       carries everything the period covered, and each level decides how much of
       it to name. A month names fewer than a week — that is the compression. */
    const named = (label: string) => label.split(":")[1]!.split(/,| and /).filter(Boolean).length;
    expect(named(month.activity)).toBeLessThan(named(week.activity));
    expect(named(month.activity)).toBe(6);
    expect(named(week.activity)).toBe(8);

    /* Heaviest first, in the label and in the list — the only ordering the
       record actually supports. */
    expect(month.activity).toContain("Topic 9");
    expect(month.topics[0]).toBe("Topic 9");
  });

  test("time with no duration behind it contributes nothing to a group's total", () => {
    const out = aggregatePeriod(
      [
        item({ activity: "Teaching DSA", action: "Teaching", subject: "DSA", durationMinutes: 240 }),
        item({ activity: "Teaching DSA", action: "Teaching", subject: "DSA", durationMinutes: 0 }),
      ],
      "WEEK",
    );
    expect(out[0]!.durationMinutes).toBe(240);
  });

  test("groups come back heaviest first", () => {
    const out = aggregatePeriod(
      [
        item({ activity: "small", action: "Learning", subject: "Java", durationMinutes: 60 }),
        item({ activity: "big", action: "Teaching", subject: "DSA", durationMinutes: 600 }),
      ],
      "WEEK",
    );
    expect(out[0]!.durationMinutes).toBe(600);
  });
});

describe("how a period reads on screen", () => {
  test("the head is the action and subject; the topics are the context", () => {
    const [line] = summaryLines(
      [item({ activity: "Teaching DSA: Binary Search", action: "Teaching", subject: "DSA", topics: ["Binary Search"], subtopics: ["Lower Bound"], durationMinutes: 60 })],
      "WEEK",
    );
    expect(line!.head).toBe("Teaching DSA");
    expect(line!.context).toEqual(["Binary Search", "Lower Bound"]);
  });

  test("with no subject the phrase IS the head, so context is not repeated", () => {
    const [line] = summaryLines([item({ activity: "Doubt Resolution", action: "Doubt", durationMinutes: 60 })], "WEEK");
    expect(line!.head).toBe("Doubt Resolution");
    expect(line!.context).toEqual([]);
  });

  test("a month drops the subtopics a week keeps", () => {
    const withSub = item({ activity: "Learning Java: OOP", action: "Learning", subject: "Java", topics: ["OOP"], subtopics: ["Inheritance"], durationMinutes: 60 });
    expect(summaryLines([withSub], "WEEK")[0]!.context).toContain("Inheritance");
    expect(summaryLines([withSub], "MONTH")[0]!.context).not.toContain("Inheritance");
  });

  test("durations never print a decimal hour, and zero prints nothing at all", () => {
    expect(formatInsightDuration(120)).toBe("2 hr");
    expect(formatInsightDuration(45)).toBe("45 min");
    expect(formatInsightDuration(90)).toBe("1 hr 30 min");
    /* Zero means "this activity has no figure of its own", not "it took no
       time" — so it renders as nothing rather than as `0 min`. */
    expect(formatInsightDuration(0)).toBe("");
    expect(formatInsightDuration(150)).not.toMatch(/\./);
  });
});

describe("coverage is a pair of counts, never a score", () => {
  const cover = (over: Partial<Parameters<typeof coverageState>[0]> = {}) => ({
    loggedDays: 0,
    coveredDays: 0,
    expectedDays: 0 as number | null,
    missingDates: [] as string[],
    ...over,
  });

  test("no configured calendar is UNKNOWN — neither complete nor missing", () => {
    expect(coverageState(cover({ expectedDays: null, loggedDays: 4, coveredDays: 4 }))).toBe("UNKNOWN");
    expect(coverageState(null)).toBe("UNKNOWN");
  });

  test("nothing expected yet is its own answer, not a congratulation", () => {
    expect(coverageState(cover({ expectedDays: 0 }))).toBe("NONE_EXPECTED");
  });

  test("expected days with a gap is MISSING; without one is COMPLETE", () => {
    expect(coverageState(cover({ expectedDays: 5, coveredDays: 4, missingDates: ["2026-08-26"] }))).toBe("MISSING");
    expect(coverageState(cover({ expectedDays: 5, coveredDays: 5 }))).toBe("COMPLETE");
  });

  test("the label pairs covered against expected, never filed against expected", () => {
    /* Somebody who worked the Saturday filed six days against five expected.
       `6 / 5` is unreadable and hides the missing Wednesday. */
    const c = cover({ loggedDays: 6, coveredDays: 4, expectedDays: 5, missingDates: ["2026-08-26"] });
    expect(coverageLabel(c, 6)).toBe("4 / 5");
    expect(coverageLabel(cover({ expectedDays: null, loggedDays: 8, coveredDays: 8 }), 8)).toBe("8");
  });

  test("covered + missing = expected, whenever there is a denominator", () => {
    const c = cover({ expectedDays: 5, coveredDays: 3, missingDates: ["a", "b"] });
    expect(c.coveredDays + c.missingDates.length).toBe(c.expectedDays);
  });
});
