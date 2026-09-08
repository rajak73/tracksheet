/**
 * The day's insight: summarised once, then served from storage.
 *
 * ── Why this is not `serveInsight` ────────────────────────────────────────
 * `serveInsight` caches a generated payload against a context hash, which is
 * the right shape for a week. A day already has a table of its own with its own
 * hash, its own status and its own record of why a generation was refused.
 * Routing days through the insight cache as well would store one answer in two
 * places, keyed by two hashes, and the day they disagree the screen shows
 * whichever was read first.
 *
 * So the day path is the same shape as `serveInsight` — cache first, then the
 * read-only gate, then a single-flight generation — over `DayExtraction`.
 */
import { prisma } from "@/server/db";
import { Prisma } from "@/generated/prisma/client";
import {
  buildCanonicalContext,
  canonicalJson,
  contextHash,
  modelId,
  PROMPT_VERSION_EXTRACT,
  stableStringify,
} from "./context";
import { generationModeFor, type ViewerRole } from "./access";
import { parseActivities } from "@/domain/worklog-activities";
import { toDateOnly } from "@/server/time/workday";
import {
  labelText,
  structureActivity,
  type ActivityStructure,
  type InsightItem,
  type ProviderCall,
  type SummaryDayInput,
} from "./worklog-summary";
import {
  readCanonicalDays,
  readItems,
  unallocatedFrom,
  type CanonicalDayInsight,
  type InsightStatus,
} from "./canonical";
import { aiInsightsDisabled } from "@/server/ai/kill-switch";

/**
 * What a day's cell renders.
 *
 * The same shape the shared reader produces, because a viewer's page and a
 * roster's bulk read must not be able to disagree about a day. `scope` is added
 * for the single-day endpoint's own contract.
 */
export type ServedDayInsight = CanonicalDayInsight & {
  scope: { type: "DAY"; period_start: string; period_end: string };
};

/** What the summariser is sent: the day exactly as it was filed. */
export type DayRow = {
  log_date: string;
  deliverable: string | null;
  deliverable_quantity: string | null;
  working_minutes: number | null;
  remarks: string | null;
  activities?: unknown;
};

/**
 * One day, in the shape the prompt describes.
 *
 * A day entered as rows becomes one activity per row, carrying the quantity and
 * duration the instructor typed against it. A day written as free text becomes
 * a single activity holding the whole text: the model is expected to find the
 * several activities inside it, which is the case the prompt exists for.
 */
export function toSummaryDay(row: DayRow): SummaryDayInput {
  const rows = parseActivities(row.activities);
  const remarks = row.remarks ?? "";

  if (rows && rows.length > 0) {
    return {
      date: row.log_date,
      activities: rows.map((r) => ({
        text: r.description,
        quantity: r.quantity,
        hours: Math.floor(r.minutes / 60),
        minutes: r.minutes % 60,
        /* The note written against THIS row. The day's own remarks are below
           and stay there: a remark about the day is not a fact about any one
           activity in it, and pinning it to each would put "left early" into
           the label for a morning class. */
        remark: r.remark ?? null,
      })),
      remarks,
    };
  }

  const text = [row.deliverable, row.deliverable_quantity]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join(" — ");

  /* A free-text day is one activity holding the whole day's words, so the
     day's own recorded total is its duration — there is nothing else it could
     be. If the model reads several activities out of that text they share the
     one figure, and the caller gives none of them a duration rather than
     inventing a split. */
  const recorded = row.working_minutes ?? 0;
  return {
    date: row.log_date,
    activities: text
      ? [{ text, quantity: null, hours: Math.floor(recorded / 60), minutes: recorded % 60, remark: null }]
      : [],
    remarks,
  };
}

/** The day as the hash sees it. Nothing derived, nothing tidied. */
export function canonicalDay(row: DayRow): string {
  return stableStringify({
    deliverable: row.deliverable,
    deliverable_quantity: row.deliverable_quantity,
    working_minutes: row.working_minutes,
    activities: row.activities ?? null,
    remarks: row.remarks,
  });
}

