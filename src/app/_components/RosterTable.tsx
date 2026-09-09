"use client";

/**
 * The roster, as an overview.
 *
 * ── Why this replaced the per-period sheet on the roster page ─────────────
 * `ManagerSheet` puts four raw fields — Deliverable, Quantity, Working Hours,
 * Remarks — under every period on screen, for every person. That is the DAY's
 * question ("what exactly happened") asked across a whole roster, and on a week
 * it is twenty-eight columns wide before the first name is read.
 *
 * The roster page answers a different question: who needs looking at. So it
 * carries one row per person with the six things that decide that — hours,
 * coverage, what the work was, what is missing — and the raw fields live one
 * click away on Instructor Details, which is the screen built to show them.
 *
 * ── Nothing was dropped, only relocated ───────────────────────────────────
 * `ManagerSheet` is untouched and still renders the detailed sheet; the CSV
 * export is untouched and still carries the client's own column layout, built
 * by `buildDayRow` from its own fetch. This table does not have to mirror the
 * export, and deliberately does not.
 *
 * ── It computes nothing ───────────────────────────────────────────────────
 * Hours, coverage and the activity lines all arrive from the server. The only
 * derived thing here is which two lines fit in a cell.
 */

import Link from "next/link";
import {
  ButtonLink,
  Table,
  TableWrap,
  TBody,
  TD,
  THead,
  TR,
  Avatar,
} from "@/app/_components/ui";
import { CoverageRing } from "@/app/_components/CoverageRing";
import {
  IconAnalytics,
  IconCalendar,
  IconLearning,
  IconReport,
  IconUsers,
} from "@/app/_components/icons";
import {
  coverageLabel,
  formatInsightDuration,
  summaryLines,
  type Coverage,
} from "@/app/_components/PeriodSummary";
import { coverageState } from "@/domain/worklog-coverage";
import type { ServedPeriod, ServedDay } from "@/app/_components/DayInsightCell";
import type { Column, SortDirection } from "@/app/_components/ui";
import { formatDayAs } from "@/app/_lib/format";

/** How many activity lines a row shows before it says how many it is hiding. */
const ROW_LINES = 2;
const shortDay = (iso: string) => formatDayAs(iso, { weekday: "short", day: "numeric", month: "short" });

export type RosterPerson = {
  instructorId: string;
  name: string;
  email?: string | null;
  avatarUrl?: string | null;
  employeeCode: string | null;
  /** Present for an admin's network view; absent on a manager's own roster. */
  managerName?: string | null;
  universityName?: string | null;
  /** Minutes, as the sheet's hours column counts them. */
  recordedMinutes: number;
};

