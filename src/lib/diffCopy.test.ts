import { describe, expect, it } from "vitest";
import type { DiffLine, Hunk } from "../api";
import { hasSide, hunkPatch, hunkSide, pointInLine, spansText, wholeLines } from "./diffCopy";

/** Lines as git numbers them, from "+", "-" or " " and the text: like a hunk of a patch. */
function hunk(section: string, oldStart: number, newStart: number, lines: string[]): Hunk {
  let [old, next] = [oldStart, newStart];
  const parsed: DiffLine[] = lines.map((line) => {
    const text = line.slice(1);
    if (line[0] === "+") return { kind: "added", old: null, new: next++, text };
    if (line[0] === "-") return { kind: "removed", old: old++, new: null, text };
    return { kind: "context", old: old++, new: next++, text };
  });
  return { section, lines: parsed };
}

const store = hunk("function open(): Promise<IDBPDatabase> {", 10, 12, [
  "   database ??= openDB(DATABASE, VERSION, {",
  "-    upgrade(db) {",
  '-      db.createObjectStore("notes", { keyPath: "id" });',
  "+    upgrade(db, oldVersion, _newVersion, transaction) {",
  '+      if (oldVersion < 1) db.createObjectStore("notes", { keyPath: "id" });',
  "     },",
]);

describe("copying a selection in a diff", () => {
  it("takes the selected part of each line, one under another, with no numbers or signs", () => {
    const text = spansText(
      [store],
      [
        { hunk: 0, line: 1, from: 4, to: 99 },
        { hunk: 0, line: 2, from: 0, to: 99 },
        { hunk: 0, line: 3, from: 0, to: 15 },
      ],
    );
    expect(text).toBe('upgrade(db) {\n      db.createObjectStore("notes", { keyPath: "id" });\n    upgrade(db,');
    expect(text).not.toMatch(/^[+−-]/m);
  });

  it("takes part of one line", () => {
    expect(spansText([store], [{ hunk: 0, line: 3, from: 4, to: 11 }])).toBe("upgrade");
  });

  it("keeps an empty line in the middle as an empty line", () => {
    const blank = hunk("", 1, 1, [" one", " ", " three"]);
    expect(spansText([blank], [0, 1, 2].map((line) => ({ hunk: 0, line, from: 0, to: 99 })))).toBe("one\n\nthree");
  });

  it("goes from one hunk to the next without anything between", () => {
    const second = hunk("", 40, 42, [" return database;"]);
    const text = spansText([store, second], [
      { hunk: 0, line: 5, from: 0, to: 99 },
      { hunk: 1, line: 0, from: 0, to: 99 },
    ]);
    expect(text).toBe("    },\nreturn database;");
  });

  it("copies nothing for a line it doesn't have, rather than failing", () => {
    expect(spansText([store], [{ hunk: 3, line: 0, from: 0, to: 4 }])).toBe("");
    expect(spansText([store], [{ hunk: 0, line: 1, from: 6, to: 2 }])).toBe("");
  });
});

describe("where a point is in a line's text", () => {
  it("counts from where its piece starts", () => {
    expect(pointInLine({ at: 10, length: 5 }, 3, false)).toBe(13);
    expect(pointInLine({ at: 10, length: 5 }, 99, true)).toBe(15);
    expect(pointInLine({ at: 10, length: 5 }, "start", false)).toBe(10);
    expect(pointInLine({ at: 10, length: 5 }, "end", true)).toBe(15);
  });

  it("takes a folded picture whole, wherever in its label the selection starts or ends", () => {
    const picture = { at: 20, end: 4_020, length: 18 };
    expect(pointInLine(picture, 7, false)).toBe(20);
    expect(pointInLine(picture, 7, true)).toBe(4_020);
    expect(pointInLine(picture, "end", false)).toBe(20);
  });
});

