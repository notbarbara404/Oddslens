// matching.js — Bidirectional match scoring between tweet text and market questions
// Extracted from content.js for testability

import { STOP_WORDS } from "./filters.js";
import { stem } from "./stemmer.js";
import { applyPhraseSynonyms, normalizeSynonym } from "./synonyms.js";

function getWords(t) {
  return applyPhraseSynonyms(t).toLowerCase()
    .replace(/[^\w\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w))
    .map((w) => stem(normalizeSynonym(w)));
}

export function computeLexicalScore(tweetText, marketQuestion) {
  const tweetWords = getWords(tweetText);
  const marketWords = getWords(marketQuestion);

  if (marketWords.length === 0 || tweetWords.length === 0) return 0;

  const tweetSet = new Set(tweetWords);
  const marketSet = new Set(marketWords);

  // Count overlapping unique words
  let overlapCount = 0;
  for (const w of marketSet) {
    if (tweetSet.has(w)) overlapCount++;
  }

  // Single-word overlap on a long tweet is almost always noise
  if (overlapCount < 2) return overlapCount * 0.08;

  const marketRatio = overlapCount / marketSet.size;

  let tweetOverlap = 0;
  for (const w of tweetSet) {
    if (marketSet.has(w)) tweetOverlap++;
  }
  const tweetRatio = tweetOverlap / tweetSet.size;

  const rawScore = marketRatio * 0.65 + tweetRatio * 0.35;

  // Penalty 1: Short market question with thin overlap on a long tweet
  const shortMarketPenalty =
    (marketSet.size <= 4 && overlapCount <= 2 && tweetSet.size > 10) ? 0.55 : 1.0;

  // Penalty 2: Low tweet coverage — matching words are incidental context
  const tweetCoveragePenalty =
    (tweetSet.size > 12 && tweetRatio < 0.12) ? 0.55 : 1.0;

  return rawScore * shortMarketPenalty * tweetCoveragePenalty;
}

export function computeContextScore(tweetText, marketQuestion) {
  const text = `${tweetText} ${marketQuestion}`;
  let boost = 0;
  if (/\b(will|by|before|after|until|deadline|expected)\b/i.test(text)) boost += 0.06;
  if (/\b(election|senate|president|fed|bitcoin|crypto|tariff|ceasefire|trial|filibuster|scotus|nato|congress|impeach|recession|gdp|championship|super bowl|world cup|olympics)\b/i.test(text)) boost += 0.08;
  if (/\b(20\d{2}|%|\$)\b/.test(text)) boost += 0.04;
  if (/\b[A-Z][a-z]+ [A-Z][a-z]+\b/.test(tweetText)) boost += 0.03;
  return Math.min(boost, 0.2);
}

export function computeMatchScore(tweetText, marketQuestion) {
  const lexical = computeLexicalScore(tweetText, marketQuestion);
  if (lexical === 0) return 0;
  const context = computeContextScore(tweetText, marketQuestion);
  return Math.min(1, lexical + context);
}

export function shouldAcceptMatch(score, lexical, threshold) {
  if (score < threshold) return false;
  // Minimum lexical floor: reject matches that rely on context boost
  // with weak word overlap (catches incidental entity mentions)
  if (lexical < 0.20) return false;
  if (threshold <= 0.25 && lexical < 0.25) return false;
  return true;
}

export function rankMarketsForText(tweetText, markets) {
  const ranked = [];
  for (const market of markets) {
    const lexical = computeLexicalScore(tweetText, market.question || "");
    const score = lexical + computeContextScore(tweetText, market.question || "");
    ranked.push({
      market,
      lexical,
      score: Math.min(1, score),
    });
  }
  ranked.sort((a, b) => b.score - a.score);
  return ranked;
}
