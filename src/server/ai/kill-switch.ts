/**
 * One switch that stops every model call, and nothing else.
 *
 * ── What it is for ────────────────────────────────────────────────────────
 * A provider having a bad day, a cost ceiling reached, a prompt regression
 * caught in production: all of them want the same thing, immediately and
 * without a deploy — stop asking the model, keep the product running.
 *
 * ── What stops ────────────────────────────────────────────────────────────
 *   · Stage A and Stage B, on every path that reaches them
 *   · the save-time refresh scheduled by `after()`
 *   · the reconciler's scans and its repairs
 *   · the manager assistant
 *
 * ── What deliberately does NOT stop ───────────────────────────────────────
 *   · saving a worklog. The record is the product; the reading of it is not.
 *   · worklog coverage, which is arithmetic over the record and the calendar
 *     and has never called a model on any path
 *   · every manager and admin read, including the roster sheet
 *   · insights already stored. Nothing is deleted, nothing is hidden, and a
 *     stored reading stays exactly as readable as it was — a day with no
 *     current reading shows Pending, which is a state every screen already
 *     renders because it is what a day looks like before its insight arrives.
 *
 * Turning it back off resumes normal service, and the reconciler then finds
 * everything that was missed while it was on: the days are missing readings,
 * which is precisely what the reconciler exists to notice. Nothing has to be
 * replayed by hand.
 *
 * ── Why it is not `DISABLE_INSIGHT_RECONCILER` ────────────────────────────
 * That variable stops the periodic scan and says so. It has never stopped the
 * save-time path, and quietly widening it to mean "all AI" would make every
 * existing deployment that sets it behave differently after an upgrade, for a
 * reason nobody could see in its name. Two switches, each doing what it says.
 */

/**
 * Read on every call rather than captured at import.
 *
 * A switch whose value is fixed when the module first loads cannot be an
 * emergency stop: the emergency arrives after the process has started. Reading
 * `process.env` each time costs nothing measurable beside a network call to a
 * model, and it means a platform that can change an environment variable and
 * restart one instance at a time turns this off progressively rather than not
 * at all.
 */
export function aiInsightsDisabled(): boolean {
  return process.env.DISABLE_AI_INSIGHTS === "1";
}
