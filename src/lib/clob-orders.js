// clob-orders.js — CLOB v2 order builder, signer, post & cancel.
//
// Wire format and EIP-712 struct verified against:
//   https://github.com/Polymarket/clob-client-v2  (TS reference)
//   https://github.com/Polymarket/py-clob-client-v2 (Py — authoritative for wire JSON)
//   https://github.com/Polymarket/ctf-exchange-v2  (on-chain Order struct + typehash)

import { signTypedData } from "./eip712.js";
import { POLYGON_CHAIN_ID, l2Headers } from "./clob-auth.js";

// V2 Exchange contracts on Polygon (chainId=137).
export const V2_EXCHANGE_STANDARD = "0xE111180000d2663C0091e4f400237545B87B996B";
export const V2_EXCHANGE_NEG_RISK = "0xe2222d279d744050d28e00520010520000310F59";

const ZERO_BYTES32 = "0x" + "00".repeat(32);

// EIP-712 Order types (exact field order — must match on-chain ORDER_TYPEHASH).
const ORDER_TYPES = {
  Order: [
    { name: "salt",          type: "uint256" },
    { name: "maker",         type: "address" },
    { name: "signer",        type: "address" },
    { name: "tokenId",       type: "uint256" },
    { name: "makerAmount",   type: "uint256" },
    { name: "takerAmount",   type: "uint256" },
    { name: "side",          type: "uint8"   },
    { name: "signatureType", type: "uint8"   },
    { name: "timestamp",     type: "uint256" },
    { name: "metadata",      type: "bytes32" },
    { name: "builder",       type: "bytes32" },
  ],
};

export function exchangeDomain(verifyingContract) {
  return {
    name: "Polymarket CTF Exchange",
    version: "2",
    chainId: POLYGON_CHAIN_ID,
    verifyingContract,
  };
}

// Rounding decimal config keyed by tickSize. Per clob-client-v2 roundingConfig.
// price/size/amount are decimal precision before scaling to 6-decimal raw units.
export function roundingForTick(tickSize) {
  const t = String(tickSize);
  if (t === "0.1")    return { price: 1, size: 2, amount: 3 };
  if (t === "0.01")   return { price: 2, size: 2, amount: 4 };
  if (t === "0.001")  return { price: 3, size: 2, amount: 5 };
  if (t === "0.0001") return { price: 4, size: 2, amount: 6 };
  // Default to "0.01" if unknown
  return { price: 2, size: 2, amount: 4 };
}

function roundDown(n, decimals) {
  const f = Math.pow(10, decimals);
  return Math.floor(n * f) / f;
}

function roundUp(n, decimals) {
  const f = Math.pow(10, decimals);
  return Math.ceil(n * f) / f;
}

// Banker's rounding (half-to-even) — matches clob-client-v2 roundHalfEven.
function roundHalfEven(n, decimals) {
  const f = Math.pow(10, decimals);
  const x = n * f;
  const floor = Math.floor(x);
  const diff = x - floor;
  let rounded;
  if (diff > 0.5) rounded = floor + 1;
  else if (diff < 0.5) rounded = floor;
  else rounded = floor % 2 === 0 ? floor : floor + 1; // half → even
  return rounded / f;
}

// 6-decimal raw units. Both pUSD and CTF outcome tokens are 6-decimal on Polygon.
const COLLATERAL_DECIMALS = 6;

function toRawUnits(value, decimals = COLLATERAL_DECIMALS) {
  // Avoid float drift on the multiply — use string-based scaling.
  const s = value.toFixed(decimals);
  const [whole, frac = ""] = s.split(".");
  const padded = (frac + "0".repeat(decimals)).slice(0, decimals);
  // Strip leading zeros, keep "0" if zero.
  const out = (BigInt(whole) * (10n ** BigInt(decimals)) + BigInt(padded || "0")).toString();
  return out;
}

// Compute makerAmount and takerAmount given (price, size, side, tickSize).
// Mirrors clob-client-v2 buildOrderCreationArgs / getOrderRawAmounts.
//   BUY:  taker = roundDown(size, 2);  maker = roundDown(taker * price, amount).
//   SELL: maker = roundDown(size, 2);  taker = roundDown(maker * price, amount).
// Returns 6-decimal-raw uint strings.
export function computeAmounts({ price, size, side, tickSize }) {
  const r = roundingForTick(tickSize);
  const p = roundHalfEven(Number(price), r.price);
  let makerHuman, takerHuman;
  if (side === "BUY") {
    takerHuman = roundDown(Number(size), r.size);
    const raw = roundUp(takerHuman * p, r.amount + 4);
    makerHuman = roundDown(raw, r.amount);
  } else if (side === "SELL") {
    makerHuman = roundDown(Number(size), r.size);
    const raw = roundUp(makerHuman * p, r.amount + 4);
    takerHuman = roundDown(raw, r.amount);
  } else {
    throw new Error(`Unknown side: ${side}`);
  }
  return {
    makerAmount: toRawUnits(makerHuman),
    takerAmount: toRawUnits(takerHuman),
    rawPrice: p,
    rawMakerHuman: makerHuman,
    rawTakerHuman: takerHuman,
  };
}

// Random uint with ~53 bits of entropy. Server parses salt as a JS number,
// so we keep it within Number.MAX_SAFE_INTEGER.
function randomSalt() {
  return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString();
}

