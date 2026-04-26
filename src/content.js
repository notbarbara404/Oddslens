// content.js — Production scanner for X.com and news sites
// Strict relevance filtering to avoid false positives on casual tweets
// v0.6.0: Viewport-first scanning, batch processing, optimized pipeline

// All shared logic imported from lib/ — esbuild bundles into single IIFE
import { escHtml, pct, fmtVol, timeLeft, parseOutcomePrices } from "./lib/format.js";
import { extractKeywords, EVENT_PATTERNS } from "./lib/keywords.js";
import { computeMatchScore, computeLexicalScore, computeContextScore, shouldAcceptMatch, rankMarketsForText } from "./lib/matching.js";
import { isJunkText, STOP_WORDS } from "./lib/filters.js";
import { sanitizeSettings, DEFAULT_SETTINGS, normalizeDailyCounters, getTodayDateKey } from "./lib/settings.js";

const PROCESSED = "data-pm-scanned";
// Live count of overlays currently attached to the DOM. Reading the DOM
// keeps the cap honest — older `overlayCount++` version never decremented
// when the user closed an overlay or navigated away, so after hitting the
// cap no new matches could appear.
function overlayCount() {
  return document.querySelectorAll(".pm-ol").length;
}
let intervalTimer = null;
let scanTimer = null;
let scanInProgress = false;
let rescanRequested = false;
let nextScanAllowedAt = 0;
let extensionDead = false;

// Guard: detect extension context invalidation (after reload/update)
function isExtensionAlive() {
  try { return !!chrome.runtime?.id; } catch { return false; }
}

const shownMarkets = new Set();
const recentSearches = new Map();
const inFlightSearches = new Map();

// Settings loaded from chrome.storage (reactive via onChanged)
let settings = { ...DEFAULT_SETTINGS };
let settingsDirty = true; // flag: need full reload on first scan

// Track LLM availability
let llmAvailable = false;

async function checkLLMStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: "LLM_STATUS" });
    llmAvailable = res?.hasKey || false;
  } catch { llmAvailable = false; }
}

// Track embeddings availability
let embeddingsAvailable = false;

async function checkEmbeddingStatus() {
  try {
    const res = await chrome.runtime.sendMessage({ type: "EMBEDDING_STATUS" });
    embeddingsAvailable = res?.available || false;
  } catch { embeddingsAvailable = false; }
}

// Sensitivity -> match threshold mapping
const SENSITIVITY_MAP = {
  1: 0.50,  // strict
  2: 0.42,
  3: 0.35,  // balanced (default)
  4: 0.25,
  5: 0.18,  // loose
};

function getMatchThreshold() {
  return SENSITIVITY_MAP[settings.sensitivity] || 0.35;
}

function getMinQueryLen() {
  return settings.minQueryLen || 15;
}

function getMinSignificantWords() {
  return settings.minSignificantWords || 3;
}

function getMaxOverlays() {
  return settings.maxOverlays || 15;
}

// Load settings only when dirty (first run or storage cleared)
async function loadSettings() {
  if (!settingsDirty) return;
  try {
    const stored = await chrome.storage.local.get(null);
    const sanitized = sanitizeSettings(stored);
    const normalized = normalizeDailyCounters(sanitized);
    settings = normalized;
    settingsDirty = false;

    if (normalized.lastCounterDate !== stored.lastCounterDate) {
      chrome.storage.local.set({
        matchCountDaily: normalized.matchCountDaily,
        scannedCountDaily: normalized.scannedCountDaily,
        lastCounterDate: normalized.lastCounterDate,
      });
    }
  } catch (e) { if (settings?.debugEnabled) console.warn("[OddsLens]", e); }
}

// Listen for settings changes in real-time — update in-memory instantly
chrome.storage.onChanged.addListener((changes) => {
  for (const [key, change] of Object.entries(changes)) {
    // Skip undefined values (key removal) — fall back to defaults
    if (change.newValue !== undefined) {
      settings[key] = change.newValue;
    } else if (key in DEFAULT_SETTINGS) {
      settings[key] = DEFAULT_SETTINGS[key];
    }
  }
  if (changes.llmApiKey || changes.llmEnabled) checkLLMStatus();
  if (changes.embeddingsEnabled) checkEmbeddingStatus();
  if (changes.scanIntervalMs) restartIntervalScheduler();
});

// Check if current site is enabled
function isSiteEnabled() {
  const host = location.hostname.replace("www.", "");
  const sites = settings.sites;
  if (!sites || typeof sites !== "object") return true;
  for (const [domain, enabled] of Object.entries(sites)) {
    if (host.includes(domain) && enabled === false) return false;
  }
  return true;
}

// Check if author passes whitelist filter (X.com only)
function isAuthorAllowed(author) {
  if (settings.scanMode === "all") return true;
  if (!author) return settings.scanMode !== "verified"; // no author = allow on non-verified modes

  const handle = author.toLowerCase().replace(/^@/, "");
  const verified = Array.isArray(settings.verifiedAccounts) ? settings.verifiedAccounts : DEFAULT_SETTINGS.verifiedAccounts;
  const custom = Array.isArray(settings.customAccounts) ? settings.customAccounts : [];
  const allowed = [
    ...verified.map((a) => a.toLowerCase()),
    ...custom.map((a) => a.toLowerCase()),
  ];

  if (settings.scanMode === "verified") return allowed.includes(handle);
  if (settings.scanMode === "custom") {
    return custom.map((a) => a.toLowerCase()).includes(handle);
  }
  return true;
}

// Increment match counter
function bumpCounter(counterKey, dailyKey) {
  chrome.storage.local.get(
    ["matchCount", "scannedCount", "matchCountDaily", "scannedCountDaily", "lastCounterDate"],
    (res) => {
      const today = getTodayDateKey();
      const needsReset = today && res.lastCounterDate !== today;
      const payload = {};

      if (needsReset) {
        payload.matchCountDaily = 0;
        payload.scannedCountDaily = 0;
        payload.lastCounterDate = today;
      }

      payload[counterKey] = (res[counterKey] || 0) + 1;
      payload[dailyKey] = (needsReset ? 0 : (res[dailyKey] || 0)) + 1;
      chrome.storage.local.set(payload);
    }
  );
}

function incrementMatchCount() {
  bumpCounter("matchCount", "matchCountDaily");
}

// Increment scanned counter
function incrementScannedCount() {
  bumpCounter("scannedCount", "scannedCountDaily");
}

// ============================================================
// SITE CONFIGS
// ============================================================

