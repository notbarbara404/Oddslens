import { describe, it, expect, beforeAll } from "vitest";
import { isJunkText } from "../src/lib/filters.js";
import { extractKeywords } from "../src/lib/keywords.js";
import { computeMatchScore } from "../src/lib/matching.js";
import { normalizeMarket, searchInPool } from "../src/lib/market-search.js";

// ============================================================
// LIVE SCRAPE TEST: Fetch real news sites, extract headlines
// with our CSS selectors, run through full pipeline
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
  console.log(`\n[Setup] Loaded ${marketPool.length} real markets\n`);
}, 30000);

// Since we can't run a real browser with DOM, we'll fetch HTML and parse
// headlines using regex that mirrors our CSS selectors
// This simulates what content.js does in the browser

function extractHeadlinesFromHTML(html, patterns) {
  const headlines = [];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(html)) !== null) {
      // Get the text content (strip inner HTML tags)
      const raw = match[1].replace(/<[^>]+>/g, "").trim();
      // Decode HTML entities
      const text = raw
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&#x2F;/g, "/")
        .replace(/&nbsp;/g, " ");
      if (text && text.length > 15 && text.length < 300) {
        headlines.push(text);
      }
    }
  }
  // Deduplicate
  return [...new Set(headlines)];
}

// Run full pipeline on a headline
function analyzeHeadline(text) {
  const junk = isJunkText(text);
  if (junk) return { text, junk: true };

  const kw = extractKeywords(text);
  if (!kw.query || kw.query.length < 15 || kw.wordCount < 3) {
    return { text, junk: false, skipped: true, reason: "query too short" };
  }

  if (kw.relevanceScore < 0.2) {
    return { text, junk: false, skipped: true, reason: `low relevance (${(kw.relevanceScore * 100).toFixed(0)}%)` };
  }

  const results = searchInPool(kw.query, marketPool);
  if (!results.length) {
    return { text, junk: false, query: kw.query, relevance: kw.relevanceScore, matched: false };
  }

  // Score top results
  let bestMarket = null;
  let bestScore = 0;
  for (const m of results) {
    const score = computeMatchScore(text, m.question);
    if (score > bestScore) {
      bestScore = score;
      bestMarket = m;
    }
  }

  return {
    text,
    junk: false,
    query: kw.query,
    relevance: kw.relevanceScore,
    matched: bestScore >= 0.35,
    bestMarket: bestMarket?.question,
    matchScore: bestScore,
    wouldShow: bestScore >= 0.35,
  };
}

// ============================================================
// SITE CONFIGS — regex patterns that mirror our CSS selectors
// ============================================================

const SITES = [
  {
    name: "Reuters",
    url: "https://www.reuters.com",
    skip: true, // Reuters blocks non-browser fetch (returns redirect/403)
    patterns: [
      /<h3[^>]*>(.*?)<\/h3>/gs,
      /<a[^>]*data-testid="Heading"[^>]*>(.*?)<\/a>/gs,
      /<span[^>]*data-testid="Heading"[^>]*>(.*?)<\/span>/gs,
    ],
  },
  {
    name: "BBC",
    url: "https://www.bbc.com/news",
    patterns: [
      /<h2[^>]*data-testid="card-headline"[^>]*>(.*?)<\/h2>/gs,
      /<h3[^>]*>(.*?)<\/h3>/gs,
      /<h2[^>]*>(.*?)<\/h2>/gs,
    ],
  },
  {
    name: "CNN",
    url: "https://www.cnn.com",
    skip: true, // CNN intermittently blocks non-browser fetches, causing >15s hook timeout
    patterns: [
      /<span[^>]*class="[^"]*container__headline[^"]*"[^>]*>(.*?)<\/span>/gs,
      /<h3[^>]*class="[^"]*headline[^"]*"[^>]*>(.*?)<\/h3>/gs,
      /<span[^>]*class="[^"]*headline[^"]*"[^>]*>(.*?)<\/span>/gs,
    ],
  },
  {
    name: "AP News",
    url: "https://apnews.com",
    patterns: [
      /<h2[^>]*>(.*?)<\/h2>/gs,
      /<h3[^>]*>(.*?)<\/h3>/gs,
    ],
  },
  {
    name: "Hacker News",
    url: "https://news.ycombinator.com",
    patterns: [
      /<span class="titleline"><a[^>]*>(.*?)<\/a>/gs,
    ],
  },
];

// ============================================================
// TESTS
// ============================================================

for (const site of SITES) {
  if (site.skip) continue;
  describe(`Live scrape: ${site.name} (${site.url})`, () => {
    let headlines = [];
    let html = "";

    beforeAll(async () => {
      try {
        const res = await fetch(site.url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9",
          },
        });
        html = await res.text();
        headlines = extractHeadlinesFromHTML(html, site.patterns);
        console.log(`\n[${site.name}] Fetched ${html.length} bytes, extracted ${headlines.length} headlines`);
      } catch (err) {
        console.log(`\n[${site.name}] Fetch failed: ${err.message}`);
      }
    }, 15000);

    it("fetches page successfully", () => {
      expect(html.length).toBeGreaterThan(1000);
    });

    it("extracts at least some headlines", () => {
      console.log(`\n--- ${site.name}: ${headlines.length} headlines ---`);
      for (const h of headlines.slice(0, 5)) {
        console.log(`  "${h.slice(0, 80)}${h.length > 80 ? "..." : ""}"`);
      }
      expect(headlines.length).toBeGreaterThan(0);
    });

    it("pipeline analysis on all headlines", () => {
      const results = {
        total: headlines.length,
        junk: 0,
        skipped: 0,
        noMatch: 0,
        matched: 0,
        wouldShow: 0,
      };

      console.log(`\n=== ${site.name} PIPELINE RESULTS ===`);

      for (const h of headlines) {
        const analysis = analyzeHeadline(h);

        if (analysis.junk) {
          results.junk++;
        } else if (analysis.skipped) {
          results.skipped++;
        } else if (!analysis.matched && analysis.matchScore === undefined) {
          results.noMatch++;
        } else {
          if (analysis.wouldShow) {
            results.wouldShow++;
            console.log(`  ✅ MATCH: "${h.slice(0, 65)}..."`);
            console.log(`     → "${analysis.bestMarket}" (${(analysis.matchScore * 100).toFixed(1)}%)`);
          } else if (analysis.bestMarket) {
            results.matched++;
            console.log(`  ⚠️  WEAK: "${h.slice(0, 65)}..."`);
            console.log(`     → "${analysis.bestMarket}" (${(analysis.matchScore * 100).toFixed(1)}%)`);
          } else {
            results.noMatch++;
          }
        }
      }

      console.log(`\n  📊 ${site.name} Summary:`);
      console.log(`     Total headlines: ${results.total}`);
      console.log(`     Filtered (junk): ${results.junk}`);
      console.log(`     Skipped (low relevance/short): ${results.skipped}`);
      console.log(`     No market found: ${results.noMatch}`);
      console.log(`     Weak match (<35%): ${results.matched}`);
      console.log(`     ✅ Would show overlay: ${results.wouldShow}`);

      // We just want to verify the pipeline runs without errors
      expect(results.total).toBeGreaterThan(0);
    });
  });
}
