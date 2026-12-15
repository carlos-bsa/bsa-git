import { memo, useContext, type CSSProperties, type MouseEvent, type RefObject } from "react";
import { BisectMarksContext, type BisectMark } from "../../lib/bisect";
import { EditingMarksContext } from "../../lib/editingMarks";
import { CiStatesContext, describeCiState } from "../../lib/ciStates";

const BISECT_TITLES: Record<BisectMark, string> = {
  good: t("listRow.markedGoodWhileBisectingItWorks"),
  bad: t("listRow.markedBadWhileBisectingItsBroken"),
  skipped: t("listRow.skippedWhileBisecting"),
  found: t("listRow.theFirstBadCommitFoundBy"),
};
import type { CommitRow } from "../../api";
import type { ChangeCounts as Counts } from "../../lib/changes";
import type { CiDots } from "../../lib/appearance";
import { GraphColoursContext } from "../../app/useGraphColours";
import { laneColor } from "../../lib/colors";
import { pressCommit } from "../../lib/drag";
import { pillLane, type LaneLabel } from "../../lib/lanes";
import { compactTime, fullDate, shortId } from "../../lib/format";
import type { RefPill } from "../../lib/refs";
import type { SelectHow } from "../../lib/selection";
import { Avatar } from "../Avatar";
import { PencilIcon } from "../Icons";
import { HintsInCardContext, useHint } from "../hints";
import { ChangeCounts } from "../ChangeCounts";
import { laneX, type GraphMetrics } from "../graphPainter";
import { RefPills } from "../RefPills";
import { ciOffset, labelsBesideMessage, nodeAvatarSize, REFS_PADDING, type ColumnOptions, type VisibleColumns } from "./layout";
import { t } from "../../i18n";

/** What a row does when it's clicked, hovered, … (the list's latest, read at the time). */
export interface RowHandlers {
  onSelect: (id: string, how?: SelectHow) => void;
  onContextMenu: (commit: CommitRow, x: number, y: number) => void;
  onPillActivate: (pill: RefPill, commit: CommitRow) => void;
  onPillContextMenu: (pill: RefPill, commit: CommitRow, x: number, y: number) => void;
  onPillFocus: (pill: RefPill, commit: CommitRow) => void;
  /** The labels that didn't fit next to a commit: pick one for its menu. */
  onMorePills: (pills: RefPill[], commit: CommitRow, x: number, y: number) => void;
  onHover: (event: MouseEvent, commit: CommitRow) => void;
  /** The pointer is on a branch or tag label, or has left it (null): its lanes light up. */
  onLaneHover: (label: LaneLabel | null) => void;
  onLeave: () => void;
  /** A click on a commit's CI dot: its checks, each run as a graph. */
  onShowChecks: (commit: CommitRow) => void;
}

interface RowProps {
  commit: CommitRow;
  top: number;
  height: number;
  metrics: GraphMetrics;
  /** The lane colours in use. */
  lanes: string[];
  visible: VisibleColumns;
  options: ColumnOptions;
  /** How a dot on the graph shows its checks (a node with its author's picture has them beside it). */
  ciDots: CiDots;
  /** For the uncommitted changes row: how many files changed. */
  changes?: Counts;
  narrow: boolean;
  dense: boolean;
  selected: boolean;
  /** The commit whose details are shown (the last one clicked). */
  primary: boolean;
  /** Shown on the graph as its author's picture (or initials), ringed in its lane's colour. */
  authorNode: boolean;
  /** The checked-out commit. */
  head: boolean;
  /** Not a search match, or outside the highlighted history. */
  dimmed: boolean;
  /** In the lane that's lit up: the pointer is on one of its branch's labels. */
  lit: boolean;
  /** You just jumped to this commit: it pulses (a new number each time, 0 when not). */
  arrival: number;
  handlers: RefObject<RowHandlers>;
}

/**
 * One commit in the list: its labels, message, author, date and SHA. The graph is drawn
 * under the rows, on a canvas. The columns come from the list (CSS variables), so a new
 * width doesn't re-render the rows, and a row re-renders only when what it shows changes.
 */
