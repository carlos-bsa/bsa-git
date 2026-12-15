import { useEffect, useState, type ReactNode } from "react";
import type { RepoSnapshot } from "../api";
import { relativeTime } from "../lib/format";
import { isMac } from "../lib/platform";
import { useLinkUrl } from "../lib/linkPreview";
import { ActivityIcon, BranchIcon, BroomIcon, CloseIcon, CloudIcon, CommitIcon, ExternalLinkIcon, EyeOffIcon, FolderIcon, PencilIcon, TeamIcon, TerminalIcon } from "./Icons";
import { locale, t } from "../i18n";

interface Props {
  snapshot: RepoSnapshot;
  ahead: number;
  behind: number;
  /** What's running, like "Fetching". */
  running: string | null;
  /** Hidden (or, while soloing, shown) branches. */
  hiddenCount: number;
  soloing: boolean;
  onShowAll: () => void;
  onFetch: (() => void) | null;
  activityOpen: boolean;
  /** The last git command failed. */
  activityFailed: boolean;
  onToggleActivity: () => void;
  /** Who committed this week, on any branch; opens team activity. */
  pulse: { people: number; commits: number } | null;
  teamOpen: boolean;
  onToggleTeam: () => void;
  onReveal: () => void;
  /** Local branches gone from the remote, to offer cleaning up. */
  pruneHint: { count: number; remote: string } | null;
  /** Files you're changing that other branches also changed (some can't be merged: `assets`). */
  elsewhere: { count: number; assets: boolean } | null;
  /** Show the branches and files, in a panel over `anchor`. */
  onElsewhere: (anchor: HTMLElement) => void;
  onPrune: (() => void) | null;
  onDismissPruneHint: () => void;
  /** The account the repository signs in as on its site, when worth showing (after where the branch stands). */
  account?: ReactNode;
}

