/**
 * Page scaffolding: the frame a screen sits in.
 *
 * Part of the shared UI primitives — see `ui/index.ts`.
 */

import Link from "next/link";
import type { ReactNode } from "react";
import {
  IconChevronRight,
} from "@/app/_components/icons";

/* ── Page scaffolding ──────────────────────────────────────────────────── */

/**
 * Deep navigation only. A top-level page gets no breadcrumb, because
 * "Instructors" above a page titled "Instructors" is noise (§45).
 */
export function Breadcrumb({ items }: { items: Array<{ label: string; href?: string }> }) {
  return (
    <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1.5">
      {items.map((item, i) => (
        <span key={`${item.label}-${i}`} className="flex items-center gap-1.5">
          {i > 0 ? <IconChevronRight size={16} className="text-subtle" /> : null}
          {item.href ? (
            <Link href={item.href} className="rounded-chip hover:text-content hover:underline">
              {item.label}
            </Link>
          ) : (
            <span className="text-content">{item.label}</span>
          )}
        </span>
      ))}
    </nav>
  );
}

/** Groups a page into labelled bands, so a long detail page stays scannable. */
export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold uppercase tracking-wide text-muted">{title}</h2>
          {description ? <p className="mt-1 text-sm text-muted">{description}</p> : null}
        </div>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
