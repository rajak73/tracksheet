/* eslint-disable @next/next/no-img-element */
import type { CSSProperties } from "react";

/**
 * The instructor at a laptop, from the supplied reference renders.
 *
 * ── The real asset, not a reconstruction ──────────────────────────────────
 * This was an inline SVG I drew, because the references only existed as images
 * in a conversation and there was nothing on disk to crop. The PNGs are on disk
 * now, so both variants below are cropped straight out of them with Pillow and
 * live in `public/illustrations/`:
 *
 *   instructor-hero.png    the dashboard hero, quote and figure together,
 *                          cropped across the band's full height so its top
 *                          and bottom edges coincide with the band's own
 *   instructor-panel.png   the smaller variant the Week and Month AI panels use
 *
 * A local file rather than a runtime URL: the page makes no external request,
 * and the asset cannot 404 out from under the hero.
 *
 * `alt=""` on purpose. It is decoration beside a heading that already says what
 * the screen is; announcing it would be noise.
 */
export function HeroIllustration({
  className,
  style,
  variant = "hero",
}: {
  className?: string;
  /** Positioning and masking the hero band supplies; see its own comment. */
  style?: CSSProperties;
  /** `hero` for the dashboard banner, `panel` for an AI insight card. */
  variant?: "hero" | "panel";
}) {
  const src =
    variant === "hero"
      ? "/illustrations/instructor-hero.png"
      : "/illustrations/instructor-panel.png";
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      className={className}
      style={style}
      /* Intrinsic size of the crop, so the browser reserves the right box and
         the hero does not reflow when the image lands. The hero crop spans the
         band's FULL height (230px) on purpose — see the band's own comment. */
      width={variant === "hero" ? 556 : 450}
      height={variant === "hero" ? 230 : 155}
    />
  );
}
