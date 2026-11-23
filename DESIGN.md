# Design

## Components

| Component | Rule |
|---|---|
| Extension icon (`media/icon.png`) | 256×256 PNG. The pipeline graph from `media/pipeline.svg`, white strokes on a `#24292f` rounded square. No GitLab orange and no tanuki. |
| Marketplace banner (`galleryBanner` in `package.json`) | `color` `#24292f`, `theme` `dark`, so it matches the extension icon. |

## Vocabulary

**Affiliation notice**: The exact sentence "Not affiliated with or endorsed by GitLab Inc.", shown near the top of `README.md`, which is also the Marketplace page.
_Avoid_: "unofficial", "community", "third-party" as a substitute for the notice