// Site configs — content_scripts.matches in manifest is restricted to
// x.com and twitter.com (Phase 6-01 CWS compliance), so only these two
// hosts can ever load this script. Parsers for other sites would be
// dead code that confuses CWS reviewers.
const SITE_CONFIGS = {
  // ---- Social ----
  "x.com": {
    containerSelector: 'article[data-testid="tweet"]',
    containerFallbacks: [
      'article[role="article"]',   // Tier 2: ARIA role
      'article',                    // Tier 3: generic
    ],
    extract(container) {
      // Tier 1: data-testid (primary)
      let textEl = container.querySelector('[data-testid="tweetText"]');
      let selectorTier = 1;
      // Tier 2: lang attribute (X.com tweet text divs have lang attr)
      if (!textEl) {
        textEl = container.querySelector('div[lang][dir="auto"]');
        selectorTier = 2;
      }
      // Tier 3: generic text container
      if (!textEl) {
        textEl = container.querySelector('div[dir="auto"]');
        selectorTier = 3;
      }
      if (!textEl) { log("⏭ Skip container: no text element found (DOM not ready?)"); return null; }

      if (selectorTier > 1) {
        console.warn(`[OddsLens] Using fallback selector tier ${selectorTier} for tweet text`);
      }

      const text = textEl.innerText?.trim();
      if (!text) { log("⏭ Skip container: empty text"); return null; }
      if (isJunkText(text)) { log(`⏭ Skip junk: "${text.slice(0, 50)}"`); return null; }

      // Author: Tier 1 (data-testid) then Tier 2 (ARIA role)
      let authorEl = container.querySelector('[data-testid="User-Name"] a[role="link"][href^="/"]');
      if (!authorEl) {
        authorEl = container.querySelector('a[role="link"][href^="/"][dir="ltr"]');
        if (authorEl && selectorTier <= 1) {
          console.warn("[OddsLens] Using fallback selector for author extraction");
        }
      }
      let author = authorEl?.getAttribute("href")?.replace("/", "") || "";

      // Fallback: on profile pages, infer author from URL path
      if (!author) {
        const profileMatch = location.pathname.match(/^\/([A-Za-z0-9_]+)\/?$/);
        if (profileMatch) {
          author = profileMatch[1];
          log(`👤 Author fallback from profile URL: @${author}`);
        }
      }

      let engagement = 0;
      container.querySelectorAll('[data-testid$="-count"], [data-testid="reply"], [data-testid="retweet"], [data-testid="like"]')
        .forEach((el) => { const v = el.getAttribute("aria-label") || el.innerText; if (v) engagement += parseMetricValue(v); });

      if (!isAuthorAllowed(author)) { log(`⏭ Skip author: @${author} not in allowed list`); return null; }

      // Polymarket links on X may appear as <a href="https://polymarket.com/event/<slug>">
      // OR as Twitter card preview (data-testid="card.wrapper" with nested anchor).
      // Also accept /market/<slug> format.
      let polymarketSlug = null;
      const pmAnchors = container.querySelectorAll('a[href*="polymarket.com"]');
      for (const a of pmAnchors) {
        const href = a.getAttribute("href") || "";
        const m = href.match(/polymarket\.com\/(?:event|market)\/([^/?#]+)/i);
        if (m && m[1]) { polymarketSlug = m[1].toLowerCase(); break; }
      }

      return { text, author, engagement, isQuote: !!container.querySelector('[data-testid="quoteTweet"]'), hasLinks: container.querySelectorAll('a[href^="https://t.co"]').length > 0, polymarketSlug, anchorEl: textEl };
    },
  },
};

SITE_CONFIGS["twitter.com"] = SITE_CONFIGS["x.com"];

// ============================================================
// HELPERS
// ============================================================

function parseMetricValue(str) {
  const m = str.match(/([\d,.]+)\s*([KkMm]?)/);
  if (!m) return 0;
  let n = parseFloat(m[1].replace(/,/g, ""));
  if (/[Kk]/.test(m[2])) n *= 1000;
  if (/[Mm]/.test(m[2])) n *= 1000000;
  return n;
}

// computeContextScore — unified in src/lib/matching.js (imported above)

function getSiteConfig() {
  const host = location.hostname.replace("www.", "");
  for (const [domain, config] of Object.entries(SITE_CONFIGS)) {
    if (config && host.includes(domain)) return config;
  }
  return null;
}

// Always "x" — content_scripts only injects on x.com / twitter.com.
function getSourceType() { return "x"; }

function shouldUseLLM() {
  if (!settings.llmEnabled || !llmAvailable) return false;
  return settings.llmForX !== false;
}

// ============================================================
// EVAL MODE — when a tweet links to polymarket.com/<event|market>/<slug>,
// use that slug as ground truth to measure how well our matcher ranks it.
// Results land in chrome.storage.local.evalLog; popup renders a dashboard.
// ============================================================

const EVAL_LOG_CAP = 500;
const EVAL_RECORDED_TWEETS = new Set();

function sanitizeSlug(raw) {
  return String(raw || "").toLowerCase().replace(/[^a-z0-9-]/g, "");
}

async function recordEvalSample(data) {
  const expectedSlug = sanitizeSlug(data.polymarketSlug);
  if (!expectedSlug) return;

  // Dedup within-session by (expected slug + text prefix) — same tweet can
  // appear multiple times as user scrolls back; we only want one data point.
  const dedupKey = `${expectedSlug}::${data.text.slice(0, 80)}`;
  if (EVAL_RECORDED_TWEETS.has(dedupKey)) return;
  EVAL_RECORDED_TWEETS.add(dedupKey);

  const { query, relevanceScore, wordCount } = extractKeywords(data.text);
  const effectiveQuery = query || data.text.slice(0, 160);

  let result;
  try {
    result = await chrome.runtime.sendMessage({
      type: "EVAL_SEARCH",
      query: effectiveQuery,
      expectedSlug,
      topK: 10,
    });
  } catch (e) {
    if (settings?.debugEnabled) console.warn("[OddsLens eval] send failed", e);
    return;
  }
  if (!result) return;

  const rank = Number.isFinite(result.rank) ? result.rank : -1;
  const record = {
    ts: Date.now(),
    author: data.author || "",
    text: data.text.slice(0, 300),
    expectedSlug,
    query: effectiveQuery,
    relevanceScore: Number.isFinite(relevanceScore) ? relevanceScore : 0,
    wordCount: wordCount || 0,
    rank,
    topMatches: Array.isArray(result.topMatches) ? result.topMatches : [],
    poolSize: result.poolSize || 0,
  };

  try {
    const { evalLog } = await chrome.storage.local.get(["evalLog"]);
    const log = Array.isArray(evalLog) ? evalLog : [];
    log.push(record);
    // FIFO cap
    while (log.length > EVAL_LOG_CAP) log.shift();
    await chrome.storage.local.set({ evalLog: log });
  } catch (e) {
    if (settings?.debugEnabled) console.warn("[OddsLens eval] storage failed", e);
  }

  renderEvalBadge(data.anchorEl, record);
}

function renderEvalBadge(anchor, rec) {
  if (!anchor || !anchor.parentNode) return;
  // Avoid duplicate badge on the same anchor
  const existing = anchor.parentNode.querySelector(".pm-eval-badge");
  if (existing) existing.remove();

  const span = document.createElement("span");
  span.className = "pm-eval-badge";
  let label, color;
  if (rec.rank === 1) { label = "eval ✅ hit@1"; color = "#10b981"; }
  else if (rec.rank > 0 && rec.rank <= 3) { label = `eval 🟡 hit@${rec.rank}`; color = "#f59e0b"; }
  else if (rec.rank > 0) { label = `eval 🟠 hit@${rec.rank}`; color = "#f59e0b"; }
  else { label = "eval ❌ miss"; color = "#ef4444"; }
  span.textContent = label;
  span.title = `expected: ${rec.expectedSlug}\ntop: ${rec.topMatches[0]?.slug || "(none)"}\npool: ${rec.poolSize}`;
  span.style.cssText = `display:inline-block;margin:4px 8px 4px 0;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;font-family:ui-monospace,monospace;background:${color};color:#fff;line-height:1.5;`;

  anchor.parentNode.insertBefore(span, anchor.nextSibling);
}

// ============================================================
// VIEWPORT HELPERS — prioritize visible content
// ============================================================

function isInViewport(el) {
  const rect = el.getBoundingClientRect();
  const margin = window.innerHeight * 0.5; // 50% buffer below fold
  return (
    rect.bottom >= -margin &&
    rect.top <= window.innerHeight + margin
  );
}

function partitionByViewport(containers) {
  const visible = [];
  const offscreen = [];
  for (const c of containers) {
    // Skip fully processed containers, but allow retry-eligible ones
    if (c.hasAttribute(PROCESSED)) continue;
    if (isInViewport(c)) visible.push(c);
    else offscreen.push(c);
  }
  return { visible, offscreen };
}

// Yield to main thread between batches to avoid blocking UI
function yieldToMain() {
  return new Promise((resolve) => {
    if (typeof requestIdleCallback === "function") {
      requestIdleCallback(resolve, { timeout: 50 });
    } else {
      setTimeout(resolve, 4);
    }
  });
}

// ============================================================
// SEARCH WITH BUDGET + LRU DEDUP
// ============================================================

// Cache for search results so duplicate queries reuse data instead of returning []
const searchResultCache = new Map();
const SEARCH_RESULT_CACHE_TTL = 30_000; // 30s

async function searchMarketsWithBudget(query) {
  const normalized = String(query || "").trim().toLowerCase();
  if (!normalized) return [];

  // Check result cache first — return cached results for duplicate queries
  const cached = searchResultCache.get(normalized);
  if (cached && Date.now() - cached.ts < SEARCH_RESULT_CACHE_TTL) {
    log(`📋 Reusing cached search results for: "${normalized.slice(0, 40)}"`);
    return cached.results;
  }

  const now = Date.now();
  const lastTs = recentSearches.get(normalized) || 0;
  if (now - lastTs < 10_000) {
    // Return cached results if available, otherwise empty
    return cached?.results || [];
  }
  if (inFlightSearches.has(normalized)) return inFlightSearches.get(normalized);

  const task = chrome.runtime.sendMessage({ type: "SEARCH_MARKETS", query });
  inFlightSearches.set(normalized, task);
  try {
    const result = await task;
    const results = result || [];
    // LRU-style: delete + re-insert to keep insertion order
    recentSearches.delete(normalized);
    recentSearches.set(normalized, now);
    // Cache the results for reuse by similar tweets
    searchResultCache.set(normalized, { results, ts: now });
    // Evict oldest entries if map grows too large (O(1) per eviction)
    if (recentSearches.size > 300) {
      const iter = recentSearches.keys();
      for (let i = 0; i < 120; i++) {
        const key = iter.next().value;
        recentSearches.delete(key);
      }
    }
    if (searchResultCache.size > 200) {
      const iter = searchResultCache.keys();
      for (let i = 0; i < 80; i++) searchResultCache.delete(iter.next().value);
    }
    return results;
  } finally {
    inFlightSearches.delete(normalized);
  }
}

// ============================================================
// STATUS INDICATOR — user-visible scanning feedback
// ============================================================

let statusEl = null;
let isFirstScan = true;
let statusTimeout = null;

function showStatus(message, type = "info", duration = 3500) {
  if (!statusEl) {
    statusEl = document.createElement("div");
    statusEl.className = "oddslens-status";
    document.body.appendChild(statusEl);
  }

  statusEl.className = `oddslens-status oddslens-status-${type} oddslens-status-visible`;
  statusEl.innerHTML = `
    <svg class="oddslens-status-logo" viewBox="0 0 20 20" width="14" height="14" fill="none">
      <circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="1.5"/>
      <circle cx="10" cy="10" r="3" fill="currentColor"/>
    </svg>
    <span>${message}</span>
  `;

  clearTimeout(statusTimeout);
  if (duration > 0) {
    statusTimeout = setTimeout(() => {
      statusEl.classList.remove("oddslens-status-visible");
    }, duration);
  }
}

// ============================================================
// NAV PILL — bottom-right persistent counter that cycles through overlays
// ============================================================
let navPillEl = null;
let navPillCursor = -1;

function updateNavPill() {
  const count = overlayCount();
  if (count === 0) {
    if (navPillEl) navPillEl.classList.remove("oddslens-nav-visible");
    navPillCursor = -1;
    return;
  }
  if (!navPillEl) {
    navPillEl = document.createElement("div");
    navPillEl.className = "oddslens-nav";
    navPillEl.innerHTML = `
      <span class="oddslens-nav-label"></span>
      <button class="oddslens-nav-btn" type="button" aria-label="Next market">
        <svg viewBox="0 0 14 14" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 5l4 4 4-4"/>
        </svg>
      </button>
    `;
    navPillEl.querySelector(".oddslens-nav-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      jumpToNextOverlay();
    });
    document.body.appendChild(navPillEl);
  }
  const labelEl = navPillEl.querySelector(".oddslens-nav-label");
  if (labelEl) labelEl.textContent = `${count} market${count > 1 ? "s" : ""}`;
  navPillEl.classList.add("oddslens-nav-visible");
}

function jumpToNextOverlay() {
  const all = Array.from(document.querySelectorAll(".pm-ol"));
  if (!all.length) return;
  navPillCursor = (navPillCursor + 1) % all.length;
  const target = all[navPillCursor];
  target.scrollIntoView({ behavior: "smooth", block: "center" });
  // Brief flash to draw the eye
  target.classList.add("pm-ol-flash");
  setTimeout(() => target.classList.remove("pm-ol-flash"), 900);
}

function updateBadge() {
  try {
    chrome.runtime.sendMessage({ type: "SET_BADGE", count: overlayCount() });
  } catch (e) { if (settings?.debugEnabled) console.warn("[OddsLens]", e); }
  updateNavPill();
}

// ============================================================
// OVERLAY CARD — all market data sanitized with escHtml()
// ============================================================

// v0.7: legacy buildMarketContent kept as no-op; .pm-ol overlay is used.
function buildMarketContent() { return ""; }

// v0.7: legacy compact row kept as no-op; .pm-ol overlay handles both modes.
function buildCompactRow() { return ""; }

// ============================================================
// OVERLAY v0.7 — Two-stage B-variant (instant-trade, undo, no confirm)
// ============================================================

const QUICK_AMOUNTS = [10, 25, 100];
const SIGN_MS = 400;
const UNDO_MS = 30_000;

// Tracks one active trade per overlay for undo
const ACTIVE_TRADES = new WeakMap();

// Extract tweet author handle + permalink from anchor element's ancestors
function extractTweetContext(anchor) {
  try {
    const tweetEl = anchor.closest('[data-testid="tweet"], article');
    if (!tweetEl) return { handle: "", tweetUrl: "" };
    const handleEl = tweetEl.querySelector('a[href^="/"][role="link"] span');
    let handle = "";
    const links = tweetEl.querySelectorAll('a[href*="/status/"]');
    let tweetUrl = "";
    for (const a of links) {
      const href = a.getAttribute("href") || "";
      if (/\/status\/\d+/.test(href)) {
        tweetUrl = href.startsWith("http") ? href : `https://x.com${href}`;
        const m = href.match(/^\/([A-Za-z0-9_]+)\/status/);
        if (m) handle = "@" + m[1];
        break;
      }
    }
    return { handle, tweetUrl };
  } catch { return { handle: "", tweetUrl: "" }; }
}

// Fire-and-forget — send match to background for activity log
function recordMatchForActivity(market, anchor) {
  if (!market || !isExtensionAlive()) return;
  const { handle, tweetUrl } = extractTweetContext(anchor);
  const yes = Math.round((market.outcomePrices?.yes || 0) * 100);
  chrome.runtime.sendMessage({
    type: "MATCH_RECORDED",
    match: {
      id: String(market.id || market.conditionId || market.slug || ""),
      q: String(market.question || ""),
      yes,
      url: String(market.url || ""),
      handle,
      tweetUrl,
    },
  }).catch(() => {}); // silent if background unavailable
}

function createOverlay(markets, anchor) {
  if (!Array.isArray(markets)) markets = [markets];
  // Drop falsy / malformed markets so one bad entry can't crash the batch.
  markets = markets.filter((m) => m && typeof m.question === "string");
  if (!markets.length) return;
  if (!anchor || !anchor.parentNode) return;

  const trading = !!settings?.tradingMode;

  // Record first market to activity log (dedup handled in background)
  recordMatchForActivity(markets[0], anchor);

  try {
    // Multi-market: tabs at top, B overlay below for active tab
    if (markets.length > 1) {
      const wrap = document.createElement("div");
      wrap.className = "pm-ol";

      const tabs = markets.map((m, i) => {
        const yesPct = Math.round((m.outcomePrices?.yes || 0) * 100);
        const q = String(m.question || "");
        const truncQ = q.length > 30 ? q.slice(0, 27) + "…" : q;
        return `<button class="pm-ol-tab${i === 0 ? " pm-ol-tab-active" : ""}" data-idx="${i}">${escHtml(truncQ)}<span class="pm-ol-tab-pct">${yesPct}%</span></button>`;
      }).join("");

      wrap.innerHTML = `<div class="pm-ol-tabs">${tabs}</div><div class="pm-ol-body"></div>`;

      const body = wrap.querySelector(".pm-ol-body");
      const mount = (idx) => {
        body.innerHTML = "";
        body.appendChild(buildOverlayB(markets[idx], trading));
      };
      mount(0);

      wrap.querySelectorAll(".pm-ol-tab").forEach((tab) => {
        tab.addEventListener("click", (e) => {
          e.stopPropagation();
          const idx = parseInt(tab.dataset.idx, 10);
          wrap.querySelectorAll(".pm-ol-tab").forEach((t) => t.classList.remove("pm-ol-tab-active"));
          tab.classList.add("pm-ol-tab-active");
          mount(idx);
        });
      });

      anchor.parentNode.insertBefore(wrap, anchor.nextSibling);
      return;
    }

    // Single market
    const el = buildOverlayB(markets[0], trading);
    anchor.parentNode.insertBefore(el, anchor.nextSibling);
  } catch (e) {
    logWarn("createOverlay failed:", e?.message || e);
  }
}

function buildOverlayB(market, tradingMode) {
  const yesPct = Math.round((market?.outcomePrices?.yes || 0) * 100);
  const noPct = 100 - yesPct;
  const q = String(market?.question || "");
  const truncQ = q.length > 80 ? q.slice(0, 77) + "…" : q;

  const el = document.createElement("div");
  el.className = "pm-ol";
  el.dataset.yes = String(yesPct);
  el.dataset.url = market.url || "https://polymarket.com";
  el.dataset.marketId = String(market?.id || market?.conditionId || market?.slug || "");

  el.innerHTML = `
    <button class="pm-ol-click" type="button" aria-expanded="false">
      <div class="pm-ol-head">
        <span class="pm-ol-dot" aria-hidden></span>
        <span class="pm-ol-label">Market</span>
        <span class="pm-ol-q">${escHtml(truncQ)}</span>
        ${tradingMode ? `<span class="pm-ol-instant">⚡ Instant</span>` : ""}
        <span class="pm-ol-momentum">
          <b class="pm-mono">${yesPct}¢</b>
        </span>
        <span class="pm-ol-close" role="button" aria-label="Close">×</span>
      </div>
      <div class="pm-ol-bar" aria-hidden>
        <span class="pm-ol-bar-fill" style="width:${yesPct}%"></span>
      </div>
    </button>
    <div class="pm-ol-expand" hidden></div>
  `;

  const clickTarget = el.querySelector(".pm-ol-click");
  const closeBtn = el.querySelector(".pm-ol-close");
  const expand = el.querySelector(".pm-ol-expand");

  // Close button — separate from click-target to avoid propagation
  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    el.style.transition = "opacity 0.2s, max-height 0.2s";
    el.style.opacity = "0";
    el.style.maxHeight = "0";
    setTimeout(() => {
      const mid = el.dataset.marketId;
      if (mid) shownMarkets.delete(mid);
      el.remove();
      updateNavPill();
    }, 200);
  });

  clickTarget.addEventListener("click", (e) => {
    e.stopPropagation();
    if (el.classList.contains("pm-ol-busy")) return;
    const open = el.classList.toggle("pm-ol-open");
    clickTarget.setAttribute("aria-expanded", String(open));
    if (open) {
      renderExpandIdle(el, market, tradingMode);
      expand.hidden = false;
    } else {
      expand.hidden = true;
      expand.innerHTML = "";
    }
  });

  return el;
}

