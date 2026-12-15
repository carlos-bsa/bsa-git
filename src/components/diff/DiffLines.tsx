import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Hunk, LineMode } from "../../api";
import { changedKeys, hunkKeys, keysBetween, lineKey } from "../../lib/lineSelection";
import { splitRows, type SplitRow } from "../../lib/sideBySide";
import { highlightHunk, MAX_HIGHLIGHT_LINES, pieces, type Piece } from "../../lib/syntax";
import { wordSegments } from "../../lib/wordDiff";
import { foldPictures, pictureLabel, picturesIn, type EmbeddedPicture, type Folded, type PictureChange } from "../../lib/embeddedPictures";
import { formatBytes } from "../../lib/format";
import { threadsAtLine, type ReviewThread } from "../../lib/reviewThreads";
import { InlinePicture } from "./DiffPictures";
import { selectionIn, startSelecting, useCopyableCode } from "./diffSelection";
import { hasSide, hunkPatch, hunkSide, spansText, wholeLines, type LineSpan } from "../../lib/diffCopy";
import { copyText } from "../../lib/clipboard";
import { linesLabel } from "../../lib/lineSelection";
import { shortcutLabel } from "../../app/appCommand";
import { ContextMenu, type MenuItem } from "../ContextMenu";
import { CodeIcon, CopyIcon } from "../Icons";
import { t } from "../../i18n";

const SIGNS = { added: "+", removed: "−", context: " " } as const;
const NOTHING = new Set<string>();

/** Staging (or unstaging, or discarding) some of the lines shown. */
export interface LinePicking {
  /** Your unstaged changes can be staged or discarded; staged ones unstaged. */
  side: "staged" | "unstaged";
  /** The chosen lines' keys (lib/lineSelection.ts). */
  selected: Set<string>;
  onSelect: (selected: Set<string>) => void;
  /** Do `mode` to these lines. */
  onApply: (mode: LineMode, keys: string[]) => void;
  /** Applying lines is waiting for git. */
  busy: boolean;
}

/** For each run of changed rows (side by side), the row it ends at, with `of` the run's lines. */
function runEnds<T>(rows: SplitRow[], of: (indexes: number[]) => T): Map<number, T> {
  const ends = new Map<number, T>();
  let run: number[] = [];
  rows.forEach((row, index) => {
    // An unchanged line is on both sides; a changed row has a different line on each, or one.
    if (row.left === row.right) return;
    run.push(...[row.left, row.right].filter((line): line is number => line !== null));
    const next = rows[index + 1];
    if (!next || next.left === next.right) {
      ends.set(index, of(run));
      run = [];
    }
  });
  return ends;
}

/** A pull request's review threads on these lines, and how to draw them. */
export interface LineNotes {
  /** By `lineAt` (lib/reviewThreads.ts). */
  at: ReadonlyMap<string, ReviewThread[]>;
  render: (threads: ReviewThread[]) => ReactNode;
}

/** Beside a line with review threads: how many comments, and a click hides or shows them. */
function NoteMark({ threads, open, onToggle }: { threads: ReviewThread[]; open: boolean; onToggle: () => void }) {
  const count = threads.reduce((sum, thread) => sum + thread.comments.length, 0);
  const said = t("diffLines.countCommentsOnThisLine", { count: count });
  return (
    <button type="button" className="diff-note-mark" aria-expanded={open} onClick={onToggle} title={t(open ? "diffLines.saidClickToHideThem" : "diffLines.saidClickToShowThem", { count, said })} aria-label={said}>
      <span className="button-label">{count}</span>
    </button>
  );
}

/** A picture's label in its line: what it is, and a click shows its letters instead. Copied,
 *  it's the letters (from `data-at` to `data-end` in the line, see diffSelection.ts). */
function PictureChip({ picture, label, onUnfold }: { picture: EmbeddedPicture; label: string; onUnfold?: () => void }) {
  return (
    <button type="button" className="diff-picture-chip" onClick={onUnfold} title={t("diffLines.labelWrittenOutInBase64Click", { label })} data-at={picture.start} data-end={picture.end}>
      <img src={picture.url} alt="" draggable={false} />
      <span className="button-label">{label}</span>
    </button>
  );
}

