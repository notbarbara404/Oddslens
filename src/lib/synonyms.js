// synonyms.js — Abbreviation/alias normalization for matching
// Applied BEFORE stemming in the pipeline: phrase replace -> word split -> normalize -> stem

// Multi-word phrase replacements (applied to raw text before word splitting)
const PHRASE_MAP = [
  [/\bsupreme court\b/gi, "scotus"],
  [/\bartificial intelligence\b/gi, "ai"],
  [/\bfederal reserve\b/gi, "fed"],
  [/\bunited nations\b/gi, "un"],
  [/\bunited states\b/gi, "us"],
  [/\beuropean union\b/gi, "eu"],
  [/\bworld health organization\b/gi, "who"],
  [/\binterest rate\b/gi, "rate"],
  [/\bclimate change\b/gi, "climate"],
  [/\bstock market\b/gi, "market"],
  [/\bwhite house\b/gi, "whitehouse"],
  [/\bwall street\b/gi, "wallstreet"],
  [/\bsaudi arabia\b/gi, "saudi"],
  [/\bnorth korea\b/gi, "dprk"],
  [/\bsouth korea\b/gi, "rok"],
  [/\bnew zealand\b/gi, "nz"],
];

// Single-word synonym -> canonical form
const SYNONYM_MAP = new Map([
  ["govt", "government"],
  ["gov", "government"],
  ["gop", "republican"],
  ["dems", "democrat"],
  ["dem", "democrat"],
  ["btc", "bitcoin"],
  ["eth", "ethereum"],
  ["crypto", "cryptocurrency"],
  ["scotus", "scotus"],
  ["potus", "president"],
  ["vpotus", "vicepresident"],
  ["sec", "securities"],
  ["doj", "justice"],
  ["dod", "defense"],
  ["cia", "intelligence"],
  ["fbi", "bureau"],
  ["nato", "nato"],
  ["gdp", "gdp"],
  ["cpi", "inflation"],
  ["ipo", "offering"],
  ["nft", "nft"],
  ["etf", "etf"],
  ["usd", "dollar"],
  ["eur", "euro"],
  ["gbp", "pound"],
  ["cny", "yuan"],
  ["uk", "britain"],
  ["pm", "primeminister"],
  ["hamas", "hamas"],
  ["isis", "isis"],
]);

export { PHRASE_MAP, SYNONYM_MAP };

export function applyPhraseSynonyms(text) {
  let result = text;
  for (const [pattern, replacement] of PHRASE_MAP) {
    result = result.replace(pattern, replacement);
  }
  return result;
}

export function normalizeSynonym(word) {
  return SYNONYM_MAP.get(word.toLowerCase()) || word;
}
