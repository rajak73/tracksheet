import { createHash } from "node:crypto";
import { prisma } from "@/server/db";
import { parseActivities } from "@/domain/worklog-activities";
import { toDateOnly } from "@/server/time/workday";

/**
 * The exact bytes an insight is derived from — hashed AND sent to the model.
 *
 * ── Why there is exactly one of these ─────────────────────────────────────
 * The cache answers one question: has the underlying data changed since the
 * insight was written? It answers it by hashing. If the bytes that get hashed
 * and the bytes that reach the model are built by two different pieces of code,
 * the cache is lying the moment those two drift — it will either serve an
 * insight for data the model never saw, or regenerate for a change that could
 * not have altered the answer.
 *
 * So this module builds the context once, and both the hash and the prompt read
 * that one value. Nothing else may assemble a prompt from the rows directly.
 *
 * ── The allowlist, and what it leaves out ─────────────────────────────────
 * A naive hash over whole rows changes whenever any column does, and most
 * columns cannot change what an insight says. `updatedAt` moves when somebody
 * re-saves an identical day. Ids move when a rewrite deletes and recreates the
 * same work. Either would throw the cache away and buy a fresh model call for an
 * answer that could not have differed — silently, because everything still
 * works. It just costs.
 *
 * What remains is the four fields the form collects. `workingHours` is included
 * because the instructor entered it — it is not derived from anything, and it is
 * the independent figure an extraction is later reconciled against.
 */

/**
 * One version per scope, so editing the week prompt does not invalidate every
 * cached day.
 *
 * Each is part of its own scope's hash, so incrementing one invalidates that
 * scope alone and the next viewer of each affected period regenerates. That is
 * the intended way to roll out a prompt change: no migration, no purge, the old
 * rows simply stop matching.
 *
 * Increment when the wording, the instruction, the output shape or the meaning
 * of that scope's insight changes. Do NOT increment for a refactor that leaves
 * the sent text byte-identical.
 */
/* ── v11: the model returns phrases only, never a duration ────────────────
 * The reply is now {items:[{activity}]} — no minutes in it at all. A day's
 * labels are read one activity at a time and the minutes are joined in code
 * from the row each phrase came from; a period sends the days' labels back for
 * normalisation and sums behind the wording the model gives them. There is no
 * figure in a reply for a safeguard to have to check.
 *
 * ── v9: the insight is a list of activities, not a paragraph ─────────────
 * The output contract changed: each item is one activity phrase and its
 * minutes, rendered as "• {activity} - {duration}". Quantity is ignored
 * entirely; the prose paragraph, the coverage wording and the normalized
 * activity shape are gone with it. Everything stored under v8 is a different
 * answer to a different question.
 *
 * ── v8: the example paragraphs came out as data ──────────────────────────
 * Granite copied them. The first live week reported "6 classes covering Arrays,
 * Binary Search, Trees and Graphs" and "60 assessment questions" — every one of
 * those from the worked examples in the prompt, none of them in the
 * instructor's worklogs. Concrete examples are what fixed subject-dropping on
 * the previous model; on a micro model they are content to be copied. The level
 * examples are shape descriptions now, and the prompt says outright that
 * nothing in the instructions is data.
 *
 * ── v7: Granite 4.0 on Workers AI, and a tighter prompt for it ───────────
 * The provider changed, so the model id in every hash changes with it and
 * everything re-reads regardless. The prompt changed too: Granite follows a
 * loose instruction less closely than Gemini did, so the rules it broke on the
 * first real run — narrating the date, quoting a "done" remark, reading the
 * verified minutes out as raw figures, counting the submitted days in the
 * paragraph, and answering "hours" as a unit of count — are now stated
 * explicitly rather than implied.
 *
 * ── v6: `category` left the normalized activity ──────────────────────────
 * A one-field change to the prompt, and exactly the kind that used not to get
 * a version bump — three rewrites once went in without one, and every day
 * already summarised kept the wording it was summarised under. The rule is the
 * text, not the size of the edit.
 *
 * ── v5: one summariser, one prompt, three levels ─────────────────────────
 * The two-call split — label the day, group the period, assemble the sentence
 * in code — is gone, and with it the code-side sentence writer. One master
 * prompt now reads the instructor's own words at DAILY, WEEKLY or MONTHLY and
 * writes the paragraph, with the arithmetic computed here and handed to it as
 * `verifiedAggregates`.
 *
 * Everything stored under v4 is a different shape and a different question, so
 * every day and every period re-reads.
 *
 * ── v4: the labelling rules were replaced, twice ─────────────────────────
 * Rules 2 and 3 contradicted each other and 3 won, so nearly every label echoed
 * its description; then rule 3's own examples discarded the subject, so labels
 * named an action and dropped what it was about. Both were rewritten, a gerund
 * is refused, and a named subtopic must appear in its label.
 *
 * None of that reached a screen, because the version was not bumped with the
 * wording. A day labelled under the old rules kept its old label forever — the
 * cache had no way to know the question had changed. Seen live: "taking doubt
 * session class", a gerund the current rules refuse, sitting in a cell.
 *
 * ── v3: the model stopped writing sentences ──────────────────────────────
 * Two calls now, both language-only: one labels a day, one groups a period.
 * Neither writes prose and neither writes a figure — every number in every
 * summary is assembled in code from the rows the instructor filled in.
 *
 * Bumped because the sent text changed and because the ANSWER changed shape: a
 * day stored under v2 carries bullets and an insight sentence that nothing
 * reads any more.
 *
 * ── v2: topic and subtopic ────────────────────────────────────────────────
 * The shape of an extraction changed — every activity now carries a subtopic
 * quoted from the text and a topic inferred from it — and the grouping changed
 * with it, from grouping by activity to grouping by topic.
 *
 * Bumping these invalidates every stored insight, which is the point. The
 * version is inside the context hash, so a cached answer in the old shape is
 * not "stale data" to be detected later; it simply stops matching and the next
 * viewer gets one in the new shape. */
