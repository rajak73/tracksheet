import { workersAiCallCount } from "@/server/ai/workers-ai";
import { geminiCallCount } from "@/server/ai/gemini";

/**
 * How much the model providers have been asked, whichever one is answering.
 *
 * ── The gap this closes ───────────────────────────────────────────────────
 * Operational health reported `workersAiCallCount()` and called it "provider
 * calls". That is correct on the default deployment and quietly wrong on any
 * other: setting `SUMMARY_PROVIDER=gemini` moves every Stage A and Stage B call
 * onto a counter the health endpoint never read, so the page would report zero
 * provider activity while the provider was busy.
 *
 * Zero is the single most dangerous number an operations page can get wrong. It
 * is what "nothing is happening" looks like, so it is what somebody diagnosing
 * an outage reads as "the generator is stuck" — and the response to a stuck
 * generator is to go looking in the wrong place while the real problem, a bill
 * or a rate limit on the provider that IS answering, goes unexamined.
 *
 * ── Both, and which ───────────────────────────────────────────────────────
 * Rather than a provider abstraction — a layer to maintain for two counters —
 * this reports every counter it knows about and says which provider is selected.
 * `callsThisProcess` keeps its old name and meaning, "the selected provider's
 * calls", and is now right in both modes. `byProvider` is there because a
 * deployment that has just been switched over has a non-zero count on the
 * provider it used to use, and hiding that would make the switch look like it
 * had never happened.
 *
 * Counts only. No prompt, no worklog text, no credential — the counters are
 * integers in this process's memory and nothing here can reach anything else.
 */
export type ProviderMetrics = {
  /** Which provider Stage A and Stage B are dispatched to right now. */
  selected: "workers-ai" | "gemini";
  /**
   * Calls made by the SELECTED provider since this process started.
   *
   * Since this process started, not since the beginning of time — it is a
   * process counter, and it says so by being named one.
   */
  callsThisProcess: number;
  /** Every counter, so a recent provider switch is visible rather than hidden. */
  byProvider: { "workers-ai": number; gemini: number };
};

export function providerMetrics(): ProviderMetrics {
  /* The same expression the dispatch uses, so this cannot report one provider
     while another is answering. Anything that is not the string "gemini" is
     Workers AI, exactly as `summarise` decides it. */
  const selected = process.env.SUMMARY_PROVIDER === "gemini" ? "gemini" : "workers-ai";
  const byProvider = { "workers-ai": workersAiCallCount(), gemini: geminiCallCount() };
  return { selected, callsThisProcess: byProvider[selected], byProvider };
}
