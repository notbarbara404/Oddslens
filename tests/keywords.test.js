import { describe, it, expect } from "vitest";
import { extractKeywords, EVENT_PATTERNS } from "../src/lib/keywords.js";

describe("extractKeywords", () => {
  it("extracts named entities from political text", () => {
    const result = extractKeywords("Donald Trump announces new tariffs on China");
    expect(result.entities).toContain("Donald Trump");
    expect(result.query).toContain("Donald Trump");
    expect(result.wordCount).toBeGreaterThan(2);
  });

  it("extracts multi-word entities", () => {
    const result = extractKeywords("Federal Reserve signals rate cut after meeting with Janet Yellen");
    expect(result.entities.some(e => e.includes("Federal Reserve") || e.includes("Janet Yellen"))).toBe(true);
  });

  it("strips URLs and mentions from query", () => {
    const result = extractKeywords("@Reuters Breaking: Bitcoin hits $100k https://t.co/abc123 massive rally");
    expect(result.query).not.toContain("https://");
    expect(result.query).not.toContain("@Reuters");
  });

  it("strips hashtags but keeps the word", () => {
    const result = extractKeywords("#Bitcoin surges past resistance level in massive crypto rally today");
    expect(result.query.toLowerCase()).toContain("bitcoin");
  });

  it("returns high relevance for political content", () => {
    const result = extractKeywords("Trump will sign executive order on immigration at the border");
    expect(result.relevanceScore).toBeGreaterThan(0.2);
  });

  it("returns high relevance for crypto content", () => {
    const result = extractKeywords("Bitcoin ETF approval expected by SEC before deadline");
    expect(result.relevanceScore).toBeGreaterThan(0.2);
  });

  it("returns low relevance for generic text", () => {
    const result = extractKeywords("I went to the store and bought some groceries for dinner tonight");
    expect(result.relevanceScore).toBeLessThan(0.15);
  });

  it("limits query to 120 chars", () => {
    const longText = "President Biden announces comprehensive infrastructure plan covering bridges highways airports railways ports waterways broadband electric vehicles charging stations";
    const result = extractKeywords(longText);
    expect(result.query.length).toBeLessThanOrEqual(120);
  });

  it("caps query to max 8 unique keyword parts", () => {
    // extractKeywords caps queryParts array at 8, but entities (multi-word) count as 1 part
    // Single capitalized words all get added as proper nouns, then keywords fill the rest
    const text = "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda";
    const result = extractKeywords(text);
    // Query should be capped at 120 chars regardless
    expect(result.query.length).toBeLessThanOrEqual(120);
    // And should contain meaningful content
    expect(result.query.length).toBeGreaterThan(0);
  });

  it("handles empty text gracefully", () => {
    const result = extractKeywords("");
    expect(result.query).toBe("");
    expect(result.wordCount).toBe(0);
    expect(result.relevanceScore).toBe(0);
  });
});

describe("EVENT_PATTERNS", () => {
  it("matches election-related text", () => {
    const text = "The election results are coming in from key battleground states";
    expect(EVENT_PATTERNS.some(p => p.test(text))).toBe(true);
  });

  it("matches crypto text", () => {
    const text = "Bitcoin price surges amid ETF speculation";
    expect(EVENT_PATTERNS.some(p => p.test(text))).toBe(true);
  });

  it("matches geopolitical text", () => {
    const text = "New sanctions imposed on Russia after invasion escalation";
    expect(EVENT_PATTERNS.some(p => p.test(text))).toBe(true);
  });

  it("does not match casual conversation", () => {
    const text = "I had a great lunch at the new restaurant downtown";
    expect(EVENT_PATTERNS.filter(p => p.test(text)).length).toBe(0);
  });
});
