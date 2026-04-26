// clob-auth.js — Polymarket CLOB v2 L1 (EIP-712) and L2 (HMAC) authentication.
//
// L1: Sign a `ClobAuth` typed-data message → POST /auth/api-key (create) or
//     GET /auth/derive-api-key (idempotent re-derive). Returns {apiKey, secret, passphrase}.
// L2: HMAC-SHA256 over `${ts}${METHOD}${path}${body || ""}` with base64-decoded secret.
//     Headers: POLY_ADDRESS, POLY_SIGNATURE (b64url), POLY_TIMESTAMP (unix sec),
//              POLY_API_KEY, POLY_PASSPHRASE.
//
// chainId is fixed to Polygon (137) since that's where Polymarket runs.

import { signTypedData } from "./eip712.js";
import { utf8, hmacSha256B64Url, b64ToBytes } from "./eth.js";

export const POLYGON_CHAIN_ID = 137;

const CLOB_AUTH_DOMAIN = {
  name: "ClobAuthDomain",
  version: "1",
  chainId: POLYGON_CHAIN_ID,
  // No verifyingContract — domain separator omits it.
};

const CLOB_AUTH_TYPES = {
  ClobAuth: [
    { name: "address",   type: "address" },
    { name: "timestamp", type: "string"  },
    { name: "nonce",     type: "uint256" },
    { name: "message",   type: "string"  },
  ],
};

const CLOB_AUTH_MESSAGE = "This message attests that I control the given wallet";

// Signs the ClobAuth struct. ts is unix-seconds string, nonce is decimal int (default "0").
export async function signClobAuth(pkBytes, address, ts, nonce = "0") {
  return signTypedData(
    pkBytes,
    CLOB_AUTH_DOMAIN,
    "ClobAuth",
    CLOB_AUTH_TYPES,
    {
      address: address.toLowerCase(),
      timestamp: String(ts),
      nonce: BigInt(nonce),
      message: CLOB_AUTH_MESSAGE,
    },
  );
}

// L1 headers: POLY_ADDRESS, POLY_SIGNATURE, POLY_TIMESTAMP, POLY_NONCE.
// POST /auth/api-key has no body — same headers used for GET /auth/derive-api-key.
export async function l1Headers({ pkBytes, address, nonce = "0" }) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = await signClobAuth(pkBytes, address, ts, nonce);
  return {
    POLY_ADDRESS: address.toLowerCase(),
    POLY_SIGNATURE: sig,
    POLY_TIMESTAMP: ts,
    POLY_NONCE: String(nonce),
  };
}

// Try POST /auth/api-key first; if response indicates the key already exists,
// fall back to GET /auth/derive-api-key (deterministic re-derive). Returns
// { apiKey, secret, passphrase } or null on failure.
export async function createOrDeriveApiKey({ host, pkBytes, address, fetchImpl = fetch }) {
  const headers = await l1Headers({ pkBytes, address });
  // POST /auth/api-key — empty body
  const create = await fetchImpl(`${host}/auth/api-key`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
  });
  if (create.ok) {
    const j = await create.json().catch(() => null);
    if (j && j.apiKey) return { apiKey: j.apiKey, secret: j.secret, passphrase: j.passphrase };
  }
  // Re-derive (idempotent) — fresh L1 sig with a new timestamp.
  const headers2 = await l1Headers({ pkBytes, address });
  const derive = await fetchImpl(`${host}/auth/derive-api-key`, {
    method: "GET",
    headers: headers2,
  });
  if (!derive.ok) {
    const txt = await derive.text().catch(() => "");
    throw new Error(`derive-api-key failed: ${derive.status} ${txt.slice(0, 200)}`);
  }
  const j2 = await derive.json();
  if (!j2 || !j2.apiKey) throw new Error("derive-api-key: malformed response");
  return { apiKey: j2.apiKey, secret: j2.secret, passphrase: j2.passphrase };
}

// L2 headers: POLY_ADDRESS, POLY_SIGNATURE (HMAC b64url), POLY_TIMESTAMP,
// POLY_API_KEY, POLY_PASSPHRASE. `body` is the exact JSON string (or empty).
// `path` is the URL path only — no host, no query string. `method` is uppercase.
export function l2Headers({ creds, address, method, path, body = "" }) {
  const ts = Math.floor(Date.now() / 1000).toString();
  const message = `${ts}${method.toUpperCase()}${path}${body || ""}`;
  const secretBytes = b64ToBytes(creds.secret);
  const sig = hmacSha256B64Url(secretBytes, utf8(message));
  return {
    POLY_ADDRESS: address.toLowerCase(),
    POLY_SIGNATURE: sig,
    POLY_TIMESTAMP: ts,
    POLY_API_KEY: creds.apiKey,
    POLY_PASSPHRASE: creds.passphrase,
  };
}
