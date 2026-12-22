# AutoBanner

Obsidian plugin to set per-note banners (`banner:` frontmatter) from:
- A specific image or random image in any vault folder (default `_banners`)
- Open-access sources (no API keys, non-anatomy): Notes with a tag, Art Institute of Chicago, The Met, Cleveland Museum of Art, V&A Museum, Bing daily, Library of Congress, Wikimedia featured, Wikimedia landscapes, Ukiyo-e, Botanical prints, Architecture, and NASA
- Optional API-key sources (configured in Settings → API keys, stored locally in `data.json`): Unsplash (`Access Key`) and Pexels (`API key`)
- A direct image URL or `[[wikilink]]`

## Usage
- Hover over a note title (when no banner is set) to click **`+ banner`**, or use Command palette / right-click menu → `AutoBanner: Set banner…`.
- Hover (or tap on mobile) a banner for `Change`, `Random`, and **`⋯`** (`Full width` / `Note width`, `No fade` / `Fade`, `B&W` / `Color`, `Position` drag mode with `Done`, `Remove`); **drag the bottom edge** (double-click to reset) or use the **Height** slider in `URL / Current` to resize per note.
- All per-note overrides are stored in a single text property: `banner-style` (e.g. `y=64 h=183 full nofade bw`). Legacy `banner-y`/`-h`/`-full`/`-fade`/`-bw` keys are read and migrated automatically on edit.