// Signal-only expand view: market stats + live mini orderbook + open link.
// No buy buttons, no wallet — just information density so the overlay is
// useful even when trading mode is off.
function renderSignalExpand(el, market) {
  const expand = el.querySelector(".pm-ol-expand");
  if (!expand) return;
  const yesPct = parseInt(el.dataset.yes, 10) || 50;
  const noPct = 100 - yesPct;
  const url = el.dataset.url;

  const vol = fmtVol(market?.volume);
  const liq = fmtVol(market?.liquidity);
  const tl = timeLeft(market?.endDate);

  expand.innerHTML = `
    <div class="pm-ol-signal-stats">
      <div class="pm-ol-sig-stat"><span class="pm-ol-sig-label">24h Vol</span><span class="pm-ol-sig-val pm-mono">${escHtml(vol)}</span></div>
      <div class="pm-ol-sig-stat"><span class="pm-ol-sig-label">Liquidity</span><span class="pm-ol-sig-val pm-mono">${escHtml(liq)}</span></div>
      <div class="pm-ol-sig-stat"><span class="pm-ol-sig-label">Ends</span><span class="pm-ol-sig-val">${escHtml(tl || "—")}</span></div>
    </div>
    <div class="pm-ol-sig-outcomes">
      <div class="pm-ol-sig-outcome pm-ol-sig-yes">
        <span class="pm-ol-sig-side-label">Yes</span>
        <span class="pm-ol-sig-side-pct pm-mono">${yesPct}¢</span>
      </div>
      <div class="pm-ol-sig-outcome pm-ol-sig-no">
        <span class="pm-ol-sig-side-label">No</span>
        <span class="pm-ol-sig-side-pct pm-mono">${noPct}¢</span>
      </div>
    </div>
    <div class="pm-ol-sig-book" data-loading>
      <div class="pm-ol-sig-book-head">
        <span>Orderbook</span>
        <span class="pm-ol-sig-book-spinner" aria-hidden></span>
      </div>
      <div class="pm-ol-sig-book-body"><div class="pm-ol-sig-book-loading">Loading depth…</div></div>
    </div>
    <div class="pm-ol-signal-footer">
      <a class="pm-ol-open-link" href="${escHtml(url)}" target="_blank" rel="noopener">
        Open on Polymarket
        <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8">
          <path d="M4 2h6v6M10 2L4 8"/>
        </svg>
      </a>
      <span class="pm-ol-signal-note">Signal-only</span>
    </div>
  `;

  // Fire-and-forget orderbook load
  loadSignalOrderbook(el, market).catch((e) => {
    if (settings?.debugEnabled) console.warn("[OddsLens] signal book load", e);
    const bookEl = expand.querySelector(".pm-ol-sig-book");
    if (bookEl) bookEl.innerHTML = `<div class="pm-ol-sig-book-head"><span>Orderbook unavailable</span></div>`;
  });
}

