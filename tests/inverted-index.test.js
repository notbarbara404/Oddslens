import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const bgSource = readFileSync(
  join(__dirname, "../src/background.js"), "utf-8"
);

describe("Inverted Index Structure", () => {
  it("uses invertedIndex Map instead of wordDocFreq", () => {
    expect(bgSource).toMatch(/let\s+invertedIndex\s*=\s*new\s+Map/);
    expect(bgSource).not.toMatch(/let\s+wordDocFreq\s*=\s*new\s+Map/);
  });

  it("uses idfCache Map for pre-computed IDF values", () => {
    expect(bgSource).toMatch(/let\s+idfCache\s*=\s*new\s+Map/);
  });

  it("rebuildSearchIndex populates invertedIndex with Set values", () => {
    expect(bgSource).toMatch(/invertedIndex\.set\([^,]+,\s*new\s+Set/);
  });

  it("rebuildSearchIndex indexes both unigrams and bigrams", () => {
    const rebuildFn = bgSource.match(
      /function rebuildSearchIndex[\s\S]*?^}/m
    );
    expect(rebuildFn).toBeTruthy();
    expect(rebuildFn[0]).toContain("m._words");
    expect(rebuildFn[0]).toContain("m._bigrams");
  });

  it("searchMarketsTFIDF uses invertedIndex.get for lookups", () => {
    const searchFn = bgSource.match(
      /async function searchMarketsTFIDF[\s\S]*?^}/m
    );
    expect(searchFn).toBeTruthy();
    expect(searchFn[0]).toContain("invertedIndex.get");
  });

  it("searchMarketsTFIDF does NOT iterate all markets linearly", () => {
    const searchFn = bgSource.match(
      /async function searchMarketsTFIDF[\s\S]*?^}/m
    );
    expect(searchFn).toBeTruthy();
    // Should NOT have "for (const m of marketPool)" inside search function
    expect(searchFn[0]).not.toMatch(/for\s*\(\s*const\s+m\s+of\s+marketPool\s*\)/);
  });
});

describe("Cold-Start Recovery", () => {
  it("loads pool from storage before API refresh", () => {
    // The init sequence should be: loadPoolFromStorage().then(() => refreshMarketPool())
    expect(bgSource).toMatch(/loadPoolFromStorage\(\)\.then\(\s*\(\)\s*=>\s*refreshMarketPool\(\)\s*\)/);
  });

  it("loadPoolFromStorage calls rebuildSearchIndex", () => {
    const loadFn = bgSource.match(
      /async function loadPoolFromStorage[\s\S]*?^}/m
    );
    expect(loadFn).toBeTruthy();
    expect(loadFn[0]).toContain("rebuildSearchIndex()");
  });
});

describe("Inverted Index Performance (Simulated)", () => {
  // Simulate the inverted index algorithm to verify O(query * posting) vs O(pool * query)
  function buildIndex(markets) {
    const index = new Map();
    for (let i = 0; i < markets.length; i++) {
      for (const w of markets[i].words) {
        if (!index.has(w)) index.set(w, new Set());
        index.get(w).add(i);
      }
    }
    return index;
  }

  function searchWithIndex(queryWords, index, markets) {
    const scores = new Map();
    for (const qw of queryWords) {
      const postings = index.get(qw);
      if (!postings) continue;
      for (const idx of postings) {
        scores.set(idx, (scores.get(idx) || 0) + 1);
      }
    }
    const results = [];
    for (const [idx, score] of scores) {
      results.push({ market: markets[idx], score });
    }
    results.sort((a, b) => b.score - a.score);
    return results.slice(0, 8);
  }

  // Generate synthetic pool of 600 markets
  const POOL_SIZE = 600;
  const syntheticPool = [];
  const topics = ["trump", "bitcoin", "ethereum", "election", "fed", "rate", "ukraine", "russia", "spacex", "starship", "ai", "openai", "google", "apple", "tesla", "climate", "inflation", "gdp", "recession", "congress"];
  for (let i = 0; i < POOL_SIZE; i++) {
    const numWords = 5 + Math.floor(Math.random() * 8);
    const words = [];
    for (let j = 0; j < numWords; j++) {
      words.push(topics[Math.floor(Math.random() * topics.length)]);
    }
    syntheticPool.push({ id: `m${i}`, words });
  }

  const index = buildIndex(syntheticPool);

  it("search completes in under 50ms for 600 markets", () => {
    const queries = [
      ["trump", "election"],
      ["bitcoin", "ethereum", "crypto"],
      ["fed", "rate", "inflation"],
      ["ukraine", "russia"],
      ["spacex", "starship", "launch"],
    ];

    for (const q of queries) {
      const start = performance.now();
      const results = searchWithIndex(q, index, syntheticPool);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(50);
      // Should find results since topics are used to generate markets
      expect(results.length).toBeGreaterThan(0);
    }
  });

  it("index build completes in under 100ms for 600 markets", () => {
    const start = performance.now();
    buildIndex(syntheticPool);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(100);
  });
});
