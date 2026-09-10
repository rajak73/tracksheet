/**
 * Rendering a number somebody else calculated.
 *
 * Part of the shared UI primitives — see `ui/index.ts`.
 */

import { cx } from "@/app/_components/ui/cx";
import { TONE_TEXT } from "@/app/_components/ui/status";

import type { ReactNode } from "react";
import type { Tone } from "@/app/_components/ui/status";

/* ── Data display ──────────────────────────────────────────────────────── */

/**
 * A single headline number (§19).
 *
 * `null` renders as "Not measurable", never as 0 — the distinction between "we
 * measured zero" and "there was nothing to measure" is load-bearing throughout
 * this product and has to survive all the way to the screen.
 *
 * `delta` and `status` are what make this a KPI rather than a number in a box:
 * a figure with no comparison and no verdict cannot change what anyone does.
 */
/**
 * The soft tints a metric's icon chip can carry.
 *
 * Separate from `Tone`, which is semantic — green means complete, amber means
 * attention. An icon chip is decoration that groups the metrics visually; a
 * "Total Hours" card is not green because anything is healthy. Mixing the two
 * is how a dashboard ends up looking like an alarm panel.
 */
/**
 * The reference's pastel icon bubbles.
 *
 * Circular, 52px, a soft tint behind a saturated glyph. The renders use them
 * consistently by MEANING — blue for time and people, green for complete,
 * purple for AI and the month, orange for attention, red for missing — so the
 * mapping lives here once rather than being re-chosen per card.
 */
const CHIP: Record<string, string> = {
  primary: "bg-ref-primary-soft text-ref-primary",
  success: "bg-ref-success-soft text-ref-success",
  warning: "bg-ref-warning-soft text-ref-warning",
  danger: "bg-ref-danger-soft text-ref-danger",
  purple: "bg-ref-purple-soft text-ref-purple",
  neutral: "bg-ref-page text-ref-ink-3",
};

export type ChipTone = keyof typeof CHIP;

