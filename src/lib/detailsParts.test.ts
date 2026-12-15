import { describe, expect, it } from "vitest";
import { detailsSummary, foldedParts, peopleSummary, toggledPart } from "./detailsParts";

const maya = { name: "Maya Chen", email: "maya@example.com" };
const priya = { name: "Priya Nair", email: "priya@example.com" };
const sam = { name: "Sam Okafor", email: "sam@example.com" };
const lena = { name: "Lena Fischer", email: "lena@example.com" };
const github = { name: "GitHub", email: "noreply@github.com" };

describe("foldedParts", () => {
  it("reads what was remembered, in the panel's order", () => {
    expect(foldedParts(["details", "checks"])).toEqual(["checks", "details"]);
  });

  it("leaves out what it doesn't know, and starts with nothing folded", () => {
    expect(foldedParts(["checks", "reviews", 3])).toEqual(["checks"]);
    expect(foldedParts(undefined)).toEqual([]);
    expect(foldedParts("checks")).toEqual([]);
    expect(foldedParts({ checks: true })).toEqual([]);
  });
});

describe("toggledPart", () => {
  it("folds a part that's open", () => {
    expect(toggledPart([], "people")).toEqual(["people"]);
    expect(toggledPart(["details"], "checks")).toEqual(["checks", "details"]);
  });

  it("opens a part that's folded, keeping the others folded", () => {
    expect(toggledPart(["checks", "people"], "checks")).toEqual(["people"]);
  });

  it("folds and opens each part on its own", () => {
    let folded = toggledPart(toggledPart(toggledPart(toggledPart([], "requests"), "checks"), "people"), "details");
    expect(folded).toEqual(["requests", "checks", "people", "details"]);
    folded = toggledPart(folded, "people");
    expect(folded).toEqual(["requests", "checks", "details"]);
  });
});

describe("peopleSummary", () => {
  it("names the author", () => {
    expect(peopleSummary(maya, undefined, [])).toBe("Maya Chen");
  });

  it("names who it was written with", () => {
    expect(peopleSummary(maya, undefined, [priya])).toBe("Maya Chen, with Priya Nair");
    expect(peopleSummary(maya, undefined, [priya, sam])).toBe("Maya Chen, with Priya Nair and Sam Okafor");
    expect(peopleSummary(maya, undefined, [priya, sam, lena])).toBe("Maya Chen, with Priya Nair and 2 more");
  });

  it("names someone else who committed it", () => {
    expect(peopleSummary(maya, github, [])).toBe("Maya Chen, committed by GitHub");
    expect(peopleSummary(maya, github, [priya])).toBe("Maya Chen, with Priya Nair, committed by GitHub");
  });

  it("doesn't name the author twice", () => {
    expect(peopleSummary(maya, { ...maya, email: "MAYA@example.com" }, [maya, priya, priya])).toBe("Maya Chen, with Priya Nair");
  });

  it("falls back to an email when there's no name", () => {
    expect(peopleSummary({ name: "", email: "bot@example.com" }, undefined, [])).toBe("bot@example.com");
  });
});

describe("detailsSummary", () => {
  it("gives the commit's short id and its parent", () => {
    expect(detailsSummary("8257b843961a7da84b72", ["441b82f0c0ffee"], false)).toBe("8257b84 · parent 441b82f");
  });

  it("names both parents of a merge", () => {
    expect(detailsSummary("8257b843961a7da84b72", ["441b82f0c0ffee", "9f8e7d6c5b4a"], false)).toBe("8257b84 · parents 441b82f and 9f8e7d6");
    expect(detailsSummary("8257b843961a7da84b72", ["aaaaaaa1", "bbbbbbb2", "ccccccc3"], false)).toBe("8257b84 · parents aaaaaaa, bbbbbbb and ccccccc");
  });

  it("says when it's the first commit, or signed", () => {
    expect(detailsSummary("8257b843961a7da84b72", [], false)).toBe("8257b84 · the first commit");
    expect(detailsSummary("8257b843961a7da84b72", ["441b82f0c0ffee"], true)).toBe("8257b84 · parent 441b82f · signed");
  });
});