/* ── v15: the day stores its semantics, and periods stopped calling a model ─
 * A normalised activity now carries the action, the subject and the topics
 * apart from the phrase, so consolidating a week or a month is a join on those
 * fields rather than a second reading. The period model call is gone with it —
 * at twelve hundred instructors that was a call per person per period for work
 * whose answer code computes exactly. */
/* ── v17: daily normalisation split into two small stages ─────────────────
 * One call asked Granite for the phrase, the action, the subject, the topics,
 * the subtopics and the source ids at once, and it began reversing the action
 * under that load — "learned java inheritance polymorphism" came back as
 * "Teaching Java". It had preserved the action reliably when writing a phrase
 * was its whole job.
 *
 * So Stage A writes the phrase and its verb, and nothing else. Stage B is shown
 * that settled phrase and returns only the subject and topics — it has no field
 * for the action, so it cannot reinterpret one. Stage B failing costs the
 * metadata and never the phrase. */
export const PROMPT_VERSION_EXTRACT = "extract_v21";
export const PROMPT_VERSION_DAY = "day_v1";
export const PROMPT_VERSION_WEEK = "week_v22";
export const PROMPT_VERSION_MONTH = "month_v22";

export type ScopeType = "DAY" | "WEEK" | "MONTH";

export function promptVersionFor(scopeType: ScopeType): string {
  if (scopeType === "DAY") return PROMPT_VERSION_DAY;
  if (scopeType === "WEEK") return PROMPT_VERSION_WEEK;
  return PROMPT_VERSION_MONTH;
}

/**
 * Which model the cached answer came from, also part of the hash.
 *
 * Switching models is a change to the answer, so it must invalidate exactly as a
 * prompt edit does. Read from the environment rather than pinned here, so the
 * hash follows the deployment rather than a constant somebody has to remember.
 */
export function modelId(): string {
  /* The worklog summariser runs on Workers AI, so that is the model this hash
     has to follow. It stayed on `GEMINI_MODEL` for one commit after the swap,
     which would have served every day and period an answer written by a model
     that no longer runs — the exact failure this function exists to prevent. */
  if (process.env.SUMMARY_PROVIDER === "gemini") {
    return process.env.GEMINI_MODEL ?? "gemini-default";
  }
  return process.env.WORKERS_AI_MODEL ?? "@cf/ibm-granite/granite-4.0-h-micro";
}

export type InsightScope = {
  instructorId: string;
  scopeType: ScopeType;
  /** Inclusive, YYYY-MM-DD, in the university's configured zone. */
  periodStart: string;
  periodEnd: string;
};

/**
 * One day, as it was written.
 *
 * The four fields the form collects and nothing else. `deliverable` and
 * `deliverableQuantity` are free text and stay free text: coercing either to a
 * number here would make "2 classes taken" and "2" hash identically, and would
 * hand a parser's opinion to the thing that is supposed to be reading the words.
 *
 * `workingHours` is the day total the instructor entered separately, which is
 * what makes it useful — it is independent of the text, so an extraction can be
 * reconciled against it.
 */