describe("copying whole lines", () => {
  it("widens the selection to the lines it reaches", () => {
    const lines = wholeLines([
      { hunk: 0, line: 1, from: 4, to: 17 },
      { hunk: 0, line: 2, from: 0, to: 8 },
    ]);
    expect(spansText([store], lines)).toBe('    upgrade(db) {\n      db.createObjectStore("notes", { keyPath: "id" });');
  });

  it("leaves out a line the selection only reaches the start of, as when a whole line is selected", () => {
    const lines = wholeLines([
      { hunk: 0, line: 1, from: 0, to: 17 },
      { hunk: 0, line: 2, from: 0, to: 0 },
    ]);
    expect(lines.map((line) => line.line)).toEqual([1]);
    // Unless it's the only one: the line clicked in.
    expect(wholeLines([{ hunk: 0, line: 2, from: 0, to: 0 }]).map((line) => line.line)).toEqual([2]);
  });
});

describe("copying a hunk", () => {
  it("as it is now: its unchanged and added lines", () => {
    expect(hunkSide(store, "new")).toBe(
      [
        "  database ??= openDB(DATABASE, VERSION, {",
        "    upgrade(db, oldVersion, _newVersion, transaction) {",
        '      if (oldVersion < 1) db.createObjectStore("notes", { keyPath: "id" });',
        "    },",
      ].join("\n"),
    );
  });

  it("as it was: its unchanged and removed lines", () => {
    expect(hunkSide(store, "old")).toBe(
      ["  database ??= openDB(DATABASE, VERSION, {", "    upgrade(db) {", '      db.createObjectStore("notes", { keyPath: "id" });', "    },"].join("\n"),
    );
  });

  it("knows a new file has nothing before, and a deleted one nothing after", () => {
    const added = hunk("", 0, 1, ["+one", "+two"]);
    const deleted = hunk("", 1, 0, ["-one"]);
    expect([hasSide(added, "old"), hasSide(added, "new")]).toEqual([false, true]);
    expect([hasSide(deleted, "old"), hasSide(deleted, "new")]).toEqual([true, false]);
    expect([hasSide(store, "old"), hasSide(store, "new")]).toEqual([true, true]);
  });

  it("as a patch: git's heading, then each line after its sign", () => {
    expect(hunkPatch(store)).toBe(
      [
        "@@ -10,4 +12,4 @@ function open(): Promise<IDBPDatabase> {",
        "   database ??= openDB(DATABASE, VERSION, {",
        "-    upgrade(db) {",
        '-      db.createObjectStore("notes", { keyPath: "id" });',
        "+    upgrade(db, oldVersion, _newVersion, transaction) {",
        '+      if (oldVersion < 1) db.createObjectStore("notes", { keyPath: "id" });',
        "     },",
        "",
      ].join("\n"),
    );
  });

  it("writes the heading as git does: no count of 1, and 0 for an empty side", () => {
    expect(hunkPatch(hunk("", 7, 7, ["-a", "+b"])).split("\n")[0]).toBe("@@ -7 +7 @@");
    expect(hunkPatch(hunk("", 0, 1, ["+one", "+two"])).split("\n")[0]).toBe("@@ -0,0 +1,2 @@");
    expect(hunkPatch(hunk("", 1, 0, ["-one", "-two", "-three"])).split("\n")[0]).toBe("@@ -1,3 +0,0 @@");
  });

  it("gives back both versions when the patch is read again", () => {
    const lines = hunkPatch(store).trimEnd().split("\n").slice(1);
    const before = lines.filter((line) => !line.startsWith("+")).map((line) => line.slice(1));
    const after = lines.filter((line) => !line.startsWith("-")).map((line) => line.slice(1));
    expect(before.join("\n")).toBe(hunkSide(store, "old"));
    expect(after.join("\n")).toBe(hunkSide(store, "new"));
    const [, oldCount, newCount] = /^@@ -\d+,(\d+) \+\d+,(\d+) @@/.exec(hunkPatch(store))!.map(Number);
    expect([oldCount, newCount]).toEqual([before.length, after.length]);
  });
});
