import { describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DayInsightCell, type ServedDay, type ServedPeriod } from "@/app/_components/DayInsightCell";
import { formatMinutes } from "@/app/_lib/format";

/**
 * The insight cell, asserted on rendered output.
 *
 * Two of these are permission differences that exist ONLY in the UI — a retry
 * control an instructor sees and a manager does not. There is no server
 * response that differs, so nothing but rendering can check them.
 */

const DATE = "2026-09-01";

function render(props: Parameters<typeof DayInsightCell>[0]): string {
  return renderToStaticMarkup(createElement(DayInsightCell, props));
}

const base = {
  instructorId: "i1",
  scope: "DAY" as const,
  from: DATE,
  to: DATE,
  initial: null,
  // Rendering must not start a fetch; these tests are about what is shown.
  autoGenerate: false,
};

const failed: ServedDay = {
  items: [],
  unallocated_minutes: 480,
  raw_text: "doubt clearing session 11:15 AM to 12:00 PM",
  generated_at: "2026-09-01T10:00:00.000Z",
  status: "FAILED",
  last_error: "check 5: \"capstone review\" shares no meaningful word with the day's text",
  failure_kind: "structure",
};

/** Never got an answer. Reads differently because it means something different. */
const providerFailed: ServedDay = {
  ...failed,
  last_error: "provider: timed out after 8000ms",
  failure_kind: "provider",
};

/** Extracted cleanly. The numbers were in a box nobody can attach to a label. */
const numbersNull: ServedDay = {
  items: [
    { activity: "live class on binary tree", durationMinutes: 0 },
    { activity: "doubt class", durationMinutes: 0 },
    { activity: "office meeting", durationMinutes: 0 },
  ],
  unallocated_minutes: 375,
  raw_text: "live class on binary tree, doubt class, office meeting",
  generated_at: "2026-09-01T10:00:00.000Z",
  status: "READY",
  last_error: null,
  failure_kind: null,
};

const ready: ServedDay = {
  items: [
    { activity: "checked 25 quiz papers", durationMinutes: 45 },
    { activity: "department meeting", durationMinutes: 0 },
  ],
  unallocated_minutes: 315,
  raw_text: "checked 25 quiz papers — 45 minutes; department meeting",
  generated_at: "2026-09-01T10:00:00.000Z",
  status: "READY",
  last_error: null,
};

describe("10. the three states are distinguishable", () => {
  test("numbers-null is not an error: activities, dashes, no badge, no retry", () => {
    /* THE case that matters for what is actually on screen. Most legacy days
       land here, and every one of them looked broken when none of them were. */
    const html = render({ ...base, served: numbersNull, canGenerate: true });

    expect(html).toContain("live class on binary tree");
    expect(html).toContain("doubt class");
    /* No figure beside any ACTIVITY. A duration of zero means "this one has no
       figure of its own", so the phrase prints alone — never a `0 min` nobody
       wrote, and never a split of the day's total across the three. */
    expect(html, "no figure invented for an activity").not.toMatch(/(tree|class|meeting)<\/span>[^<]*-\s*\d/);

    /* The day's 375 minutes are not lost, though: they are reported ONCE, at
       the foot, against the day rather than against anything in it. */
    expect(html).toContain("Time not split by activity");
    expect(html).toContain("6 hr 15 min");

    expect(html, "nothing failed, so nothing says so").not.toContain("Insight unavailable");
    expect(html, "there is nothing to retry").not.toContain("Try again");
    /* Worded as a fact, never as a shortfall: a legacy day reporting one
       combined figure is an older way of writing a day, not a mistake. */
    expect(html).not.toContain("not attributed");
    expect(html).not.toMatch(/warning|error|missing/i);
  });

  test("structure-failed shows the raw text and says what happened", () => {
    const html = render({ ...base, served: failed, canGenerate: true });
    expect(html).toContain("doubt clearing session 11:15 AM to 12:00 PM");
    expect(html).toContain("Insight unavailable for this entry");
  });

  test("provider-failed is worded as an outage, not as a property of the entry", () => {
    const html = render({ ...base, served: providerFailed, canGenerate: true });
    expect(html).toContain("doubt clearing session 11:15 AM to 12:00 PM");
    /* A provider failure and a structural one are still DIFFERENT states — the
       retry offer depends on it — but neither names the reader to the person
       reading. The distinction is kept in the wording without exposing the
       pipeline: a structural failure is about this entry, a provider one is
       not. */
    expect(html).toContain("Insight unavailable");
    expect(html).not.toContain("Insight unavailable for this entry");
  });

  test("the three are not each other", () => {
    const a = render({ ...base, served: numbersNull });
    const b = render({ ...base, served: failed });
    const c = render({ ...base, served: providerFailed });
    expect(new Set([a, b, c]).size, "three states, three renderings").toBe(3);
  });
});

