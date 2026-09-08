import { describe, expect, test } from "vitest";
import { withProviderSlot, providerConcurrency } from "@/server/ai/concurrency";

/**
 * The ceiling on outbound provider requests.
 *
 * ── Why this matters more than it looks ───────────────────────────────────
 * An insight refresh is scheduled after every worklog save and fans out over
 * the day's distinct sentences, twice — once for the phrase and once for the
 * structure. Nothing bounded that. Five hundred instructors filing at the end of
 * a shift would have put thousands of requests in the air at once, and a
 * provider answers a burst with 429s, which the day then records as a failure.
 * The cost of an unbounded fan-out is paid twice: in refused requests, and in
 * days that have to be reconciled afterwards.
 *
 * Nothing here touches the network. The jobs are controllable promises, so the
 * assertions are about the gate rather than about anything a provider did.
 */

/** A job that does not finish until the test says so. */
function deferred() {
  let release!: () => void;
  let fail!: (e: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    release = () => resolve();
    fail = reject;
  });
  return { promise, release, fail };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("outbound provider concurrency is bounded", () => {
  test("never more than the limit run at once, and the rest still run", async () => {
    const { limit } = providerConcurrency();
    expect(limit).toBeGreaterThan(0);

    const gates = Array.from({ length: limit + 4 }, () => deferred());
    let active = 0;
    let peak = 0;
    let finished = 0;

    const runs = gates.map((gate) =>
      withProviderSlot(async () => {
        active += 1;
        peak = Math.max(peak, active);
        await gate.promise;
        active -= 1;
        finished += 1;
      }),
    );

    await settle();
    /* The overflow is waiting, not running. */
    expect(peak).toBeLessThanOrEqual(limit);
    expect(finished).toBe(0);

    for (const gate of gates) {
      gate.release();
      await settle();
    }
    await Promise.all(runs);

    expect(peak).toBeLessThanOrEqual(limit);
    expect(finished).toBe(gates.length);
  });

  test("a job that throws gives its slot back", async () => {
    /* The release is in a `finally` for exactly this reason: a provider call
       that throws, times out or aborts must not turn the ceiling into a
       permanent floor, or every later refresh hangs behind work that has
       already finished. */
    const { limit } = providerConcurrency();
    const failures = Array.from({ length: limit }, () =>
      withProviderSlot(async () => {
        throw new Error("provider exploded");
      }).catch(() => "handled"),
    );
    expect(await Promise.all(failures)).toEqual(Array(limit).fill("handled"));

    /* Capacity is fully back: a fresh job runs immediately rather than queueing
       behind slots that were never released. */
    let ran = false;
    await withProviderSlot(async () => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  test("the counters return to rest once everything has drained", async () => {
    await Promise.all(Array.from({ length: 8 }, () => withProviderSlot(async () => {})));
    const at = providerConcurrency();
    expect(at.active).toBe(0);
    expect(at.waiting).toBe(0);
  });

  test("queued work is admitted in the order it arrived", async () => {
    const { limit } = providerConcurrency();
    const blockers = Array.from({ length: limit }, () => deferred());
    const holding = blockers.map((b) => withProviderSlot(() => b.promise));
    await settle();

    const order: number[] = [];
    const queued = [0, 1, 2].map((n) =>
      withProviderSlot(async () => {
        order.push(n);
      }),
    );

    /* Release the holders one at a time so each queued job is admitted
       separately — otherwise they would all be released together and the order
       would prove nothing. */
    for (const b of blockers) {
      b.release();
      await settle();
    }
    await Promise.all([...holding, ...queued]);

    expect(order).toEqual([0, 1, 2]);
  });
});
