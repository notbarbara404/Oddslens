// keywords.js — NLP keyword extraction and event pattern matching
// Reconciled: lib/ structure + content.js improvements (phrase synonyms, stemming, extra patterns)

import { STOP_WORDS } from "./filters.js";
import { stem } from "./stemmer.js";
import { applyPhraseSynonyms, normalizeSynonym } from "./synonyms.js";

export const EVENT_PATTERNS = [
  /\b(will|won't|going to|expected to|likely to|set to|plans? to)\b/i,
  /\b(election|vote|poll|ballot|primary|caucus|referendum)\b/i,
  /\b(president|congress|senate|governor|mayor|minister)\b/i,
  /\b(war|conflict|invasion|ceasefire|peace|sanctions?)\b/i,
  /\b(fed|interest rate|inflation|recession|gdp|tariff)\b/i,
  /\b(bitcoin|btc|ethereum|eth|crypto|defi)\b/i,
  /\b(ai|artificial intelligence|openai|gpt|chatgpt|anthropic)\b/i,
  /\b(spacex|nasa|launch|mars|moon|starship)\b/i,
  /\b(championship|super bowl|world cup|olympics|finals)\b/i,
  /\b(ban|legalize|approve|reject|pass|sign|veto)\b/i,
  /\b(trump|biden|harris|desantis|musk|putin|zelensky|xi)\b/i,
  /\b(deadline|by \d{4}|before|end of|until)\b/i,
  /\b(percent|%|odds|chance|probability|forecast)\b/i,
  /\b(deal|merger|acquisition|ipo|stock|market)\b/i,
  /\b(deport|immigration|border|asylum|migrant)\b/i,
  /\b(indictment|trial|verdict|guilty|acquit|lawsuit)\b/i,
  /\b(resign|impeach|step down|fired|appointed)\b/i,
  /\b(outbreak|pandemic|vaccine|fda|approval)\b/i,
  // 6 extra patterns from content.js
  /\b(filibuster|cloture|reconciliation|govt?\s*shutdown|debt ceiling|sequester)\b/i,
  /\b(supreme court|scotus|ruling|overturn|unconstitutional|executive order)\b/i,
  /\b(nato|treaty|summit|diplomacy|alliance|united nations|ceasefire)\b/i,
  /\b(abortion|roe|gun control|second amendment|climate change|healthcare|minimum wage)\b/i,
  /\b(confirmation|nomination|cabinet|bipartisan|hearing|subpoena|contempt)\b/i,
  /\b(speaker|majority leader|minority leader|whip|caucus|gerrymander|redistrict)\b/i,
];

export function extractKeywords(text) {
  // Apply phrase synonyms before cleaning (content.js improvement)
  let clean = applyPhraseSynonyms(text)
    .replace(/https?:\/\/\S+/g, "")
    .replace(/@\w+/g, "")
    .replace(/#(\w+)/g, "$1")
    .replace(/[^\w\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Named entities (capitalized multi-word)
  const entities = [];
  const entityRe = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/g;
  let m;
  while ((m = entityRe.exec(text)) !== null) {
    entities.push(m[1]);
  }

  // Single capitalized words (proper nouns)
  const properNouns = [];
  const pnRe = /(?:^|[.!?]\s+)\w+|\b([A-Z][a-z]{2,})\b/g;
  while ((m = pnRe.exec(clean)) !== null) {
    if (m[1] && !STOP_WORDS.has(m[1].toLowerCase())) {
      properNouns.push(m[1]);
    }
  }

  // Significant words — synonyms + stemmed, sorted by length (longer = more specific/topical)
  const words = clean.split(/\s+/).filter((w) => {
    const l = w.toLowerCase().replace(/[^a-z]/g, "");
    return l.length > 2 && !STOP_WORDS.has(l) && !/^\d+$/.test(w);
  }).map((w) => stem(normalizeSynonym(w.toLowerCase())));
  words.sort((a, b) => b.length - a.length);

  // Relevance score from event patterns
  let relevanceScore = 0;
  for (const pattern of EVENT_PATTERNS) {
    if (pattern.test(text)) relevanceScore += 0.12;
  }
  relevanceScore += entities.length * 0.1;
  relevanceScore = Math.min(relevanceScore, 1.0);

  // Build query: entities > proper nouns > keywords
  const queryParts = [...entities];
  const seen = new Set(entities.map((e) => e.toLowerCase()));

  for (const pn of properNouns) {
    if (!seen.has(pn.toLowerCase())) {
      queryParts.push(pn);
      seen.add(pn.toLowerCase());
    }
  }

  for (const w of words) {
    if (!seen.has(w.toLowerCase())) {
      queryParts.push(w);
      seen.add(w.toLowerCase());
    }
    if (queryParts.length >= 10) break;
  }

  const query = queryParts.join(" ").slice(0, 120);

  return { query, relevanceScore, entities, wordCount: words.length };
}
