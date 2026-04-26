import { describe, it, expect, beforeAll } from "vitest";
import { normalizeMarket, searchInPool } from "../src/lib/market-search.js";

// ============================================================
// Tweet Counter — tests for finding tweet-count markets
// and bracket matching logic from background.js
// ============================================================

const GAMMA_API = "https://gamma-api.polymarket.com";

let marketPool = [];

beforeAll(async () => {
  // Fetch real markets — include enough to catch tweet-count markets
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

  // Also fetch events (tweet-count markets are grouped in events)
  const evRes = await fetch(
    `${GAMMA_API}/events?closed=false&active=true&limit=100&order=volume&ascending=false`
  );
  if (evRes.ok) {
    const events = await evRes.json();
    for (const ev of events) {
      if (ev.markets) allMarkets.push(...ev.markets);
    }
  }

  // Deduplicate
  const seen = new Set();
  const unique = [];
  for (const m of allMarkets) {
    if (m.id && !seen.has(m.id)) {
      seen.add(m.id);
      unique.push(m);
    }
  }

  marketPool = unique.map(normalizeMarket);
  console.log(`[Setup] Loaded ${marketPool.length} markets (with events)`);
});

// Replicate findTweetCountMarkets logic from background.js
function findTweetCountMarkets(username, pool) {
  const name = username.toLowerCase();
  const nameMap = {
    elonmusk: ["elon musk", "elon", "musk"],
    realdonaldtrump: ["donald trump", "trump"],
    potus: ["donald trump", "trump"],
  };
  const searchNames = nameMap[name] || [name];

  const tweetMarkets = [];
  for (const m of pool) {
    const q = m.question.toLowerCase();
    const hasName = searchNames.some(n => q.includes(n));
    if (!hasName) continue;
    const hasTweetWord = /\btweet|post\b/.test(q);
    if (!hasTweetWord) continue;
    const rangeMatch = q.match(/(\d+)[-–](\d+)\s+tweet/);
    const plusMatch = q.match(/(\d+)\+\s+tweet/);
    if (rangeMatch) {
      tweetMarkets.push({
        ...m,
        _bracketLow: parseInt(rangeMatch[1]),
        _bracketHigh: parseInt(rangeMatch[2]),
      });
    } else if (plusMatch) {
      tweetMarkets.push({
        ...m,
        _bracketLow: parseInt(plusMatch[1]),
        _bracketHigh: Infinity,
      });
    }
  }

  tweetMarkets.sort((a, b) => a._bracketLow - b._bracketLow);
  return tweetMarkets;
}

function findMatchingBracket(count, markets) {
  for (const m of markets) {
    if (count >= m._bracketLow && count <= m._bracketHigh) return m;
  }
  return null;
}

