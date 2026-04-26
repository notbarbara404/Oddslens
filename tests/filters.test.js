import { describe, it, expect } from "vitest";
import { isJunkText, STOP_WORDS } from "../src/lib/filters.js";

describe("isJunkText", () => {
  // --- Should be JUNK (return true) ---
  const junkTexts = [
    ["short text", "lol"],
    ["meme opener", "bruh moment"],
    ["wtf opener", "wtf is this"],
    ["emoji spam", "😭😭😭 I can't even"],
    ["we're cooked", "We're cooked chat"],
    ["ratio", "ratio + L + cope"],
    ["just a mention", "@elonmusk"],
    ["too short after cleanup", "ok sure https://t.co/abc123"],
    ["no letters", "123 456 789!!!"],
    ["this is crazy", "this is crazy"],
    ["no way", "no way bro"],
    ["empty-ish", "   "],
    ["only stop words", "the and but or if when"],
    ["short casual", "damn that's wild"],
  ];

  for (const [label, text] of junkTexts) {
    it(`filters junk: ${label}`, () => {
      expect(isJunkText(text)).toBe(true);
    });
  }

  // --- Should NOT be junk (return false) ---
  const validTexts = [
    ["political news", "Trump announces new tariffs on Chinese imports effective immediately"],
    ["crypto news", "Bitcoin surges past $100,000 as institutional investors pile in"],
    ["sports headline", "Lakers defeat Celtics in overtime thriller at Madison Square Garden"],
    ["election news", "Senate passes bipartisan infrastructure bill with 68 votes"],
    ["tech news", "OpenAI releases GPT-5 with significant reasoning improvements"],
    ["market news", "Federal Reserve signals interest rate cut in September meeting"],
    ["geopolitics", "Ukraine and Russia agree to temporary ceasefire in eastern regions"],
    ["science", "NASA confirms successful Artemis mission landing on lunar surface"],
    ["real tweet", "Breaking: Supreme Court rules on presidential immunity case"],
    ["finance", "Apple stock hits all-time high after record quarterly earnings report"],
    ["immigration", "Senate passes bipartisan immigration reform bill with 64 votes"],
  ];

  for (const [label, text] of validTexts) {
    it(`passes valid: ${label}`, () => {
      expect(isJunkText(text)).toBe(false);
    });
  }
});

describe("STOP_WORDS", () => {
  it("contains common English stop words", () => {
    expect(STOP_WORDS.has("the")).toBe(true);
    expect(STOP_WORDS.has("and")).toBe(true);
    expect(STOP_WORDS.has("is")).toBe(true);
  });

  it("contains social media stop words", () => {
    expect(STOP_WORDS.has("rt")).toBe(true);
    expect(STOP_WORDS.has("lol")).toBe(true);
    expect(STOP_WORDS.has("thread")).toBe(true);
  });

  it("does not contain meaningful words", () => {
    expect(STOP_WORDS.has("trump")).toBe(false);
    expect(STOP_WORDS.has("bitcoin")).toBe(false);
    expect(STOP_WORDS.has("election")).toBe(false);
  });
});
