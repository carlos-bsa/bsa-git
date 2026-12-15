import type { ForksControl } from "./ListOverlays";
import { useEditingDraft } from "./useEditingDraft";
import { useContext, useEffect, useRef, useState, useMemo, type ComponentProps, type ReactNode } from "react";
import { onCommitDrop } from "../lib/drag";
import { usePresence } from "../lib/usePresence";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { fullRefName, PAGE_SIZE, rebasedUpstream, teamPulse, type Action, type CommitRow, type DiffSource, type FileChange, type FileChecks, type Lock, type Overlap, type PullRequest, type RepoSnapshot, type RequestConversation, type RequestDetails, type Worktree } from "../api";
import { isShown } from "../lib/diffTargets";
import { withCoAuthor } from "../lib/commitMessage";
import type { LfsLocks } from "../lib/locks";
import { useLaneHover } from "../lib/lanes";
import { labelledRows, type RefEntry } from "../lib/refs";
import { squashable } from "../lib/squash";
import { checkoutFor, commitMenu, dropMenu, pillForEntry, pillMenu, pillRefNames, selectionMenu, type OpenDialog } from "../menus";
import { ActivityPanel } from "../components/ActivityPanel";
import { SimpleView } from "../components/SimpleView";
import { TourOffer, TourOverlay } from "../components/TourOverlay";
import { useTours } from "./useTours";
import { CommitList } from "../components/CommitList";
import { ElsewherePanel } from "../components/ElsewherePanel";
import { RepoSettingsDialog } from "../components/RepoSettingsDialog";
import { ComparePanel } from "../components/ComparePanel";
import { RequestFilesPanel } from "../components/RequestFilesPanel";
import { useFileViews, type RequestRange } from "./useFileViews";
import { useRequestFiles } from "./useRequestFiles";
import { commentsByFile } from "../lib/reviewThreads";
import { EMPTY_DRAFT } from "../components/worktree/CommitBox";
import type { ChecksOf } from "../components/ChecksView";
import { ListOverlays, type RewriteShown } from "./ListOverlays";
import { useStacks } from "./useStacks";
import { accountSection } from "./useAccounts";
import { useRepositoryMenus } from "./useRepositoryMenus";
import { BranchIcon, EyeIcon, FolderIcon, LockIcon, PinIcon, PlusIcon, StashIcon, SubmoduleIcon, TagIcon } from "../components/Icons";
import { MessageTools } from "../components/MessageTools";
import { ResizeHandle } from "../components/ResizeHandle";
import { SearchResults } from "../components/SearchResults";
import { Sidebar } from "../components/Sidebar";
import { SidebarStrip, type StripSection } from "../components/sidebar/SidebarStrip";
import { sidebarLists } from "../components/sidebar/refTree";
import { useSidebarStrip } from "./useSidebarStrip";
import { StatusBar } from "../components/StatusBar";
import type { ToastMessage } from "../components/Toast";
import { Toolbar, type RemoteAction } from "../components/Toolbar";
import { DetailsPane } from "./DetailsPane";
import { RepositoryDialogs } from "./Dialogs";
import { OpenRepositoryContext, type OpenRepository } from "./OpenRepository";
import { fileMenuItems, lockMenuItems } from "./fileMenus";
import { columnMenuItems, detailsActionsFor, pushMenuItems, submoduleMenuItems, worktreeMenuItems } from "./listMenus";
import { RepositoryBanners } from "./RepositoryBanners";
import { effectiveTracker, IssueTrackerContext, type TrackerSetting } from "../lib/issues";
import { useRepoSetting } from "../lib/repoPrefs";
import { openInBrowser, webRemote } from "../lib/weblinks";
import { CheckWhy, CheckWhyContext, type WhyCheck } from "../components/CheckWhy";
import type { ActionHistory } from "./useActionHistory";
import { undoState } from "../lib/history";
import type { Actions } from "./useActions";
import type { BranchCounts } from "./useBranchCounts";
import type { CommitDetailsCache } from "./useCommitDetails";
import type { Draft } from "./useDraft";
import type { Highlight } from "./useHighlight";
import type { LfsHealthState } from "./useLfsHealth";
import type { LockRelease } from "./useLockRelease";
import type { ContextMenuState } from "./useMenus";
import { CHANGES_WIDTH, DETAILS_WIDTH, type Preferences } from "./usePreferences";
import type { Repository } from "./useRepository";
import type { RepositorySettings } from "./useRepositorySettings";
import type { Search } from "./useSearch";
import type { Submodules } from "./useSubmodules";
import type { Selection } from "./useSelection";
import type { ActivityLog } from "./useWindowEvents";
import { ThemeContext } from "./useAppearance";
import { useGoToCommit } from "./useGoToCommit";
import { useSinceLastHere } from "./useSinceLastHere";
import { GraphColoursContext, useGraphColours } from "./useGraphColours";
import type { GraphColours } from "../lib/branchColours";
import { ViewPanel } from "../components/ViewPanel";
import { RepoAccountChip } from "../components/RepoAccountChip";
import { IdentityChip } from "../components/IdentityChip";
import type { RepoAccountControl } from "./useRepoAccount";
import type { RepoIdentityControl } from "./useIdentities";
import { accountOn, type Identity } from "../lib/identities";
import type { SignedInAccount } from "./useAccounts";
import { t } from "../i18n";

const REMOTE_ACTIONS: Record<RemoteAction, Action> = {
  fetch: { kind: "fetch" },
  pull: { kind: "pull" },
  push: { kind: "push", force: false },
  sync: { kind: "sync" },
};

