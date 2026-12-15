import { describe, expect, it } from "vitest";
import type { DiffLine, Hunk } from "../api";
import { changedKeys, chosenIn, keepChosen, keysBetween, lineKey, linesOf, NOTHING_CHOSEN, readAgain, type Chosen } from "./lineSelection";

const hunk: Hunk = {
  section: "",
  lines: [
    { kind: "context", old: 1, new: 1, text: "one" },
    { kind: "removed", old: 2, new: null, text: "two" },
    { kind: "added", old: null, new: 2, text: "TWO" },
    { kind: "added", old: null, new: 3, text: "two and a half" },
    { kind: "context", old: 3, new: 4, text: "three" },
  ],
};

describe("line selection", () => {
  it("knows changed lines by sign and number", () => {
    expect(lineKey(hunk.lines[0])).toBeNull();
    expect(changedKeys([hunk])).toEqual(["-2", "+2", "+3"]);
  });

  it("picks ranges either way round", () => {
    const order = changedKeys([hunk]);
    expect(keysBetween(order, "+3", "-2")).toEqual(["-2", "+2", "+3"]);
    expect(keysBetween(order, "-2", "-2")).toEqual(["-2"]);
  });

  it("sends added and removed lines apart, in order", () => {
    expect(linesOf(["+3", "-2", "+2"])).toEqual({ added: [2, 3], removed: [2] });
  });
});

// A file's changes as they're read: two hunks, one near the top and one further down.
const context = (old: number, now: number, text: string): DiffLine => ({ kind: "context", old, new: now, text });
const removed = (old: number, text: string): DiffLine => ({ kind: "removed", old, new: null, text });
const added = (now: number, text: string): DiffLine => ({ kind: "added", old: null, new: now, text });

function read(): Hunk[] {
  return [
    { section: "", lines: [context(4, 4, 'const DATABASE = "notebook";'), removed(5, "const VERSION = 2;"), added(5, "const VERSION = 3;"), context(6, 6, "")] },
    {
      section: "function open()",
      lines: [context(40, 40, "}"), added(41, ""), added(42, "// Old notes are compacted once a week."), context(41, 43, "export {};")],
    },
  ];
}

/** The second hunk's comment, as edited elsewhere. */
function edited(): Hunk[] {
  const hunks = read();
  hunks[1].lines[2] = added(42, "// Old notes are compacted once a day.");
  return hunks;
}

