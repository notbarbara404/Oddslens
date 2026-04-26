# OddsLens — Chrome Extension

Overlays Polymarket prediction market odds on X.com tweets in real time.

## Build

```bash
npm install
npm run build:prod          # minified root + oddslens-v<version>.zip
npm run build               # unminified dev build
npm run dev                 # esbuild watch mode
npm test                    # vitest suite
```

esbuild emits `content.js` / `background.js` / `popup.js` next to
`manifest.json` at the extension root (gitignored). The zip produced by
`build:prod` is what ships to the Chrome Web Store.

## Load unpacked (development)

`chrome://extensions` → enable Developer mode → **Load unpacked** → select
`oddslens-extension/`. Run `npm run build` (or `npm run dev` for watch mode)
at least once so the bundled JS exists, then hit the reload icon in Chrome
after any `src/` edit.

## Layout

```
src/
  background.js     Service worker — market pool, search, LLM, message router
  content.js        X.com content script — DOM scanning, overlay rendering
  popup.js          Popup UI — markets, search, settings
  lib/
    settings.js       Canonical settings schema + sanitizer
    matching.js       Tweet↔market relevance scoring
    keywords.js       Keyword extraction and event patterns
    filters.js        Junk text detection, stop words
    format.js         Display helpers (escHtml, pct, timeLeft, price parsing)
    market-search.js  Polymarket market normalization
    embeddings.js     Cosine similarity for optional embedding rerank
    synonyms.js       Phrase synonym expansion
    stemmer.js        Porter stemmer
manifest.json       MV3 manifest (X.com only)
popup.html/.css     Popup markup + styles
overlay.css         Injected overlay styles
onboarding.html/.js First-install welcome page
build.mjs           esbuild build script
tests/              Vitest suite
```

The production source of truth is `src/`. After `npm run build`, the bundled
`content.js` / `background.js` / `popup.js` sit next to the static files at
the extension root — that's what Chrome loads and what the zip ships.

## Permissions

- `storage` — for settings and market cache (`chrome.storage.local`)
- Host: `clob-v2.polymarket.com`, `gamma-api.polymarket.com` — public Polymarket APIs
- Optional host: `api.openai.com` — requested at runtime only if user enables AI matching
- Content scripts: `x.com`, `twitter.com`

## Privacy

See [PRIVACY.md](PRIVACY.md). No analytics, no accounts, no OddsLens servers.

## License

MIT — see [../LICENSE](../LICENSE).
