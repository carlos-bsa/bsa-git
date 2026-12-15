import { useLayoutEffect, type RefObject } from "react";
import type { CommitRow } from "../../api";
import { laneColor } from "../../lib/colors";
import type { CanvasColors, CurveStyle } from "../../lib/appearance";
import type { GraphColours } from "../../lib/branchColours";
import type { Slot } from "../../lib/days";
import type { Lane } from "../../lib/lanes";
import { canvasScale } from "../../lib/platform";
import { paintGraph } from "../graphPainter";
import { DENSE_ROW_HEIGHT, GRAPH_PADDING, nodeAvatarSize } from "./layout";

/**
 * Size a canvas for `ratio` of its pixels to a CSS pixel (the screen's pixel density unless
 * given), and get it ready to draw in CSS pixels.
 */
function prepare(element: HTMLCanvasElement, width: number, height: number, ratio = window.devicePixelRatio || 1) {
  const pixelWidth = Math.ceil(width * ratio);
  const pixelHeight = Math.ceil(height * ratio);
  if (element.width !== pixelWidth) element.width = pixelWidth;
  if (element.height !== pixelHeight) element.height = pixelHeight;
  element.style.width = `${width}px`;
  element.style.height = `${height}px`;
  const ctx = element.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return ctx;
}

interface GraphInput {
  commits: CommitRow[];
  slots: Slot[];
  /** The rendered rows, from `first` up to `last`. */
  first: number;
  last: number;
  width: number;
  rowHeight: number;
  headId: string | null;
  selectedId: string | null;
  focusIds: Set<string> | null;
  colors: CanvasColors;
  /** Each commit's colours and its lines'. */
  graphColours: GraphColours;
  curves: CurveStyle;
  laneWidth: number;
  /** Commits are authors' pictures (ListRow): the painter leaves them out. */
  avatars: boolean;
  /** A branch's lanes, lit up: the pointer is on one of its labels. */
  litLanes: Lane[];
}

/** Draw the graph for the rendered rows. */
export function useGraphCanvas(canvas: RefObject<HTMLCanvasElement | null>, input: GraphInput) {
  const { commits, slots, first, last, width, rowHeight, headId, selectedId, focusIds, colors, graphColours, curves, laneWidth, avatars, litLanes } = input;
  useLayoutEffect(() => {
    if (!canvas.current) return;
    // Finer than the screen below 200%, for smooth curves (see canvasScale).
    const scale = canvasScale();
    const ctx = prepare(canvas.current, width, Math.max(0, last - first) * rowHeight, scale);
    if (!ctx) return;
    paintGraph(ctx, commits, slots, first, last, {
      rowHeight,
      laneWidth,
      padding: GRAPH_PADDING,
      headId,
      selectedId,
      focusIds,
      background: colors.background,
      selectedBackground: colors.selectedBackground,
      ring: colors.ring,
      lanes: colors.lanes,
      colours: graphColours,
      curves,
      avatars,
      pictureSize: nodeAvatarSize(rowHeight === DENSE_ROW_HEIGHT),
      litLanes,
      blurScale: scale / (window.devicePixelRatio || 1),
    });
  }, [canvas, commits, slots, first, last, width, headId, selectedId, rowHeight, focusIds, colors, graphColours, curves, laneWidth, avatars, litLanes]);
}

/** A mark next to the scrollbar. */
export interface ScrollMark {
  /** A branch's tip, a search match, the checked-out commit, a selected one, or where you left off (useSinceLastHere). */
  kind: "branch" | "match" | "head" | "selected" | "leftOff";
  /** The commit it marks. */
  index: number;
  /** How far down the strip it is, in pixels. */
  y: number;
  color: string;
}

