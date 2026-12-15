import type { FileDiff } from "../api";

/**
 * A commit's changes, every file's one after another, in the details panel's Changes tab
 * (components/CommitChanges.tsx): which files are open, and where [ and ] go.
 */

/** With more files than this, each starts folded to its name: open the ones you want. */
export const FOLDED_FROM = 50;
/** A file with more changed lines than this shows them only when asked. */
export const LONG_LINES = 500;
/** How many files are drawn at first; the rest come with a button. */
export const FIRST_FILES = 200;

/** Which files are open: everything set at once (Expand all, Collapse all), then each one chosen since. */
export interface Folds {
  /** Expand all (true), Collapse all (false), or neither yet (null: how many files there are decides). */
  all: boolean | null;
  /** Files opened or folded one at a time since, by path. */
  chosen: ReadonlyMap<string, boolean>;
}

export const NO_FOLDS: Folds = { all: null, chosen: new Map() };

/** Whether a file is open, out of `count` files. */
export function isOpen(folds: Folds, path: string, count: number): boolean {
  return folds.chosen.get(path) ?? folds.all ?? count <= FOLDED_FROM;
}

/** The folds with one file opened or folded. */
export function toggled(folds: Folds, path: string, count: number): Folds {
  const chosen = new Map(folds.chosen);
  chosen.set(path, !isOpen(folds, path, count));
  return { all: folds.all, chosen };
}

/** Whether every one of `paths` is open: the button then folds them all. */
export function allOpen(folds: Folds, paths: string[], count: number): boolean {
  return paths.length > 0 && paths.every((path) => isOpen(folds, path, count));
}

/** How many lines a file's changes show: changed and unchanged, in every stretch. */
export function lineCount(diff: FileDiff): number {
  return diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
}

/**
 * Where [ (-1) or ] (1) goes, from the top of each file's part, in pixels from the top of
 * what's shown (above it is negative): the file to scroll to the top, or null when there's
 * none that way. The file at the top is the last one starting at or above it (a few pixels
 * of `slack` either way, for rounding): ] goes to the one after it, and [ to its own start
 * when it's scrolled into, otherwise to the one before.
 */
export function stepTo(tops: number[], step: 1 | -1, slack = 4): number | null {
  if (tops.length === 0) return null;
  let current = -1;
  for (let index = 0; index < tops.length; index++) if (tops[index] <= slack) current = index;
  if (step === 1) return current + 1 < tops.length ? current + 1 : null;
  if (current < 0) return null;
  if (tops[current] < -slack) return current;
  return current > 0 ? current - 1 : null;
}