export function RosterTable({
  people,
  coverage,
  insights,
  level,
  detailHref,
  showOrganisation = false,
  sort,
  onSort,
}: {
  people: RosterPerson[];
  coverage: Record<string, Coverage | null>;
  /** Whatever the read-only bulk endpoint returned, keyed by instructor. */
  insights: Record<string, ServedPeriod | ServedDay | undefined>;
  level: "DAY" | "WEEK" | "MONTH";
  /** Where View Details goes — the role's own instructor route. */
  detailHref: (instructorId: string) => string;
  /** Manager and University columns. An admin sees the network; a manager
   *  sees one university and their own roster, where both would be constant. */
  showOrganisation?: boolean;
  sort?: { key: string; direction: SortDirection };
  onSort?: (key: string) => void;
}) {
  const columns: Column[] = [
    { label: "Instructor", sortKey: "name" },
    ...(showOrganisation
      ? [{ label: "Manager" } as Column, { label: "University" } as Column]
      : []),
    { label: "Total Hours", align: "right", sortKey: "total" },
    { label: "Worklog Coverage" },
    { label: "Main Work" },
    ...(level === "DAY" ? [] : [{ label: "Missing Days" } as Column]),
    { label: "Action" },
  ];

  return (
    <TableWrap>
      <Table caption="Everyone on the roster, with what they recorded in this period." stickyFirstColumn={false}>
        <THead columns={columns} sort={sort} onSort={onSort} />
        <TBody>
          {people.map((person) => {
            const cover = coverage[person.instructorId] ?? null;
            const served = insights[person.instructorId];
            const period = served as ServedPeriod | undefined;
            const items = period?.insight?.items ?? [];
            const lines =
              period?.status === "READY" && level !== "DAY"
                ? summaryLines(items, level === "MONTH" ? "MONTH" : "WEEK")
                : [];
            const shown = lines.slice(0, ROW_LINES);
            const rest = lines.length - shown.length;
            const missing = cover?.missingDates ?? [];
            const state = coverageState(cover);
            const pct =
              cover && cover.expectedDays
                ? Math.round((cover.coveredDays / cover.expectedDays) * 100)
                : null;

            return (
              <TR key={person.instructorId}>
                {/* Identity. The avatar is the record's own picture or their
                    initials — never a generated face. */}
                <TD strong>
                  <span className="flex items-center gap-3">
                    <Avatar name={person.name} avatarUrl={person.avatarUrl ?? null} size={44} />
                    <span className="min-w-0">
                      <Link
                        href={detailHref(person.instructorId)}
                        className="block truncate text-[0.97rem] font-bold text-ref-ink hover:text-ref-primary hover:underline"
                      >
                        {person.name}
                      </Link>
                      <span className="block truncate text-[0.82rem] font-normal text-ref-ink-3">
                        {person.email ?? person.employeeCode ?? "—"}
                      </span>
                    </span>
                  </span>
                </TD>

                {showOrganisation ? (
                  <>
                    {/* Null is a real state — nobody has placed them yet — and
                        it is said rather than left blank. */}
                    <TD>{person.managerName ?? "Unassigned"}</TD>
                    <TD>{person.universityName ?? "—"}</TD>
                  </>
                ) : null}

                <TD align="right" strong>
                  {formatInsightDuration(person.recordedMinutes) || "0 hr"}
                </TD>

                {/* Two counts and a ring, never a score on its own. The ring
                    carries the percentage; the counts say what it is of. */}
                <TD>
                  <span className="flex items-center gap-2.5">
                    <CoverageRing coverage={cover} size={40} showPercent={false} />
                    <span className="min-w-0">
                      <span className="tabular block text-[0.97rem] font-bold text-ref-ink">
                        {coverageLabel(cover, period?.insight?.days_logged ?? 0)}
                      </span>
                      <span className="block text-[0.82rem] text-ref-ink-3">
                        {state === "UNKNOWN"
                          ? "no schedule set"
                          : pct !== null
                            ? `${pct}% coverage`
                            : "—"}
                      </span>
                    </span>
                  </span>
                </TD>

                {/* What the period was about, from the stored insight. EMPTY and
                    PENDING mean different things and are not collapsed into one
                    dash. */}
                <TD>
                  {level === "DAY" ? (
                    <span className="text-subtle">Open the day to read it</span>
                  ) : shown.length > 0 ? (
                    <ul className="space-y-1.5">
                      {shown.map((line, i) => {
                        const time = formatInsightDuration(line.minutes);
                        return (
                          <li
                            key={`${line.head}-${i}`}
                            className="flex items-center gap-2.5 leading-snug text-ref-ink"
                          >
                            <span
                              aria-hidden
                              className={`grid size-6 shrink-0 place-items-center rounded-[0.4rem] ${WORK_CHIP[i % WORK_CHIP.length]}`}
                            >
                              {(() => {
                                const Glyph = WORK_ICON[i % WORK_ICON.length];
                                return <Glyph size={16} />;
                              })()}
                            </span>
                            <span className="font-medium">{line.head}</span>
                            {time ? (
                              <span className="tabular text-ref-ink-2">&mdash; {time}</span>
                            ) : null}
                          </li>
                        );
                      })}
                      {rest > 0 ? (
                        <li className="pl-8 text-[0.8rem] text-ref-ink-3">+{rest} more</li>
                      ) : null}
                    </ul>
                  ) : period?.status === "EMPTY" ? (
                    <span className="text-subtle">No worklogs submitted</span>
                  ) : period?.status === "FAILED" ? (
                    <span className="text-subtle">Insight unavailable</span>
                  ) : (
                    <span className="text-subtle">Pending</span>
                  )}
                </TD>

                {/* ── One date, or a count ──────────────────────────────────
                    Three dates and a "+3" made this the widest cell in the row,
                    and the width it took came out of Main Work beside it —
                    whose lines then wrapped and left their durations orphaned
                    on a line of their own.

                    The render shows a single date. A period missing more than
                    one says how many instead: the pill exists to say whether to
                    look, and the dates themselves are on the instructor's own
                    page, one click away. */}
                {level === "DAY" ? null : (
                  <TD>
                    {missing.length === 0 ? (
                      <span className="text-subtle">&mdash;</span>
                    ) : (
                      <span className="inline-flex whitespace-nowrap rounded-full bg-ref-danger-soft px-3 py-1 text-[0.8rem] font-semibold text-ref-danger">
                        {missing.length === 1
                          ? `Missing ${shortDay(missing[0]!)}`
                          : `${missing.length} days missing`}
                      </span>
                    )}
                  </TD>
                )}

                {/* One action, and it is the one that exists. The reference also
                    shows a row checkbox and an overflow menu; neither has any
                    behaviour behind it in this product, so neither is drawn. */}
                <TD>
                  <ButtonLink
                    href={detailHref(person.instructorId)}
                    variant="secondary"
                    size="sm"
                    aria-label={`View ${person.name}'s worklog details`}
                  >
                    View Details
                  </ButtonLink>
                </TD>
              </TR>
            );
          })}
        </TBody>
      </Table>
    </TableWrap>
  );
}

/** The reference cycles pastel chips down a Main Work cell. */
/* The glyph cycles with the colour, in step with `WORK_CHIP`. These activity
   names come out of the extraction and are not a fixed vocabulary, so an icon
   cannot claim to MEAN teaching or learning the way the render's fixed set
   does — but every row carrying the same lightbulb read as unfinished. */
const WORK_ICON = [IconLearning, IconUsers, IconReport, IconCalendar, IconAnalytics];

const WORK_CHIP = [
  "bg-ref-primary-soft text-ref-primary",
  "bg-ref-success-soft text-ref-success",
  "bg-ref-purple-soft text-ref-purple",
];
