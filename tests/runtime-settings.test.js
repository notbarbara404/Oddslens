import { describe, it, expect } from "vitest";
import { DEFAULT_SETTINGS, sanitizeSettings, normalizeDailyCounters } from "../src/lib/settings.js";

describe("runtime settings", () => {
  it("uses defaults for missing fields", () => {
    const s = sanitizeSettings({});
    expect(s.scanIntervalMs).toBe(DEFAULT_SETTINGS.scanIntervalMs);
    expect(s.maxOverlays).toBe(DEFAULT_SETTINGS.maxOverlays);
    expect(s.scanMode).toBe("verified");
  });

  it("clamps unsafe numeric values", () => {
    const s = sanitizeSettings({
      scanIntervalMs: 10,
      maxOverlays: 999,
      llmMinConfidence: 2,
      minSignificantWords: 0,
    });
    expect(s.scanIntervalMs).toBeGreaterThanOrEqual(800);
    expect(s.maxOverlays).toBeLessThanOrEqual(40);
    expect(s.llmMinConfidence).toBeLessThanOrEqual(0.95);
    expect(s.minSignificantWords).toBeGreaterThanOrEqual(2);
  });

  it("normalizes lists and deduplicates accounts", () => {
    const s = sanitizeSettings({
      customAccounts: ["@Foo", "foo", "BAR", "", " @bar "],
    });
    expect(s.customAccounts).toEqual(["Foo", "BAR"]);
  });

  it("defaults evalMode to false and accepts boolean override", () => {
    const off = sanitizeSettings({});
    expect(off.evalMode).toBe(false);
    const on = sanitizeSettings({ evalMode: true });
    expect(on.evalMode).toBe(true);
    const bogus = sanitizeSettings({ evalMode: "yes" });
    expect(bogus.evalMode).toBe(false);
  });

  it("resets daily counters when date changes", () => {
    const s = normalizeDailyCounters({
      matchCountDaily: 10,
      scannedCountDaily: 12,
      lastCounterDate: "2000-01-01",
    });
    expect(s.matchCountDaily).toBe(0);
    expect(s.scannedCountDaily).toBe(0);
  });
});