export function StatTile({
  label,
  value,
  suffix,
  tone = "neutral",
  delta,
  deltaTone,
  status,
  timeframe,
  hint,
  emphasis = false,
  icon,
  chip = "primary",
  size = "md",
  badge,
  badgeTone = "success",
  trailing,
}: {
  label: string;
  value: number | string | null;
  suffix?: string;
  tone?: Tone;
  delta?: string;
  deltaTone?: Tone;
  status?: string;
  timeframe?: string;
  hint?: string;
  emphasis?: boolean;
  /** A 20px icon. Rendered in a soft tinted chip to the left of the figure. */
  icon?: ReactNode;
  chip?: ChipTone;
  /**
   * How large the chip and the figure are drawn.
   *
   * `md` is every existing caller and is unchanged. `lg` is the manager
   * dashboard's headline row, where the render draws a 76px chip beside a
   * ~37px figure rather than the 52px/26px pair the denser stat rows use.
   * Added as an opt-in rather than by moving the defaults, so no other screen
   * shifts by a pixel.
   *
   * ── Why `lg` is a RANGE and not one size ────────────────────────────────
   * Those numbers were measured off a render that is 1672px wide, where each
   * of the four cards gets about 320px. On a 1440px laptop each card gets 265,
   * and a 76px chip beside a 37px figure leaves so little room that "Complete
   * Worklogs" and "Total Team Hours" both truncate to an ellipsis — the card
   * stops saying what its number is of, which is the one thing it is for.
   *
   * So the render's own sizes apply from `2xl` up, where there is the width
   * they were drawn for, and a smaller step carries everything below it. The
   * reference viewport is above that breakpoint, so parity at the measured
   * width is unaffected.
   */
  size?: "md" | "lg";
  /** A short figure at the top right — "93%", "↑ 12%". */
  badge?: string;
  badgeTone?: Tone;
  /** Anything that belongs at the right of the card, such as a coverage ring. */
  trailing?: ReactNode;
}) {
  /* ── Icon left, figure right ─────────────────────────────────────────────
   * The label used to be uppercase above the number, with nothing else in the
   * card. Sentence case reads faster at this size, and the icon chip is what
   * makes a row of metrics scannable as a row rather than as four paragraphs
   * that happen to be adjacent.
   *
   * No coloured top accent, deliberately: the emphasised tile is often a STATUS
   * tone, so utilisation at 20% drew a red bar above an already-red number and
   * became the loudest thing on the page. Emphasis is carried by the figure's
   * size and tone alone.
   */
  return (
    <div
      className={cx(
        "flex items-center rounded-ref-card border border-ref-line bg-ref-surface shadow-ref",
        size === "lg"
          ? "gap-4 px-4 py-4 2xl:gap-[1.375rem] 2xl:px-[1.3rem] 2xl:py-[1.05rem]"
          : "gap-4 px-5 py-5",
      )}
    >
      {icon ? (
        <span
          aria-hidden
          className={cx(
            "grid shrink-0 place-items-center rounded-full",
            size === "lg" ? "size-14 2xl:size-[4.75rem]" : "size-[3.25rem]",
            CHIP[chip],
          )}
        >
          {icon}
        </span>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start justify-between gap-2">
          <p
            /* Wraps below the render's own width, truncates at it.
             *
             * A metric's label is what its number is OF. "Complete Worklogs"
             * cut to "Complete Wor…" leaves a figure that means nothing, and at
             * 1280 a quarter-width card cannot hold that label on one line at
             * any type size worth reading. Two lines costs a few pixels of card
             * height; an ellipsis costs the card its meaning. */
            className={cx(
              "font-medium text-ref-ink-2 2xl:truncate",
              size === "lg"
                ? "text-[0.82rem] xl:text-[0.88rem] 2xl:text-[0.98rem]"
                : "text-[0.86rem] xl:text-[0.92rem]",
            )}
          >
            {label}
          </p>
          {badge ? (
            <span
              className={cx(
                "tabular shrink-0 rounded-chip px-1.5 py-0.5 text-[11px] font-semibold",
                badgeTone === "success"
                  ? "bg-success-subtle text-success-text"
                  : badgeTone === "warning"
                    ? "bg-warning-subtle text-warning-text"
                    : badgeTone === "danger"
                      ? "bg-danger-subtle text-danger-text"
                      : "bg-primary-subtle text-primary-text",
              )}
            >
              {badge}
            </span>
          ) : null}
        </div>

        <p
          className={cx(
            "tabular mt-0.5 font-extrabold tracking-tight",
            size === "lg" ? "text-[1.75rem] leading-none 2xl:text-[2.3rem]" : "leading-tight",
            size === "lg" ? "" : emphasis ? "text-[1.85rem]" : "text-[1.6rem]",
            value === null ? "text-ref-ink-3" : tone === "neutral" ? "text-ref-ink" : TONE_TEXT[tone],
          )}
        >
          {value === null ? (
            <span className="text-base font-normal">Not measurable</span>
          ) : (
            <>
              {value}
              {suffix ? (
                <span className="ml-1 text-base font-normal text-muted">{suffix}</span>
              ) : null}
            </>
          )}
        </p>

        {delta ? (
          <p
            className={cx(
              "tabular mt-1 text-xs font-medium",
              deltaTone ? TONE_TEXT[deltaTone] : "text-muted",
            )}
          >
            {delta}
          </p>
        ) : null}

        {status || timeframe || hint ? (
          <div className="mt-auto pt-1.5">
            {status ? <p className="text-[0.8rem] font-medium text-ref-ink">{status}</p> : null}
            {hint ? <p className="text-[0.8rem] text-ref-ink-3">{hint}</p> : null}
            {timeframe ? <p className="mt-0.5 text-xs text-subtle">{timeframe}</p> : null}
          </div>
        ) : null}
      </div>

      {trailing ? <div className="shrink-0 self-center">{trailing}</div> : null}
    </div>
  );
}

/**
 * A percentage as a bar plus its value.
 *
 * `label` carries the textual status alongside the colour, so the bar is not
 * the only thing distinguishing healthy from concerning (§21).
 */
export function Meter({
  value,
  tone = "primary",
  label,
  target,
}: {
  value: number | null;
  tone?: Tone;
  label?: string;
  target?: number | null;
}) {
  const tones: Record<Tone, string> = {
    neutral: "bg-subtle",
    success: "bg-success",
    warning: "bg-warning",
    danger: "bg-danger",
    info: "bg-info",
    primary: "bg-primary",
  };

  if (value === null) {
    return <span className="text-sm text-subtle">Not measurable</span>;
  }

  return (
    <div className="flex items-center gap-2">
      <div className="relative h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-sunken">
        <div
          className={cx("h-full rounded-full", tones[tone])}
          style={{ width: `${Math.min(100, Math.max(0, value))}%` }}
        />
        {target != null && target > 0 && target <= 100 ? (
          <span
            aria-hidden
            className="absolute inset-y-0 w-px bg-content/40"
            style={{ left: `${target}%` }}
          />
        ) : null}
      </div>
      <span className="tabular text-sm text-content">{value}%</span>
      {label ? <span className="hidden text-xs text-muted lg:inline">{label}</span> : null}
    </div>
  );
}

/** Label/value pairs for a detail header — the facts that identify a record. */
export function DescriptionList({
  items,
}: {
  items: Array<{ label: string; value: ReactNode }>;
}) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-4">
      {items.map((item) => (
        <div key={item.label} className="min-w-0">
          <dt className="text-xs font-medium uppercase tracking-wide text-muted">{item.label}</dt>
          <dd className="mt-1 truncate text-sm text-content">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * The summary strip: a row of small figures about the set below it.
 *
 * ── Not a row of metric cards ─────────────────────────────────────────────
 * `StatTile` is a card, and four of them above a filter bar and a table is
 * three tiers of box before the reader reaches any data. The strip states the
 * same kind of fact in one bordered band — same icon chip, same tinted family,
 * a smaller figure — so a list screen reads as filters, then a summary, then
 * the rows, rather than as a dashboard that happens to have a table under it.
 *
 * It carries counts and durations the response ALREADY contains. Nothing here
 * fetches, and nothing here adds up rows on screen: a page of twelve out of
 * twelve hundred would otherwise report twelve.
 */
export function SummaryStrip({ children }: { children: ReactNode }) {
  return (
    /* The reference strip: one wide white band, generous groups, thin vertical
       rules between them rather than gaps alone. */
    <div className="flex flex-wrap items-center gap-y-4 rounded-ref-card border border-ref-line bg-ref-surface px-6 py-5 shadow-ref [&>*+*]:border-l [&>*+*]:border-ref-line [&>*+*]:pl-8 [&>*]:pr-8">
      {children}
    </div>
  );
}

/** One figure in a `SummaryStrip`. */
export function StripStat({
  icon,
  chip = "primary",
  value,
  label,
  sublabel,
}: {
  icon: ReactNode;
  chip?: ChipTone;
  value: ReactNode;
  label: string;
  /** The reference's third line — "Across your team", "Need follow up". */
  sublabel?: string;
}) {
  return (
    <div className="flex items-center gap-3.5">
      <span
        aria-hidden
        className={cx("grid size-[3.25rem] shrink-0 place-items-center rounded-full", CHIP[chip])}
      >
        {icon}
      </span>
      <span>
        <span className="tabular block text-[1.5rem] font-extrabold leading-tight text-ref-ink">
          {value}
        </span>
        <span className="block text-[0.85rem] leading-tight text-ref-ink-2">{label}</span>
        {sublabel ? (
          <span className="block text-[0.75rem] leading-tight text-ref-ink-3">{sublabel}</span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * Somebody's photograph, or their initials.
 *
 * ── One avatar, and it used to be two ─────────────────────────────────────
 * This lived in `AccountDialogs`, which is a module about the profile and
 * password dialogs — so every screen that wanted a face imported it from a
 * file named for something else, and the shared kit had no avatar at all. The
 * next screen that needed one wrote a second, which is exactly what happened.
 *
 * ── Initials, never a generated face ──────────────────────────────────────
 * `avatarUrl` is used when the record has one. What this must never do is
 * invent one: a placeholder portrait attached to a real named person reads as
 * their photograph.
 */
export function Avatar({
  name,
  avatarUrl,
  size = 40,
  className = "",
}: {
  name: string;
  avatarUrl: string | null;
  /** Pixels, square. Sized by the row it sits in rather than by a scale name. */
  size?: number;
  className?: string;
}) {
  const dimension = { width: size, height: size };
  if (avatarUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={avatarUrl}
        alt=""
        style={dimension}
        className={`shrink-0 rounded-full object-cover ${className}`}
      />
    );
  }
  return (
    <span
      aria-hidden
      style={dimension}
      className={`flex shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
        className || "bg-primary-subtle text-primary-text"
      }`}
    >
      {initialsOf(name) || "?"}
    </span>
  );
}

/** Initials, for when there is no picture. Never a generated cartoon. */
export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}