interface Props {
  snapshot: RepoSnapshot;
  repo: Repository;
  selection: Selection;
  search: Search;
  highlight: Highlight;
  actions: Actions;
  settings: RepositorySettings;
  preferences: Preferences;
  counts: BranchCounts;
  lfs: LfsLocks;
  lfsHealth: LfsHealthState;
  lockRelease: LockRelease;
  /** Files you're changing that other branches also changed. */
  overlaps: Overlap[];
  submodules: Submodules;
  checks: FileChecks | null;
  worktrees: Worktree[];
  details: CommitDetailsCache;
  draft: Draft;
  activity: ActivityLog;
  /** What you did in each repository, with undo. */
  history: ActionHistory;
  place: { initialScroll: number; onScroll: (top: number) => void };
  dialog: OpenDialog;
  openDialog: (dialog: OpenDialog) => void;
  menu: ContextMenuState;
  /** Open a repository (another working tree, say) in its tab. */
  openTab: (path: string) => void;
  closeTab: (path: string) => void;
  /** Choose files to lock with Git LFS. */
  lockFiles: () => void;
  /** Open Settings, at a section (like "Diff and merge"). */
  openSettings: (section?: string) => void;
  notify: (toast: ToastMessage) => void;
  /** The team activity view (from the View menu). */
  teamOpen: boolean;
  onCloseTeam: () => void;
  onToggleTeam: () => void;
  /** Your forks (the toolbar's Forks button, when Settings shows them). */
  forks: ForksControl;
  /** The account the repository signs in as on its site (in the status bar, to switch). */
  account: { control: RepoAccountControl; signedIn: SignedInAccount[]; onSignInAnother: () => void };
  /** The identity the repository commits as (in the status bar and its settings, to change). */
  identity: { control: RepoIdentityControl; list: Identity[]; onNew: () => void; onManage: () => void };
  /** The View panel (from the View button, the View menu or the keyboard). */
  viewOpen: boolean;
  onToggleView: () => void;
  onCloseView: () => void;
  /** A pull request shown over the commit list. */
  request: PullRequest | null;
  onShowRequest: (pr: PullRequest) => void;
  onCloseRequest: () => void;
  /** A pull request was opened from the app. */
  onRequestCreated: (pr: PullRequest) => void;
}

