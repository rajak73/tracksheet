"use client";

/**
 * The page's title bar entry.
 *
 * ── Why this is a client module of its own ────────────────────────────────
 * It publishes into React context, which needs hooks, which makes the module
 * client-only. The rest of `scaffolding` is server-safe and is imported by the
 * public marketing pages, so moving one component out keeps those on the
 * server rather than dragging the whole file into the bundle.
 */

import { useContext, useEffect, type ReactNode } from "react";
import { PageHeadingSlot } from "@/app/_components/page-heading";

export function PageHeader({
  title,
  description,
  actions,
  breadcrumb,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  breadcrumb?: ReactNode;
}) {
  /* ── The title is published, not drawn ──────────────────────────────────
   * The shell's top bar carries the page's identity on the left and the
   * account on the right, under one rule. Only the page knows what it is
   * called, so it hands the title up and the bar renders it.
   *
   * Every existing caller keeps working unchanged — this is the same component
   * with the same props — and no page can end up with a second title styled
   * differently halfway down the content, because there is only one place that
   * draws one.
   *
   * The dependency list is the title plus a description key rather than the
   * description node itself: a node is a fresh object on every render and would
   * republish forever. Descriptions are static text on every current caller;
   * a string one is tracked exactly, and JSX is captured through the ref.
   */
  const publish = useContext(PageHeadingSlot);
  const descriptionKey = typeof description === "string" ? description : "";

  useEffect(() => {
    publish({ title, description, breadcrumb });
    return () => publish(null);
    /* Keyed on the title and a STRING description rather than on the nodes
       themselves: a node is a fresh object every render and would republish on
       each one, forever. Every current caller's description is static text for
       the life of the page, so this tracks them exactly. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [publish, title, descriptionKey]);

  /* ── What stays on the page ─────────────────────────────────────────────
   * Only the actions. They belong beside the content they act on — an Export
   * button sits with the table it exports — and hoisting them into the bar
   * would put a page's controls next to the sign-out menu.
   *
   * On small screens the bar is hidden entirely, so the title is drawn here
   * instead: the mobile header carries the wordmark, not the page name. */
  return (
    <header className="mb-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 lg:hidden">
          {breadcrumb ? <div className="mb-2 text-[13px] text-muted">{breadcrumb}</div> : null}
          <h1 className="text-lg font-semibold tracking-tight text-content sm:text-xl">{title}</h1>
          {description ? (
            <p className="mt-0.5 max-w-2xl text-xs text-muted">{description}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex min-w-0 w-full shrink flex-wrap items-center gap-2 sm:w-auto sm:shrink-0 lg:ml-auto">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
