// Download sentence-transformers/static-retrieval-mrl-en-v1 from HuggingFace,
// MRL-slice the embedding matrix to 256 dims, per-dim int8 quantize, and emit
// the compact binary + tokenizer JSON that src/lib/local-embedder.js consumes.
//
// Zero deps — pure Node (fetch + fs). Run once per model version:
//   node tools/convert-model.mjs
//
// Output:
//   oddslens-extension/models/weights.bin
//   oddslens-extension/models/tokenizer.json
//
// weights.bin layout (little-endian):
//   [0..4)              magic "OLE1"
//   [4..8)              uint32 vocab_size
//   [8..12)             uint32 dim
//   [12..12+4*dim)      float32[dim] per-dimension scale
//   [12+4*dim..end)     int8[vocab_size * dim] row-major embeddings

import { mkdirSync, writeFileSync } from "fs";
import { fileURLToPath } from "url";
import { dirname, resolve } from "path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = resolve(__dirname, "..", "models");
const MODEL_ID = "sentence-transformers/static-retrieval-mrl-en-v1";
const TARGET_DIM = 256;
const BASE = `https://huggingface.co/${MODEL_ID}/resolve/main/0_StaticEmbedding`;

async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return res.text();
}

// safetensors: [u64 header_len][JSON header][raw tensor data].
function parseSafetensors(buf) {
  const headerLen = Number(buf.readBigUInt64LE(0));
  const headerJson = buf.slice(8, 8 + headerLen).toString("utf8");
  const header = JSON.parse(headerJson);
  const dataStart = 8 + headerLen;
  return { header, dataStart, buf };
}

function extractEmbeddingWeight({ header, dataStart, buf }) {
  // Find the tensor by suffix — different checkpoints nest it under
  // "embedding.weight" or "0_StaticEmbedding.embedding.weight" etc.
  const keys = Object.keys(header).filter((k) => k !== "__metadata__");
  const embKey = keys.find((k) => k.endsWith("embedding.weight")) || keys[0];
  const meta = header[embKey];
  const [start, end] = meta.data_offsets;
  const slice = buf.slice(dataStart + start, dataStart + end);
  const [vocabSize, dim] = meta.shape;

  let arr;
  if (meta.dtype === "F32") {
    arr = new Float32Array(slice.buffer, slice.byteOffset, (end - start) / 4);
  } else if (meta.dtype === "F16") {
    const u16 = new Uint16Array(slice.buffer, slice.byteOffset, (end - start) / 2);
    arr = new Float32Array(u16.length);
    for (let i = 0; i < u16.length; i++) arr[i] = fp16ToFp32(u16[i]);
  } else if (meta.dtype === "BF16") {
    const u16 = new Uint16Array(slice.buffer, slice.byteOffset, (end - start) / 2);
    arr = new Float32Array(u16.length);
    // bf16 -> fp32: upper 16 bits of fp32.
    const buf4 = new ArrayBuffer(4);
    const view = new DataView(buf4);
    for (let i = 0; i < u16.length; i++) {
      view.setUint16(0, u16[i], false); // big-endian: bf16 goes in high half
      view.setUint16(2, 0, false);
      arr[i] = view.getFloat32(0, false);
    }
  } else {
    throw new Error(`unsupported dtype: ${meta.dtype}`);
  }
  return { tensor: arr, vocabSize, dim, tensorKey: embKey };
}

function fp16ToFp32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 0x1f) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function sliceAndQuantize(tensor, vocabSize, fullDim, targetDim) {
  // Per-dim symmetric int8 quantization on the sliced columns.
  const colMax = new Float32Array(targetDim);
  for (let i = 0; i < vocabSize; i++) {
    const row = i * fullDim;
    for (let d = 0; d < targetDim; d++) {
      const v = Math.abs(tensor[row + d]);
      if (v > colMax[d]) colMax[d] = v;
    }
  }
  const scale = new Float32Array(targetDim);
  for (let d = 0; d < targetDim; d++) scale[d] = (colMax[d] || 1) / 127;

  const quantized = new Int8Array(vocabSize * targetDim);
  for (let i = 0; i < vocabSize; i++) {
    const srcRow = i * fullDim;
    const dstRow = i * targetDim;
    for (let d = 0; d < targetDim; d++) {
      const q = Math.round(tensor[srcRow + d] / scale[d]);
      quantized[dstRow + d] = q < -127 ? -127 : q > 127 ? 127 : q;
    }
  }
  return { scale, quantized };
}

