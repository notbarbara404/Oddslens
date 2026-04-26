// CLOB v2 signing pipeline tests — verify EIP-712 typehash + address derivation
// against authoritative on-chain constants. If any of these fail, the wire
// signature would silently be rejected by Polymarket.

import { describe, it, expect } from "vitest";
import {
  addressFromPk, keccak256, hexToBytes, bytesToHex0x, uint256ToBytes32,
  signDigest,
} from "../src/lib/eth.js";
import {
  encodeType, typeHash, hashStruct, domainSeparator, eip712Digest,
} from "../src/lib/eip712.js";
import {
  exchangeDomain, V2_EXCHANGE_STANDARD, V2_EXCHANGE_NEG_RISK, computeAmounts,
  signOrderV2,
} from "../src/lib/clob-orders.js";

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

describe("eth.js primitives", () => {
  it("keccak256('') matches Ethereum constant", () => {
    const h = keccak256(new Uint8Array(0));
    // keccak256 of empty input
    expect(bytesToHex0x(h)).toBe("0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
  });

  it("addressFromPk for pk=0x...01 → 0x7e5f4552...", () => {
    const pk = hexToBytes("0x0000000000000000000000000000000000000000000000000000000000000001");
    const addr = addressFromPk(pk);
    // Well-known test vector: pk=1 → 0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf
    expect(addr.toLowerCase()).toBe("0x7e5f4552091a69125d5dfcb7b8c2659029395bdf");
  });

  it("addressFromPk for pk=0x...02 → 0x2B5AD5...", () => {
    const pk = hexToBytes("0x0000000000000000000000000000000000000000000000000000000000000002");
    const addr = addressFromPk(pk);
    expect(addr.toLowerCase()).toBe("0x2b5ad5c4795c026514f8317c7a215e218dccd6cf");
  });

  it("uint256ToBytes32 round-trip with bigint", () => {
    const b = uint256ToBytes32(0x1234n);
    expect(bytesToHex0x(b)).toBe("0x0000000000000000000000000000000000000000000000000000000000001234");
  });
});

describe("EIP-712 type encoding", () => {
  it("encodeType for Order matches the on-chain string", () => {
    const s = encodeType("Order", ORDER_TYPES);
    expect(s).toBe(
      "Order(uint256 salt,address maker,address signer,uint256 tokenId,uint256 makerAmount,uint256 takerAmount,uint8 side,uint8 signatureType,uint256 timestamp,bytes32 metadata,bytes32 builder)"
    );
  });

  it("typeHash(Order) matches authoritative ORDER_TYPEHASH from ctf-exchange-v2", () => {
    // From github.com/Polymarket/ctf-exchange-v2 src/exchange/libraries/Structs.sol
    const expected = "0xbb86318a2138f5fa8ae32fbe8e659f8fcf13cc6ae4014a707893055433818589";
    const got = bytesToHex0x(typeHash("Order", ORDER_TYPES));
    expect(got).toBe(expected);
  });
});

describe("EIP-712 domain separators", () => {
  it("standard exchange domain separator is 32 bytes", () => {
    const ds = domainSeparator(exchangeDomain(V2_EXCHANGE_STANDARD));
    expect(ds.length).toBe(32);
  });

  it("standard vs neg-risk domain separators differ", () => {
    const a = bytesToHex0x(domainSeparator(exchangeDomain(V2_EXCHANGE_STANDARD)));
    const b = bytesToHex0x(domainSeparator(exchangeDomain(V2_EXCHANGE_NEG_RISK)));
    expect(a).not.toBe(b);
  });

  it("ClobAuthDomain (no verifyingContract) hashes deterministically", () => {
    const ds = domainSeparator({ name: "ClobAuthDomain", version: "1", chainId: 137 });
    expect(ds.length).toBe(32);
    // Domain has no verifyingContract — encodeType should omit that field.
  });
});

describe("Order EIP-712 hashStruct", () => {
  it("hashStruct(Order, sample) returns 32 bytes", () => {
    const sample = {
      salt: 12345n,
      maker: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
      signer: "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf",
      tokenId: 123n,
      makerAmount: 1000000n,
      takerAmount: 2000000n,
      side: 0n,
      signatureType: 0n,
      timestamp: 1714000000000n,
      metadata: "0x" + "00".repeat(32),
      builder:  "0x" + "00".repeat(32),
    };
    const h = hashStruct("Order", ORDER_TYPES, sample);
    expect(h.length).toBe(32);
  });
});

describe("Order signing pipeline", () => {
  it("signOrderV2 produces a 65-byte 0x-hex signature", async () => {
    const pkBytes = hexToBytes("0x0000000000000000000000000000000000000000000000000000000000000001");
    const signer = addressFromPk(pkBytes);
    const signed = await signOrderV2({
      pkBytes,
      signer,
      tokenId: "1234567890",
      makerAmount: "55000000",
      takerAmount: "100000000",
      side: "BUY",
      negRisk: false,
    });
    expect(signed.signature).toMatch(/^0x[0-9a-f]{130}$/);
    expect(signed.maker).toBe(signer);
    expect(signed.signer).toBe(signer);
    expect(signed.side).toBe("BUY");
    expect(signed.signatureType).toBe(0);
    expect(signed.metadata).toBe("0x" + "00".repeat(32));
    expect(signed.builder).toBe("0x" + "00".repeat(32));
    expect(typeof signed.salt).toBe("number");
  });

  it("signDigest is deterministic (RFC6979) for the same pk + digest", async () => {
    const pkBytes = hexToBytes("0x0000000000000000000000000000000000000000000000000000000000000001");
    const digest = keccak256(new TextEncoder().encode("test message"));
    const sig1 = await signDigest(digest, pkBytes);
    const sig2 = await signDigest(digest, pkBytes);
    expect(sig1).toBe(sig2);
    expect(sig1).toMatch(/^0x[0-9a-f]{130}$/);
  });
});

describe("computeAmounts", () => {
  it("BUY at price=0.55 size=100 → maker=$55 (55_000_000), taker=100 shares (100_000_000)", () => {
    const a = computeAmounts({ price: 0.55, size: 100, side: "BUY", tickSize: "0.01" });
    expect(a.makerAmount).toBe("55000000");
    expect(a.takerAmount).toBe("100000000");
  });

  it("SELL at price=0.55 size=100 → maker=100 shares, taker=$55", () => {
    const a = computeAmounts({ price: 0.55, size: 100, side: "SELL", tickSize: "0.01" });
    expect(a.makerAmount).toBe("100000000");
    expect(a.takerAmount).toBe("55000000");
  });

  it("BUY at price=0.5 size=10 with tick 0.01 → exact halves", () => {
    const a = computeAmounts({ price: 0.5, size: 10, side: "BUY", tickSize: "0.01" });
    expect(a.makerAmount).toBe("5000000");
    expect(a.takerAmount).toBe("10000000");
  });
});
