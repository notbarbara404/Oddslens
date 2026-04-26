// embeddings.js — Pure math utilities for OpenAI embedding-based search

/**
 * Cosine similarity between two vectors.
 * Returns value in [-1, 1]. Returns 0 if either vector is zero-length.
 */
export function cosineSimilarity(a, b) {
  if (!a || !b || a.length !== b.length || a.length === 0) return 0;

  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Rank markets by embedding similarity to a query vector.
 * @param {Float32Array} queryVec - The query embedding
 * @param {Map<string, Float32Array>} embeddingsMap - marketId -> embedding
 * @param {Array} pool - Market objects with .id property
 * @param {number} minSimilarity - Minimum cosine similarity threshold
 * @returns {Array} Top markets sorted by similarity, each with _embeddingScore
 */
export function rankByEmbedding(queryVec, embeddingsMap, pool, minSimilarity = 0.3) {
  if (!queryVec || !embeddingsMap || !pool) return [];

  const scored = [];
  for (const market of pool) {
    const vec = embeddingsMap.get(market.id);
    if (!vec) continue;

    const sim = cosineSimilarity(queryVec, vec);
    if (sim >= minSimilarity) {
      scored.push({ market: { ...market, _embeddingScore: sim }, similarity: sim });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, 8).map(s => s.market);
}

/**
 * Serialize an embeddings Map to a plain object for JSON storage.
 * Float32Arrays are converted to regular arrays with 3 decimal precision.
 */
export function serializeEmbeddings(map) {
  if (!map || typeof map.entries !== "function") return {};
  const obj = {};
  for (const [key, vec] of map.entries()) {
    const arr = new Array(vec.length);
    for (let i = 0; i < vec.length; i++) {
      arr[i] = Math.round(vec[i] * 1000) / 1000;
    }
    obj[key] = arr;
  }
  return obj;
}

/**
 * Deserialize a plain object back into a Map of Float32Arrays.
 */
export function deserializeEmbeddings(obj) {
  const map = new Map();
  if (!obj || typeof obj !== "object") return map;
  for (const [key, arr] of Object.entries(obj)) {
    if (Array.isArray(arr)) {
      map.set(key, new Float32Array(arr));
    }
  }
  return map;
}