async function loadSignalOrderbook(el, market) {
  const expand = el.querySelector(".pm-ol-expand");
  if (!expand) return;
  const bookEl = expand.querySelector(".pm-ol-sig-book");
  if (!bookEl) return;

  const CLOB_TIMEOUT = 6000;
  let enriched;
  try {
    enriched = await Promise.race([
      chrome.runtime.sendMessage({ type: "GET_ENRICHED", market }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), CLOB_TIMEOUT)),
    ]);
  } catch {
    bookEl.innerHTML = `<div class="pm-ol-sig-book-head"><span>Orderbook unavailable</span></div>`;
    return;
  }
  if (!el.isConnected) return;

  const orderbook = enriched?.clob?.orderbook;
  const midpoint = enriched?.clob?.midpoint;
  const buyPrice = enriched?.clob?.buyPrice;
  const sellPrice = enriched?.clob?.sellPrice;

  if (!orderbook) {
    bookEl.innerHTML = `<div class="pm-ol-sig-book-head"><span>Orderbook unavailable</span></div>`;
    return;
  }

  // Best-first from the background; slice 3, then display asks worst→best
  // (top→bottom, so best ask sits just above the mid divider) and bids
  // best→worst (top→bottom, best bid just below the mid divider).
  const bids = (orderbook.bids || []).slice(0, 3);
  const asks = (orderbook.asks || []).slice(0, 3).reverse();
  const maxSize = Math.max(
    ...bids.map((b) => b.size || 0),
    ...asks.map((a) => a.size || 0),
    1,
  );

  const row = (side, o) => {
    const w = Math.min(((o.size || 0) / maxSize) * 100, 100);
    return `
      <div class="pm-ol-sig-row pm-ol-sig-${side}">
        <span class="pm-ol-sig-bar" style="width:${w}%"></span>
        <span class="pm-ol-sig-price pm-mono">${(o.price * 100).toFixed(1)}¢</span>
        <span class="pm-ol-sig-size pm-mono">${o.size.toFixed(0)}</span>
      </div>
    `;
  };

  const askHtml = asks.length
    ? asks.map((a) => row("ask", a)).join("")
    : `<div class="pm-ol-sig-empty">No asks</div>`;
  const bidHtml = bids.length
    ? bids.map((b) => row("bid", b)).join("")
    : `<div class="pm-ol-sig-empty">No bids</div>`;

  const mid = Number.isFinite(midpoint) ? (midpoint * 100).toFixed(1) + "¢" : "—";
  const spread = Number.isFinite(orderbook.spread) && orderbook.spread >= 0
    ? (orderbook.spread * 100).toFixed(1) + "¢" : "—";
  const buy = Number.isFinite(buyPrice) ? (buyPrice * 100).toFixed(1) + "¢" : "—";
  const sell = Number.isFinite(sellPrice) ? (sellPrice * 100).toFixed(1) + "¢" : "—";

  bookEl.removeAttribute("data-loading");
  bookEl.innerHTML = `
    <div class="pm-ol-sig-book-head">
      <span>Orderbook · Yes</span>
      <span class="pm-ol-sig-cols"><span>Price</span><span>Size</span></span>
    </div>
    <div class="pm-ol-sig-book-body">
      <div class="pm-ol-sig-side pm-ol-sig-asks">${askHtml}</div>
      <div class="pm-ol-sig-divider">
        <span class="pm-ol-sig-divider-line"></span>
        <span class="pm-ol-sig-divider-mid">mid <b class="pm-mono">${mid}</b><span class="pm-ol-sig-divider-dot">·</span>spread <b class="pm-mono">${spread}</b></span>
        <span class="pm-ol-sig-divider-line"></span>
      </div>
      <div class="pm-ol-sig-side pm-ol-sig-bids">${bidHtml}</div>
    </div>
    <div class="pm-ol-sig-book-foot">
      <span>Buy <b class="pm-mono">${buy}</b></span>
      <span>Sell <b class="pm-mono">${sell}</b></span>
    </div>
  `;
}

function renderExpandIdle(el, market, tradingMode) {
  const expand = el.querySelector(".pm-ol-expand");
  const yesPct = parseInt(el.dataset.yes, 10) || 50;
  const noPct = 100 - yesPct;
  const url = el.dataset.url;

  if (!tradingMode) {
    renderSignalExpand(el, market);
    return;
  }

  const defaultAmt = Number(settings?.quickTradeDefaultAmount) || 25;
  const amtHtml = QUICK_AMOUNTS.map((a) => `
    <button class="pm-ol-amt${a === defaultAmt ? " pm-ol-amt-on" : ""}" type="button" data-amt="${a}"><b class="pm-mono">$${a}</b></button>
  `).join("");

  const yesShares = yesPct > 0 ? ((defaultAmt / yesPct) * 100).toFixed(1) : "0.0";
  const noShares  = noPct > 0  ? ((defaultAmt / noPct)  * 100).toFixed(1) : "0.0";
  const walletAddr = settings?.walletAddr || "0x----…----";
  const maxClick = Number(settings?.quickTradeMaxPerClick) || 100;

  expand.innerHTML = `
    <div class="pm-ol-amount-row">
      <span class="pm-ol-amount-label">Amount</span>
      <div class="pm-ol-amounts">
        ${amtHtml}
        <input class="pm-ol-custom pm-mono" type="text" inputmode="decimal" placeholder="Custom" aria-label="Custom amount" />
      </div>
    </div>
    <div class="pm-ol-buy-row">
      <button class="pm-ol-buy-y" type="button" data-side="yes">
        <span class="pm-ol-buy-top">Buy <b class="pm-mono" data-amt-display>$${defaultAmt}</b> Yes</span>
        <span class="pm-ol-buy-sub"><span class="pm-mono" data-shares-y>${yesShares}</span> shares @ <span class="pm-mono">${yesPct}¢</span></span>
      </button>
      <button class="pm-ol-buy-n" type="button" data-side="no">
        <span class="pm-ol-buy-top">Buy <b class="pm-mono" data-amt-display>$${defaultAmt}</b> No</span>
        <span class="pm-ol-buy-sub"><span class="pm-mono" data-shares-n>${noShares}</span> shares @ <span class="pm-mono">${noPct}¢</span></span>
      </button>
    </div>
    <div class="pm-ol-footer">
      <span><span class="pm-ol-wallet-dot"></span>${escHtml(walletAddr)}</span>
      <span>Max <span class="pm-mono">$${maxClick}</span>/click · session active</span>
    </div>
  `;

  let amount = defaultAmt;

  // Amount preset selection
  expand.querySelectorAll(".pm-ol-amt").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      amount = parseInt(btn.dataset.amt, 10);
      expand.querySelectorAll(".pm-ol-amt").forEach((b) => b.classList.remove("pm-ol-amt-on"));
      btn.classList.add("pm-ol-amt-on");
      updateSharesPreview(expand, amount, yesPct, noPct);
      const custom = expand.querySelector(".pm-ol-custom");
      if (custom) custom.value = "";
    });
  });

  // Custom amount
  const custom = expand.querySelector(".pm-ol-custom");
  if (custom) {
    custom.addEventListener("click", (e) => e.stopPropagation());
    custom.addEventListener("input", (e) => {
      const raw = e.target.value.replace(/[^\d.]/g, "");
      e.target.value = raw;
      const n = parseFloat(raw);
      if (Number.isFinite(n) && n > 0) {
        amount = Math.min(n, 500);
        expand.querySelectorAll(".pm-ol-amt").forEach((b) => b.classList.remove("pm-ol-amt-on"));
        updateSharesPreview(expand, amount, yesPct, noPct);
      }
    });
  }

  // Buy buttons — instant trade
  expand.querySelectorAll(".pm-ol-buy-y, .pm-ol-buy-n").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (el.classList.contains("pm-ol-busy")) return;
      const side = btn.dataset.side;
      fireTrade(el, market, side, amount);
    });
  });
}

