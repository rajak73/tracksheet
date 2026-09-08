import { describe, expect, test } from "vitest";
import {
  actionOf,
  broaderSubject,
  labelText,
  structureActivity,
  STAGE_A_SYSTEM,
  STAGE_B_SYSTEM,
  type ProviderCall,
} from "@/server/insights/worklog-summary";

/**
 * The verb the instructor used survives the pipeline.
 *
 * ── The failure this guards against ───────────────────────────────────────
 * "learned java inheritance polymorphism" once came back as "Teaching Java".
 * That is the single worst thing this system can do: it does not merely
 * mis-summarise, it reports somebody as having taught a class they attended, on
 * a record their manager reads. The pipeline was split into two stages because
 * of it — Stage A writes the phrase and nothing else, Stage B is given the
 * settled phrase and has no field it could return the action in.
 *
 * ── Why the model is faked ────────────────────────────────────────────────
 * These are contract tests, not model-quality tests. A live provider would make
 * them slow, billed, and non-deterministic — a suite that fails because
 * Cloudflare is busy is a suite nobody trusts. The fake speaks the real
 * protocol, so what is asserted is that the pipeline PRESERVES what the model
 * said, parses it strictly, and cannot let the second stage overwrite the
 * first. Whether the real model says the right thing is verified separately.
 *
 * `tests/no-gemini-in-arithmetic` and the prompt-scan tests cover the other
 * half: that no figure is ever asked of a model.
 */

/** A provider that returns exactly what a test tells it to, and counts calls. */
function fakeProvider(replies: Record<string, string>) {
  const calls: Array<{ stage: string; instruction: string; system: string }> = [];
  const call: ProviderCall = async (instruction, system, _schema, label) => {
    const stage = label?.startsWith("stage=A") ? "A" : "B";
    calls.push({ stage, instruction, system });
    const reply = replies[stage];
    return reply === undefined
      ? { ok: false as const, reason: "no reply configured" }
      : { ok: true as const, text: reply };
  };
  return {
    call,
    calls,
    count: (stage: "A" | "B") => calls.filter((c) => c.stage === stage).length,
  };
}

const stageA = (...activities: string[]) =>
  JSON.stringify({ items: activities.map((activity) => ({ activity })) });

describe("the action comes from the phrase, and only from the phrase", () => {
  test.each([
    ["Learning Java: Inheritance and Polymorphism", "Learning"],
    ["Attending Class on Recursion", "Attending"],
    ["Preparing for DSA", "Preparing"],
    ["Teaching DSA", "Teaching"],
    ["Doubt Resolution", "Doubt"],
  ])("%s -> %s", (phrase, action) => {
    expect(actionOf(phrase)).toBe(action);
  });

  test("Learning is never Teaching, and Attending is never Conducting", () => {
    expect(actionOf("Learning Java")).not.toBe("Teaching");
    expect(actionOf("Attending Office Meeting")).not.toBe("Conducting");
    expect(actionOf("Preparing for DSA")).not.toBe("Teaching");
  });

  test("it reads the phrase rather than classifying the work", () => {
    /* No vocabulary, no list, no mapping — the first word of the model's own
       phrase. A word nobody has seen before is still an action. */
    expect(actionOf("Invigilating Examination Hall")).toBe("Invigilating");
    expect(actionOf("")).toBeNull();
  });
});

describe("Stage A returns a phrase and the pipeline keeps it", () => {
  test("what the model wrote is what the day stores", async () => {
    const fake = fakeProvider({ A: stageA("Learning Java: Inheritance and Polymorphism") });
    const read = await labelText("learned java inheritance polymorphism", fake.call);

    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.activities).toHaveLength(1);
    expect(read.activities[0]!.activity).toBe("Learning Java: Inheritance and Polymorphism");
    expect(read.activities[0]!.action).toBe("Learning");
    expect(fake.count("A")).toBe(1);
  });

  test("one raw line may yield several phrases, each keeping its own action", async () => {
    const fake = fakeProvider({
      A: stageA("Teaching Binary Tree", "Doubt Resolution", "Attending Office Meeting"),
    });
    const read = await labelText("live class on binary tree, doubt class, office meeting", fake.call);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.activities.map((a) => a.action)).toEqual(["Teaching", "Doubt", "Attending"]);
  });

  test("a reply naming no activity is refused rather than guessed at", async () => {
    const fake = fakeProvider({ A: JSON.stringify({ items: [] }) });
    const read = await labelText("something", fake.call);
    expect(read.ok).toBe(false);
    /* Retried once before giving up — the retry is for the phrase, which
       matters, and it is bounded. */
    expect(fake.count("A")).toBeGreaterThan(1);
  });

  test("a reply that is not JSON is refused, not partially parsed", async () => {
    const fake = fakeProvider({ A: "Teaching DSA, probably" });
    const read = await labelText("took dsa class", fake.call);
    expect(read.ok).toBe(false);
  });

  test("a provider that never answers is a provider failure, not a structure one", async () => {
    const call: ProviderCall = async () => ({ ok: false, reason: "timed out after 30000ms" });
    const read = await labelText("took dsa class", call);
    expect(read.ok).toBe(false);
    if (read.ok) return;
    /* `summariseDay` classifies on this prefix: `provider` is retried by
       reconciliation, `structure` is not. */
    expect(read.reason.startsWith("provider")).toBe(true);
  });
});

