import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The manager dashboard's composition, pinned where it can drift.
 *
 * ── Why this reads source ─────────────────────────────────────────────────
 * The page is a client component built from two `useLoad` hooks;
 * `renderToStaticMarkup` runs no effects, so it renders the skeleton and
 * proves nothing about which cards exist. Source structure is the only place a
 * "these four, in this order, and not that chart" rule can be held, and this
 * codebase already reads source for exactly this kind of invariant — see
 * `reference-parity` and `timezone-boundaries`.
 *
 * The things that CANNOT be read from source — that the page renders without a
 * provider call, that the panels appear — are asserted by the Playwright
 * capture, which counts outbound provider requests and checks each heading.
 */

const read = (path: string) => readFileSync(path, "utf8");
const PAGE = "src/app/manager/dashboard/page.tsx";

/**
 * The file with its prose removed.
 *
 * Every negative assertion below has to be about what the page RENDERS. This
 * file explains at length why the trend chart and the month comparison are
 * gone, and a naive `not.toContain("vs last month")` fails on the sentence
 * saying it was removed — the comment is the evidence the rule is deliberate,
 * so the test strips comments rather than asking the code to stop explaining
 * itself.
 */
const rendered = (path: string) =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("//"))
    .join("\n");

describe("the manager dashboard's headline row", () => {
  const source = read(PAGE);

  test("carries exactly four metric cards, in the render's order", () => {
    const labels = [
      "Team Members",
      "Complete Worklogs",
      "Missing Worklogs",
      "Total Team Hours",
    ];
    let cursor = -1;
    for (const label of labels) {
      const at = source.indexOf(`label="${label}"`);
      expect(at, `missing metric card: ${label}`).toBeGreaterThan(-1);
      expect(at, `${label} is out of order`).toBeGreaterThan(cursor);
      cursor = at;
    }
    // And nothing else claims to be a fifth.
    expect((source.match(/<StatTile\b/g) ?? []).length).toBe(4);
  });

  test("each card states what its figure is of", () => {
    for (const hint of [
      'hint="Active instructors"',
      'hint="Submitted this week"',
      'hint="This week"',
    ]) {
      expect(source, `missing supporting line: ${hint}`).toContain(hint);
    }
  });

  test("the hours card carries no month comparison", () => {
    /* The row is about THIS WEEK. A "vs last month" line under a weekly figure
       is two periods in one card, which is what the previous dashboard did. */
    const code = rendered(PAGE);
    expect(code).not.toContain("vs last month");
    expect(code).not.toContain("deltaPct");
    expect(code.match(/\bdelta=/g) ?? []).toHaveLength(0);
  });
});

describe("the manager dashboard's second row", () => {
  const source = read(PAGE);

  test("Needs Attention and Team Focus sit side by side", () => {
    const attention = source.indexOf("Needs Attention");
    const focus = source.indexOf("Team Focus This Week");
    expect(attention).toBeGreaterThan(-1);
    expect(focus).toBeGreaterThan(attention);
    // One grid, two columns, the wider one first.
    expect(source).toMatch(/grid-cols-\[minmax\(0,1\.34fr\)_minmax\(0,1fr\)\]/);
  });

  test("Needs Attention draws rows, not a table", () => {
    const code = rendered(PAGE);
    /* There is exactly ONE table on this page and it is the bottom section.
       Asserting its POSITION rather than slicing the panel apart: the panel's
       boundaries move whenever its markup is edited, and a test that has to be
       re-anchored every time is a test nobody trusts. */
    const attention = code.indexOf("Needs Attention", code.indexOf("export default"));
    const recent = code.indexOf("Recent Team Activity", code.indexOf("export default"));
    /* `<Table\b`, so this does not match `<TableSkeleton` — which the panels
       legitimately render while they load. */
    const table = code.search(/<Table[\s>]/);
    expect(attention).toBeGreaterThan(-1);
    expect(recent).toBeGreaterThan(attention);
    expect(table, "the only table must be the bottom section's").toBeGreaterThan(recent);
    expect(code.match(/<Table\b/g) ?? []).toHaveLength(1);
    // Everything the render puts on an instructor row.
    for (const fragment of ["worklogs", "Missing ", "View Worklog"]) {
      expect(code, `missing ${fragment}`).toContain(fragment);
    }
  });

  test("the missing-dates pill stays on one line", () => {
    /* One or two missing days are named; three or more name the first and
       count the rest. Listing two of five wrapped the pill onto a second line
       and pushed every row taller for no extra information. */
    const code = rendered(PAGE);
    expect(code).toContain("missing.length <= 2");
    expect(code).toContain("missing.length - 1");
    expect(code).not.toContain("missing.slice(0, 2)");
  });

  test("Team Focus bars are drawn against the largest line, never a target", () => {
    // Relative width only. A denominator that was a goal would make this a score.
    const code = rendered(PAGE);
    expect(code).toContain("focusMax");
    expect(code).not.toContain("target");
    expect(code).not.toContain("score");
  });
});