function updateSharesPreview(expand, amount, yesPct, noPct) {
  const yesShares = yesPct > 0 ? ((amount / yesPct) * 100).toFixed(1) : "0.0";
  const noShares  = noPct > 0  ? ((amount / noPct)  * 100).toFixed(1) : "0.0";
  expand.querySelectorAll("[data-amt-display]").forEach((n) => { n.textContent = `$${amount}`; });
  const yEl = expand.querySelector("[data-shares-y]");
  const nEl = expand.querySelector("[data-shares-n]");
  if (yEl) yEl.textContent = yesShares;
  if (nEl) nEl.textContent = noShares;
}

function fireTrade(el, market, side, amount) {
  const expand = el.querySelector(".pm-ol-expand");
  if (!expand) return;
  el.classList.add("pm-ol-busy");
  const click = el.querySelector(".pm-ol-click");
  if (click) click.disabled = true;

  expand.innerHTML = `
    <div class="pm-ol-signing" role="status" aria-live="polite">
      <span class="pm-ol-spinner" aria-hidden></span>
      <span>Signing <b class="pm-mono">$${amount}</b> ${side === "yes" ? "Yes" : "No"}…</span>
    </div>
  `;

  // Pick the correct CLOB token for the chosen outcome.
  // Polymarket markets store [yesTokenId, noTokenId] in clobTokenIds.
  const tokenIds = Array.isArray(market.clobTokenIds) ? market.clobTokenIds : [];
  const tokenId = side === "yes" ? tokenIds[0] : tokenIds[1];
  if (!tokenId) {
    renderError(el, "Missing market token — try refreshing the page");
    return;
  }

  // Slippage cap: take the on-screen mid + user's tolerance, clamp to 1..99.
  const slipPct = Number(settings?.quickTradeSlippage ?? 0.02);
  const midCents = (side === "yes" ? market.outcomePrices?.yes : market.outcomePrices?.no) * 100;
  const maxPriceCents = Math.min(99, Math.max(1, Math.ceil(midCents * (1 + slipPct))));

  // The overlay only opens BUY positions — BUY YES means buying the YES token,
  // BUY NO means buying the NO token. Either way the wire side is "BUY".
  const startedAt = Date.now();
  chrome.runtime.sendMessage({
    type: "TRADE_EXECUTE",
    marketId: market.id,
    tokenId: String(tokenId),
    side: "BUY",
    amount,
    maxPriceCents,
  }).then((res) => {
    // Minimum UX delay — signing should feel deliberate, not snappy-fake
    const elapsed = Date.now() - startedAt;
    const wait = Math.max(0, SIGN_MS - elapsed);
    setTimeout(() => {
      if (!el.isConnected) return;
      if (!res || res.ok === false) {
        const err = String(res?.error || "Signing failed");
        // Surface lock state with a hint that opens the popup, since content
        // scripts can't trigger the action popup directly.
        const friendly = /wallet (locked|not unlocked)|unlock first|no wallet/i.test(err)
          ? "Wallet locked — open OddsLens to unlock"
          : err;
        renderError(el, friendly);
        return;
      }
      renderDone(el, market, side, amount, res.orderId);
    }, wait);
  }).catch(() => {
    setTimeout(() => renderError(el, "Connection lost"), SIGN_MS);
  });

  ACTIVE_TRADES.set(el, { signTimer: null, undoTimer: null });
}

function renderError(el, message) {
  const expand = el.querySelector(".pm-ol-expand");
  if (!expand) return;
  expand.innerHTML = `
    <div class="pm-ol-done pm-no" role="alert">
      <div class="pm-ol-done-row">
        <span class="pm-ol-done-icon" aria-hidden>!</span>
        <span class="pm-ol-done-text">${escHtml(message)}</span>
      </div>
    </div>
  `;
  setTimeout(() => {
    el.classList.remove("pm-ol-busy");
    const click = el.querySelector(".pm-ol-click");
    if (click) click.disabled = false;
    expand.innerHTML = "";
    el.classList.remove("pm-ol-open");
    if (click) click.setAttribute("aria-expanded", "false");
    expand.hidden = true;
  }, 2400);
}

function renderDone(el, market, side, amount, orderId) {
  const expand = el.querySelector(".pm-ol-expand");
  if (!expand) return;
  const yesPct = parseInt(el.dataset.yes, 10) || 50;
  const price = side === "yes" ? yesPct : 100 - yesPct;
  const shares = price > 0 ? ((amount / price) * 100).toFixed(2) : "0.00";
  const url = el.dataset.url;

  expand.innerHTML = `
    <div class="pm-ol-done pm-${side}" role="status" aria-live="polite">
      <div class="pm-ol-done-row">
        <span class="pm-ol-done-icon" aria-hidden>✓</span>
        <span class="pm-ol-done-text">
          Bought <b class="pm-mono">$${amount}</b> ${side === "yes" ? "Yes" : "No"} ·
          <span class="pm-mono">${shares}</span> shares @ <span class="pm-mono">${price}¢</span>
        </span>
      </div>
      <div class="pm-ol-done-actions">
        <button class="pm-ol-undo" type="button">
          <svg viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden>
            <path d="M3 6h6a2 2 0 010 4H8M3 6l2-2M3 6l2 2"/>
          </svg>
          Undo <span class="pm-ol-undo-timer pm-mono">30s</span>
        </button>
        <a class="pm-ol-view" href="${escHtml(url)}" target="_blank" rel="noopener">
          View position
          <svg viewBox="0 0 12 12" width="9" height="9" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden>
            <path d="M4 2h6v6M10 2L4 8"/>
          </svg>
        </a>
      </div>
      <div class="pm-ol-undo-bar" aria-hidden><span class="pm-ol-undo-bar-fill"></span></div>
    </div>
  `;

  // Deadline-based undo countdown
  const deadline = Date.now() + UNDO_MS;
  const timerEl = expand.querySelector(".pm-ol-undo-timer");
  const undoBtn = expand.querySelector(".pm-ol-undo");
  const active = ACTIVE_TRADES.get(el) || {};
  let rafId = 0;

  function tick() {
    if (!el.isConnected) return; // removed from DOM
    const left = Math.max(0, deadline - Date.now());
    const secs = Math.ceil(left / 1000);
    if (timerEl) timerEl.textContent = `${secs}s`;
    if (left <= 0) {
      autoCollapse(el);
      return;
    }
    rafId = document.hidden ? 0 : requestAnimationFrame(tick);
  }
  tick();
  // Fallback poll if tab was hidden
  const pollTimer = setInterval(() => {
    if (!el.isConnected) { clearInterval(pollTimer); return; }
    if (Date.now() >= deadline) { clearInterval(pollTimer); autoCollapse(el); }
  }, 1000);

  active.undoTimer = pollTimer;
  active.rafId = rafId;
  ACTIVE_TRADES.set(el, active);

  undoBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    try {
      chrome.runtime.sendMessage({ type: "TRADE_UNDO", orderId }).catch(() => {});
    } catch {}
    clearInterval(pollTimer);
    if (rafId) cancelAnimationFrame(rafId);
    el.classList.remove("pm-ol-busy");
    const click = el.querySelector(".pm-ol-click");
    if (click) click.disabled = false;
    renderExpandIdle(el, market, !!settings?.tradingMode);
  });
}

function autoCollapse(el) {
  if (!el.isConnected) return;
  el.classList.remove("pm-ol-busy");
  el.classList.remove("pm-ol-open");
  const click = el.querySelector(".pm-ol-click");
  if (click) {
    click.disabled = false;
    click.setAttribute("aria-expanded", "false");
  }
  const expand = el.querySelector(".pm-ol-expand");
  if (expand) {
    expand.hidden = true;
    expand.innerHTML = "";
  }
  const active = ACTIVE_TRADES.get(el);
  if (active?.undoTimer) clearInterval(active.undoTimer);
  if (active?.rafId) cancelAnimationFrame(active.rafId);
  ACTIVE_TRADES.delete(el);
}

// ============================================================
// CLOB DATA LOADER
// ============================================================

