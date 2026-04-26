// polymarket-api.js — Read-only client for balances + positions + user activity.
//
// Public endpoints (no auth required):
//   • Positions:  https://data-api.polymarket.com/positions?user={addr}
//   • Activity:   https://data-api.polymarket.com/activity?user={addr}
// USDC balance on Polygon is fetched via public RPC (eth_call to USDC contract).

const DATA_API = "https://data-api.polymarket.com";
const POLYGON_RPC = "https://polygon-rpc.com";
const USDC_CONTRACT = "0x2791bca1f2de4661ed88a30c99a7a9449aa84174"; // USDC on Polygon (bridged)
const BALANCE_OF_SELECTOR = "0x70a08231"; // keccak256("balanceOf(address)")[0:4]

const FETCH_TIMEOUT_MS = 8000;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} timeout`)), ms)),
  ]);
}

/**
 * Fetch USDC balance (in dollars, float) for an address.
 * Returns null on error — caller decides fallback.
 */
export async function fetchUsdcBalance(address) {
  if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) return null;

  // eth_call to USDC.balanceOf(address)
  const paddedAddr = address.toLowerCase().replace(/^0x/, "").padStart(64, "0");
  const data = BALANCE_OF_SELECTOR + paddedAddr;

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_call",
    params: [{ to: USDC_CONTRACT, data }, "latest"],
  });

  try {
    const res = await withTimeout(
      fetch(POLYGON_RPC, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      }),
      FETCH_TIMEOUT_MS,
      "USDC balance"
    );
    if (!res.ok) return null;
    const json = await res.json();
    const hex = json?.result;
    if (!hex || typeof hex !== "string") return null;
    // USDC has 6 decimals
    const raw = BigInt(hex);
    return Number(raw) / 1e6;
  } catch {
    return null;
  }
}

/**
 * Fetch MATIC balance (for gas). Returns in native units (float).
 */
export async function fetchMaticBalance(address) {
  if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) return null;

  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "eth_getBalance",
    params: [address, "latest"],
  });

  try {
    const res = await withTimeout(
      fetch(POLYGON_RPC, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      }),
      FETCH_TIMEOUT_MS,
      "MATIC balance"
    );
    if (!res.ok) return null;
    const json = await res.json();
    const hex = json?.result;
    if (!hex) return null;
    const raw = BigInt(hex);
    return Number(raw) / 1e18;
  } catch {
    return null;
  }
}

/**
 * Fetch open positions for an address from Polymarket.
 * Returns [] on error.
 */
export async function fetchPositions(address) {
  if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) return [];

  try {
    const res = await withTimeout(
      fetch(`${DATA_API}/positions?user=${address.toLowerCase()}&sizeThreshold=0.01`),
      FETCH_TIMEOUT_MS,
      "positions"
    );
    if (!res.ok) return [];
    const json = await res.json();
    if (!Array.isArray(json)) return [];

    return json.map(normalizePosition).filter(Boolean);
  } catch {
    return [];
  }
}

function normalizePosition(raw) {
  if (!raw || typeof raw !== "object") return null;

  // Polymarket data API format varies — defensive picks
  const outcome = String(raw.outcome || raw.outcomeName || "").toLowerCase();
  const side = outcome === "yes" || outcome === "true" || outcome === "1" ? "yes"
             : outcome === "no" || outcome === "false" || outcome === "0" ? "no"
             : "yes";

  const shares = Number(raw.size || raw.shares || raw.balance || 0);
  const avgPrice = Number(raw.avgPrice || raw.entryPrice || 0);  // 0..1
  const mark = Number(raw.curPrice || raw.markPrice || raw.currentValue / (shares || 1) || 0);
  const value = Number(raw.currentValue || raw.value || (shares * mark) || 0);

  const entrySize = shares * avgPrice;

  return {
    id: String(raw.conditionId || raw.marketId || raw.id || ""),
    side,
    q: String(raw.title || raw.question || raw.market || "").slice(0, 200),
    shares,
    entry: avgPrice * 100,  // ¢
    mark: mark * 100,        // ¢
    size: entrySize,         // $ invested
    value,                   // $ current
    url: String(raw.url || raw.marketUrl || ""),
    conditionId: raw.conditionId,
    tokenId: raw.asset || raw.tokenId,
  };
}

/**
 * Fetch user activity (trades, redemptions) for address. Limit to last 100.
 */
export async function fetchActivity(address, limit = 100) {
  if (!address || !/^0x[0-9a-f]{40}$/i.test(address)) return [];

  try {
    const res = await withTimeout(
      fetch(`${DATA_API}/activity?user=${address.toLowerCase()}&limit=${limit}`),
      FETCH_TIMEOUT_MS,
      "activity"
    );
    if (!res.ok) return [];
    const json = await res.json();
    return Array.isArray(json) ? json : [];
  } catch {
    return [];
  }
}

/**
 * Build a sparkline series from current total value + historical snapshots.
 * Stores up to 48 snapshots (4h of data at 5-min intervals).
 */
const SPARK_MAX_POINTS = 48;

export function pushSparkSnapshot(spark, totalValue, now = Date.now()) {
  const prev = Array.isArray(spark) ? spark : [];
  const last = prev[prev.length - 1];
  // Only record if last snapshot > 4 min ago (debounce)
  if (last && now - last.ts < 4 * 60 * 1000) {
    // Update the last point's value instead
    prev[prev.length - 1] = { ts: now, v: totalValue };
    return prev;
  }
  const next = [...prev, { ts: now, v: totalValue }];
  if (next.length > SPARK_MAX_POINTS) next.shift();
  return next;
}

export function sparkToPoints(spark) {
  if (!Array.isArray(spark) || spark.length === 0) return [];
  return spark.map((s) => s.v);
}

export const _internal = { normalizePosition };
