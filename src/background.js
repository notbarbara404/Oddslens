// background.js — Service worker: Gamma API + CLOB API + wallet signer + activity log

// All shared logic imported from lib/ — esbuild bundles into single IIFE
import { applyPhraseSynonyms, normalizeSynonym } from "./lib/synonyms.js";
import { stem } from "./lib/stemmer.js";
import { sanitizeSettings, DEFAULT_SETTINGS } from "./lib/settings.js";
import { cosineSimilarity } from "./lib/embeddings.js";
import { initEmbedder, embedTexts as embedTextsLocal, isEmbedderReady } from "./lib/local-embedder.js";
import { parseOutcomePrices } from "./lib/format.js";
import { normalizeMarket } from "./lib/market-search.js";
import {
  encryptPrivateKey, decryptPrivateKey,
  shortenAddress, zeroize, bytesToHex,
} from "./lib/crypto.js";
import { addressFromPk } from "./lib/eth.js";
import { createOrDeriveApiKey } from "./lib/clob-auth.js";
import {
  signOrderV2, postOrder, cancelOrder, computeAmounts,
  getMarketInfoFromBook,
} from "./lib/clob-orders.js";
import { recordMatch as activityRecord, clearActivity } from "./lib/activity.js";
import {
  fetchUsdcBalance, fetchMaticBalance, fetchPositions as polyFetchPositions,
  pushSparkSnapshot,
} from "./lib/polymarket-api.js";

const GAMMA_API = "https://gamma-api.polymarket.com";
const CLOB_API = "https://clob-v2.polymarket.com";

// In-memory cache to avoid hammering APIs
const cache = new Map();
let CACHE_TTL_MS = 60_000; // 1 min

// Negative cache — remember failed queries to avoid re-querying
const negativeCache = new Map();
const MIN_POOL_FOR_NEG_CACHE = 100;
let NEG_CACHE_TTL_MS = 300_000; // 5 min
let POOL_TTL = 300_000; // 5 min

let runtimeSettings = { ...DEFAULT_SETTINGS };
const inFlightSearch = new Map();
const inFlightOrderbook = new Map();
const inFlightLLM = new Map();

/* ═════════════════ Polymarket Builder Code (CLOB v2) ═════════════════ */
// Register at polymarket.com/settings?tab=builder to obtain a bytes32 builder
// code. In CLOB v2 this rides on every signed order as the `builder` field
// (replaces the deprecated v1 POLY_BUILDER_* HMAC headers). Polymarket pays
// weekly USDC rebates proportional to our volume share on the Builder
// Leaderboard. No fee is charged to the user — monetization comes from
// Polymarket's builder treasury.
//
// v0.8 TODO: fill in real bytes32 code before first mainnet submit.
const BUILDER_CODE = ""; // empty = unregistered, orders submit without attribution

/* ═════════════════ Wallet session (memory-only plaintext key) ═════════════════ */

// Ephemeral in-memory state — zeroized on lock / unload.
// Never persisted. Chrome.storage only holds the encrypted blob.
const walletSession = {
  unlocked: false,
  pkBytes: null,     // Uint8Array(32) or null
  address: null,     // "0x..." or null
  lastActivity: 0,
};

/* ═════════════════ CLOB v2 API credentials cache ═════════════════ */
// Per-address {apiKey, secret, passphrase}. Persisted in chrome.storage.local
// under `clobApiCreds`. Re-derivable via L1 EIP-712 sign — not catastrophic
// if lost. Plaintext storage acceptable: creds only authorize order place /
// cancel for this address; cannot withdraw funds.
const apiCredsMem = new Map(); // address(lower) → {apiKey, secret, passphrase}

async function ensureApiCreds(address, pkBytes) {
  if (!address || !pkBytes) return null;
  const key = address.toLowerCase();
  if (apiCredsMem.has(key)) return apiCredsMem.get(key);

  const { clobApiCreds } = await chrome.storage.local.get(["clobApiCreds"]);
  const stored = clobApiCreds && clobApiCreds[key];
  if (stored && stored.apiKey && stored.secret && stored.passphrase) {
    apiCredsMem.set(key, stored);
    return stored;
  }

  try {
    const creds = await createOrDeriveApiKey({ host: CLOB_API, pkBytes, address });
    if (creds && creds.apiKey) {
      apiCredsMem.set(key, creds);
      const next = { ...(clobApiCreds || {}), [key]: creds };
      await chrome.storage.local.set({ clobApiCreds: next });
      return creds;
    }
  } catch (e) {
    console.error("[OddsLens] createOrDeriveApiKey failed:", e);
  }
  return null;
}

async function clearApiCreds(address) {
  if (address) apiCredsMem.delete(address.toLowerCase());
  else apiCredsMem.clear();
  const { clobApiCreds } = await chrome.storage.local.get(["clobApiCreds"]);
  if (!clobApiCreds) return;
  if (address) {
    const next = { ...clobApiCreds };
    delete next[address.toLowerCase()];
    await chrome.storage.local.set({ clobApiCreds: next });
  } else {
    await chrome.storage.local.remove(["clobApiCreds"]);
  }
}

const AUTO_LOCK_ALARM = "oddslens-wallet-autolock";

function lockWallet() {
  if (walletSession.pkBytes) zeroize(walletSession.pkBytes);
  walletSession.pkBytes = null;
  walletSession.unlocked = false;
  walletSession.lastActivity = 0;
  chrome.alarms.clear(AUTO_LOCK_ALARM).catch(() => {});
}

function touchWallet() {
  walletSession.lastActivity = Date.now();
  // Reset auto-lock timer
  const mins = Number(runtimeSettings.walletAutoLockMin) || 15;
  chrome.alarms.create(AUTO_LOCK_ALARM, { delayInMinutes: mins });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTO_LOCK_ALARM) lockWallet();
});

// Safety: zeroize on browser shutdown
self.addEventListener?.("beforeunload", lockWallet);

async function refreshRuntimeSettings() {
  try {
    const stored = await chrome.storage.local.get(null);
    const merged = sanitizeSettings(stored);
    runtimeSettings = merged;
    CACHE_TTL_MS = merged.cacheTtlMs || CACHE_TTL_MS;
    NEG_CACHE_TTL_MS = merged.negCacheTtlMs || NEG_CACHE_TTL_MS;
    POOL_TTL = merged.poolTtlMs || POOL_TTL;
  } catch (e) { if (runtimeSettings?.debugEnabled) console.warn("[OddsLens]", e); }
}

// API health tracking
const apiHealth = {
  gamma: { failures: 0, lastFailure: 0, backoffUntil: 0 },
  clob: { failures: 0, lastFailure: 0, backoffUntil: 0 },
  llm: { failures: 0, lastFailure: 0, backoffUntil: 0 },
  embeddings: { failures: 0, lastFailure: 0, backoffUntil: 0 },
};

function shouldBackoff(service) {
  const h = apiHealth[service];
  if (!h) return false;
  if (Date.now() < h.backoffUntil) return true;
  return false;
}

function recordFailure(service) {
  const h = apiHealth[service];
  h.failures++;
  h.lastFailure = Date.now();
  // Exponential backoff: 2s, 4s, 8s, 16s, 32s max
  const delay = Math.min(2000 * Math.pow(2, h.failures - 1), 32000);
  h.backoffUntil = Date.now() + delay;
  console.warn(`[OddsLens] ${service} failure #${h.failures}, backing off ${delay}ms`);
}

function recordSuccess(service) {
  const h = apiHealth[service];
  h.failures = 0;
  h.backoffUntil = 0;
}

