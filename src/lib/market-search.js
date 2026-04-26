// market-search.js — Client-side fuzzy market search logic
// Extracted from background.js for testability

import { stem } from "./stemmer.js";
import { normalizeSynonym, applyPhraseSynonyms } from "./synonyms.js";
import { parseOutcomePrices } from "./format.js";

export function normalizeMarket(m) {
  const words = applyPhraseSynonyms(m.question || "")
    .toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter(w => w.length > 2)
    .map(w => stem(normalizeSynonym(w)));

  const bigrams = [];
  for (let i = 0; i < words.length - 1; i++) {
    bigrams.push(words[i] + " " + words[i + 1]);
  }

  // Prefer the event-level slug (e.g. "next-us-x-iran-diplomatic-meeting")
  // over the market-level slug (e.g. "will-...-be-in-pakistan-295") so the
  // "Open on Polymarket" link lands on the full event page with all outcomes.
  const eventSlug = Array.isArray(m.events) && m.events[0]?.slug
    ? m.events[0].slug
    : null;
  const urlSlug = eventSlug || m.groupSlug || m.slug;

  return {
    id: m.id,
    conditionId: m.conditionId,
    question: m.question,
    slug: m.slug,
    groupSlug: m.groupSlug || eventSlug || m.slug,
    eventSlug,
    clobTokenIds: parseClobTokenIds(m.clobTokenIds),
    outcomePrices: parseOutcomePrices(m.outcomePrices),
    volume: m.volume,
    volumeNum: parseFloat(m.volume) || 0,
    liquidity: m.liquidity,
    endDate: m.endDate,
    image: m.image,
    description: m.description || "",
    outcomes: Array.isArray(m.outcomes) ? m.outcomes
      : m.outcomes ? JSON.parse(m.outcomes) : ["Yes", "No"],
    url: `https://polymarket.com/event/${urlSlug}`,
    _words: words,
    _bigrams: bigrams,
    _wordSet: new Set(words),
  };
}

export function searchInPool(query, marketPool) {
  const queryWords = query.toLowerCase().replace(/[^\w\s]/g, " ").split(/\s+/).filter(w => w.length > 2);
  if (!queryWords.length) return [];

  const scored = [];
  for (const m of marketPool) {
    let hits = 0;
    for (const qw of queryWords) {
      for (const mw of m._words) {
        if (mw.includes(qw) || qw.includes(mw)) { hits++; break; }
      }
    }
    if (hits > 0) {
      scored.push({ market: m, score: hits / queryWords.length });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).map(s => s.market);
}

function parseClobTokenIds(raw) {
  try {
    if (typeof raw === "string") return JSON.parse(raw);
    if (Array.isArray(raw)) return raw;
  } catch {}
  return [];
}

export { parseClobTokenIds };