// Builds the unsigned Order object (struct fields). Returns the value to sign
// (uint values as BigInt for hashing) AND the on-wire JSON object.
//
// signer must equal maker for signatureType=0 (EOA). Caller passes the EOA address.
export function buildOrder({
  tokenId, makerAmount, takerAmount, side,
  signer, builderCode = ZERO_BYTES32,
  signatureType = 0, // 0 = EOA
}) {
  const sideUint = side === "BUY" ? 0 : side === "SELL" ? 1 : Number(side);
  const salt = randomSalt();
  const timestamp = Date.now().toString(); // ms — signed timestamp is ms per V2 SDK
  const metadata = ZERO_BYTES32;
  const builder = builderCode || ZERO_BYTES32;

  // Value used for EIP-712 hashing (BigInt-coercible).
  const typedValue = {
    salt: BigInt(salt),
    maker: signer.toLowerCase(),
    signer: signer.toLowerCase(),
    tokenId: BigInt(tokenId),
    makerAmount: BigInt(makerAmount),
    takerAmount: BigInt(takerAmount),
    side: BigInt(sideUint),
    signatureType: BigInt(signatureType),
    timestamp: BigInt(timestamp),
    metadata,
    builder,
  };

  return { salt, sideUint, timestamp, metadata, builder, typedValue };
}

// Sign an order against the v2 exchange domain (standard or neg-risk).
// Returns the wire JSON object (with stringified amounts and "BUY"/"SELL" side).
export async function signOrderV2({
  pkBytes, signer, tokenId, makerAmount, takerAmount, side,
  builderCode = ZERO_BYTES32, signatureType = 0, negRisk = false,
}) {
  const verifyingContract = negRisk ? V2_EXCHANGE_NEG_RISK : V2_EXCHANGE_STANDARD;
  const domain = exchangeDomain(verifyingContract);

  const built = buildOrder({
    tokenId, makerAmount, takerAmount, side,
    signer, builderCode, signatureType,
  });

  const signature = await signTypedData(pkBytes, domain, "Order", ORDER_TYPES, built.typedValue);

  // Wire format: side as "BUY"/"SELL" string, salt as integer (number, not string),
  // amounts/tokenId/timestamp as decimal strings, signature as 0x hex.
  return {
    salt: parseInt(built.salt, 10),
    maker: signer.toLowerCase(),
    signer: signer.toLowerCase(),
    tokenId: String(tokenId),
    makerAmount: String(makerAmount),
    takerAmount: String(takerAmount),
    side, // "BUY" | "SELL"
    signatureType,
    timestamp: built.timestamp,         // ms string
    expiration: "0",                    // off-chain only; "0" = no expiration
    metadata: built.metadata,
    builder: built.builder,
    signature,
  };
}

// POST /order — submit a signed order. orderType = "GTC" | "GTD" | "FOK" | "FAK".
// owner must be the api_key value (the L2 POLY_API_KEY). deferExec defaults false.
// Returns the parsed JSON response or throws on HTTP error.
export async function postOrder({
  host, address, pkBytes, creds, signedOrder, orderType = "FOK", deferExec = false,
  fetchImpl = fetch,
}) {
  const path = "/order";
  const bodyObj = { order: signedOrder, owner: creds.apiKey, orderType, deferExec };
  const body = JSON.stringify(bodyObj);
  const headers = l2Headers({ creds, address, method: "POST", path, body });
  const res = await fetchImpl(`${host}${path}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body,
  });
  const txt = await res.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch {}
  if (!res.ok) {
    throw new Error(`POST /order ${res.status}: ${(json && (json.errorMsg || json.error)) || txt.slice(0, 200)}`);
  }
  return json;
}

// DELETE /order — cancel a single resting order. body: {"orderID": "0x..."}.
export async function cancelOrder({ host, address, creds, orderId, fetchImpl = fetch }) {
  const path = "/order";
  const body = JSON.stringify({ orderID: orderId });
  const headers = l2Headers({ creds, address, method: "DELETE", path, body });
  const res = await fetchImpl(`${host}${path}`, {
    method: "DELETE",
    headers: { ...headers, "Content-Type": "application/json" },
    body,
  });
  const txt = await res.text();
  let json = null;
  try { json = txt ? JSON.parse(txt) : null; } catch {}
  if (!res.ok) {
    throw new Error(`DELETE /order ${res.status}: ${(json && (json.errorMsg || json.error)) || txt.slice(0, 200)}`);
  }
  return json;
}

// GET /clob-markets/{conditionId} — fetches tick size, neg_risk, fee config.
// Returns { tickSize, negRisk, feeRate, feeExponent, takerOnly, tokens } or null.
export async function getMarketInfo({ host, conditionId, fetchImpl = fetch }) {
  if (!conditionId) return null;
  try {
    const res = await fetchImpl(`${host}/clob-markets/${conditionId}`);
    if (!res.ok) return null;
    const m = await res.json();
    if (!m || typeof m !== "object") return null;
    const tickSize = String(m.mts ?? m.minimum_tick_size ?? "0.01");
    const negRisk = Boolean(m.nr ?? m.neg_risk ?? false);
    const fd = m.fd || {};
    return {
      tickSize,
      negRisk,
      feeRate: fd.r,
      feeExponent: fd.e,
      takerOnly: fd.to,
      tokens: m.t,
      raw: m,
    };
  } catch {
    return null;
  }
}

// Fallback: derive tickSize+negRisk from /book response (always available).
export async function getMarketInfoFromBook({ host, tokenId, fetchImpl = fetch }) {
  try {
    const res = await fetchImpl(`${host}/book?token_id=${tokenId}`);
    if (!res.ok) return null;
    const b = await res.json();
    if (!b || typeof b !== "object") return null;
    return {
      tickSize: String(b.tick_size ?? "0.01"),
      negRisk: Boolean(b.neg_risk ?? false),
      minOrderSize: String(b.min_order_size ?? "5"),
      lastTradePrice: b.last_trade_price,
      raw: b,
    };
  } catch {
    return null;
  }
}
