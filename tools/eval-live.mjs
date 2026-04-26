// Live eval harness — mirrors what EVAL_SEARCH does inside the extension,
// but runs in Node against the real Gamma API. Lets us sanity-check the
// matching pipeline end-to-end without Chrome.
//
// Usage:  node tools/eval-live.mjs
//
// It builds a small labeled corpus from real Polymarket markets (using each
// market's own question as a synthetic "tweet" and its slug as ground truth),
// then measures Hit@K and MRR. This isn't a replacement for real @Polymarket
// tweets (those are easier cases, since question text is in the tweet), but
// it catches regressions in the pool-loading, indexing, and scoring paths.

import { extractKeywords } from "../src/lib/keywords.js";
import { rankMarketsForText, computeMatchScore } from "../src/lib/matching.js";
import { normalizeMarket } from "../src/lib/market-search.js";
import { stem } from "../src/lib/stemmer.js";

const GAMMA = "https://gamma-api.polymarket.com";
const POOL_LIMIT = 500;
const SAMPLE_COUNT = 30;

async function fetchPool() {
  const res = await fetch(
    `${GAMMA}/markets?closed=false&active=true&limit=${POOL_LIMIT}&order=volume24hr&ascending=false`
  );
  const raw = await res.json();
  if (!Array.isArray(raw)) throw new Error("pool fetch failed");
  return raw.map(normalizeMarket).filter(Boolean);
}

// Tiny inverted index mirroring src/background.js TF-IDF path
function buildIndex(pool) {
  const index = new Map(); // token -> Set<idx>
  const tokens = [];
  for (let i = 0; i < pool.length; i++) {
    const q = (pool[i].question || "").toLowerCase();
    const toks = [...new Set(q.match(/[a-z0-9]+/g) || [])].map(stem);
    tokens.push(toks);
    for (const t of toks) {
      if (!index.has(t)) index.set(t, new Set());
      index.get(t).add(i);
    }
  }
  return { index, tokens };
}

function search(queryText, pool, idx, topK = 10) {
  const qToks = [...new Set((queryText.toLowerCase().match(/[a-z0-9]+/g) || []))].map(stem);
  const scores = new Map();
  for (const t of qToks) {
    const posts = idx.index.get(t);
    if (!posts) continue;
    for (const pIdx of posts) {
      scores.set(pIdx, (scores.get(pIdx) || 0) + 1);
    }
  }
  const ranked = [...scores.entries()]
    .map(([i, lexHits]) => {
      const m = pool[i];
      const score = computeMatchScore(queryText, m.question || "");
      return { idx: i, market: m, lexHits, score };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, topK);
  return ranked;
}

async function main() {
  console.log(`[eval-live] fetching pool (limit=${POOL_LIMIT})...`);
  const pool = await fetchPool();
  console.log(`[eval-live] pool size: ${pool.length}`);
  if (pool.length < 20) {
    console.error("pool too small to eval");
    process.exit(1);
  }

  const idx = buildIndex(pool);

  // Sample: take N markets at random, use their question as the "tweet text"
  // and their slug as ground truth. Matcher must rank that market in top-K.
  const picks = [];
  const used = new Set();
  while (picks.length < Math.min(SAMPLE_COUNT, pool.length) && used.size < pool.length) {
    const i = Math.floor(Math.random() * pool.length);
    if (used.has(i)) continue;
    used.add(i);
    if (!pool[i]?.question || !pool[i]?.slug) continue;
    picks.push(pool[i]);
  }

  const results = [];
  for (const m of picks) {
    const text = m.question;
    const expected = m.slug.toLowerCase();
    const { query } = extractKeywords(text);
    const q = query || text;
    const top = search(q, pool, idx, 10);
    const rank = top.findIndex((r) => (r.market.slug || "").toLowerCase() === expected);
    results.push({
      text: text.slice(0, 80),
      expected,
      rank: rank >= 0 ? rank + 1 : -1,
      topSlug: top[0]?.market?.slug || "(none)",
      topScore: top[0]?.score?.toFixed(3) || "0",
    });
  }

  const n = results.length;
  const hit1 = results.filter((r) => r.rank === 1).length;
  const hit3 = results.filter((r) => r.rank > 0 && r.rank <= 3).length;
  const hit5 = results.filter((r) => r.rank > 0 && r.rank <= 5).length;
  const hit10 = results.filter((r) => r.rank > 0 && r.rank <= 10).length;
  const misscount = results.filter((r) => r.rank < 0).length;
  const mrr = results.reduce((a, r) => a + (r.rank > 0 ? 1 / r.rank : 0), 0) / n;

  console.log(`\n--- eval-live report (n=${n}) ---`);
  console.log(`Hit@1:  ${((hit1 / n) * 100).toFixed(1)}% (${hit1}/${n})`);
  console.log(`Hit@3:  ${((hit3 / n) * 100).toFixed(1)}% (${hit3}/${n})`);
  console.log(`Hit@5:  ${((hit5 / n) * 100).toFixed(1)}% (${hit5}/${n})`);
  console.log(`Hit@10: ${((hit10 / n) * 100).toFixed(1)}% (${hit10}/${n})`);
  console.log(`Misses: ${misscount}`);
  console.log(`MRR:    ${mrr.toFixed(3)}`);

  const miss = results.filter((r) => r.rank < 0 || r.rank > 3);
  if (miss.length) {
    console.log(`\nInteresting cases (${miss.length}):`);
    for (const r of miss.slice(0, 10)) {
      console.log(`  [rank ${r.rank}] expected=${r.expected}`);
      console.log(`    top=${r.topSlug} (${r.topScore})`);
      console.log(`    text="${r.text}"`);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
