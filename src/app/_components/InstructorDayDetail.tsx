"use client";

/**
 * One day, in full.
 *
 * ── When this is drawn instead of the table ───────────────────────────────
 * When the Day view's range resolves to exactly ONE date. That is the same
 * rule Week and Month already follow: one period gets the detailed reading, a
 * range of them gets the compact table. A table is the right shape for
 * comparing ten days and the wrong shape for reading one — five columns and a
 * single row, with the day's own note and its reading pushed off to the side.
 *
 * The multi-day table is untouched and still renders for every other range,
 * with its search, its pager, and its per-day edit and delete.
 *
 * ── It owns no behaviour ──────────────────────────────────────────────────
 * Every action here is a callback into the page that already implements it:
 * the same edit dialog, the same delete, the same day-note endpoint. Nothing
 * is reimplemented, so nothing can drift from the table's version of it.
 */

import { useEffect, useState } from "react";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Field,
  StatTile,
  Table,
  TableWrap,
  TBody,
  TD,
  THead,
  TR,
  inputClass,
} from "@/app/_components/ui";
import { CoverageRing } from "@/app/_components/CoverageRing";
import { DayInsightCell } from "@/app/_components/DayInsightCell";
import {
  coverageLabel,
  coverageMetricLabel,
  formatInsightDuration,
  type Coverage,
} from "@/app/_components/PeriodSummary";
import { NOTHING, workingHours } from "@/domain/worklog-report";
import type { DayRow } from "@/domain/worklog-day-rows";
import {
  IconClock,
  IconDeliverable,
  IconInsight,
  IconOverview,
} from "@/app/_components/icons";
import { HeroIllustration } from "@/app/_components/HeroIllustration";

