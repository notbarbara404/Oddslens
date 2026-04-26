// local-embedder.js — pure JS embedder for sentence-transformers/static-retrieval-mrl-en-v1.
//
// Replicates the HF `tokenizers` pipeline used by StaticEmbedding:
//   BertNormalizer (clean_text, handle_chinese_chars, lowercase, NFD+strip Mn)
//   -> BertPreTokenizer (split whitespace, split punctuation as own tokens)
//   -> WordPiece (greedy longest-match, ## prefix, whole-word UNK fallback)
// Then mean-pools token embeddings (no [CLS]/[SEP]) and applies per-dim int8 scale.
//
// Binary layout of weights.bin matches tools/convert-model.py.

const MAGIC = "OLE1";

let state = null; // { vocab, unkId, maxChars, dim, vocabSize, data: Int8Array, scale: Float32Array }
let initPromise = null;

/**
 * Load weights + tokenizer. `loader` is required on Node; in extension context
 * it defaults to using chrome.runtime.getURL + fetch.
 * @param {object} [opts]
 * @param {(path: string) => Promise<ArrayBuffer>} [opts.loadBinary]
 * @param {(path: string) => Promise<string>} [opts.loadText]
 */
export function initEmbedder(opts = {}) {
  if (state) return Promise.resolve(state);
  if (initPromise) return initPromise;

  const loadBinary = opts.loadBinary || defaultLoadBinary;
  const loadText = opts.loadText || defaultLoadText;

  initPromise = (async () => {
    const [binBuf, tokText] = await Promise.all([
      loadBinary("models/weights.bin"),
      loadText("models/tokenizer.json"),
    ]);
    const tokJson = JSON.parse(tokText);
    const parsed = parseWeights(binBuf);
    if (parsed.vocabSize !== tokJson.vocab_size || parsed.dim !== tokJson.dim) {
      throw new Error(
        `weights/tokenizer mismatch: weights=${parsed.vocabSize}x${parsed.dim} tokenizer=${tokJson.vocab_size}x${tokJson.dim}`,
      );
    }
    state = {
      vocab: tokJson.vocab,
      unkId: tokJson.unk_token_id ?? 100,
      maxChars: tokJson.max_input_chars_per_word ?? 100,
      dim: parsed.dim,
      vocabSize: parsed.vocabSize,
      data: parsed.data,
      scale: parsed.scale,
    };
    return state;
  })();

  return initPromise;
}

export function isEmbedderReady() {
  return state !== null;
}

export function getEmbedderState() {
  return state;
}

/** Reset state — test-only. */
export function _resetEmbedder() {
  state = null;
  initPromise = null;
}

/**
 * @param {string[]} texts
 * @returns {Float32Array[]}
 */
export function embedTexts(texts) {
  if (!state) throw new Error("embedder not initialized — call initEmbedder() first");
  const out = new Array(texts.length);
  for (let i = 0; i < texts.length; i++) out[i] = embedOne(texts[i] || "");
  return out;
}

function embedOne(text) {
  const ids = tokenize(text);
  const { dim, data, scale } = state;
  const sum = new Float32Array(dim);
  for (const id of ids) {
    const off = id * dim;
    for (let d = 0; d < dim; d++) sum[d] += data[off + d];
  }
  const n = ids.length || 1;
  const out = new Float32Array(dim);
  for (let d = 0; d < dim; d++) out[d] = (sum[d] / n) * scale[d];
  return out;
}

// ---------- binary ----------

function parseWeights(buf) {
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== MAGIC) throw new Error(`bad magic: ${magic}`);
  const vocabSize = view.getUint32(4, true);
  const dim = view.getUint32(8, true);
  const scaleStart = 12;
  const scaleBytes = 4 * dim;
  const scale = new Float32Array(buf.slice(scaleStart, scaleStart + scaleBytes));
  const dataStart = scaleStart + scaleBytes;
  const dataBytes = vocabSize * dim;
  if (buf.byteLength !== dataStart + dataBytes) {
    throw new Error(`weights size mismatch: expected ${dataStart + dataBytes}, got ${buf.byteLength}`);
  }
  const data = new Int8Array(buf.slice(dataStart, dataStart + dataBytes));
  return { vocabSize, dim, scale, data };
}

// ---------- tokenization ----------

// Unicode ranges for CJK chars that BertNormalizer wraps with spaces.
function isChineseChar(cp) {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x20000 && cp <= 0x2a6df) ||
    (cp >= 0x2a700 && cp <= 0x2b73f) ||
    (cp >= 0x2b740 && cp <= 0x2b81f) ||
    (cp >= 0x2b820 && cp <= 0x2ceaf) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0x2f800 && cp <= 0x2fa1f)
  );
}

