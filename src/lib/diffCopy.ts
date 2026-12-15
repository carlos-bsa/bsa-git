// Copying text out of a diff: the code alone, without the line numbers and the + and − signs.
import type { DiffLine, Hunk } from "../api";

/** The part of a line that's selected: its hunk and line (indexes), and from where to where in its text. */
export interface LineSpan {
  hunk: number;
  line: number;
  from: number;
  to: number;
}

/** The selected parts of the lines, one line after another. */
export function spansText(hunks: Hunk[], spans: LineSpan[]): string {
  return spans.map(({ hunk, line, from, to }) => hunks[hunk]?.lines[line]?.text.slice(Math.max(0, from), Math.max(from, to)) ?? "").join("\n");
}

/**
 * Where a point in a line's cell is in the line's own text. The cell shows the line in
 * pieces, each starting at `at` in the text; a picture written into the line (a data: URL)
 * is one piece with a label instead of its letters, from `at` to `end`, and is copied whole
 * once any of it is selected. `offset` is the point's place in the piece's text, or "start"
 * or "end" when it's before or after the piece's text.
 */
export function pointInLine(piece: { at: number; end?: number; length: number }, offset: number | "start" | "end", isEnd: boolean): number {
  if (piece.end !== undefined) return isEnd ? piece.end : piece.at;
  if (offset === "start") return piece.at;
  if (offset === "end") return piece.at + piece.length;
  return piece.at + Math.min(Math.max(offset, 0), piece.length);
}

/** The lines a selection reaches, whole: without one at its end that it only reaches the start of. */
export function wholeLines(spans: LineSpan[]): LineSpan[] {
  const last = spans[spans.length - 1];
  const reached = spans.length > 1 && last.from === 0 && last.to === 0 ? spans.slice(0, -1) : spans;
  return reached.map(({ hunk, line }) => ({ hunk, line, from: 0, to: Number.MAX_SAFE_INTEGER }));
}

/** Which lines a hunk has on a side: before the change ("old": unchanged and removed lines) or after it ("new": unchanged and added). */
function sideOf(hunk: Hunk, side: "old" | "new"): DiffLine[] {
  return hunk.lines.filter((line) => line.kind !== (side === "old" ? "added" : "removed"));
}

/** Whether a hunk has any lines before the change ("old") or after it ("new"): a new file has none before. */
export function hasSide(hunk: Hunk, side: "old" | "new"): boolean {
  return sideOf(hunk, side).length > 0;
}

/** A hunk's lines as the file has them after the change ("new") or had them before it ("old"). */
export function hunkSide(hunk: Hunk, side: "old" | "new"): string {
  return sideOf(hunk, side)
    .map((line) => line.text)
    .join("\n");
}

const SIGN = { added: "+", removed: "-", context: " " } as const;

/** A hunk as a patch: git's heading ("@@ -12,7 +12,9 @@"), then each line after its sign. */
export function hunkPatch(hunk: Hunk): string {
  const range = (lines: DiffLine[], number: (line: DiffLine) => number | null) => {
    // Git leaves out a count of 1, and an empty side starts at 0 (a new or deleted file).
    const start = lines.length > 0 ? (number(lines[0]) ?? 0) : 0;
    return lines.length === 1 ? `${start}` : `${start},${lines.length}`;
  };
  const heading = `@@ -${range(sideOf(hunk, "old"), (line) => line.old)} +${range(sideOf(hunk, "new"), (line) => line.new)} @@${hunk.section ? ` ${hunk.section}` : ""}`;
  return `${[heading, ...hunk.lines.map((line) => `${SIGN[line.kind]}${line.text}`)].join("\n")}\n`;
}