/** An open repository: the toolbar, the sidebar, the commit list and graph, the details, and the status bar. */
export function RepositoryView(props: Props) {
  const { snapshot, repo, selection, search, highlight, actions, settings, preferences, counts, lfs, menu, openDialog } = props;
  const { act, running, runningLabel } = actions;
  const { select, byId, selectedIds, selectedCommits } = selection;
  useEditingDraft(snapshot, props.draft, select);
  const { sidebarOpen, setSidebarOpen, sidebarWidth, setSidebarWidth, detailsWidth, setDetailsWidth, activityOpen, setActivityOpen } = preferences;
  // Where the history starts across the window, for the search box to start there too. It
  // moves with the sidebar (shown, hidden, a strip, resized) and the window.
  const centerPane = useRef<HTMLDivElement>(null);
  const [historyLeft, setHistoryLeft] = useState<number | null>(null);
  useEffect(() => {
    const pane = centerPane.current;
    if (!pane) return;
    const measure = () => setHistoryLeft(Math.round(pane.getBoundingClientRect().left));
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [preferences.simpleMode]);
  // In a narrow window, the sidebar is a strip of icons, and opens over the list from them.
  const strip = useSidebarStrip();
  const canChange = !snapshot.bare && running === null;
  const run = (action: Action) => act(action);
  // The identity says which account pushes, and it's the one in use: no need for the account's own chip.
  const usedAccount = props.account.control.account;
  const identityAccount = props.identity.control.current ? accountOn(props.identity.control.current, usedAccount?.host) : null;
  const identitySaysAccount = Boolean(identityAccount && usedAccount?.user && identityAccount.user.toLowerCase() === usedAccount.user.toLowerCase());
  // Guided tours: Getting started for someone new, others offered as you reach their features.
  // Each commit's colours and its lines', for the graph, the labels and the details.
  const graphColours = useGraphColours(snapshot.commits);
  // Branch, tag and stash labels, including the ones on commits a file's history leaves out.
  const labelled = useMemo(() => labelledRows({ commits: snapshot.commits, unlisted: snapshot.unlisted }), [snapshot.commits, snapshot.unlisted]);
  const people = useMemo(() => new Set(snapshot.commits.slice(0, 200).map((commit) => commit.authorEmail)).size, [snapshot.commits]);
  const tours = useTours({
    preferences,
    facts: {
      simple: preferences.simpleMode,
      people,
      usesLfs: Boolean(props.checks?.usesLfs || (lfs.locks?.locks.length ?? 0) > 0),
      actions: props.history.entries.length,
    },
    busy: Boolean(props.dialog) || running !== null || props.teamOpen || props.forks.open || props.request !== null,
    openSidebar: () => setSidebarOpen(true),
  });
  /** Sizes when a panel resize started. */
  const resizeStart = useRef({ sidebar: 0, details: 0 });
  // The repository's issue tracker: the one chosen in its settings, or its remote's issues.
  const [trackerSetting] = useRepoSetting<TrackerSetting>("issueTracker", snapshot.path, null);
  const issueTracker = useMemo(
    () => ({ repoPath: snapshot.path, tracker: effectiveTracker(trackerSetting, snapshot), remote: webRemote(snapshot) }),
    // The remotes are what matters of the snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [trackerSetting, snapshot.path, snapshot.webRemotes, snapshot.upstream?.name],
  );

  /** Branches built on other unmerged branches. */
  const stacks = useStacks(snapshot);
  /** A branch whose rewrite is shown over the list (what changed when it was force-pushed). */
  const [rewrite, setRewrite] = useState<RewriteShown | null>(null);
  /** A commit whose checks are shown over the list, each run as a graph. */
  const [checksOf, setChecksOf] = useState<ChecksOf | null>(null);
  // A commit whose message is edited in the details panel, in place of it, and how many
  // commits after it are made again; it ends when another commit is shown.
  const [editingMessage, setEditingMessage] = useState<{ id: string; later: number } | null>(null);
  if (editingMessage && selection.selectedId !== editingMessage.id) setEditingMessage(null);
  // The selected commits squashed into one, with its message written in the details panel;
  // it ends when the selection changes.
  const squashKey = selectedCommits.map((commit) => commit.id).join(" ");
  const [squashing, setSquashing] = useState<string | null>(null);
  if (squashing !== null && squashing !== squashKey) setSquashing(null);
  const squash = useMemo(() => squashable(selectedCommits, snapshot, counts.headHistory, byId), [selectedCommits, snapshot, counts.headHistory, byId]);
  // The failed check whose log is shown (CheckWhy), from wherever it was asked for.
  const [why, setWhy] = useState<WhyCheck | null>(null);
  const shownIn = useRef(snapshot.path);
  if (shownIn.current !== snapshot.path) {
    shownIn.current = snapshot.path;
    if (rewrite) setRewrite(null);
    if (checksOf) setChecksOf(null);
  }
  // A pull request, the team view or your forks opened since: it's shown, not the checks over it.
  const othersShown = useRef<unknown[]>([props.request, props.teamOpen, props.forks.open]);
  if (othersShown.current[0] !== props.request || othersShown.current[1] !== props.teamOpen || othersShown.current[2] !== props.forks.open) {
    othersShown.current = [props.request, props.teamOpen, props.forks.open];
    if ((props.request || props.teamOpen || props.forks.open) && checksOf) setChecksOf(null);
  }

  // The open pull request, as its site says (its view reads it), and its files, read here
  // from its two commits: listed in the details panel, their changes opening over it.
  const requestKey = props.request ? `${props.request.remote}/${props.request.number}` : null;
  const [requestLoaded, setRequestLoaded] = useState<{ key: string; details: RequestDetails } | null>(null);
  const requestDetails = requestLoaded && requestLoaded.key === requestKey ? requestLoaded.details : null;
  // Asked again after each reload while its commits aren't here, as after fetching them.
  const requestFiles = useRequestFiles(snapshot.path, requestDetails, snapshot);
  // Fetching the pull request's own commits, from the remote it's on: a fork's too (Bitbucket
  // keeps no ref for them, so its branch is fetched).
  const requestFetch: Action | null =
    props.request && requestDetails
      ? { kind: "fetchRequest", remote: props.request.remote, number: props.request.number, forge: props.request.forge, base: requestDetails.base, branch: requestDetails.branch }
      : null;
  // Its conversation, as last read: its comments on lines show in its files' changes, and how many each file has.
  const [requestTalk, setRequestTalk] = useState<{ key: string; conversation: RequestConversation; onReplied: (message: string) => void } | null>(null);
  const requestConversation = requestTalk && requestTalk.key === requestKey ? requestTalk : null;
  const requestComments = useMemo(() => (requestConversation ? commentsByFile(requestConversation.conversation.comments) : null), [requestConversation]);
  const requestRange: RequestRange | null = useMemo(() => {
    const { key, comparison } = requestFiles;
    if (!props.request || !key || !comparison?.base || !requestDetails?.headSha) return null;
    return { key, base: comparison.base, head: requestDetails.headSha, files: comparison.files, label: `${requestDetails.branch} → ${requestDetails.base}` };
  }, [requestFiles, requestDetails, props.request]);

  // A file's changes, who changed each line, and two commits compared.
  const views = useFileViews({
    request: requestRange,
    snapshot,
    selection,
    details: props.details,
    highlight,
    byId,
    closeOthers: () => {
      if (props.teamOpen) props.onCloseTeam();
      if (props.forks.open) props.forks.onClose();
      if (props.request) props.onCloseRequest();
      setRewrite(null);
      setChecksOf(null);
    },
  });
  const { comparing, compared, showChanges, showBlame, shownDiff } = views;
  // A search finds commits in the history, so what's shown over it (a pull request, a
  // commit's checks, the team, a file's changes or who changed its lines) makes way. A
  // history rewrite being planned stays: closing it would lose the plan.
  const showHistory = () => {
    if (props.teamOpen) props.onCloseTeam();
    if (props.forks.open) props.forks.onClose();
    if (props.request) props.onCloseRequest();
    setChecksOf(null);
    views.closeDiff();
    views.closeBlame();
  };

  // Who committed this week, for the status bar: read again when the commits change (after a fetch, say).
  const [pulse, setPulse] = useState<{ path: string; people: number; commits: number } | null>(null);
  useEffect(() => {
    let current = true;
    teamPulse(snapshot.path, 7)
      .then((found) => current && setPulse({ path: snapshot.path, ...found }))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [snapshot.path, snapshot.commits]);

  // What the commit, branch, file and list menus need.
  const { ctx, fileMenuContext, worktreeContext, submoduleContext, openMenu } = useRepositoryMenus({
    snapshot,
    canChange,
    counts,
    act,
    openDialog,
    showRequest: props.onShowRequest,
    showRewrite: setRewrite,
    showChecks: setChecksOf,
    editMessage: (commit, later) => {
      // In the details panel, with the commit shown there.
      if (props.request) props.onCloseRequest();
      if (comparing.request) comparing.compare(null);
      select(commit.id);
      setEditingMessage({ id: commit.id, later });
    },
    squash: () => {
      // In the details panel, in place of the selected commits' buttons.
      if (props.request) props.onCloseRequest();
      if (comparing.request) comparing.compare(null);
      setSquashing(squashKey);
    },
    stacks,
    highlight,
    settings,
    byId,
    worktrees: props.worktrees,
    openTab: props.openTab,
    compare: comparing.compare,
    setError: repo.setError,
    lfs,
    checks: props.checks,
    notify: props.notify,
    showChanges,
    showBlame,
    updateSubmodules: props.submodules.update,
  });
  const fileMenu = (file: FileChange, x: number, y: number, source: DiffSource) => menu.show(x, y, fileMenuItems(fileMenuContext, file, source));
  const lockMenu = (lock: Lock, x: number, y: number) => menu.show(x, y, lockMenuItems(fileMenuContext, lock));
  const checkout = (entry: { pill: Parameters<typeof checkoutFor>[1]; commit: CommitRow | undefined }) => {
    const action = entry.commit && checkoutFor(ctx, entry.pill, entry.commit);
    if (!action || !canChange) return;
    // A remote branch whose local branch has diverged from it: when it was rebased elsewhere
    // with the local branch's commits, its version is offered in their place first.
    const diverged =
      action.kind === "checkoutRemoteBranch"
        ? [...counts.aheadBehind].find(([, sync]) => sync.upstream === action.name && sync.ahead > 0 && sync.behind > 0)?.[0]
        : undefined;
    if (!diverged) {
      act(action);
      return;
    }
    rebasedUpstream(snapshot.path, diverged).then(
      (found) => {
        if (found) openDialog({ kind: "takeUpstream", found, checkout: true });
        else act(action);
      },
      () => act(action),
    );
  };
  const sidebarMenu = (entry: RefEntry, x: number, y: number) => {
    const name = fullRefName(entry);
    const commit = byId.get(entry.commitId);
    if (entry.hidden || !commit) {
      // A hidden branch: its commit may not even be loaded.
      if (!name) return;
      menu.show(x, y, [
        { label: t("repositoryView.showEntryname", { entryName: entry.name }), icon: <EyeIcon />, onSelect: () => settings.setHidden(pillRefNames(pillForEntry(entry)), false) },
        {
          label: settings.pins.includes(name) ? t("repositoryView.unpinEntryname", { entryName: entry.name }) : t("repositoryView.pinEntrynameInTheSidebar", { entryName: entry.name }),
          icon: <PlusIcon />,
          onSelect: () => settings.togglePin(name),
        },
      ]);
      return;
    }
    menu.show(x, y, pillMenu(ctx, pillForEntry(entry), commit));
  };
  // A commit's Changes tab, every file's changes, has a wider panel of its own.
  const changesShown =
    preferences.detailsTab === "changes" &&
    !props.request &&
    !comparing.request &&
    !selection.multi &&
    selection.selected !== undefined &&
    selection.selected.kind !== "worktree" &&
    editingMessage?.id !== selection.selected.id;
  const panelWidth = changesShown ? preferences.changesWidth : detailsWidth;
  /** The widest the Changes tab gets: as in changes.css, so the commit list keeps some room. */
  const widestChanges = () => Math.min(1200, Math.round(window.innerWidth * 0.6));
  const panelResize = (panel: "sidebar" | "details") => ({
    onResizeStart: () => (resizeStart.current = { sidebar: sidebarWidth, details: changesShown ? Math.min(panelWidth, widestChanges()) : panelWidth }),
    onResize: (delta: number) =>
      panel === "sidebar"
        ? setSidebarWidth(Math.round(Math.min(480, Math.max(160, resizeStart.current.sidebar + delta))))
        : changesShown
          ? preferences.setChangesWidth(Math.round(Math.min(widestChanges(), Math.max(360, resizeStart.current.details - delta))))
          : setDetailsWidth(Math.round(Math.min(720, Math.max(300, resizeStart.current.details - delta)))),
    onReset: () => (panel === "sidebar" ? setSidebarWidth(220) : changesShown ? preferences.setChangesWidth(CHANGES_WIDTH) : setDetailsWidth(DETAILS_WIDTH)),
  });

  const myLocks = lfs.locks?.locks.filter((lock) => lock.mine) ?? [];
  // What arrived since you were last here, said in a banner and marked beside the scrollbar.
  const sinceHere = useSinceLastHere(snapshot, myLocks.map((lock) => lock.path));
  const notLoaded = () => props.notify({ text: t("repositoryView.thatCommitIsntLoadedLoadMore") });
  // Go to Commit, and links to commits that aren't loaded yet (a parent, a commit a message
  // mentions): older history loads until they are.
  const { goTo } = useGoToCommit({
    snapshot,
    load: repo.load,
    select,
    onMissing: (reason) =>
      props.notify({
        text:
          reason === "far"
            ? t("repositoryView.thatCommitIsTooFarBack")
            : snapshot.paths.length
              ? t(highlight.focus?.kind === "path" && highlight.focus.folder ? "repositoryView.thatCommitDidntChangeThisFolder" : "repositoryView.thatCommitDidntChangeThisFile")
              : t("repositoryView.thatCommitIsntInTheGraph"),
      }),
  });
  /** The status bar's "changed elsewhere": the branches, and your files on each. */
  const [elsewhereAt, setElsewhereAt] = useState<HTMLElement | null>(null);
  // The View button at the end of the column headings, which the View panel opens under.
  const viewButton = useRef<HTMLButtonElement>(null);
  const { theme } = useContext(ThemeContext);
  // The branch or tag label the pointer is on: its lanes light up in the graph.
  const [laneLabel, hoverLane] = useLaneHover();
  // A commit dragged onto a local branch's label is cherry-picked onto it (with Undo). The
  // label moves to the new commit's row, so the pointer never leaves it: its lane goes out here.
  const dropCommit = useRef<(id: string, branch: string) => void>(() => {});
  dropCommit.current = (id, branch) => {
    hoverLane(null);
    if (canChange) act({ kind: "cherryPickOnto", id, branch });
  };
  useEffect(() => onCommitDrop((id, branch) => dropCommit.current(id, branch)), []);
  const showBranch = (branch: string) => {
    const tip = labelled.find((commit) => commit.refs.some((ref) => (ref.kind === "branch" || ref.kind === "remote") && ref.name === branch));
    if (!tip) return notLoaded();
    select(tip.id);
    highlight.highlightHistory(branch, tip.id);
  };
  const activityHere = props.activity.entries;
  const lastHere = [...activityHere].reverse().find((entry) => entry.folder === snapshot.path && !entry.background);
  const canFetch = !snapshot.bare && snapshot.remotes.length > 0;

  // What a search of everything found, by kind (shown in the sidebar's place, or over the history).
  const searchResults = search.everything ? (
    <SearchResults
      everything={search.everything}
      commits={labelled}
      hiddenRefs={snapshot.hiddenRefs}
      onGo={(id) => {
        showHistory();
        goTo(id);
      }}
      onKind={search.searchKind}
      onClose={() => {
        search.clear();
        search.focus();
      }}
    />
  ) : null;

  // Your forks aren't about this repository: while they're open, its side panels make way
  // for them, and come back as they were when they close.
  const sidebarShown = sidebarOpen && !props.forks.open;
  // The side panels slide open and closed (see usePresence).
  const sidebarPanel = usePresence(
    sidebarShown,
    sidebarShown ? (
      <Sidebar
        repoPath={snapshot.path}
        commits={labelled}
        hiddenRefs={snapshot.hiddenRefs}
        visibility={settings.visibility}
        pins={settings.pins}
        selectedId={selection.selectedId}
        width={sidebarWidth}
        aheadBehind={counts.aheadBehind}
        stacks={stacks}
        onSelect={(id) => byId.has(id) && select(id)}
        onActivate={(entry) => checkout({ pill: pillForEntry(entry), commit: byId.get(entry.commitId) })}
        onContextMenu={sidebarMenu}
        onFocus={(entry) => byId.has(entry.commitId) && highlight.highlightHistory(entry.name, entry.commitId)}
        onLaneHover={hoverLane}
        onToggleVisible={(entry) => {
          // A branch with its copies on remotes, which are on the same row.
          const names = pillRefNames(pillForEntry(entry));
          if (names.length === 0) return;
          settings.setHidden(names, settings.soloing ? settings.visibility.solo.includes(names[0]) : !entry.hidden);
        }}
        onShowAll={settings.showAllBranches}
        onPrune={canChange ? () => openDialog({ kind: "prune" }) : null}
        onManageRemotes={snapshot.bare ? null : () => openDialog({ kind: "repoSettings", section: "Remotes" })}
        protectedBranches={settings.protectedBranches}
        locks={lfs.locks?.locks ?? null}
        locksError={lfs.locks?.error ?? null}
        onLockMenu={lockMenu}
        onLockFiles={canChange ? props.lockFiles : null}
        onReleaseMine={canChange && myLocks.length > 0 ? () => act({ kind: "unlockFiles", locks: myLocks.map(({ id, path }) => ({ id, path })), force: false }) : null}
        worktrees={props.worktrees}
        onOpenWorktree={(worktree) => !worktree.current && props.openTab(worktree.path)}
        onWorktreeMenu={(worktree, x, y) => menu.show(x, y, worktreeMenuItems(worktree, worktreeContext))}
        submodules={props.submodules.list}
        onOpenSubmodule={submoduleContext.open}
        onSubmoduleMenu={(submodule, x, y) => menu.show(x, y, submoduleMenuItems(submodule, submoduleContext))}
        reveal={strip.open}
        onSidebarSettings={() => props.openSettings("Sidebar")}
      />
    ) : null,
  );
  // The strip's icons: a section each, as the sidebar has them.
  const stashCount = useMemo(() => sidebarLists(labelled, snapshot.hiddenRefs).stashes.length, [labelled, snapshot.hiddenRefs]);
  const locks = lfs.locks?.locks ?? null;
  const stripSections: StripSection[] = [
    ...(settings.pins.length > 0 ? [{ id: "pinned", label: t("repositoryView.pinned"), icon: <PinIcon size={16} /> }] : []),
    { id: "branches", label: t("common.branches"), icon: <BranchIcon size={16} /> },
    { id: "tags", label: t("common.tags"), icon: <TagIcon size={16} /> },
    { id: "stashes", label: t("common.stashes"), icon: <StashIcon size={16} />, count: stashCount },
    ...(props.worktrees.length > 1 ? [{ id: "worktrees", label: t("common.worktrees"), icon: <FolderIcon size={16} /> }] : []),
    ...(props.submodules.list.length > 0 ? [{ id: "submodules", label: t("common.submodules"), icon: <SubmoduleIcon size={16} /> }] : []),
    ...(locks ? [{ id: "locks", label: t("common.lockedFiles"), icon: <LockIcon size={16} />, count: locks.length }] : []),
  ];
  const detailsOpen = !props.forks.open && Boolean(props.request || comparing.request || selection.selected || selection.multi);
  const detailsPanel = usePresence(
    detailsOpen,
    props.request ? (
      <RequestFilesPanel
        repoPath={snapshot.path}
        request={props.request}
        details={requestDetails}
        files={requestFiles}
        onOpenFile={views.showRequestChanges}
        comments={requestComments}
        isShown={(path) => Boolean(requestRange && views.overRequest && isShown(shownDiff && { source: shownDiff.source, path: shownDiff.file.path }, { kind: "range", from: requestRange.base, to: requestRange.head }, path))}
        onFetch={requestFetch && canFetch && canChange ? () => act(requestFetch) : null}
        onClose={props.onCloseRequest}
      />
    ) : comparing.request ? (
      <ComparePanel
        comparing={comparing}
        onOpenFile={(file) => compared && showChanges(file, { kind: "range", from: compared.base, to: compared.to.id })}
        isShown={(path) => Boolean(compared && isShown(shownDiff && { source: shownDiff.source, path: shownDiff.file.path }, { kind: "range", from: compared.base, to: compared.to.id }, path))}
        onSelect={goTo}
        hasCommit={(id) => byId.has(id)}
      />
    ) : detailsOpen ? (
      <DetailsPane
        notify={(text) => props.notify({ text })}
        onShowChecks={setChecksOf}
        editingMessage={editingMessage}
        onStopEditing={() => setEditingMessage(null)}
        squash={squash}
        squashing={squashing === squashKey}
        onSquash={() => setSquashing(squashKey)}
        onStopSquashing={() => setSquashing(null)}
        tab={preferences.detailsTab}
        onTab={preferences.setDetailsTab}
        snapshot={snapshot}
        selection={selection}
        actions={actions}
        canChange={canChange}
        draft={props.draft}
        details={props.details}
        checks={props.checks}
        locks={lfs.locks ? lfs.byPath : null}
        isHistoryFile={highlight.isHistoryFile}
        detailsActions={(commit) => detailsActionsFor(commit, snapshot, canChange, run, openDialog)}
        messageTools={
          <MessageTools
            commits={snapshot.commits}
            you={snapshot.user}
            onUseMessage={async (commit) => {
              const details = await props.details.load(commit.id).catch(() => null);
              props.draft.setDraft((current) => ({ ...current, summary: details?.summary ?? commit.summary, description: details?.body ?? "" }));
            }}
            onAddCoAuthor={(person) => props.draft.setDraft((current) => ({ ...current, description: withCoAuthor(current.description, person) }))}
            openMenu={menu.under}
          />
        }
        openDialog={openDialog}
        onFileMenu={fileMenu}
        onOpenFile={showChanges}
        shownDiff={shownDiff && { source: shownDiff.source, path: shownDiff.file.path }}
        overlaps={props.overlaps}
        onNotLoaded={notLoaded}
        onCompare={comparing.compare}
      />
    ) : null,
  );

  // What's shown over the repository (its dialogs and banners) takes what it needs from here.
  const repository: OpenRepository = {
    snapshot,
    byId,
    branchLabel: snapshot.headBranch ?? "HEAD",
    protectedHead: settings.protectedHead,
    protectedBranches: settings.protectedBranches,
    pins: settings.pins,
    localBranches: [...counts.localBranches],
    worktrees: props.worktrees,
    loadDetails: props.details.load,
    act,
    push: () => act({ kind: "push", force: false }),
    select,
    goTo,
    openDialog,
    closeDialog: () => openDialog(null),
    finished: (message, undo) => {
      openDialog(null);
      actions.finished(message, undo, repo.refresh);
    },
    notify: (text) => props.notify({ text }),
    locksChanged: () => lfs.refresh(true),
    openTab: props.openTab,
    requestCreated: props.onRequestCreated,
    signIn: (forge) => {
      openDialog(null);
      props.openSettings(accountSection(forge));
    },
    openSettings: (section) => props.openSettings(section),
    showRewrite: (branch) => setRewrite({ branch, base: null }),
  };

  return (
    <Contexts repository={repository} issueTracker={issueTracker} checkWhy={issueTracker.remote?.host === "gitea" ? null : setWhy} graphColours={graphColours}>
      {!preferences.simpleMode && (
        <Toolbar
          historyLeft={historyLeft}
          snapshot={snapshot}
          running={running === "fetch" || running === "pull" || running === "push" ? running : null}
          ahead={counts.ahead}
          behind={counts.behind}
          aheadCommits={counts.aheadCommits}
          behindCommits={counts.behindCommits}
          search={search.position}
          searchInput={search.input}
          onSearch={(text) => {
            if (text.trim()) showHistory();
            search.search(text);
          }}
          onSearchStep={(by) => {
            showHistory();
            search.step(by);
          }}
          onSearchMode={search.setMode}
          onRemote={(action) => act(REMOTE_ACTIONS[action])}
          onPushMenu={(anchor) => menu.under(anchor, pushMenuItems(() => act({ kind: "push", force: false }), () => act({ kind: "sync" }), openDialog))}
          lastFetch={snapshot.lastFetched ? snapshot.lastFetched * 1000 : null}
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen(!sidebarOpen)}
          teamOpen={props.teamOpen}
          onToggleTeam={props.onToggleTeam}
          forks={props.forks.shown ? { open: props.forks.open, onToggle: props.forks.onToggle } : null}
          onOpenMenu={(anchor) => menu.under(anchor, openMenu())}
          onSettings={() => openDialog({ kind: "repoSettings" })}
          onClose={() => props.closeTab(snapshot.path)}
        />
      )}
      <RepositoryBanners
        onCommitted={() => props.draft.setDraft(EMPTY_DRAFT)}
        since={sinceHere.since}
        goTo={goTo}
        dismissSince={sinceHere.dismiss}
        snapshot={snapshot}
        repo={repo}
        actions={actions}
        selection={selection}
        highlight={highlight}
        settings={settings}
        lfsHealth={props.lfsHealth}
        lockRelease={props.lockRelease}
        submodules={props.submodules}
        alwaysUpdateSubmodules={
          preferences.submoduleUpdates === "ask"
            ? () => {
                preferences.setSubmoduleUpdates("always");
                if (props.submodules.notice) props.submodules.update(props.submodules.notice.paths);
              }
            : null
        }
        alwaysReleaseLocks={() => {
          preferences.setReleaseLocks("always");
          props.lockRelease.release();
        }}
        showWholeHistory={() => preferences.setFirstParentOnly(false)}
        openDialog={openDialog}
      />
      {preferences.simpleMode ? (
        <SimpleView
          snapshot={snapshot}
          ahead={counts.ahead}
          behind={counts.behind}
          running={running}
          act={act}
          locks={lfs}
          checks={props.checks}
          localBranches={[...counts.localBranches].sort()}
          draft={props.draft.draft}
          setDraft={props.draft.setDraft}
          openDialog={openDialog}
          onFullView={() => preferences.setSimpleMode(false)}
          overlaps={props.overlaps}
        />
      ) : (
        <main className="workspace">
          {/* A search of everything lists what it found in the sidebar's place, as wide as it,
              so the history and the search box above it stay where they are. With no
              sidebar beside the history, the results go over it instead. */}
          {searchResults && sidebarShown && !strip.narrow ? (
            <>
              <div className="sidebar-frame search-results-frame" style={{ width: sidebarWidth }}>
                {searchResults}
              </div>
              <ResizeHandle className="panel-handle" {...panelResize("sidebar")} />
            </>
          ) : sidebarPanel.shown &&
            (strip.narrow ? (
              <>
                <SidebarStrip sections={stripSections} open={strip.open} onOpen={strip.toggle} />
                {strip.open && (
                  <div ref={strip.over} className="sidebar-over" style={{ width: sidebarWidth }}>
                    {sidebarPanel.content}
                  </div>
                )}
              </>
            ) : (
              <>
                <div className={`sidebar-frame${sidebarPanel.closing ? " closing" : ""}`} style={{ width: sidebarWidth }}>
                  {sidebarPanel.content}
                </div>
                <ResizeHandle className="panel-handle" {...panelResize("sidebar")} />
              </>
            ))}
          {searchResults && !(sidebarShown && !strip.narrow) && (
            <div className="sidebar-over search-results-over" style={{ width: Math.max(sidebarWidth, 280), left: sidebarPanel.shown && strip.narrow ? undefined : 0 }}>
              {searchResults}
            </div>
          )}
          <div ref={centerPane} className="center-pane" data-tour="graph">
            <CommitList
              key={snapshot.path}
              viewButton={viewButton}
              onViewMenu={props.onToggleView}
              snapshot={snapshot}
              selectedId={selection.selectedId}
              selectedIds={selectedIds}
              onSelect={select}
              matchIds={search.matchIds}
              focusIds={highlight.focusIds}
              leftOffId={sinceHere.since?.branches[0]?.was ?? null}
              dense={preferences.dense}
              columnWidths={preferences.columnWidths}
              onColumnWidths={preferences.setColumnWidths}
              columnOptions={preferences.columnOptions}
              daySeparators={preferences.daySeparators}
              prNumbers={preferences.prNumbers}
              onHeaderContextMenu={(x, y) =>
                menu.show(x, y, columnMenuItems(preferences.columnOptions, preferences.setColumnOptions, preferences.daySeparators, preferences.setDaySeparators))
              }
              previews={preferences.previews}
              loadDetails={props.details.load}
              initialScrollTop={props.place.initialScroll}
              onScrollChange={props.place.onScroll}
              onContextMenu={(commit, x, y) =>
                menu.show(x, y, selection.multi && selectedIds?.has(commit.id) ? selectionMenu(ctx, selectedCommits) : commitMenu(ctx, commit))
              }
              onShowChecks={setChecksOf}
              onPillActivate={(pill, commit) => checkout({ pill, commit })}
              onPillContextMenu={(pill, commit, x, y) => menu.show(x, y, pillMenu(ctx, pill, commit))}
              onMorePills={(pills, commit, x, y) =>
                menu.show(
                  x,
                  y,
                  pills.map((pill) => ({
                    label: pill.name,
                    icon: pill.kind === "tag" ? <TagIcon /> : pill.kind === "stash" ? <StashIcon /> : <BranchIcon />,
                    onSelect: () => menu.show(x, y, pillMenu(ctx, pill, commit)),
                  })),
                )
              }
              onPillFocus={(pill, commit) => highlight.highlightHistory(pill.name, commit.id)}
              onDropRef={(revision, _commit, x, y) => {
                if (revision !== snapshot.headBranch) menu.show(x, y, dropMenu(ctx, revision));
              }}
              onLoadMore={() => repo.load(snapshot.path, "more", snapshot.commits.length + PAGE_SIZE)}
              loadingMore={repo.busy?.kind === "more"}
              laneLabel={laneLabel}
              onLaneHover={hoverLane}
            />
            <ListOverlays
              snapshot={snapshot}
              views={views}
              highlight={highlight}
              run={run}
              hasCommit={(id) => byId.has(id)}
              select={select}
              notLoaded={notLoaded}
              openSettings={props.openSettings}
              locks={lfs.locks?.locks ?? null}
              overlaps={props.overlaps}
              teamOpen={props.teamOpen}
              onCloseTeam={props.onCloseTeam}
              forks={props.forks}
              request={props.request}
              onCloseRequest={props.onCloseRequest}
              onRequestDetails={(details) => requestKey && setRequestLoaded(details ? { key: requestKey, details } : null)}
              onRequestConversation={(conversation, onReplied) => requestKey && setRequestTalk(conversation ? { key: requestKey, conversation, onReplied } : null)}
              requestConversation={requestConversation}
              notify={(text) => props.notify({ text })}
              rewrite={rewrite}
              onShowRewrite={setRewrite}
              onCloseRewrite={() => setRewrite(null)}
              checksOf={checksOf}
              onShowChecks={setChecksOf}
              onCloseChecks={() => setChecksOf(null)}
            />
          </div>
          {detailsPanel.shown && (
            <>
              <ResizeHandle className="panel-handle" {...panelResize("details")} />
              <div
                className={`details-frame${changesShown ? " changes-frame" : ""}${detailsPanel.closing ? " closing" : ""}`}
                style={{ width: panelWidth, ["--panel-width" as string]: `${panelWidth}px` }}
              >
                {detailsPanel.content}
              </div>
            </>
          )}
        </main>
      )}
      {activityOpen && (
        <ActivityPanel
          entries={activityHere}
          folder={snapshot.path}
          onClear={props.activity.clear}
          onClose={() => setActivityOpen(false)}
          history={props.history.entries}
          canUndo={(entry) => undoState(entry, snapshot)}
          onUndo={(entry) => {
            if (!entry.undo) return;
            void act(entry.undo, { confirmed: true }).then((done) => done && props.history.markUndone(snapshot.path, entry.id));
          }}
          onClearHistory={() => props.history.clear(snapshot.path)}
        />
      )}
      <StatusBar
        snapshot={snapshot}
        ahead={counts.ahead}
        behind={counts.behind}
        running={running === null ? null : (runningLabel ?? t("repositoryView.working"))}
        hiddenCount={settings.hiddenCount}
        soloing={settings.soloing}
        onShowAll={settings.showAllBranches}
        onFetch={canFetch && canChange ? () => act({ kind: "fetch" }) : null}
        activityOpen={activityOpen}
        activityFailed={Boolean(lastHere && !lastHere.success)}
        onToggleActivity={() => setActivityOpen(!activityOpen)}
        pulse={pulse?.path === snapshot.path ? pulse : null}
        teamOpen={props.teamOpen}
        onToggleTeam={props.onToggleTeam}
        onReveal={() => revealItemInDir(snapshot.path).catch((e) => repo.setError({ message: String(e) }))}
        pruneHint={settings.pruneHint}
        onPrune={canChange ? () => openDialog({ kind: "prune" }) : null}
        onDismissPruneHint={settings.dismissPruneHint}
        elsewhere={props.overlaps.length > 0 ? { count: props.overlaps.length, assets: props.overlaps.some((overlap) => overlap.unmergeable) } : null}
        onElsewhere={(anchor) => setElsewhereAt(elsewhereAt ? null : anchor)}
        account={
          <>
            <IdentityChip
              control={props.identity.control}
              identities={props.identity.list}
              account={props.account.control}
              onNew={props.identity.onNew}
              onManage={props.identity.onManage}
            />
            {!identitySaysAccount && <RepoAccountChip control={props.account.control} signedIn={props.account.signedIn} onSignInAnother={props.account.onSignInAnother} />}
          </>
        }
      />
      {props.dialog?.kind === "repoSettings" && (
        <RepoSettingsDialog
          name={snapshot.name}
          path={snapshot.path}
          automaticTracker={effectiveTracker(null, snapshot)}
          protectedBranches={settings.protectedBranches}
          setProtectedBranches={settings.setProtectedBranches}
          run={(action) => act(action)}
          identity={props.identity}
          onCleanUpLfs={() => openDialog({ kind: "pruneLfs" })}
          onClose={() => openDialog(null)}
          section={props.dialog.section}
        />
      )}
      {props.viewOpen && (
        <ViewPanel
          anchor={viewButton}
          theme={theme}
          appearance={preferences.appearance}
          setAppearance={preferences.setAppearance}
          columns={preferences.columnOptions}
          setColumns={preferences.setColumnOptions}
          dense={preferences.dense}
          setDense={preferences.setDense}
          daySeparators={preferences.daySeparators}
          setDaySeparators={preferences.setDaySeparators}
          sidebarOpen={sidebarOpen}
          setSidebarOpen={setSidebarOpen}
          onSettings={() => props.openSettings("Appearance")}
          onClose={props.onCloseView}
        />
      )}
      {elsewhereAt && props.overlaps.length > 0 && (
        <ElsewherePanel
          overlaps={props.overlaps}
          anchor={elsewhereAt}
          onClose={() => setElsewhereAt(null)}
          onShowCommit={goTo}
          onShowBranch={showBranch}
        />
      )}
      {tours.active && <TourOverlay tour={tours.active} onClose={tours.finish} onNever={tours.never} />}
      {tours.offer && !tours.active && (
        <TourOffer tour={tours.offer} onStart={() => tours.start(tours.offer!.id)} onLater={tours.dismissOffer} onNever={tours.never} />
      )}
      <RepositoryDialogs dialog={props.dialog} />
      {why && <CheckWhy repoPath={snapshot.path} check={why} openUrl={openInBrowser} notify={(text) => props.notify({ text })} onClose={() => setWhy(null)} />}
    </Contexts>
  );
}

/** What the views inside a repository's ask for: the repository itself, its issue tracker, and showing why a check failed. */
function Contexts({
  repository,
  issueTracker,
  checkWhy,
  graphColours,
  children,
}: {
  repository: OpenRepository;
  issueTracker: ComponentProps<typeof IssueTrackerContext.Provider>["value"];
  /** Null where check logs can't be read in the app (on Forgejo servers, for now). */
  checkWhy: ((check: WhyCheck) => void) | null;
  graphColours: GraphColours;
  children: ReactNode;
}) {
  return (
    <OpenRepositoryContext.Provider value={repository}>
      <IssueTrackerContext.Provider value={issueTracker}>
        <CheckWhyContext.Provider value={checkWhy}>
          <GraphColoursContext.Provider value={graphColours}>{children}</GraphColoursContext.Provider>
        </CheckWhyContext.Provider>
      </IssueTrackerContext.Provider>
    </OpenRepositoryContext.Provider>
  );
}
