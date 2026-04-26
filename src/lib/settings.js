// settings.js — Shared runtime settings for popup/content/background
// Converted from IIFE/globalThis pattern to ES module with named exports
// Replaces both settings.js (IIFE at root) and lib/runtime-settings.js

export const DEFAULT_SETTINGS = {
  settingsVersion: 1,
  enabled: true,
  scanMode: "verified",
  sensitivity: 3,
  verifiedAccounts: [
    "Reuters", "AP", "Bloomberg", "WSJ", "BBCWorld", "BBCBreaking",
    "CNN", "CNNBreaking", "nytimes", "washingtonpost", "guardian",
    "WhiteHouse", "POTUS", "elonmusk", "Polymarket", "unusual_whales",
    "zaborona", "nexaborona", "disclosetv", "BNONews", "spectatorindex",
    "business", "Forbes", "CNBC", "FoxNews", "ABC", "CBSNews",
  ],
  customAccounts: [],
  // Only X.com / Twitter.com — content_scripts.matches in manifest is
  // restricted to these hosts. Adding entries here would be no-ops.
  sites: {
    "x.com": true,
    "twitter.com": true,
  },
  llmEnabled: false,
  llmApiKey: "",
  llmModel: "gpt-5-mini",
  llmBaseUrl: "",
  llmCustomModel: "",
  llmMinConfidence: 0.3,
  llmRerankEnabled: true,
  llmForX: true,
  embeddingsEnabled: true,
  embeddingProvider: "local", // "local" | "openai"
  embeddingModel: "text-embedding-3-small",
  embeddingDimensions: 256,
  scanIntervalMs: 3000,
  scrollDebounceMs: 800,
  mutationDebounceMs: 500,
  maxOverlays: 15,
  minQueryLen: 15,
  minSignificantWords: 3,
  cacheTtlMs: 60_000,
  negCacheTtlMs: 300_000,
  poolTtlMs: 300_000,
  compactMode: false,
  debugEnabled: false,
  evalMode: false,
  matchCount: 0,
  scannedCount: 0,
  matchCountDaily: 0,
  scannedCountDaily: 0,
  lastCounterDate: "",

  // v0.7: trading mode + wallet + activity
  tradingMode: false,
  walletEncrypted: null,      // { blob, salt, iv, version, kdf, iterations, createdAt } or null
  walletAddr: "",
  positions: [],              // [{ id, side, q, shares, entry, mark, size, value, url, ... }]
  pnlSpark: [],               // [{ ts, v }]
  balUsdc: 0,
  balMatic: 0,
  recentMatches: [],          // [{ id, q, yes, url, handle, tweetUrl, ts }]
  hotFeed: [],                // [{ id, q, yes, url, hot }]
  matchCounts: {},            // { [id]: { count, firstTs, lastTs, q, url, yes } }
  quickTradeDefaultAmount: 25,
  quickTradeMaxPerClick: 100,
  quickTradeDailyMax: 500,
  quickTradeSlippage: 0.02,
  walletAutoLockMin: 15,
  perfPreset: "balanced",
};