export const ListRow = memo(function ListRow(props: RowProps) {
  const { commit, top, height, metrics, lanes, visible, options, ciDots, changes, narrow, dense, handlers } = props;
  const { selected, primary, dimmed, authorNode, head, lit, arrival } = props;
  const bisectMark = useContext(BisectMarksContext).get(commit.id);
  // A commit's contents being edited: its changes are the uncommitted ones (with its summary),
  // it's shown as it was, and the commits after it are made again when it's saved.
  const editingMarks = useContext(EditingMarksContext);
  const editMark = editingMarks.byId.get(commit.id);
  const editing = commit.kind === "worktree" ? editingMarks.editing : null;
  const ci = useContext(CiStatesContext).get(commit.id);
  const on = () => handlers.current!;
  const onSelect = (id: string, how?: SelectHow) => on().onSelect(id, how);
  // Its branch's colour, or its lane's when it hasn't one (graphColours).
  const color = useContext(GraphColoursContext).byId.get(commit.id)?.node ?? laneColor(commit.graph.column, lanes);
  // A dot on the graph (not an author's picture) can show its checks itself.
  const onDot = !authorNode && ciDots !== "beside";
  // A line from the label to the commit's node in the graph (which can be narrower than its lane).
  const lane = laneX(commit.graph.column, metrics);
  const time = options.dateKind === "committed" ? commit.commitTime : commit.time;
  // With the hover card on, it says what these would (see hints.ts).
  const inCard = useContext(HintsInCardContext);
  const hint = useHint();
  // In a column of their own, or before the message (View → Branch labels).
  const besideMessage = labelsBesideMessage(options);
  const labels = (
    <RefPills
      refs={commit.refs}
      color={color}
      limit={1}
      className={besideMessage ? "message-labels" : undefined}
      onActivate={(pill) => on().onPillActivate(pill, commit)}
      onContextMenu={(pill, x, y) => {
        onSelect(commit.id);
        on().onPillContextMenu(pill, commit, x, y);
      }}
      onFocusPill={(pill) => on().onPillFocus(pill, commit)}
      // On a branch or tag label, its lanes light up.
      onHoverPill={(pill) => on().onLaneHover(pill && pillLane(pill))}
      onMore={(pills, x, y) => {
        onSelect(commit.id);
        on().onMorePills(pills, commit, x, y);
      }}
      draggable
    />
  );
  const dateTitle =
    commit.commitTime !== commit.time
      ? t("listRow.authoredTimeCommittedTime2", { time: fullDate(commit.time), time2: fullDate(commit.commitTime) })
      : fullDate(commit.time);
  return (
    <div
      id={`commit-${commit.id}`}
      className={`commit-row${selected ? " selected" : ""}${primary ? " primary" : ""}${dimmed ? " dimmed" : ""}${editMark === "asItWas" ? " as-it-was" : ""}`}
      data-tour={commit.kind === "worktree" ? "changes" : undefined}
      style={{
        top,
        height,
        boxShadow: primary ? t("listRow.inset3px00Color", { color }) : undefined,
      }}
      data-drop-commit={commit.kind === "commit" ? commit.id : undefined}
      onMouseDown={(event) => {
        if (event.button !== 0) return;
        const toggle = event.metaKey || event.ctrlKey;
        // Keep the browser from selecting text while shift-clicking.
        if (event.shiftKey || toggle) event.preventDefault();
        onSelect(commit.id, { extend: event.shiftKey, toggle });
      }}
      onPointerDown={(event) => {
        // Dragged onto a local branch's label, a commit is cherry-picked onto that branch. Not
        // a merge or the first commit (they have no one change to pick), and not from its
        // labels, which have drags of their own.
        if (event.button !== 0 || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return;
        if (commit.kind !== "commit" || commit.parents.length !== 1) return;
        if ((event.target as HTMLElement).closest(".ref-pill, .graph-ci, button, a, input")) return;
        pressCommit(event, commit.id, `${shortId(commit.id)} ${commit.summary}`);
      }}
      onMouseEnter={(event) => on().onHover(event, commit)}
      onMouseMove={(event) => on().onHover(event, commit)}
      onMouseLeave={() => on().onLeave()}
      onContextMenu={(event) => {
        event.preventDefault();
        if (!selected) onSelect(commit.id);
        on().onContextMenu(commit, event.clientX, event.clientY);
      }}
      role="option"
      aria-selected={selected}
    >
      {/* You jumped here: the row's edge lights up in its lane's colour. A new key starts it again. */}
      {arrival > 0 && <span key={arrival} className="arrival" style={{ "--lane": color } as CSSProperties} aria-hidden />}
      {!besideMessage && <div className="cell refs-cell">{labels}</div>}
      {commit.refs.length > 0 && (
        <span
          className="ref-connector"
          style={
            besideMessage
              ? {
                  // In the graph's column (see .ref-connector), from the node to the label at the start of the message.
                  left: `min(${lane}px, var(--graph-width))`,
                  width: `calc(var(--graph-width) - min(${lane}px, var(--graph-width)) + var(--space-10))`,
                  background: color,
                }
              : {
                  // Placed in the graph's column (see .ref-connector), from just inside the label's.
                  left: -REFS_PADDING,
                  width: `calc(min(${lane}px, var(--graph-width)) + ${REFS_PADDING}px)`,
                  background: color,
                }
          }
        />
      )}
      <div className="graph-cell">
        {authorNode && (
          <span
            className={`graph-node${head ? " head" : ""}${selected ? " selected" : ""}${lit ? " lit" : ""}`}
            style={{ left: lane, ["--lane" as string]: color }}
            title={inCard ? undefined : `${commit.authorName} <${commit.authorEmail}>`}
          >
            <Avatar name={commit.authorName} email={commit.authorEmail} size={nodeAvatarSize(dense)} />
          </span>
        )}
        {ci && options.checks !== false && commit.kind === "commit" && (
          <span
            className={`graph-ci ${ci}${onDot ? ` on-dot ${ciDots}` : ""}`}
            style={{
              left: lane,
              ["--lane" as string]: color,
              ["--ci-offset" as string]: onDot ? "0px" : `${ciOffset({ avatar: authorNode, dense, head, merge: commit.parents.length > 1 })}px`,
            }}
            {...hint(t("listRow.cistateClickToSeeThem", { ciState: describeCiState(ci) }))}
            aria-label={describeCiState(ci)}
            // The row's own press has selected the commit; this opens its checks too.
            onClick={() => on().onShowChecks(commit)}
          />
        )}
      </div>
      {commit.kind === "worktree" ? (
        <>
          <div className="cell description">
            {editing ? (
              <>
                <span className="summary wip" title={inCard ? undefined : editing.message.split("\n")[0]}>
                  {editing.message.split("\n")[0] || t("listRow.noMessage")}
                </span>
                <span className="edit-tag editing" {...hint(t("listRow.theCommitBeingEditedItsChanges"))}>
                  <PencilIcon size={11} />
                  <span className="chip-text">{t("listRow.editing")}</span>
                </span>
              </>
            ) : (
              <span className="summary wip">{t("listRow.uncommittedChanges")}</span>
            )}
            {changes && <ChangeCounts counts={changes} />}
          </div>
          {visible.author && <div />}
          {visible.date && <div />}
          {visible.sha && <div />}
        </>
      ) : (
        <>
          <div className="cell description">
            {besideMessage && labels}
            {bisectMark && (
              <span className={`bisect-tag ${bisectMark}`} {...hint(BISECT_TITLES[bisectMark])}>
                {bisectMark === "found" ? t("listRow.firstBad") : bisectMark}
              </span>
            )}
            <span
              className={`summary${commit.kind === "stash" ? " stash" : commit.parents.length > 1 ? " merge" : ""}`}
              title={inCard ? undefined : commit.summary}
            >
              {commit.summary || t("listRow.noMessage")}
            </span>
            {editMark && (
              <span
                className="edit-tag"
                {...hint(
                  editMark === "asItWas"
                    ? t("listRow.theCommitBeingEditedAsIt")
                    : t("listRow.madeAgainOnTopOfThe"),
                )}
              >
                <span className="chip-text">{editMark === "asItWas" ? t("listRow.asItWas") : t("listRow.madeAgain")}</span>
              </span>
            )}
          </div>
          {visible.author && (
            <div className="cell author" title={inCard ? undefined : `${commit.authorName} <${commit.authorEmail}>`}>
              {/* On the graph already: the name is enough here. */}
              {!authorNode && <Avatar name={commit.authorName} email={commit.authorEmail} size={dense ? 18 : 22} />}
              {!narrow && <span className="author-name">{commit.authorName}</span>}
            </div>
          )}
          {visible.date && (
            <div className="cell date" title={inCard ? undefined : dateTitle}>
              {options.dateFormat === "exact" ? fullDate(time) : compactTime(time)}
            </div>
          )}
          {visible.sha && <div className="cell sha">{shortId(commit.id)}</div>}
        </>
      )}
    </div>
  );
});

/** A divider like "Yesterday" or "October" between commits from different periods. */
export function DaySeparator({ day, top, height }: { day: string; top: number; height: number }) {
  return (
    <div className="day-separator" style={{ top, height }} role="presentation">
      <div />
      <div />
      <div className="day-label">
        <span>{day}</span>
      </div>
    </div>
  );
}
