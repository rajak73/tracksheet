/**
 * Form controls, and the bars that filter and page a list.
 *
 * Part of the shared UI primitives — see `ui/index.ts`.
 */

import { cx } from "@/app/_components/ui/cx";
import { Button } from "@/app/_components/ui/buttons";
import { Card, CardBody, CardHeader } from "@/app/_components/ui/surfaces";

import type { ReactNode } from "react";
import {
  IconSearch,
} from "@/app/_components/icons";

/* ── Forms ─────────────────────────────────────────────────────────────── */

export const inputClass =
  "w-full rounded-ref-control border border-ref-line-strong bg-ref-surface px-3.5 py-2.5 text-[0.94rem] text-ref-ink " +
  "placeholder:text-subtle focus:border-primary focus:outline-none " +
  "focus:ring-2 focus:ring-primary/20 disabled:opacity-60";

export function Field({
  label,
  hint,
  error,
  required,
  children,
  className,
}: {
  label: string;
  hint?: string;
  error?: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cx("block text-sm", className)}>
      <span className="mb-1.5 flex items-center gap-1 font-medium text-content">
        {label}
        {required ? (
          <span className="text-danger" aria-hidden>
            *
          </span>
        ) : null}
        {required ? <span className="sr-only-text">(required)</span> : null}
      </span>
      {children}
      {error ? (
        <span className="mt-1 block text-xs text-danger-text">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-xs text-muted">{hint}</span>
      ) : null}
    </label>
  );
}

/** A native select wearing the same skin as every other control. */
export function Select({
  className,
  children,
  ...props
}: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select {...props} className={cx(inputClass, "appearance-none pr-8", className)}>
      {children}
    </select>
  );
}

export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  label,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  label: string;
  className?: string;
}) {
  return (
    <div className={cx("relative", className)}>
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-subtle">
        <IconSearch size={16} />
      </span>
      <input
        type="search"
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={cx(inputClass, "pl-9")}
      />
    </div>
  );
}

/**
 * A form section with its own heading.
 *
 * Long forms are grouped rather than presented as one column of inputs (§26):
 * identity, then working configuration, then account status. The grouping is
 * what makes a twelve-field form feel like three short ones.
 */
export function FieldGroup({
  title,
  description,
  columns = 4,
  children,
}: {
  title: string;
  description?: string;
  columns?: 2 | 3 | 4;
  children: ReactNode;
}) {
  const grid = {
    2: "sm:grid-cols-2",
    3: "sm:grid-cols-2 lg:grid-cols-3",
    4: "sm:grid-cols-2 lg:grid-cols-4",
  }[columns];

  return (
    <Card>
      <CardHeader title={title} description={description} />
      <CardBody className={cx("grid grid-cols-1 gap-4", grid)}>{children}</CardBody>
    </Card>
  );
}

/**
 * The filter bar: one persistent row of controls above the thing they narrow.
 *
 * ── One bar, every list screen ────────────────────────────────────────────
 * The worklog screens had built their own copy of this — same card, same
 * `items-end` row, same gap — because the shared one had no slot for a trailing
 * Export button. Two bars with the same job drift the moment one of them is
 * touched, so the slot moved here instead and the copy was deleted.
 *
 * `actions` sits hard right and holds what ACTS on the narrowed set (Export),
 * as distinct from `children`, which narrow it. Clear is drawn after the
 * actions and only when something is actually filtered, so a bar at rest offers
 * nothing to undo.
 */
