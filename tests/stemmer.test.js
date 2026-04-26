import { describe, it, expect } from "vitest";
import { stem } from "../src/lib/stemmer.js";

describe("stem", () => {
  it("strips -s plurals", () => {
    expect(stem("elections")).toBe("elect");
    expect(stem("tariffs")).toBe("tariff");
    expect(stem("markets")).toBe("market");
  });

  it("strips -es plurals", () => {
    expect(stem("launches")).toBe("launch");
    expect(stem("taxes")).toBe("tax");
  });

  it("strips -ed past tense", () => {
    expect(stem("elected")).toBe("elect");
    expect(stem("traded")).toBe("trad");
  });

  it("strips -ing present participle", () => {
    expect(stem("filibustering")).toBe("filibuster");
    expect(stem("trading")).toBe("trad");
    expect(stem("voting")).toBe("vot");
  });

  it("strips -tion suffix", () => {
    expect(stem("election")).toBe("elect");
    expect(stem("inflation")).toBe("inflat");
  });

  it("strips -sion suffix", () => {
    expect(stem("recession")).toBe("reces");
  });

  it("strips -ment suffix", () => {
    expect(stem("government")).toBe("govern");
    expect(stem("impeachment")).toBe("impeach");
  });

  it("strips -ness suffix", () => {
    expect(stem("greatness")).toBe("great");
  });

  it("strips -ize/-ise suffix", () => {
    expect(stem("legalize")).toBe("legal");
    expect(stem("legalise")).toBe("legal");
  });

  it("handles -ies to -y", () => {
    expect(stem("policies")).toBe("policy");
    expect(stem("rallies")).toBe("rally");
  });

  it("does not stem short words", () => {
    expect(stem("the")).toBe("the");
    expect(stem("is")).toBe("is");
    expect(stem("fed")).toBe("fed");
  });

  it("does not produce stems shorter than 3 chars", () => {
    expect(stem("axes").length).toBeGreaterThanOrEqual(3);
  });

  it("ensures filibuster and filibustering match", () => {
    expect(stem("filibuster")).toBe(stem("filibustering"));
  });

  it("ensures election/elections/elected share a common stem", () => {
    const base = stem("election");
    expect(stem("elections")).toBe(base);
    expect(stem("elected")).toBe(base);
  });

  it("ensures trade/trading share a common stem", () => {
    expect(stem("trade")).toBe(stem("trading"));
  });

  it("ensures government/governments match", () => {
    expect(stem("government")).toBe(stem("governments"));
  });

  it("ensures legalize/legalizing match", () => {
    expect(stem("legalize")).toBe(stem("legalizing"));
  });

  it("ensures inflate/inflation match", () => {
    expect(stem("inflate")).toBe(stem("inflation"));
  });
});