/**
 * Summarise a day, writing the result once.
 *
 * Single-flight on `(instructorId, logDate)` through a transaction-scoped
 * advisory lock: two viewers opening the same uncached day would otherwise both
 * pay for it. A database lock rather than an in-process one, because the app
 * runs more than one instance.
 */
type SummariseInput = {
  instructorId: string;
  logDate: Date;
  row: DayRow;
  sourceHash: string;
  call?: ProviderCall;
  /**
   * Try again even though the stored row already matches this source.
   *
   * ── Why a FAILED row would otherwise never be retried ─────────────────
   * A failure is written with the SAME source hash as the reading that failed —
   * it has to be, or the row could not describe which version of the day it
   * failed on. But that makes it "current" by the only test anything applies,
   * so every later call short-circuits on it and returns the failure. A day
   * whose provider was briefly down was therefore stuck for ever: the worklog
   * never changed, so the hash never changed, so nothing ever asked again.
   *
   * Set ONLY by reconciliation, and only for failures worth another attempt.
   * Leaving it off everywhere else is deliberate: a page read or a save that
   * changed nothing must not re-run a failing day, or a broken provider is
   * asked again by every viewer of every roster.
   */
  retryFailed?: boolean;
};

/**
 * Refreshes already running in THIS process, keyed by day and source.
 *
 * The database lock below is what makes two instances safe. This is only about
 * the same instance being asked twice — a save and a page view landing
 * together, or a reconciliation pass meeting a live edit — and it turns the
 * second ask into a wait on the first rather than a second set of provider
 * calls for an identical question.
 */
const inFlight = new Map<string, Promise<Awaited<ReturnType<typeof generateDay>>>>();

/**
 * Summarise a day, unless it is already current.
 *
 * Returns null when the result was DISCARDED because the worklog changed while
 * it was being computed. That is not a failure: the save which changed it
 * scheduled its own refresh, and that one owns the answer. Callers treat null
 * as "no current insight yet", which is a state every reader already renders.
 */
export async function summariseDay(input: SummariseInput) {
  const existing = await prisma.dayExtraction.findUnique({
    where: { instructorId_logDate: { instructorId: input.instructorId, logDate: input.logDate } },
  });
  if (existing && isCurrent(existing, input)) return existing;

  /* ── The emergency stop ─────────────────────────────────────────────────
   * Checked HERE because every path that generates a day passes through this
   * function: the save-time refresh, the reconciler, the period rollup and a
   * reader asking for a day that has none. One check, and no path around it.
   *
   * Checked AFTER the currentness test above, so a day that already has its
   * answer still returns it — switching model calls off must not take away the
   * readings that have already been paid for.
   *
   * Returns null rather than the stale row: null is what this function already
   * means by "no current insight yet", and every reader renders it as Pending.
   * Nothing is written, nothing is deleted, and no FAILED row is recorded —
   * a day whose insight was never attempted has not failed. */
  if (aiInsightsDisabled()) return null;

  /* The retry flag is part of the identity: a reader's ordinary call and a
     reconciliation retry of the same day are different questions, and sharing
     one promise between them would let the reader's call — which must not
     re-run a failure — receive the retry's answer, or worse, suppress it. */
  const key = `${input.instructorId}\u0000${dayKey(input.logDate)}\u0000${input.sourceHash}\u0000${input.retryFailed ? "retry" : "read"}`;
  const running = inFlight.get(key);
  if (running) return running;

  const started = generateDay(input, existing).finally(() => inFlight.delete(key));
  inFlight.set(key, started);
  return started;
}

const dayKey = (date: Date) => date.toISOString().slice(0, 10);

/**
 * Whether a stored row already answers this question.
 *
 * The hash decides, except for a failure the caller has asked to retry — see
 * `retryFailed`. A READY row matching the hash is always the answer.
 */
