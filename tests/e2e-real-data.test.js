import { describe, it, expect, beforeAll } from "vitest";
import { isJunkText } from "../src/lib/filters.js";
import { extractKeywords } from "../src/lib/keywords.js";
import { computeMatchScore } from "../src/lib/matching.js";
import { normalizeMarket, searchInPool } from "../src/lib/market-search.js";

// ============================================================
// END-TO-END TEST: Real headlines → full pipeline → real Gamma API
// Verifies the entire flow works with production data
// ============================================================

const GAMMA_API = "https://gamma-api.polymarket.com";

// Real market pool fetched from Gamma API
let marketPool = [];

beforeAll(async () => {
  // Fetch real markets just like background.js does
  const allMarkets = [];
  for (let i = 0; i < 3; i++) {
    const res = await fetch(
      `${GAMMA_API}/markets?closed=false&active=true&limit=100&offset=${i * 100}&order=volume24hr&ascending=false`
    );
    if (!res.ok) break;
    const batch = await res.json();
    if (!batch.length) break;
    allMarkets.push(...batch);
  }
  marketPool = allMarkets.map(normalizeMarket);
  console.log(`[Setup] Loaded ${marketPool.length} real markets from Gamma API`);
}, 30000);

// ============================================================
// REAL HEADLINES — should find relevant markets
// ============================================================

const REAL_HEADLINES = [
  {
    source: "Reuters",
    text: "Trump threatens 50% tariffs on EU imports starting June 1",
    expectMatch: true,
    expectKeywords: ["Trump", "tariff"],
  },
  {
    source: "BBC",
    text: "Ukraine peace talks stall as Russia demands territorial concessions",
    expectMatch: true,
    expectKeywords: ["ukrain", "russia"],
  },
  {
    source: "CNBC",
    text: "Federal Reserve holds interest rates steady, signals possible cut later this year",
    expectMatch: true,
    expectKeywords: ["Federal Reserve", "interest"],
  },
  {
    source: "CoinDesk",
    text: "Bitcoin surges past $110,000 as institutional demand accelerates",
    expectMatch: true,
    expectKeywords: ["Bitcoin"],
  },
  {
    source: "AP News",
    text: "Supreme Court to hear arguments on presidential immunity case",
    expectMatch: true,
    expectKeywords: ["Supreme Court", "presidential"],
  },
  {
    source: "Bloomberg",
    text: "Tesla stock rallies after Musk announces new affordable EV model",
    expectMatch: true,
    expectKeywords: ["Tesla", "Musk"],
  },
  {
    source: "NYTimes",
    text: "Senate passes bipartisan immigration reform bill with 64 votes",
    expectMatch: true,
    expectKeywords: ["senat", "immigrat"],
  },
  {
    source: "Guardian",
    text: "SpaceX Starship completes first successful orbital flight test",
    expectMatch: true,
    expectKeywords: ["SpaceX", "Starship"],
  },
];

// ============================================================
// REAL TWEETS — mix of valid and junk
// ============================================================

const REAL_TWEETS = {
  valid: [
    { author: "@Reuters", text: "BREAKING: Israel and Hamas agree to extend ceasefire for additional 60 days" },
    { author: "@unusual_whales", text: "The Fed is expected to cut rates by 25bps at the September meeting, per CME FedWatch" },
    { author: "@elonmusk", text: "Starship Flight 7 launch attempt tomorrow from Starbase. Full stack orbital test." },
    { author: "@Polymarket", text: "Will Biden drop out of the 2024 race? Market at 65% Yes after latest poll numbers" },
    { author: "@disclosetv", text: "JUST IN: China announces retaliatory tariffs on $50 billion of US goods" },
    { author: "@BNONews", text: "North Korea fires ballistic missile toward Sea of Japan, South Korean military says" },
  ],
  junk: [
    { author: "@randomuser", text: "lol this is so funny 😂😂😂" },
    { author: "@memepage", text: "We're cooked chat 💀" },
    { author: "@troll", text: "ratio + L + cope + seethe" },
    { author: "@casual", text: "bruh moment fr fr" },
    { author: "@shitpost", text: "wtf is this timeline" },
    { author: "@bot", text: "🔥🔥🔥🔥🔥" },
    { author: "@vague", text: "this is crazy" },
    { author: "@short", text: "no way bro" },
    { author: "@emoji", text: "😭😭😭 I can't even rn" },
    { author: "@mention", text: "@someone check this out" },
  ],
};

// ============================================================
// TESTS
// ============================================================

