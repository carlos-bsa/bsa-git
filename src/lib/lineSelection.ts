// Choosing changed lines in a diff, to stage, unstage or discard just those. A line is
// known by its sign and number: "+12" is line 12 after the change (added), "-7" line 7
// before it (removed). Unchanged lines can't be chosen.
import type { DiffLine, Hunk } from "../api";
import { t } from "../i18n";

export function lineKey(line: DiffLine): string | null {
  if (line.kind === "added" && line.new !== null) return `+${line.new}`;
  if (line.kind === "removed" && line.old !== null) return `-${line.old}`;
  return null;
}

/** The changed lines' keys, in the order they're shown. */
export function changedKeys(hunks: Hunk[]): string[] {
  return hunks.flatMap((hunk) => hunk.lines.map(lineKey).filter((key): key is string => key !== null));
}

/** A hunk's changed lines. */
export function hunkKeys(hunk: Hunk): string[] {
  return changedKeys([hunk]);
}

/** The keys from `from` to `to` (either way round), in `order`. */
export function keysBetween(order: string[], from: string, to: string): string[] {
  const [a, b] = [order.indexOf(from), order.indexOf(to)];
  if (a < 0 || b < 0) return [to];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** The line numbers to send: added lines by their new number, removed by their old. */
export function linesOf(keys: Iterable<string>): { added: number[]; removed: number[] } {
  const added: number[] = [];
  const removed: number[] = [];
  for (const key of keys) {
    const number = Number(key.slice(1));
    if (key.startsWith("+")) added.push(number);
    else if (key.startsWith("-")) removed.push(number);
  }
  const ascending = (x: number, y: number) => x - y;
  return { added: added.sort(ascending), removed: removed.sort(ascending) };
}

/** Lines chosen in a file's changes: which changes (`key`, and the hunks as they were read), and the lines. */
export interface Chosen {
  key: string;
  hunks: Hunk[] | null;
  lines: Set<string>;
}

export const NOTHING_CHOSEN: Chosen = { key: "", hunks: null, lines: new Set() };

/** The lines chosen in the changes shown (read for `key` into `hunks`): none if they were chosen in others. */
export function chosenIn(chosen: Chosen, key: string, hunks: Hunk[] | null): Set<string> {
  return hunks !== null && chosen.key === key && chosen.hunks === hunks ? chosen.lines : NOTHING_CHOSEN.lines;
}

/**
 * The changes for `key` were read (again, when the window gets the focus or a file is saved
 * elsewhere): the lines chosen in them stay chosen where they're still there, just as they
 * were (see `keepChosen`). Another file's changes start with none chosen.
 */
export function readAgain(chosen: Chosen, key: string, hunks: Hunk[]): Chosen {
  const lines = chosen.key === key && chosen.hunks ? keepChosen(chosen.lines, chosen.hunks, hunks) : new Set<string>();
  return { key, hunks, lines };
}

/**
 * The chosen lines still there in the changes read again: those in a hunk that's just as it
 * was, its lines the same, at the same numbers. When anything in a hunk changed (a line in it
 * was edited, or staged, or lines before it moved it), the lines chosen in it are let go, as
 * their numbers may now be other lines'. The same set back if all of them are still there.
 */
export function keepChosen(chosen: Set<string>, before: Hunk[], after: Hunk[]): Set<string> {
  if (chosen.size === 0) return chosen;
  const [was, now] = [hunksByKey(before), hunksByKey(after)];
  const kept = new Set(
    [...chosen].filter((key) => {
      const [earlier, later] = [was.get(key), now.get(key)];
      return earlier !== undefined && later !== undefined && sameLines(earlier, later);
    }),
  );
  return kept.size === chosen.size ? chosen : kept;
}

/** Each changed line's hunk, by its key. */
function hunksByKey(hunks: Hunk[]): Map<string, Hunk> {
  const byKey = new Map<string, Hunk>();
  for (const hunk of hunks) for (const key of hunkKeys(hunk)) byKey.set(key, hunk);
  return byKey;
}

/** Whether two hunks have the same lines, with the same numbers. */
function sameLines(a: Hunk, b: Hunk): boolean {
  if (a === b) return true;
  if (a.lines.length !== b.lines.length) return false;
  return a.lines.every((line, index) => {
    const other = b.lines[index];
    return line.kind === other.kind && line.old === other.old && line.new === other.new && line.text === other.text;
  });
}

/** "3 lines" or "1 line". */
export function linesLabel(count: number): string {
  return t("lineSelection.countLines", { count: count });
}
