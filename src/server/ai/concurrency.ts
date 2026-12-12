/**
 * A ceiling on how many provider requests this process has in flight.
 *
 * ── The storm this prevents ───────────────────────────────────────────────
 * An insight refresh is scheduled after every worklog save, and each one fans
 * out with `Promise.all` over the day's distinct sentences — Stage A for each,
 * then Stage B for each phrase those produce. One save with five activities is
 * already a dozen requests leaving together.
 *
 * Nothing bounded that. Five hundred instructors filing at the end of a shift
 * is not a hypothetical for a product used by a whole faculty at the same hour,
 * and it would have put thousands of simultaneous requests at a provider that
 * answers a burst with 429s — which the day then records as a failure, so the
 * cost of the storm is paid twice: once in refused requests and again in days
 * that have to be reconciled later.
 *
 * ── Why a semaphore and not a queue ───────────────────────────────────────
 * The work is already scheduled and already asynchronous. What was missing is
 * only a limit on how much of it is in the air at once, and a counter with a
 * waiting list is the whole of that. A queue would add durability this does not
 * need — the reconciler is what makes lost work recoverable, and a queue in
 * process memory would be no more durable than the promises it replaced.
 *
 * Shared by Stage A and Stage B deliberately. They are the same provider and
 * the same rate limit, so two separate limits would be a limit of their sum.
 */
import { envNumber } from "@/server/env";

/**
 * How many provider requests may be outstanding at once, per process.
 *
 * Not one: that would serialise a whole university behind one slow reply, and a
 * day of five activities would take five round trips end to end. Not unbounded,
 * for the reason above. The default is deliberately modest — the work is
 * background, nobody is waiting on it, and finishing a burst a minute later
 * costs nothing while a refused burst costs a reconciliation pass.
 */
const LIMIT = envNumber("AI_MAX_CONCURRENCY");

let active = 0;
const waiting: Array<() => void> = [];

/** How many are in flight and how many are queued — for the health endpoint. */
export const providerConcurrency = () => ({ limit: LIMIT, active, waiting: waiting.length });

/**
 * Run `job` once a slot is free, releasing the slot however it ends.
 *
 * The release is in a `finally`, which is the whole safety of this: a provider
 * call that throws, times out or is aborted must give its slot back, or the
 * ceiling becomes a permanent floor and every later refresh hangs behind work
 * that already finished.
 */
export async function withProviderSlot<T>(job: () => Promise<T>): Promise<T> {
  if (active >= LIMIT) {
    await new Promise<void>((resolve) => waiting.push(resolve));
  }
  active += 1;
  try {
    return await job();
  } finally {
    active -= 1;
    /* Hand the slot to whoever has waited longest, so a burst drains in the
       order it arrived rather than starving its own oldest requests. */
    waiting.shift()?.();
  }
}