const isCurrent = (
  row: { sourceHash: string; status: string },
  input: { sourceHash: string; retryFailed?: boolean },
) =>
  row.sourceHash === input.sourceHash &&
  !(input.retryFailed === true && row.status === "FAILED");

/**
 * The work itself — and deliberately NOT inside a transaction.
 *
 * ── Why the model no longer runs inside the lock ──────────────────────────
 * It used to. The advisory lock, the reads, both provider stages and the write
 * all sat in one `$transaction` with a sixty-second timeout, so every refresh
 * in flight held a database connection for as long as the provider took to
 * answer. That is a connection pool measured in single digits being held by
 * work that is entirely network-bound, and a shift full of instructors saving
 * at five o'clock would exhaust it — the symptom being "Unable to start a
 * transaction in the given time" on requests that have nothing to do with AI.
 *
 * So the slow half runs with no connection held at all, and the database is
 * touched twice: once to read what can be reused, and once, briefly, to write.
 */
async function generateDay(
  input: SummariseInput,
  existing: { items: unknown; status: string } | null,
) {
  {
      /* What the last normalisation settled, read before the work rather than
         inside a lock during it. Reusing a stale template is harmless: the
         write below refuses to land if the source has moved on. */
      const fresh = existing;

      const day = toSummaryDay(input.row);
      /* The day's own recorded total, which every minute below is accounted
         against. Named here rather than inside `toSummaryDay`, where it used to
         live: the FAILED branch already referred to it and there was nothing
         bound to the name, so a day that could not be read threw a
         ReferenceError instead of being written as FAILED — and the caller
         swallows throws, so the day stayed Pending for ever. */
      const recorded = input.row.working_minutes ?? 0;

      /* ── What the last normalisation already settled ──────────────────
       *
       * Keyed on the RAW TEXT of the line it came from, not its position. A
       * day's hash covers everything about the day, so any edit at all makes
       * the whole day stale and brings us here — but most edits change no
       * words: a duration corrected, a quantity fixed, a row deleted, three
       * rows reordered. Re-reading unchanged sentences would be paying a model
       * to answer a question it has already answered.
       *
       * Position was the obvious key and is the wrong one. Rows carry no id, so
       * an insert or a reorder shifts every index after it and would invalidate
       * work nobody touched. The words are the identity, because the words are
       * the entire input Stage A gets. */
      /* Grouped by OCCURRENCE first, then keyed by the words.
      
         `sourceText` alone is not an identity: a day may hold the same sentence
         twice with different durations, and flattening both occurrences into one
         list made every row look like a multi-phrase row — which zeroed every
         duration and lost the day. So the previous items are regrouped into the
         row each came from, and one such group becomes the template for any row
         with those words. */
      const byOccurrence = new Map<string, InsightItem[]>();
      for (const item of readItems(fresh?.items)) {
        if (!item.sourceText) continue;
        const slot = `${item.sourceIndex ?? 0}\u0000${item.sourceText}`;
        byOccurrence.set(slot, [...(byOccurrence.get(slot) ?? []), item]);
      }
      const templateByText = new Map<string, InsightItem[]>();
      for (const group of byOccurrence.values()) {
        const text = group[0]!.sourceText!;
        if (!templateByText.has(text)) templateByText.set(text, group);
      }

      /* One reading per DISTINCT sentence, not per row. Two identical lines are
         the same question, and asking it twice is paying twice for one answer;
         each row still keeps its own duration below.

         Keyed on the WORDS alone, deliberately — the note is not part of the
         key here. A phrase and its action come from the sentence, and the note
         is not the sentence. Keying Stage A on the note too would re-read the
         verb every time somebody clarified what a meeting had been about, and
         re-reading a verb is the one way to lose it. Clarifying a note must
         never be able to turn Attending into Teaching, so the stage that
         decides that is never asked again. */
      const distinct = [...new Set(day.activities.map((a) => a.text))].filter(
        (text) => !templateByText.has(text),
      );
      const freshByText = new Map<string, Awaited<ReturnType<typeof labelText>>>();
      await Promise.all(
        distinct.map(async (text) => {
          freshByText.set(text, await labelText(text, input.call));
        }),
      );

      const labelled = day.activities.map((activity) => {
        const template = templateByText.get(activity.text);
        if (template) return { reused: template, fresh: null };
        return { reused: null, fresh: freshByText.get(activity.text) ?? null };
      });

      /* ── Stage B: keyed on the sentence AND the note ─────────────────────
       *
       * It gets the settled phrase, the raw text and the row's note, and
       * returns only subject, topics and subtopics — it has no field for the
       * phrase or the action, so it cannot overwrite either whatever the note
       * says. When it fails it answers with nothing.
       *
       * The structure is the half a note is allowed to change, so this is where
       * the note belongs in the key: a row whose note was edited needs asking
       * again even though its phrase has not moved, and a row whose note did
       * not change reuses what is stored. That is what makes a note edit cost
       * one Stage B call and no Stage A call at all.
       *
       * Still one call per distinct pair, not per row: two rows saying and
       * noting the same thing are one question. */
      const noteOf = (value: string | null | undefined) => (value ?? "").trim();
      const structureKey = (text: string, note: string) => `${text}\u0000${note}`;
      const NO_STRUCTURE: ActivityStructure = { subject: null, topics: [], subtopics: [] };

      const pending = new Map<
        string,
        { text: string; note: string; phrases: Array<{ activity: string }> }
      >();
      day.activities.forEach((activity, index) => {
        const note = noteOf(activity.remark);
        const result = labelled[index]!;
        /* Read once already, under this same note: the stored items carry the
           answer and there is nothing to ask. */
        if (result.reused && noteOf(result.reused[0]!.sourceRemark) === note) return;
        const phrases: Array<{ activity: string }> | null =
          result.reused ?? (result.fresh?.ok ? result.fresh.activities : null);
        if (!phrases || phrases.length === 0) return;
        const key = structureKey(activity.text, note);
        if (!pending.has(key)) pending.set(key, { text: activity.text, note, phrases });
      });

      const structureByKey = new Map<string, ActivityStructure[]>();
      await Promise.all(
        [...pending].map(async ([key, work]) => {
          structureByKey.set(
            key,
            await Promise.all(
              work.phrases.map((phrase) =>
                structureActivity(phrase.activity, work.text, input.call, work.note),
              ),
            ),
          );
        }),
      );

      const items: InsightItem[] = [];
      let failure: string | null = null;
      labelled.forEach((result, index) => {
        const source = day.activities[index]!;
        const minutes = (source.hours ?? 0) * 60 + (source.minutes ?? 0);
        const note = noteOf(source.remark);
        const key = structureKey(source.text, note);

        /* Built field by field rather than spread from whatever was stored.
           Reuse hands back a whole previous item, and spreading one would carry
           its old note forward onto a row whose note has since been deleted —
           the reading would then claim a context the instructor had removed. */
        const push = (
          phrase: { activity: string; action: string | null },
          structure: ActivityStructure,
          share: number,
        ) => {
          items.push({
            activity: phrase.activity,
            action: phrase.action,
            subject: structure.subject,
            topics: structure.topics,
            subtopics: structure.subtopics,
            durationMinutes: share,
            /* Kept so the next edit can recognise this line, tell two identical
               lines apart, and tell a changed note from an unchanged one. */
            sourceText: source.text,
            sourceIndex: index,
            ...(note === "" ? {} : { sourceRemark: note }),
          });
        };

        if (result.reused) {
          /* The words are the same; the minutes may not be, and nor may the
             note. Duration is re-attached from the row as it stands now, which
             is what makes a duration-only edit cost nothing, and the structure
             is kept only when the note it was read under is still the note on
             the row. */
          const share = result.reused.length === 1 ? minutes : 0;
          const settled = noteOf(result.reused[0]!.sourceRemark) === note;
          result.reused.forEach((item, phraseIndex) => {
            push(
              item,
              settled
                ? { subject: item.subject, topics: item.topics, subtopics: item.subtopics }
                : (structureByKey.get(key)?.[phraseIndex] ?? NO_STRUCTURE),
              share,
            );
          });
          return;
        }

        const read = result.fresh;
        if (!read || !read.ok) {
          failure ??= read ? read.reason : "no reading for this activity";
          return;
        }
        /* A line that produced several phrases had ONE duration between them.
           Splitting it would be an invention, so each phrase renders without a
           figure and the difference is reported against the day instead — see
           `unallocated` below. */
        const share = read.activities.length === 1 ? minutes : 0;
        read.activities.forEach((labelledActivity, phraseIndex) => {
          push(labelledActivity, structureByKey.get(key)?.[phraseIndex] ?? NO_STRUCTURE, share);
        });
      });

      const ok = items.length > 0;
      if (!ok) failure ??= "no activity could be labelled";

      /* ── Every recorded minute lands in exactly one of two places ─────────
       *
       * A row that produced ONE phrase carries its own minutes; a row that
       * produced several had one figure between them and carries none, because
       * splitting it would be an invention. Those unattributed minutes did not
       * stop existing — until now they were simply dropped, and a day recording
       * 6 hr 15 m across four phrases reported four activities and no time at
       * all, with the difference accounted nowhere.
       *
       * So the remainder is stored rather than discarded:
       *
       *     recorded = attributed + unallocated
       *
       * holds for every day, by construction. `max(0, …)` is belt and braces —
       * an item can only ever carry minutes its own row supplied, so the sum
       * cannot exceed the total — but a stored negative would be worse than a
       * stored zero if it ever did. */
      const attributed = items.reduce((n, item) => n + item.durationMinutes, 0);
      const unallocated = Math.max(0, recorded - attributed);

      const common = {
        sourceHash: input.sourceHash,
        rawContext: JSON.parse(canonicalDay(input.row)) as object,
        promptVersion: PROMPT_VERSION_EXTRACT,
        modelId: modelId(),
      };

      const data = ok
        ? {
            ...common,
            status: "READY" as const,
            /* The column predates the name and is reused rather than migrated:
               it has always held "the structured reading of this day", which is
               exactly what these items are. */
            items: items as unknown as Prisma.InputJsonValue,
            unallocatedMinutes: unallocated,
            summary: Prisma.DbNull,
            lastError: null,
            failureKind: null,
          }
        : {
            ...common,
            status: "FAILED" as const,
            items: [],
            unallocatedMinutes: recorded,
            summary: Prisma.DbNull,
            lastError: failure,
            failureKind: failure?.startsWith("provider") ? "provider" : "structure",
          };

      /* ── The write, and only the write, in a transaction ────────────────
       *
       * Short by construction: a lock, two reads and an upsert, with no network
       * call anywhere inside it. The timeout is correspondingly small — if this
       * cannot finish in ten seconds the database is in trouble, and waiting a
       * minute for it would only hold a connection somebody else needs. */
      const lockKey = `summary:${input.instructorId}:${dayKey(input.logDate)}`;

      return prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;

          const current = await tx.dayExtraction.findUnique({
            where: {
              instructorId_logDate: {
                instructorId: input.instructorId,
                logDate: input.logDate,
              },
            },
          });
          /* Somebody else answered the same question while this was working.
             Their row is this row; writing it again would change nothing —
             unless this IS the retry of that row's failure. */
          if (current && isCurrent(current, input)) return current;

          /* ── Refusing to overwrite newer work ─────────────────────────
           *
           * The source is re-read as it stands NOW, and this result is written
           * only if the worklog still hashes to what it was read from.
           *
           * Without this, an older refresh could land on top of a newer one:
           * two saves of the same day queue two refreshes, they are serialised
           * by the lock in whatever order they finish, and the equality check
           * above only skips a write when the hashes MATCH — it never asked
           * whether the stored row was newer. The later save's insight could
           * therefore be replaced by the earlier save's, and nothing would ever
           * correct it, because from then on the stored hash matched a version
           * of the day that no longer existed.
           *
           * A save committing between this read and the upsert is not a
           * problem: it schedules its own refresh, which takes this same lock
           * afterwards and finds a hash that no longer matches. */
          const live = contextHash(
            canonicalJson(
              await buildCanonicalContext({
                instructorId: input.instructorId,
                periodStart: dayKey(input.logDate),
                periodEnd: dayKey(input.logDate),
              }),
            ),
            PROMPT_VERSION_EXTRACT,
            modelId(),
          );
          if (live !== input.sourceHash) {
            console.info(
              `[insight] discarded a stale reading for ${input.instructorId} ${dayKey(input.logDate)} — the worklog changed while it was being read`,
            );
            return current;
          }

          return tx.dayExtraction.upsert({
            where: {
              instructorId_logDate: {
                instructorId: input.instructorId,
                logDate: input.logDate,
              },
            },
            create: { instructorId: input.instructorId, logDate: input.logDate, ...data },
            update: data,
          });
        },
        { timeout: 10_000 },
      );
  }
}

