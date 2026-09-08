import { describe, expect, test } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ApiClient, ACCOUNTS } from "./helpers/client";

/**
 * System Health stays removed.
 *
 * ── Why a test and not a note ─────────────────────────────────────────────
 * The client supplied a reference screenshot OF System Health, and every visual
 * parity pass since has had that image in front of it. A screen that has a
 * picture, a name and an obvious place in the rail is exactly the kind of thing
 * that gets helpfully rebuilt by somebody working from the reference — which is
 * why the instruction to leave it out has had to be repeated in every prompt.
 *
 * The internal machinery it used to display is untouched and must stay that
 * way: the reconciler, the retry path, the stale-write guard, the concurrency
 * limiter, the kill switch and the provider logging all still run. What is gone
 * is the SURFACE — an engineering dashboard aimed at people who administer
 * universities, not at people who operate this service.
 */

const SOURCE = "src/app";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "generated" || name === "node_modules") continue;
      walk(path, out);
      continue;
    }
    if (/\.tsx?$/.test(path)) out.push(path);
  }
  return out;
}

describe("no System Health surface exists", () => {
  test("there is no page route for it", () => {
    for (const path of [
      "src/app/admin/system-health",
      "src/app/admin/health",
      "src/app/manager/system-health",
    ]) {
      expect(existsSync(path), `${path} should not exist`).toBe(false);
    }
  });

  test("the removed admin insights API has not come back", () => {
    // It fed the health dashboard: provider counts, queue depth, cache hit
    // rate, reconciler state. Nothing reads those figures any more.
    expect(existsSync("src/app/api/admin/insights")).toBe(false);
  });

  test("no nav item points at one", () => {
    const nav = readFileSync("src/app/_components/nav.tsx", "utf8");
    expect(nav.toLowerCase()).not.toContain("system health");
    expect(nav).not.toContain("/system-health");
  });

  test("no screen renders provider, queue or reconciler figures", () => {
    /* The engineering vocabulary, searched for in what a person can actually
       see. A comment explaining why the surface is gone is fine — a rendered
       label is not, whatever card it is on. */
    const banned = [
      "Provider Calls Today",
      "Reconciler Status",
      "Queue Size",
      "Cache Hit Rate",
      "Average Refresh Time",
      "Provider Status",
      "AI Insight Pipeline",
    ];
    const offenders: string[] = [];
    for (const path of walk(SOURCE)) {
      const source = readFileSync(path, "utf8");
      for (const phrase of banned) {
        if (source.includes(phrase)) offenders.push(`${path}: ${phrase}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("the machinery it used to display still runs", () => {
  test("the kill switch, the reconciler and the limiter are all still here", () => {
    // Removing the dashboard removed a SURFACE, not the reliability work behind
    // it. If these ever go with it, that is a different and much worse change.
    for (const path of [
      "src/server/ai/kill-switch.ts",
      "src/server/ai/concurrency.ts",
      "src/server/ai/metrics.ts",
      "src/server/jobs/insight-reconciler.ts",
    ]) {
      expect(existsSync(path), `${path} should still exist`).toBe(true);
    }
  });

  test("an admin asking for the removed endpoint gets nothing", async () => {
    const admin = new ApiClient("health-absent-admin");
    await admin.login(ACCOUNTS.admin);
    const res = await admin.get("/api/admin/insights");
    expect(res.status).toBe(404);
  });
});
