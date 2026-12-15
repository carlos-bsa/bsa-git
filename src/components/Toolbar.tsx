import { useRef, type CSSProperties, type RefObject } from "react";
import type { SearchMode } from "../app/useSearch";
import type { RepoSnapshot } from "../api";
import { describeCount } from "../lib/branchSync";
import { shortId } from "../lib/format";
import { isMac, modKey } from "../lib/platform";
import {
  BranchIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CloseIcon,
  CommitIcon,
  PencilIcon,
  FetchIcon,
  ExternalLinkIcon,
  GearIcon,
  PullIcon,
  PushIcon,
  SyncIcon,
  SearchIcon,
  SidebarIcon,
  TeamIcon,
  ForkIcon,
} from "./Icons";
import { relativeTime } from "../lib/format";
import { Button } from "./ui/Button";
import { t } from "../i18n";

export type RemoteAction = "fetch" | "pull" | "push" | "sync";

export interface SearchState {
  query: string;
  /** Messages (and authors, branches, SHAs), files' paths, or code added or removed. */
  mode: SearchMode;
  /** How many commits match. */
  total: number;
  /** 1-based position of the selected commit among the matches, or 0. */
  current: number;
  /** A file or code search git hasn't answered yet. */
  searching: boolean;
  /** Matching commits that aren't loaded. */
  notLoaded: number;
  truncated: boolean;
  error: string | null;
}

const MODES: { mode: SearchMode; label: string; placeholder: string; title: string }[] = [
  {
    mode: "everything",
    label: t("toolbar.everything"),
    placeholder: t("toolbar.searchOrTypeAuthorTagFile"),
    title: t("toolbar.messagesAuthorsBranchesTagsCommitIds"),
  },
  { mode: "messages", label: t("toolbar.messages"), placeholder: t("toolbar.commitsWhoseMessageSays"), title: t("toolbar.commitsInAnyBranchWhoseMessage") },
  { mode: "authors", label: t("toolbar.authors"), placeholder: t("toolbar.aNameOrAnEmail"), title: t("toolbar.commitsInAnyBranchBySomeone") },
  { mode: "refs", label: t("toolbar.branchesTags"), placeholder: t("toolbar.aBranchsOrTagsName"), title: t("toolbar.commitsWithABranchOrTag") },
  { mode: "hashes", label: t("toolbar.commitIds"), placeholder: t("toolbar.theStartOfACommitsId"), title: t("toolbar.commitsWhoseIdStartsWithThis") },
  { mode: "files", label: t("common.files"), placeholder: t("toolbar.commitsThatChangedAFileLike"), title: t("toolbar.commitsInAnyBranchThatChanged") },
  { mode: "code", label: t("toolbar.code"), placeholder: t("toolbar.commitsThatAddedOrRemovedSome"), title: t("toolbar.commitsInAnyBranchThatAdded") },
];

interface Props {
  /** Where the history starts across the window: the search box starts there too. */
  historyLeft: number | null;
  snapshot: RepoSnapshot;
  /** The remote action that is running, if any. */
  running: RemoteAction | null;
  /** How far the checked-out branch is ahead of its upstream, and behind it (a merge counts once). */
  ahead: number;
  behind: number;
  /** The same in commits, those merges brought in too, when they were counted. */
  aheadCommits?: number;
  behindCommits?: number;
  search: SearchState;
  searchInput: RefObject<HTMLInputElement | null>;
  onSearch: (query: string) => void;
  onSearchStep: (step: 1 | -1) => void;
  onSearchMode: (mode: SearchMode) => void;
  onRemote: (action: RemoteAction) => void;
  /** Open the push menu (with force push) under the given element. */
  onPushMenu: (anchor: HTMLElement) => void;
  /** When the last successful fetch finished, in milliseconds since the epoch. */
  lastFetch: number | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  /** Team activity: who's been working on what. */
  teamOpen: boolean;
  onToggleTeam: () => void;
  /** Your forks, when Settings shows them: open, and opening or closing them. */
  forks: { open: boolean; onToggle: () => void } | null;
  /** The Open menu: the repository on its website, in Finder or Explorer, in an editor or terminal. */
  onOpenMenu: (anchor: HTMLElement) => void;
  /** This repository's own settings. */
  onSettings: () => void;
  onClose: () => void;
}

