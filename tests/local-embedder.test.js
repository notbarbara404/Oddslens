import { describe, it, expect, beforeEach } from "vitest";
import {
  initEmbedder,
  embedTexts,
  tokenize,
  _resetEmbedder,
  isEmbedderReady,
} from "../src/lib/local-embedder.js";

// ---------- synthetic weights helpers ----------

function buildSyntheticWeights(vocab, dim, scale, rows) {
  const vocabSize = Object.keys(vocab).length;
  const headerBytes = 12;
  const scaleBytes = 4 * dim;
  const dataBytes = vocabSize * dim;
  const buf = new ArrayBuffer(headerBytes + scaleBytes + dataBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  // Magic "OLE1"
  bytes[0] = 0x4f; bytes[1] = 0x4c; bytes[2] = 0x45; bytes[3] = 0x31;
  view.setUint32(4, vocabSize, true);
  view.setUint32(8, dim, true);
  // Scale
  const scaleArr = new Float32Array(buf, headerBytes, dim);
  for (let d = 0; d < dim; d++) scaleArr[d] = scale[d];
  // Data
  const data = new Int8Array(buf, headerBytes + scaleBytes, vocabSize * dim);
  // rows is an array keyed by token id; default zeros.
  for (let tokId = 0; tokId < vocabSize; tokId++) {
    const row = rows[tokId] || new Array(dim).fill(0);
    for (let d = 0; d < dim; d++) data[tokId * dim + d] = row[d];
  }
  return buf;
}

function makeTokenizerJson(vocab, dim) {
  return JSON.stringify({
    vocab,
    unk_token: "[UNK]",
    unk_token_id: vocab["[UNK]"],
    do_lower_case: true,
    strip_accents: true,
    handle_chinese_chars: true,
    continuing_subword_prefix: "##",
    max_input_chars_per_word: 100,
    dim,
    vocab_size: Object.keys(vocab).length,
  });
}

async function initWithSynthetic({ vocab, dim, scale, rows }) {
  _resetEmbedder();
  const buf = buildSyntheticWeights(vocab, dim, scale, rows);
  const tokJson = makeTokenizerJson(vocab, dim);
  await initEmbedder({
    loadBinary: async () => buf,
    loadText: async () => tokJson,
  });
}

// ---------- tokenizer-only tests (need a vocab) ----------

describe("tokenize — BertNormalizer + WordPiece", () => {
  const vocab = {
    "[UNK]": 0,
    "hello": 1, "world": 2,
    "test": 3, "##ing": 4,
    "!": 5, ".": 6, ",": 7,
    "cafe": 8,
    "un": 9, "##know": 10, "##able": 11,
  };
  const dim = 4;

  beforeEach(async () => {
    await initWithSynthetic({
      vocab, dim,
      scale: [1, 1, 1, 1],
      rows: {},
    });
  });

  it("lowercases input", () => {
    expect(tokenize("HELLO")).toEqual([1]);
    expect(tokenize("Hello")).toEqual([1]);
  });

  it("splits on whitespace", () => {
    expect(tokenize("hello world")).toEqual([1, 2]);
    expect(tokenize("  hello   world  ")).toEqual([1, 2]);
  });

  it("splits punctuation as separate tokens", () => {
    expect(tokenize("hello!")).toEqual([1, 5]);
    expect(tokenize("hello, world.")).toEqual([1, 7, 2, 6]);
  });

  it("handles WordPiece ## continuation", () => {
    expect(tokenize("testing")).toEqual([3, 4]);
  });

  it("backtracks on failed continuation (falls back to whole-word UNK)", () => {
    // "unknowable" = un + ##know + ##able
    expect(tokenize("unknowable")).toEqual([9, 10, 11]);
  });

  it("emits [UNK] for OOV words", () => {
    expect(tokenize("xyzzy")).toEqual([0]);
  });

  it("strips accents (NFD + drop combining marks)", () => {
    // "café" -> "cafe" after NFD + Mn strip + lowercase
    expect(tokenize("café")).toEqual([8]);
    expect(tokenize("CAFÉ")).toEqual([8]);
  });

  it("handles empty string", () => {
    expect(tokenize("")).toEqual([]);
  });

  it("handles whitespace-only string", () => {
    expect(tokenize("   \t\n  ")).toEqual([]);
  });

  it("enforces max_input_chars_per_word (→ UNK)", () => {
    const longWord = "a".repeat(150);
    expect(tokenize(longWord)).toEqual([0]);
  });
});

// ---------- embedding math ----------

describe("embedTexts — mean-pool + per-dim scale", () => {
  const vocab = { "[UNK]": 0, "a": 1, "b": 2 };
  const dim = 2;

  it("returns zero vector for empty input (no tokens)", async () => {
    await initWithSynthetic({
      vocab, dim,
      scale: [1, 1],
      rows: { 0: [0, 0], 1: [10, 0], 2: [0, 10] },
    });
    const [vec] = embedTexts([""]);
    expect(vec.length).toBe(2);
    expect(vec[0]).toBe(0);
    expect(vec[1]).toBe(0);
  });

  it("mean-pools token embeddings then applies scale", async () => {
    await initWithSynthetic({
      vocab, dim,
      scale: [0.5, 2.0],
      rows: {
        0: [0, 0],
        1: [10, 0],   // "a"
        2: [0, 20],   // "b"
      },
    });
    const [vec] = embedTexts(["a b"]);
    // tokens: [1, 2]; mean per-dim int8 = [(10+0)/2, (0+20)/2] = [5, 10]
    // scaled: [5 * 0.5, 10 * 2.0] = [2.5, 20]
    expect(vec[0]).toBeCloseTo(2.5, 5);
    expect(vec[1]).toBeCloseTo(20.0, 5);
  });

  it("returns array of Float32Array, one per input", async () => {
    await initWithSynthetic({
      vocab, dim,
      scale: [1, 1],
      rows: { 0: [0, 0], 1: [5, 0], 2: [0, 5] },
    });
    const vecs = embedTexts(["a", "b", "a b"]);
    expect(vecs.length).toBe(3);
    expect(vecs[0]).toBeInstanceOf(Float32Array);
    expect(vecs[1]).toBeInstanceOf(Float32Array);
    expect(vecs[2]).toBeInstanceOf(Float32Array);
  });

  it("handles null/empty text in batch", async () => {
    await initWithSynthetic({
      vocab, dim,
      scale: [1, 1],
      rows: { 0: [0, 0], 1: [1, 0], 2: [0, 1] },
    });
    const vecs = embedTexts([null, undefined, ""]);
    expect(vecs.length).toBe(3);
    for (const v of vecs) {
      expect(v[0]).toBe(0);
      expect(v[1]).toBe(0);
    }
  });
});

describe("initEmbedder — guard clauses", () => {
  beforeEach(() => _resetEmbedder());

  it("throws on bad magic", async () => {
    const buf = new ArrayBuffer(12);
    new Uint8Array(buf).set([0x58, 0x58, 0x58, 0x58]); // "XXXX"
    await expect(
      initEmbedder({
        loadBinary: async () => buf,
        loadText: async () => JSON.stringify({ vocab: {}, dim: 0, vocab_size: 0 }),
      }),
    ).rejects.toThrow(/magic/);
  });

  it("throws on weights/tokenizer mismatch", async () => {
    const vocab = { "[UNK]": 0, "a": 1 };
    const buf = buildSyntheticWeights(vocab, 2, [1, 1], {});
    const wrongTok = JSON.stringify({
      vocab: { "[UNK]": 0, "a": 1, "b": 2 }, // 3 tokens, weights say 2
      unk_token_id: 0,
      vocab_size: 3,
      dim: 2,
    });
    await expect(
      initEmbedder({
        loadBinary: async () => buf,
        loadText: async () => wrongTok,
      }),
    ).rejects.toThrow(/mismatch/);
  });

  it("isEmbedderReady reflects init state", async () => {
    expect(isEmbedderReady()).toBe(false);
    await initWithSynthetic({
      vocab: { "[UNK]": 0 },
      dim: 1,
      scale: [1],
      rows: {},
    });
    expect(isEmbedderReady()).toBe(true);
  });
});