describe("the manager dashboard's bottom section", () => {
  const source = read(PAGE);

  test("Recent Team Activity is the table, with the render's columns", () => {
    expect(source).toContain("Recent Team Activity");
    for (const column of ["Name", "Hours", "Coverage", "Top Work", "Last Activity"]) {
      expect(source, `missing column ${column}`).toContain(`label: "${column}"`);
    }
  });

  test("coverage is worklog coverage, stated as counts", () => {
    /* Never an attendance or performance figure. The counts come from the
       coverage service and the bar only visualises them. */
    const code = rendered(PAGE);
    expect(code).toContain("coveredDays");
    expect(code).toContain("expectedDays");
    expect(code).toContain("coverageState");
    for (const invented of ["attendance", "performance", "punctual", "rating"]) {
      expect(code.toLowerCase(), `invented metric: ${invented}`).not.toContain(invented);
    }
  });
});

describe("what the manager dashboard no longer contains", () => {
  test("the team submission overview chart is gone", () => {
    const code = rendered(PAGE);
    expect(code).not.toContain("Team submission overview");
    expect(code).not.toContain("TrendLine");
    expect(code).not.toContain("TrendPoint");
    expect(code).not.toContain("@/app/_components/charts");
  });

  test("the team members status table is gone", () => {
    const code = rendered(PAGE);
    expect(code).not.toContain("Team members status");
    expect(code).not.toContain("Today&rsquo;s status");
    expect(code).not.toContain("Employee ID");
  });
});

describe("the manager dashboard reads, and never generates", () => {
  const source = read(PAGE);

  test("both reads are the authorised, read-only endpoints", () => {
    /* `/api/manager/worklog` and its insights companion both narrow to the
       caller's own roster on the server, from the session. Neither takes an
       instructor id from this page that could widen the answer. */
    expect(source).toContain("/api/manager/worklog?from=");
    expect(source).toContain("/api/manager/worklog/insights?scope=WEEK");
    // No id is sent to the bulk endpoint, so nothing here can name somebody else.
    expect(rendered(PAGE)).not.toMatch(/insights\?scope=WEEK[^`"]*ids=/);
  });

  test("nothing on this page asks for an insight to be made", () => {
    /* The generating endpoint is `/api/instructors/[id]/insight`. A dashboard
       that touched it would start one generation per roster member per page
       view — the exact bill the bulk endpoint exists to prevent. */
    const code = rendered(PAGE);
    expect(code).not.toContain("/insight?scope=");
    expect(code).not.toContain("canGenerate");
    expect(code).not.toContain("autoGenerate");
  });

  test("Team Focus is summed here from stored lines, not asked for", () => {
    // Arithmetic over what each person's week already holds.
    expect(source).toContain('served?.status !== "READY"');
    expect(source).toContain("durationMinutes");
  });
});

describe("the manager dashboard's empty states", () => {
  const source = read(PAGE);

  test("each panel keeps its shape when it has nothing to show", () => {
    expect(source).toContain("No worklogs need attention");
    expect(source).toContain("No team activity recorded this week");
    // The empty panel is given a floor so the row does not collapse around it.
    expect(source).toMatch(/min-h-\[16rem\]/);
  });

  test("an empty Team Focus does not fall back to the old chart", () => {
    const code = rendered(PAGE);
    const start = code.indexOf("No team activity recorded this week");
    expect(start).toBeGreaterThan(-1);
    expect(code.slice(start)).not.toContain("TrendLine");
  });
});

describe("the manager dashboard's authorisation is the server's", () => {
  test("the roster endpoint still refuses anyone but a manager or admin", () => {
    const route = read("src/app/api/manager/worklog/route.ts");
    expect(route).toContain("narrowManager");
    expect(route).toMatch(/roles:\s*\[\s*"MANAGER",\s*"ADMIN"\s*\]/);
  });

  test("the bulk insight endpoint reads stored rows and calls no model", () => {
    const route = read("src/app/api/manager/worklog/insights/route.ts");
    expect(route).toContain("narrowManager");
    expect(route).toContain("readCanonicalPeriods");
    // The generator lives in `cache.ts`; this route must not reach it.
    const code = rendered("src/app/api/manager/worklog/insights/route.ts");
    expect(code).not.toContain("serveInsight");
    expect(code).not.toContain("buildPeriodRollup");
  });
});