async function loadClobData(market, cardEl) {
  const section = cardEl.querySelector(".pm-clob-section");
  if (!section) return;

  const CLOB_TIMEOUT = 8000; // 8s timeout

  try {
    const enriched = await Promise.race([
      chrome.runtime.sendMessage({ type: "GET_ENRICHED", market }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), CLOB_TIMEOUT)),
    ]);

    if (!enriched?.clob) {
      section.classList.remove("pm-clob-loading");
      section.innerHTML = `<span class="pm-clob-na">Orderbook unavailable</span>`;
      return;
    }

    const { orderbook, midpoint, buyPrice, sellPrice } = enriched.clob;
    section.classList.remove("pm-clob-loading");

    // Trend indicator: compare Gamma snapshot vs live CLOB midpoint
    if (midpoint && market.outcomePrices?.yes) {
      const delta = (midpoint - market.outcomePrices.yes) * 100;
      if (Math.abs(delta) > 0.5) {
        const trendHtml = delta > 0
          ? `<span class="pm-trend-up">\u25B2 ${delta.toFixed(1)}%</span>`
          : `<span class="pm-trend-down">\u25BC ${Math.abs(delta).toFixed(1)}%</span>`;
        const yesLabel = cardEl.querySelector(".pm-prob-yes");
        if (yesLabel) yesLabel.insertAdjacentHTML("beforeend", " " + trendHtml);
      }
    }

    if (!orderbook) {
      section.innerHTML = `<span class="pm-clob-na">Orderbook unavailable</span>`;
      return;
    }

    const spread = orderbook.spread ? (orderbook.spread * 100).toFixed(2) : "\u2014";
    const mid = midpoint ? pct(midpoint) : "\u2014";
    const buy = buyPrice ? pct(buyPrice) : "\u2014";
    const sell = sellPrice ? pct(sellPrice) : "\u2014";

    const bids = orderbook.bids.slice(0, 3);
    const asks = orderbook.asks.slice(0, 3);

    let bk = `<div class="pm-book">`;
    bk += `<div class="pm-book-side pm-book-bids"><div class="pm-book-head">Bids</div>`;
    for (const b of bids) {
      const w = Math.min(b.size / 500, 1) * 100;
      bk += `<div class="pm-book-row"><span class="pm-book-bar pm-bar-bid" style="width:${w}%"></span><span class="pm-book-price">${pct(b.price)}\u00a2</span><span class="pm-book-size">${b.size.toFixed(0)}</span></div>`;
    }
    bk += `</div><div class="pm-book-side pm-book-asks"><div class="pm-book-head">Asks</div>`;
    for (const a of asks) {
      const w = Math.min(a.size / 500, 1) * 100;
      bk += `<div class="pm-book-row"><span class="pm-book-bar pm-bar-ask" style="width:${w}%"></span><span class="pm-book-price">${pct(a.price)}\u00a2</span><span class="pm-book-size">${a.size.toFixed(0)}</span></div>`;
    }
    bk += `</div></div>`;

    section.innerHTML = `
      <div class="pm-clob-stats">
        <div class="pm-stat"><span class="pm-stat-label">Mid</span><span class="pm-stat-val">${mid}\u00a2</span></div>
        <div class="pm-stat"><span class="pm-stat-label">Buy</span><span class="pm-stat-val pm-val-green">${buy}\u00a2</span></div>
        <div class="pm-stat"><span class="pm-stat-label">Sell</span><span class="pm-stat-val pm-val-red">${sell}\u00a2</span></div>
        <div class="pm-stat"><span class="pm-stat-label">Spread</span><span class="pm-stat-val">${spread}\u00a2</span></div>
      </div>${bk}`;
  } catch (err) {
    log("CLOB error:", err.message);
    section.classList.remove("pm-clob-loading");
    section.innerHTML = err.message === "timeout"
      ? `<span class="pm-clob-na">Orderbook timed out</span>`
      : `<span class="pm-clob-na">Orderbook unavailable</span>`;
  }
}

// ============================================================
// MAIN SCAN LOOP — viewport-first, batched, unified pipeline
// ============================================================

function log(...args) { if (settings.debugEnabled) console.log("[OddsLens]", ...args); }
function logWarn(...args) { if (settings.debugEnabled) console.warn("[OddsLens]", ...args); }
function traceStage(stage, data) {
  if (!settings.debugEnabled) return;
  const labels = {
    extract: "EXTRACT", keywords: "KEYWORDS", search: "SEARCH",
    scoring: "SCORING", threshold: "THRESHOLD", overlay: "OVERLAY",
  };
  console.log(`[OddsLens][${labels[stage] || stage.toUpperCase()}]`, data);
}

function restartIntervalScheduler() {
  if (intervalTimer) clearInterval(intervalTimer);
  intervalTimer = setInterval(() => scheduleScan("interval"), settings.scanIntervalMs || 3000);
}

function scheduleScan(reason = "unknown", delayMs = 0) {
  if (extensionDead || !isExtensionAlive()) {
    extensionDead = true;
    if (intervalTimer) clearInterval(intervalTimer);
    clearTimeout(scanTimer);
    console.warn("[OddsLens] Extension context invalidated — stopping scans. Refresh the page.");
    return;
  }
  const minGap = Math.max(250, Math.floor((settings.scanIntervalMs || 3000) / 2));
  const now = Date.now();
  const wait = Math.max(delayMs, Math.max(0, nextScanAllowedAt - now));
  clearTimeout(scanTimer);
  scanTimer = setTimeout(async () => {
    if (extensionDead || !isExtensionAlive()) { extensionDead = true; return; }
    if (scanInProgress) {
      rescanRequested = true;
      return;
    }
    scanInProgress = true;
    try {
      await scan();
    } finally {
      scanInProgress = false;
      nextScanAllowedAt = Date.now() + minGap;
      if (rescanRequested) {
        rescanRequested = false;
        scheduleScan(`${reason}:queued`, minGap);
      }
    }
  }, wait);
}

// ============================================================
// UNIFIED ITEM PROCESSOR — single path for all content types
// ============================================================

async function processItem(data, MATCH_THRESHOLD) {
  if (overlayCount() >= getMaxOverlays()) return false;

  incrementScannedCount();
  log(`Extracted: "${data.text.slice(0, 80)}..."`);
  traceStage("extract", { text: data.text.slice(0, 80), author: data.author, engagement: data.engagement });

  // EVAL MODE: tweets linking to Polymarket have ground truth — record
  // how our matcher ranks the expected market (independent of the slug shortcut).
  if (settings?.evalMode && data.polymarketSlug) {
    recordEvalSample(data).catch((e) => {
      if (settings?.debugEnabled) console.warn("[OddsLens eval]", e);
    });
  }

  // 1. Direct Polymarket link — instant match via slug
  if (data.polymarketSlug) {
    try {
      const market = await chrome.runtime.sendMessage({
        type: "SEARCH_BY_SLUG",
        slug: data.polymarketSlug,
      });
      if (market?.id && !shownMarkets.has(market.id)) {
        shownMarkets.add(market.id);
        createOverlay(market, data.anchorEl);
        incrementMatchCount();
        log(`Direct PM link match: "${market.question}"`);
        return true;
      }
    } catch (e) { if (settings?.debugEnabled) console.warn("[OddsLens]", e); }
  }

  // 2. LLM PATH — semantic analysis (if enabled)
  if (shouldUseLLM()) {
    try {
      const result = await chrome.runtime.sendMessage({
        type: "ANALYZE_TWEET",
        text: data.text,
        sourceType: getSourceType(),
      });

      if (result?.useLLM && result.relevant && result.markets?.length) {
        // Collect up to 3 unseen markets from LLM results, dedupe by groupSlug
        const seenSlugs = new Set();
        const accepted = [];
        for (const m of result.markets) {
          if (shownMarkets.has(m.id)) continue;
          const slug = m.groupSlug || m.slug;
          if (seenSlugs.has(slug)) continue;
          seenSlugs.add(slug);
          accepted.push(m);
          if (accepted.length >= 3) break;
        }
        if (accepted.length) {
          for (const m of accepted) shownMarkets.add(m.id);
          createOverlay(accepted, data.anchorEl);
          incrementMatchCount();
          log(`LLM match: ${accepted.length} market(s), top: "${accepted[0].question}"`);
          return true;
        }
      }
      if (result?.useLLM) {
        if (!result.relevant) log(`LLM: not relevant`);
        return false; // LLM handled it, skip keyword path
      }
    } catch (e) { logWarn("LLM error, falling back to keywords:", e); }
  }

  // 3. KEYWORD PATH — fallback
  const { query, relevanceScore, wordCount } = extractKeywords(data.text);
  traceStage("keywords", { query, relevanceScore, wordCount });
  if (!query || query.length < getMinQueryLen()) {
    log(`Skip (query too short): "${query}"`);
    return false;
  }
  if (wordCount < getMinSignificantWords()) {
    log(`Skip (too few words: ${wordCount}): "${query}"`);
    return false;
  }

  // Verified / custom accounts are pre-vetted by the user — every tweet from
  // them is signal by definition. Skip the relevance+engagement gate so we
  // don't drop @Polymarket-style headlines that lack "election"/"vote" etc.
  const handle = String(data.author || "").toLowerCase().replace(/^@/, "");
  const trusted = !!handle && (
    (settings.verifiedAccounts || []).some((a) => String(a).toLowerCase() === handle) ||
    (settings.customAccounts || []).some((a) => String(a).toLowerCase() === handle)
  );

  // Skip low-relevance unless high engagement OR trusted source
  if (!trusted && relevanceScore < 0.1 && (data.engagement || 0) < 500) {
    log(`Skip (low relevance ${(relevanceScore * 100).toFixed(0)}%, engagement ${data.engagement || 0}): "${query}"`);
    return false;
  }

  log(`Searching: "${query}" (relevance: ${(relevanceScore * 100).toFixed(0)}%, words: ${wordCount})`);

  try {
    const markets = await searchMarketsWithBudget(query);

    if (!markets?.length) {
      log(`No markets found for: "${query}"`);
      return false;
    }

    log(`Found ${markets.length} markets. Top: "${markets[0].question}"`);
    traceStage("search", { query, resultCount: markets.length, topMarket: markets[0]?.question?.slice(0, 60) });

    // Score all candidates
    const scored = [];
    for (const m of markets) {
      if (shownMarkets.has(m.id)) continue;

      const hasEmbeddingScore = typeof m._embeddingScore === "number";
      const lexical = computeLexicalScore(data.text, m.question);

      let total;
      let isEmbedding = false;

      if (hasEmbeddingScore) {
        total = m._embeddingScore;
        isEmbedding = true;
      } else {
        const matchScore = Math.min(1, lexical + computeContextScore(data.text, m.question));
        const volBoost = m.volumeNum > 100000 ? 0.05 : 0;
        total = matchScore + volBoost;
      }

      traceStage("scoring", { market: m.question.slice(0, 60), lexical: lexical.toFixed(3), total: total.toFixed(3), isEmbedding });

      // Check acceptance
      let accepted = false;
      if (isEmbedding) {
        const lexFloor = total > 0.55 ? 0.10 : 0.15;
        const embThreshold = Math.max(0.20, MATCH_THRESHOLD - 0.10);
        accepted = total >= embThreshold && lexical >= lexFloor;
      } else {
        accepted = shouldAcceptMatch(total, lexical, MATCH_THRESHOLD);
      }

      traceStage("threshold", { market: m.question.slice(0, 60), accepted, score: total.toFixed(3), threshold: MATCH_THRESHOLD });

      if (accepted) {
        scored.push({ market: m, score: total, lexical, isEmbedding });
      }
    }

    if (!scored.length) {
      // Log best rejected candidate
      const best = markets.find((m) => !shownMarkets.has(m.id));
      if (best) {
        const lexical = computeLexicalScore(data.text, best.question);
        const total = Math.min(1, lexical + computeContextScore(data.text, best.question));
        log(`Below threshold (${(total * 100).toFixed(1)}% < ${(MATCH_THRESHOLD * 100).toFixed(0)}%): "${best.question}"`);
      }
      return false;
    }

    // Sort by score, deduplicate by groupSlug, cap at 3
    scored.sort((a, b) => b.score - a.score);
    const seenSlugs = new Set();
    const accepted = [];
    for (const s of scored) {
      const slug = s.market.groupSlug || s.market.slug;
      if (seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);
      accepted.push(s.market);
      if (accepted.length >= 3) break;
    }

    for (const m of accepted) shownMarkets.add(m.id);
    createOverlay(accepted, data.anchorEl);
    incrementMatchCount();
    traceStage("overlay", { action: "created", marketCount: accepted.length, topMarket: accepted[0]?.question?.slice(0, 60) });
    log(`Matched ${accepted.length} market(s): "${accepted[0].question}"`);
    return true;
  } catch (err) {
    logWarn("Search error:", err.message);
  }
  return false;
}

