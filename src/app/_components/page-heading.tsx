"use client";

import { createContext, type ReactNode } from "react";

/**
 * What a page wants written in the shell's top bar.
 *
 * ── Why this is its own module ────────────────────────────────────────────
 * The shell renders the bar; `PageHeader`, which lives in the shared UI kit,
 * fills it. If the context were declared in either of them, the two would
 * import each other — the kit needs the channel, and the shell needs the kit's
 * `IconButton`. A cycle like that usually survives, right up until the day one
 * side is evaluated first and the other reads `undefined` at module scope.
 *
 * So the channel sits on its own, and both import it.
 */
export type PageHeading = {
  title: string;
  description?: ReactNode;
  breadcrumb?: ReactNode;
};

/** Publishes a heading, or `null` when the page carrying it unmounts. */
export const PageHeadingSlot = createContext<(heading: PageHeading | null) => void>(() => {});
