import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { PullRequest } from "../api";
import { BranchSyncContext, describeRebased, describeSync } from "../lib/branchSync";
import { describeChecks, PullRequestsContext, requestNumber } from "../lib/pullRequests";
import type { RefLabel } from "../api";
import { textOn } from "../lib/appearance";
import { withAlpha } from "../lib/colors";
import { pressLabel } from "../lib/drag";
import { describePill, refPills, type RefPill } from "../lib/refs";
import { CheckIcon, CloseIcon, CloudIcon, CommitIcon, LaptopIcon, RebaseIcon, SpinnerIcon, StashIcon, TagIcon } from "./Icons";
import { useHint } from "./hints";
import { t } from "../i18n";

interface Props {
  refs: RefLabel[];
  /** The lane colour of the commit the refs point at. */
  color: string;
  /** Show at most this many pills, followed by a "+N" pill. */
  limit?: number;
  /** Double-click on a label: check it out. */
  onActivate?: (pill: RefPill) => void;
  onContextMenu?: (pill: RefPill, x: number, y: number) => void;
  /** Alt+click on a label: highlight its history. */
  onFocusPill?: (pill: RefPill) => void;
  /** The pointer is on a label, or has left it (null). */
  onHoverPill?: (pill: RefPill | null) => void;
  /** Labels can be dragged onto commits (to merge or rebase). */
  draggable?: boolean;
  /** Click on the "+N" pill: the labels that didn't fit, to pick one. */
  onMore?: (hidden: RefPill[], x: number, y: number) => void;
  /** A class for the labels together, besides `ref-pills`. */
  className?: string;
}

/** The name git knows a label by, if it can be merged or rebased onto. */
export function revisionOf(pill: RefPill): string | null {
  return pill.kind === "branch" || pill.kind === "tag" ? pill.name : null;
}

export function RefPills({ refs, color, limit, onActivate, onContextMenu, onFocusPill, onHoverPill, draggable, onMore, className }: Props) {
  const pills = useMemo(() => refPills(refs), [refs]);
  const hint = useHint();
  if (pills.length === 0) return null;
  const shown = limit ? pills.slice(0, limit) : pills;
  const hidden = pills.slice(shown.length);

  return (
    <span className={className ? `ref-pills ${className}` : "ref-pills"}>
      {shown.map((pill) => (
        <Pill
          key={pill.key}
          pill={pill}
          color={color}
          onActivate={onActivate}
          onContextMenu={onContextMenu}
          onFocusPill={onFocusPill}
          onHoverPill={onHoverPill}
          draggable={draggable}
        />
      ))}
      {hidden.length > 0 &&
        (onMore ? (
          // Like the other labels, for the pointer: they're all in the sidebar, menus and all.
          // (A commit's row is a single control: a button in it couldn't be reached.)
          <span
            className="ref-pill more openable"
            {...hint(t("refPills.mapClickForTheirMenus", { map: hidden.map(describePill).join("\n") }))}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onMore(hidden, rect.left, rect.bottom + 4);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onMore(hidden, event.clientX, event.clientY);
            }}
          >
            <span className="ref-name">+{hidden.length}</span>
          </span>
        ) : (
          <span className="ref-pill more" {...hint(hidden.map(describePill).join("\n"))}>
            <span className="ref-name">+{hidden.length}</span>
          </span>
        ))}
    </span>
  );
}

interface PillProps {
  pill: RefPill;
  color: string;
  onActivate?: (pill: RefPill) => void;
  onContextMenu?: (pill: RefPill, x: number, y: number) => void;
  onFocusPill?: (pill: RefPill) => void;
  onHoverPill?: (pill: RefPill | null) => void;
  draggable?: boolean;
}

