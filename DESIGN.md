# Design

## Components

| Component | Rule |
|---|---|
| Extension icon (`media/icon.png`) | 256×256 PNG. The pipeline graph from `media/pipeline.svg`, white strokes on a `#24292f` rounded square. No GitLab orange and no tanuki. Source: `media/icon.svg` (not shipped): the graph scaled ×9, stroke 1.8 (heavier than the view icon's 1.6 so it reads at 32 px), corner radius 56. Regenerate `icon.png` from it with an SVG renderer that draws strokes (`rsvg-convert`); ImageMagick's built-in renderer drops them. |
| Marketplace banner (`galleryBanner` in `package.json`) | `color` `#24292f`, `theme` `dark`, so it matches the extension icon. |

## Vocabulary

**Affiliation notice**: The exact sentence "Not affiliated with or endorsed by GitLab Inc.", shown near the top of `README.md`, which is also the Marketplace page.
_Avoid_: "unofficial", "community", "third-party" as a substitute for the notice