describe("chosen lines, when the changes are read again", () => {
  it("all stay chosen when nothing changed, though the changes were read anew", () => {
    const chosen = new Set(["-5", "+5", "+42"]);
    const kept = keepChosen(chosen, read(), read());
    // The same set, so nothing has to be drawn again.
    expect(kept).toBe(chosen);
  });

  it("are let go where a chosen line was edited", () => {
    expect([...keepChosen(new Set(["+42"]), read(), edited())]).toEqual([]);
  });

  it("are let go in a hunk where any line changed, and stay chosen in the others", () => {
    // The comment was edited: the empty line before it, chosen, is in the same hunk.
    const kept = keepChosen(new Set(["+5", "+41"]), read(), edited());
    expect([...kept]).toEqual(["+5"]);
  });

  it("are let go where lines added above moved them, as their numbers are other lines' now", () => {
    const moved = read();
    // A line added at the top: the first hunk grows, and everything after it moves down one.
    moved[0].lines.splice(1, 0, added(5, "const OLD_VERSION = 1;"));
    moved[0].lines = moved[0].lines.map((line, index) => (index > 1 && line.new !== null ? { ...line, new: line.new + 1 } : line));
    moved[1].lines = moved[1].lines.map((line) => (line.new !== null ? { ...line, new: line.new + 1 } : line));
    expect([...keepChosen(new Set(["+5", "+42", "-5"]), read(), moved)]).toEqual([]);
  });

  it("are let go once they've been staged, and so aren't in these changes any more", () => {
    // Only "+5" staged: what's staged has both version lines now, and what isn't yet takes
    // the old one away.
    const after: Hunk[] = [
      { section: "", lines: [context(4, 4, 'const DATABASE = "notebook";'), removed(5, "const VERSION = 2;"), context(6, 5, "const VERSION = 3;"), context(7, 6, "")] },
      {
        section: "function open()",
        lines: [context(41, 40, "}"), added(41, ""), added(42, "// Old notes are compacted once a week."), context(42, 43, "export {};")],
      },
    ];
    expect([...keepChosen(new Set(["+5"]), read(), after)]).toEqual([]);
    // "-5" is still there, but the line after it isn't what it was.
    expect([...keepChosen(new Set(["-5"]), read(), after)]).toEqual([]);
  });

  it("are let go when their line isn't changed any more, or its hunk is gone", () => {
    const undone = read();
    undone[0].lines = [context(4, 4, 'const DATABASE = "notebook";'), context(5, 5, "const VERSION = 2;"), context(6, 6, "")];
    expect([...keepChosen(new Set(["-5", "+5"]), read(), undone)]).toEqual([]);
    expect([...keepChosen(new Set(["+42"]), read(), [read()[0]])]).toEqual([]);
    expect([...keepChosen(new Set(["+42"]), read(), [])]).toEqual([]);
  });

  it("aren't made up: a line chosen that isn't in the changes isn't kept", () => {
    expect([...keepChosen(new Set(["+99"]), read(), read())]).toEqual([]);
  });

  it("are the same empty set when none were chosen", () => {
    const none = new Set<string>();
    expect(keepChosen(none, read(), edited())).toBe(none);
  });

  it("stay chosen when only the hunk's heading changed, as their lines are the same", () => {
    const renamed = read();
    renamed[1] = { ...renamed[1], section: "function openDatabase()" };
    expect([...keepChosen(new Set(["+42"]), read(), renamed)]).toEqual(["+42"]);
  });
});

describe("the lines chosen in a file's changes", () => {
  const key = '[{"kind":"unstaged"},"src/store.ts",null,false]';
  const other = '[{"kind":"unstaged"},"README.md",null,false]';

  it("show only with the changes they were chosen in", () => {
    const hunks = read();
    const chosen: Chosen = { key, hunks, lines: new Set(["+5"]) };
    expect([...chosenIn(chosen, key, hunks)]).toEqual(["+5"]);
    // Another file's, its changes not read yet, or read and not yet carried over.
    expect(chosenIn(chosen, other, read()).size).toBe(0);
    expect(chosenIn(chosen, key, null).size).toBe(0);
    expect(chosenIn(chosen, key, read()).size).toBe(0);
    expect(chosenIn(NOTHING_CHOSEN, key, hunks).size).toBe(0);
  });

  it("stay chosen while the window getting the focus reads the same changes again, time after time", () => {
    let chosen: Chosen = { key, hunks: read(), lines: new Set(["-5", "+5"]) };
    for (let reload = 0; reload < 5; reload++) {
      const hunks = read();
      chosen = readAgain(chosen, key, hunks);
      expect([...chosenIn(chosen, key, hunks)]).toEqual(["-5", "+5"]);
    }
  });

  it("keep the ones still there when the file was saved elsewhere", () => {
    const chosen: Chosen = { key, hunks: read(), lines: new Set(["+5", "+42"]) };
    const hunks = edited();
    expect([...chosenIn(readAgain(chosen, key, hunks), key, hunks)]).toEqual(["+5"]);
  });

  it("start with none in another file's changes", () => {
    const chosen: Chosen = { key, hunks: read(), lines: new Set(["+5"]) };
    // Another file with the very same changes still starts with none.
    const next = readAgain(chosen, other, read());
    expect(next.key).toBe(other);
    expect(next.lines.size).toBe(0);
    expect(readAgain(NOTHING_CHOSEN, key, read()).lines.size).toBe(0);
  });
});