// ============================================================
// BATCH PROCESSOR — process containers in batches, yield between
// ============================================================

const BATCH_SIZE = 5; // containers per batch before yielding

async function processBatch(containers, config, MATCH_THRESHOLD) {
  let scannedNew = 0;
  let extracted = 0;
  let batchIdx = 0;

  for (const container of containers) {
    if (overlayCount() >= getMaxOverlays()) break;

    const data = config.extract(container);
    if (!data) {
      // Don't mark as PROCESSED if extraction failed — tweet DOM may not
      // be rendered yet (X.com lazy-loads tweet text). Allow retry on next scan.
      // But track attempt count to avoid infinite retries on genuinely empty containers.
      const attempts = parseInt(container.getAttribute("data-pm-attempts") || "0", 10) + 1;
      container.setAttribute("data-pm-attempts", String(attempts));
      if (attempts >= 5) {
        container.setAttribute(PROCESSED, "1"); // give up after 5 tries
        log(`⏭ Gave up on container after ${attempts} extraction attempts`);
      }
      continue;
    }

    container.setAttribute(PROCESSED, "1");
    scannedNew++;
    extracted++;

    await processItem(data, MATCH_THRESHOLD);

    // Yield to main thread every BATCH_SIZE items
    batchIdx++;
    if (batchIdx % BATCH_SIZE === 0) {
      await yieldToMain();
    }
  }

  return { scannedNew, extracted };
}

// ============================================================
// SCAN ORCHESTRATOR — viewport-first strategy
// ============================================================

async function scan() {
  try {
    await loadSettings();
    if (!settings.enabled) { log("Disabled in settings"); return; }
    if (!isSiteEnabled()) { log("Site disabled"); return; }
  } catch (e) { logWarn("Settings load error:", e); return; }

  if (overlayCount() >= getMaxOverlays()) { log("Max overlays reached:", overlayCount()); return; }

  const MATCH_THRESHOLD = getMatchThreshold();
  const config = getSiteConfig();
  const host = location.hostname.replace("www.", "");
  const beforeOverlayCount = overlayCount();

  // Show scanning indicator on first scan
  if (isFirstScan) {
    showStatus("Scanning for prediction markets\u2026", "scanning", 0);
  }

  log(`Scanning ${host} | threshold: ${MATCH_THRESHOLD} | sensitivity: ${settings.sensitivity}`);

  if (!config) { log(`No site config for ${host} — skipping scan`); return; }

  if (config.containerSelector && config.extract) {
    let allContainers = document.querySelectorAll(config.containerSelector);
    if (!allContainers.length && config.containerFallbacks) {
      for (const fallback of config.containerFallbacks) {
        allContainers = document.querySelectorAll(fallback);
        if (allContainers.length) {
          log(`Primary selector failed, using fallback: ${fallback}`);
          break;
        }
      }
    }
    log(`Found ${allContainers.length} containers via "${config.containerSelector}"`);

    // Viewport-first: scan visible elements first, then off-screen
    const { visible, offscreen } = partitionByViewport(allContainers);
    log(`Viewport: ${visible.length} visible, ${offscreen.length} offscreen`);

    // Phase 1: visible containers (high priority)
    const visibleResult = await processBatch(visible, config, MATCH_THRESHOLD);

    // Phase 2: off-screen containers (lower priority, yield more often)
    let offscreenResult = { scannedNew: 0, extracted: 0 };
    if (overlayCount() < getMaxOverlays() && offscreen.length > 0) {
      await yieldToMain(); // breathe before off-screen batch
      offscreenResult = await processBatch(offscreen, config, MATCH_THRESHOLD);
    }

    const totalScanned = visibleResult.scannedNew + offscreenResult.scannedNew;
    const totalExtracted = visibleResult.extracted + offscreenResult.extracted;
    log(`Scan done: ${totalScanned} new containers, ${totalExtracted} extracted`);
  } else {
    // Fallback for unrecognized sites — scan headings via default config
    const headings = document.querySelectorAll("h1, h2, h3, [role='heading']");
    log(`Fallback: found ${headings.length} headings`);

    let batchIdx = 0;
    for (const h of headings) {
      if (overlayCount() >= getMaxOverlays()) break;
      if (h.hasAttribute(PROCESSED)) continue;
      h.setAttribute(PROCESSED, "1");

      const text = h.innerText?.trim();
      if (!text || isJunkText(text)) continue;

      const data = {
        text,
        author: "",
        engagement: 0,
        isQuote: false,
        hasLinks: false,
        polymarketSlug: null,
        anchorEl: h,
      };

      await processItem(data, MATCH_THRESHOLD);

      batchIdx++;
      if (batchIdx % BATCH_SIZE === 0) await yieldToMain();
    }
  }

  // Post-scan user feedback
  const matchesFound = overlayCount() - beforeOverlayCount;
  if (isFirstScan) {
    isFirstScan = false;
    if (matchesFound > 0) {
      showStatus(`${matchesFound} market${matchesFound > 1 ? "s" : ""} found`, "success", 4000);
    } else {
      // Check if API is having issues
      try {
        const health = await chrome.runtime.sendMessage({ type: "API_HEALTH" });
        if (health?.gamma?.poolSize === 0) {
          showStatus("Loading markets\u2026 will retry in 10s", "warning", 10000);
          isFirstScan = true;
          document.querySelectorAll(`[${PROCESSED}]`).forEach(el => el.removeAttribute(PROCESSED));
          scheduleScan("pool-retry", 10000);
        } else if (health?.gamma?.failures > 0) {
          showStatus("Polymarket API issues \u2014 retrying", "warning", 5000);
          scheduleScan("api-retry", 5000);
        } else {
          showStatus("No matching markets on this page", "info", 4000);
        }
      } catch {
        showStatus("No matching markets on this page", "info", 4000);
      }
    }
  } else if (matchesFound > 0) {
    // Subsequent scans: brief notification for new matches only
    showStatus(`+${matchesFound} new market${matchesFound > 1 ? "s" : ""}`, "success", 3000);
  }
  updateBadge();
}

// ============================================================
// TWEET COUNTER WIDGET — counts tweets on profile pages,
// shows Polymarket odds for tweet-count markets
// ============================================================

let tweetCounterWidget = null;
let tweetCounterInterval = null;
let tweetCounterData = null; // { username, markets, dateRange }

function getProfileUsername() {
  if (!location.hostname.replace("www.", "").includes("x.com")) return null;
  const match = location.pathname.match(/^\/([A-Za-z0-9_]+)\/?$/);
  if (!match) return null;
  const username = match[1].toLowerCase();
  // Exclude non-profile paths
  const reserved = ["home", "explore", "search", "notifications", "messages", "settings", "i", "compose", "lists", "bookmarks", "communities"];
  if (reserved.includes(username)) return null;
  return username;
}

async function initTweetCounter(retries = 3) {
  const username = getProfileUsername();
  if (!username) {
    removeTweetCounterWidget();
    return;
  }

  // Don't re-init if already tracking this user
  if (tweetCounterData?.username === username) return;

  try {
    const result = await chrome.runtime.sendMessage({
      type: "TWEET_COUNT_MARKETS",
      username,
    });

    if (!result?.found || !result.markets?.length) {
      log(`No tweet-count markets found for @${username}` + (retries > 0 ? `, retrying in 5s (${retries} left)...` : ""));
      if (retries > 0) {
        setTimeout(() => initTweetCounter(retries - 1), 5000);
      } else {
        removeTweetCounterWidget();
        tweetCounterData = null;
      }
      return;
    }

    log(`Found ${result.markets.length} tweet-count brackets for @${username}`);
    tweetCounterData = result;
    updateTweetCounter();

    // Update counter periodically
    if (tweetCounterInterval) clearInterval(tweetCounterInterval);
    tweetCounterInterval = setInterval(updateTweetCounter, 5000);
  } catch (e) {
    if (settings?.debugEnabled) console.warn("[OddsLens]", e);
    if (retries > 0) {
      setTimeout(() => initTweetCounter(retries - 1), 5000);
    }
  }
}