export function FilterBar({
  children,
  actions,
  onClear,
  isFiltered,
  clearLabel = "Clear filters",
}: {
  children: ReactNode;
  /** Controls that act on the result — Export. Never a filter. */
  actions?: ReactNode;
  onClear?: () => void;
  isFiltered?: boolean;
  clearLabel?: string;
}) {
  const trailing = actions || (onClear && isFiltered);
  return (
    <div className="flex flex-wrap items-end gap-5 rounded-ref-card border border-ref-line bg-ref-surface px-6 py-5 shadow-ref">
      {children}
      {trailing ? (
        <div className="ml-auto flex items-end gap-2">
          {actions}
          {onClear && isFiltered ? (
            <Button variant="ghost" size="sm" onClick={onClear}>
              {clearLabel}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/**
 * A segmented switch between views of the same thing — Day / Week / Month.
 *
 * ── Why this is not three links ───────────────────────────────────────────
 * The options are readings of ONE subject, not four destinations, and the
 * control has to say so: a bordered track holding the whole set, with the
 * selected one filled. Three separate buttons would let a screen show none
 * selected, or two.
 *
 * It was written three times — the instructor's own worklog, the roster sheet,
 * and nothing else could match either without copying a fourth. The active fill
 * is the brand blue in every one of them, which is the only part that was ever
 * consistent; the padding, the radius and the font weight were not.
 */
export function SegmentedTabs<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
}: {
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (next: T) => void;
  /** Names the group for a screen reader — "View", "Period". */
  label: string;
  /**
   * `sm` matches the 44px control height a filter bar's inputs use.
   *
   * The default stands alone on the canvas, where the render draws it taller
   * than an input. Inside a filter bar that extra height made this the tallest
   * thing in an `items-end` row, so its label rode 8px above every other
   * label and the whole bar read as misaligned.
   */
  size?: "md" | "sm";
}) {
  const small = size === "sm";
  return (
    <div
      role="group"
      aria-label={label}
      /* The reference segmented control: a light track, a solid blue pill on
         the selected option, and no border on the unselected ones. */
      className={cx(
        "inline-flex items-center gap-1 rounded-ref-control border border-ref-line bg-ref-surface",
        small ? "h-11 p-1" : "p-1.5",
      )}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={cx(
            "rounded-[0.5rem] text-[0.95rem] font-semibold transition-colors",
            small ? "h-full px-5" : "px-6 py-2",
            value === o.value
              ? "bg-ref-primary text-white shadow-ref-sm"
              : "text-ref-ink-2 hover:bg-ref-primary-soft hover:text-ref-primary",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Page controls for a server-paginated list.
 *
 * Renders nothing when everything already fits on one page — `total <= limit`
 * with `page === 1` — so a small university's roster never grows a Previous/
 * Next bar it can't use. `hasMore` (not a client-computed `page < totalPages`)
 * decides whether Next is enabled, matching exactly what the API itself
 * asserted the page after this one contains.
 */
export function Pagination({
  page,
  limit,
  total,
  hasMore,
  onPageChange,
}: {
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
  onPageChange: (page: number) => void;
}) {
  if (page === 1 && !hasMore) return null;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3">
      <span className="text-sm text-muted">
        Page {page} of {totalPages} &middot; {total} total
      </span>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!hasMore}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}

/**
 * "Showing 50 of 63 · Load more", for a list that grows in place.
 *
 * For lists read as one block (a person's deliverables), where paging would
 * hide rows a reader expects to see together. Renders nothing once every row is
 * on screen, so the count only appears when it is telling somebody something.
 */
export function LoadMore({
  shown,
  total,
  loading,
  onMore,
}: {
  shown: number;
  total: number;
  loading: boolean;
  onMore: () => void;
}) {
  if (shown >= total) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3">
      <span className="text-sm text-muted">
        Showing {shown} of {total}
      </span>
      <Button type="button" variant="secondary" size="sm" disabled={loading} onClick={onMore}>
        {loading ? "Loading…" : "Load more"}
      </Button>
    </div>
  );
}

/**
 * An on/off switch.
 *
 * ── Why a switch and not a checkbox ───────────────────────────────────────
 * A checkbox proposes a change that some other control commits; a switch IS
 * the commit. Account status is the second kind — there is no Save on these
 * rows and the change takes effect as soon as it is made — and `role="switch"`
 * is what tells a screen reader which of the two it is looking at.
 *
 * ── The state is written, not only coloured ───────────────────────────────
 * The word beside the track says which way it is set. Colour alone is not a
 * status indicator for anyone who cannot separate the hues, and this one
 * carries a real consequence: whether somebody can sign in.
 *
 * ── `onChange` is a REQUEST, not necessarily a save ───────────────────────
 * Deactivating a manager has to capture a leaving reason and a successor for
 * their roster, so a caller is free to answer this by opening a dialog rather
 * than writing. The track therefore does not move on click — it renders
 * `checked`, which is the server's answer — so it can never show a state that
 * was asked for and then refused or cancelled.
 */
export function Toggle({
  checked,
  onChange,
  label,
  onLabel = "Active",
  offLabel = "Inactive",
  disabled = false,
  busy = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** The accessible name: what this switch controls, e.g. whose account. */
  label: string;
  onLabel?: string;
  offLabel?: string;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled || busy}
        onClick={() => onChange(!checked)}
        className={cx(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-chip transition-colors",
          checked ? "bg-primary" : "bg-line-strong",
          disabled || busy ? "cursor-not-allowed opacity-60" : "cursor-pointer",
        )}
      >
        <span
          aria-hidden
          className={cx(
            "inline-block h-4 w-4 rounded-full bg-white shadow-card transition-transform",
            checked ? "translate-x-[1.125rem]" : "translate-x-0.5",
          )}
        />
      </button>
      <span className={cx("text-sm", checked ? "text-content" : "text-muted")}>
        {checked ? onLabel : offLabel}
      </span>
    </span>
  );
}