export type CanonicalDay = {
  /** YYYY-MM-DD. */
  log_date: string;
  deliverable: string | null;
  deliverable_quantity: string | null;
  /**
   * The rows the instructor authored, when the day has them.
   *
   * Carried for the extractor and stripped before hashing — see `canonicalJson`.
   */
  activities?: unknown;
  /**
   * WHOLE MINUTES, matching the record.
   *
   * Was `working_hours`. A context stating hours asks the model to reconcile
   * "45 minutes" in the instructor's text against "0.75" in the same document,
   * and converting between units is the one thing extraction must never do.
   */
  working_minutes: number | null;
  remarks: string | null;
  status: string;
};

export type CanonicalContext = {
  period_start: string;
  period_end: string;
  days: CanonicalDay[];
};

/* ── Normalisation ─────────────────────────────────────────────────────────
 * Each rule erases a difference that cannot change an insight. Nothing here
 * lowercases: "OAuth" and "oauth" are not the same word to a reader, and casing
 * is content. */

/**
 * NFC, trimmed, internal whitespace collapsed to single spaces.
 *
 * Newlines collapse too. A description re-typed with a line break somewhere else
 * says the same thing, and treating it as new work would cost a model call for
 * nothing.
 *
 * Empty and null are one value — `null` — because "they wrote nothing" and "they
 * wrote an empty string" are the same fact told two ways, and only one of them
 * should be able to appear in a hash.
 */
export function normaliseText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = value.normalize("NFC").replace(/\s+/g, " ").trim();
  return text === "" ? null : text;
}