function countTweetsOnPage() {
  if (!tweetCounterData) return 0;
  const tweets = document.querySelectorAll('article[data-testid="tweet"]');
  let count = 0;

  for (const tweet of tweets) {
    // Check if this tweet is by the profile user (not retweets or replies from others)
    const authorEl = tweet.querySelector('[data-testid="User-Name"] a[role="link"][href^="/"]');
    const author = authorEl?.getAttribute("href")?.replace("/", "").toLowerCase() || "";
    if (author !== tweetCounterData.username) continue;

    // Check if tweet is within the market date range
    if (tweetCounterData.dateRange) {
      const timeEl = tweet.querySelector("time[datetime]");
      if (timeEl) {
        const tweetDate = new Date(timeEl.getAttribute("datetime"));
        if (tweetDate < tweetCounterData.dateRange.start || tweetDate > tweetCounterData.dateRange.end) continue;
      }
    }

    count++;
  }
  return count;
}

function findMatchingBracket(count) {
  if (!tweetCounterData?.markets) return null;
  for (const m of tweetCounterData.markets) {
    if (count >= m.bracketLow && count <= m.bracketHigh) return m;
  }
  return null;
}

function formatOdds(outcomePrices) {
  try {
    let yes;
    if (typeof outcomePrices === "string") {
      const parsed = JSON.parse(outcomePrices);
      yes = parseFloat(parsed[0]);
    } else if (typeof outcomePrices === "object" && outcomePrices !== null) {
      yes = outcomePrices.yes ?? parseFloat(outcomePrices[0]);
    }
    return `${(yes * 100).toFixed(0)}%`;
  } catch {
    return "\u2014";
  }
}

function updateTweetCounter() {
  if (!tweetCounterData) return;

  const count = countTweetsOnPage();
  const bracket = findMatchingBracket(count);
  const username = tweetCounterData.username;
  const displayName = username.charAt(0).toUpperCase() + username.slice(1);

  // Date range label
  const rangeLabel = tweetCounterData.dateRange
    ? `${tweetCounterData.dateRange.startLabel} \u2013 ${tweetCounterData.dateRange.endLabel}`
    : "this period";

  // Find current bracket and adjacent ones for context
  const markets = tweetCounterData.markets;
  const bracketIdx = bracket ? markets.indexOf(bracket) : -1;

  if (!tweetCounterWidget) {
    tweetCounterWidget = document.createElement("div");
    tweetCounterWidget.className = "pm-tweet-counter";
    document.body.appendChild(tweetCounterWidget);
  }

  // Build bracket bar visualization
  let bracketHtml = "";
  if (markets.length > 0) {
    // Show a few brackets around current position (or first 4 if no match)
    const center = bracketIdx >= 0 ? bracketIdx : 0;
    const start = Math.max(0, center - 1);
    const end = Math.min(markets.length, start + 4);
    const visible = markets.slice(start, end);

    bracketHtml = visible.map(m => {
      const odds = formatOdds(m.outcomePrices);
      const label = m.bracketHigh === Infinity ? `${m.bracketLow}+` : `${m.bracketLow}\u2013${m.bracketHigh}`;
      const isCurrent = m === bracket;
      return `<span class="pm-tc-bracket${isCurrent ? " pm-tc-active" : ""}" title="${escHtml(m.question)}">${label}: ${odds}</span>`;
    }).join("");
  }

  const slug = bracket?.groupSlug || bracket?.slug || markets[0]?.groupSlug || markets[0]?.slug || "";
  const marketUrl = `https://polymarket.com/event/${escHtml(slug)}`;

  tweetCounterWidget.innerHTML = `
    <div class="pm-tc-header">
      <svg viewBox="0 0 20 20" width="14" height="14" fill="none"><circle cx="10" cy="10" r="7" stroke="#818cf8" stroke-width="1.5"/><circle cx="10" cy="10" r="3" fill="#6366f1"/></svg>
      <span class="pm-tc-title">Tweet Counter</span>
      <span class="pm-tc-close" id="pmTcClose">&times;</span>
    </div>
    <div class="pm-tc-body">
      <div class="pm-tc-count-row">
        <span class="pm-tc-count">${count}</span>
        <span class="pm-tc-label">tweets by @${escHtml(displayName)}<br><span class="pm-tc-range">${rangeLabel}</span></span>
      </div>
      ${bracket ? `<div class="pm-tc-current">Current bracket: <strong>${bracket.bracketLow}\u2013${bracket.bracketHigh === Infinity ? "+" : bracket.bracketHigh}</strong> at <strong class="pm-tc-odds">${formatOdds(bracket.outcomePrices)}</strong></div>` : ""}
      <div class="pm-tc-brackets">${bracketHtml}</div>
      <a href="${marketUrl}" target="_blank" rel="noopener" class="pm-tc-link">View on Polymarket \u2192</a>
    </div>
    <div class="pm-tc-note">Count is based on visible tweets on page. Scroll for more.</div>
  `;

  // Close button handler
  tweetCounterWidget.querySelector("#pmTcClose")?.addEventListener("click", () => {
    removeTweetCounterWidget();
    tweetCounterData = null;
    if (tweetCounterInterval) clearInterval(tweetCounterInterval);
  });
}

function removeTweetCounterWidget() {
  if (tweetCounterWidget) {
    tweetCounterWidget.remove();
    tweetCounterWidget = null;
  }
}

// Detect page navigation on X.com (SPA — URL changes without full reload)
let lastPathname = location.pathname;
function checkNavigationChange() {
  if (location.pathname !== lastPathname) {
    lastPathname = location.pathname;
    // SPA route change: fresh feed, fresh overlays. Clear the dedupe set so
    // markets we showed on the previous page can appear again if they match
    // tweets here. Overlay DOM nodes are garbage-collected with the old view.
    shownMarkets.clear();
    isFirstScan = true;
    initTweetCounter();
    updateNavPill();
  }
}

log("OddsLens content script loaded on", location.hostname);

// Initial scan
scheduleScan("initial");
checkLLMStatus();
checkEmbeddingStatus();
restartIntervalScheduler();

// Init tweet counter on X.com profile pages
if (location.hostname.replace("www.", "").includes("x.com")) {
  initTweetCounter();
  // X.com is a SPA — watch for navigation
  setInterval(checkNavigationChange, 1000);
}

// Scan on scroll — debounced
window.addEventListener("scroll", () => {
  scheduleScan("scroll", settings.scrollDebounceMs || 800);
}, { passive: true });

// MutationObserver — only react to element insertions, not text/attr changes
const observer = new MutationObserver((mutations) => {
  let hasRelevantChanges = false;
  for (const m of mutations) {
    if (m.type !== "childList" || m.addedNodes.length === 0) continue;
    for (const node of m.addedNodes) {
      // Only trigger if an element node was added (not text nodes, comments)
      if (node.nodeType === Node.ELEMENT_NODE) {
        hasRelevantChanges = true;
        break;
      }
    }
    if (hasRelevantChanges) break;
  }
  if (hasRelevantChanges) {
    scheduleScan("mutation", settings.mutationDebounceMs || 500);
  }
});
observer.observe(document.body, { childList: true, subtree: true });

// ============================================================
// KEYBOARD SHORTCUTS
// ============================================================

let focusedCardIdx = -1;

function getAllCards() {
  return Array.from(document.querySelectorAll(".pm-card:not(.pm-card-closing)"));
}

function setCardFocus(idx) {
  const cards = getAllCards();
  // Remove previous focus
  cards.forEach((c) => c.classList.remove("pm-card-focused"));
  if (idx < 0 || idx >= cards.length) { focusedCardIdx = -1; return; }
  focusedCardIdx = idx;
  cards[idx].classList.add("pm-card-focused");
  cards[idx].scrollIntoView({ behavior: "smooth", block: "center" });
}

document.addEventListener("keydown", (e) => {
  // Skip when typing in inputs
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || e.target.isContentEditable) return;

  const cards = getAllCards();

  if (e.key === "Escape") {
    // Close all overlays
    cards.forEach((c) => {
      c.classList.add("pm-card-closing");
      setTimeout(() => c.remove(), 200);
    });
    focusedCardIdx = -1;
    return;
  }

  if (e.key === "j" || e.key === "ArrowDown") {
    e.preventDefault();
    if (!cards.length) return;
    setCardFocus(Math.min(focusedCardIdx + 1, cards.length - 1));
    return;
  }

  if (e.key === "k" || e.key === "ArrowUp") {
    e.preventDefault();
    if (!cards.length) return;
    setCardFocus(Math.max(focusedCardIdx - 1, 0));
    return;
  }

  // Tab switching within focused card
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && focusedCardIdx >= 0) {
    const card = cards[focusedCardIdx];
    if (!card) return;
    const tabs = Array.from(card.querySelectorAll(".pm-tab"));
    if (!tabs.length) return;
    e.preventDefault();
    const activeIdx = tabs.findIndex((t) => t.classList.contains("pm-tab-active"));
    const next = e.key === "ArrowRight"
      ? Math.min(activeIdx + 1, tabs.length - 1)
      : Math.max(activeIdx - 1, 0);
    if (next !== activeIdx) tabs[next].click();
    return;
  }

  if (e.key === "Enter" && focusedCardIdx >= 0) {
    const card = cards[focusedCardIdx];
    if (!card) return;
    const link = card.querySelector(".pm-question");
    if (link) {
      e.preventDefault();
      window.open(link.href, "_blank", "noopener");
    }
  }
});
