# OddsLens Privacy Policy

**Last updated: March 2026**

## Summary

OddsLens is a browser extension that overlays Polymarket prediction market data on tweets and news headlines. We respect your privacy and collect no personal data.

## Data Collection

OddsLens does **NOT** collect, store, or transmit any personal data. Specifically:

- **No tracking**: No analytics, telemetry, or usage tracking of any kind.
- **No accounts**: No sign-up, login, or user accounts required.
- **No personal data**: We do not collect your name, email, browsing history, or any personally identifiable information.
- **No cookies**: No cookies are set by OddsLens.
- **No third-party analytics**: No Google Analytics, Mixpanel, Segment, or similar services.

## Data Stored Locally

OddsLens stores the following data locally on your device using `chrome.storage.local`:

- **Extension settings**: Your preferences (enabled sites, scan mode, sensitivity, etc.)
- **Cached market data**: A local cache of Polymarket market data to reduce API calls (automatically expires)
- **Usage counters**: Simple daily counters (matches found, items scanned) displayed in the popup

This data never leaves your browser and is not transmitted to any server.

## Network Requests

OddsLens makes the following network requests:

1. **Polymarket Gamma API** (`gamma-api.polymarket.com`): To fetch active prediction markets and event data.
2. **Polymarket CLOB API** (`clob.polymarket.com`): To fetch live orderbook and price data.
3. **OpenAI API** (optional, user-configured): If you enable AI matching and provide your own API key, tweet/headline text is sent to the OpenAI API for semantic analysis. This is entirely opt-in and uses your own API key.

No other network requests are made. OddsLens does not communicate with any OddsLens servers — there are none.

## Page Content Access

OddsLens reads the text content of tweets and headlines on supported websites to match them against Polymarket events. This text is:

- Processed entirely locally in your browser
- Used only for keyword extraction and market matching
- Never stored persistently or transmitted (unless you opt into AI matching)
- Never shared with any third party

## Supported Sites

OddsLens runs on: X (Twitter). You can disable the extension from the popup.

## Open Source

OddsLens is fully open source. The source code is bundled with the extension.

## Changes to This Policy

If we make changes to this privacy policy, we will update the "Last updated" date above.

## Contact

For questions about this privacy policy, reach out via the Chrome Web Store listing.
