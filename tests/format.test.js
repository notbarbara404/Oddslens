import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { parseOutcomePrices, fmtVol, pct, timeLeft, escHtml } from "../src/lib/format.js";

describe("parseOutcomePrices", () => {
  it("parses JSON string array", () => {
    expect(parseOutcomePrices('["0.75", "0.25"]')).toEqual({ yes: 0.75, no: 0.25 });
  });

  it("parses array directly", () => {
    expect(parseOutcomePrices([0.6, 0.4])).toEqual({ yes: 0.6, no: 0.4 });
  });

  it("parses string numbers in array", () => {
    expect(parseOutcomePrices(["0.55", "0.45"])).toEqual({ yes: 0.55, no: 0.45 });
  });

  it("returns zeros for invalid input", () => {
    expect(parseOutcomePrices(null)).toEqual({ yes: 0, no: 0 });
    expect(parseOutcomePrices(undefined)).toEqual({ yes: 0, no: 0 });
    expect(parseOutcomePrices("garbage")).toEqual({ yes: 0, no: 0 });
  });

  it("handles object with yes/no keys", () => {
    expect(parseOutcomePrices({ yes: 0.8, no: 0.2 })).toEqual({ yes: 0.8, no: 0.2 });
  });
});

describe("fmtVol", () => {
  it("formats millions", () => {
    expect(fmtVol(5000000)).toBe("$5.0M");
    expect(fmtVol("1500000")).toBe("$1.5M");
  });

  it("formats thousands", () => {
    expect(fmtVol(50000)).toBe("$50.0K");
    expect(fmtVol("1200")).toBe("$1.2K");
  });

  it("formats small numbers", () => {
    expect(fmtVol(500)).toBe("$500");
    expect(fmtVol(0)).toBe("$0");
  });

  it("handles invalid input", () => {
    expect(fmtVol(null)).toBe("$0");
    expect(fmtVol("abc")).toBe("$0");
    expect(fmtVol(undefined)).toBe("$0");
  });
});

describe("pct", () => {
  it("converts decimal to percentage string", () => {
    expect(pct(0.75)).toBe("75.0");
    expect(pct(0.5)).toBe("50.0");
    expect(pct(1)).toBe("100.0");
    expect(pct(0)).toBe("0.0");
  });
});

describe("timeLeft", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-01T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns empty for no date", () => {
    expect(timeLeft(null)).toBe("");
    expect(timeLeft(undefined)).toBe("");
  });

  it("returns 'Ended' for past dates", () => {
    expect(timeLeft("2025-01-01T00:00:00Z")).toBe("Ended");
  });

  it("returns months for far future", () => {
    expect(timeLeft("2025-12-01T00:00:00Z")).toBe("6mo left");
  });

  it("returns days for near future", () => {
    expect(timeLeft("2025-06-15T00:00:00Z")).toBe("14d left");
  });

  it("returns hours for same day", () => {
    expect(timeLeft("2025-06-01T05:00:00Z")).toBe("5h left");
  });
});

describe("escHtml", () => {
  it("escapes HTML special characters", () => {
    expect(escHtml('<script>alert("xss")</script>')).toBe(
      "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"
    );
  });

  it("escapes ampersands", () => {
    expect(escHtml("A & B")).toBe("A &amp; B");
  });

  it("escapes single quotes", () => {
    expect(escHtml("it's")).toBe("it&#039;s");
  });

  it("passes through clean text", () => {
    expect(escHtml("Hello World")).toBe("Hello World");
  });
});
