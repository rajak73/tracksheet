/**
 * Surfaces: the cards content sits on.
 *
 * Part of the shared UI primitives — see `ui/index.ts`.
 */

import { cx } from "@/app/_components/ui/cx";
import type { ReactNode } from "react";

/* ── Surfaces ──────────────────────────────────────────────────────────── */

export function Card({
  children,
  className,
  padded = false,
}: {
  children: ReactNode;
  className?: string;
  padded?: boolean;
}) {
  return (
    <section
      /* ── The reference card ──────────────────────────────────────────
         White, 14px radius, a hairline blue-grey border and a very soft
         blue-tinted shadow. The renders have almost no elevation; a grey or
         Material-weight shadow is the quickest way to stop resembling them. */
      className={cx(
        "overflow-hidden rounded-ref-card border border-ref-line bg-ref-surface shadow-ref",
        padded && "p-6",
        className,
      )}
    >
      {children}
    </section>
  );
}

export function CardHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    /* No rule under the header in the reference — the heading sits in the
       card's own padding and the content follows it. */
    <div className="flex flex-wrap items-start justify-between gap-3 px-6 pb-1 pt-5">
      <div className="min-w-0">
        <h2 className="text-[1.05rem] font-bold tracking-tight text-ref-ink">{title}</h2>
        {description ? (
          <p className="mt-0.5 text-[0.85rem] text-ref-ink-3">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
      ) : null}
    </div>
  );
}

export function CardBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx("px-6 pb-6 pt-4", className)}>{children}</div>;
}
