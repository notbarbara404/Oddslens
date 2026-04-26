// crypto.js — Wallet key encryption (AES-GCM 256 + PBKDF2)
// All operations use Web Crypto API — no external deps, FIPS-grade primitives.
//
// Threat model:
//   • Encrypted blob lives in chrome.storage.local (plaintext if browser compromised,
//     but read-only without password since it's AES-GCM).
//   • Password never stored. User re-enters on session start.
//   • Plaintext key only in background-script memory; zeroized on auto-lock.
//   • Content/popup scripts never see plaintext.

const PBKDF2_ITERATIONS = 600_000; // OWASP 2023 recommendation for PBKDF2-SHA256
const SALT_LEN = 16; // bytes
const IV_LEN = 12;   // bytes (AES-GCM recommended)
const KEY_LEN = 256; // bits

// Base64 helpers (no Buffer in service workers)
export function bytesToB64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

export function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function hexToBytes(hex) {
  const clean = hex.replace(/^0x/i, "").toLowerCase();
  if (clean.length % 2 !== 0) throw new Error("Invalid hex length");
  if (!/^[0-9a-f]+$/.test(clean)) throw new Error("Invalid hex characters");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    out[i / 2] = parseInt(clean.substr(i, 2), 16);
  }
  return out;
}

export function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Best-effort zeroize — JS can't guarantee but we do our part
export function zeroize(obj) {
  if (obj instanceof Uint8Array) {
    obj.fill(0);
  } else if (typeof obj === "object" && obj !== null) {
    for (const key of Object.keys(obj)) {
      if (obj[key] instanceof Uint8Array) obj[key].fill(0);
      else if (typeof obj[key] === "string") obj[key] = "";
    }
  }
}

async function deriveKey(password, salt) {
  const encoder = new TextEncoder();
  const material = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    material,
    { name: "AES-GCM", length: KEY_LEN },
    false,
    ["encrypt", "decrypt"]
  );
}

/**
 * Encrypt a 64-hex private key with user password.
 * Returns { blob, salt, iv } all base64-encoded — store in chrome.storage.
 */
export async function encryptPrivateKey(pkHex, password) {
  if (typeof pkHex !== "string") throw new Error("PK must be a string");
  if (typeof password !== "string" || password.length < 6) {
    throw new Error("Password must be at least 6 chars");
  }
  const pkBytes = hexToBytes(pkHex);
  if (pkBytes.length !== 32) throw new Error("Private key must be 32 bytes (64 hex)");

  const salt = crypto.getRandomValues(new Uint8Array(SALT_LEN));
  const iv = crypto.getRandomValues(new Uint8Array(IV_LEN));
  const key = await deriveKey(password, salt);

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, pkBytes)
  );

  const result = {
    blob: bytesToB64(ciphertext),
    salt: bytesToB64(salt),
    iv: bytesToB64(iv),
    version: 1,
    kdf: "PBKDF2-SHA256",
    iterations: PBKDF2_ITERATIONS,
    createdAt: Date.now(),
  };

  // Zeroize plaintext immediately
  zeroize(pkBytes);
  return result;
}

/**
 * Decrypt — returns Uint8Array (32 bytes). Caller MUST zeroize when done.
 */
export async function decryptPrivateKey(encrypted, password) {
  if (!encrypted || typeof encrypted.blob !== "string") {
    throw new Error("Invalid encrypted blob");
  }
  const salt = b64ToBytes(encrypted.salt);
  const iv = b64ToBytes(encrypted.iv);
  const blob = b64ToBytes(encrypted.blob);

  const key = await deriveKey(password, salt);

  try {
    const plain = new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, blob)
    );
    if (plain.length !== 32) throw new Error("Decrypted key wrong length");
    return plain;
  } catch (e) {
    // AES-GCM fails (auth tag mismatch) means wrong password — opaque error
    throw new Error("Invalid password");
  }
}

/**
 * Format address for display: 0x1234…5678
 */
export function shortenAddress(addr) {
  if (!addr || typeof addr !== "string") return "0x----…----";
  const clean = addr.startsWith("0x") ? addr : "0x" + addr;
  if (clean.length < 12) return clean;
  return clean.slice(0, 6) + "…" + clean.slice(-4);
}
