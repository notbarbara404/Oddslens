// eip712.js — EIP-712 typed-data hashing & signing.
// Supports atomic types (uint, address, bytesN, bool, uint8) + string + nested structs.
// Polymarket only uses primitives we cover here — no arrays, no dynamic bytes, no nested.

import {
  keccak256, concatBytes, utf8, uint256ToBytes32, addressToBytes32, bytes32,
  hexToBytes, signDigest,
} from "./eth.js";

// Encodes the type string used to derive TYPEHASH:
//   primaryType + sorted dependencies, e.g. "Order(uint256 salt,address maker,...)"
// Polymarket types have no nested-struct dependencies, so we just encode primaryType.
export function encodeType(primaryType, types) {
  const fields = types[primaryType];
  if (!fields) throw new Error(`Missing type ${primaryType}`);
  const inner = fields.map((f) => `${f.type} ${f.name}`).join(",");
  return `${primaryType}(${inner})`;
}

export function typeHash(primaryType, types) {
  return keccak256(utf8(encodeType(primaryType, types)));
}

// Encodes a single field for hashStruct. Returns 32 bytes.
function encodeField(type, value) {
  if (type === "string") return keccak256(utf8(String(value ?? "")));
  if (type === "bytes")  return keccak256(typeof value === "string" ? hexToBytes(value) : value);
  if (type === "address") return addressToBytes32(String(value));
  if (type === "bool")    return uint256ToBytes32(value ? 1n : 0n);
  if (/^bytes(\d+)$/.test(type)) {
    const n = Number(RegExp.$1);
    const b = typeof value === "string" ? hexToBytes(value) : value;
    if (b.length !== n) throw new Error(`bytes${n} must be ${n} bytes, got ${b.length}`);
    if (n === 32) return bytes32(typeof value === "string" ? value : "0x" + Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join(""));
    const out = new Uint8Array(32);
    out.set(b, 0); // right-pad with zeros for bytesN<32
    return out;
  }
  if (/^uint\d+$/.test(type) || /^int\d+$/.test(type)) {
    return uint256ToBytes32(value);
  }
  throw new Error(`Unsupported EIP-712 type: ${type}`);
}

// hashStruct(s) = keccak256(typeHash || encodeData(s)).
export function hashStruct(primaryType, types, value) {
  const fields = types[primaryType];
  const parts = [typeHash(primaryType, types)];
  for (const f of fields) parts.push(encodeField(f.type, value[f.name]));
  return keccak256(concatBytes(...parts));
}

// EIP-712 domain separator. Supports domains with or without `verifyingContract`.
// Polymarket exchange domain has it; ClobAuthDomain doesn't.
export function domainSeparator(domain) {
  const fields = [{ name: "name", type: "string" }, { name: "version", type: "string" }];
  if (domain.chainId !== undefined) fields.push({ name: "chainId", type: "uint256" });
  if (domain.verifyingContract) fields.push({ name: "verifyingContract", type: "address" });
  const types = { EIP712Domain: fields };
  return hashStruct("EIP712Domain", types, domain);
}

// EIP-712 digest = keccak256(0x1901 || domainSeparator || hashStruct(primaryType, value)).
export function eip712Digest(domain, primaryType, types, value) {
  const ds = domainSeparator(domain);
  const sh = hashStruct(primaryType, types, value);
  return keccak256(concatBytes(new Uint8Array([0x19, 0x01]), ds, sh));
}

// Sign typed data with a private key — returns 0x-prefixed 65-byte ECDSA sig.
export async function signTypedData(pkBytes, domain, primaryType, types, value) {
  const digest = eip712Digest(domain, primaryType, types, value);
  return signDigest(digest, pkBytes);
}