export async function serveDayInsight(input: {
  instructorId: string;
  date: string;
  viewerRole: ViewerRole;
  /** Injected by tests so calls can be counted without a provider. */
  call?: ProviderCall;
}): Promise<ServedDayInsight> {
  const scope = { type: "DAY" as const, period_start: input.date, period_end: input.date };

  /* ── The shared read, first ─────────────────────────────────────────────
   * The same function the roster uses, asked about one person. A hit here is
   * the whole answer for every viewer, and it costs no model call whoever is
   * looking. */
  const canonical = (await readCanonicalDays({ instructorIds: [input.instructorId], date: input.date })).get(
    input.instructorId,
  );
  if (!canonical) {
    return {
      scope,
      status: "EMPTY",
      items: [],
      total_minutes: 0,
      unallocated_minutes: 0,
      raw_text: null,
      cached: false,
      generated_at: null,
      last_error: null,
      failure_kind: null,
    };
  }
  if (canonical.status === "READY" || canonical.status === "EMPTY" || canonical.status === "FAILED") {
    return { ...canonical, scope };
  }

  /* ── Read-only, so this is where it stops ─────────────────────────────────
   * A manager's day. Nothing stored is current, and the answer is PENDING —
   * not a stale insight, which describes text that has since changed. No call
   * and no write, on any path, including a page-load batch. */
  if (generationModeFor(input.viewerRole, "DAY") === "READ_ONLY") {
    return { ...canonical, scope };
  }

  const context = await buildCanonicalContext({
    instructorId: input.instructorId,
    periodStart: input.date,
    periodEnd: input.date,
  });
  const row = context.days[0] as DayRow | undefined;
  if (!row) return { ...canonical, scope };

  const sourceHash = contextHash(canonicalJson(context), PROMPT_VERSION_EXTRACT, modelId());
  const written = await summariseDay({
    instructorId: input.instructorId,
    logDate: toDateOnly(input.date),
    row,
    sourceHash,
    call: input.call,
  });

  /* Discarded as stale: the worklog changed while this was being read, and the
     save that changed it scheduled the refresh that owns the answer. The honest
     reply is what the canonical reader already said — pending. */
  if (!written) return { ...canonical, scope };

  return {
    scope,
    status: written.status as InsightStatus,
    items: written.status === "READY" ? readItems(written.items) : [],
    total_minutes: row.working_minutes ?? 0,
    unallocated_minutes:
      written.status === "READY"
        ? unallocatedFrom(row.working_minutes ?? 0, readItems(written.items))
        : 0,
    raw_text: row.deliverable,
    cached: false,
    generated_at: written.generatedAt.toISOString(),
    last_error: written.lastError,
    failure_kind:
      written.status === "FAILED"
        ? ((written.failureKind as "structure" | "provider" | null) ?? "structure")
        : null,
  };
}
