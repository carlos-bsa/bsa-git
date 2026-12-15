import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { PAGE_SIZE, type CommitDetails, type CommitRow, type RepoSnapshot } from "../api";
import { countChanges } from "../lib/changes";
import { slotsFor } from "../lib/days";
import { onLabelDrop } from "../lib/drag";
import type { RefPill } from "../lib/refs";
import type { SelectHow } from "../lib/selection";
import { ThemeContext } from "../app/useAppearance";
import { GraphColoursContext } from "../app/useGraphColours";
import { lanesOf, laneTips, type LaneLabel } from "../lib/lanes";
import { useGraphCanvas } from "./commitList/canvases";
import { DENSE_ROW_HEIGHT, FOOTER_HEIGHT, GRAPH_PADDING, laneWidthFor, ROW_HEIGHT, useColumnLayout, type ColumnOptions, type ColumnWidths } from "./commitList/layout";
import { ListHeader } from "./commitList/ListHeader";
import { DaySeparator, ListRow, type RowHandlers } from "./commitList/ListRow";
import { glowRect, MarkGlow, MarkHover } from "./commitList/MarkHover";
import { useMarkStrip } from "./commitList/useMarkStrip";
import { useRevealSelected } from "./commitList/useReveal";
import { CommitPreview } from "./CommitPreview";
import { hintAt, HintsInCardContext } from "./hints";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { locale, t } from "../i18n";

export { DEFAULT_COLUMNS, labelsBesideMessage, type ColumnOptions, type ColumnWidths, type LabelPlace } from "./commitList/layout";

/** How long the pointer rests on a commit before its preview shows, in milliseconds. */
const PREVIEW_DELAY = 650;
/** How long the list's width has to stay put before its columns ease again. */
const WIDTH_SETTLE = 160;

interface Props {
  snapshot: RepoSnapshot;
  selectedId: string | null;
  /** When several commits are selected: all of them, including `selectedId`. */
  selectedIds: Set<string> | null;
  onSelect: (id: string | null, how?: SelectHow) => void;
  /** While searching: the ids of the matching commits. Other rows are dimmed. */
  matchIds: Set<string> | null;
  /** Smaller rows, to see more at once. */
  dense: boolean;
  columnWidths: ColumnWidths;
  onColumnWidths: (widths: ColumnWidths) => void;
  columnOptions: ColumnOptions;
  /** Dividers like "Yesterday" or "October" between commits from different periods. */
  daySeparators: boolean;
  /** Pull requests' numbers on the labels, beside their checks' icon (otherwise the icon alone). */
  prNumbers?: boolean;
  /** Right-click on the column headings. */
  onHeaderContextMenu: (x: number, y: number) => void;
  /** The View button at the end of the column headings, which the View panel opens under. */
  viewButton: RefObject<HTMLButtonElement | null>;
  /** Opens the View panel, or closes it. */
  onViewMenu: () => void;
  /** Right-click on a row, at window coordinates (x, y). */
  onContextMenu: (commit: CommitRow, x: number, y: number) => void;
  /** A click on a commit's CI dot. */
  onShowChecks: (commit: CommitRow) => void;
  /** Double-click on a branch label. */
  onPillActivate: (pill: RefPill, commit: CommitRow) => void;
  onPillContextMenu: (pill: RefPill, commit: CommitRow, x: number, y: number) => void;
  /** The labels that didn't fit next to a commit ("+2"): pick one for its menu. */
  onMorePills: (pills: RefPill[], commit: CommitRow, x: number, y: number) => void;
  /** Alt+click on a branch label. */
  onPillFocus: (pill: RefPill, commit: CommitRow) => void;
  /** While a branch or author is highlighted: the commits that stay bright. Other rows fade. */
  focusIds: Set<string> | null;
  /** Where you left off when you were last here: a mark beside the scrollbar (useSinceLastHere). */
  leftOffId?: string | null;
  /** Show a commit's preview when the pointer rests on it. */
  previews: boolean;
  loadDetails: (id: string) => Promise<CommitDetails>;
  /** A branch or tag label was dropped on a commit. */
  onDropRef: (revision: string, commit: CommitRow, x: number, y: number) => void;
  /** Where to scroll to when the list first appears. */
  initialScrollTop: number;
  onScrollChange: (scrollTop: number) => void;
  onLoadMore: () => void;
  loadingMore: boolean;
  /** The pointer is on this branch or tag label, in the sidebar or the graph: its lanes light up. */
  laneLabel: LaneLabel | null;
  /** The pointer is on a branch or tag label in the graph, or has left it (null). */
  onLaneHover: (label: LaneLabel | null) => void;
}

