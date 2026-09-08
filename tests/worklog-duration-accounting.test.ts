import { describe, expect, test } from "vitest";
import { unallocatedFrom } from "@/server/insights/canonical";
import { aggregatePeriod } from "@/server/insights/aggregates";
import { normaliseRow, totalMinutes, parseActivities } from "@/domain/worklog-activities";
import type { InsightItem } from "@/server/insights/worklog-summary";

/**
 * Every recorded minute is accounted for, exactly once.
 *
 * ── The invariant ─────────────────────────────────────────────────────────
 *
 *     total recorded = attributed + unallocated
 *
 * "Attributed" is time a single activity owns. "Unallocated" is time a raw line
 * reported as one figure across several activities — real time that no activity
 * can claim without the system inventing a split.
 *
 * ── What this replaces ────────────────────────────────────────────────────
 * `extraction-attribution`, `extraction-duration` and `extraction-provenance`
 * tested the same concern against an architecture that no longer exists: a
 * model was asked to read durations out of free text, and a checking layer
 * refused numbers it could not find quoted near their activity.
 *
 * Durations are not extracted any more. The instructor types them against the
 * row they belong to and the backend owns them, so "a duration is stated, never
 * computed" is now a property of the data model rather than of a prompt. What
 * survives from those files is the question they were really asking — can a
 * minute go missing, be counted twice, or be invented — and that is what this
 * asserts, against the functions that decide it today.
 */

const item = (activity: string, durationMinutes: number, over: Partial<InsightItem> = {}): InsightItem => ({
  activity,
  action: null,
  subject: null,
  topics: [],
  subtopics: [],
  durationMinutes,
  ...over,
});

/** What `summariseDay` does when it shares one figure between several phrases. */
const share = (minutes: number, phrases: number) => (phrases === 1 ? minutes : 0);

describe("total recorded = attributed + unallocated", () => {
  test("A. one structured activity owns its whole duration", () => {
    const items = [item("Teaching DSA", share(120, 1))];
    expect(unallocatedFrom(120, items)).toBe(0);
    expect(items[0]!.durationMinutes + unallocatedFrom(120, items)).toBe(120);
  });

  test("B. several structured activities each own their own", () => {
    const items = [item("Preparing for DSA", 120), item("Teaching DSA", 240), item("Doubt Resolution", 120)];
    const recorded = 480;
    const attributed = items.reduce((n, i) => n + i.durationMinutes, 0);
    expect(attributed).toBe(480);
    expect(unallocatedFrom(recorded, items)).toBe(0);
    expect(attributed + unallocatedFrom(recorded, items)).toBe(recorded);
  });

  test("C. duplicate descriptions keep independent durations", () => {
    /* Two rows saying the same thing are one semantic question and two separate
       facts about time. Collapsing them once cost a day 420 minutes. */
    const items = [
      item("Teaching DSA", 120, { sourceText: "DSA class", sourceIndex: 0 }),
      item("Teaching DSA", 240, { sourceText: "DSA class", sourceIndex: 1 }),
    ];
    expect(unallocatedFrom(360, items)).toBe(0);
    expect(items.map((i) => i.durationMinutes)).toEqual([120, 240]);
  });

  test("D. a multi-phrase source does NOT split its one combined duration", () => {
    /* "live class on binary tree, doubt class, office meeting" against a single
       figure. Three activities, and dividing the figure between them would be
       inventing the distribution the record never stated. */
    const minutes = 180;
    const phrases = 3;
    const items = [
      item("Teaching Binary Tree", share(minutes, phrases)),
      item("Doubt Resolution", share(minutes, phrases)),
      item("Attending Office Meeting", share(minutes, phrases)),
    ];
    expect(items.every((i) => i.durationMinutes === 0)).toBe(true);
    expect(unallocatedFrom(minutes, items)).toBe(180);
    expect(items.reduce((n, i) => n + i.durationMinutes, 0) + unallocatedFrom(minutes, items)).toBe(minutes);
  });

  test("E. a mixed day attributes the structured row and leaves the combined one", () => {
    const structured = item("Teaching DSA", share(240, 1));
    const combined = [
      item("Teaching Binary Tree", share(180, 3)),
      item("Doubt Resolution", share(180, 3)),
      item("Attending Office Meeting", share(180, 3)),
    ];
    const items = [structured, ...combined];
    const recorded = 240 + 180;
    expect(unallocatedFrom(recorded, items)).toBe(180);
    expect(structured.durationMinutes).toBe(240);
    /* The combined figure is counted once, against the day — never added to the
       structured row and never repeated across its own three activities. */
    expect(items.reduce((n, i) => n + i.durationMinutes, 0)).toBe(240);
  });

  test("F. a valid activity recording zero minutes is not unallocated time", () => {
    const items = [item("Doubt Resolution", 0)];
    expect(unallocatedFrom(0, items)).toBe(0);
  });

  test("G. a legacy single-line day reading as one activity owns its total", () => {
    const items = [item("Correcting Class", share(480, 1))];
    expect(unallocatedFrom(480, items)).toBe(0);
  });

  test("H. edited from combined into exact activities, nothing is guessed", () => {
    const before = [item("Teaching Java", share(300, 2)), item("Doubt Resolution", share(300, 2))];
    expect(unallocatedFrom(300, before)).toBe(300);

    const after = [item("Teaching Java", 180), item("Doubt Resolution", 120)];
    expect(unallocatedFrom(300, after)).toBe(0);
    /* 180/120 came from the instructor, not from halving 300. */
    expect(after.map((i) => i.durationMinutes)).toEqual([180, 120]);
  });

  test("attributed can never exceed recorded, so unallocated never goes negative", () => {
    expect(unallocatedFrom(60, [item("x", 600)])).toBe(0);
  });
});