// BERT's "control char" check: categories Cc/Cf, EXCEPT \t\n\r which are whitespace.
function isControl(ch) {
  if (ch === "\t" || ch === "\n" || ch === "\r") return false;
  const cp = ch.codePointAt(0);
  // Fast path for ASCII control.
  if (cp < 0x20 || cp === 0x7f) return true;
  // Unicode Cc/Cf ranges we care about. Full Cf detection needs a table; a
  // pragmatic subset covers the common cases (zero-width, bidi, BOM).
  if (cp >= 0x80 && cp <= 0x9f) return true;
  if (cp === 0x00ad) return true;
  if (cp >= 0x200b && cp <= 0x200f) return true;
  if (cp >= 0x202a && cp <= 0x202e) return true;
  if (cp >= 0x2060 && cp <= 0x2064) return true;
  if (cp >= 0x2066 && cp <= 0x206f) return true;
  if (cp === 0xfeff) return true;
  return false;
}

function isWhitespace(ch) {
  if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") return true;
  const cp = ch.codePointAt(0);
  // Unicode Zs + a few extras BERT treats as whitespace.
  if (cp === 0x00a0) return true;
  if (cp === 0x1680) return true;
  if (cp >= 0x2000 && cp <= 0x200a) return true;
  if (cp === 0x2028 || cp === 0x2029) return true;
  if (cp === 0x202f || cp === 0x205f || cp === 0x3000) return true;
  return false;
}

// Punctuation per BERT: ASCII punctuation chars PLUS anything in Unicode P* category.
// We approximate P* via a regex (\p{P}) which is widely supported in modern JS.
const PUNCT_RE = /\p{P}/u;
function isPunctuation(ch) {
  const cp = ch.codePointAt(0);
  // BERT treats these ASCII ranges as punctuation even if not in P* category.
  if ((cp >= 33 && cp <= 47) || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 126)) {
    return true;
  }
  return PUNCT_RE.test(ch);
}

// BertNormalizer: clean + handle_chinese + lowercase + NFD + drop Mn.
function bertNormalize(text) {
  let out = "";
  for (const ch of text) {
    if (isControl(ch)) continue;
    if (isWhitespace(ch)) {
      out += " ";
      continue;
    }
    const cp = ch.codePointAt(0);
    if (isChineseChar(cp)) {
      out += " " + ch + " ";
    } else {
      out += ch;
    }
  }
  // Lowercase (Unicode-aware).
  out = out.toLowerCase();
  // NFD + strip combining marks (category Mn).
  out = out.normalize("NFD").replace(/\p{M}/gu, "");
  return out;
}

// BertPreTokenizer: split on whitespace, then split off punctuation as its own token.
function bertPreTokenize(text) {
  const words = [];
  const parts = text.split(/\s+/);
  for (const p of parts) {
    if (!p) continue;
    let cur = "";
    for (const ch of p) {
      if (isPunctuation(ch)) {
        if (cur) {
          words.push(cur);
          cur = "";
        }
        words.push(ch);
      } else {
        cur += ch;
      }
    }
    if (cur) words.push(cur);
  }
  return words;
}

// WordPiece: greedy longest-match, ## prefix for continuation, whole-word UNK on failure.
function wordPiece(word, vocab, unkId, maxChars) {
  // Count codepoints, not UTF-16 units.
  let cpCount = 0;
  for (const _ of word) cpCount++;
  if (cpCount > maxChars) return [unkId];

  const out = [];
  let start = 0;
  const len = word.length;
  while (start < len) {
    let end = len;
    let matched = -1;
    while (end > start) {
      let sub = word.slice(start, end);
      if (start > 0) sub = "##" + sub;
      const id = vocab[sub];
      if (id !== undefined) {
        matched = id;
        break;
      }
      end--;
    }
    if (matched === -1) return [unkId];
    out.push(matched);
    start = end;
  }
  return out;
}

export function tokenize(text) {
  if (!state) throw new Error("embedder not initialized");
  const { vocab, unkId, maxChars } = state;
  const normalized = bertNormalize(text);
  const words = bertPreTokenize(normalized);
  const ids = [];
  for (const w of words) {
    const pieces = wordPiece(w, vocab, unkId, maxChars);
    for (const id of pieces) ids.push(id);
  }
  return ids;
}

// ---------- default loaders ----------

async function defaultLoadBinary(path) {
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
    const url = chrome.runtime.getURL(path);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
    return res.arrayBuffer();
  }
  throw new Error("no loadBinary provided and no chrome.runtime available");
}

async function defaultLoadText(path) {
  if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.getURL) {
    const url = chrome.runtime.getURL(path);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
    return res.text();
  }
  throw new Error("no loadText provided and no chrome.runtime available");
}