interface MarkInput {
  commits: CommitRow[];
  /** The list row of each commit. */
  slotOf: number[];
  indexById: Map<string, number>;
  rowHeight: number;
  /** The height of everything in the list, and of the strip (the part on screen). */
  contentHeight: number;
  height: number;
  matchIds: Set<string> | null;
  headId: string | null;
  selectedIds: Set<string>;
  /** Where you left off when you were last here: the commit main was on. */
  leftOffId?: string | null;
  colors: CanvasColors;
  /** Each commit's colours: a branch's tip is marked in its colour. */
  graphColours?: GraphColours;
}

/** The marks next to the scrollbar, in the order they're drawn (later ones on top). */
export function scrollMarks(input: MarkInput): ScrollMark[] {
  const { commits, slotOf, indexById, rowHeight, contentHeight, height, matchIds, headId, selectedIds, leftOffId, colors, graphColours } = input;
  const total = Math.max(contentHeight, height);
  const marks: ScrollMark[] = [];
  const add = (kind: ScrollMark["kind"], index: number | undefined, color: string) => {
    if (index !== undefined) marks.push({ kind, index, color, y: ((slotOf[index] + 0.5) * rowHeight * height) / total });
  };
  commits.forEach((commit, index) => {
    if (commit.refs.some((ref) => ref.kind === "branch")) add("branch", index, graphColours?.byId.get(commit.id)?.node ?? laneColor(commit.graph.column, colors.lanes));
  });
  matchIds?.forEach((id) => add("match", indexById.get(id), colors.match));
  if (leftOffId) add("leftOff", indexById.get(leftOffId), colors.accent);
  if (headId) add("head", indexById.get(headId), colors.accent);
  selectedIds.forEach((id) => add("selected", indexById.get(id), colors.ring));
  return marks;
}

/** How close to a mark the pointer has to be to point at it, in pixels. */
const NEAR = 4;

/** The marks the pointer is on, at `y` down the strip, nearest first. */
export function marksNear(marks: ScrollMark[], y: number): ScrollMark[] {
  return marks.filter((mark) => Math.abs(mark.y - y) <= NEAR).sort((a, b) => Math.abs(a.y - y) - Math.abs(b.y - y));
}

/** How thick each kind of mark is, and how far in from the strip's edges. */
const MARK_SIZE: Record<ScrollMark["kind"], { size: number; inset: number }> = {
  branch: { size: 2, inset: 3 },
  match: { size: 2, inset: 1 },
  head: { size: 3, inset: 0 },
  selected: { size: 2, inset: 0 },
  leftOff: { size: 2, inset: 0 },
};

/**
 * Where a mark is drawn on a strip `width` wide: its rectangle, in pixels from the strip's
 * top left. The insets are for the 12px strip beside a scrollbar: a narrower one takes less off.
 */
export function markRect(mark: ScrollMark, width: number) {
  const { size } = MARK_SIZE[mark.kind];
  const inset = MARK_SIZE[mark.kind].inset * Math.min(1, width / 12);
  return { x: inset, y: Math.round(mark.y - size / 2), width: width - inset * 2, height: size };
}

/**
 * Draws the marks next to the scrollbar: branch tips, search matches, the checked-out commit
 * and the selection. The marks of the commits in `lit` are left out: the pointer is on them,
 * and they're drawn glowing over the scrollbar instead (MarkHover).
 */
export function useScrollMarkers(
  canvas: RefObject<HTMLCanvasElement | null>,
  marks: ScrollMark[],
  viewport: { height: number; scrollbar: number },
  lit: ReadonlySet<number>,
) {
  useLayoutEffect(() => {
    // Under the scrollbar; with scrollbars that overlay the content, a thin strip at the edge.
    const width = viewport.scrollbar || 6;
    const { height } = viewport;
    if (!canvas.current || !height) return;
    const ctx = prepare(canvas.current, width, height);
    if (!ctx) return;
    for (const mark of marks) {
      if (lit.has(mark.index)) continue;
      const rect = markRect(mark, width);
      ctx.fillStyle = mark.color;
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    }
  }, [canvas, viewport, marks, lit]);
}