// Retry wrapper with exponential backoff
async function fetchWithRetry(url, options = {}, { retries = 2, service = "gamma" } = {}) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    if (attempt > 0 && shouldBackoff(service)) return null;
    try {
      const res = await fetch(url, options);
      if (res.ok) {
        recordSuccess(service);
        return res;
      }
      if (res.status === 429 || res.status >= 500) {
        recordFailure(service);
        if (attempt < retries) {
          await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
      }
      return res; // 4xx errors (not 429) — don't retry
    } catch (err) {
      recordFailure(service);
      if (attempt < retries) {
        await new Promise(r => setTimeout(r, 1000 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  return null;
}

// LRU cache helpers — use delete+set to maintain insertion order
function getCached(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL_MS) { cache.delete(key); return null; }
  // LRU touch: move to end
  cache.delete(key);
  cache.set(key, entry);
  return entry.data;
}

function setCache(key, data) {
  cache.delete(key); // ensure fresh position
  cache.set(key, { data, ts: Date.now() });
  // Evict oldest (first entries in Map) — O(1) per eviction
  if (cache.size > 200) {
    const iter = cache.keys();
    for (let i = 0; i < 50; i++) cache.delete(iter.next().value);
  }
}

function isNegCached(query) {
  const entry = negativeCache.get(query);
  if (!entry) return false;
  if (Date.now() - entry > NEG_CACHE_TTL_MS) { negativeCache.delete(query); return false; }
  return true;
}

function setNegCache(query) {
  negativeCache.delete(query);
  negativeCache.set(query, Date.now());
  if (negativeCache.size > 500) {
    const iter = negativeCache.keys();
    for (let i = 0; i < 100; i++) negativeCache.delete(iter.next().value);
  }
}

// --- Gamma API: market discovery ---
// Note: Gamma API _q parameter doesn't work for text search.
// We fetch top markets by volume and filter client-side.
let marketPool = [];
let poolLastFetched = 0;
chrome.storage.onChanged.addListener((changes) => {
  if (
    changes.cacheTtlMs || changes.negCacheTtlMs || changes.poolTtlMs ||
    changes.llmEnabled || changes.llmMinConfidence || changes.llmRerankEnabled ||
    changes.llmForX || changes.embeddingsEnabled ||
    changes.embeddingDimensions || changes.embeddingProvider
  ) {
    refreshRuntimeSettings();
  }
  // Re-embed if dimensions or provider changed (need new vectors)
  if (changes.embeddingDimensions || changes.embeddingProvider) {
    marketEmbeddings.clear();
    embeddingPoolHash = "";
    embedMarketPool();
  }
});

async function refreshMarketPool() {
  if (Date.now() - poolLastFetched < POOL_TTL && marketPool.length > 0) return;

  // Check backoff
  if (shouldBackoff("gamma")) {
    if (!marketPool.length) await loadPoolFromStorage();
    return;
  }

  try {
    console.log("[OddsLens BG] Refreshing market pool...");

    const fetchOpts = { retries: 1, service: "gamma" };
    const PER_PAGE = 100;

    // Paginate /markets endpoint with page cap
    async function drainMarkets(order, maxPages = 10) {
      const all = [];
      for (let page = 0; page < maxPages; page++) {
        const offset = page * PER_PAGE;
        const res = await fetchWithRetry(
          `${GAMMA_API}/markets?closed=false&active=true&limit=${PER_PAGE}&offset=${offset}&order=${order}&ascending=false`,
          {}, fetchOpts
        );
        if (!res || !res.ok) break;
        const batch = await res.json();
        if (!batch.length) break;
        all.push(...batch);
      }
      return all;
    }

    const allRaw = await drainMarkets("volume24hr");

    // Deduplicate by id (API could return duplicates across pages), and drop
    // markets whose endDate is already in the past. `closed=false&active=true`
    // on the Gamma query catches most, but some slip through until the
    // indexer flips the flag — filter client-side to be safe.
    const seen = new Set();
    const allMarkets = [];
    const nowMs = Date.now();
    let droppedEnded = 0;
    for (const m of allRaw) {
      if (!m || !m.id || seen.has(m.id)) continue;
      if (m.closed === true) continue;
      if (m.active === false) continue;
      if (m.endDate) {
        const endMs = Date.parse(m.endDate);
        if (Number.isFinite(endMs) && endMs < nowMs) { droppedEnded++; continue; }
      }
      seen.add(m.id);
      allMarkets.push(m);
    }
    if (droppedEnded) console.log(`[OddsLens BG] Dropped ${droppedEnded} ended markets`);

    if (allMarkets.length) {
      negativeCache.clear();
      marketPool = allMarkets.map(normalizeMarket);
      poolLastFetched = Date.now();
      rebuildSearchIndex();
      console.log(`[OddsLens BG] Pool loaded: ${marketPool.length} unique markets from ${allRaw.length} raw`);
      savePoolToStorage();
      embedMarketPool();
    } else {
      console.warn("[OddsLens BG] Pool refresh returned 0 markets");
      if (!marketPool.length) await loadPoolFromStorage();
    }
  } catch (err) {
    console.error("[OddsLens BG] pool refresh error:", err);
    if (!marketPool.length) await loadPoolFromStorage();
  }
}

// Persist market pool to chrome.storage for offline resilience
function savePoolToStorage() {
  try {
    // Store only essential fields to save space
    const slim = marketPool.map(m => ({
      id: m.id, conditionId: m.conditionId, question: m.question,
      slug: m.slug, groupSlug: m.groupSlug, eventSlug: m.eventSlug,
      clobTokenIds: m.clobTokenIds, outcomePrices: m.outcomePrices,
      volume: m.volume, volumeNum: m.volumeNum, liquidity: m.liquidity,
      endDate: m.endDate, image: m.image, url: m.url,
      outcomes: m.outcomes, _words: m._words, _bigrams: m._bigrams,
    }));
    chrome.storage.local.set({
      _poolCache: slim,
      _poolCacheTs: Date.now(),
    });
  } catch (e) { if (runtimeSettings?.debugEnabled) console.warn("[OddsLens]", e); }
}

async function loadPoolFromStorage() {
  try {
    const { _poolCache, _poolCacheTs } = await chrome.storage.local.get(["_poolCache", "_poolCacheTs"]);
    if (_poolCache?.length) {
      const nowMs = Date.now();
      marketPool = _poolCache
        .filter((m) => {
          if (!m?.endDate) return true;
          const endMs = Date.parse(m.endDate);
          return !Number.isFinite(endMs) || endMs > nowMs;
        })
        .map(m => {
          // Ensure _wordSet and _bigrams exist for cached markets
          if (!m._wordSet) {
            m._words = m._words || (m.question || "").toLowerCase().replace(/[^\w\s]/g, " ").split(/\s+/).filter(w => w.length > 2);
            m._bigrams = [];
            for (let i = 0; i < m._words.length - 1; i++) {
              m._bigrams.push(m._words[i] + " " + m._words[i + 1]);
            }
            m._wordSet = new Set(m._words);
          }
          return m;
        });
      poolLastFetched = _poolCacheTs || 0;
      rebuildSearchIndex();
      console.log(`[OddsLens BG] Loaded ${marketPool.length} markets from offline cache (age: ${Math.round((Date.now() - poolLastFetched) / 60000)}min)`);
    }
  } catch (e) { if (runtimeSettings?.debugEnabled) console.warn("[OddsLens]", e); }
}

// ============================================================
// EMBEDDINGS — OpenAI embedding-based semantic search
// ============================================================

let marketEmbeddings = new Map(); // marketId -> Float32Array
let embeddingPoolHash = ""; // hash of market IDs to detect pool changes
const queryEmbeddingCache = new Map(); // query -> { vec, ts }
const QUERY_EMBED_TTL = 300_000; // 5 min
const QUERY_EMBED_MAX = 200;
let embeddingsLastSaved = 0;

function computePoolHash() {
  return marketPool.map(m => m.id).sort().join(",");
}

// Dispatch to local embedder or OpenAI API based on provider setting.
async function embedBatch(texts) {
  if (!texts.length) return [];
  const provider = runtimeSettings.embeddingProvider || "local";
  if (provider === "local") return embedBatchLocal(texts);
  return callEmbeddingAPI(texts);
}

async function embedBatchLocal(texts) {
  try {
    if (!isEmbedderReady()) await initEmbedder();
    return embedTextsLocal(texts);
  } catch (err) {
    console.error("[OddsLens] Local embed error:", err?.message || err);
    return null;
  }
}

async function callEmbeddingAPI(texts) {
  if (!texts.length) return [];
  const { llmApiKey, llmBaseUrl, embeddingModel, embeddingDimensions } = await chrome.storage.local.get([
    "llmApiKey", "llmBaseUrl", "embeddingModel", "embeddingDimensions",
  ]);
  if (!llmApiKey) return null;

  const baseUrl = (llmBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = embeddingModel || "text-embedding-3-small";
  const dimensions = [256, 512, 1536].includes(Number(embeddingDimensions))
    ? Number(embeddingDimensions) : 256;

  if (shouldBackoff("embeddings")) return null;

  try {
    const res = await fetchWithRetry(`${baseUrl}/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${llmApiKey}`,
      },
      body: JSON.stringify({
        model,
        input: texts,
        dimensions,
      }),
    }, { retries: 2, service: "embeddings" });

    if (!res || !res.ok) {
      console.error("[OddsLens] Embedding API error:", res?.status);
      return null;
    }

    const data = await res.json();
    if (!Array.isArray(data?.data) || !data.data.length) return null;

    const sorted = [...data.data].sort((a, b) => (a?.index ?? 0) - (b?.index ?? 0));
    const out = [];
    for (const d of sorted) {
      if (!d || !Array.isArray(d.embedding)) return null;
      out.push(new Float32Array(d.embedding));
    }
    return out;
  } catch (err) {
    console.error("[OddsLens] Embedding error:", err?.message || err);
    return null;
  }
}

async function embedMarketPool() {
  if (!runtimeSettings.embeddingsEnabled) return;
  if (!marketPool.length) return;
  // OpenAI path requires an API key; local path does not.
  if ((runtimeSettings.embeddingProvider || "local") === "openai") {
    const { llmApiKey } = await chrome.storage.local.get(["llmApiKey"]);
    if (!llmApiKey) return;
  }

  const newHash = computePoolHash();
  const needsFullRebuild = newHash !== embeddingPoolHash;

  // Find markets that need embedding
  const toEmbed = [];
  for (const m of marketPool) {
    if (!marketEmbeddings.has(m.id)) {
      toEmbed.push(m);
    }
  }

  if (!toEmbed.length && !needsFullRebuild) return;

  // Prune embeddings for markets no longer in pool
  if (needsFullRebuild) {
    const poolIds = new Set(marketPool.map(m => m.id));
    for (const id of marketEmbeddings.keys()) {
      if (!poolIds.has(id)) marketEmbeddings.delete(id);
    }
  }

  if (toEmbed.length) {
    console.log(`[OddsLens BG] Embedding ${toEmbed.length} markets...`);
    const BATCH_SIZE = 200;
    for (let i = 0; i < toEmbed.length; i += BATCH_SIZE) {
      const batch = toEmbed.slice(i, i + BATCH_SIZE);
      const texts = batch.map(m => m.question || "");
      const vectors = await embedBatch(texts);
      if (!vectors) {
        console.warn("[OddsLens BG] Embedding batch failed, aborting");
        break;
      }
      for (let j = 0; j < batch.length; j++) {
        if (vectors[j]) marketEmbeddings.set(batch[j].id, vectors[j]);
      }
    }
    console.log(`[OddsLens BG] Embedded ${marketEmbeddings.size}/${marketPool.length} markets`);
  }

  embeddingPoolHash = newHash;
  saveEmbeddingsToStorage();
}

function saveEmbeddingsToStorage() {
  try {
    const obj = {};
    for (const [key, vec] of marketEmbeddings.entries()) {
      const arr = new Array(vec.length);
      for (let i = 0; i < vec.length; i++) {
        arr[i] = Math.round(vec[i] * 1000) / 1000;
      }
      obj[key] = arr;
    }
    chrome.storage.local.set({
      _embeddingsCache: obj,
      _embeddingsCacheTs: Date.now(),
      _embeddingsPoolHash: embeddingPoolHash,
    });
    embeddingsLastSaved = Date.now();
  } catch (err) {
    console.error("[OddsLens BG] Failed to save embeddings:", err.message);
  }
}

async function loadEmbeddingsFromStorage() {
  try {
    const { _embeddingsCache, _embeddingsCacheTs, _embeddingsPoolHash } =
      await chrome.storage.local.get(["_embeddingsCache", "_embeddingsCacheTs", "_embeddingsPoolHash"]);
    if (!_embeddingsCache || !_embeddingsCacheTs) return;
    // Max age: 1 hour
    if (Date.now() - _embeddingsCacheTs > 3_600_000) return;

    const map = new Map();
    for (const [key, arr] of Object.entries(_embeddingsCache)) {
      if (Array.isArray(arr)) map.set(key, new Float32Array(arr));
    }
    marketEmbeddings = map;
    embeddingPoolHash = _embeddingsPoolHash || "";
    console.log(`[OddsLens BG] Loaded ${map.size} embeddings from cache (age: ${Math.round((Date.now() - _embeddingsCacheTs) / 60000)}min)`);
  } catch (err) {
    console.error("[OddsLens BG] Failed to load embeddings:", err.message);
  }
}

async function searchMarketsEmbedding(query) {
  if (!runtimeSettings.embeddingsEnabled) return null;
  if (marketEmbeddings.size === 0) return null;
  // Backoff only applies to the OpenAI path — local inference can't rate-limit.
  if ((runtimeSettings.embeddingProvider || "local") === "openai" && shouldBackoff("embeddings")) return null;

  // Check query embedding cache
  const cacheKey = query.toLowerCase().trim();
  const cached = queryEmbeddingCache.get(cacheKey);
  let queryVec;
  if (cached && Date.now() - cached.ts < QUERY_EMBED_TTL) {
    queryVec = cached.vec;
  } else {
    const vecs = await embedBatch([query]);
    if (!vecs || !vecs[0]) return null;
    queryVec = vecs[0];
    // Cache the query embedding
    queryEmbeddingCache.delete(cacheKey);
    queryEmbeddingCache.set(cacheKey, { vec: queryVec, ts: Date.now() });
    if (queryEmbeddingCache.size > QUERY_EMBED_MAX) {
      const iter = queryEmbeddingCache.keys();
      for (let i = 0; i < 50; i++) queryEmbeddingCache.delete(iter.next().value);
    }
  }

  // Score all markets
  const MIN_SIMILARITY = 0.3;
  const scored = [];
  for (const m of marketPool) {
    const vec = marketEmbeddings.get(m.id);
    if (!vec) continue;
    const sim = cosineSimilarity(queryVec, vec);
    if (sim >= MIN_SIMILARITY) {
      scored.push({ market: m, similarity: sim });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, 8).map(s => ({ ...s.market, _embeddingScore: s.similarity }));
}

// Inverted index: term -> Set of market pool indices (rebuilt on each pool refresh)
let invertedIndex = new Map(); // term -> Set<number>
let idfCache = new Map();      // term -> IDF value
let totalDocCount = 0;

function rebuildSearchIndex() {
  invertedIndex.clear();
  idfCache.clear();
  totalDocCount = marketPool.length;

  for (let i = 0; i < marketPool.length; i++) {
    const m = marketPool[i];
    // Index unigrams
    for (const w of m._words) {
      if (!invertedIndex.has(w)) invertedIndex.set(w, new Set());
      invertedIndex.get(w).add(i);
    }
    // Index bigrams
    for (const bg of m._bigrams) {
      if (!invertedIndex.has(bg)) invertedIndex.set(bg, new Set());
      invertedIndex.get(bg).add(i);
    }
  }

  // Pre-compute IDF
  for (const [term, postings] of invertedIndex) {
    idfCache.set(term, Math.log(1 + totalDocCount / postings.size));
  }

  console.log(`[OddsLens BG] Search index built: ${invertedIndex.size} terms, ${totalDocCount} docs`);
}

function idf(word) {
  return idfCache.get(word) || 0;
}

async function searchMarketsTFIDF(query) {
  // Tokenize query into words and bigrams (synonyms + stemmed)
  const queryWords = applyPhraseSynonyms(query).toLowerCase().replace(/[^\w\s]/g, " ").split(/\s+/).filter(w => w.length > 2).map(w => stem(normalizeSynonym(w)));
  if (!queryWords.length) return [];

  const queryBigrams = [];
  for (let i = 0; i < queryWords.length - 1; i++) {
    queryBigrams.push(queryWords[i] + " " + queryWords[i + 1]);
  }

  // Collect candidate market indices from posting lists
  const scores = new Map(); // poolIndex -> score

  // Unigram matches
  for (const qw of queryWords) {
    const postings = invertedIndex.get(qw);
    if (!postings) continue;
    const weight = idf(qw);
    for (const idx of postings) {
      scores.set(idx, (scores.get(idx) || 0) + weight);
    }
  }

  // Bigram matches (2x weight — strong signal)
  for (const qbg of queryBigrams) {
    const postings = invertedIndex.get(qbg);
    if (!postings) continue;
    const weight = idf(qbg) * 2.0;
    for (const idx of postings) {
      scores.set(idx, (scores.get(idx) || 0) + weight);
    }
  }

  if (scores.size === 0) return [];

  // Normalize and add volume boost
  const totalQueryWeight = queryWords.length + queryBigrams.length * 0.5;
  const scored = [];
  for (const [idx, rawScore] of scores) {
    const m = marketPool[idx];
    const normalizedScore = rawScore / totalQueryWeight;
    const volBoost = m.volumeNum > 100000 ? 0.1 : m.volumeNum > 10000 ? 0.05 : 0;
    scored.push({ market: m, score: normalizedScore + volBoost });
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 8).map(s => s.market);
}

async function searchMarkets(query) {
  const normalizedQuery = String(query || "").trim().toLowerCase();
  if (!normalizedQuery) return [];
  if (inFlightSearch.has(normalizedQuery)) return inFlightSearch.get(normalizedQuery);

  const task = (async () => {
  const cacheKey = `search:${query}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  if (isNegCached(query)) return [];

  // Refresh pool if stale
  await refreshMarketPool();

  if (!marketPool.length) {
    console.warn("[OddsLens BG] searchMarkets called but pool is empty!");
    return [];
  }

  // Try embedding search first, fall back to TF-IDF
  let results = null;
  if (runtimeSettings.embeddingsEnabled && marketEmbeddings.size > 0) {
    results = await searchMarketsEmbedding(query);
  }
  if (!results) {
    results = await searchMarketsTFIDF(query);
  }

  if (results.length) {
    setCache(cacheKey, results);
  } else if (marketPool.length >= MIN_POOL_FOR_NEG_CACHE) {
    setNegCache(query);
  } else if (runtimeSettings?.debugEnabled) {
    console.log(`[OddsLens BG] Skip neg-cache: pool too small (${marketPool.length} markets)`);
  }

  return results;
  })();

  inFlightSearch.set(normalizedQuery, task);
  try {
    return await task;
  } finally {
    inFlightSearch.delete(normalizedQuery);
  }
}

function parseClobTokenIds(raw) {
  try {
    if (typeof raw === "string") return JSON.parse(raw);
    if (Array.isArray(raw)) return raw;
  } catch (e) { if (runtimeSettings?.debugEnabled) console.warn("[OddsLens]", e); }
  return [];
}

// --- CLOB API: live orderbook + price data ---
async function getOrderbook(tokenId) {
  if (!tokenId) return null;
  if (inFlightOrderbook.has(tokenId)) return inFlightOrderbook.get(tokenId);
  const task = (async () => {
  const cacheKey = `book:${tokenId}`;
  const cached = getCached(cacheKey);
  if (cached) return cached;

  if (shouldBackoff("clob")) return null;

  try {
    const res = await fetchWithRetry(
      `${CLOB_API}/book?token_id=${tokenId}`,
      {},
      { retries: 1, service: "clob" }
    );
    if (!res || !res.ok) return null;
    const book = await res.json();

    // Polymarket CLOB returns bids ascending (worst first) and asks descending
    // (worst first). Re-sort so bids[0] is the highest price (best bid) and
    // asks[0] is the lowest (best ask) — matches every conventional consumer.
    const rawBids = (book.bids || [])
      .map((o) => ({ price: parseFloat(o.price), size: parseFloat(o.size) }))
      .filter((o) => Number.isFinite(o.price) && Number.isFinite(o.size))
      .sort((a, b) => b.price - a.price);
    const rawAsks = (book.asks || [])
      .map((o) => ({ price: parseFloat(o.price), size: parseFloat(o.size) }))
      .filter((o) => Number.isFinite(o.price) && Number.isFinite(o.size))
      .sort((a, b) => a.price - b.price);

    const result = {
      bids: rawBids.slice(0, 5),
      asks: rawAsks.slice(0, 5),
      bestBid: rawBids[0]?.price || 0,
      bestAsk: rawAsks[0]?.price || 0,
      spread: 0,
    };
    result.spread = result.bestAsk - result.bestBid;

    setCache(cacheKey, result);
    return result;
  } catch (err) {
    console.error("[OddsLens] orderbook error:", err);
    return null;
  }
  })();

  inFlightOrderbook.set(tokenId, task);
  try {
    return await task;
  } finally {
    inFlightOrderbook.delete(tokenId);
  }
}

async function getMidpoint(tokenId) {
  if (shouldBackoff("clob")) return null;
  try {
    const res = await fetchWithRetry(
      `${CLOB_API}/midpoint?token_id=${tokenId}`,
      {},
      { retries: 1, service: "clob" }
    );
    if (!res || !res.ok) return null;
    const data = await res.json();
    return parseFloat(data.mid) || null;
  } catch {
    return null;
  }
}

async function getPrice(tokenId, side = "buy") {
  if (shouldBackoff("clob")) return null;
  try {
    // CLOB v2 requires uppercase BUY/SELL (case-sensitive) — v1 accepted lowercase.
    const sideParam = String(side).toUpperCase();
    const res = await fetchWithRetry(
      `${CLOB_API}/price?token_id=${tokenId}&side=${sideParam}`,
      {},
      { retries: 1, service: "clob" }
    );
    if (!res || !res.ok) return null;
    const data = await res.json();
    return parseFloat(data.price) || null;
  } catch {
    return null;
  }
}

// --- Enriched market data: combine Gamma + CLOB ---
async function getEnrichedMarket(market) {
  const tokenIds = Array.isArray(market?.clobTokenIds) ? market.clobTokenIds : [];
  const yesTokenId = tokenIds[0];
  const noTokenId = tokenIds[1];

  // Fetch CLOB data in parallel
  const [orderbook, midpoint, buyPrice, sellPrice] = await Promise.all([
    yesTokenId ? getOrderbook(yesTokenId) : null,
    yesTokenId ? getMidpoint(yesTokenId) : null,
    yesTokenId ? getPrice(yesTokenId, "buy") : null,
    yesTokenId ? getPrice(yesTokenId, "sell") : null,
  ]);

  return {
    ...market,
    clob: {
      orderbook,
      midpoint,
      buyPrice,
      sellPrice,
      yesTokenId,
      noTokenId,
    },
  };
}

// ============================================================
// LLM ANALYSIS — semantic tweet->market matching
// ============================================================

const LLM_CACHE = new Map();
const LLM_CACHE_TTL = 300_000; // 5 min

const LLM_SYSTEM_PROMPT = `You are a prediction market analyst for OddsLens. Your job is to analyze text (tweets, headlines) and determine:
1. Is this text about a real-world event that could have a prediction market?
2. What search query would best find a matching market on Polymarket?
3. How confident are you this is market-relevant content (not memes, jokes, casual chat)?

Respond ONLY with valid JSON, no markdown:
{
  "relevant": boolean,
  "confidence": number (0-1),
  "searchQuery": "optimized search string for Polymarket API",
  "reasoning": "one sentence why",
  "entities": ["key entities mentioned"],
  "category": "politics|crypto|sports|tech|finance|science|entertainment|other"
}

Rules:
- "relevant" = false for memes, jokes, personal opinions without factual claims, casual chat
- "relevant" = true for news, factual claims about future events, policy announcements, market-moving info
- "searchQuery" should be 3-8 words, focused on the core predictable event
- "confidence" > 0.7 means very likely has a matching market
- Extract the CORE question: "Trump says he'll deport millions" -> searchQuery: "Trump deport immigration"`;

async function callLLM(text) {
  if (!runtimeSettings.llmEnabled) return null;
  const cacheKey = `llm:${text.slice(0, 200)}`;
  const cached = LLM_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.ts < LLM_CACHE_TTL) return cached.data;
  if (inFlightLLM.has(cacheKey)) return inFlightLLM.get(cacheKey);

  if (shouldBackoff("llm")) return null;

  const task = (async () => {
    const { llmApiKey, llmModel, llmBaseUrl, llmEnabled } = await chrome.storage.local.get([
      "llmApiKey", "llmModel", "llmBaseUrl", "llmEnabled",
    ]);

    if (!llmApiKey || llmEnabled === false) return null;

    const baseUrl = (llmBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
    const model = llmModel || "gpt-5-mini";

    try {
      const res = await fetchWithRetry(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${llmApiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: LLM_SYSTEM_PROMPT },
            { role: "user", content: `Analyze this text:\n\n"${text.slice(0, 500)}"` },
          ],
          temperature: 0.1,
          max_tokens: 200,
        }),
      }, { retries: 2, service: "llm" });

      if (!res || !res.ok) {
        console.error("[OddsLens] LLM API error:", res?.status);
        return null;
      }

      const data = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) return null;

      // Parse JSON from response (handle potential markdown wrapping)
      const jsonStr = content.replace(/```json\n?/g, "").replace(/```\n?/g, "").trim();
      const result = JSON.parse(jsonStr);

      LLM_CACHE.set(cacheKey, { data: result, ts: Date.now() });

      // Evict oldest LLM cache entries — O(1) via Map insertion order
      if (LLM_CACHE.size > 300) {
        const iter = LLM_CACHE.keys();
        for (let i = 0; i < 100; i++) LLM_CACHE.delete(iter.next().value);
      }

      return result;
    } catch (err) {
      console.error("[OddsLens] LLM error:", err.message);
      return null;
    }
  })();

  inFlightLLM.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightLLM.delete(cacheKey);
  }
}

async function llmRerankMarkets(tweetText, markets) {
  if (!runtimeSettings.llmEnabled || !runtimeSettings.llmRerankEnabled) return markets;
  const { llmApiKey, llmModel, llmBaseUrl } = await chrome.storage.local.get([
    "llmApiKey", "llmModel", "llmBaseUrl",
  ]);

  if (!llmApiKey || markets.length <= 1) return markets;
  if (shouldBackoff("llm")) return markets;

  const baseUrl = (llmBaseUrl || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = llmModel || "gpt-5-mini";

  const marketList = markets.slice(0, 5).map((m, i) =>
    `${i}: "${m.question}" (${(m.outcomePrices.yes * 100).toFixed(0)}% Yes)`
  ).join("\n");

  try {
    const res = await fetchWithRetry(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${llmApiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content: "You rank prediction markets by relevance to a given text. Respond ONLY with a JSON array of indices sorted by relevance, e.g. [2,0,4,1,3]. Most relevant first.",
          },
          {
            role: "user",
            content: `Text: "${tweetText.slice(0, 300)}"\n\nMarkets:\n${marketList}`,
          },
        ],
        temperature: 0,
        max_tokens: 50,
      }),
    }, { retries: 1, service: "llm" });

    if (!res || !res.ok) return markets;

    const data = await res.json();
    const raw = data.choices?.[0]?.message?.content?.trim();
    if (!raw) return markets;
    const cleaned = raw.replace(/```json\s*/gi, "").replace(/```\s*/g, "").trim();
    const indices = JSON.parse(cleaned);

    if (!Array.isArray(indices)) return markets;

    const seen = new Set();
    const reranked = [];
    for (const idx of indices) {
      if (
        typeof idx === "number" &&
        Number.isInteger(idx) &&
        idx >= 0 &&
        idx < markets.length &&
        !seen.has(idx)
      ) {
        seen.add(idx);
        reranked.push(markets[idx]);
      }
    }
    // Add any markets not in the reranked list
    for (const m of markets) {
      if (!reranked.includes(m)) reranked.push(m);
    }
    return reranked;
  } catch {
    return markets;
  }
}

// Full LLM-powered analysis pipeline
function isSourceAllowedForLLM(sourceType = "") {
  if (sourceType === "x") return runtimeSettings.llmForX !== false;
  return true;
}

async function analyzeTweet(text, sourceType) {
  if (!runtimeSettings.llmEnabled || !isSourceAllowedForLLM(sourceType)) return { useLLM: false };
  const analysis = await callLLM(text);
  if (!analysis) return { useLLM: false };

  if (!analysis.relevant || analysis.confidence < (runtimeSettings.llmMinConfidence || 0.3)) {
    return { useLLM: true, relevant: false, analysis };
  }

  // Search with LLM-optimized query
  const markets = await searchMarkets(analysis.searchQuery);

  if (!markets.length && analysis.entities?.length) {
    // Fallback: try searching with just entities
    const entityQuery = analysis.entities.slice(0, 3).join(" ");
    const fallbackMarkets = await searchMarkets(entityQuery);
    if (fallbackMarkets.length) {
      const reranked = await llmRerankMarkets(text, fallbackMarkets);
      return { useLLM: true, relevant: true, analysis, markets: reranked };
    }
  }

  if (!markets.length) {
    return { useLLM: true, relevant: true, analysis, markets: [] };
  }

  // Rerank with LLM
  const reranked = await llmRerankMarkets(text, markets);
  return { useLLM: true, relevant: true, analysis, markets: reranked };
}

async function resolveMarketBySlug(slug) {
  const clean = String(slug || "").trim().toLowerCase();
  if (!clean) return null;
  await refreshMarketPool();
  const exact = marketPool.find((m) =>
    String(m.groupSlug || "").toLowerCase() === clean ||
    String(m.slug || "").toLowerCase() === clean
  );
  if (exact) return exact;

  const normalized = clean.replace(/-/g, " ");
  const results = await searchMarkets(normalized);
  return results?.[0] || null;
}

// --- Popup helpers: load category markets via background (avoids CORS/CF issues) ---
const CATEGORY_TAG_MAP = {
  trending: null,
  politics: "politics",
  crypto: "crypto",
  sports: "sports",
  tech: "tech",
  finance: "finance",
};

async function loadCategoryMarkets(category) {
  try {
    const tagSlug = CATEGORY_TAG_MAP[category];
    let url = `${GAMMA_API}/events?closed=false&active=true&limit=8&order=volume&ascending=false`;
    if (tagSlug) url += `&tag_slug=${tagSlug}`;

    const res = await fetchWithRetry(url, {}, { retries: 2, service: "gamma" });
    if (!res || !res.ok) return { ok: false, error: "API error" };
    const events = await res.json();

    const markets = [];
    for (const ev of events) {
      const evMarkets = ev.markets || [];
      if (!evMarkets.length) continue;
      const sorted = [...evMarkets].sort(
        (a, b) => (parseFloat(b.volume) || 0) - (parseFloat(a.volume) || 0)
      );
      const m = sorted[0];
      markets.push({
        id: m.id,
        question: m.question,
        image: m.image || ev.image || "",
        outcomePrices: m.outcomePrices,
        volume: m.volume,
        liquidity: m.liquidity,
        endDate: m.endDate,
        slug: m.slug,
        groupSlug: m.groupSlug || ev.slug || m.slug,
        volume24hr: m.volume24hr,
      });
    }
    return { ok: true, markets };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// --- Tweet-count market discovery ---
// Finds Polymarket events like "Elon Musk # tweets Feb 20 - Feb 27, 2026?"
async function findTweetCountMarkets(username) {
  await refreshMarketPool();

  const name = username.toLowerCase();
  // Map common usernames to display names used in market titles
  const nameMap = {
    elonmusk: ["elon musk", "elon", "musk"],
    realdonaldtrump: ["donald trump", "trump"],
    potus: ["donald trump", "trump"],
  };
  const searchNames = nameMap[name] || [name];

  // Search market pool for tweet/post count events
  const tweetMarkets = [];
  for (const m of marketPool) {
    const q = m.question.toLowerCase();
    const hasName = searchNames.some(n => q.includes(n));
    if (!hasName) continue;
    const hasTweetWord = /\btweet|post\b/.test(q);
    if (!hasTweetWord) continue;
    // Must be a range bracket market (e.g., "0-19 tweets", "580+ tweets")
    const rangeMatch = q.match(/(\d+)[-\u2013](\d+)\s+tweet/);
    const plusMatch = q.match(/(\d+)\+\s+tweet/);
    if (rangeMatch) {
      const lo = parseInt(rangeMatch[1], 10);
      const hi = parseInt(rangeMatch[2], 10);
      if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi) {
        tweetMarkets.push({ ...m, _bracketLow: lo, _bracketHigh: hi });
      }
    } else if (plusMatch) {
      const lo = parseInt(plusMatch[1], 10);
      if (Number.isFinite(lo)) {
        tweetMarkets.push({ ...m, _bracketLow: lo, _bracketHigh: Infinity });
      }
    }
  }

  if (!tweetMarkets.length) return { found: false, markets: [] };

  // Extract date range from market questions
  let dateRange = null;
  const dateMatch = tweetMarkets[0].question.match(
    /(?:from\s+)?(\w+ \d+)\s+(?:to|-|\u2013)\s+(\w+ \d+)[,.]?\s*(\d{4})/i
  );
  if (dateMatch) {
    const year = dateMatch[3];
    dateRange = {
      startLabel: `${dateMatch[1]}, ${year}`,
      endLabel: `${dateMatch[2]}, ${year}`,
      start: new Date(`${dateMatch[1]}, ${year}`),
      end: new Date(`${dateMatch[2]}, ${year}`),
    };
  }

  // Sort brackets by low bound
  tweetMarkets.sort((a, b) => a._bracketLow - b._bracketLow);

  return {
    found: true,
    username,
    dateRange,
    markets: tweetMarkets.map(m => ({
      id: m.id,
      question: m.question,
      bracketLow: m._bracketLow,
      bracketHigh: m._bracketHigh,
      outcomePrices: m.outcomePrices,
      volume: m.volume,
      slug: m.slug,
      groupSlug: m.groupSlug,
      url: m.url,
    })),
  };
}

// --- Message handler ---
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === "SEARCH_MARKETS") {
    poolReadyPromise
      .then(() => searchMarkets(msg.query))
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] SEARCH_MARKETS", e); sendResponse([]); });
    return true;
  }

  if (msg.type === "GET_ENRICHED") {
    getEnrichedMarket(msg.market)
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] GET_ENRICHED", e); sendResponse(null); });
    return true;
  }

  if (msg.type === "GET_ORDERBOOK") {
    getOrderbook(msg.tokenId)
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] GET_ORDERBOOK", e); sendResponse(null); });
    return true;
  }

  if (msg.type === "CLEAR_CACHE") {
    cache.clear();
    negativeCache.clear();
    LLM_CACHE.clear();
    queryEmbeddingCache.clear();
    // Reset backoff states
    for (const service of Object.keys(apiHealth)) {
      apiHealth[service].failures = 0;
      apiHealth[service].backoffUntil = 0;
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "ANALYZE_TWEET") {
    analyzeTweet(msg.text, msg.sourceType)
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] ANALYZE_TWEET", e); sendResponse(null); });
    return true;
  }

  if (msg.type === "LLM_STATUS") {
    chrome.storage.local.get(["llmApiKey"])
      .then(({ llmApiKey }) => {
        sendResponse({ hasKey: !!llmApiKey, enabled: !!runtimeSettings.llmEnabled });
      })
      .catch(() => sendResponse({ hasKey: false, enabled: false }));
    return true;
  }

  if (msg.type === "EMBEDDING_STATUS") {
    sendResponse({
      available: runtimeSettings.embeddingsEnabled && marketEmbeddings.size > 0,
      marketCount: marketEmbeddings.size,
      poolSize: marketPool.length,
      provider: runtimeSettings.embeddingProvider || "local",
    });
    return true;
  }

  if (msg.type === "API_HEALTH") {
    sendResponse({
      gamma: { ...apiHealth.gamma, poolSize: marketPool.length },
      clob: { ...apiHealth.clob },
      llm: { ...apiHealth.llm },
      embeddings: { ...apiHealth.embeddings, embeddedCount: marketEmbeddings.size },
      settings: {
        cacheTtlMs: CACHE_TTL_MS,
        negCacheTtlMs: NEG_CACHE_TTL_MS,
        poolTtlMs: POOL_TTL,
        llmEnabled: !!runtimeSettings.llmEnabled,
        embeddingsEnabled: !!runtimeSettings.embeddingsEnabled,
      },
    });
    return true;
  }

  if (msg.type === "SET_BADGE") {
    const text = msg.count > 0 ? String(msg.count) : "";
    chrome.action.setBadgeText({ text, tabId: sender.tab?.id });
    chrome.action.setBadgeBackgroundColor({ color: "#6366f1", tabId: sender.tab?.id });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "SEARCH_BY_SLUG") {
    resolveMarketBySlug(msg.slug)
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] SEARCH_BY_SLUG", e); sendResponse(null); });
    return true;
  }

  if (msg.type === "EVAL_SEARCH") {
    // Eval-mode: run matching for a text, return top-K + rank of expected slug.
    // msg: { query: string, expectedSlug: string, topK?: number }
    const topK = Number.isFinite(msg.topK) ? msg.topK : 10;
    poolReadyPromise
      .then(() => searchMarkets(msg.query))
      .then((results) => {
        const list = Array.isArray(results) ? results : [];
        const slice = list.slice(0, topK).map((m, i) => ({
          rank: i + 1,
          slug: m?.slug || "",
          groupSlug: m?.groupSlug || "",
          question: m?.question || "",
        }));
        const expected = String(msg.expectedSlug || "").toLowerCase();
        let rank = -1;
        if (expected) {
          rank = list.findIndex((m) =>
            String(m?.slug || "").toLowerCase() === expected ||
            String(m?.groupSlug || "").toLowerCase() === expected
          );
        }
        sendResponse({
          poolSize: marketPool.length,
          topMatches: slice,
          rank: rank >= 0 ? rank + 1 : -1,
          totalResults: list.length,
        });
      })
      .catch((e) => {
        console.warn("[OddsLens BG] EVAL_SEARCH", e);
        sendResponse({ poolSize: marketPool.length, topMatches: [], rank: -1, totalResults: 0, error: String(e?.message || e) });
      });
    return true;
  }

  if (msg.type === "TEST_LLM") {
    callLLM("Trump announces new tariffs on Chinese imports")
      .then((result) => sendResponse({ ok: !!result, result }))
      .catch(() => sendResponse({ ok: false, result: null }));
    return true;
  }

  if (msg.type === "LOAD_CATEGORY_MARKETS") {
    loadCategoryMarkets(msg.category)
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] LOAD_CATEGORY_MARKETS", e); sendResponse([]); });
    return true;
  }

  if (msg.type === "TWEET_COUNT_MARKETS") {
    findTweetCountMarkets(msg.username)
      .then(sendResponse)
      .catch((e) => { console.warn("[OddsLens BG] TWEET_COUNT_MARKETS", e); sendResponse({ found: false, markets: [] }); });
    return true;
  }

  /* ═════════════════════════ Activity log ═════════════════════════ */

  if (msg.type === "MATCH_RECORDED") {
    chrome.storage.local.get(["recentMatches", "hotFeed", "matchCounts", "matchCountDaily"])
      .then((state) => {
        const patch = activityRecord(msg.match || {}, state);
        return chrome.storage.local.set(patch);
      })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => { console.warn("[OddsLens BG] MATCH_RECORDED", e); sendResponse({ ok: false }); });
    return true;
  }

  if (msg.type === "CLEAR_ACTIVITY") {
    chrome.storage.local.set(clearActivity())
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  /* ═════════════════════════ Wallet lifecycle ═════════════════════════ */

  if (msg.type === "WALLET_IMPORT") {
    // msg: { pkHex, password }
    (async () => {
      try {
        const encrypted = await encryptPrivateKey(msg.pkHex, msg.password);
        // Derive real EVM address via secp256k1 → keccak256, and keep the
        // plaintext key in the session so the user is auto-unlocked after
        // import (they just typed the password — no reason to ask twice).
        const hex = msg.pkHex.replace(/^0x/i, "");
        const pkBytes = new Uint8Array(32);
        for (let i = 0; i < 32; i++) pkBytes[i] = parseInt(hex.substr(i * 2, 2), 16);
        const address = addressFromPk(pkBytes);

        await chrome.storage.local.set({
          walletEncrypted: encrypted,
          walletAddr: address,
        });

        if (walletSession.pkBytes) zeroize(walletSession.pkBytes);
        walletSession.pkBytes = pkBytes;
        walletSession.unlocked = true;
        walletSession.address = address;
        touchWallet();

        sendResponse({ ok: true, address, short: shortenAddress(address), unlocked: true });
      } catch (e) {
        console.warn("[OddsLens BG] WALLET_IMPORT", e);
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg.type === "WALLET_UNLOCK") {
    // msg: { password }
    (async () => {
      try {
        const { walletEncrypted, walletAddr } = await chrome.storage.local.get(["walletEncrypted", "walletAddr"]);
        if (!walletEncrypted) {
          sendResponse({ ok: false, error: "No wallet imported" });
          return;
        }
        const plain = await decryptPrivateKey(walletEncrypted, msg.password);
        // Derive real address from the unlocked key — overrides any stale stub
        // address that may have been stored before the v2 migration.
        const realAddr = addressFromPk(plain);
        if (walletSession.pkBytes) zeroize(walletSession.pkBytes);
        walletSession.pkBytes = plain;
        walletSession.unlocked = true;
        walletSession.address = realAddr;
        if (walletAddr !== realAddr) {
          await chrome.storage.local.set({ walletAddr: realAddr });
        }
        touchWallet();
        sendResponse({ ok: true, address: realAddr, short: shortenAddress(realAddr) });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg.type === "WALLET_LOCK") {
    lockWallet();
    sendResponse({ ok: true });
    return true;
  }

  if (msg.type === "WALLET_STATUS") {
    (async () => {
      const { walletEncrypted, walletAddr } = await chrome.storage.local.get(["walletEncrypted", "walletAddr"]);
      sendResponse({
        hasWallet: !!walletEncrypted,
        unlocked: walletSession.unlocked,
        address: walletSession.address || walletAddr || null,
        short: shortenAddress(walletSession.address || walletAddr || ""),
      });
    })();
    return true;
  }

  if (msg.type === "WALLET_REMOVE") {
    const removedAddr = walletSession.address;
    lockWallet();
    (async () => {
      try {
        await chrome.storage.local.remove([
          "walletEncrypted", "walletAddr", "positions", "pnlSpark",
          "balUsdc", "balMatic", "clobApiCreds",
        ]);
        await clearApiCreds(removedAddr);
        sendResponse({ ok: true });
      } catch {
        sendResponse({ ok: false });
      }
    })();
    return true;
  }

  /* ═════════════════════════ Polymarket read API ═════════════════════════ */

  if (msg.type === "FETCH_BALANCES") {
    (async () => {
      const address = msg.address || walletSession.address;
      if (!address) { sendResponse({ ok: false, error: "No address" }); return; }
      try {
        const [usdc, matic] = await Promise.all([
          fetchUsdcBalance(address),
          fetchMaticBalance(address),
        ]);
        const patch = {};
        if (usdc != null) patch.balUsdc = usdc;
        if (matic != null) patch.balMatic = matic;
        if (Object.keys(patch).length) await chrome.storage.local.set(patch);
        sendResponse({ ok: true, usdc, matic });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg.type === "FETCH_POSITIONS") {
    (async () => {
      const address = msg.address || walletSession.address;
      if (!address) { sendResponse({ ok: false, positions: [] }); return; }
      try {
        const positions = await polyFetchPositions(address);
        const totalValue = positions.reduce((acc, p) => acc + (p.value || 0), 0);
        const { pnlSpark } = await chrome.storage.local.get(["pnlSpark"]);
        const nextSpark = pushSparkSnapshot(pnlSpark || [], totalValue);
        await chrome.storage.local.set({ positions, pnlSpark: nextSpark });
        sendResponse({ ok: true, positions, totalValue, sparkPoints: nextSpark.length });
      } catch (e) {
        sendResponse({ ok: false, positions: [], error: String(e?.message || e) });
      }
    })();
    return true;
  }

  /* ═════════════════════════ Trade execute (CLOB v2) ═════════════════════════ */
  //
  // Flow: derive market metadata → compute raw amounts → ensure L2 creds →
  //       EIP-712-sign Order struct against v2 Exchange domain → POST /order.
  //
  // Quick-trade default is FOK (fill-or-kill) — order matches fully against
  // resting liquidity at the user's max price or rejects entirely. This makes
  // the slippage cap (`maxPriceCents`) hard rather than approximate.
  //
  // Prerequisites for the user's EOA (signatureType=0, signer == maker):
  //   1. Funded with the v2 collateral token (pUSD post-cutover; USDC.e pre)
  //      and a small MATIC reserve for any onchain ops.
  //   2. Has approved the v2 Exchange contract to spend pUSD (one-time
  //      ERC-20 approve(spender = exchangeAddr)). Standard markets and
  //      neg-risk markets use different exchanges; approve both if trading both.
  //   3. CTF.setApprovalForAll(exchange, true) for SELL orders on outcome shares.
  //
  // The extension does NOT auto-perform these onchain setup steps yet — users
  // run them via polymarket.com UI or a one-shot tx tool. POST /order will
  // simply fail with an allowance/balance error if they're missing.

  if (msg.type === "TRADE_EXECUTE") {
    // msg: { marketId, tokenId, side, amount, maxPriceCents, orderType? }
    (async () => {
      try {
        if (!runtimeSettings.tradingMode) {
          sendResponse({ ok: false, error: "Trading mode off" });
          return;
        }
        if (!walletSession.unlocked || !walletSession.pkBytes || !walletSession.address) {
          sendResponse({ ok: false, error: "Wallet locked — unlock first" });
          return;
        }

        const tokenId = String(msg.tokenId || "");
        const side = String(msg.side || "BUY").toUpperCase();
        const amount = Number(msg.amount);
        const maxPriceCents = Number(msg.maxPriceCents);
        const orderType = String(msg.orderType || "FOK").toUpperCase();

        if (!tokenId) { sendResponse({ ok: false, error: "Missing tokenId" }); return; }
        if (side !== "BUY" && side !== "SELL") {
          sendResponse({ ok: false, error: "Invalid side" }); return;
        }
        if (!Number.isFinite(amount) || amount <= 0) {
          sendResponse({ ok: false, error: "Invalid amount" }); return;
        }
        if (!Number.isFinite(maxPriceCents) || maxPriceCents <= 0 || maxPriceCents >= 100) {
          sendResponse({ ok: false, error: "Invalid maxPriceCents (1..99)" }); return;
        }
        const maxPerClick = Number(runtimeSettings.quickTradeMaxPerClick) || 100;
        if (amount > maxPerClick) {
          sendResponse({ ok: false, error: `Exceeds max per click ($${maxPerClick})` });
          return;
        }

        // Daily-max guard rail — counted per UTC day across all overlay buys.
        // Resets when the lastTradeDate key flips. Counter is best-effort; we
        // do NOT decrement on FOK rejects since the trade never executed.
        const dailyMax = Number(runtimeSettings.quickTradeDailyMax) || 500;
        const todayKey = (() => {
          const d = new Date();
          return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
        })();
        const { tradedTodayUsd = 0, lastTradeDate = "" } = await chrome.storage.local.get(
          ["tradedTodayUsd", "lastTradeDate"]
        );
        const todaySpent = lastTradeDate === todayKey ? Number(tradedTodayUsd) || 0 : 0;
        if (todaySpent + amount > dailyMax) {
          sendResponse({ ok: false, error: `Daily limit reached ($${dailyMax}). Spent today: $${todaySpent.toFixed(0)}` });
          return;
        }

        touchWallet();

        // Tick size + neg-risk discovery from /book (single round-trip; cached
        // via getOrderbook upstream if recently fetched).
        const info = await getMarketInfoFromBook({ host: CLOB_API, tokenId });
        if (!info) {
          sendResponse({ ok: false, error: "Could not load market metadata" });
          return;
        }

        // Convert (amount, maxPriceCents) → (price, size).
        // BUY:  size = amount / price (shares to receive for `amount` USD)
        // SELL: size = amount         (shares to sell; `amount` is share qty)
        const price = maxPriceCents / 100;
        const size = side === "BUY" ? amount / price : amount;

        let amounts;
        try {
          amounts = computeAmounts({ price, size, side, tickSize: info.tickSize });
        } catch (e) {
          sendResponse({ ok: false, error: `computeAmounts: ${e.message}` });
          return;
        }

        const creds = await ensureApiCreds(walletSession.address, walletSession.pkBytes);
        if (!creds) {
          sendResponse({ ok: false, error: "Could not derive CLOB API key — wallet may need pUSD/MATIC funding to register" });
          return;
        }

        const builderCodeField = (BUILDER_CODE && BUILDER_CODE.startsWith("0x") && BUILDER_CODE.length === 66)
          ? BUILDER_CODE
          : ("0x" + "00".repeat(32));

        const signed = await signOrderV2({
          pkBytes: walletSession.pkBytes,
          signer: walletSession.address,
          tokenId,
          makerAmount: amounts.makerAmount,
          takerAmount: amounts.takerAmount,
          side,
          builderCode: builderCodeField,
          signatureType: 0, // EOA self-sign
          negRisk: info.negRisk,
        });

        const result = await postOrder({
          host: CLOB_API,
          address: walletSession.address,
          pkBytes: walletSession.pkBytes,
          creds,
          signedOrder: signed,
          orderType: ["GTC", "GTD", "FOK", "FAK"].includes(orderType) ? orderType : "FOK",
        });

        // FOK can match partially or not at all — only count what actually filled
        // toward the daily limit. matched/making fields are reported in raw 6-dec
        // units; fall back to the requested USD amount if the API didn't echo them.
        const filledUsd = (() => {
          const raw = result?.makingAmount ?? result?.takingAmount;
          const n = Number(raw);
          if (Number.isFinite(n) && n > 0) return n / 1_000_000;
          return amount;
        })();
        await chrome.storage.local.set({
          tradedTodayUsd: todaySpent + filledUsd,
          lastTradeDate: todayKey,
        });

        sendResponse({
          ok: true,
          orderId: result?.orderID || result?.orderId || null,
          status: result?.status || null,
          takingAmount: result?.takingAmount || null,
          makingAmount: result?.makingAmount || null,
          builderCode: BUILDER_CODE || null,
          negRisk: info.negRisk,
          tickSize: info.tickSize,
        });
      } catch (e) {
        console.error("[OddsLens] TRADE_EXECUTE error:", e);
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg.type === "TRADE_UNDO") {
    // msg: { orderId }
    (async () => {
      try {
        if (!walletSession.unlocked || !walletSession.address) {
          sendResponse({ ok: false, error: "Wallet locked" }); return;
        }
        const orderId = String(msg.orderId || "");
        if (!orderId) { sendResponse({ ok: false, error: "Missing orderId" }); return; }
        const creds = await ensureApiCreds(walletSession.address, walletSession.pkBytes);
        if (!creds) { sendResponse({ ok: false, error: "No CLOB API creds" }); return; }
        const result = await cancelOrder({
          host: CLOB_API,
          address: walletSession.address,
          creds,
          orderId,
        });
        sendResponse({ ok: true, result });
      } catch (e) {
        console.error("[OddsLens] TRADE_UNDO error:", e);
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }
});

// Open onboarding page on first install
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.tabs.create({ url: chrome.runtime.getURL("onboarding.html") });
  }
});

refreshRuntimeSettings();
const poolReadyPromise = loadPoolFromStorage().then(() => refreshMarketPool()).catch((e) => { console.warn("[OddsLens BG] pool init failed", e); });
loadEmbeddingsFromStorage().catch((e) => console.warn("[OddsLens BG] embeddings init failed", e));
