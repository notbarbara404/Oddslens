import { describe, it, expect } from "vitest";
import { computeMatchScore, computeLexicalScore, shouldAcceptMatch } from "../src/lib/matching.js";

describe("computeMatchScore", () => {
  it("returns high score for closely related text and market", () => {
    const score = computeMatchScore(
      "Trump announces new tariffs on Chinese imports",
      "Will Trump impose tariffs on China by 2025?"
    );
    expect(score).toBeGreaterThan(0.35);
  });

  it("returns low score for unrelated text and market", () => {
    const score = computeMatchScore(
      "Lakers win the NBA championship in overtime",
      "Will Bitcoin reach $100,000 by end of 2025?"
    );
    expect(score).toBeLessThan(0.1);
  });

  it("returns 0 for empty inputs", () => {
    expect(computeMatchScore("", "Will something happen?")).toBe(0);
    expect(computeMatchScore("Something happened", "")).toBe(0);
    expect(computeMatchScore("", "")).toBe(0);
  });

  it("handles exact match well", () => {
    const score = computeMatchScore(
      "Will Bitcoin reach $100,000?",
      "Will Bitcoin reach $100,000?"
    );
    expect(score).toBeGreaterThan(0.5);
  });

  it("scores partial overlap reasonably", () => {
    const score = computeMatchScore(
      "SpaceX Starship launch attempt from Boca Chica",
      "Will SpaceX successfully launch Starship to orbit?"
    );
    expect(score).toBeGreaterThan(0.2);
  });

  it("penalizes when tweet has many unrelated words", () => {
    const directScore = computeMatchScore(
      "Trump tariffs China",
      "Will Trump impose tariffs on China?"
    );
    const noisyScore = computeMatchScore(
      "I was watching TV and eating pizza when I heard Trump might do tariffs on China or something idk",
      "Will Trump impose tariffs on China?"
    );
    // Direct mention should score higher than noisy one
    expect(directScore).toBeGreaterThan(noisyScore);
  });

  it("is case insensitive", () => {
    const score1 = computeMatchScore("BITCOIN PRICE SURGE", "Will Bitcoin price increase?");
    const score2 = computeMatchScore("bitcoin price surge", "Will Bitcoin price increase?");
    expect(score1).toBe(score2);
  });

  it("ignores stop words in scoring", () => {
    const score = computeMatchScore(
      "the and but or if when where",
      "Will the market crash?"
    );
    expect(score).toBe(0);
  });

  it("keeps lexical guardrail for acceptance", () => {
    // Multi-word overlap: should pass
    const strongLexical = computeLexicalScore(
      "Trump will probably win the election next year",
      "Will Trump win election?"
    );
    expect(shouldAcceptMatch(0.5, strongLexical, 0.35)).toBe(true);

    // Single-word overlap: should fail the lexical floor
    const weakLexical = computeLexicalScore(
      "Trump says something might happen maybe",
      "Will Trump win election?"
    );
    expect(shouldAcceptMatch(0.5, weakLexical, 0.35)).toBe(false);

    // Very low lexical: always fail
    expect(shouldAcceptMatch(0.5, 0.1, 0.2)).toBe(false);
  });

  it("rejects incidental entity mentions in long tweets (Bannon/Trump false positive)", () => {
    // This is the exact false positive: tweet about Bannon/Epstein/Pope Francis
    // mentions "US President Donald Trump" only as a descriptor — NOT the subject.
    const tweet = "Steve Bannon, a former White House adviser to US President Donald Trump, discussed opposition strategies with convicted sex offender Jeffrey Epstein against Pope Francis, with Bannon saying he hoped to take down the pontiff, according to newly released files from the US";
    const market = "Trump out as President by March 31?";

    const lexical = computeLexicalScore(tweet, market);
    const score = lexical + 0.15; // approximate context boost

    // lexical should be heavily penalized: long tweet, short market, thin overlap
    expect(lexical).toBeLessThan(0.20);
    // Should NOT pass the acceptance check
    expect(shouldAcceptMatch(score, lexical, 0.35)).toBe(false);
  });

  it("still matches when tweet and market share the same subject", () => {
    // Tweet and market are BOTH about Trump leaving office — multi-word overlap
    const tweet = "Trump announces he will leave office before the March deadline";
    const market = "Trump out as President by March 31?";

    const lexical = computeLexicalScore(tweet, market);
    // 2+ word overlap (trump, march) — should produce a viable score
    expect(lexical).toBeGreaterThan(0.20);
  });

  it("penalizes short market questions matching long tweets on thin overlap", () => {
    const longTweet = "The Senate Judiciary Committee held hearings on immigration reform today with testimony from several former administration officials including people who served under President Biden and President Trump discussing border security and asylum policy changes";
    const shortMarket = "Trump wins 2028 election?";

    const lexical = computeLexicalScore(longTweet, shortMarket);
    // Only "trump" and possibly "election" overlap — should be penalized
    expect(lexical).toBeLessThan(0.25);
  });
});
