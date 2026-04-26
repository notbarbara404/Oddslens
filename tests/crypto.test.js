import { describe, it, expect } from "vitest";
import {
  encryptPrivateKey, decryptPrivateKey,
  hexToBytes, bytesToHex, bytesToB64, b64ToBytes,
  zeroize, shortenAddress,
} from "../src/lib/crypto.js";

const VALID_PK = "4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318";
const VALID_PK_0X = "0x" + VALID_PK;

describe("hex helpers", () => {
  it("roundtrips hex ↔ bytes", () => {
    const bytes = hexToBytes(VALID_PK);
    expect(bytes.length).toBe(32);
    expect(bytesToHex(bytes)).toBe(VALID_PK);
  });

  it("accepts 0x prefix", () => {
    const bytes = hexToBytes(VALID_PK_0X);
    expect(bytesToHex(bytes)).toBe(VALID_PK);
  });

  it("rejects odd-length hex", () => {
    expect(() => hexToBytes("abc")).toThrow();
  });

  it("rejects non-hex chars", () => {
    expect(() => hexToBytes("zzzz")).toThrow();
  });
});

describe("base64 helpers", () => {
  it("roundtrips bytes ↔ b64", () => {
    const bytes = new Uint8Array([1, 2, 3, 255, 0, 128]);
    const b64 = bytesToB64(bytes);
    const decoded = b64ToBytes(b64);
    expect(Array.from(decoded)).toEqual(Array.from(bytes));
  });
});

describe("encryption roundtrip", () => {
  it("encrypts + decrypts with correct password", async () => {
    const password = "correct horse battery staple";
    const encrypted = await encryptPrivateKey(VALID_PK, password);

    expect(encrypted.blob).toBeTypeOf("string");
    expect(encrypted.salt).toBeTypeOf("string");
    expect(encrypted.iv).toBeTypeOf("string");
    expect(encrypted.version).toBe(1);
    expect(encrypted.kdf).toBe("PBKDF2-SHA256");

    const plain = await decryptPrivateKey(encrypted, password);
    expect(plain.length).toBe(32);
    expect(bytesToHex(plain)).toBe(VALID_PK);

    zeroize(plain);
    expect(plain.every((b) => b === 0)).toBe(true);
  });

  it("throws on wrong password", async () => {
    const encrypted = await encryptPrivateKey(VALID_PK, "right-password");
    await expect(decryptPrivateKey(encrypted, "wrong-password")).rejects.toThrow("Invalid password");
  });

  it("throws on password <6 chars", async () => {
    await expect(encryptPrivateKey(VALID_PK, "short")).rejects.toThrow("at least 6");
  });

  it("throws on non-32-byte PK", async () => {
    await expect(encryptPrivateKey("abcd", "password123")).rejects.toThrow("32 bytes");
  });

  it("each encryption produces different ciphertext (random IV + salt)", async () => {
    const e1 = await encryptPrivateKey(VALID_PK, "same-password");
    const e2 = await encryptPrivateKey(VALID_PK, "same-password");
    expect(e1.blob).not.toBe(e2.blob);
    expect(e1.iv).not.toBe(e2.iv);
    expect(e1.salt).not.toBe(e2.salt);

    // Both decrypt correctly
    expect(bytesToHex(await decryptPrivateKey(e1, "same-password"))).toBe(VALID_PK);
    expect(bytesToHex(await decryptPrivateKey(e2, "same-password"))).toBe(VALID_PK);
  });

  it("throws on tampered blob", async () => {
    const encrypted = await encryptPrivateKey(VALID_PK, "password");
    const bytes = b64ToBytes(encrypted.blob);
    bytes[0] ^= 0xff; // flip one bit
    const tampered = { ...encrypted, blob: bytesToB64(bytes) };
    await expect(decryptPrivateKey(tampered, "password")).rejects.toThrow("Invalid password");
  });
});

describe("zeroize", () => {
  it("zeros Uint8Array", () => {
    const arr = new Uint8Array([1, 2, 3]);
    zeroize(arr);
    expect(Array.from(arr)).toEqual([0, 0, 0]);
  });

  it("zeros object with Uint8Array fields", () => {
    const obj = { key: new Uint8Array([1, 2]), pw: "secret" };
    zeroize(obj);
    expect(Array.from(obj.key)).toEqual([0, 0]);
    expect(obj.pw).toBe("");
  });
});

describe("shortenAddress", () => {
  it("shortens full address", () => {
    expect(shortenAddress("0x1234567890abcdef1234567890abcdef12345678"))
      .toBe("0x1234…5678");
  });

  it("handles missing 0x", () => {
    expect(shortenAddress("1234567890abcdef1234567890abcdef12345678"))
      .toBe("0x1234…5678");
  });

  it("returns placeholder for empty", () => {
    expect(shortenAddress("")).toBe("0x----…----");
    expect(shortenAddress(null)).toBe("0x----…----");
  });

  it("returns as-is if too short", () => {
    expect(shortenAddress("0xab")).toBe("0xab");
  });
});
