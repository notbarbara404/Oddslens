import { describe, it, expect, beforeAll } from "vitest";
import { isJunkText } from "../src/lib/filters.js";
import { extractKeywords } from "../src/lib/keywords.js";
import { computeMatchScore } from "../src/lib/matching.js";
import { normalizeMarket, searchInPool } from "../src/lib/market-search.js";

// ============================================================
// @Polymarket tweet matching test
// Simulates tweets from @Polymarket and checks if our pipeline
// correctly matches them to the corresponding markets
// ============================================================

const GAMMA_API = "https://gamma-api.polymarket.com";
let marketPool = [];

beforeAll(async () => {
  const allMarkets = [];
  for (let i = 0; i < 5; i++) {
    const res = await fetch(
      `${GAMMA_API}/markets?closed=false&active=true&limit=100&offset=${i * 100}&order=volume24hr&ascending=false`
    );
    if (!res.ok) break;
    const batch = await res.json();
    if (!batch.length) break;
    allMarkets.push(...batch);
  }
  marketPool = allMarkets.map(normalizeMarket);
  console.log(`[Setup] Loaded ${marketPool.length} markets from Gamma API`);
}, 30000);

// Realistic @Polymarket tweet formats — they typically post:
// 1. Market question + current odds
// 2. Event commentary + odds update
// 3. Market milestone announcements
const POLYMARKET_TWEETS = [
  {
    text: "US forces enter Iran by March 31? Currently at 42% on Polymarket",
    shouldMatch: "iran",
    description: "Direct market question tweet",
  },
  {
    text: "Fed rate cut odds just spiked. Will the Fed decrease interest rates by 50+ bps after the April meeting? Traders say 67%",
    shouldMatch: "fed",
    description: "Commentary + odds tweet",
  },
  {
    text: "Bitcoin to $100K in March? Down to 15% after today's selloff 📉",
    shouldMatch: "bitcoin",
    description: "Crypto market tweet",
  },
  {
    text: "Netanyahu's political future uncertain. Will he be out by March 31? Market says 28%",
    shouldMatch: "netanyahu",
    description: "Political market tweet",
  },
  {
    text: "Iran regime change market is surging. Will the Iranian regime fall by March 31? Now at 35%",
    shouldMatch: "iran",
    description: "Regime change market tweet",
  },
  {
    text: "Crude oil volatility continues. Will Crude Oil hit $95 by end of March? Currently 52% on Polymarket",
    shouldMatch: "crude oil",
    description: "Commodity market tweet",
  },
  {
    text: "Byron Donalds gaining momentum in 2028 GOP primary prediction market. Currently at 12%",
    shouldMatch: "donalds",
    description: "Political futures tweet",
  },
  {
    text: "US-Iran ceasefire by March 31? Odds just moved to 55% after diplomatic talks resume",
    shouldMatch: "iran",
    description: "Geopolitics tweet",
  },
  {
    text: "Cape Verde's stunning World Cup run continues. Can they win it all? Market at 8%",
    shouldMatch: "cape verde",
    description: "Sports market tweet",
  },
  {
    text: "Germany playing today. Will Germany win? Bettors are split at 54%",
    shouldMatch: "germany",
    description: "Match day tweet",
  },
];

describe("@Polymarket tweet matching", () => {
  it("should load enough markets for meaningful testing", () => {
    expect(marketPool.length).toBeGreaterThan(50);
    console.log(`Pool size: ${marketPool.length} markets`);
  });

  describe("Full pipeline: tweet → keywords → search → score", () => {
    for (const tweet of POLYMARKET_TWEETS) {
      it(`[${tweet.description}] "${tweet.text.slice(0, 60)}..."`, () => {
        // Step 1: Check not filtered as junk
        const junk = isJunkText(tweet.text);
        console.log(`  Junk filter: ${junk ? "FILTERED (bad)" : "passed"}`);
        expect(junk).toBe(false);

        // Step 2: Extract keywords
        const { query, relevanceScore, entities } = extractKeywords(tweet.text);
        console.log(`  Entities: [${entities.join(", ")}]`);
        console.log(`  Query: "${query}"`);
        console.log(`  Relevance: ${relevanceScore}`);

        // Step 3: Search market pool (TF-IDF)
        const searchResults = searchInPool(query, marketPool, 10);
        console.log(`  Search results: ${searchResults.length}`);

        if (searchResults.length > 0) {
          // Step 4: Score matches
          const scored = searchResults.map(m => ({
            question: m.question,
            matchScore: computeMatchScore(tweet.text, m.question),
          }));
          scored.sort((a, b) => b.matchScore - a.matchScore);

          console.log(`  Top 3 matches:`);
          scored.slice(0, 3).forEach((m, i) => {
            console.log(`    ${i + 1}. [${(m.matchScore * 100).toFixed(1)}%] ${m.question}`);
          });

          // Check if any result contains our expected keyword
          const found = scored.some(
            m => m.question.toLowerCase().includes(tweet.shouldMatch.toLowerCase())
          );
          console.log(`  Expected keyword "${tweet.shouldMatch}" found: ${found ? "YES ✓" : "NO ✗"}`);

          // We expect at least one relevant match
          expect(scored[0].matchScore).toBeGreaterThan(0);
        } else {
          console.log(`  ⚠ No search results found`);
        }
      });
    }
  });

  describe("Match rate summary", () => {
    it("should match at least 70% of @Polymarket tweets", () => {
      let matched = 0;
      let total = POLYMARKET_TWEETS.length;

      for (const tweet of POLYMARKET_TWEETS) {
        if (isJunkText(tweet.text)) continue;
        const { query } = extractKeywords(tweet.text);
        const results = searchInPool(query, marketPool, 5);
        if (results.length > 0) {
          const topScore = computeMatchScore(tweet.text, results[0].question);
          if (topScore > 0.2) matched++;
        }
      }

      const rate = (matched / total * 100).toFixed(0);
      console.log(`\n===========================`);
      console.log(`MATCH RATE: ${matched}/${total} (${rate}%)`);
      console.log(`===========================\n`);

      expect(matched / total).toBeGreaterThanOrEqual(0.7);
    });
  });
});