export function Toolbar(props: Props) {
  const { snapshot, running, ahead, behind, search, searchInput } = props;
  const pushMenuButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);

  const hasRemotes = snapshot.remotes.length > 0 && !snapshot.bare;
  const onBranch = snapshot.headBranch !== null && !snapshot.bare;
  const fetchDisabled = running !== null || !hasRemotes;
  const pullDisabled = running !== null || !onBranch || !snapshot.upstream;
  const pushDisabled = running !== null || !onBranch || !hasRemotes;
  const pullTitle = !onBranch
    ? t("toolbar.checkOutABranchToPull")
    : !snapshot.upstream
      ? t("toolbar.headbranchHasNoUpstreamBranchYet", { headBranch: snapshot.headBranch })
      : t("toolbar.pullNameIntoHeadbranchValue", { name: snapshot.upstream.name, headBranch: snapshot.headBranch, value: behind > 0 ? `: ${describeCount(behind, props.behindCommits)}` : "" });
  // Commits on both sides: a push would be refused, so the button syncs (pulls, then pushes).
  const diverged = onBranch && hasRemotes && snapshot.upstream !== null && ahead > 0 && behind > 0;
  const pushTitle = diverged
    ? t("toolbar.syncHeadbranchWithNamePullCount", { headBranch: snapshot.headBranch, name: snapshot.upstream?.name, count: describeCount(behind, props.behindCommits), count2: describeCount(ahead, props.aheadCommits) })
    : !onBranch
    ? t("toolbar.checkOutABranchToPush")
    : !hasRemotes
      ? t("toolbar.thisRepositoryHasNoRemotes")
      : snapshot.upstream
        ? t("toolbar.pushHeadbranchToNameValue", { headBranch: snapshot.headBranch, name: snapshot.upstream.name, value: ahead > 0 ? `: ${describeCount(ahead, props.aheadCommits)}` : "" })
        : t("toolbar.pushHeadbranchAndSetItsUpstream", { headBranch: snapshot.headBranch });

  return (
    <header className="toolbar" data-tauri-drag-region style={props.historyLeft !== null ? ({ "--history-left": `${props.historyLeft}px` } as CSSProperties) : undefined}>
      <div className="toolbar-repo" data-tauri-drag-region>
        <Button
          kind="icon" className={props.sidebarOpen ? "active" : undefined}
          onClick={props.onToggleSidebar}
          title={t("toolbar.valueBranchesModkeyB", { value: props.sidebarOpen ? t("toolbar.hide") : t("common.show"), modKey })}
          aria-label={t("toolbar.toggleTheBranchesSidebar")}
          aria-pressed={props.sidebarOpen}
        >
          <SidebarIcon />
        </Button>
        {snapshot.operation?.editing && snapshot.operation.branch ? (
          <span className="head-chip detached editing" title={t("toolbar.aCommitsContentsAreBeingEdited")}>
            <PencilIcon size={14} />
            <span className="head-chip-name chip-text">{t("toolbar.editingACommitOfBranch", { branch: snapshot.operation.branch })}</span>
          </span>
        ) : snapshot.headBranch ? (
          <span className="head-chip" title={t("toolbar.checkedOutBranch")} data-tour="head">
            <BranchIcon size={14} />
            <span className="head-chip-name chip-text">{snapshot.headBranch}</span>
          </span>
        ) : snapshot.headCommit ? (
          <span className="head-chip detached" title={t("toolbar.headIsDetached")}>
            <CommitIcon size={14} />
            <span className="head-chip-name chip-text">{t("toolbar.detachedAtSha", { sha: shortId(snapshot.headCommit) })}</span>
          </span>
        ) : null}
      </div>

      <div className="search" role="search">
        <SearchIcon size={14} />
        {/* As wide as the kind chosen, not the longest one: the hidden copy of its name
            sizes the box, and the menu lies over it. */}
        <span className="search-mode-box">
          <span className="search-mode-size" aria-hidden="true">
            {MODES.find((entry) => entry.mode === search.mode)?.label}
          </span>
          <select
            className="search-mode"
            value={search.mode}
            onChange={(event) => props.onSearchMode(event.target.value as SearchMode)}
            title={MODES.find((entry) => entry.mode === search.mode)?.title}
            aria-label={t("toolbar.searchIn")}
          >
            {MODES.map((entry) => (
              <option key={entry.mode} value={entry.mode}>
                {entry.label}
              </option>
            ))}
          </select>
        </span>
        <input
          ref={searchInput}
          value={search.query}
          onChange={(event) => props.onSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              props.onSearchStep(event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1);
            } else if (event.key === "Escape") {
              event.stopPropagation();
              if (search.query) props.onSearch("");
              else event.currentTarget.blur();
            }
          }}
          placeholder={MODES.find((entry) => entry.mode === search.mode)?.placeholder ?? ""}
          title={t("toolbar.titleModkeyF", { title: MODES.find((entry) => entry.mode === search.mode)?.title, modKey })}
          spellCheck={false}
          aria-label={t("toolbar.searchCommits")}
        />
        {search.query && (
          <>
            <span
              className="search-count"
              title={
                search.error ??
                (search.notLoaded > 0
                  ? t("toolbar.countMoreCommitsFurtherBackMatch", { count: search.notLoaded })
                  : search.mode === "refs" && snapshot.truncated
                    ? t("toolbar.onlyTheLoadedCommitsAreSearched")
                    : undefined)
              }
            >
              {search.searching
                ? t("toolbar.searching")
                : search.error
                  ? t("toolbar.couldntSearch")
                  : search.total === 0
                    ? search.notLoaded > 0
                      ? t("toolbar.notloadedValueFurtherBack", { notLoaded: search.notLoaded, value: search.truncated ? "+" : "" })
                      : t("toolbar.noMatches")
                    : search.current > 0
                      ? t("toolbar.currentOfTotalValue", { current: search.current, total: search.total, value: search.notLoaded > 0 ? "+" : "" })
                      : t("count.match", { count: search.total }) + (search.notLoaded > 0 ? "+" : "")}
            </span>
            <Button
              kind="icon" size="small"
              onClick={() => props.onSearchStep(-1)}
              disabled={search.total === 0}
              title={t("toolbar.previousMatchShiftEnter")}
              aria-label={t("toolbar.previousMatch")}
            >
              <ChevronUpIcon size={14} />
            </Button>
            <Button
              kind="icon" size="small"
              onClick={() => props.onSearchStep(1)}
              disabled={search.total === 0}
              title={t("toolbar.nextMatchEnter")}
              aria-label={t("toolbar.nextMatch")}
            >
              <ChevronDownIcon size={14} />
            </Button>
            <Button
              kind="icon" size="small"
              onClick={() => props.onSearch("")}
              title={t("toolbar.clearSearchEsc")}
              aria-label={t("toolbar.clearSearch")}
            >
              <CloseIcon size={13} />
            </Button>
          </>
        )}
      </div>

      <div className="toolbar-actions">
        <Button
          kind="tool"
          data-tour="remote"
          onClick={() => props.onRemote("fetch")}
          disabled={fetchDisabled}
          title={
            !hasRemotes
              ? t("toolbar.thisRepositoryHasNoRemotes")
              : t("toolbar.fetchFromAllRemotesValue", { value: props.lastFetch ? t("toolbar.lastFetchedTime", { time: relativeTime(props.lastFetch / 1000) }) : "" })
          }
        >
          <FetchIcon className={running === "fetch" ? "pulse" : undefined} />
          <span className="label">{t("toolbar.fetch")}</span>
        </Button>
        <Button kind="tool" data-tour="remote" onClick={() => props.onRemote("pull")} disabled={pullDisabled} title={pullTitle}>
          <PullIcon className={running === "pull" ? "pulse" : undefined} />
          <span className="label">{t("common.pull")}</span>
          {behind > 0 && (
            <span className="count">
              <span>{behind}</span>
            </span>
          )}
        </Button>
        <div className="split-button" data-tour="remote">
          <Button kind="tool" onClick={() => props.onRemote(diverged ? "sync" : "push")} disabled={pushDisabled} title={pushTitle}>
            {diverged ? <SyncIcon className={running === "sync" ? "pulse" : undefined} /> : <PushIcon className={running === "push" ? "pulse" : undefined} />}
            <span className="label">{diverged ? t("common.sync") : t("common.push")}</span>
            {ahead > 0 && (
              <span className="count">
                <span>{ahead}</span>
              </span>
            )}
          </Button>
          <Button
            ref={pushMenuButton}
            kind="tool" className="menu-toggle"
            onClick={() => pushMenuButton.current && props.onPushMenu(pushMenuButton.current)}
            disabled={pushDisabled}
            title={t("toolbar.morePushOptions")}
            aria-label={t("toolbar.morePushOptions")}
          >
            <ChevronDownIcon size={14} />
          </Button>
        </div>

        <span className="toolbar-divider" />

        <Button
          kind="icon" className={props.teamOpen ? "active" : undefined}
          onClick={props.onToggleTeam}
          title={t("toolbar.teamActivityWhosBeenWorkingOn", { value: isMac ? "⇧⌘T" : "Ctrl+Shift+T" })}
          aria-label={t("common.teamActivity")}
          data-tour="team"
          aria-pressed={props.teamOpen}
        >
          <TeamIcon />
        </Button>
        {props.forks && (
          <Button
            kind="icon" className={props.forks.open ? "active" : undefined}
            onClick={props.forks.onToggle}
            title={t("toolbar.yourForksHowFarBehindEach")}
            aria-label={t("common.yourForks")}
            aria-pressed={props.forks.open}
          >
            <ForkIcon />
          </Button>
        )}
        <Button
          kind="icon"
          onClick={props.onSettings}
          title={t("toolbar.settingsForSnapshotnameWhoYouCommit", { snapshotName: snapshot.name })}
          aria-label={t("toolbar.repositorySettings")}
        >
          <GearIcon />
        </Button>
        <Button
          ref={openButton}
          kind="icon"
          onClick={() => openButton.current && props.onOpenMenu(openButton.current)}
          title={t("toolbar.openSnapshotnameOnItsWebsiteIn", { snapshotName: snapshot.name, value: isMac ? t("toolbar.finder") : t("toolbar.explorer") })}
          aria-label={t("toolbar.openTheRepositoryElsewhere")}
        >
          <ExternalLinkIcon />
        </Button>
        <Button kind="icon" onClick={props.onClose} title={t("toolbar.closeRepository")} aria-label={t("toolbar.closeRepository")}>
          <CloseIcon />
        </Button>
      </div>
    </header>
  );
}
