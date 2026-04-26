// activity.js — Rolling activity log (recent matches + hot feed per user)
//
// Storage shape:
//   recentMatches: [ { id, q, yes, url, handle, tweetUrl, ts }, ... ]  // last 20
//   hotFeed:       [ { id, q, yes, url, count, lastTs }, ... ]          // top by 24h freq
//
// Dedup: same (market-id, handle) pair within 5 minutes is ignored to avoid
// spam when user scrolls past the same tweet multiple times.

const RECENT_LIMIT = 20;
const HOT_LIMIT = 5;
const DEDUP_WINDOW_MS = 5 * 60 * 1000;       // 5 min
const HOT_WINDOW_MS = 24 * 60 * 60 * 1000;   // 24h rolling
const COUNTS_MAX_ENTRIES = 500;              // cap memory

/**
 * Record a new match. Returns updated { recentMatches, hotFeed, matchCountDaily } for storage.
 *
 * @param {object} match   { id, q, yes, url, handle, tweetUrl }
 * @param {object} state   current { recentMatches, hotFeed, matchCounts, matchCountDaily }
 * @param {number} now     Date.now() — passable for testing
 */
export function recordMatch(match, state, now = Date.now()) {
  if (!match) return state;
  // Fall back to slug / conditionId / groupSlug when top-level id is missing,
  // so the feed keeps recording even for markets with unusual shapes.
  if (!match.id) {
    const fallbackId = match.slug || match.conditionId || match.groupSlug;
    if (fallbackId) match = { ...match, id: fallbackId };
    else return state;
  }

  const recent = Array.isArray(state.recentMatches) ? [...state.recentMatches] : [];
  const counts = isPlainObject(state.matchCounts) ? { ...state.matchCounts } : {};
  const dailyCount = Number(state.matchCountDaily) || 0;

  // Dedup: if same (id, handle) in last DEDUP_WINDOW — skip
  const dedupKey = `${match.id}|${match.handle || "_"}`;
  const existing = recent.find((r) => `${r.id}|${r.handle || "_"}` === dedupKey);
  if (existing && now - existing.ts < DEDUP_WINDOW_MS) {
    return state; // no-op
  }

  const entry = {
    id: String(match.id),
    q: String(match.q || "").slice(0, 200),
    yes: clampPct(match.yes),
    url: String(match.url || "https://polymarket.com"),
    handle: String(match.handle || ""),
    tweetUrl: String(match.tweetUrl || ""),
    ts: now,
  };

  // Prepend, cap to RECENT_LIMIT
  recent.unshift(entry);
  if (recent.length > RECENT_LIMIT) recent.length = RECENT_LIMIT;

  // Hot feed: increment 24h-rolling count for this market-id
  const prior = counts[entry.id];
  if (prior && now - prior.firstTs > HOT_WINDOW_MS) {
    // Reset window for this id
    counts[entry.id] = { count: 1, firstTs: now, lastTs: now, q: entry.q, url: entry.url, yes: entry.yes };
  } else {
    counts[entry.id] = {
      count: (prior?.count || 0) + 1,
      firstTs: prior?.firstTs || now,
      lastTs: now,
      q: entry.q,
      url: entry.url,
      yes: entry.yes,
    };
  }

  // Prune counts map — drop entries older than 24h (no hits in window)
  for (const key of Object.keys(counts)) {
    if (now - counts[key].lastTs > HOT_WINDOW_MS) delete counts[key];
  }
  // Cap memory
  if (Object.keys(counts).length > COUNTS_MAX_ENTRIES) {
    const sorted = Object.entries(counts).sort((a, b) => b[1].lastTs - a[1].lastTs);
    const trimmed = {};
    for (const [k, v] of sorted.slice(0, COUNTS_MAX_ENTRIES)) trimmed[k] = v;
    for (const k of Object.keys(counts)) if (!(k in trimmed)) delete counts[k];
  }

  // Rank hot feed: count × recency-boost
  const hotEntries = Object.entries(counts)
    .map(([id, c]) => ({
      id,
      q: c.q,
      url: c.url,
      yes: c.yes,
      count: c.count,
      lastTs: c.lastTs,
      score: c.count + (now - c.lastTs < 60 * 60 * 1000 ? 0.5 : 0),
    }))
    .sort((a, b) => b.score - a.score || b.lastTs - a.lastTs)
    .slice(0, HOT_LIMIT)
    .map((e) => ({
      id: e.id,
      q: e.q,
      yes: e.yes,
      url: e.url,
      hot: e.count >= 3,
    }));

  return {
    recentMatches: recent,
    hotFeed: hotEntries,
    matchCounts: counts,
    matchCountDaily: dailyCount + 1,
  };
}

/**
 * Clear log. Returns empty state partial.
 */
export function clearActivity() {
  return {
    recentMatches: [],
    hotFeed: [],
    matchCounts: {},
  };
}

function clampPct(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 50;
  return Math.max(0, Math.min(100, n));
}

function isPlainObject(x) {
  return x != null && typeof x === "object" && !Array.isArray(x);
}
