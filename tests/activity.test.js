import { describe, it, expect } from "vitest";
import { recordMatch, clearActivity } from "../src/lib/activity.js";

const baseState = () => ({
  recentMatches: [],
  hotFeed: [],
  matchCounts: {},
  matchCountDaily: 0,
});

const mkMatch = (overrides = {}) => ({
  id: "btc-150k",
  q: "Will BTC hit $150K?",
  yes: 62,
  url: "https://polymarket.com/btc",
  handle: "@Bloomberg",
  tweetUrl: "https://x.com/Bloomberg/status/123",
  ...overrides,
});

describe("recordMatch", () => {
  it("adds first match", () => {
    const state = baseState();
    const next = recordMatch(mkMatch(), state, 1000);
    expect(next.recentMatches.length).toBe(1);
    expect(next.recentMatches[0].id).toBe("btc-150k");
    expect(next.recentMatches[0].ts).toBe(1000);
    expect(next.matchCountDaily).toBe(1);
    expect(next.hotFeed.length).toBe(1);
    expect(next.matchCounts["btc-150k"].count).toBe(1);
  });

  it("dedups within 5-min window (same id + handle)", () => {
    const state = baseState();
    const s1 = recordMatch(mkMatch(), state, 1000);
    const s2 = recordMatch(mkMatch(), s1, 1000 + 60_000); // 1 min later
    // Dedup: nothing added
    expect(s2.recentMatches.length).toBe(1);
    expect(s2.matchCountDaily).toBe(1);
  });

  it("allows re-match after 5-min window", () => {
    const state = baseState();
    const s1 = recordMatch(mkMatch(), state, 1000);
    const s2 = recordMatch(mkMatch(), s1, 1000 + 6 * 60_000); // 6 min later
    expect(s2.recentMatches.length).toBe(2);
    expect(s2.matchCountDaily).toBe(2);
    expect(s2.matchCounts["btc-150k"].count).toBe(2);
  });

  it("different handles bypass dedup for same market", () => {
    const state = baseState();
    const s1 = recordMatch(mkMatch({ handle: "@a" }), state, 1000);
    const s2 = recordMatch(mkMatch({ handle: "@b" }), s1, 1500);
    expect(s2.recentMatches.length).toBe(2);
    expect(s2.matchCounts["btc-150k"].count).toBe(2);
  });

  it("caps recent matches at 20", () => {
    let state = baseState();
    for (let i = 0; i < 25; i++) {
      state = recordMatch(mkMatch({ id: `m${i}` }), state, i * 1000);
    }
    expect(state.recentMatches.length).toBe(20);
    // Most recent first
    expect(state.recentMatches[0].id).toBe("m24");
  });

  it("ranks hot feed by count + recency", () => {
    let state = baseState();
    // m-A: 3 hits across window
    state = recordMatch(mkMatch({ id: "mA" }), state, 1000);
    state = recordMatch(mkMatch({ id: "mA" }), state, 10 * 60_000); // 10 min
    state = recordMatch(mkMatch({ id: "mA" }), state, 20 * 60_000);
    // m-B: 2 hits
    state = recordMatch(mkMatch({ id: "mB" }), state, 5 * 60_000);
    state = recordMatch(mkMatch({ id: "mB" }), state, 30 * 60_000);
    // m-C: 1 hit
    state = recordMatch(mkMatch({ id: "mC" }), state, 40 * 60_000);

    expect(state.hotFeed[0].id).toBe("mA");
    expect(state.hotFeed[1].id).toBe("mB");
    expect(state.hotFeed[0].hot).toBe(true); // count>=3
    expect(state.hotFeed[1].hot).toBe(false);
  });

  it("prunes counts older than 24h", () => {
    let state = baseState();
    state = recordMatch(mkMatch({ id: "old" }), state, 0);
    // 25h later, new match — old should be pruned
    state = recordMatch(mkMatch({ id: "new" }), state, 25 * 60 * 60_000);
    expect(state.matchCounts.old).toBeUndefined();
    expect(state.matchCounts.new).toBeDefined();
  });

  it("ignores invalid input", () => {
    const state = baseState();
    expect(recordMatch(null, state)).toBe(state);
    expect(recordMatch({}, state)).toBe(state);
    expect(recordMatch({ id: "" }, state)).toBe(state);
  });

  it("clamps yes to 0..100", () => {
    const state = baseState();
    const s1 = recordMatch(mkMatch({ yes: 150 }), state, 1000);
    expect(s1.recentMatches[0].yes).toBe(100);
    const s2 = recordMatch(mkMatch({ id: "m2", yes: -50 }), s1, 2000);
    expect(s2.recentMatches[0].yes).toBe(0);
  });

  it("truncates long question", () => {
    const state = baseState();
    const longQ = "x".repeat(300);
    const next = recordMatch(mkMatch({ q: longQ }), state, 1000);
    expect(next.recentMatches[0].q.length).toBe(200);
  });
});

describe("clearActivity", () => {
  it("returns empty state", () => {
    const empty = clearActivity();
    expect(empty.recentMatches).toEqual([]);
    expect(empty.hotFeed).toEqual([]);
    expect(empty.matchCounts).toEqual({});
  });
});
