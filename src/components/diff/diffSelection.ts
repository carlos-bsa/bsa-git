// Selecting and copying a diff's code: Ctrl+C (⌘C) copies the code alone, without the line
// numbers and the + and − signs, a line under another. Side by side, a selection stays on
// the side it started on, before or after. A picture written into a line (folded into a
// label) is copied as the letters it is in the file.
import { useEffect, type RefObject } from "react";
import type { Hunk } from "../../api";
import { pointInLine, spansText, type LineSpan } from "../../lib/diffCopy";

/** Each diff's lines, by the element they're shown in (.diff-lines). */
const shown = new WeakMap<Element, Hunk[]>();

/** A cell of code: `data-line` is "hunk:line", the indexes of its line. */
const CELL = ".diff-text[data-line]";

/** The side a selection in these lines started on, side by side: "left" (before) or "right" (after). */
export function selectingSide(root: HTMLElement): "left" | "right" | null {
  const side = root.dataset.selecting;
  return side === "left" || side === "right" ? side : null;
}

/** A press on one side of side-by-side lines: a selection made now stays on that side. */
export function startSelecting(root: HTMLElement, target: EventTarget | null, button: number) {
  // Not a right-click: that keeps the selection there is, for its menu.
  if (button !== 0) return;
  const half = target instanceof Element ? target.closest<HTMLElement>(".diff-half[data-side]") : null;
  if (half && root.contains(half)) root.dataset.selecting = half.dataset.side;
}

/** Selects all of the code in these lines (side by side, on the side last selected, or after). */
export function selectAllCode(root: HTMLElement) {
  if (root.classList.contains("split") && !selectingSide(root)) root.dataset.selecting = "right";
  const cells = [...root.querySelectorAll(CELL)].filter((cell) => onSide(root, cell));
  const selection = document.getSelection();
  if (!selection || cells.length === 0) return;
  const range = document.createRange();
  range.setStartBefore(cells[0]);
  range.setEndAfter(cells[cells.length - 1]);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Side by side, whether a cell is on the side being selected. */
function onSide(root: HTMLElement, cell: Element): boolean {
  if (!root.classList.contains("split")) return true;
  const side = selectingSide(root);
  return !side || cell.closest<HTMLElement>(".diff-half")?.dataset.side === side;
}

/** Where a point of the selection, inside a cell, is in its line's text. */
function offsetIn(cell: Element, node: Node, offset: number, length: number, isEnd: boolean): number {
  if (node === cell) {
    const child = cell.childNodes[offset];
    if (!child) return length;
    const at = child instanceof Element ? child.getAttribute("data-at") : null;
    return at === null ? 0 : Number(at);
  }
  const element = node instanceof Element ? node : node.parentElement;
  const piece = element?.closest("[data-at]");
  // Text right in the cell: the space an empty line shows.
  if (!piece || piece === cell || !cell.contains(piece)) return node.nodeType === Node.TEXT_NODE ? Math.min(offset, length) : 0;
  const end = piece.getAttribute("data-end");
  const at = { at: Number(piece.getAttribute("data-at")), end: end === null ? undefined : Number(end), length: piece.textContent?.length ?? 0 };
  // Each piece holds its text in one text node; between its elements is before or after it.
  return pointInLine(at, node.nodeType === Node.TEXT_NODE ? offset : offset === 0 ? "start" : "end", isEnd);
}

/** The parts of lines a selection takes in, in each diff it reaches (in order). */
export function selectedSpans(range: Range): { root: HTMLElement; hunks: Hunk[]; spans: LineSpan[] }[] {
  const ancestor = range.commonAncestorContainer;
  const scope = ancestor instanceof Element ? ancestor : ancestor.parentElement;
  if (!scope) return [];
  const inside = scope.closest(CELL);
  const cells = inside ? [inside] : [...scope.querySelectorAll(CELL)].filter((cell) => range.intersectsNode(cell));
  const found: { root: HTMLElement; hunks: Hunk[]; spans: LineSpan[] }[] = [];
  for (const cell of cells) {
    const root = cell.closest<HTMLElement>(".diff-lines");
    const hunks = root && shown.get(root);
    if (!root || !hunks || !onSide(root, cell)) continue;
    if (found[found.length - 1]?.root !== root) found.push({ root, hunks, spans: [] });
    const [hunk, line] = (cell.getAttribute("data-line") ?? "").split(":").map(Number);
    const length = hunks[hunk]?.lines[line]?.text.length ?? 0;
    // From the start of the line, unless the selection starts in it; to its end, unless it ends in it.
    const from = range.comparePoint(cell, 0) === 0 ? 0 : cell.contains(range.startContainer) ? offsetIn(cell, range.startContainer, range.startOffset, length, false) : length;
    const to = range.comparePoint(cell, cell.childNodes.length) === 0 ? length : cell.contains(range.endContainer) ? offsetIn(cell, range.endContainer, range.endOffset, length, true) : 0;
    found[found.length - 1].spans.push({ hunk, line, from, to });
  }
  return found;
}

/** The code a selection takes in, from every diff it reaches; null when it reaches none. */
export function selectedCode(range: Range): string | null {
  const found = selectedSpans(range);
  return found.length > 0 ? found.map(({ hunks, spans }) => spansText(hunks, spans)).join("\n") : null;
}

/** The selection, when there's one in these lines: its spans there. */
export function selectionIn(root: HTMLElement): LineSpan[] {
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return [];
  return selectedSpans(selection.getRangeAt(0)).find((found) => found.root === root)?.spans ?? [];
}

/** Copying, anywhere: when the selection is in a diff's code, it's copied without the numbers and signs. */
function onCopy(event: ClipboardEvent) {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest("input, textarea, [contenteditable]")) return;
  const selection = document.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed || !event.clipboardData) return;
  const text = selectedCode(selection.getRangeAt(0));
  if (text === null) return;
  event.clipboardData.setData("text/plain", text);
  event.preventDefault();
}

let listening = 0;

/** These lines' code can be selected and copied (see above). */
export function useCopyableCode(root: RefObject<HTMLElement | null>, hunks: Hunk[]) {
  useEffect(() => {
    const element = root.current;
    if (element) shown.set(element, hunks);
  }, [root, hunks]);
  useEffect(() => {
    if (listening++ === 0) document.addEventListener("copy", onCopy);
    return () => {
      if (--listening === 0) document.removeEventListener("copy", onCopy);
    };
  }, []);
}
