import { describe, it, expect } from "vitest";
import { cosineSimilarity, rankByEmbedding, serializeEmbeddings, deserializeEmbeddings } from "../src/lib/embeddings.js";

describe("cosineSimilarity", () => {
  it("returns 1 for identical vectors", () => {
    const a = new Float32Array([1, 2, 3]);
    const b = new Float32Array([1, 2, 3]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(1.0, 5);
  });

  it("returns -1 for opposite vectors", () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([-1, 0, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(-1.0, 5);
  });

  it("returns 0 for orthogonal vectors", () => {
    const a = new Float32Array([1, 0, 0]);
    const b = new Float32Array([0, 1, 0]);
    expect(cosineSimilarity(a, b)).toBeCloseTo(0, 5);
  });

  it("returns 0 for zero-length vectors", () => {
    const a = new Float32Array([0, 0, 0]);
    const b = new Float32Array([1, 2, 3]);
    expect(cosineSimilarity(a, b)).toBe(0);
    expect(cosineSimilarity(b, a)).toBe(0);
    expect(cosineSimilarity(a, a)).toBe(0);
  });

  it("returns 0 for empty vectors", () => {
    expect(cosineSimilarity(new Float32Array([]), new Float32Array([]))).toBe(0);
  });

  it("returns 0 for null/undefined", () => {
    expect(cosineSimilarity(null, new Float32Array([1]))).toBe(0);
    expect(cosineSimilarity(new Float32Array([1]), null)).toBe(0);
    expect(cosineSimilarity(null, null)).toBe(0);
  });

  it("returns 0 for mismatched lengths", () => {
    const a = new Float32Array([1, 2]);
    const b = new Float32Array([1, 2, 3]);
    expect(cosineSimilarity(a, b)).toBe(0);
  });

  it("handles high-dimensional vectors", () => {
    const dim = 256;
    const a = new Float32Array(dim);
    const b = new Float32Array(dim);
    for (let i = 0; i < dim; i++) {
      a[i] = Math.random() - 0.5;
      b[i] = a[i]; // identical
    }
    expect(cosineSimilarity(a, b)).toBeCloseTo(1.0, 4);
  });

  it("produces value in [-1, 1] for random vectors", () => {
    const a = new Float32Array([0.3, -0.7, 0.2, 0.9]);
    const b = new Float32Array([-0.1, 0.5, 0.8, -0.3]);
    const sim = cosineSimilarity(a, b);
    expect(sim).toBeGreaterThanOrEqual(-1);
    expect(sim).toBeLessThanOrEqual(1);
  });
});

describe("rankByEmbedding", () => {
  it("returns markets sorted by similarity", () => {
    const queryVec = new Float32Array([1, 0, 0]);
    const pool = [
      { id: "a", question: "Market A" },
      { id: "b", question: "Market B" },
      { id: "c", question: "Market C" },
    ];
    const embeddingsMap = new Map([
      ["a", new Float32Array([0.5, 0.5, 0])],     // ~0.707
      ["b", new Float32Array([0.9, 0.1, 0])],     // ~0.994
      ["c", new Float32Array([0.1, 0.9, 0])],     // ~0.110 (below threshold)
    ]);

    const results = rankByEmbedding(queryVec, embeddingsMap, pool, 0.3);
    expect(results.length).toBe(2); // c is below threshold
    expect(results[0].id).toBe("b");
    expect(results[1].id).toBe("a");
    expect(results[0]._embeddingScore).toBeGreaterThan(results[1]._embeddingScore);
  });

  it("returns empty array when no vectors pass threshold", () => {
    const queryVec = new Float32Array([1, 0, 0]);
    const pool = [{ id: "a", question: "Market A" }];
    const embeddingsMap = new Map([
      ["a", new Float32Array([0, 1, 0])], // orthogonal = 0
    ]);
    expect(rankByEmbedding(queryVec, embeddingsMap, pool, 0.3)).toEqual([]);
  });

  it("skips markets without embeddings", () => {
    const queryVec = new Float32Array([1, 0]);
    const pool = [
      { id: "a", question: "A" },
      { id: "b", question: "B" },
    ];
    const embeddingsMap = new Map([
      ["a", new Float32Array([0.9, 0.1])],
    ]);
    const results = rankByEmbedding(queryVec, embeddingsMap, pool, 0.3);
    expect(results.length).toBe(1);
    expect(results[0].id).toBe("a");
  });

  it("returns max 8 results", () => {
    const queryVec = new Float32Array([1, 0]);
    const pool = [];
    const embeddingsMap = new Map();
    for (let i = 0; i < 20; i++) {
      pool.push({ id: `m${i}`, question: `Market ${i}` });
      embeddingsMap.set(`m${i}`, new Float32Array([0.8, 0.2]));
    }
    const results = rankByEmbedding(queryVec, embeddingsMap, pool, 0.3);
    expect(results.length).toBe(8);
  });

  it("returns empty for null inputs", () => {
    expect(rankByEmbedding(null, new Map(), [], 0.3)).toEqual([]);
    expect(rankByEmbedding(new Float32Array([1]), null, [], 0.3)).toEqual([]);
    expect(rankByEmbedding(new Float32Array([1]), new Map(), null, 0.3)).toEqual([]);
  });
});

describe("serialization round-trip", () => {
  it("serializes and deserializes preserving structure", () => {
    const original = new Map([
      ["market1", new Float32Array([0.123456, -0.789012, 0.456789])],
      ["market2", new Float32Array([1.0, 0.0, -1.0])],
    ]);

    const serialized = serializeEmbeddings(original);
    expect(typeof serialized).toBe("object");
    expect(Array.isArray(serialized.market1)).toBe(true);
    expect(Array.isArray(serialized.market2)).toBe(true);

    const deserialized = deserializeEmbeddings(serialized);
    expect(deserialized.size).toBe(2);
    expect(deserialized.get("market1")).toBeInstanceOf(Float32Array);
    expect(deserialized.get("market2")).toBeInstanceOf(Float32Array);
  });

  it("preserves values within 3 decimal precision", () => {
    const original = new Map([
      ["m1", new Float32Array([0.123456, -0.789012])],
    ]);
    const roundTrip = deserializeEmbeddings(serializeEmbeddings(original));
    const vec = roundTrip.get("m1");
    expect(vec[0]).toBeCloseTo(0.123, 3);
    expect(vec[1]).toBeCloseTo(-0.789, 3);
  });

  it("preserves cosine similarity after round-trip", () => {
    const a = new Float32Array([0.5, -0.3, 0.8, 0.1]);
    const b = new Float32Array([0.2, 0.7, -0.4, 0.6]);
    const originalSim = cosineSimilarity(a, b);

    const map = new Map([["a", a], ["b", b]]);
    const roundTrip = deserializeEmbeddings(serializeEmbeddings(map));
    const roundTripSim = cosineSimilarity(roundTrip.get("a"), roundTrip.get("b"));

    expect(roundTripSim).toBeCloseTo(originalSim, 2);
  });

  it("handles empty map", () => {
    expect(serializeEmbeddings(new Map())).toEqual({});
    expect(deserializeEmbeddings({}).size).toBe(0);
  });

  it("handles null/invalid input", () => {
    expect(serializeEmbeddings(null)).toEqual({});
    expect(deserializeEmbeddings(null).size).toBe(0);
    expect(deserializeEmbeddings("invalid").size).toBe(0);
  });
});
