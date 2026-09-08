import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InstructorDetails } from "@/app/_components/InstructorDetails";

/**
 * The composition the reference screenshots specify, pinned where it can drift.
 *
 * ── Why some of these read source rather than render ──────────────────────
 * A page like the instructor dashboard is a client component built from four
 * `useLoad` hooks; `renderToStaticMarkup` runs no effects, so it renders the
 * skeleton and proves nothing about the card row. Source structure is the only
 * place a "three tiles, not four" rule can actually be held, and this codebase
 * already reads source for exactly this kind of invariant — see
 * `timezone-boundaries`.
 *
 * Components that take their data as props ARE rendered, because that is
 * stronger. See `InstructorDetails` below.
 */

const read = (path: string) => readFileSync(path, "utf8");

/* ── The instructor dashboard: three tiles ──────────────────────────────── */

describe("the instructor dashboard's metric row", () => {
  const source = read("src/app/instructor/dashboard/page.tsx");

  test("carries exactly three metric tiles, not four", () => {
    /* The reference shows three. A fourth standalone Worklog Coverage tile is
       the specific mistake this guards: coverage is a fact ABOUT the week, and
       standing it beside the week made the row read as four unrelated numbers
       instead of three answers. */
    const tiles = source.match(/<StatTile\b/g) ?? [];
    expect(tiles).toHaveLength(3);
  });

  test("the three are the ones the reference names", () => {
    for (const label of ["Today's Worklog", "Hours Logged Today", "This Week"]) {
      expect(source).toContain(`label="${label}"`);
    }
  });

  test("coverage rides on the This Week card rather than standing alone", () => {
    // The ring is passed as that tile's `trailing`, so there is exactly one
    // CoverageRing on the page and it is inside a tile.
    expect(source).toContain("trailing={<CoverageRing");
    expect((source.match(/<CoverageRing/g) ?? [])).toHaveLength(1);
  });

  test("the ring still reports counts, never a bare percentage", () => {
    // `coverageLabel` is what prints "5 / 5". A percentage on its own cannot
    // say whether that is five days of five or forty of forty.
    expect(source).toContain("coverageLabel(");
  });

  test("no judgemental prose is generated for the insight card", () => {
    for (const phrase of ["Great consistency", "Excellent", "Keep it up", "Great work"]) {
      expect(source, `found judgemental copy: ${phrase}`).not.toContain(phrase);
    }
  });
});

/* System Health's absence is pinned in `system-health-absent`, which also
   checks that the reliability machinery behind it survived. Asserting it twice
   would be two files to update the day that rule changes. */

/* ── Instructor Details: one header, identity and metrics together ──────── */

const instructor = {
  id: "i-1",
  universityId: "u-1",
  employeeCode: "NF-001",
  universityName: "NIAT",
  managerName: "Priya Sharma",
  user: { name: "Arun Verma", email: "arun@edu.ac.in", isActive: true, avatarUrl: null },
};

const detailHtml = () =>
  renderToStaticMarkup(createElement(InstructorDetails, { instructor }));

describe("the instructor details header", () => {
  test("identity and both metrics sit in one header area", () => {
    const html = detailHtml();
    // Everything the reference puts on that row.
    for (const fragment of [
      "Arun Verma",
      "NF-001",
      "NIAT",
      "Priya Sharma",
      "Manager",
      "University",
    ]) {
      expect(html, `missing ${fragment}`).toContain(fragment);
    }
    // The hours figure is labelled for the period, on the same row.
    expect(html).toContain("Total Hours");
    /* ── The coverage metric, under whichever name it has earned ──────────
     * `coverageMetricLabel` names it "Worklog Coverage" only when there IS a
     * denominator, and "Submitted Days" when the university has configured no
     * working week. A static render runs no effects, so no coverage has loaded
     * and the honest label here is the second one.
     *
     * Asserting the literal "Worklog Coverage" would have been asserting that
     * the component ignores that rule. The rule itself is pinned where it
     * lives, in the period-summary tests. */
    expect(html).toMatch(/Worklog Coverage|Submitted Days/);
  });

  test("the metrics are not a second card below the identity", () => {
    const html = detailHtml();
    /* The identity fields and the coverage figure must fall inside the SAME
       card. Measured by position: coverage appears before the card that holds
       the period tabs. */
    const coverage = html.search(/Worklog Coverage|Submitted Days/);
    const tabs = html.indexOf("aria-label=\"View\"");
    expect(coverage).toBeGreaterThan(-1);
    expect(tabs).toBeGreaterThan(-1);
    expect(coverage).toBeLessThan(tabs);
  });

  test("the three period tabs are offered", () => {
    const html = detailHtml();
    for (const tab of [">Day<", ">Week<", ">Month<"]) {
      expect(html, `missing tab ${tab}`).toContain(tab);
    }
  });

  test("a manager is offered no note editor on somebody else's day", () => {
    /* Writing an instructor's day note is restricted to the instructor and an
       admin on the server. A manager's screen must not offer a control that
       would be refused — and must not be the place that discovers the rule. */
    const html = detailHtml();
    expect(html).not.toContain("Save Note");
    expect(html).not.toContain("Today&#x27;s Note");
  });

  test("only actions this repository can perform are offered", () => {
    const html = detailHtml();
    expect(html).toContain("Quick Actions");
    expect(html).toContain("Export instructor data");
    // Not reachable from here, so not drawn.
    expect(html).not.toContain("Add Note");
    expect(html).not.toContain("Contact");
  });
});
