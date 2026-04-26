import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const bgSource = readFileSync(
  join(__dirname, "../src/background.js"), "utf-8"
);

describe("Pool Refresh Performance", () => {
  it("POOL_TTL is 5 minutes (300000ms)", () => {
    expect(bgSource).toMatch(/POOL_TTL\s*=\s*300[_,]?000/);
  });

  it("NEG_CACHE_TTL_MS is synchronized at 5 minutes (300000ms)", () => {
    expect(bgSource).toMatch(/NEG_CACHE_TTL_MS\s*=\s*300[_,]?000/);
  });

  it("drainMarkets has maxPages parameter with default 10", () => {
    expect(bgSource).toMatch(/drainMarkets\s*\(\s*order\s*,\s*maxPages\s*=\s*10\s*\)/);
  });

  it("drainMarkets loops use maxPages cap", () => {
    expect(bgSource).toMatch(/page\s*<\s*maxPages/);
  });

  it("drainEvents function does not exist", () => {
    expect(bgSource).not.toMatch(/function\s+drainEvents/);
  });

  it("only volume24hr sort order is used", () => {
    expect(bgSource).toMatch(/drainMarkets\s*\(\s*["']volume24hr["']\s*\)/);
    expect(bgSource).not.toMatch(/drainMarkets\s*\(\s*["']liquidity["']\s*\)/);
    expect(bgSource).not.toMatch(/drainMarkets\s*\(\s*["']startDate["']\s*\)/);
  });

  it("negative cache cleared on pool refresh", () => {
    // negativeCache.clear() should appear inside refreshMarketPool
    const refreshFn = bgSource.match(
      /async function refreshMarketPool[\s\S]*?^}/m
    );
    expect(refreshFn).toBeTruthy();
    expect(refreshFn[0]).toContain("negativeCache.clear()");
  });
});