function writeWeightsBin(path, vocabSize, dim, scale, quantized) {
  const headerBytes = 12;
  const scaleBytes = 4 * dim;
  const buf = Buffer.alloc(headerBytes + scaleBytes + quantized.length);
  buf.write("OLE1", 0, 4, "ascii");
  buf.writeUInt32LE(vocabSize, 4);
  buf.writeUInt32LE(dim, 8);
  Buffer.from(scale.buffer, scale.byteOffset, scaleBytes).copy(buf, headerBytes);
  Buffer.from(quantized.buffer, quantized.byteOffset, quantized.length).copy(buf, headerBytes + scaleBytes);
  writeFileSync(path, buf);
  return buf.length;
}

function extractVocab(tokenizerJsonText) {
  const tok = JSON.parse(tokenizerJsonText);
  const vocab = tok?.model?.vocab;
  if (!vocab || typeof vocab !== "object") {
    throw new Error("tokenizer.json: model.vocab missing or unexpected shape");
  }
  // [UNK] id defaults to 100 for bert-base-uncased.
  const unkId = vocab["[UNK]"] ?? 100;
  return { vocab, unkId };
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  console.log(`[convert] fetching ${BASE}/model.safetensors ...`);
  const stBuf = await fetchBuffer(`${BASE}/model.safetensors`);
  console.log(`[convert] got ${(stBuf.length / 1024 / 1024).toFixed(1)} MB`);

  const parsed = parseSafetensors(stBuf);
  const { tensor, vocabSize, dim: fullDim, tensorKey } = extractEmbeddingWeight(parsed);
  console.log(`[convert] tensor "${tensorKey}" shape=[${vocabSize}, ${fullDim}]`);
  if (TARGET_DIM > fullDim) throw new Error(`TARGET_DIM=${TARGET_DIM} > fullDim=${fullDim}`);

  console.log(`[convert] slicing to ${TARGET_DIM} dims, quantizing to int8 per-dim ...`);
  const { scale, quantized } = sliceAndQuantize(tensor, vocabSize, fullDim, TARGET_DIM);
  let mn = Infinity, mx = -Infinity;
  for (const s of scale) { if (s < mn) mn = s; if (s > mx) mx = s; }
  console.log(`[convert] scale range [${mn.toExponential(3)}, ${mx.toExponential(3)}]`);

  const binPath = resolve(OUT_DIR, "weights.bin");
  const binSize = writeWeightsBin(binPath, vocabSize, TARGET_DIM, scale, quantized);
  console.log(`[convert] wrote ${binPath} (${(binSize / 1024 / 1024).toFixed(2)} MB)`);

  console.log(`[convert] fetching ${BASE}/tokenizer.json ...`);
  const tokText = await fetchText(`${BASE}/tokenizer.json`);
  const { vocab, unkId } = extractVocab(tokText);

  const tokOut = {
    vocab,
    unk_token: "[UNK]",
    unk_token_id: unkId,
    do_lower_case: true,
    strip_accents: true,
    handle_chinese_chars: true,
    continuing_subword_prefix: "##",
    max_input_chars_per_word: 100,
    model_id: MODEL_ID,
    dim: TARGET_DIM,
    vocab_size: vocabSize,
  };
  const tokPath = resolve(OUT_DIR, "tokenizer.json");
  writeFileSync(tokPath, JSON.stringify(tokOut));
  console.log(`[convert] wrote ${tokPath} (${Object.keys(vocab).length} tokens)`);

  console.log("[convert] done.");
}

main().catch((e) => { console.error(e); process.exit(1); });
