# CWS Screenshot & Promo Tile Guide

## Requirements

| Asset | Dimensions | Format | Required |
|-------|-----------|--------|----------|
| Screenshots | 1280x800 px | PNG or JPEG | 1-5 (aim for 5) |
| Small promo tile | 440x280 px | PNG or JPEG | Yes |

## Screenshot Plan (5 screenshots)

### Screenshot 1: Tweet with OddsLens Overlay
- Show a real tweet about a current event with the OddsLens overlay visible below it
- The overlay should display Yes/No prices, volume, and the market question
- This is the hero screenshot -- it shows the core value proposition

### Screenshot 2: Popup Dashboard with Trending Markets
- Open the OddsLens popup on X.com
- Show the Markets tab with trending prediction markets loaded
- Category pills (trending, politics, crypto, sports) should be visible

### Screenshot 3: Popup Search
- Show the popup with a search query entered
- Results should show relevant markets matching the search term

### Screenshot 4: Multiple Overlays on Timeline
- Scroll to show 2-3 tweets each with their own OddsLens overlay
- Demonstrates that the extension works across the timeline, not just one tweet

### Screenshot 5: Settings Panel
- Show the Settings tab in the popup
- Display the sensitivity slider, site toggles, and AI settings section
- Demonstrates configurability

## How to Capture Screenshots

1. Build production extension: `cd oddslens-extension && npm run build:prod`
2. Load in Chrome: `chrome://extensions` -> Developer mode -> Load unpacked -> select `dist/`
3. Navigate to X.com and find tweets about current events
4. Wait for overlays to appear (may take a few seconds for market data to load)
5. Use Chrome DevTools Device Mode or a screenshot tool to capture at exactly 1280x800
6. Alternatively: resize browser window to 1280x800 and take full-window screenshot

## Promo Tile (440x280)

- This is a marketing/branding image, not a screenshot
- Should include the OddsLens logo/name and a brief visual showing the concept
- Can be created in Figma, Canva, or any design tool
- Keep text minimal and readable at small sizes

## Submission Notes

- Screenshots must show the REAL extension with LIVE data (no mockups)
- CWS reviewers verify screenshots reflect actual extension behavior
- Upload in the CWS Developer Dashboard under "Store Listing" -> "Graphic Assets"
