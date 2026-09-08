"use client";

/**
 * An instructor's planned day.
 *
 * ── Planned only, deliberately ────────────────────────────────────────────
 * This showed planned against recorded, side by side, and marked every slot
 * with nothing logged against it. The recorded half came from `ActivityLog`,
 * which nothing has written since the worklog became one row per instructor per
 * day — so the list was permanently empty and the marking accused every slot,
 * on every day, of being unmet.
 *
 * Planned-versus-actual cannot be rebuilt from what is collected now: a
 * day-level worklog has no clock range and cannot say which slot it belongs to.
 * Rather than infer a pairing nobody recorded, the view answers the question it
 * still has an authoritative source for — what was PLANNED. What was recorded
 * is on the worklog screens, from `WorklogEntry`.
 */

import { useCallback, useState } from "react";
import {
  Alert,
  Card,
  CardList,
  CardListItem,
  EmptyState,
  ErrorState,
  Field,
  PageHeader,
  Section,
  StatusPill,
  TableSkeleton,
  inputClass,
} from "@/app/_components/ui";
import { apiGet, fetchMe, useLoad } from "@/app/_lib/api";
import { formatDate, formatTimeRange } from "@/app/_lib/format";
import { useUniversityToday } from "@/app/_lib/zone";

type Slot = {
  id: string;
  startTime: string;
  endTime: string;
  location: string | null;
  status: string;
  /* No `activityType`. The relation was dropped with the taxonomy and the route
     does not select it — this type still declared it, and the row below still
     read `.label` off it, so a single planned slot threw at render. */
  course: { code: string; title: string } | null;
};

type Schedule = {
  date: string;
  timezone: string;
  isWorkingDay: boolean;
  nonWorkingReason: string | null;
  opening: { startLocal: string; endLocal: string } | null;
  closing: { startLocal: string; endLocal: string } | null;
  slots: Slot[];
};

export default function InstructorSchedulePage() {
  /* The UNIVERSITY's today, not the browser's — the server judges every day
   * boundary in the university's zone, so a browser a day out offers a date
   * the server then refuses. See `useUniversityToday`. */
  const today = useUniversityToday();
  const [date, setDate] = useState<string | null>(null);
  const at = date ?? today;

  const load = useCallback(async (): Promise<Schedule> => {
    const me = await fetchMe();
    if (!me.user.instructorId) {
      throw new Error("No instructor profile is linked to this account.");
    }
    return apiGet<Schedule>(
      `/api/instructors/${me.user.instructorId}/schedule?date=${at}`,
      "Could not load your schedule for that date.",
    );
  }, [at]);

  const { data, error, loading, reload } = useLoad(load, at);

  const picker = (
    <Field label="Date" className="w-auto">
      <input
        type="date"
        value={at}
        onChange={(e) => setDate(e.target.value)}
        className={inputClass}
      />
    </Field>
  );

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader title="Schedule" actions={picker} />
        <TableSkeleton cols={4} />
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <PageHeader title="Schedule" actions={picker} />
        <ErrorState message="Unable to load your schedule" detail={error} onRetry={reload} />
      </div>
    );
  }
  if (!data) return null;

  return (
    <div className="space-y-8">
      <PageHeader
        title="Schedule"
        description={`${formatDate(data.date)} · times shown in ${data.timezone}`}
        actions={picker}
      />

      {!data.isWorkingDay ? (
        <Alert tone="info" title="Not a working day">
          {data.nonWorkingReason === "HOLIDAY"
            ? "This date is a university holiday, so no capacity is expected."
            : "Your university is not scheduled to open on this day."}
        </Alert>
      ) : null}

      {data.isWorkingDay && data.opening && data.closing ? (
        <Card padded>
          <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Daily opening
              </p>
              <p className="tabular mt-1 text-content">
                {data.opening.startLocal}–{data.opening.endLocal}
              </p>
            </div>
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-muted">
                Daily closing
              </p>
              <p className="tabular mt-1 text-content">
                {data.closing.startLocal}–{data.closing.endLocal}
              </p>
            </div>
            <p className="max-w-md text-xs text-muted">
              These come from your university&apos;s configuration and are recorded from Today,
              not scheduled here.
            </p>
          </div>
        </Card>
      ) : null}

      <Section title="Planned" description="Slots your manager has scheduled for this date.">
        <Card>
          {data.slots.length === 0 ? (
            <EmptyState
              title="Nothing planned for this date"
              description="Your manager plans schedule slots. You can record any activity you carry out regardless."
            />
          ) : (
            <CardList>
              {data.slots.map((s) => (
                <CardListItem
                  key={s.id}
                  /* The course the slot is for, which is what the record
                     actually names it by. It used to lead with the activity
                     type's label — a relation the taxonomy migration removed —
                     and reading `.label` off it threw on any day with a slot. */
                  title={
                    s.course ? (
                      <>
                        {s.course.title}
                        <span className="ml-2 font-normal text-muted">{s.course.code}</span>
                      </>
                    ) : (
                      "Scheduled slot"
                    )
                  }
                  subtitle={
                    <span className="tabular">
                      {formatTimeRange(s.startTime, s.endTime, data.timezone)}
                      {s.location ? ` · ${s.location}` : ""}
                    </span>
                  }
                  /* The slot's own planned status, and nothing about whether
                     it was met. A "Nothing recorded" badge used to sit here and
                     was drawn on every slot on every day — it read an array
                     that has been permanently empty since the worklog stopped
                     being clock-ranged, and so accused people of missing work
                     they had filed. */
                  trailing={<StatusPill status={s.status} />}
                />
              ))}
            </CardList>
          )}
        </Card>
      </Section>

    </div>
  );
}