describe("a period reconciles the same way its days do", () => {
  test("group minutes are the sum of their sources, and unallocated stays apart", () => {
    const days = [
      { recorded: 480, items: [item("Teaching DSA", 240, { action: "Teaching", subject: "DSA" }), item("Doubt Resolution", 240)] },
      { recorded: 180, items: [item("Teaching Binary Tree", 0), item("Doubt Resolution", 0)] },
    ];
    const all = days.flatMap((d) => d.items);
    const recorded = days.reduce((n, d) => n + d.recorded, 0);
    const unallocated = days.reduce((n, d) => n + unallocatedFrom(d.recorded, d.items), 0);

    const grouped = aggregatePeriod(all, "WEEK");
    const attributed = grouped.reduce((n, g) => n + g.durationMinutes, 0);

    expect(unallocated).toBe(180);
    expect(attributed).toBe(480);
    expect(attributed + unallocated).toBe(recorded);
  });

  test("aggregation neither loses nor duplicates a minute", () => {
    const items = [
      item("Teaching DSA", 120, { action: "Teaching", subject: "DSA" }),
      item("Teaching DSA", 240, { action: "Teaching", subject: "DSA" }),
      item("Learning Java", 60, { action: "Learning", subject: "Java" }),
    ];
    const before = items.reduce((n, i) => n + i.durationMinutes, 0);
    const after = aggregatePeriod(items, "WEEK").reduce((n, g) => n + g.durationMinutes, 0);
    expect(after).toBe(before);
  });
});

describe("the day's total is the sum of its rows, and only that", () => {
  test("the server computes it from the rows rather than believing the client", () => {
    const rows = [
      normaliseRow({ description: "i prepared for dsa", quantity: 1, hr: 2, min: 0 }),
      normaliseRow({ description: "i took dsa class", quantity: 2, hr: 4, min: 0 }),
      normaliseRow({ description: "took doubt session class", quantity: 1, hr: 2, min: 0 }),
    ];
    expect(totalMinutes(rows)).toBe(480);
  });

  test("ninety minutes is an hour and a half, wherever it is entered", () => {
    expect(normaliseRow({ description: "x", quantity: null, hr: 0, min: 90 }).minutes).toBe(90);
    expect(normaliseRow({ description: "x", quantity: null, hr: 1, min: 30 }).minutes).toBe(90);
  });

  test("a blank count stays blank, because zero classes is a different claim", () => {
    expect(normaliseRow({ description: "meeting", quantity: null, hr: 1, min: 0 }).quantity).toBeNull();
    expect(normaliseRow({ description: "class", quantity: 0, hr: 1, min: 0 }).quantity).toBe(0);
  });

  test("a row with no note stores no note key, so a note-free day hashes as before", () => {
    const row = normaliseRow({ description: "x", quantity: null, hr: 1, min: 0 });
    expect("remark" in row).toBe(false);
    expect(normaliseRow({ description: "x", quantity: null, hr: 1, min: 0, remark: " " })).not.toHaveProperty(
      "remark",
    );
    expect(normaliseRow({ description: "x", quantity: null, hr: 1, min: 0, remark: "attendance" }).remark).toBe(
      "attendance",
    );
  });

  test("stored rows read back with their notes intact", () => {
    const parsed = parseActivities([
      { description: "meeting with manager", quantity: 1, minutes: 60, remark: "student attendance" },
      { description: "took java class", quantity: 1, minutes: 180 },
    ]);
    expect(parsed).not.toBeNull();
    expect(parsed![0]!.remark).toBe("student attendance");
    expect("remark" in parsed![1]!).toBe(false);
  });
});