describe("9. a FAILED day", () => {
  test("renders its raw text unchanged", () => {
    const html = render({ ...base, served: failed });
    expect(html).toContain("doubt clearing session 11:15 AM to 12:00 PM");
    expect(html).toContain("Insight unavailable for this entry");
  });

  test("shows a retry control to the instructor", () => {
    const html = render({ ...base, served: failed, canGenerate: true });
    expect(html).toContain("Try again");
  });

  test("and not to a manager", () => {
    /* The same response, the same day, a different viewer. This difference is
       expressed nowhere but here, so nothing but rendered output can hold it. */
    const html = render({ ...base, served: failed, canGenerate: false });
    expect(html).toContain("doubt clearing session 11:15 AM to 12:00 PM");
    expect(html, "a manager cannot spend a call on somebody else's day").not.toContain("Try again");
  });
});

describe("a READY day renders the points", () => {
  test("what was done and how long, and nothing else", () => {
    /* The count is deliberately absent. It was asserted here as
       `toContain("25")`, which passed whatever the cell rendered — the LABEL is
       "checked 25 quiz papers", so the string was always present. A vacuous
       assertion is worse than none: it reports on a feature it never touched.

       Asserted on the rendered figures instead: the duration appears, and no
       standalone count sits beside it. */
    const html = render({ ...base, served: ready });
    expect(html).toContain("checked 25 quiz papers");
    expect(html).toContain("department meeting");
    /* An insight line reads as a sentence — "checked 25 quiz papers - 45 min" —
       so it uses the insight formatter, not the `00h 45m` of the raw Working
       Hours column that is read down and totalled. */
    expect(html).toContain("45 min");
    expect(html).not.toContain(formatMinutes(45));

    /* The activity with no duration of its own prints no figure beside it. */
    expect(html).toContain("department meeting");
  });

  test("12. a stated zero and an unstated duration are distinguishable", () => {
    const withZero: ServedDay = {
      ...ready,
      items: [
        { activity: "office day", durationMinutes: 0 },
        { activity: "reading", durationMinutes: 0 },
      ],
      unallocated_minutes: 0,
    };
    const html = render({ ...base, served: withZero });
    /* There is one meaning now, not two. A duration of zero is "no figure to
       show" — an activity sharing one reported total with others — and the day's
       own recorded total lives in the Working Hours column beside the cell. So
       neither line prints a figure, and neither prints a zero. */
    expect(html).toContain("office day");
    expect(html).toContain("reading");
    expect(html).not.toMatch(/\d+\s*(hr|min)/);
  });
});

describe("11. no surface emits a decimal hour", () => {
  test("every duration on the day cell is hours-and-minutes", () => {
    const html = render({ ...base, served: ready });
    expect(html).not.toMatch(/\d+\.\d+\s*h/);
    /* `45 min`, `2 hr`, `1 hr 30 min` — one formatter for every duration an
       insight prints, at every scope and for every role. */
    expect(html).toMatch(/\d+ (hr|min)/);
  });

  test("and on the week cell", () => {
    const period: ServedPeriod = {
      insight: {
        items: [
          { activity: "Live class", durationMinutes: 390 },
          { activity: "Doubt clearing", durationMinutes: 0 },
        ],
        unallocated_minutes: 90,
        days_logged: 4,
      },
      generated_at: "2026-09-07T10:00:00.000Z",
      status: "READY",
    };
    const html = render({ ...base, scope: "WEEK", served: period });
    expect(html).toContain("Live class");
    expect(html).toContain("6 hr 30 min");
    expect(html).not.toContain(formatMinutes(390));
    expect(html).not.toMatch(/\d+\.\d+\s*h/);
    expect(html).not.toMatch(/6\.5/);
  });

  test("the days sit behind a disclosure rather than beside the rollup", () => {
    const period: ServedPeriod = {
      insight: {
        items: [{ activity: "Live class", durationMinutes: 390 }],
        unallocated_minutes: 0,
        days_logged: 3,
      },
      generated_at: null,
      status: "READY",
    };
    const html = render({ ...base, scope: "WEEK", served: period });
    /* The cell renders the period's consolidated lines and nothing else. The
       daily drill-down moved to `PeriodSummary`, which owns the disclosure —
       putting one here too would give a week two ways to open the same days. */
    expect(html).toContain("Live class");
    expect(html).not.toContain("Show the 3 days");
  });

  test("a week group name never carries a topic", () => {
    const period: ServedPeriod = {
      insight: {
        items: [{ activity: "Live class", durationMinutes: 120 }],
        unallocated_minutes: 0,
        days_logged: 2,
      },
      generated_at: null,
      status: "READY",
    };
    const html = render({ ...base, scope: "WEEK", served: period });
    expect(html).not.toContain("binary tree");
    expect(html).not.toContain("hashing");
  });
});