function Pill({ pill, color, onActivate, onContextMenu, onFocusPill, onHoverPill, draggable }: PillProps) {
  const revision = revisionOf(pill);
  const pullRequests = useContext(PullRequestsContext);
  const pr = pill.kind === "branch" ? pullRequests?.find(pill.name, pill.local, pill.remotes) : undefined;
  // A local branch that isn't where the branch it tracks is: how far ahead and behind.
  const sync = useContext(BranchSyncContext).get(pill.kind === "branch" && pill.local ? pill.name : "");
  const syncText = sync ? describeSync(sync) : null;
  // Its upstream was rebased elsewhere with its commits: said in place of how far apart they are.
  const rebasedText = sync ? describeRebased(sync) : null;
  const hint = useHint();
  const style: React.CSSProperties = pill.current
    ? // --pill-glow: the glow it gets in the commit list.
      ({
        background: color,
        borderColor: color,
        // Dark or white text, whichever reads on the lane's colour (yours can be any).
        color: textOn(color),
        "--on-lane": textOn(color),
        "--on-lane-rgb": textOn(color) === "#ffffff" ? "255 255 255" : "13 15 19",
        "--pill-glow": withAlpha(color, 0.5),
      } as React.CSSProperties)
    : pill.kind === "tag" || pill.kind === "stash"
      ? { background: withAlpha(color, 0.08), borderColor: withAlpha(color, 0.45) }
      : // Branches other than the checked-out one: a tint, no outline.
        { background: withAlpha(color, 0.22), borderColor: "transparent" };

  return (
    <span
      className={`ref-pill ${pill.kind}${pill.current ? " current" : ""}`}
      data-tour={pill.current && draggable ? "current-branch" : undefined}
      // A commit dropped on a local branch's label is cherry-picked onto it.
      data-drop-branch={draggable && pill.kind === "branch" && pill.local ? pill.name : undefined}
      style={style}
      {...hint(
        describePill(pill) +
          (rebasedText ? `\n${rebasedText}` : syncText ? `\n${syncText}` : "") +
          (onActivate && pill.kind === "branch" && !pill.current ? t("refPills.doubleClickToCheckOut") : ""),
      )}
      onMouseEnter={() => onHoverPill?.(pill)}
      onMouseLeave={() => onHoverPill?.(null)}
      onDoubleClick={(event) => {
        if (!onActivate) return;
        event.stopPropagation();
        onActivate(pill);
      }}
      onClick={(event) => {
        if (!event.altKey || !onFocusPill) return;
        event.stopPropagation();
        onFocusPill(pill);
      }}
      onPointerDown={(event) => {
        if (draggable && revision && !event.altKey) pressLabel(event, revision);
      }}
      onContextMenu={(event) => {
        if (!onContextMenu) return;
        event.preventDefault();
        event.stopPropagation();
        onContextMenu(pill, event.clientX, event.clientY);
      }}
    >
      {pill.current && <CheckIcon size={12} strokeWidth={2.2} />}
      {pill.kind === "tag" && <TagIcon size={12} />}
      {pill.kind === "head" && <CommitIcon size={12} />}
      {pill.kind === "stash" && <StashIcon size={12} />}
      <RefName name={pill.name} />
      {pill.kind === "branch" && (
        <span className="ref-where">
          {pill.local && <LaptopIcon size={12} />}
          {pill.remotes.length > 0 && <CloudIcon size={12} />}
        </span>
      )}
      {rebasedText ? (
        <span className="ref-sync rebased" aria-label={rebasedText}>
          <RebaseIcon size={12} />
        </span>
      ) : (
        sync &&
        syncText && (
          <span className="ref-sync" aria-label={syncText}>
            {sync.ahead > 0 && <span>↑{sync.ahead}</span>}
            {sync.behind > 0 && <span>↓{sync.behind}</span>}
          </span>
        )
      )}
      {pr && <PullRequestBadge pr={pr} onOpen={pullRequests!.open} />}
    </span>
  );
}

/** The icon for a pull request's checks: turning while they run, a tick or a cross once they're done. */
const CHECK_ICONS: Partial<Record<NonNullable<PullRequest["checks"]>, ReactNode>> = {
  pending: <SpinnerIcon size={10} strokeWidth={2.4} className="pr-check-icon spinning" />,
  success: <CheckIcon size={10} strokeWidth={2.4} className="pr-check-icon" />,
  failure: <CloseIcon size={10} strokeWidth={2.4} className="pr-check-icon" />,
};

/**
 * "#12" (or "!12" for a GitLab merge request), in its checks' colour with their icon; click to
 * see it. In the commit list's labels only the icon shows, unless you ask for the number too
 * (Settings → Appearance → Commit list): the number is still there for screen readers.
 */
export function PullRequestBadge({ pr, onOpen }: { pr: PullRequest; onOpen: (pr: PullRequest) => void }) {
  const icon = pr.checks ? CHECK_ICONS[pr.checks] : undefined;
  const hint = useHint();
  return (
    <span
      className={`pr-badge${pr.checks ? ` ${pr.checks}` : ""}${pr.draft ? " draft" : ""}${icon ? " with-icon" : ""}`}
      {...hint(t("refPills.checksClickToSeeItsReviews", { checks: describeChecks(pr) }))}
      // Its name for screen readers, number and checks, whether the number shows or not.
      aria-label={describeChecks(pr)}
      role="link"
      onPointerDown={(event) => event.stopPropagation()}
      // Not the row's either, which selects its commit on a press: a row half out of view
      // scrolls in as it's selected, and the click then ends off the badge and is lost.
      onMouseDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(pr);
      }}
    >
      {icon}
      <span className="pr-number chip-text">{requestNumber(pr)}</span>
    </span>
  );
}

/**
 * A label's name. When there isn't room for all of it, the folders go first: the end of the
 * name is what tells branches apart, so "feat/barbershop-appointments" shows as
 * "…/barbershop-appointments" (and only then loses its end), not "feat/barb…".
 */
function RefName({ name }: { name: string }) {
  const slash = name.lastIndexOf("/");
  const element = useRef<HTMLSpanElement>(null);
  const [short, setShort] = useState(false);
  const [measured, setMeasured] = useState(0);
  // Shown in full, does it fit? Checked before the label is painted.
  useLayoutEffect(() => {
    const span = element.current;
    if (span && !short && span.scrollWidth > span.clientWidth + 1) setShort(true);
  }, [short, measured, name]);
  // When the space around the label changes (a column or panel is resized), try the whole
  // name again. Beside a commit's message, that's the message's cell.
  useEffect(() => {
    const area = element.current?.closest(".refs-cell, .commit-row > .description, .details-refs, .preview-refs");
    if (!area) return;
    let width = area.clientWidth;
    const observer = new ResizeObserver(() => {
      if (area.clientWidth === width) return;
      width = area.clientWidth;
      setShort(false);
      setMeasured((count) => count + 1);
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, []);
  if (slash <= 0 || slash === name.length - 1) return <span className="ref-name">{name}</span>;
  return (
    <span ref={element} className="ref-name">
      {short ? (
        <>
          <span className="ref-name-folder">…/</span>
          {name.slice(slash + 1)}
        </>
      ) : (
        name
      )}
    </span>
  );
}