/** Two decimals, and never `-0`, which serialises differently from `0`. */
export function normaliseNumber(value: number | null | undefined): number | null {
  if (value === null || value === undefined || Number.isNaN(value)) return null;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * JSON with keys sorted at every level and no insignificant whitespace.
 *
 * `JSON.stringify` preserves insertion order, which is whatever order the object
 * happened to be built in — so two identical contexts assembled by different
 * code paths would serialise differently and hash differently.
 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;

  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/**
 * The days a scope covers, canonicalised and deterministically ordered.
 *
 * By date, and never by whatever the database returned. Row order is not a
 * property of the data — it changes with the plan the planner picks — and
 * letting it into the hash would invalidate the cache for no reason at all.
 */
/**
 * The same context, for many people, in ONE query.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 * `buildCanonicalContext` reads one instructor, which is right for one screen
 * and wrong for a roster: a manager's sheet needs the hash for every person on
 * it, and calling the singular version per row is a query per instructor. On
 * twelve hundred people that is twelve hundred queries to answer a question one
 * query can answer.
 *
 * The grouping is done in memory afterwards, so the shape each instructor gets
 * back is identical to what the singular version would have built — same
 * fields, same omissions, same sort. Two builders producing two shapes would
 * produce two hashes, and a roster would then disagree with the page it links
 * to about whether an insight is current.
 */
export async function buildCanonicalContexts(scope: {
  instructorIds: string[];
  periodStart: string;
  periodEnd: string;
}): Promise<Map<string, CanonicalContext>> {
  const out = new Map<string, CanonicalContext>();
  if (scope.instructorIds.length === 0) return out;

  const rows = await prisma.worklogEntry.findMany({
    where: {
      instructorId: { in: scope.instructorIds },
      logDate: { gte: toDateOnly(scope.periodStart), lte: toDateOnly(scope.periodEnd) },
    },
    // The same allowlist as the singular builder, plus the id to group on.
    select: {
      instructorId: true,
      logDate: true,
      deliverable: true,
      deliverableQuantity: true,
      activities: true,
      workingMinutes: true,
      remarks: true,
      status: true,
    },
    orderBy: { logDate: "asc" },
  });

  const byInstructor = new Map<string, CanonicalDay[]>();
  for (const row of rows) {
    const day: CanonicalDay = {
      log_date: row.logDate.toISOString().slice(0, 10),
      deliverable: normaliseText(row.deliverable),
      deliverable_quantity: normaliseText(row.deliverableQuantity),
      activities: row.activities ?? null,
      working_minutes: normaliseNumber(row.workingMinutes),
      remarks: normaliseText(row.remarks),
      status: row.status,
    };
    byInstructor.set(row.instructorId, [...(byInstructor.get(row.instructorId) ?? []), day]);
  }

  for (const instructorId of scope.instructorIds) {
    const days = byInstructor.get(instructorId) ?? [];
    days.sort((a, b) => (a.log_date < b.log_date ? -1 : a.log_date > b.log_date ? 1 : 0));
    out.set(instructorId, {
      period_start: scope.periodStart,
      period_end: scope.periodEnd,
      days,
    });
  }
  return out;
}

export async function buildCanonicalContext(scope: {
  instructorId: string;
  periodStart: string;
  periodEnd: string;
}): Promise<CanonicalContext> {
  const rows = await prisma.worklogEntry.findMany({
    where: {
      instructorId: scope.instructorId,
      logDate: { gte: toDateOnly(scope.periodStart), lte: toDateOnly(scope.periodEnd) },
    },
    /* The allowlist, expressed as the query. The ids and the timestamps are not
       selected at all, so they cannot reach the hash by accident — a field that
       is never read cannot be forgotten about later. */
    select: {
      logDate: true,
      deliverable: true,
      deliverableQuantity: true,
      activities: true,
      workingMinutes: true,
      remarks: true,
      status: true,
    },
    /* Ordered here AND sorted below. The query's order is a hint; the sort is
       the guarantee, because a planner may return rows in any order it likes. */
    orderBy: { logDate: "asc" },
  });

  /* Days with no worklog row are omitted entirely rather than represented as
     empty objects. A day nobody logged is an absence, and an absence that
     serialises as `{}` would make a quiet week hash differently from the same
     quiet week viewed over a longer window. */
  const days: CanonicalDay[] = rows.map((row) => ({
    log_date: row.logDate.toISOString().slice(0, 10),
    deliverable: normaliseText(row.deliverable),
    deliverable_quantity: normaliseText(row.deliverableQuantity),
    /* Carried for the extractor and NOT hashed — stripped in `canonicalJson`.
       Every fact it holds is already in the three fields around it, which are
       derived from it, so a row change invalidates through them; hashing the
       array as well would count one edit twice. */
    activities: row.activities ?? null,
    /* Minutes, because that is what the record holds and what extraction
       reports. A context stating hours would ask the model to reconcile
       "45 minutes" against "0.75", which is a conversion it must never do. */
    working_minutes: normaliseNumber(row.workingMinutes),
    remarks: normaliseText(row.remarks),
    status: row.status,
  }));

  days.sort((a, b) => (a.log_date < b.log_date ? -1 : a.log_date > b.log_date ? 1 : 0));

  return { period_start: scope.periodStart, period_end: scope.periodEnd, days };
}

/**
 * The notes written against individual activities, in row order.
 *
 * Null when no row has one — which is nearly every day, and is what keeps this
 * from disturbing anything. A day with no notes hashes byte for byte as it did
 * before notes existed, so adding the feature invalidated no stored reading.
 *
 * Positional rather than a set, so moving a note from one activity to another
 * is a change: the note means something different against a different row.
 */
function activityNotes(value: unknown): string[] | null {
  const rows = parseActivities(value);
  if (!rows) return null;
  const notes = rows.map((row) => row.remark ?? "");
  return notes.some((note) => note !== "") ? notes : null;
}

/**
 * The canonical JSON. This is what is hashed and what the model is shown.
 *
 * `activities` is stripped for the reason given where it is set: it is carried
 * so the extractor can read the rows, and the description, the count and the
 * duration each already reach the hash through `deliverable`,
 * `deliverable_quantity` and `working_minutes`.
 *
 * ── Except the notes ──────────────────────────────────────────────────────
 * That reasoning covered everything a row held until a row could hold a note,
 * and a note reaches none of those three: editing one changes no description,
 * no count and no total. So a note-only edit hashed identically and the day was
 * never re-read — the note was stored, and the reading went on describing the
 * day as though it had never been written. The notes are therefore carried into
 * the hash on their own, which is the one fact the derived fields do not
 * already say.
 */
export const canonicalJson = (context: CanonicalContext): string =>
  stableStringify({
    ...context,
    days: context.days.map((day) => {
      const hashed = { ...day };
      delete hashed.activities;
      const notes = activityNotes(day.activities);
      return notes ? { ...hashed, activity_notes: notes } : hashed;
    }),
  });

/** The day rows a period actually holds. Zero means there is nothing to say. */
export function daysIn(context: CanonicalContext): CanonicalDay[] {
  return context.days;
}

/**
 * The period's MINUTES, summed from RAW rows and never from anything derived.
 *
 * The unit reconciliation works in: extraction reports "45 minutes", this
 * subtracts, and `unallocated_minutes` is what is left. An hours figure here
 * would put a rounding step between the record and the arithmetic that checks
 * the model against it.
 */
export function totalMinutesIn(context: CanonicalContext): number {
  return context.days.reduce((n, day) => n + (day.working_minutes ?? 0), 0);
}

/**
 * `SHA256(canonical + "|" + promptVersion + "|" + modelId)`.
 *
 * The version and the model are inside the hash rather than beside it in the
 * row, so a prompt edit or a model switch invalidates by the same comparison a
 * data edit does. One check decides everything.
 */
export function contextHash(canonical: string, promptVersion: string, model: string): string {
  return createHash("sha256").update(`${canonical}|${promptVersion}|${model}`).digest("hex");
}
