import { describe, expect, it } from "vitest";
import type { FileDiff } from "../api";
import { allOpen, FOLDED_FROM, isOpen, lineCount, NO_FOLDS, stepTo, toggled } from "./commitChanges";

describe("isOpen", () => {
  it("opens every file of a commit with a few, and folds them in one with many", () => {
    expect(isOpen(NO_FOLDS, "a.ts", 4)).toBe(true);
    expect(isOpen(NO_FOLDS, "a.ts", FOLDED_FROM)).toBe(true);
    expect(isOpen(NO_FOLDS, "a.ts", FOLDED_FROM + 1)).toBe(false);
  });

  it("follows Expand all and Collapse all, then each file chosen after them", () => {
    const collapsed = { all: false, chosen: new Map() };
    expect(isOpen(collapsed, "a.ts", 4)).toBe(false);
    const one = toggled(collapsed, "b.ts", 4);
    expect(isOpen(one, "b.ts", 4)).toBe(true);
    expect(isOpen(one, "a.ts", 4)).toBe(false);
    expect(isOpen({ all: true, chosen: new Map() }, "a.ts", 2000)).toBe(true);
  });

  it("folds an open file and opens it again", () => {
    const folded = toggled(NO_FOLDS, "a.ts", 3);
    expect(isOpen(folded, "a.ts", 3)).toBe(false);
    expect(isOpen(toggled(folded, "a.ts", 3), "a.ts", 3)).toBe(true);
    // The others are as they were.
    expect(isOpen(folded, "b.ts", 3)).toBe(true);
  });
});

describe("allOpen", () => {
  it("is true only when every file is open", () => {
    const paths = ["a.ts", "b.ts"];
    expect(allOpen(NO_FOLDS, paths, 2)).toBe(true);
    expect(allOpen(toggled(NO_FOLDS, "b.ts", 2), paths, 2)).toBe(false);
    expect(allOpen(NO_FOLDS, [], 0)).toBe(false);
  });
});

describe("lineCount", () => {
  it("counts every line in every stretch", () => {
    const line = { kind: "context", old: 1, new: 1, text: "" };
    const diff = { hunks: [{ section: "", lines: [line, line] }, { section: "", lines: [line] }] } as unknown as FileDiff;
    expect(lineCount(diff)).toBe(3);
  });
});

describe("stepTo", () => {
  // Three files, 0 px, 300 px and 900 px down; scrolled `by` pixels.
  const tops = (by: number) => [0, 300, 900].map((top) => top - by);

  it("goes to the next file with ]", () => {
    expect(stepTo(tops(0), 1)).toBe(1);
    expect(stepTo(tops(150), 1)).toBe(1);
    expect(stepTo(tops(300), 1)).toBe(2);
    expect(stepTo(tops(900), 1)).toBe(null);
  });

  it("goes to the start of the file it's in with [, then the one before", () => {
    expect(stepTo(tops(450), -1)).toBe(1);
    expect(stepTo(tops(300), -1)).toBe(0);
    expect(stepTo(tops(0), -1)).toBe(null);
  });

  it("starts at the first file when it's below the top (the commit's lines above it)", () => {
    const below = [120, 420];
    expect(stepTo(below, 1)).toBe(0);
    expect(stepTo(below, -1)).toBe(null);
  });

  it("allows for rounding at a file's top", () => {
    expect(stepTo([-0.5, 299.5], 1)).toBe(1);
    expect(stepTo([-300.4, 2.2], -1)).toBe(0);
    expect(stepTo([], 1)).toBe(null);
  });
});