export function InstructorDayDetail({
  instructorId,
  date,
  day,
  coverage,
  note,
  noteSaving,
  onSaveNote,
  onEdit,
  onAdd,
  onDelete,
  canWrite,
}: {
  instructorId: string | null;
  date: string;
  day: DayRow;
  coverage: Coverage | null;
  /** The stored note for this date, or "" when there is none. */
  note: string;
  noteSaving: boolean;
  onSaveNote: (next: string) => void;
  onEdit: () => void;
  onAdd: () => void;
  onDelete: () => void;
  /** False for a date the calendar has not reached. */
  canWrite: boolean;
}) {
  const [draft, setDraft] = useState(note);
  /* The stored note arrives after the first render, and changes when the reader
     steps to another date. Syncing state to data that comes from outside React
     is what an effect is for; deriving it during render would discard whatever
     the person had already typed into the box. */
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft(note);
  }, [note, date]);

  const filed = day.days.length > 0;

  return (
    <div className="mt-5 flex flex-col gap-5">
      {/* ── The day's figures ────────────────────────────────────────────
          Hours and deliverables come straight off the day's own rows — the
          same numbers the table below totals. Coverage is the deterministic
          read, so a single date shows 1 / 1 or 0 / 1 rather than a percentage
          of one thing.

          The reference carries a third tile, "Daily Goal 8 hr / 8 hr". It is
          not drawn: the denominator is the university's configured capacity for
          that date, which lives in the analytics engine and is not exposed to
          this screen. A goal invented here would be a target nobody set. */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <StatTile
          icon={<IconClock size={20} />}
          chip="primary"
          label="Total Working Hours"
          value={formatInsightDuration(day.totalMinutes) || "0 hr"}
        />
        <StatTile
          icon={<IconDeliverable size={20} />}
          chip="success"
          label="Deliverables Recorded"
          value={day.days.length}
          hint={day.days.length === 1 ? "entry on this day" : "entries on this day"}
        />
        <StatTile
          icon={<IconOverview size={20} />}
          chip="neutral"
          label={coverageMetricLabel(coverage)}
          value={coverageLabel(coverage, filed ? 1 : 0)}
          trailing={<CoverageRing coverage={coverage} />}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        {/* ── What was written ──────────────────────────────────────────── */}
        <Card>
          <CardHeader
            title="Worklog Details"
            description="A detailed breakdown of your activities for this day."
            actions={
              canWrite ? (
                <Button size="sm" variant="secondary" onClick={onAdd}>
                  + Add Entry
                </Button>
              ) : null
            }
          />
          {!filed ? (
            <EmptyState
              title={day.state === "future" ? "This day has not happened yet" : "No worklog submitted"}
              description={
                day.state === "future"
                  ? "Come back once the day has started."
                  : "Nothing was recorded for this date."
              }
              action={
                canWrite ? (
                  <Button size="sm" onClick={onAdd}>
                    Write this day up
                  </Button>
                ) : null
              }
            />
          ) : (
            <>
              <TableWrap maxHeight="34rem">
                <Table caption="What was recorded on this day" stickyFirstColumn={false}>
                  <THead
                    columns={[
                      { label: "#" },
                      { label: "Deliverable" },
                      { label: "Deliverable Quantity", align: "right" },
                      { label: "Working Hours", align: "right" },
                      { label: "Remarks" },
                    ]}
                  />
                  <TBody>
                    {day.days.map((d, i) => (
                      <TR key={d.id}>
                        <TD>
                          <span className="tabular text-subtle">{i + 1}</span>
                        </TD>
                        {/* Verbatim. The raw record is never parsed for
                            display — that is what makes it checkable against
                            the reading beside it. */}
                        <TD strong className="whitespace-pre-line">
                          {d.deliverable || NOTHING}
                        </TD>
                        <TD align="right">{d.deliverableQuantity ?? NOTHING}</TD>
                        <TD align="right">{workingHours(d.workingMinutes)}</TD>
                        <TD className="whitespace-pre-line">
                          {d.remarks?.trim() || NOTHING}
                        </TD>
                      </TR>
                    ))}
                  </TBody>
                </Table>
              </TableWrap>

              {/* The one total on this screen, over the rows above it. */}
              <div className="flex items-center justify-between gap-4 border-t-2 border-line bg-sunken px-4 py-3 text-sm">
                <span className="font-semibold text-content">Total</span>
                <span className="flex items-center gap-8">
                  <span className="tabular font-semibold text-content">
                    {workingHours(day.totalMinutes)}
                  </span>
                  {canWrite ? (
                    <span className="flex gap-2">
                      <Button size="sm" variant="secondary" onClick={onEdit}>
                        Edit Worklog
                      </Button>
                      <Button size="sm" variant="ghost" onClick={onDelete}>
                        Delete
                      </Button>
                    </span>
                  ) : null}
                </span>
              </div>
            </>
          )}
        </Card>

        {/* ── What was read from it ───────────────────────────────────────
            The same panel the Week and Month screens draw: the lamp beside the
            title, the period on the right, the reading on a soft blue ground,
            and the illustration flush to the bottom edge. This card used to be
            a bare heading over an unstyled list, so the one view that opens on
            a single day looked like a different product from the two beside
            it. */}
        <Card className="flex flex-col">
          <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
            <div className="flex items-center gap-2.5">
              <IconInsight size={20} className="text-ref-primary" />
              <h2 className="text-[1.05rem] font-bold tracking-tight text-ref-ink">AI Insight</h2>
            </div>
            <span className="rounded-ref-control border border-ref-line px-3 py-1.5 text-[0.82rem] font-medium text-ref-ink-2">
              Today
            </span>
          </div>
          <div className="flex flex-1 flex-col gap-4 px-6 pb-6 pt-2">
            <div className="rounded-ref-card bg-ref-blue px-4 py-4 text-[0.92rem] leading-relaxed text-ref-ink-2">
              <DayInsightCell
                instructorId={instructorId}
                scope="DAY"
                from={date}
                to={date}
                initial={null}
              />
            </div>
            <HeroIllustration
              variant="panel"
              className="-mx-6 -mb-6 mt-auto hidden h-auto w-[calc(100%+3rem)] max-w-none select-none rounded-b-ref-card object-cover object-bottom xl:block"
            />
          </div>
        </Card>
      </div>

      {/* ── The day's own note ───────────────────────────────────────────
          Written by the person, never derived. The endpoint has always
          existed and this screen has always read it; it could not be written
          from here until now, which is why a note could be seen in the Remarks
          column and not edited anywhere. */}
      {canWrite ? (
        <Card>
          <CardHeader
            title="Today's Note"
            description="Add any notes, context, or reflections about your work today."
            actions={
              <Button
                size="sm"
                disabled={noteSaving || draft === note}
                onClick={() => onSaveNote(draft)}
              >
                {noteSaving ? "Saving…" : "Save Note"}
              </Button>
            }
          />
          <CardBody>
            <Field label="Note" hint={`${draft.length}/2000`}>
              <textarea
                value={draft}
                maxLength={2000}
                rows={3}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Write your notes here…"
                className={inputClass}
              />
            </Field>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
