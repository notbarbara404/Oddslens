import { describe, it, expect } from "vitest";
import { normalizeMarket, searchInPool } from "../src/lib/market-search.js";

// Mock raw market data as it comes from Gamma API
const mockRawMarkets = [
  {
    id: "1",
    conditionId: "c1",
    question: "Will Trump win the 2024 presidential election?",
    slug: "trump-2024",
    groupSlug: "us-election-2024",
    clobTokenIds: '["token1", "token2"]',
    outcomePrices: '["0.55", "0.45"]',
    volume: "5000000",
    liquidity: "200000",
    endDate: "2024-11-06",
    image: "https://example.com/img.png",
    description: "US presidential election market",
    outcomes: '["Yes", "No"]',
  },
  {
    id: "2",
    conditionId: "c2",
    question: "Will Bitcoin reach $100,000 by end of 2025?",
    slug: "btc-100k",
    groupSlug: "crypto-milestones",
    clobTokenIds: '["token3", "token4"]',
    outcomePrices: '["0.70", "0.30"]',
    volume: "3000000",
    liquidity: "150000",
    endDate: "2025-12-31",
    image: "",
    description: "",
    outcomes: '["Yes", "No"]',
  },
  {
    id: "3",
    conditionId: "c3",
    question: "Will SpaceX launch Starship to orbit in 2025?",
    slug: "spacex-starship",
    groupSlug: "spacex-2025",
    clobTokenIds: ["token5", "token6"],
    outcomePrices: [0.6, 0.4],
    volume: "1000000",
    liquidity: "80000",
    endDate: "2025-12-31",
    image: "",
    description: "",
  },
  {
    id: "4",
    conditionId: "c4",
    question: "Will the Federal Reserve cut interest rates in 2025?",
    slug: "fed-rate-cut",
    groupSlug: "fed-2025",
    clobTokenIds: '["token7", "token8"]',
    outcomePrices: '["0.65", "0.35"]',
    volume: "2000000",
    liquidity: "100000",
    endDate: "2025-12-31",
    image: "",
    description: "",
  },
  {
    id: "5",
    conditionId: "c5",
    question: "Will Ukraine and Russia reach a ceasefire agreement?",
    slug: "ukraine-ceasefire",
    groupSlug: "ukraine-war",
    clobTokenIds: '["token9", "token10"]',
    outcomePrices: '["0.20", "0.80"]',
    volume: "800000",
    liquidity: "50000",
    endDate: "2025-12-31",
    image: "",
    description: "",
  },
];

describe("normalizeMarket", () => {
  it("normalizes string-encoded fields", () => {
    const m = normalizeMarket(mockRawMarkets[0]);
    expect(m.id).toBe("1");
    expect(m.question).toBe("Will Trump win the 2024 presidential election?");
    expect(m.clobTokenIds).toEqual(["token1", "token2"]);
    expect(m.outcomePrices).toEqual({ yes: 0.55, no: 0.45 });
    expect(m.volumeNum).toBe(5000000);
    expect(m.url).toBe("https://polymarket.com/event/us-election-2024");
    expect(m._words).toContain("trump");
    expect(m._words).toContain("presidential");
    expect(m._words).toContain("elect"); // "election" stems to "elect"
  });

  it("handles array-encoded clobTokenIds", () => {
    const m = normalizeMarket(mockRawMarkets[2]);
    expect(m.clobTokenIds).toEqual(["token5", "token6"]);
  });

  it("handles array-encoded outcomePrices", () => {
    const m = normalizeMarket(mockRawMarkets[2]);
    expect(m.outcomePrices).toEqual({ yes: 0.6, no: 0.4 });
  });

  it("falls back to slug when groupSlug is missing", () => {
    const raw = { ...mockRawMarkets[0], groupSlug: undefined };
    const m = normalizeMarket(raw);
    expect(m.url).toContain("trump-2024");
  });

  it("defaults outcomes to Yes/No", () => {
    const raw = { ...mockRawMarkets[0], outcomes: undefined };
    const m = normalizeMarket(raw);
    expect(m.outcomes).toEqual(["Yes", "No"]);
  });
});

describe("searchInPool", () => {
  const pool = mockRawMarkets.map(normalizeMarket);

  it("finds Trump market for Trump query", () => {
    const results = searchInPool("Trump election president", pool);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe("1");
  });

  it("finds Bitcoin market for crypto query", () => {
    const results = searchInPool("Bitcoin 100k price", pool);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe("2");
  });

  it("finds SpaceX market", () => {
    const results = searchInPool("SpaceX Starship launch orbit", pool);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe("3");
  });

  it("finds Fed market for interest rate query", () => {
    const results = searchInPool("Federal Reserve interest rates cut", pool);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe("4");
  });

  it("finds Ukraine market", () => {
    const results = searchInPool("Ukraine Russia ceasefire peace", pool);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe("5");
  });

  it("returns empty for completely unrelated query", () => {
    const results = searchInPool("cooking recipe pasta italian", pool);
    expect(results.length).toBe(0);
  });

  it("returns empty for empty query", () => {
    expect(searchInPool("", pool)).toEqual([]);
    expect(searchInPool("a b", pool)).toEqual([]); // words too short
  });

  it("limits results to 5", () => {
    // Query that could match many
    const results = searchInPool("will", pool);
    expect(results.length).toBeLessThanOrEqual(5);
  });

  it("ranks by relevance (more word hits = higher)", () => {
    const results = searchInPool("Trump presidential election 2024", pool);
    if (results.length > 1) {
      // Trump market should be first since it has the most word overlap
      expect(results[0].id).toBe("1");
    }
  });
});
