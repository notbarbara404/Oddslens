// golden-matching.test.js — Deterministic golden test set for the matching pipeline
// 27 tweet/market pairs: 15 positive (shouldMatch=true), 12 negative (shouldMatch=false)
// No network calls — all data is hardcoded snapshot pairs.

import { describe, it, expect } from "vitest";
import { computeLexicalScore, computeMatchScore, shouldAcceptMatch } from "../src/lib/matching.js";
import { extractKeywords } from "../src/lib/keywords.js";
import { isJunkText } from "../src/lib/filters.js";

const THRESHOLD = 0.35;

// ─────────────────────────────────────────────────────────────
// GOLDEN TEST SET
// ─────────────────────────────────────────────────────────────

const GOLDEN_SET = [
  // ═══════════════════════════════════════════════════════════
  // POSITIVE CASES (shouldMatch: true)
  // ═══════════════════════════════════════════════════════════

  // --- Politics ---
  {
    id: "P01",
    category: "politics",
    tweet: "Trump just announced 25% tariffs on all imports from Mexico and Canada, effective next month. This is going to shake up NAFTA trade.",
    market: "Will Trump impose new tariffs on Mexico by 2026?",
    shouldMatch: true,
  },
  {
    id: "P02",
    category: "politics",
    tweet: "Senate votes 52-48 to confirm new Supreme Court justice, ending months of contentious hearings",
    market: "Will the Senate confirm Biden's Supreme Court nominee?",
    shouldMatch: true,
  },
  {
    id: "P03",
    category: "politics",
    tweet: "Breaking: Biden signs executive order on immigration reform, creating new pathway for DACA recipients",
    market: "Will Biden sign an executive order on immigration in 2026?",
    shouldMatch: true,
  },
  {
    id: "P04",
    category: "politics",
    tweet: "House votes to impeach the president for the second time, sending articles to the Senate for trial",
    market: "Will the House vote to impeach the president?",
    shouldMatch: true,
  },

  // --- Crypto ---
  {
    id: "P05",
    category: "crypto",
    tweet: "Bitcoin just broke through $100,000 for the first time ever! Massive volume on all exchanges. Crypto Twitter is going wild.",
    market: "Will Bitcoin reach $100,000 by end of 2026?",
    shouldMatch: true,
  },
  {
    id: "P06",
    category: "crypto",
    tweet: "SEC officially approves spot Ethereum ETF applications from BlackRock and Fidelity. ETH pumping 15% on the news.",
    market: "Will the SEC approve a spot Ethereum ETF?",
    shouldMatch: true,
  },
  {
    id: "P07",
    category: "crypto",
    tweet: "Congress passes bipartisan crypto regulation bill establishing clear rules for digital asset exchanges and stablecoins",
    market: "Will Congress pass cryptocurrency regulation in 2026?",
    shouldMatch: true,
  },

  // --- Sports ---
  {
    id: "P08",
    category: "sports",
    tweet: "Chiefs defeat the Eagles 31-27 in Super Bowl LIX! Mahomes wins his 4th ring and cements his legacy as the GOAT.",
    market: "Will the Kansas City Chiefs win Super Bowl LIX?",
    shouldMatch: true,
  },
  {
    id: "P09",
    category: "sports",
    tweet: "Celtics sweep the Nuggets 4-0 in the NBA Finals. Tatum wins Finals MVP with a 40-point performance in Game 4.",
    market: "Will the Boston Celtics win the 2026 NBA Championship?",
    shouldMatch: true,
  },
  {
    id: "P10",
    category: "sports",
    tweet: "Messi scores a hat trick as Argentina advances to the World Cup final after crushing Brazil 4-1 in the semifinal",
    market: "Will Argentina win the 2026 FIFA World Cup?",
    shouldMatch: true,
  },

  // --- World Events ---
  {
    id: "P11",
    category: "world-events",
    tweet: "Historic ceasefire agreement reached between Israel and Hamas after months of negotiations in Qatar. Both sides to release hostages.",
    market: "Will Israel and Hamas agree to a ceasefire before April 2026?",
    shouldMatch: true,
  },
  {
    id: "P12",
    category: "world-events",
    tweet: "NATO summit in Madrid concludes with Finland and Sweden formally joining the alliance, expanding to 34 member nations",
    market: "Will NATO expand its membership in 2026?",
    shouldMatch: true,
  },
  {
    id: "P13",
    category: "world-events",
    tweet: "Russia and Ukraine sign preliminary peace framework at UN General Assembly. Ceasefire to begin within 72 hours.",
    market: "Will Russia and Ukraine reach a peace deal by 2027?",
    shouldMatch: true,
  },

  // --- Economics ---
  {
    id: "P14",
    category: "economics",
    tweet: "Federal Reserve cuts interest rates by 50 basis points in surprise move. Powell says inflation has been defeated.",
    market: "Will the Fed cut interest rates by more than 25 basis points at the next meeting?",
    shouldMatch: true,
  },
  {
    id: "P15",
    category: "economics",
    tweet: "Economy enters recession territory as GDP contracts for second consecutive quarter. Unemployment rising, consumer spending falling sharply.",
    market: "Will the US economy enter a recession in 2026?",
    shouldMatch: true,
  },

  // ═══════════════════════════════════════════════════════════
  // NEGATIVE CASES (shouldMatch: false)
  // ═══════════════════════════════════════════════════════════

  // --- Casual ---
  {
    id: "N01",
    category: "casual",
    tweet: "Just made the best pasta carbonara of my life. The secret is using guanciale instead of bacon and plenty of pecorino romano.",
    market: "Will Italy win the 2026 World Cup?",
    shouldMatch: false,
  },
  {
    id: "N02",
    category: "casual",
    tweet: "My cat just knocked over my coffee for the third time this week. Time to invest in a spill-proof mug I guess lol",
    market: "Will the S&P 500 reach 6000 by end of 2026?",
    shouldMatch: false,
  },
  {
    id: "N03",
    category: "casual",
    tweet: "Finally finished reading that 800 page novel. The ending was absolutely worth it. Highly recommend to everyone.",
    market: "Will a major tech company go bankrupt in 2026?",
    shouldMatch: false,
  },

  // --- Tangential ---
  {
    id: "N04",
    category: "tangential",
    tweet: "Trump played 18 holes at his Bedminster golf club today, shot a 72. Pretty impressive for his age honestly.",
    market: "Trump out as President by March 31?",
    shouldMatch: false,
  },
  {
    id: "N05",
    category: "tangential",
    tweet: "My friend named her new puppy Bitcoin because he's always going up and down the stairs. She's hilarious tbh",
    market: "Will Bitcoin reach $100,000 by end of 2026?",
    shouldMatch: false,
  },
  {
    id: "N06",
    category: "tangential",
    tweet: "Reading a great biography about the history of central banking in America. Fascinating how monetary policy thinking evolved from the gold standard era through the Great Depression.",
    market: "Will the Fed raise interest rates at the next meeting?",
    shouldMatch: false,
  },

  // --- Too Vague ---
  {
    id: "N07",
    category: "too-vague",
    tweet: "lmao no way",
    market: null,
    shouldMatch: false,
  },
  {
    id: "N08",
    category: "too-vague",
    tweet: "This is absolutely wild bruh",
    market: null,
    shouldMatch: false,
  },

  // --- Edge Cases ---
  {
    id: "N09",
    category: "edge-case",
    tweet: "Interesting thread on how prediction markets work. The concept of crowd wisdom applied to forecasting political outcomes has been studied since the 1800s.",
    market: "Will Polymarket reach 1 million users by 2027?",
    shouldMatch: false,
  },
  {
    id: "N10",
    category: "edge-case",
    tweet: "gm gm gm wagmi frens",
    market: null,
    shouldMatch: false,
  },
  {
    id: "N11",
    category: "tangential",
    tweet: "Steve Bannon, a former White House adviser to US President Donald Trump, discussed opposition strategies with convicted sex offender Jeffrey Epstein against Pope Francis",
    market: "Trump out as President by March 31?",
    shouldMatch: false,
  },
  {
    id: "N12",
    category: "casual",
    tweet: "Just watched a great documentary about the history of the Olympics. The stories from the 1936 Berlin games are incredible.",
    market: "Will the US win the most gold medals at the 2028 Olympics?",
    shouldMatch: false,
  },
];

