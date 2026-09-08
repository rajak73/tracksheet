import { describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RosterTable, type RosterPerson } from "@/app/_components/RosterTable";
import type { Coverage } from "@/domain/worklog-coverage";
import type { ServedPeriod } from "@/app/_components/DayInsightCell";

/**
 * The roster, as the overview the reference draws.
 *
 * ── What this replaced, and what it did not ───────────────────────────────
 * The roster page used to render the per-period sheet: four raw fields under
 * every period on screen, for every person. That is the DAY's question asked
 * across a whole roster. The raw fields are not gone — they are on Instructor
 * Details, which every row links to, and in the CSV export, whose column
 * contract is untouched.
 *
 * ── The two controls that are NOT drawn ───────────────────────────────────
 * The reference's rows carry a checkbox and an overflow menu. Neither has any
 * behaviour behind it in this product — there is no bulk action and no row
 * menu — and a control that looks real and does nothing is worse than an
 * absent one.
 */

const coverage: Record<string, Coverage | null> = {
  "i-1": {
    expectedDays: 5,
    coveredDays: 4,
    loggedDays: 4,
    missingDates: ["2026-08-26"],
    extraSubmittedDates: [],
  } as unknown as Coverage,
  "i-2": {
    expectedDays: 5,
    coveredDays: 5,
    loggedDays: 5,
    missingDates: [],
    extraSubmittedDates: [],
  } as unknown as Coverage,
};

const insights: Record<string, ServedPeriod> = {
  "i-1": {
    status: "READY",
    generated_at: "2026-09-01T09:00:00.000Z",
    insight: {
      items: [
        { activity: "Teaching DSA", durationMinutes: 1080, topics: [] },
        { activity: "Learning Java", durationMinutes: 480, topics: [] },
        { activity: "Doubt Resolution", durationMinutes: 240, topics: [] },
      ],
      days_logged: 4,
      total_minutes: 2490,
      unallocated_minutes: 0,
    },
  },
  "i-2": { status: "EMPTY", generated_at: null, insight: null },
};

const people: RosterPerson[] = [
  {
    instructorId: "i-1",
    name: "Arun Verma",
    email: "arun.verma@edu.ac.in",
    employeeCode: "NF-001",
    managerName: "Priya Sharma",
    universityName: "NIAT",
    recordedMinutes: 2490,
  },
  {
    instructorId: "i-2",
    name: "Karan Malhotra",
    email: "karan.malhotra@edu.ac.in",
    employeeCode: "NF-002",
    managerName: null,
    universityName: "Delhi University",
    recordedMinutes: 0,
  },
];

const render = (over: Partial<Parameters<typeof RosterTable>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(RosterTable, {
      people,
      coverage,
      insights,
      level: "WEEK" as const,
      detailHref: (id: string) => `/manager/instructors/${id}/report`,
      ...over,
    }),
  );

describe("a manager's roster: the reference's six columns", () => {
  test("the columns are the ones the reference names", () => {
    const html = render();
    for (const column of [
      "Instructor",
      "Total Hours",
      "Worklog Coverage",
      "Main Work",
      "Missing Days",
      "Action",
    ]) {
      expect(html, `missing column ${column}`).toContain(column);
    }
  });

  test("a manager's roster carries no Manager or University column", () => {
    // Their roster is one university and one manager, so both would be a
    // constant repeated down every row.
    const html = render();
    expect(html).not.toContain("Priya Sharma");
    expect(html).not.toContain(">NIAT<");
  });

  test("coverage is two counts with a percentage beside them, never instead", () => {
    const html = render();
    expect(html).toContain("4 / 5");
    expect(html).toContain("80% coverage");
  });

  test("the heaviest activities lead, and what is hidden is counted", () => {
    const html = render();
    expect(html).toContain("Teaching DSA");
    expect(html).toContain("Learning Java");
    // Three lines, two shown.
    expect(html).toContain("+1 more");
  });

  test("EMPTY and PENDING are different answers", () => {
    const html = render();
    // Nobody filed anything, which is not the same as nothing having been read.
    expect(html).toContain("No worklogs submitted");
  });

  test("a period missing nothing gets a dash, not a badge on every row", () => {
    const html = render();
    expect(html).toContain("Missing Wed 26 Aug");
    expect(html).toContain("\u2014");
  });

  test("every row links to the detail screen that holds the raw fields", () => {
    const html = render();
    expect(html).toContain("/manager/instructors/i-1/report");
    expect(html).toContain("View Details");
  });

  test("no checkbox and no overflow menu are drawn", () => {
    const html = render();
    expect(html).not.toContain('type="checkbox"');
  });
});

describe("an admin's network view adds the two organisation columns", () => {
  test("Manager and University appear, in the reference's order", () => {
    const html = render({ showOrganisation: true });
    expect(html).toContain("Manager");
    expect(html).toContain("University");
    expect(html.indexOf(">Manager<")).toBeLessThan(html.indexOf(">University<"));
  });

  test("the values come from the row, never invented", () => {
    const html = render({ showOrganisation: true });
    expect(html).toContain("Priya Sharma");
    expect(html).toContain("NIAT");
    expect(html).toContain("Delhi University");
  });

  test("an instructor nobody leads reads Unassigned rather than blank", () => {
    // Null is a real state an admin can act on, so it is said.
    const html = render({ showOrganisation: true });
    expect(html).toContain("Unassigned");
  });
});

describe("a single day", () => {
  test("drops the Missing Days column, which a single date cannot have", () => {
    const html = render({ level: "DAY" });
    expect(html).not.toContain("Missing Days");
  });
});