/** A line's pieces: coloured by syntax, with the changed words marked (and pictures in it folded).
 *  Each says where it starts in the line's text (`data-at`), for copying part of it. */
export function LineText({ parts, onUnfold }: { parts: Folded[]; onUnfold?: () => void }) {
  if (parts.length === 0) return <> </>;
  let at = 0;
  return (
    <>
      {parts.map((part, index) => {
        if (part.picture) {
          at = part.picture.end;
          return <PictureChip key={index} picture={part.picture} label={part.text} onUnfold={onUnfold} />;
        }
        const start = at;
        at += part.text.length;
        const text = part.className ? <span className={part.className}>{part.text}</span> : part.text;
        return part.changed ? (
          <mark key={index} data-at={start}>
            {text}
          </mark>
        ) : (
          <span key={index} data-at={start}>
            {text}
          </span>
        );
      })}
    </>
  );
}

/** A text file's changes: each stretch of changed lines with its line numbers, the changed words marked. */
export function DiffLines({
  hunks,
  picking,
  language,
  split = false,
  wrap = false,
  pictures,
  notes,
  notify,
}: {
  /** A pull request's review threads: each under its line, with a mark beside it that hides or shows it. */
  notes?: LineNotes;
  /** Pictures written into the lines: folded into labels, and shown under the lines they changed in. */
  pictures?: { changes: PictureChange[]; path: string };
  hunks: Hunk[];
  picking?: LinePicking;
  language?: string | null;
  /** Before and after side by side, instead of in one column. */
  split?: boolean;
  /** Long lines wrapped to the width there is, instead of scrolled to (side by side, they always are). */
  wrap?: boolean;
  /** Says what the right-click menu copied, like "Copied 3 lines". */
  notify?: (text: string) => void;
}) {
  const segments = useMemo(() => hunks.map((hunk) => wordSegments(hunk.lines)), [hunks]);
  const syntax = useMemo(() => {
    const total = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
    return total > MAX_HIGHLIGHT_LINES ? null : hunks.map((hunk) => highlightHunk(hunk.lines, language ?? null));
  }, [hunks, language]);
  const order = useMemo(() => changedKeys(hunks), [hunks]);
  // Pictures written into the lines, folded into labels until one is clicked.
  const fold = Boolean(pictures);
  const found = useMemo(() => (fold ? hunks.map((hunk) => hunk.lines.map((line) => picturesIn(line.text))) : null), [hunks, fold]);
  const [unfolded, setUnfolded] = useState<{ hunks: Hunk[]; keys: Set<string> }>({ hunks, keys: new Set() });
  const open = unfolded.hunks === hunks ? unfolded.keys : NOTHING;
  /** The line's pieces, its pictures folded (unless it was unfolded), and how to unfold them. */
  const lineParts = (hunkIndex: number, index: number, parts: Piece[]): { parts: Folded[]; onUnfold?: () => void } => {
    const pictures = found?.[hunkIndex][index] ?? [];
    const key = `${hunkIndex}:${index}`;
    if (pictures.length === 0 || open.has(key)) return { parts };
    return {
      parts: foldPictures(parts, pictures, (picture) => pictureLabel(picture, formatBytes)),
      onUnfold: () => setUnfolded({ hunks, keys: new Set([...open, key]) }),
    };
  };
  /** The pictures that changed in the run of lines ending at `index`, to show under it. */
  const changedAt = (hunkIndex: number, index: number) => pictures?.changes.filter((change) => change.hunk === hunkIndex && change.last === index) ?? [];
  /** The pictures that changed in a run of lines (by their indexes), side by side. */
  const changedIn = (hunkIndex: number, indexes: number[]) => pictures?.changes.filter((change) => change.hunk === hunkIndex && indexes.includes(change.last)) ?? [];
  // Review threads are shown until their mark hides them; other changes start with all shown.
  const [closedNotes, setClosedNotes] = useState<{ hunks: Hunk[]; keys: Set<string> }>({ hunks, keys: new Set() });
  const closed = closedNotes.hunks === hunks ? closedNotes.keys : NOTHING;
  /** A line's threads, by its numbers: the mark's cell beside it, and the threads under it. */
  const noted = (key: string, old: number | null, after: number | null) => {
    const threads = notes ? threadsAtLine(notes.at, old, after) : [];
    const open = !closed.has(key);
    const toggle = () => {
      const next = new Set(closed);
      if (open) next.add(key);
      else next.delete(key);
      setClosedNotes({ hunks, keys: next });
    };
    return {
      mark: notes && (
        <span className="diff-note-cell" role="cell">
          {threads.length > 0 && <NoteMark threads={threads} open={open} onToggle={toggle} />}
        </span>
      ),
      below: notes && threads.length > 0 && open && (
        <div className="diff-notes" role="row">
          <div role="cell">{notes.render(threads)}</div>
        </div>
      ),
    };
  };
  // The code can be selected and copied, without the numbers and signs.
  const root = useRef<HTMLDivElement>(null);
  useCopyableCode(root, hunks);
  // Right-click: copy what's selected, the whole lines, or these changes (the hunk).
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const copy = (text: string, said: string) => void copyText(text).then(() => notify?.(said));
  const openMenu = (event: React.MouseEvent) => {
    const target = event.target as Element;
    // A review thread's own text, and buttons, keep the menus they have.
    if (!root.current || target.closest(".diff-notes, button, a, input, textarea, .diff-inline-picture")) return;
    const hunkElement = target.closest<HTMLElement>(".diff-hunk[data-hunk]");
    if (!hunkElement) return;
    event.preventDefault();
    const hunk = hunks[Number(hunkElement.dataset.hunk)];
    // The line right-clicked: its text, or its number or sign (side by side, on that side).
    const cell = (target.closest(".diff-half, .diff-row") ?? target).querySelector<HTMLElement>(".diff-text[data-line]") ?? target.closest<HTMLElement>(".diff-text[data-line]");
    const [hunkIndex, lineIndex] = (cell?.dataset.line ?? "").split(":").map(Number);
    const here: LineSpan[] = cell ? [{ hunk: hunkIndex, line: lineIndex, from: 0, to: Number.MAX_SAFE_INTEGER }] : [];
    const selected = selectionIn(root.current);
    const text = selected.length > 0 ? spansText(hunks, selected) : null;
    const lines = selected.length > 0 ? wholeLines(selected) : here;
    const items: MenuItem[] = [
      { label: t("diffLines.copy"), icon: <CopyIcon />, shortcut: shortcutLabel("CmdOrCtrl+C"), disabled: text === null, onSelect: () => text !== null && copy(text, t("common.copied")) },
    ];
    if (lines.length > 0) {
      items.push({
        label: selected.length > 0 ? t("diffLines.copyWholeLines") : t("diffLines.copyThisLine"),
        onSelect: () => copy(spansText(hunks, lines), lines.length === 1 ? t("diffLines.copiedTheLine") : t("diffLines.copiedLineslabel", { linesLabel: linesLabel(lines.length) })),
      });
    }
    if (hunk) {
      items.push({
        label: t("diffLines.copyTheseChanges"),
        icon: <CodeIcon />,
        separated: true,
        onSelect: () => {},
        submenu: [
          { label: t("diffLines.asTheyAreNow"), disabled: !hasSide(hunk, "new"), onSelect: () => copy(hunkSide(hunk, "new"), t("diffLines.copiedTheseChangesAsTheyAreNow")) },
          { label: t("diffLines.asTheyWere"), disabled: !hasSide(hunk, "old"), onSelect: () => copy(hunkSide(hunk, "old"), t("diffLines.copiedTheseChangesAsTheyWere")) },
          { label: t("diffLines.asAPatchWithAnd"), onSelect: () => copy(hunkPatch(hunk), t("diffLines.copiedTheseChangesAsAPatch")) },
        ],
      });
    }
    setMenu({ x: event.clientX, y: event.clientY, items });
  };
  /** Where a shift-click range starts: the line last clicked. */
  const anchor = useRef<string | null>(null);
  /** While dragging over the line numbers: whether lines are being chosen or let go. */
  const dragging = useRef<{ choose: boolean; from: string; base: Set<string> } | null>(null);

  useEffect(() => {
    const stop = () => (dragging.current = null);
    window.addEventListener("pointerup", stop);
    return () => window.removeEventListener("pointerup", stop);
  }, []);

  const press = (key: string, event: React.PointerEvent) => {
    if (!picking || event.button !== 0) return;
    event.preventDefault();
    const { selected } = picking;
    if (event.shiftKey && anchor.current) {
      picking.onSelect(new Set([...selected, ...keysBetween(order, anchor.current, key)]));
      return;
    }
    const choose = !selected.has(key);
    const next = new Set(selected);
    if (choose) next.add(key);
    else next.delete(key);
    anchor.current = key;
    dragging.current = { choose, from: key, base: new Set(selected) };
    picking.onSelect(next);
  };

  const enter = (key: string) => {
    const drag = dragging.current;
    if (!picking || !drag) return;
    const next = new Set(drag.base);
    for (const each of keysBetween(order, drag.from, key)) {
      if (drag.choose) next.add(each);
      else next.delete(each);
    }
    picking.onSelect(next);
  };

  return (
    <>
    <div
      ref={root}
      className={`diff-lines${picking ? " picking" : ""}${split ? " split" : ""}${wrap ? " wrap" : ""}${notes ? " noted" : ""}`}
      role="table"
      aria-label={t("diffLines.changedLines")}
      // Side by side, a selection stays on the side it starts on.
      onPointerDown={split ? (event) => root.current && startSelecting(root.current, event.target, event.button) : undefined}
      onContextMenu={openMenu}
    >
      {hunks.map((hunk, hunkIndex) => {
        const keys = picking ? hunkKeys(hunk) : [];
        const chosenHere = picking ? keys.filter((key) => picking.selected.has(key)) : [];
        const rows = split ? splitRows(hunk.lines) : [];
        // Side by side, the pictures that changed in a run of rows go under its last row.
        const picturesBelow = split && pictures ? runEnds(rows, (indexes) => changedIn(hunkIndex, indexes)) : null;
        return (
          <div key={hunkIndex} className="diff-hunk" role="rowgroup" data-hunk={hunkIndex}>
            <div className="diff-hunk-header" role="row">
              <span className="diff-hunk-dots" role="cell">
                ⋯
              </span>
              {hunk.section && (
                <span className="diff-hunk-section" role="cell">
                  {hunk.section}
                </span>
              )}
              {picking && keys.length > 0 && (
                <span className="diff-hunk-actions" role="cell">
                  {picking.side === "unstaged" ? (
                    <>
                      <button
                        className="hunk-button"
                        disabled={picking.busy}
                        onClick={() => picking.onApply("discard", keys)}
                        title={t("diffLines.undoTheseChangesInTheFile")}
                      >
                        <span className="button-label">{t("diffLines.discard")}</span>
                      </button>
                      <button className="hunk-button primary" disabled={picking.busy} onClick={() => picking.onApply("stage", keys)} title={t("diffLines.stageTheseChanges")}>
                        <span className="button-label">{t("diffLines.stage")}</span>
                      </button>
                    </>
                  ) : (
                    <button className="hunk-button primary" disabled={picking.busy} onClick={() => picking.onApply("unstage", keys)} title={t("diffLines.takeTheseChangesOutOfWhats")}>
                      <span className="button-label">{t("diffLines.unstage")}</span>
                    </button>
                  )}
                  {chosenHere.length > 0 && <span className="hunk-chosen">{t("diffLines.chosenherecountChosen", { chosenHereCount: chosenHere.length })}</span>}
                </span>
              )}
            </div>
            {split &&
              rows.map(({ left, right }, rowIndex) => {
                // One side of a row: the line before (left) or after (right) the change.
                const half = (index: number | null, side: "left" | "right") => {
                  if (index === null) return <div className="diff-half empty" aria-hidden />;
                  const line = hunk.lines[index];
                  const key = picking ? lineKey(line) : null;
                  const chosen = key !== null && picking!.selected.has(key);
                  const pick = key
                    ? {
                        onPointerDown: (event: React.PointerEvent) => press(key, event),
                        onPointerEnter: () => enter(key),
                        title: chosen ? t("diffLines.chosenClickToLeaveItOut") : t("diffLines.clickToChooseThisLineShift"),
                      }
                    : undefined;
                  const number = side === "left" ? line.old : line.new;
                  return (
                    // A cell of the row: whether its line is chosen is in its number's name.
                    <div className={`diff-half ${line.kind}${key ? " pickable" : ""}${chosen ? " chosen" : ""}`} role="cell" data-side={side}>
                      <span className="diff-number" aria-label={number ? t(side === "left" ? (chosen ? "diffLines.lineNumberBeforeChosen" : "diffLines.lineNumberBefore") : chosen ? "diffLines.lineNumberAfterChosen" : "diffLines.lineNumberAfter", { number }) : undefined} {...pick}>
                        {number ?? ""}
                      </span>
                      <span className="diff-sign" aria-hidden {...pick}>
                        {SIGNS[line.kind]}
                      </span>
                      <span className="diff-text" data-line={`${hunkIndex}:${index}`}>
                        <LineText {...lineParts(hunkIndex, index, pieces(line.text, syntax?.[hunkIndex][index] ?? null, segments[hunkIndex][index]))} />
                      </span>
                    </div>
                  );
                };
                const below = picturesBelow?.get(rowIndex);
                const note = noted(`${hunkIndex}:s${rowIndex}`, left !== null ? hunk.lines[left].old : null, right !== null ? hunk.lines[right].new : null);
                return (
                  <Fragment key={rowIndex}>
                    <div className="diff-split-row" role="row">
                      {half(left, "left")}
                      {half(right, "right")}
                      {note.mark}
                    </div>
                    {note.below}
                    {below?.map((change, index) => <InlinePicture key={index} change={change} path={pictures!.path} split />)}
                  </Fragment>
                );
              })}
            {!split && hunk.lines.map((line, lineIndex) => {
              const parts = segments[hunkIndex][lineIndex];
              const key = picking ? lineKey(line) : null;
              const chosen = key !== null && picking!.selected.has(key);
              const pick = key
                ? {
                    onPointerDown: (event: React.PointerEvent) => press(key, event),
                    onPointerEnter: () => enter(key),
                    title: chosen ? t("diffLines.chosenClickToLeaveItOut") : t("diffLines.clickToChooseThisLineShift"),
                  }
                : undefined;
              const shown = lineParts(hunkIndex, lineIndex, pieces(line.text, syntax?.[hunkIndex][lineIndex] ?? null, parts));
              const below = changedAt(hunkIndex, lineIndex);
              const note = noted(`${hunkIndex}:${lineIndex}`, line.old, line.new);
              return (
                <Fragment key={lineIndex}>
                  <div className={`diff-row ${line.kind}${key ? " pickable" : ""}${chosen ? " chosen" : ""}`} role="row" aria-selected={key ? chosen : undefined}>
                    <span className="diff-number" role="cell" aria-label={line.old ? t("diffLines.lineOldBefore", { old: line.old }) : undefined} {...pick}>
                      {line.old ?? ""}
                    </span>
                    <span className="diff-number" role="cell" aria-label={line.new ? t("diffLines.lineNewAfter", { new: line.new }) : undefined} {...pick}>
                      {line.new ?? ""}
                    </span>
                    <span className="diff-sign" aria-hidden {...pick}>
                      {SIGNS[line.kind]}
                    </span>
                    <span className="diff-text" role="cell" data-line={`${hunkIndex}:${lineIndex}`}>
                      <LineText {...shown} />
                    </span>
                    {note.mark}
                  </div>
                  {note.below}
                  {below.map((change, index) => (
                    <InlinePicture key={index} change={change} path={pictures!.path} />
                  ))}
                </Fragment>
              );
            })}
          </div>
        );
      })}
    </div>
    {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}