/** A thin bar at the bottom of the window: where the branch stands, and the repository's folder. */
export function StatusBar(props: Props) {
  const { snapshot, ahead, behind, running, hiddenCount, soloing, onFetch, activityOpen, activityFailed } = props;
  // Re-render every half minute so "Fetched 2 minutes ago" stays right.
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  // While a link is pointed at, the page it opens, in place of the rest, as browsers show it.
  const link = useLinkUrl();
  const commits = snapshot.commits.filter((commit) => commit.kind === "commit").length;
  // Editing a commit's contents is a rebase underneath, said as what it is.
  const editing = Boolean(snapshot.operation?.editing);
  const fetched = snapshot.lastFetched ? t("statusBar.fetchedTime", { time: relativeTime(snapshot.lastFetched) }) : t("statusBar.neverFetched");
  return (
    <footer className={`status-bar${link ? " showing-link" : ""}`}>
      {link && (
        <span className="status-link" aria-hidden>
          <ExternalLinkIcon size={12} />
          <span className="button-label">{link}</span>
        </span>
      )}
      {editing ? (
        <span className="status-item strong" title={t("statusBar.aCommitsContentsAreBeingEdited")}>
          <PencilIcon size={12} />
          <span className="button-label">{t("statusBar.editingACommitOfBranch", { branch: snapshot.operation?.branch })}</span>
        </span>
      ) : (
        <span className="status-item strong" title={snapshot.headBranch ? t("statusBar.onHeadbranch", { headBranch: snapshot.headBranch }) : t("statusBar.detachedHead")}>
          {snapshot.headBranch ? <BranchIcon size={12} /> : <CommitIcon size={12} />}
          <span className="button-label">{snapshot.headBranch ?? (snapshot.headCommit ? t("statusBar.headAtValue", { value: snapshot.headCommit.slice(0, 7) }) : t("statusBar.headAtNothing"))}</span>
        </span>
      )}
      {snapshot.headBranch &&
        (snapshot.upstream ? (
          <span className="status-item" title={t("statusBar.aheadToPushBehindToPull", { ahead, behind })}>
            <CloudIcon size={12} />
            <span className="button-label">{snapshot.upstream.name}</span>
            {ahead > 0 && <span className="status-count button-label">↑{ahead}</span>}
            {behind > 0 && <span className="status-count button-label">↓{behind}</span>}
            {ahead === 0 && behind === 0 && <span className="muted button-label">{t("statusBar.upToDate")}</span>}
          </span>
        ) : (
          snapshot.remotes.length > 0 && <span className="status-item muted"><span className="button-label">{t("statusBar.notPushedYet")}</span></span>
        ))}
      {props.account}
      {snapshot.remotes.length > 0 &&
        (onFetch ? (
          <button className="status-item status-button" onClick={onFetch} title={t("statusBar.fetchNow")}>
            <span className="button-label">{fetched}</span>
          </button>
        ) : (
          <span className="status-item muted"><span className="button-label">{fetched}</span></span>
        ))}
      {props.pruneHint && props.onPrune && (
        <span className="status-item status-hint">
          <button
            className="status-button"
            onClick={props.onPrune}
            title={t("statusBar.theirRemoteBranchesWereDeletedUsually")}
          >
            <BroomIcon size={12} />
            <span className="button-label">{t("statusBar.countBranchesGoneFromRemote", { count: props.pruneHint.count, remote: props.pruneHint.remote })}</span>
            <span className="status-hint-action button-label">{t("statusBar.cleanUp")}</span>
          </button>
          <button className="status-hint-close" onClick={props.onDismissPruneHint} aria-label={t("statusBar.hideThis")} title={t("statusBar.hideThisUntilAnotherBranchGoes")}>
            <CloseIcon size={10} />
          </button>
        </span>
      )}
      {props.elsewhere && !editing && (
        <button
          className={`status-item status-button elsewhere${props.elsewhere.assets ? " assets" : ""}`}
          data-tour="elsewhere"
          onClick={(event) => props.onElsewhere(event.currentTarget)}
          title={t("statusBar.filesYoureChangingThatSomeoneAlso")}
          aria-haspopup="dialog"
        >
          <BranchIcon size={12} />
          <span className="button-label">{t("statusBar.countFilesAlsoChangedElsewhere", { count: props.elsewhere.count })}</span>
        </button>
      )}
      {running && <span className="status-item running"><span className="button-label">{running}…</span></span>}
      {snapshot.operation && !editing && (
        <span className="status-item warning">
          <span className="button-label">
            {{ merge: t("common.merge"), rebase: t("statusBar.rebase"), cherryPick: "Cherry-pick", revert: t("statusBar.revert"), applyPatches: t("statusBar.applyingPatches"), other: t("statusBar.gitOperation") }[snapshot.operation.kind]}
            {snapshot.operation.kind === "applyPatches" ? "" : t("statusBar.inProgress")}
          </span>
        </span>
      )}
      <span className="status-fill" />
      {hiddenCount > 0 && (
        <button className="status-item status-button" onClick={props.onShowAll} title={t("statusBar.showEveryBranch")}>
          <EyeOffIcon size={12} />
          <span className="button-label">{soloing ? t("statusBar.showingHiddencountSoloed", { hiddenCount }) : t("statusBar.hiddencountHidden", { hiddenCount })}</span>
        </button>
      )}
      {props.pulse && props.pulse.people > 0 && (
        <button
          className={`status-item status-button${props.teamOpen ? " active" : ""}`}
          data-tour="pulse"
          onClick={props.onToggleTeam}
          title={t("statusBar.commitsOnAnyBranchInThe", { commits: t("count.commit", { count: props.pulse.commits }) })}
        >
          <TeamIcon size={12} />
          <span className="button-label">{t("statusBar.countPeopleThisWeek", { count: props.pulse.people })}</span>
        </button>
      )}
      <span className="status-item muted">
        <span className="button-label">
          {commits.toLocaleString(locale())}
          {snapshot.truncated ? "+" : ""} {t("statusBar.commits", { count: commits })}
        </span>
      </span>
      <button
        className={`status-item status-button${activityOpen ? " active" : ""}`}
        data-tour="activity"
        onClick={props.onToggleActivity}
        title={t("statusBar.showTheGitCommandsForgeGitRan")}
      >
        <ActivityIcon size={12} />
        <span className="button-label">{t("common.activity")}</span>
        {activityFailed && <span className="status-dot" aria-label={t("statusBar.theLastCommandFailed")} />}
      </button>
      {snapshot.wsl && (
        <span
          className={`wsl-chip${snapshot.wsl.git ? "" : " fallback"}`}
          title={
            snapshot.wsl.git
              ? t("statusBar.usesGitGitFromDistroWsl", { git: snapshot.wsl.git, distro: snapshot.wsl.distro })
              : t("statusBar.gitIsntInstalledInDistroWsl", { distro: snapshot.wsl.distro })
          }
        >
          <TerminalIcon size={12} />
          <span className="chip-text">{snapshot.wsl.distro}</span>
        </span>
      )}
      <button className="status-item status-button path" onClick={props.onReveal} title={isMac ? t("common.showInFinder") : t("common.showInExplorer")}>
        <FolderIcon size={12} />
        {/* Inside WSL, the folder as it's known there. */}
        <span className="status-path">{snapshot.wsl?.path ?? snapshot.path}</span>
      </button>
    </footer>
  );
}
