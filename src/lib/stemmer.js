// stemmer.js — Lightweight Porter-style suffix stripper for matching
// Both tweet words and market words get stemmed, so consistency > perfection
// Two-pass: "elections" -> "election" -> "elect"

const SUFFIXES = [
  [/izing$/, "ize"],
  [/ising$/, "ise"],
  [/ation$/, "ate"],
  [/tion$/,  "t"],
  [/sion$/,  "s"],
  [/ment$/,  ""],
  [/ness$/,  ""],
  [/ings$/,  ""],
  [/ing$/,   ""],
  [/ies$/,   "y"],
  [/ied$/,   "y"],
  [/ves$/,   "f"],
  [/ses$/,   "s"],
  [/es$/,    ""],
  [/ed$/,    ""],
  [/s$/,     ""],
  [/ize$/,   ""],
  [/ise$/,   ""],
  [/e$/,     ""],
];

const MIN_WORD = 4;
const MIN_STEM = 3;

export function stem(word) {
  if (!word || word.length < MIN_WORD) return word;
  let w = word.toLowerCase();
  for (let pass = 0; pass < 2; pass++) {
    let changed = false;
    for (const [suffix, replacement] of SUFFIXES) {
      if (suffix.test(w)) {
        const stemmed = w.replace(suffix, replacement);
        if (stemmed.length >= MIN_STEM) {
          w = stemmed;
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }
  return w;
}
