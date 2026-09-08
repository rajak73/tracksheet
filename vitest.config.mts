import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    globalSetup: ["./tests/setup/global-setup.ts"],
    include: ["tests/**/*.test.ts"],
    /* ── Why this is 60s and not 30s ──────────────────────────────────────
     * The whole suite runs against ONE `next dev` server, which compiles each
     * route the first time something asks for it. A test whose first request
     * touches a cold route therefore waits on a compile, and on a loaded
     * machine that has been measured above thirty seconds — a four-request
     * authorisation check timed out at 30s in a full run and passed in 26s when
     * run alone.
     *
     * This is headroom for a known, bounded cost, not a retry and not a way to
     * let a hung test through: a test that never completes still fails, just a
     * little later. `hookTimeout` already carried the same acknowledgement for
     * setup, which is why it has always been far larger than this. */
    testTimeout: 60_000,
    hookTimeout: 200_000,
    // The isolation tests share one seeded database and one server.
    fileParallelism: false,
    /* One worker at a time, to match `fileParallelism: false` rather than
       merely coexist with it. Vitest keeps a pool sized to the CPU count even
       when files run serially, and each idle worker still holds a Node heap; on
       an eight-core machine already running Postgres, Docker and the dev server
       that was memory spent to run nothing in parallel. A full run was observed
       with ~65MB free and a load average of 18, at which point the server began
       answering malformed responses and thirty-four files failed for reasons
       that had nothing to do with the code. */
    maxWorkers: 1,
  },
});