describe("Tweet counter: Elon Musk tweet-count markets", () => {
  it("finds Elon Musk tweet-count bracket markets", () => {
    const markets = findTweetCountMarkets("elonmusk", marketPool);
    console.log(`Found ${markets.length} Elon tweet-count brackets`);
    expect(markets.length).toBeGreaterThan(5);

    // Verify brackets are sorted
    for (let i = 1; i < markets.length; i++) {
      expect(markets[i]._bracketLow).toBeGreaterThanOrEqual(markets[i - 1]._bracketLow);
    }
  });

  it("brackets cover a reasonable range (0 to 500+)", () => {
    const markets = findTweetCountMarkets("elonmusk", marketPool);
    if (!markets.length) return; // skip if no markets

    const lowest = markets[0]._bracketLow;
    const highest = markets[markets.length - 1]._bracketLow;
    expect(lowest).toBeLessThanOrEqual(20);
    expect(highest).toBeGreaterThanOrEqual(400);
  });

  it("brackets have valid outcome prices", () => {
    const markets = findTweetCountMarkets("elonmusk", marketPool);
    for (const m of markets.slice(0, 5)) {
      expect(m.outcomePrices).toBeDefined();
      // outcomePrices can be string or object
      if (typeof m.outcomePrices === "object" && m.outcomePrices !== null) {
        const yes = m.outcomePrices.yes ?? m.outcomePrices[0];
        expect(Number(yes)).toBeGreaterThanOrEqual(0);
        expect(Number(yes)).toBeLessThanOrEqual(1);
      }
    }
  });

  it("correctly matches a count to a bracket", () => {
    const markets = findTweetCountMarkets("elonmusk", marketPool);
    if (!markets.length) return;

    // Find bracket for 100 tweets
    const bracket100 = findMatchingBracket(100, markets);
    if (bracket100) {
      expect(bracket100._bracketLow).toBeLessThanOrEqual(100);
      expect(bracket100._bracketHigh).toBeGreaterThanOrEqual(100);
      console.log(`100 tweets → bracket: ${bracket100._bracketLow}-${bracket100._bracketHigh}`);
    }

    // Find bracket for 250 tweets
    const bracket250 = findMatchingBracket(250, markets);
    if (bracket250) {
      expect(bracket250._bracketLow).toBeLessThanOrEqual(250);
      expect(bracket250._bracketHigh).toBeGreaterThanOrEqual(250);
      console.log(`250 tweets → bracket: ${bracket250._bracketLow}-${bracket250._bracketHigh}`);
    }
  });

  it("does NOT find tweet-count markets for random users", () => {
    const markets = findTweetCountMarkets("randomuser12345", marketPool);
    expect(markets.length).toBe(0);
  });
});

describe("Tweet counter: bracket edge cases", () => {
  it("handles 0 tweets", () => {
    const markets = findTweetCountMarkets("elonmusk", marketPool);
    if (!markets.length) return;
    const bracket = findMatchingBracket(0, markets);
    if (bracket) {
      expect(bracket._bracketLow).toBe(0);
    }
  });

  it("handles very high count (580+)", () => {
    const markets = findTweetCountMarkets("elonmusk", marketPool);
    if (!markets.length) return;
    const bracket = findMatchingBracket(600, markets);
    if (bracket) {
      // Should be the "580+" or highest bracket
      expect(bracket._bracketHigh).toBe(Infinity);
      console.log(`600 tweets → bracket: ${bracket._bracketLow}+ (infinity)`);
    }
  });
});

describe("Background: loadCategoryMarkets equivalent", () => {
  it("fetches trending markets from Gamma API", async () => {
    const res = await fetch(
      `${GAMMA_API}/events?closed=false&active=true&limit=8&order=volume&ascending=false`
    );
    expect(res.ok).toBe(true);
    const events = await res.json();
    expect(events.length).toBeGreaterThan(0);

    // Each event should have markets
    const withMarkets = events.filter(e => e.markets?.length > 0);
    expect(withMarkets.length).toBeGreaterThan(0);

    console.log(`Trending: ${events.length} events, ${withMarkets.length} with markets`);
    for (const ev of events.slice(0, 3)) {
      console.log(`  ${ev.title} (${ev.markets?.length || 0} markets)`);
    }
  });

  it("fetches politics category markets", async () => {
    const res = await fetch(
      `${GAMMA_API}/events?closed=false&active=true&limit=8&order=volume&ascending=false&tag_slug=politics`
    );
    expect(res.ok).toBe(true);
    const events = await res.json();
    expect(events.length).toBeGreaterThan(0);
    console.log(`Politics: ${events.length} events`);
  });

  it("fetches crypto category markets", async () => {
    const res = await fetch(
      `${GAMMA_API}/events?closed=false&active=true&limit=8&order=volume&ascending=false&tag_slug=crypto`
    );
    expect(res.ok).toBe(true);
    const events = await res.json();
    expect(events.length).toBeGreaterThan(0);
    console.log(`Crypto: ${events.length} events`);
  });
});
