/**
 * Buttons, and the one link that has to look like one.
 *
 * Part of the shared UI primitives — see `ui/index.ts`.
 */

import { cx } from "@/app/_components/ui/cx";
import Link from "next/link";

/* ── Buttons ───────────────────────────────────────────────────────────── */

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md";

const BUTTON_BASE =
  "inline-flex items-center justify-center gap-2 rounded-ref-control font-semibold " +
  "transition-[background-color,box-shadow,transform] duration-150 active:translate-y-px " +
  "disabled:cursor-not-allowed disabled:opacity-50 disabled:active:translate-y-0";

/* Solid variants carry a faint shadow that firms up on hover and a one-pixel
   press on click — restrained tactile feedback, not a bounce. Restraint is
   the point: a fully flat button reads inert, a springy one reads like a
   template's idea of "delightful". */
const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  /* The reference's one blue, white label, soft elevation. */
  primary: "bg-ref-primary text-white shadow-ref-sm hover:bg-ref-primary-hover",
  secondary: "border border-ref-line-strong bg-ref-surface text-ref-ink-2 hover:bg-ref-page",
  ghost: "text-ref-ink-2 hover:bg-ref-primary-soft hover:text-ref-primary",
  danger: "bg-ref-danger text-white shadow-ref-sm hover:opacity-90",
};

const BUTTON_SIZE: Record<ButtonSize, string> = {
  sm: "h-10 px-4 text-[0.9rem]",
  md: "h-11 px-5 text-[0.95rem]",
};

export function Button({
  variant = "primary",
  size = "md",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
}) {
  return (
    <button
      {...props}
      className={cx(BUTTON_BASE, BUTTON_VARIANT[variant], BUTTON_SIZE[size], className)}
    />
  );
}

/**
 * Same visual language as Button, for navigation.
 *
 * Uses next/link by default so in-app navigation is client-side; pass
 * `external` for a download or an API URL, which needs a real document request.
 */
export function ButtonLink({
  variant = "primary",
  size = "md",
  className,
  href,
  external = false,
  children,
  ...props
}: React.AnchorHTMLAttributes<HTMLAnchorElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  href: string;
  external?: boolean;
}) {
  const classes = cx(BUTTON_BASE, BUTTON_VARIANT[variant], BUTTON_SIZE[size], className);
  if (external) {
    return (
      <a href={href} {...props} className={classes}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} {...props} className={classes}>
      {children}
    </Link>
  );
}

/**
 * An icon-only control.
 *
 * `label` is REQUIRED and becomes both the accessible name and the tooltip.
 * An icon button without one is unusable with a screen reader and ambiguous
 * with a mouse, so the type system refuses to build one (§11, §36).
 */
export function IconButton({
  label,
  className,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button
      {...props}
      aria-label={label}
      title={label}
      className={cx(
        "inline-flex size-9 items-center justify-center rounded-control text-muted",
        "transition-colors hover:bg-hovered hover:text-content disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}
