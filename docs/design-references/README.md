# Design references

The ten generated renders that are the visual source of truth for this product.

Save the PNGs here with these exact names — the tooling and the parity notes
refer to them by name:

    instructor-dashboard.png
    instructor-day.png
    instructor-week.png
    instructor-month.png
    manager-dashboard.png
    team-worklogs.png
    instructor-details.png
    admin-dashboard.png
    organization-worklogs.png
    system-health.png

system-health.png` is kept as a STYLE reference only — metric-card shape,
pastel chip colours, pipeline card, table treatment. The System Health feature
itself was removed deliberately and must not be rebuilt from it.

## Why these are here

The reference renders are the only thing that can settle a question about
spacing, colour or composition. Without them on disk, those constants have to
be read by eye from a chat window, which is close but not measured — and the
hero illustration has to be reconstructed rather than cropped from the real
asset.

With them here:

- colours can be sampled programmatically instead of estimated
- sidebar width, header height, card radius, chip and ring sizes can be
  measured instead of judged
- the instructor-at-laptop illustration can be cropped out and used directly,
  replacing the inline-SVG stand-in in `src/app/_components/HeroIllustration.tsx`

## Committing them

These are the client's design assets and this repository is public. Decide
deliberately whether they belong in git. If they should stay local, add

    docs/design-references/*.png

to `.gitignore` — this README is safe to keep either way.
