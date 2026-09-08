"use client";

/**
 * Worklog coverage, as a ring around its own two counts.
 *
 * ── What this is and is not ───────────────────────────────────────────────
 * It is worklog SUBMISSION coverage: expected dates that carry a worklog, over
 * dates one was expected on. It is not performance, not attendance, not
 * productivity and not a score, and the label beside it says so — the ring is
 * decoration on a pair of counts, never a replacement for them.
 *
 * The percentage is shown only alongside `covered / expected`, never instead of
 * it. "80%" cannot tell you whether that is four days of five or forty of
 * fifty, and the difference is the whole question a manager is asking.
 *
 * A period with no configured working week has no denominator, so there is
 * nothing to draw a ring from: it renders the count alone. Inventing a circle
 * there would state that nothing was expected, which is a stronger claim than
 * "nobody has said yet".
 */

import { coverageState, type Coverage } from "@/domain/worklog-coverage";

const TRACK = "var(--app-border-subtle)";

/** Complete, partial and unknown are three different answers, not two. */
function ringColour(coverage: Coverage | null): string {
  switch (coverageState(coverage)) {
    case "COMPLETE":
      return "var(--app-success)";
    case "MISSING":
      return "var(--app-warning)";
    default:
      return "var(--app-border-strong)";
  }
}

export function CoverageRing({
  coverage,
  size = 52,
  showPercent = true,
}: {
  coverage: Coverage | null;
  size?: number;
  /** The figure inside the ring. Off where the card already prints the counts. */
  showPercent?: boolean;
}) {
  const expected = coverage?.expectedDays ?? null;
  const covered = coverage?.coveredDays ?? 0;
  const known = expected !== null && expected > 0;
  const fraction = known ? Math.min(1, covered / expected) : 0;

  const stroke = 5;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;

  return (
    <span
      className="relative inline-grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={TRACK}
          strokeWidth={stroke}
        />
        {known ? (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={ringColour(coverage)}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${circumference * fraction} ${circumference}`}
            /* Twelve o'clock, clockwise — the direction a reader expects a
               proportion to fill. */
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        ) : null}
      </svg>
      {showPercent && known ? (
        <span className="tabular absolute text-[11px] font-semibold text-content">
          {Math.round((covered / expected) * 100)}%
        </span>
      ) : null}
    </span>
  );
}