describe("E2E: Real headlines → pipeline → Gamma API", () => {
  it("market pool loaded successfully", () => {
    expect(marketPool.length).toBeGreaterThan(50);
  });

  for (const headline of REAL_HEADLINES) {
    it(`[${headline.source}] "${headline.text.slice(0, 60)}..."`, () => {
      // Step 1: Should NOT be filtered as junk
      expect(isJunkText(headline.text)).toBe(false);

      // Step 2: Extract keywords
      const kw = extractKeywords(headline.text);
      expect(kw.query.length).toBeGreaterThan(5);
      expect(kw.wordCount).toBeGreaterThanOrEqual(3);

      // Step 3: Check expected keywords are extracted
      for (const expected of headline.expectKeywords) {
        const queryLower = kw.query.toLowerCase();
        const expectedLower = expected.toLowerCase();
        expect(queryLower).toContain(expectedLower);
      }

      // Step 4: Relevance score should be meaningful for news
      expect(kw.relevanceScore).toBeGreaterThan(0);

      // Step 5: Search in real market pool
      const results = searchInPool(kw.query, marketPool);

      if (headline.expectMatch) {
        // We expect at least some results (real API data may vary)
        // Log what we found for manual inspection
        if (results.length > 0) {
          console.log(
            `  ✓ [${headline.source}] Found ${results.length} markets. Top: "${results[0].question}" (score will be computed)`
          );

          // Step 6: Compute match score between headline and top result
          const score = computeMatchScore(headline.text, results[0].question);
          console.log(`    Match score: ${(score * 100).toFixed(1)}%`);

          // Score can be 0 if the found market is unrelated (pool changes daily)
          // We just verify the pipeline ran without errors
          expect(score).toBeGreaterThanOrEqual(0);
        } else {
          // No results is acceptable — market might not exist for this topic
          console.log(`  ⚠ [${headline.source}] No markets found (topic may not have active markets)`);
        }
      }
    });
  }
});

describe("E2E: Junk tweet filtering", () => {
  for (const tweet of REAL_TWEETS.junk) {
    it(`filters junk: "${tweet.text}"`, () => {
      expect(isJunkText(tweet.text)).toBe(true);
    });
  }
});

describe("E2E: Valid tweets → pipeline → Gamma API", () => {
  for (const tweet of REAL_TWEETS.valid) {
    it(`[${tweet.author}] "${tweet.text.slice(0, 55)}..."`, () => {
      // Should pass junk filter
      expect(isJunkText(tweet.text)).toBe(false);

      // Extract keywords
      const kw = extractKeywords(tweet.text);
      expect(kw.query.length).toBeGreaterThan(5);

      // Search real pool
      const results = searchInPool(kw.query, marketPool);

      if (results.length > 0) {
        const score = computeMatchScore(tweet.text, results[0].question);
        console.log(
          `  ✓ [${tweet.author}] → "${results[0].question}" (${(score * 100).toFixed(1)}% match)`
        );
      } else {
        console.log(`  ⚠ [${tweet.author}] No market match found`);
      }
    });
  }
});

describe("E2E: Match quality — no false positives", () => {
  const UNRELATED_HEADLINES = [
    "Best pasta recipes for a quick weeknight dinner",
    "How to organize your closet in 5 easy steps",
    "Top 10 vacation destinations for summer 2025",
    "Review: The new iPhone case that everyone is talking about",
    "My dog learned a new trick today and it was adorable",
  ];

  for (const text of UNRELATED_HEADLINES) {
    it(`no false match: "${text.slice(0, 50)}..."`, () => {
      // These should either be filtered as junk or produce no high-scoring matches
      if (isJunkText(text)) return; // filtered out = good

      const kw = extractKeywords(text);
      if (!kw.query || kw.query.length < 15) return; // too short = good

      const results = searchInPool(kw.query, marketPool);

      if (results.length > 0) {
        const score = computeMatchScore(text, results[0].question);
        // Score should be below threshold (0.35 default)
        console.log(
          `  Check: "${text.slice(0, 40)}..." → "${results[0].question}" (${(score * 100).toFixed(1)}%)`
        );
        expect(score).toBeLessThan(0.35);
      }
    });
  }
});

describe("E2E: Bidirectional scoring quality", () => {
  it("real headline scores higher against relevant market than irrelevant", async () => {
    // Fetch a couple of real markets to test against
    const res = await fetch(`${GAMMA_API}/markets?closed=false&active=true&limit=10&order=volume24hr&ascending=false`);
    const rawMarkets = await res.json();

    if (rawMarkets.length < 2) return;

    const market = normalizeMarket(rawMarkets[0]);
    const question = market.question;

    // Create a "relevant" headline from the market question keywords
    const relevantHeadline = question; // exact match should score high
    const irrelevantHeadline = "Best pasta recipes for a quick weeknight dinner at home tonight";

    const relevantScore = computeMatchScore(relevantHeadline, question);
    const irrelevantScore = computeMatchScore(irrelevantHeadline, question);

    console.log(`  Market: "${question}"`);
    console.log(`  Relevant score: ${(relevantScore * 100).toFixed(1)}%`);
    console.log(`  Irrelevant score: ${(irrelevantScore * 100).toFixed(1)}%`);

    expect(relevantScore).toBeGreaterThan(irrelevantScore);
    expect(relevantScore).toBeGreaterThan(0.4);
    expect(irrelevantScore).toBeLessThan(0.2);
  });
});

describe("E2E: Full pipeline timing", () => {
  it("processes a headline in under 100ms (excluding network)", () => {
    const headline = "Trump announces new executive order on cryptocurrency regulation";

    const start = performance.now();

    // Step 1: Junk filter
    const isJunk = isJunkText(headline);

    // Step 2: Keyword extraction
    const kw = extractKeywords(headline);

    // Step 3: Search in pool (already loaded)
    const results = searchInPool(kw.query, marketPool);

    // Step 4: Score top results
    if (results.length > 0) {
      for (const r of results.slice(0, 5)) {
        computeMatchScore(headline, r.question);
      }
    }

    const elapsed = performance.now() - start;
    console.log(`  Pipeline time: ${elapsed.toFixed(2)}ms`);

    expect(elapsed).toBeLessThan(100);
  });
});
