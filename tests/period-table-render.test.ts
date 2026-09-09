import { describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PeriodRow, PeriodSummary, type Coverage } from "@/app/_components/PeriodSummary";
import type { ServedPeriod } from "@/app/_components/DayInsightCell";

/**
 * The periods table, asserted on rendered output.
 *
 * ── What went wrong on the screen this protects ───────────────────────────
 * Weekly and Monthly rendered a full card per period. One week reads well; a
 * range of eight weeks was eight activity tables, eight coverage blocks and
 * eight breakdown links stacked down a page nobody scrolls to the end of — and
 * it no longer looked like the same product as Date Wise, which had already
 * solved the same problem for days with one bordered table.
 *
 * This is presentation only, so rendering is the one place it can be checked:
 * no server response differs between a row and the card it opens. Both read the
 * same loaded insight through the same hook.
 *
 * Every test passes `canGenerate: false` with an injected insight, so rendering
 * cannot start a fetch and nothing can reach a provider.
 */

const FROM = "2026-08-31";
const TO = "2026-09-06";

const item = (activity: string, durationMinutes: number) => ({
  activity,
  durationMinutes,
  topics: [] as string[],
});

/** Five activities, so a row has more than it shows. */
const ready: ServedPeriod = {
  status: "READY",
  generated_at: "2026-09-07T09:00:00.000Z",
  insight: {
    items: [
      item("Teaching DSA", 1080),
      item("Investigating Software Development", 360),
      item("Learning Java", 360),
      item("Reviewing submissions", 120),
      item("Department meeting", 60),
    ],
    days_logged: 5,
    total_minutes: 2280,
    unallocated_minutes: 300,
  },
};

const complete: Coverage = {
  loggedDays: 5,
  coveredDays: 5,
  expectedDays: 5,
  missingDates: [],
};

const row = (props: Partial<Parameters<typeof PeriodRow>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(PeriodRow, {
      instructorId: "i1",
      level: "WEEK" as const,
      from: FROM,
      to: TO,
      label: "31 Aug – 06 Sep 2026",
      columns: 6,
      canGenerate: false,
      served: ready,
      coverage: complete,
      expanded: false,
      onToggle: () => {},
      ...props,
    }),
  );

/** The activity table only the expanded card renders. */
const hasDetail = (html: string) => html.includes("Topics") || html.includes("Main Topics");

describe("a period is a table row", () => {
  test("it renders cells, on Date Wise's own grid", async () => {
    /* The same cell borders, padding and alignment Date Wise uses for a day, so
       the two views look like one product. */
    const html = row();
    expect(html.startsWith("<tr>")).toBe(true);
    expect(html).toContain("border-r border-line last:border-r-0 border-b border-line-subtle");
    expect(html).toContain("px-3 py-2 align-top leading-snug");
  });

  test("the label, and a quiet sublabel when there is one", async () => {
    expect(row()).toContain("31 Aug – 06 Sep 2026");
    const current = row({ sublabel: "This week" });
    expect(current).toContain("This week");
    /* Beside the label in muted type — not a banner, not a warning card. */
    expect(current).toContain("ml-2 text-xs text-muted");
  });

  test("hours and coverage come from the loaded insight", async () => {
    const html = row();
    expect(html).toContain("38 hr");
    expect(html).toContain("5 / 5");
  });

  test("three activities, and the rest counted", async () => {
    const html = row();
    expect(html).toContain("Teaching DSA");
    expect(html).toContain("Investigating Software Development");
    expect(html).toContain("Learning Java");
    expect(html).not.toContain("Reviewing submissions");
    expect(html).not.toContain("Department meeting");
    expect(html).toContain("+2 more");
  });

  test("in the aggregation's own order, not a new ranking", async () => {
    const html = row();
    expect(html.indexOf("Teaching DSA")).toBeLessThan(html.indexOf("Learning Java"));
  });

  test("durations use the one formatter", async () => {
    /* `18 hr`, never `18h` or `1080 min`. */
    expect(row()).toContain("18 hr");
  });
});

describe("missing days in the row", () => {
  const missing = (dates: string[]): Coverage => ({
    loggedDays: 5 - dates.length,
    coveredDays: 5 - dates.length,
    expectedDays: 5,
    missingDates: dates,
  });

  test("nothing missing is a dash, not a badge", async () => {
    expect(row()).toContain("—");
  });

  test("one is named", async () => {
    expect(row({ coverage: missing(["2026-08-26"]) })).toContain("26 Aug");
  });

  test("several are listed", async () => {
    const html = row({ coverage: missing(["2026-08-26", "2026-08-28"]) });
    expect(html).toContain("26 Aug");
    expect(html).toContain("28 Aug");
  });

  test("more than three are capped with a count", async () => {
    const html = row({
      coverage: missing(["2026-08-24", "2026-08-25", "2026-08-26", "2026-08-27", "2026-08-28"]),
    });
    expect(html).toContain("+2");
    expect(html).not.toContain("28 Aug");
  });
});