/**
 * The commit list with its graph. Only the rows on screen (and a few around them) are
 * rendered, so a history of any length scrolls smoothly.
 */
export function CommitList(props: Props) {
  const { snapshot, selectedId, selectedIds, onSelect, matchIds, dense, columnWidths, onColumnWidths } = props;
  const { columnOptions: show, onLoadMore, loadingMore } = props;
  const { commits, headCommit } = snapshot;
  const scroller = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const markerCanvas = useRef<HTMLCanvasElement>(null);
  const [scrollTop, setScrollTop] = useState(props.initialScrollTop);
  const [viewport, setViewport] = useState({ width: 0, height: 0, scrollbar: 0 });
  // The hover card: the commit, where the pointer is, and what's under it says (hints.ts).
  const [preview, setPreview] = useState<{ commit: CommitRow; x: number; y: number; hint: string | null } | null>(null);
  const previewTimer = useRef<number | undefined>(undefined);
  const hidePreview = () => {
    window.clearTimeout(previewTimer.current);
    setPreview(null);
  };

  const rowHeight = dense ? DENSE_ROW_HEIGHT : ROW_HEIGHT;
  const indexById = useMemo(() => new Map(commits.map((commit, index) => [commit.id, index])), [commits]);
  const slots = useMemo(() => slotsFor(commits, props.daySeparators), [commits, props.daySeparators]);
  /** The list row of each commit. */
  const slotOf = useMemo(() => {
    const result = new Array<number>(commits.length);
    slots.forEach((slot, index) => {
      if (typeof slot === "number") result[slot] = index;
    });
    return result;
  }, [slots, commits.length]);
  const changeCounts = useMemo(() => (snapshot.worktree ? countChanges(snapshot.worktree) : undefined), [snapshot.worktree]);
  const selectedIndex = selectedId ? (indexById.get(selectedId) ?? -1) : -1;
  const contentHeight = slots.length * rowHeight + (snapshot.truncated ? FOOTER_HEIGHT : 0);
  const [settledWidth, setSettledWidth] = useState(0);
  // Commits as their authors' pictures (or dots), from Appearance.
  const { colors, curves, nodes, ciDots } = useContext(ThemeContext);
  const avatars = nodes === "authors";
  const laneWidth = laneWidthFor(avatars, dense);
  const layout = useColumnLayout({ commits, slots, rowHeight, scrollTop, viewport, settledWidth, columnWidths, show, laneWidth, authorsOnGraph: avatars });
  const { first, last, columns, refsWidth, graphWidth } = layout;

  useLayoutEffect(() => {
    const element = scroller.current!;
    const read = () => ({ width: element.clientWidth, height: element.clientHeight, scrollbar: element.offsetWidth - element.clientWidth });
    // While the width keeps changing (a side panel sliding open or closed, the window being
    // resized), the columns follow it frame by frame without easing: easing towards a width
    // that moves every frame made them lag and swing back and forth. Once the width has
    // stayed put, easing comes back, and the layout switches to (or from) the compact one
    // for narrow lists if it has to, in one eased step.
    let settle: ReturnType<typeof setTimeout> | undefined;
    let width = 0;
    const measure = () => {
      const next = read();
      if (width === 0) setSettledWidth(next.width);
      else if (next.width !== width) {
        document.body.classList.add("list-resizing");
        clearTimeout(settle);
        settle = setTimeout(() => {
          document.body.classList.remove("list-resizing");
          setSettledWidth(element.clientWidth);
        }, WIDTH_SETTLE);
      }
      width = next.width;
      setViewport(next);
    };
    measure();
    element.scrollTop = props.initialScrollTop;
    // Focus the list so the arrow keys work straight away.
    element.focus({ preventScroll: true });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      clearTimeout(settle);
      document.body.classList.remove("list-resizing");
    };
  // Only the first time: where the list was left.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Labels dragged onto a row.
  const dropRef = useRef(props.onDropRef);
  dropRef.current = props.onDropRef;
  useEffect(
    () =>
      onLabelDrop((revision, targetId, x, y) => {
        const index = indexById.get(targetId);
        if (index !== undefined) dropRef.current(revision, commits[index], x, y);
      }),
    [indexById, commits],
  );

  // A search fades the other commits' lines and nodes too, as it does their rows, and so
  // does a highlighted branch: with both, only the matches in its history stay bright.
  const focusIds = props.focusIds;
  const brightIds = useMemo(() => {
    if (matchIds === null) return focusIds;
    if (focusIds === null) return matchIds;
    return new Set([...matchIds].filter((id) => focusIds.has(id)));
  }, [matchIds, focusIds]);
  // The lanes of the branch whose label the pointer is on, from where it is and where its
  // copies on remotes are: they light up, the rest fades.
  const laneLabel = props.laneLabel;
  const tipIds = useMemo(() => (laneLabel ? laneTips(commits, laneLabel) : []), [laneLabel, commits]);
  const litLanes = useMemo(() => lanesOf(commits, indexById, tipIds), [commits, indexById, tipIds]);
  const graphColours = useContext(GraphColoursContext);
  useGraphCanvas(canvas, { commits, slots, first, last, width: graphWidth, rowHeight, headId: headCommit, selectedId, focusIds: brightIds, colors, graphColours, curves, laneWidth, avatars, litLanes });
  const marked = useMemo(() => selectedIds ?? new Set(selectedId ? [selectedId] : []), [selectedIds, selectedId]);
  // The marks beside the scrollbar, and the card for those the pointer is on.
  const { markAt, setMarkAt, near, tipMarks, tipStrip, body } = useMarkStrip(markerCanvas, { commits, slotOf, indexById, rowHeight, contentHeight, viewport, matchIds, headId: headCommit, marked, leftOffId: props.leftOffId, colors, tipIds });
  const { arrival, pickedHere } = useRevealSelected(scroller, selectedId, selectedIndex, slotOf, rowHeight);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (commits.length === 0) return;
    const page = Math.max(1, Math.floor(viewport.height / rowHeight) - 1);
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page, Home: -commits.length, End: commits.length };
    if (event.key === "Escape") {
      onSelect(null);
    } else if (event.key in moves) {
      const from = selectedIndex < 0 ? (moves[event.key] > 0 ? -1 : commits.length) : selectedIndex;
      const next = Math.min(commits.length - 1, Math.max(0, from + moves[event.key]));
      pickedHere();
      onSelect(commits[next].id, { extend: event.shiftKey });
    } else {
      return;
    }
    event.preventDefault();
  };

  const metrics = useMemo(() => ({ rowHeight, laneWidth, padding: GRAPH_PADDING }), [rowHeight, laneWidth]);
  // One set of handlers for every row, reading the latest props when called, so rows don't
  // re-render just because the list did.
  const handlers = useRef<RowHandlers>(null!);
  handlers.current = {
    onSelect: (id, how) => {
      hidePreview();
      pickedHere();
      onSelect(id, how);
    },
    onContextMenu: (commit, x, y) => {
      hidePreview();
      props.onContextMenu(commit, x, y);
    },
    onPillActivate: props.onPillActivate,
    onPillContextMenu: props.onPillContextMenu,
    onMorePills: props.onMorePills,
    onPillFocus: props.onPillFocus,
    onLaneHover: props.onLaneHover,
    onHover: (event, commit) => {
      window.clearTimeout(previewTimer.current);
      // Not beside the scrollbar, where the marks have a card of their own (MarkHover).
      const list = body.current?.getBoundingClientRect();
      const onMarks = list !== undefined && event.clientX >= list.right - (viewport.scrollbar || 6) - 2;
      if (!props.previews || commit.kind === "worktree" || event.buttons || onMarks) return setPreview(null);
      const { clientX: x, clientY: y } = event;
      const hint = hintAt(event.target);
      // The card's already up for this commit: what's under the pointer shows straight away.
      setPreview((shown) => (shown && shown.commit.id === commit.id && shown.hint !== hint ? { ...shown, hint } : shown));
      previewTimer.current = window.setTimeout(() => setPreview({ commit, x, y, hint }), PREVIEW_DELAY);
    },
    onLeave: hidePreview,
    onShowChecks: (commit) => {
      hidePreview();
      props.onShowChecks(commit);
    },
  };
  const rows = [];
  for (let slotIndex = first; slotIndex < last; slotIndex++) {
    const slot = slots[slotIndex];
    if (slot === undefined) continue;
    if (typeof slot !== "number") {
      rows.push(<DaySeparator key={`day:${slot.before}`} day={slot.day} top={slotIndex * rowHeight} height={rowHeight} />);
      continue;
    }
    const commit = commits[slot];
    if (!commit) continue;
    rows.push(
      <ListRow
        key={commit.id}
        commit={commit}
        top={slotIndex * rowHeight}
        height={rowHeight}
        metrics={metrics}
        lanes={colors.lanes}
        visible={layout.visible}
        options={show}
        ciDots={ciDots}
        changes={commit.kind === "worktree" ? changeCounts : undefined}
        narrow={layout.narrow}
        dense={dense}
        selected={commit.id === selectedId || Boolean(selectedIds?.has(commit.id))}
        primary={commit.id === selectedId}
        authorNode={avatars && commit.kind === "commit" && commit.parents.length <= 1}
        head={commit.id === headCommit}
        dimmed={brightIds !== null && !brightIds.has(commit.id)}
        lit={litLanes.some((lane) => lane.ids.has(commit.id))}
        arrival={arrival?.id === commit.id ? arrival.key : 0}
        handlers={handlers}
      />,
    );
  }

  return (
    <section
      className={`commit-list${dense ? " dense" : ""}${props.prNumbers ? " pr-numbers" : ""}${layout.graphGrowing ? " graph-growing" : ""}${litLanes.length > 0 ? " lane-lit" : ""}`}
      aria-label={t("common.commits")}
      // The rows' columns: set here, so a new width restyles the rows without re-rendering them.
      style={{ ["--list-columns" as string]: columns, ["--refs-width" as string]: `${refsWidth}px`, ["--graph-width" as string]: `${graphWidth}px` }}
    >
      <ListHeader
        columns={columns}
        visible={layout.visible}
        options={show}
        narrow={layout.narrow}
        refsWidth={refsWidth}
        graphWidth={graphWidth}
        columnWidths={columnWidths}
        onColumnWidths={onColumnWidths}
        scrollbar={viewport.scrollbar}
        onContextMenu={props.onHeaderContextMenu}
        viewButton={props.viewButton}
        onViewMenu={props.onViewMenu}
      />
      <div
        ref={body}
        className="list-body"
        onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const width = viewport.scrollbar || 6;
          if (event.buttons === 0 && commits.length > 0 && event.clientX >= rect.right - width - 2) {
            hidePreview();
            const strip = { top: rect.top, right: rect.right, bottom: rect.top + viewport.height, width };
            setMarkAt({ y: Math.min(Math.max(event.clientY - rect.top, 0), viewport.height), strip });
          } else if (markAt) setMarkAt(null);
        }}
        onPointerLeave={() => setMarkAt(null)}
      >
        <canvas ref={markerCanvas} className="list-markers" aria-hidden />
        <div
          ref={scroller}
          className="list-scroller"
          tabIndex={0}
          onScroll={(event) => {
            hidePreview();
            setScrollTop(event.currentTarget.scrollTop);
            props.onScrollChange(event.currentTarget.scrollTop);
          }}
          onKeyDown={onKeyDown}
          role="listbox"
          aria-label={t("common.commits")}
          aria-multiselectable
          // Only while its row is drawn: the list draws the rows in view, and a name for one that
          // isn't there points at nothing.
          aria-activedescendant={selectedId && selectedIndex >= 0 && slotOf[selectedIndex] >= first && slotOf[selectedIndex] < last ? `commit-${selectedId}` : undefined}
        >
          {commits.length === 0 ? (
            <div className="list-empty">{t("commitList.thisRepositoryDoesntHaveAnyCommits")}</div>
          ) : (
            <div className="list-spacer" style={{ height: contentHeight }}>
              {/* With the hover card on, what's in a row says what it is in the card, not in a tooltip. */}
              <HintsInCardContext.Provider value={Boolean(props.previews)}>{rows}</HintsInCardContext.Provider>
              {/* In the same columns as the rows, so the lines move with the nodes. */}
              <div className="graph-layer" style={{ top: first * rowHeight }}>
                <canvas ref={canvas} className="graph-canvas" />
              </div>
              {snapshot.truncated && (
                <div className="list-footer" style={{ top: slots.length * rowHeight, height: FOOTER_HEIGHT }}>
                  <span>{t("commitList.showingTheCommitcountMostRecentCommits", { commitCount: commits.length.toLocaleString(locale()) })}</span>
                  <Button kind="tool" onClick={onLoadMore} disabled={loadingMore}>
                    {loadingMore ? <Loader inline size={18} title={t("commitList.loading")} /> : t("commitList.loadPageSizeMore", { PAGE_SIZE: PAGE_SIZE.toLocaleString(locale()) })}
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {preview && <CommitPreview commit={preview.commit} x={preview.x} y={preview.y} hint={preview.hint} loadDetails={props.loadDetails} />}
      {tipStrip &&
        [...new Set(tipMarks.map((mark) => mark.index))].map((index) => {
          const own = tipMarks.filter((mark) => mark.index === index);
          return <MarkGlow key={index} color={own[0].color} rect={glowRect(own, tipStrip.width)} strip={tipStrip} />;
        })}
      {markAt && near.length > 0 && <MarkHover near={near} strip={markAt.strip} commits={commits} headBranch={snapshot.headBranch} />}
    </section>
  );
}