describe("Stage B enriches and cannot overwrite", () => {
  test("it is given the settled phrase and returns only structure", async () => {
    const fake = fakeProvider({
      B: JSON.stringify({ subject: "Java", topics: ["OOP"], subtopics: ["Inheritance"] }),
    });
    const out = await structureActivity("Learning Java: OOP", "learned java oops", fake.call);
    expect(out).toEqual({ subject: "Java", topics: ["OOP"], subtopics: ["Inheritance"] });
    /* The schema it is asked for has no field for the phrase or the action, so
       there is nothing it could return that would change either. */
    expect(STAGE_B_SYSTEM).toContain("cannot change the phrase");
  });

  test("a subject that merely restates its topic is dropped", () => {
    /* "sets class" came back with subject "Sets" and topics ["Sets"] — the
       topic repeated in the field meant for the area above it. A period groups
       on the subject, so a phantom one becomes a heading unrelated work is
       filed under. */
    expect(broaderSubject("Sets", ["Sets"])).toBeNull();
    expect(broaderSubject("DSA", ["Binary Search"])).toBe("DSA");
  });

  test.each(["null", "none", "N/A", "unknown", "-"])(
    "the literal word %s never reaches a label",
    async (word) => {
      /* A week's line once read "Teaching null: Sets", because a field that was
         meant to be missing came back as the four characters spelling missing.
         The guard sits on the way IN — the reply is read through `str()` before
         anything looks at it — so this asserts it through the real path rather
         than against `broaderSubject`, which is only ever handed a cleaned
         value. */
      const fake = fakeProvider({
        B: JSON.stringify({ subject: word, topics: ["Sets"], subtopics: [] }),
      });
      const out = await structureActivity("Teaching Sets", "sets class", fake.call);
      expect(out.subject).toBeNull();
    },
  );

  test("a refusal costs the structure, never the phrase", async () => {
    const call: ProviderCall = async () => ({ ok: false, reason: "provider: 503" });
    const out = await structureActivity("Teaching DSA", "took dsa class", call);
    /* Enrichment is optional: a correct phrase with thin metadata beats a wrong
       phrase with rich metadata, and the phrase is what a manager reads. */
    expect(out).toEqual({ subject: null, topics: [], subtopics: [] });
  });

  test("a note reaches Stage B only when one exists, and is not in the prompt otherwise", async () => {
    const without = fakeProvider({ B: JSON.stringify({ subject: null, topics: [], subtopics: [] }) });
    await structureActivity("Attending Manager Meeting", "meeting with manager", without.call);
    expect(without.calls[0]!.instruction).not.toContain("note");
    expect(without.calls[0]!.system).toBe(STAGE_B_SYSTEM);

    const withNote = fakeProvider({ B: JSON.stringify({ subject: null, topics: ["Student Attendance"], subtopics: [] }) });
    const out = await structureActivity(
      "Attending Manager Meeting",
      "meeting with manager",
      withNote.call,
      "student attendance",
    );
    expect(withNote.calls[0]!.instruction).toContain("student attendance");
    /* The extra rules only appear when there is a note, which is what lets the
       feature exist without invalidating every stored reading. */
    expect(withNote.calls[0]!.system.length).toBeGreaterThan(STAGE_B_SYSTEM.length);
    expect(out.topics).toContain("Student Attendance");
  });

  test("the note is told, in the prompt, that it may not move the action", () => {
    const rules = (STAGE_B_SYSTEM + "\n") as string;
    expect(rules).toContain("cannot change the action");
  });
});

describe("the prompts ask for no figures", () => {
  test("Stage A is told to return no duration and no counts", () => {
    /* The prompt DOES mention duration — to forbid it. Every figure beside an
       activity is summed by the application from the row the instructor typed,
       so a number a model wrote would be a second version of a fact that
       already has one. */
    expect(STAGE_A_SYSTEM).toContain("No duration, no counts");
  });

  test("Stage A is asked for one field, so it has nothing else to get wrong", () => {
    expect(STAGE_A_SYSTEM).toContain('{"items": [{"activity": "..."}]}');
  });
});
