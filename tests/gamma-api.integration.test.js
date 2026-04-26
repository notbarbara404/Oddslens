import { describe, it, expect } from "vitest";

// Integration tests — hit real Gamma API
// These verify the API contract hasn't changed

const GAMMA_API = "https://gamma-api.polymarket.com";

describe("Gamma API Integration", () => {
  it("GET /events?tag_slug=politics returns valid events", async () => {
    const res = await fetch(`${GAMMA_API}/events?closed=false&active=true&limit=3&tag_slug=politics`);
    expect(res.ok).toBe(true);

    const events = await res.json();
    expect(Array.isArray(events)).toBe(true);
    expect(events.length).toBeGreaterThan(0);

    const ev = events[0];
    expect(ev).toHaveProperty("id");
    expect(ev).toHaveProperty("title");
    expect(ev).toHaveProperty("markets");
    expect(Array.isArray(ev.markets)).toBe(true);
  });

  it("GET /events?tag_slug=crypto returns crypto events", async () => {
    const res = await fetch(`${GAMMA_API}/events?closed=false&active=true&limit=3&tag_slug=crypto`);
    expect(res.ok).toBe(true);

    const events = await res.json();
    expect(Array.isArray(events)).toBe(true);
    expect(events.length).toBeGreaterThan(0);
  });

  it("GET /events with volume ordering works", async () => {
    const res = await fetch(`${GAMMA_API}/events?closed=false&active=true&limit=5&order=volume&ascending=false`);
    expect(res.ok).toBe(true);

    const events = await res.json();
    expect(events.length).toBeGreaterThan(0);

    // Each event should have markets
    for (const ev of events) {
      expect(ev.markets).toBeDefined();
    }
  });

  it("GET /markets returns valid market objects", async () => {
    const res = await fetch(`${GAMMA_API}/markets?closed=false&active=true&limit=3&order=volume24hr&ascending=false`);
    expect(res.ok).toBe(true);

    const markets = await res.json();
    expect(Array.isArray(markets)).toBe(true);
    expect(markets.length).toBeGreaterThan(0);

    const m = markets[0];
    // Verify expected fields exist
    expect(m).toHaveProperty("id");
    expect(m).toHaveProperty("question");
    expect(m).toHaveProperty("slug");
    expect(m).toHaveProperty("outcomePrices");
    expect(m).toHaveProperty("volume");
    expect(m).toHaveProperty("liquidity");
    expect(m).toHaveProperty("clobTokenIds");
  });

  it("market outcomePrices are parseable", async () => {
    const res = await fetch(`${GAMMA_API}/markets?closed=false&active=true&limit=1&order=volume24hr&ascending=false`);
    const markets = await res.json();
    const m = markets[0];

    const prices = typeof m.outcomePrices === "string" ? JSON.parse(m.outcomePrices) : m.outcomePrices;
    expect(Array.isArray(prices)).toBe(true);
    expect(prices.length).toBeGreaterThanOrEqual(2);

    const yes = parseFloat(prices[0]);
    const no = parseFloat(prices[1]);
    expect(yes).toBeGreaterThanOrEqual(0);
    expect(yes).toBeLessThanOrEqual(1);
    expect(no).toBeGreaterThanOrEqual(0);
    expect(no).toBeLessThanOrEqual(1);
  });

  it("paginated fetch works (offset)", async () => {
    const page1 = await fetch(`${GAMMA_API}/markets?closed=false&active=true&limit=2&offset=0&order=volume24hr&ascending=false`);
    const page2 = await fetch(`${GAMMA_API}/markets?closed=false&active=true&limit=2&offset=2&order=volume24hr&ascending=false`);

    const m1 = await page1.json();
    const m2 = await page2.json();

    expect(m1.length).toBe(2);
    expect(m2.length).toBe(2);

    // Pages should have different markets
    expect(m1[0].id).not.toBe(m2[0].id);
  });

  it("tag_slug=sports returns sports events", async () => {
    const res = await fetch(`${GAMMA_API}/events?closed=false&active=true&limit=3&tag_slug=sports`);
    expect(res.ok).toBe(true);

    const events = await res.json();
    expect(Array.isArray(events)).toBe(true);
    // Sports might have fewer events, but API should still respond
  });
});
