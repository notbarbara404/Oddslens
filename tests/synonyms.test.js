import { describe, it, expect } from "vitest";
import { applyPhraseSynonyms, normalizeSynonym } from "../src/lib/synonyms.js";

describe("applyPhraseSynonyms", () => {
  it("replaces 'supreme court' with 'scotus'", () => {
    expect(applyPhraseSynonyms("The Supreme Court ruled today")).toBe("The scotus ruled today");
  });

  it("replaces 'artificial intelligence' with 'ai'", () => {
    expect(applyPhraseSynonyms("Artificial Intelligence is changing the world")).toBe("ai is changing the world");
  });

  it("replaces 'federal reserve' with 'fed'", () => {
    expect(applyPhraseSynonyms("Federal Reserve raises rates")).toBe("fed raises rates");
  });

  it("replaces 'united nations' with 'un'", () => {
    expect(applyPhraseSynonyms("United Nations assembly")).toBe("un assembly");
  });

  it("is case insensitive", () => {
    expect(applyPhraseSynonyms("SUPREME COURT ruling")).toBe("scotus ruling");
  });

  it("handles multiple phrases in same text", () => {
    const result = applyPhraseSynonyms("Federal Reserve and Supreme Court");
    expect(result).toBe("fed and scotus");
  });

  it("leaves text unchanged when no phrases match", () => {
    const text = "Bitcoin price surges today";
    expect(applyPhraseSynonyms(text)).toBe(text);
  });
});

describe("normalizeSynonym", () => {
  it("maps govt to government", () => {
    expect(normalizeSynonym("govt")).toBe("government");
  });

  it("maps gop to republican", () => {
    expect(normalizeSynonym("gop")).toBe("republican");
  });

  it("maps btc to bitcoin", () => {
    expect(normalizeSynonym("btc")).toBe("bitcoin");
  });

  it("maps dems to democrat", () => {
    expect(normalizeSynonym("dems")).toBe("democrat");
  });

  it("returns word unchanged when no synonym exists", () => {
    expect(normalizeSynonym("filibuster")).toBe("filibuster");
  });

  it("is case insensitive", () => {
    expect(normalizeSynonym("GOVT")).toBe("government");
    expect(normalizeSynonym("BTC")).toBe("bitcoin");
  });

  it("maps potus to president", () => {
    expect(normalizeSynonym("potus")).toBe("president");
  });

  it("maps uk to britain", () => {
    expect(normalizeSynonym("uk")).toBe("britain");
  });
});