function clampInt(v, min, max, fallback) {
  const n = Number.parseInt(v, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function toBool(v, fallback) {
  if (typeof v === "boolean") return v;
  return fallback;
}

function normalizeStringList(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const item of v) {
    const clean = String(item || "").trim().replace(/^@/, "");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function getTodayDateKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function sanitizeSettings(input) {
  const src = input || {};
  const settings = {
    ...DEFAULT_SETTINGS,
    ...src,
  };

  settings.settingsVersion = DEFAULT_SETTINGS.settingsVersion;
  settings.enabled = toBool(src.enabled, DEFAULT_SETTINGS.enabled);
  settings.scanMode = ["verified", "all", "custom"].includes(src.scanMode) ? src.scanMode : DEFAULT_SETTINGS.scanMode;
  settings.sensitivity = clampInt(src.sensitivity, 1, 5, DEFAULT_SETTINGS.sensitivity);
  settings.verifiedAccounts = normalizeStringList(src.verifiedAccounts?.length ? src.verifiedAccounts : DEFAULT_SETTINGS.verifiedAccounts);
  settings.customAccounts = normalizeStringList(src.customAccounts);

  const defaultSites = DEFAULT_SETTINGS.sites;
  const siteSrc = src.sites && typeof src.sites === "object" ? src.sites : {};
  settings.sites = { ...defaultSites };
  for (const key of Object.keys(siteSrc)) {
    settings.sites[key] = toBool(siteSrc[key], true);
  }

  settings.llmEnabled = toBool(src.llmEnabled, DEFAULT_SETTINGS.llmEnabled);
  settings.llmApiKey = String(src.llmApiKey || "");
  settings.llmModel = String(src.llmModel || DEFAULT_SETTINGS.llmModel);
  settings.llmBaseUrl = String(src.llmBaseUrl || "");
  settings.llmCustomModel = String(src.llmCustomModel || "");
  settings.llmMinConfidence = clampNum(src.llmMinConfidence, 0.05, 0.95, DEFAULT_SETTINGS.llmMinConfidence);
  settings.llmRerankEnabled = toBool(src.llmRerankEnabled, DEFAULT_SETTINGS.llmRerankEnabled);
  settings.llmForX = toBool(src.llmForX, DEFAULT_SETTINGS.llmForX);
  settings.embeddingsEnabled = toBool(src.embeddingsEnabled, DEFAULT_SETTINGS.embeddingsEnabled);
  settings.embeddingProvider = ["local", "openai"].includes(src.embeddingProvider)
    ? src.embeddingProvider : DEFAULT_SETTINGS.embeddingProvider;
  settings.embeddingModel = String(src.embeddingModel || DEFAULT_SETTINGS.embeddingModel);
  settings.embeddingDimensions = [256, 512, 1536].includes(Number(src.embeddingDimensions))
    ? Number(src.embeddingDimensions) : DEFAULT_SETTINGS.embeddingDimensions;

  settings.scanIntervalMs = clampInt(src.scanIntervalMs, 800, 20_000, DEFAULT_SETTINGS.scanIntervalMs);
  settings.scrollDebounceMs = clampInt(src.scrollDebounceMs, 150, 5_000, DEFAULT_SETTINGS.scrollDebounceMs);
  settings.mutationDebounceMs = clampInt(src.mutationDebounceMs, 150, 5_000, DEFAULT_SETTINGS.mutationDebounceMs);
  settings.maxOverlays = clampInt(src.maxOverlays, 3, 40, DEFAULT_SETTINGS.maxOverlays);
  settings.minQueryLen = clampInt(src.minQueryLen, 6, 80, DEFAULT_SETTINGS.minQueryLen);
  settings.minSignificantWords = clampInt(src.minSignificantWords, 2, 10, DEFAULT_SETTINGS.minSignificantWords);
  settings.cacheTtlMs = clampInt(src.cacheTtlMs, 5_000, 600_000, DEFAULT_SETTINGS.cacheTtlMs);
  settings.negCacheTtlMs = clampInt(src.negCacheTtlMs, 20_000, 1_200_000, DEFAULT_SETTINGS.negCacheTtlMs);
  settings.poolTtlMs = clampInt(src.poolTtlMs, 10_000, 1_200_000, DEFAULT_SETTINGS.poolTtlMs);
  settings.compactMode = toBool(src.compactMode, DEFAULT_SETTINGS.compactMode);
  settings.debugEnabled = toBool(src.debugEnabled, DEFAULT_SETTINGS.debugEnabled);
  settings.evalMode = toBool(src.evalMode, DEFAULT_SETTINGS.evalMode);

  settings.matchCount = clampInt(src.matchCount, 0, 10_000_000, DEFAULT_SETTINGS.matchCount);
  settings.scannedCount = clampInt(src.scannedCount, 0, 10_000_000, DEFAULT_SETTINGS.scannedCount);
  settings.matchCountDaily = clampInt(src.matchCountDaily, 0, 10_000_000, DEFAULT_SETTINGS.matchCountDaily);
  settings.scannedCountDaily = clampInt(src.scannedCountDaily, 0, 10_000_000, DEFAULT_SETTINGS.scannedCountDaily);
  settings.lastCounterDate = String(src.lastCounterDate || "");

  // v0.7 fields
  settings.tradingMode = toBool(src.tradingMode, DEFAULT_SETTINGS.tradingMode);
  settings.walletEncrypted = (src.walletEncrypted && typeof src.walletEncrypted === "object")
    ? src.walletEncrypted
    : null;
  settings.walletAddr = String(src.walletAddr || "");
  settings.positions = Array.isArray(src.positions) ? src.positions : [];
  settings.pnlSpark = Array.isArray(src.pnlSpark) ? src.pnlSpark : [];
  settings.balUsdc = clampNum(src.balUsdc, 0, 1e12, 0);
  settings.balMatic = clampNum(src.balMatic, 0, 1e12, 0);
  settings.recentMatches = Array.isArray(src.recentMatches) ? src.recentMatches.slice(0, 20) : [];
  settings.hotFeed = Array.isArray(src.hotFeed) ? src.hotFeed.slice(0, 5) : [];
  settings.matchCounts = (src.matchCounts && typeof src.matchCounts === "object" && !Array.isArray(src.matchCounts))
    ? src.matchCounts
    : {};
  settings.quickTradeDefaultAmount = clampNum(src.quickTradeDefaultAmount, 1, 500, DEFAULT_SETTINGS.quickTradeDefaultAmount);
  settings.quickTradeMaxPerClick = clampNum(src.quickTradeMaxPerClick, 10, 10_000, DEFAULT_SETTINGS.quickTradeMaxPerClick);
  settings.quickTradeDailyMax = clampNum(src.quickTradeDailyMax, 10, 100_000, DEFAULT_SETTINGS.quickTradeDailyMax);
  settings.quickTradeSlippage = clampNum(src.quickTradeSlippage, 0.001, 0.2, DEFAULT_SETTINGS.quickTradeSlippage);
  settings.walletAutoLockMin = clampInt(src.walletAutoLockMin, 1, 240, DEFAULT_SETTINGS.walletAutoLockMin);
  settings.perfPreset = ["battery", "balanced", "aggressive"].includes(src.perfPreset)
    ? src.perfPreset : DEFAULT_SETTINGS.perfPreset;

  return settings;
}

export function normalizeDailyCounters(settings) {
  const out = sanitizeSettings(settings);
  const today = getTodayDateKey();
  if (out.lastCounterDate !== today) {
    out.matchCountDaily = 0;
    out.scannedCountDaily = 0;
    out.lastCounterDate = today;
  }
  return out;
}
