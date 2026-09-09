import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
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

  test("carries exactly three metric cards, not four", () => {
    /* The reference shows three. A fourth standalone Worklog Coverage tile is
       the specific mistake this guards: coverage is a fact ABOUT the week, and
       standing it beside the week made the row read as four unrelated numbers
       instead of three answers.

       Two of the three are hand-composed `Card`s because the reference gives
       them internals a generic tile has no slot for — a tinted panel behind
       today's state, and the ring beside the week — so the row is counted by
       its labels rather than by one component name. */
    const labels = ["Today&rsquo;s Worklog", "Hours Logged Today", "This Week"];
    for (const label of labels) expect(source, `missing ${label}`).toContain(label);
    // And nothing else claims to be a fourth metric in that row.
    expect((source.match(/<StatTile\b/g) ?? []).length).toBeLessThanOrEqual(1);
  });

  test("coverage rides on the This Week card rather than standing alone", () => {
    // Exactly one ring on the page, and it sits inside the week's own card.
    expect((source.match(/<CoverageRing/g) ?? [])).toHaveLength(1);
    const week = source.indexOf("This Week");
    const ring = source.indexOf("<CoverageRing");
    expect(week).toBeGreaterThan(-1);
    expect(ring).toBeGreaterThan(week);
  });

  test("the ring still reports counts, never a bare percentage", () => {
    // `coverageLabel` is what prints "5 / 5". A percentage on its own cannot
    // say whether that is five days of five or forty of forty.
    expect(source).toContain("coverageLabel(");
  });

  test("the hero band is present, with the illustration", () => {
    // The reference opens on it; omitting it was called out explicitly.
    expect(source).toContain("HeroIllustration");
    expect(source).toContain("Grow");
  });

  test("no judgemental prose is generated for the insight card", () => {
    for (const phrase of ["Great consistency", "Excellent", "Keep it up", "Great work"]) {
      expect(source, `found judgemental copy: ${phrase}`).not.toContain(phrase);
    }
  });
});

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

/* ── The reference visual system ─────────────────────────────────────────── */

describe("the reference design tokens are the single source", () => {
  const css = read("src/app/globals.css");

  test("every token the brief names exists", () => {
    for (const token of [
      "--ref-page-bg", "--ref-sidebar-bg", "--ref-surface", "--ref-surface-blue",
      "--ref-primary", "--ref-primary-hover", "--ref-primary-soft",
      "--ref-text-primary", "--ref-text-secondary", "--ref-text-muted",
      "--ref-border", "--ref-table-header",
      "--ref-success", "--ref-success-soft", "--ref-warning", "--ref-warning-soft",
      "--ref-danger", "--ref-danger-soft", "--ref-purple", "--ref-purple-soft",
      "--ref-shadow",
    ]) {
      expect(css, `missing ${token}`).toContain(token);
    }
  });

  test("the reference geometry is centralised, not scattered", () => {
    // Sidebar width, header height and the page gutters live once.
    for (const token of ["--ref-sidebar-w", "--ref-header-h", "--ref-page-x", "--ref-radius-card"]) {
      expect(css, `missing ${token}`).toContain(token);
    }
  });
});

describe("no implementation language reaches the screen", () => {
  const walkAll = (dir: string, out: string[] = []): string[] => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        if (name === "generated") continue;
        walkAll(path, out);
        continue;
      }
      if (/\.tsx$/.test(path)) out.push(path);
    }
    return out;
  };

  test("the reader's own vocabulary is never rendered", () => {
    /* "This period could not be read" and "Couldn't reach the reader" describe
       the extraction pipeline, which is not a thing a university administrator
       has any way to act on. An unavailable summary is reported as unavailable;
       the reason belongs in the server log. */
    /* Scoped to the INSIGHT reader's vocabulary. "That image could not be
       read" on an avatar upload and "The file could not be read" on the CSV
       importer are about a file the person just chose — actionable, and
       nothing to do with the extraction pipeline. */
    const banned = ["reach the reader", "period could not be read", "Could not be read"];
    const offenders: string[] = [];
    for (const file of walkAll("src/app")) {
      const source = readFileSync(file, "utf8");
      for (const phrase of banned) {
        // Only what is RENDERED — a comment explaining the rule is fine.
        const rendered = source
          .split("\n")
          .filter((l) => !l.trimStart().startsWith("*") && !l.trimStart().startsWith("//"))
          .join("\n");
        if (rendered.includes(phrase)) offenders.push(`${file}: ${phrase}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("the activity feed does not glue a verb to a constant label", () => {
    // `label` is the literal 'Recorded work', so "recorded {label}" rendered as
    // "recorded Recorded work".
    const source = read("src/app/admin/dashboard/page.tsx");
    expect(source).not.toContain("recorded {r.label}");
  });
});