describe("the states a period can be in", () => {
  const state = (s: ServedPeriod["status"], insight: ServedPeriod["insight"] = null) =>
    row({ served: { status: s, generated_at: null, insight } });

  test("nothing filed says so", async () => {
    expect(state("EMPTY")).toContain("No worklog submitted");
  });

  test("unreadable says something different", async () => {
    /* EMPTY and FAILED mean opposite things — nothing was written, versus
       something was and the summary is not available. A row must not flatten
       both into one dash.

       The wording is deliberately free of the reader's own vocabulary: a
       university administrator cannot act on "the summary is unavailable", and the
       reason belongs in the server log. */
    expect(state("FAILED")).toContain("Insight unavailable");
  });

  test("pending says pending, and offers no generate control", async () => {
    const html = state("PENDING");
    expect(html).toContain("Pending");
    expect(html).not.toContain("Analyse");
  });

  test("an empty current week still shows its coverage and its missing day", async () => {
    /* The case the current week hits before anybody has filed: 0 / 1, with the
       date named, and no work to list. */
    const html = row({
      sublabel: "This week",
      served: { status: "EMPTY", generated_at: null, insight: null },
      coverage: { loggedDays: 0, coveredDays: 0, expectedDays: 1, missingDates: ["2026-09-07"] },
    });
    expect(html).toContain("This week");
    expect(html).toContain("0 / 1");
    expect(html).toContain("07 Sep");
    expect(html).toContain("No worklog submitted");
  });
});

describe("opening a period", () => {
  test("a collapsed row shows no detail and offers to open", async () => {
    const html = row();
    expect(html).toContain("View Details");
    expect(hasDetail(html)).toBe(false);
    /* And no breakdown link: repeated under every collapsed period, it was one
       of the things that made the old page long. */
    expect(html).not.toContain("View Daily Breakdown");
  });

  test("an expanded row adds a second row carrying the existing full card", async () => {
    const html = row({ expanded: true });
    expect(html).toContain("Hide Details");
    expect(hasDetail(html)).toBe(true);
    /* Spanning the whole table, so the detail sits under the period it
       describes rather than beside it. Matched case-insensitively: this
       renderer emits the attribute as written, and HTML attribute names are
       case-insensitive — the Date Wise table renders the same way. */
    expect(html.toLowerCase()).toContain('colspan="6"');
  });

  test("the expanded card shows every activity, not the top three", async () => {
    const html = row({ expanded: true });
    for (const name of ["Teaching DSA", "Reviewing submissions", "Department meeting"]) {
      expect(html).toContain(name);
    }
  });

  test("and the attributed / unallocated pair the card has always shown", async () => {
    const html = row({ expanded: true });
    expect(html).toContain("Time not split by activity");
    expect(html).toContain("Attributed to activities");
  });

  test("the breakdown link belongs to the expanded card only", async () => {
    const breakdown = createElement("div", null, "days");
    expect(row({ breakdown })).not.toContain("View Daily Breakdown");
    expect(row({ breakdown, expanded: true })).toContain("View Daily Breakdown");
  });

  test("a month's breakdown link is the weekly one", async () => {
    const breakdown = createElement("div", null, "weeks");
    const html = row({ level: "MONTH", breakdown, expanded: true });
    expect(html).toContain("View Weekly Breakdown");
  });

  test("missing days keep their full control inside the expanded card", async () => {
    const cover: Coverage = {
      loggedDays: 4,
      coveredDays: 4,
      expectedDays: 5,
      missingDates: ["2026-08-26"],
    };
    expect(row({ coverage: cover })).not.toContain("View missing days");
    expect(row({ coverage: cover, expanded: true })).toContain("View missing days");
  });
});

describe("one period keeps the full card, with no row at all", () => {
  test("the card renders its detail immediately and asks for no click", async () => {
    /* The single-week and single-month case. Making somebody click to see the
       only thing on the page would be a worse screen, not a denser one. */
    const html = renderToStaticMarkup(
      createElement(PeriodSummary, {
        instructorId: "i1",
        level: "WEEK" as const,
        from: FROM,
        to: TO,
        canGenerate: false,
        served: ready,
        coverage: complete,
      }),
    );
    expect(hasDetail(html)).toBe(true);
    expect(html).not.toContain("View Details");
    expect(html).not.toContain("Hide Details");
  });
});
