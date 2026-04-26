// eth.js — Ethereum primitives for CLOB v2 signing.
// Built on @noble/secp256k1 v2 + @noble/hashes (keccak256, hmac+sha256).
// Pure ESM, no Node deps — works in MV3 service worker.

import { signAsync, getPublicKey } from "@noble/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { hmac } from "@noble/hashes/hmac";
import { sha256 } from "@noble/hashes/sha2";

const ENC = new TextEncoder();

export function utf8(str) { return ENC.encode(str); }

export function concatBytes(...arrs) {
  let total = 0;
  for (const a of arrs) total += a.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}

export function hexToBytes(hex) {
  const clean = String(hex).replace(/^0x/i, "").toLowerCase();
  if (clean.length % 2 !== 0) throw new Error("Invalid hex length");
  if (!/^[0-9a-f]*$/.test(clean)) throw new Error("Invalid hex characters");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    out[i / 2] = parseInt(clean.slice(i, i + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

export function bytesToHex0x(bytes) { return "0x" + bytesToHex(bytes); }

export function bytesToB64(bytes) {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function b64ToBytes(b64) {
  const norm = String(b64).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(norm);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// keccak-256 (Ethereum) — NOT SHA3-256.
export function keccak256(bytes) { return keccak_256(bytes); }

// 32-byte big-endian encoding of a non-negative bigint or number.
export function uint256ToBytes32(n) {
  let v = typeof n === "bigint" ? n : BigInt(n);
  if (v < 0n) throw new Error("uint256 must be non-negative");
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0 && v > 0n; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

// 32-byte left-padded encoding of a 20-byte hex address.
export function addressToBytes32(addr) {
  const a = hexToBytes(addr);
  if (a.length !== 20) throw new Error("Address must be 20 bytes");
  const out = new Uint8Array(32);
  out.set(a, 12);
  return out;
}

// Validates that hex is exactly 32 bytes, returns the bytes.
export function bytes32(hex) {
  const b = hexToBytes(hex);
  if (b.length !== 32) throw new Error("bytes32 must be 32 bytes");
  return b;
}

// Derive lowercase 0x-prefixed EVM address from a 32-byte private key.
export function addressFromPk(pkBytes) {
  if (!(pkBytes instanceof Uint8Array) || pkBytes.length !== 32) {
    throw new Error("Private key must be 32 bytes");
  }
  // Uncompressed pubkey is 65 bytes: 0x04 || X(32) || Y(32). Strip leading 0x04.
  const pubFull = getPublicKey(pkBytes, false);
  const pubXY = pubFull.subarray(1);
  const hash = keccak256(pubXY);
  return "0x" + bytesToHex(hash.subarray(12)); // last 20 bytes
}

// Sign a 32-byte digest with secp256k1; returns 65-byte 0x{r}{s}{v} hex (v=27 or 28).
export async function signDigest(digestBytes, pkBytes) {
  if (!(digestBytes instanceof Uint8Array) || digestBytes.length !== 32) {
    throw new Error("Digest must be 32 bytes");
  }
  // RFC6979 deterministic; normalize S to lower half (Ethereum convention).
  let sig = await signAsync(digestBytes, pkBytes, { extraEntropy: false });
  if (sig.hasHighS()) sig = sig.normalizeS();
  const r = uint256ToBytes32(sig.r);
  const s = uint256ToBytes32(sig.s);
  const v = (sig.recovery ?? 0) + 27;
  const out = new Uint8Array(65);
  out.set(r, 0);
  out.set(s, 32);
  out[64] = v;
  return "0x" + bytesToHex(out);
}

// HMAC-SHA256 helper — returns base64url of HMAC(secretBytes, msgBytes).
// secretBytes is the raw key (caller already base64-decoded the api secret).
export function hmacSha256B64Url(secretBytes, msgBytes) {
  const mac = hmac(sha256, secretBytes, msgBytes);
  return bytesToB64(mac).replace(/\+/g, "-").replace(/\//g, "_");
}