// ─────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────

describe("Golden Matching Test Set", () => {

  // Individual pair tests
  describe("Positive pairs (shouldMatch: true)", () => {
    const positives = GOLDEN_SET.filter((p) => p.shouldMatch);

    for (const pair of positives) {
      it(`[${pair.id}] ${pair.category}: should match — ${pair.tweet.slice(0, 60)}...`, () => {
        const lexical = computeLexicalScore(pair.tweet, pair.market);
        const score = computeMatchScore(pair.tweet, pair.market);
        const accepted = shouldAcceptMatch(score, lexical, THRESHOLD);
        if (!accepted) {
          console.log(`  FAIL ${pair.id}: lexical=${lexical.toFixed(3)} score=${score.toFixed(3)} threshold=${THRESHOLD}`);
        }
        expect(accepted).toBe(true);
      });
    }
  });

  describe("Negative pairs (shouldMatch: false)", () => {
    const negatives = GOLDEN_SET.filter((p) => !p.shouldMatch);

    for (const pair of negatives) {
      it(`[${pair.id}] ${pair.category}: should NOT match — ${pair.tweet.slice(0, 60)}...`, () => {
        if (pair.market === null) {
          // No market — tweet should be junk or too vague for keyword extraction
          const junk = isJunkText(pair.tweet);
          const kw = extractKeywords(pair.tweet);
          const tooVague = kw.query.length < 15 || kw.wordCount < 3;
          expect(junk || tooVague).toBe(true);
        } else {
          const lexical = computeLexicalScore(pair.tweet, pair.market);
          const score = computeMatchScore(pair.tweet, pair.market);
          const accepted = shouldAcceptMatch(score, lexical, THRESHOLD);
          if (accepted) {
            console.log(`  FAIL ${pair.id}: lexical=${lexical.toFixed(3)} score=${score.toFixed(3)} threshold=${THRESHOLD} — false positive!`);
          }
          expect(accepted).toBe(false);
        }
      });
    }
  });

  // Aggregate metrics
  describe("Aggregate metrics", () => {
    it("achieves >= 80% recall and >= 70% precision", () => {
      let TP = 0, FP = 0, FN = 0, TN = 0;

      for (const pair of GOLDEN_SET) {
        if (pair.market === null) {
          // No market pairs: only count as TN if properly filtered
          const junk = isJunkText(pair.tweet);
          const kw = extractKeywords(pair.tweet);
          const tooVague = kw.query.length < 15 || kw.wordCount < 3;
          if (junk || tooVague) TN++;
          // If not filtered, it would go to search — but no market to match, so skip
          continue;
        }

        const lexical = computeLexicalScore(pair.tweet, pair.market);
        const score = computeMatchScore(pair.tweet, pair.market);
        const accepted = shouldAcceptMatch(score, lexical, THRESHOLD);

        if (pair.shouldMatch && accepted) TP++;
        else if (pair.shouldMatch && !accepted) FN++;
        else if (!pair.shouldMatch && accepted) FP++;
        else TN++;
      }

      const recall = TP / (TP + FN);
      const precision = TP / (TP + FP);

      console.log("\n══════════════════════════════════════");
      console.log("  GOLDEN TEST AGGREGATE METRICS");
      console.log("══════════════════════════════════════");
      console.log(`  TP: ${TP}  FP: ${FP}  FN: ${FN}  TN: ${TN}`);
      console.log(`  Recall:    ${(recall * 100).toFixed(1)}% (target >= 80%)`);
      console.log(`  Precision: ${(precision * 100).toFixed(1)}% (target >= 70%)`);
      console.log("══════════════════════════════════════\n");

      expect(recall).toBeGreaterThanOrEqual(0.80);
      expect(precision).toBeGreaterThanOrEqual(0.70);
    });
  });
});
