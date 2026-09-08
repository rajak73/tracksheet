import { describe, expect, test } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InstructorDayDetail } from "@/app/_components/InstructorDayDetail";
import { buildDayRow, type DayEntry } from "@/domain/worklog-day-rows";
import type { Coverage } from "@/domain/worklog-coverage";

/**
 * One day, drawn in full.
 *
 * ── The rule this proves ──────────────────────────────────────────────────
 * Day follows the same shape Week and Month already do: exactly ONE period gets
 * the detailed reading, several get the compact table. A table is right for
 * comparing ten days and wrong for reading one — five columns and a single row,
 * with the day's note and its reading pushed off to the side.
 *
 * Rendering is the only place this can be checked. No server response differs
 * between the two layouts; both read the same rows.
 *
 * Nothing here can reach a provider: `renderToStaticMarkup` runs no effects, so
 * the insight cell mounts without fetching.
 */

const DATE = "2026-09-02";
const TODAY = "2026-09-02";

const entry = (over: Partial<DayEntry> = {}): DayEntry => ({
  id: "d-1",
  logDate: DATE,
  deliverable: "Took DSA class",
  deliverableQuantity: "2",
  workingMinutes: 240,
  remarks: null,
  source: "NATIVE",
  ...over,
});

const dayWith = (entries: DayEntry[], today = TODAY) =>
  buildDayRow({ key: DATE, label: DATE, dates: [DATE], days: entries, today });

const coverage: Coverage = {
  expectedDays: 1,
  coveredDays: 1,
  loggedDays: 1,
  missingDates: [],
  extraSubmittedDates: [],
} as unknown as Coverage;

const render = (props: Partial<Parameters<typeof InstructorDayDetail>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(InstructorDayDetail, {
      instructorId: "i-1",
      date: DATE,
      day: dayWith([entry(), entry({ id: "d-2", deliverable: "Doubt session", workingMinutes: 120 })]),
      coverage,
      note: "",
      noteSaving: false,
      onSaveNote: () => {},
      onEdit: () => {},
      onAdd: () => {},
      onDelete: () => {},
      canWrite: true,
      ...props,
    }),
  );

describe("a single day renders the reference layout", () => {
  test("the four raw columns are the ones the form collects", () => {
    const html = render();
    for (const column of ["Deliverable", "Deliverable Quantity", "Working Hours", "Remarks"]) {
      expect(html, `missing column ${column}`).toContain(column);
    }
  });

  test("the raw text is printed verbatim, never interpreted", () => {
    const html = render();
    // What was typed is what is shown. That is the whole reason the reading
    // beside it can be checked against anything.
    expect(html).toContain("Took DSA class");
    expect(html).toContain("Doubt session");
  });

  test("Worklog Details and AI Insight are both sections, side by side", () => {
    const html = render();
    expect(html).toContain("Worklog Details");
    expect(html).toContain("AI Insight");
    // The reading is a section of its own here, not a cell at the end of a row.
    expect(html.indexOf("Worklog Details")).toBeLessThan(html.indexOf("AI Insight"));
  });

  test("the day's total is stated once, over the rows above it", () => {
    const html = render();
    expect(html).toContain("Total");
    // 240 + 120 minutes, in the raw column's own format.
    expect(html).toContain("06h 00m");
  });

  test("the write actions are the page's existing ones", () => {
    const html = render();
    expect(html).toContain("Edit Worklog");
    expect(html).toContain("Add Entry");
    expect(html).toContain("Delete");
  });

  test("the day note is offered, because the endpoint exists", () => {
    // `PATCH .../worklog/notes` has always existed and this screen has always
    // READ it. Until now it could not be written from anywhere, so a note could
    // be seen in the Remarks column and edited nowhere.
    const html = render({ note: "Lab overran by an hour." });
    expect(html).toContain("Today&#x27;s Note");
    expect(html).toContain("Save Note");
  });

  test("coverage is two counts, never a bare percentage", () => {
    const html = render();
    expect(html).toContain("1 / 1");
  });
});

describe("what a day with nothing on it says", () => {
  test("a passed day says nobody filed it, and offers the fix", () => {
    const html = render({ day: dayWith([]) });
    expect(html).toContain("No worklog submitted");
    expect(html).toContain("Write this day up");
  });

  test("a day that has not happened is not somebody's omission", () => {
    // "missing" and "not yet" are different answers and must not collapse into
    // one dash — the distinction is load-bearing across this product.
    const html = render({ day: dayWith([], "2026-09-01"), canWrite: false });
    expect(html).toContain("This day has not happened yet");
    expect(html).not.toContain("No worklog submitted");
  });

  test("a day the calendar has not reached offers no write controls", () => {
    const html = render({ day: dayWith([], "2026-09-01"), canWrite: false });
    expect(html).not.toContain("Edit Worklog");
    expect(html).not.toContain("Save Note");
  });
});
