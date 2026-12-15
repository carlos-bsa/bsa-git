import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { forgetAvatars, openInApp, setAsideBranches, takeRecoveryNote, WORKTREE_ID, type Action, type PullRequest } from "./api";
import { useOpenApps } from "./lib/apps";
import { useLfsLocks } from "./lib/locks";
import { isPatchFile } from "./lib/patches";
import { labelledRows } from "./lib/refs";
import { usePullRequestNews } from "./app/usePullRequestNews";
import { useSpeedOffer } from "./app/useSpeedOffer";
import { makeLookup, PullRequestsContext, requestNoun, requestNumber, usePullRequests } from "./lib/pullRequests";
import { BisectMarksContext, bisectMarks } from "./lib/bisect";
import { EditingMarksContext, editingMarks } from "./lib/editingMarks";
import { CiStatesContext, useCiStates } from "./lib/ciStates";
import { useUpdates } from "./lib/updates";
import type { OpenDialog } from "./menus";
import { ProfilePictures } from "./components/Avatar";
import { DownloadIcon, WorkspacesIcon } from "./components/Icons";
import { TabBar } from "./components/TabBar";
import { WorkspaceSwitcher, workspaceKeys } from "./components/WorkspaceSwitcher";
import { LinkPreview } from "./components/LinkPreview";
import type { ToastMessage } from "./components/Toast";
import { shortcutLabel } from "./app/appCommand";
import { aboutCommandsFor, appMenus, helpCommandsFor, reopenTabCommand, settingsCommand, startCommands, type MenuBarContext } from "./app/appMenus";
import { AppOverlays } from "./app/AppOverlays";
import { FOCUS_REFRESH_INTERVAL } from "./app/constants";
import { chooseFilesToLock } from "./app/lockPicker";
import { paletteCommands } from "./app/paletteCommands";
import { RepositoryView } from "./app/RepositoryView";
import { StartView } from "./app/StartView";
import { openSignIn, useAccounts } from "./app/useAccounts";
import { useLeftOpen } from "./app/useLeftOpen";
import { useUpdateNotice } from "./app/useUpdateNotice";
import { useViewFade } from "./app/useViewFade";
import { useGitInstall } from "./app/useGitInstall";
import { GitNeededBanner, WslGitNeededBanner } from "./components/GitNeeded";
import { busyTabs, useActions } from "./app/useActions";
import { useBackgroundFetch } from "./app/useBackgroundFetch";
import { useLocalHistory } from "./app/useLocalHistory";
import { useScheduledFetch } from "./app/useScheduledFetch";
import { useForkServers, useForkSync } from "./app/useForkSync";
import { useBranchCounts } from "./app/useBranchCounts";
import { useChangedElsewhere } from "./app/useChangedElsewhere";
import { useSubmodules } from "./app/useSubmodules";
import { tabMenuItems } from "./app/tabMenu";
import { useCommitDetails } from "./app/useCommitDetails";
import { useDraft } from "./app/useDraft";
import { useAutoLock, useFileChecks } from "./app/useFileChecks";
import { useHighlight } from "./app/useHighlight";
import { useKeyboardShortcuts } from "./app/useKeyboardShortcuts";
import { useLfsHealth } from "./app/useLfsHealth";
import { useLockRelease } from "./app/useLockRelease";
import { useContextMenu, useMenuBar } from "./app/useMenus";
import { useNativeMenu } from "./app/useNativeMenu";
import { useOverlays } from "./app/useOverlays";
import { usePlace } from "./app/usePlace";
import { usePreferences } from "./app/usePreferences";
import { useTaskbarProgress } from "./app/useTaskbarProgress";
import { useActionHistory } from "./app/useActionHistory";
import { ThemeContext, useAppearance } from "./app/useAppearance";
import { BranchSyncContext } from "./lib/branchSync";
import { useRepository } from "./app/useRepository";
import { useRepositorySettings } from "./app/useRepositorySettings";
import { useRepoAccount } from "./app/useRepoAccount";
import { useIdentities, useRepoIdentity } from "./app/useIdentities";
import { IDENTITIES_SECTION } from "./app/settingsSections";
import type { IdentityEdit } from "./app/AppOverlays";
import { blankIdentity } from "./lib/identities";
import { useSearch } from "./app/useSearch";
import { useSelection } from "./app/useSelection";
import { useTabs } from "./app/useTabs";
import { useWorkspaces } from "./app/useWorkspaces";
import { useActivityLog, useFolderDrop, useOpenFolder, useRepositoryWatch, useWindowFocus } from "./app/useWindowEvents";
import { useWorktrees } from "./app/useWorktrees";
import { useZoom } from "./app/window";
import { DEFAULT_COLUMNS } from "./components/CommitList";
import { t } from "./i18n";

/**
 * ForgeGIT's window: the tabs, the open repository (or the start screen), and what opens
 * over them. The state lives in hooks (src/app/use*.ts), the screens in components; this
 * connects them.
 */
export default function App() {
  const preferences = usePreferences();
  const { tabs, setTabs, setActiveTab, firstParentOnly } = preferences;
  const updates = useUpdates(preferences.autoUpdate, preferences.betaUpdates);
  const theme = useAppearance(preferences.appearance);
  const overlays = useOverlays();
  const openSettings = (section?: string) => {
    setSettingsSection(section);
    overlays.show("settings");
  };
  const menu = useContextMenu();
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const notify = useCallback((text: string) => setToast({ text }), []);
  // Stable, so the message's timer doesn't start over when the app re-renders.
  const hideToast = useCallback(() => setToast(null), []);
  const showOverlay = overlays.show;
  // When the window was loaded again because WebKit's web content process stopped (macOS),
  // say so once it's back, with the way to the saved problem reports.
  useEffect(() => {
    takeRecoveryNote()
      .then((note) => note && setToast({ text: note, action: { label: t("app.diagnostics"), onClick: () => showOverlay("diagnostics") } }))
      .catch(() => {});
  }, [showOverlay]);
  /** The repository dialog that's open (the clone dialog shows on the start screen too). */
  const [dialog, setDialog] = useState<OpenDialog>(null);
  /** The team activity view, over the commit list. */
  const [teamOpen, setTeamOpen] = useState(false);
  const closeTeam = useCallback(() => setTeamOpen(false), []);
  /** Your forks on GitHub, over the commit list, when they're shown at all (Settings → Forks). */
  const [forksWanted, setForksOpen] = useState(false);
  const forksOpen = forksWanted && preferences.forksShown;
  const closeForks = useCallback(() => setForksOpen(false), []);
  /** The View panel: how the window looks, under the View button at the end of the column headings. */
  const [viewOpen, setViewOpen] = useState(false);
  const closeView = useCallback(() => setViewOpen(false), []);
  const toggleView = useCallback(() => setViewOpen((open) => !open), []);
  /** A pull request shown over the commit list. */
  const [shownRequest, setShownRequest] = useState<PullRequest | null>(null);
  const closeRequest = useCallback(() => setShownRequest(null), []);
  const showRequest = useCallback((pr: PullRequest) => {
    setTeamOpen(false);
    setForksOpen(false);
    setShownRequest(pr);
  }, []);
  // Team activity and your forks take the same place: one opening closes the other.
  const toggleTeam = useCallback(() => {
    setForksOpen(false);
    setTeamOpen((open) => !open);
  }, []);
  const toggleForks = useCallback(() => {
    setTeamOpen(false);
    setShownRequest(null);
    setForksOpen((open) => !open);
  }, []);
  /** The Settings section to open at (like "Diff and merge"), or the first. */
  const [settingsSection, setSettingsSection] = useState<string | undefined>(undefined);

  // The open repository. Opening one starts fresh, back where you were in it.
  // A file's history shown on its own loads only its commits (set from the highlight, below).
  const onlyPaths = useRef<string[]>([]);
  const repo = useRepository({
    setTabs,
    setActiveTab,
    firstParentOnly,
    onlyPaths,
    events: {
      shown: (next, mode) => selection.keep(next, mode),
      opened: (next, place) => {
        details.reset();
        search.clear();
        highlight.clear();
        draft.restore(next.path);
        location.restore(place);
        if (place?.selectedId && next.commits.some((commit) => commit.id === place.selectedId)) selection.setSelectedId(place.selectedId);
      },
      closed: () => {
        selection.clear();
        search.clear();
        highlight.clear();
      },
      notify,
    },
  });
  const { snapshot } = repo;
  const repoPath = snapshot?.path ?? null;
  const selection = useSelection(snapshot?.commits);
  const location = usePlace(snapshot, selection.selectedId);
  const tabbing = useTabs({ tabs, setTabs, snapshot, load: repo.load, close: repo.close, rememberPlace: location.rememberPlace });
  // Named sets of tabs, one open at a time (src/lib/workspaces.ts). Its Fetch all and Pull
  // all act in the open repository the usual way, with `act` (set once it's made, below).
  const actRef = useRef<(action: Action) => Promise<unknown>>(async () => false);
  const workspaces = useWorkspaces({
    tabs,
    setTabs,
    openPath: repoPath,
    load: repo.load,
    close: repo.close,
    rememberPlace: location.rememberPlace,
    act: (action) => actRef.current(action),
    notify: setToast,
  });
  const [workspacesOpen, setWorkspacesOpen] = useState(false);
  // A tab's "Repository Settings…": once that tab's repository is open.
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  useEffect(() => {
    if (settingsFor && snapshot?.path === settingsFor) {
      setSettingsFor(null);
      setDialog({ kind: "repoSettings" });
    }
  }, [settingsFor, snapshot?.path]);
  // Under the tab, joined to it, as the menus of the other things in the tab bar are.
  const tabMenu = (path: string, element: HTMLElement) =>
    menu.under(
      element,
      tabMenuItems({
        path,
        count: tabs.length,
        index: tabs.findIndex((tab) => tab.path === path),
        settings: () => {
          setSettingsFor(path);
          tabbing.switchTab(path);
        },
        reveal: () => revealItemInDir(path).catch((e) => repo.setError({ message: String(e) })),
        close: () => tabbing.closeTab(path),
        closeOthers: () => tabbing.closeOthers(path),
        moveLeft: () => tabbing.nudgeTab(path, -1),
        moveRight: () => tabbing.nudgeTab(path, 1),
        reopen: tabbing.canReopen ? tabbing.reopenTab : null,
        workspaces: workspaces.state.list
          .filter((each) => each.id !== workspaces.state.current)
          .map((each) => ({ name: each.name, onSelect: () => workspaces.moveTabTo(path, each.id) })),
      }),
      240,
      "left",
    );
  const search = useSearch(snapshot?.commits, selection.select, selection.selectedIndex, snapshot?.path ?? null);
  const highlight = useHighlight({
    repoPath,
    commits: snapshot?.commits,
    filtered: Boolean(snapshot?.paths.length),
    byId: selection.byId,
    indexById: selection.indexById,
    selectedIndex: selection.selectedIndex,
    select: selection.select,
    user: snapshot?.user ?? null,
    notify,
    whilePicking: repo.whilePicking,
  });
  onlyPaths.current = highlight.onlyPaths;
  const draft = useDraft(repoPath);
  const details = useCommitDetails(repoPath, snapshot?.commits);
  const settings = useRepositorySettings(snapshot, repo.refresh);
  const counts = useBranchCounts(snapshot, selection.byId);

  // Around the repository: Git LFS, GitHub, other working trees, changed files.
  const lfs = useLfsLocks(repoPath);
  const lfsHealth = useLfsHealth(snapshot);
  const worktrees = useWorktrees(snapshot);
  const overlaps = useChangedElsewhere(snapshot);
  // On another server, its pull requests are looked for too: it may run Forgejo.
  const prs = usePullRequests(repoPath, Boolean(snapshot?.webRemotes.some((remote) => remote.host !== "bitbucket")));
  const marks = useMemo(() => bisectMarks(snapshot?.bisect), [snapshot?.bisect]);
  const editing = useMemo(() => editingMarks(snapshot?.operation?.editing), [snapshot?.operation?.editing]);
  const prLookup = useMemo(() => makeLookup(prs.list, showRequest), [prs.list, showRequest]);
  const localBranches = useMemo(
    () => new Set((snapshot ? labelledRows(snapshot) : []).flatMap((commit) => commit.refs.filter((ref) => ref.kind === "branch").map((ref) => ref.name))),
    [snapshot],
  );
  // Profile pictures turned off: forget the ones kept on this computer.
  const picturesOn = preferences.profilePictures;
  const picturesWereOn = useRef(picturesOn);
  useEffect(() => {
    if (picturesWereOn.current && !picturesOn) forgetAvatars().catch(() => {});
    picturesWereOn.current = picturesOn;
  }, [picturesOn]);
  // A big repository without git's speed-ups: offered once.
  // Who's signed in: for the start screen's chips, the clone dialog's list and Settings.
  const accounts = useAccounts(!snapshot || overlays.open.settings || dialog?.kind === "clone", setToast);
  // The account the repository signs in as, when you have more than one on its site: switching it asks for its pull requests again.
  const repoAccount = useRepoAccount(snapshot?.path ?? null, accounts.known, setToast, () => prs.refresh(true));
  // Your identities, and the one the repository commits as: another may sign in as another account.
  const identities = useIdentities();
  const [identityEdit, setIdentityEdit] = useState<IdentityEdit | null>(null);
  const repoIdentity = useRepoIdentity(snapshot?.path ?? null, identities, setToast, () => {
    repoAccount.refresh();
    prs.refresh(true);
  });
  // A new identity from what the repository commits as now, its account there included.
  const newIdentityHere = () => {
    const repo = repoIdentity.repo;
    const site = repoAccount.account;
    const account = site?.user ? accounts.known.find((one) => one.host.toLowerCase() === site.host.toLowerCase() && one.user.toLowerCase() === site.user!.toLowerCase()) : undefined;
    setIdentityEdit({
      identity: {
        ...blankIdentity(),
        name: repo?.name ?? "",
        email: repo?.email ?? "",
        sshKey: repo?.sshKey ? `${repo.sshKey}.pub` : null,
        accounts: account ? [account] : [],
      },
      isNew: true,
      repoName: snapshot?.name ?? null,
    });
  };
  useSpeedOffer(snapshot, setToast, () => setDialog({ kind: "repoSettings", section: "Speed" }));
  usePullRequestNews({
    repoPath,
    repoName: snapshot?.name ?? "",
    list: prs.list,
    localBranches,
    notices: preferences.requestNotices,
    notify: setToast,
    open: showRequest,
  });
  // Another repository: its own pull requests.
  useEffect(() => setShownRequest(null), [repoPath]);
  const checks = useFileChecks(snapshot, preferences.largeFileMB);

  const history = useActionHistory(snapshot);
  const actions = useActions({
    snapshot,
    record: history.record,
    load: repo.load,
    protectedHead: settings.protectedHead,
    openDialog: setDialog,
    setError: repo.setError,
    notify: setToast,
    blockFocusRefresh: repo.blockFocusRefresh,
    showChanges: () => selection.setSelectedId(WORKTREE_ID),
    after: (action: Action, remote: boolean, outcome) => {
      // Locks change when you lock or unlock, and may have changed on the server; a push
      // can open the way for a pull request, and a fetch can bring new ones.
      if (action.kind === "lockFiles" || action.kind === "unlockFiles") lfs.refresh(true);
      else if (remote) lfs.refresh();
      if (remote) prs.refresh(true);
      if (action.kind === "push" && outcome?.pushedFiles) lockRelease.pushedFiles(outcome.pushedFiles);
      submodules.ran(action);
      // A commit made in place of the one shown (with a new message): shown instead.
      if (outcome?.commit) selection.select(outcome.commit);
      // A fetch you asked for set aside branches the remote no longer has, with work found
      // nowhere else here: asked about now (a background fetch's wait for one you ask for).
      if (outcome && snapshot && ((action.kind === "fetch" && !action.background) || action.kind === "fetchLatest")) {
        const path = snapshot.path;
        setAsideBranches(path)
          .then((found) => {
            if (found.length > 0) setDialog((open) => open ?? { kind: "keepRemembered" });
          })
          .catch(() => {});
      }
    },
  });
  const { act, running } = actions;
  actRef.current = act;
  // The repository on screen's, or another's.
  useTaskbarProgress(actions.progress ?? [...actions.runs.values()].find((run) => run.progress?.visible)?.progress ?? null);
  const lockRelease = useLockRelease({ snapshot, locks: lfs.locks ? lfs.byPath : null, mode: preferences.releaseLocks, act });
  const submodules = useSubmodules({ snapshot, mode: preferences.submoduleUpdates, act });
  useAutoLock({
    enabled: preferences.autoLock,
    repoPath,
    checks,
    locks: lfs.locks ? lfs.byPath : null,
    busy: running !== null,
    lock: (paths) => act({ kind: "lockFiles", paths }),
  });
  const lockFiles = () =>
    repo.whilePicking(async () => {
      if (!repoPath) return;
      const { paths, outside } = await chooseFilesToLock(repoPath);
      if (outside > 0) repo.setError({ message: t("app.onlyFilesInsideThisRepositoryCan") });
      if (paths.length > 0) await act({ kind: "lockFiles", paths });
    });

  // The latest state, for timers and window events that outlive a render.
  const latest = useRef({ snapshot, dialog, running, refresh: repo.refresh });
  latest.current = { snapshot, dialog, running, refresh: repo.refresh };
  const idle = () => !latest.current.dialog && !latest.current.running;
  const refreshAround = () => {
    lfs.refresh();
    prs.refresh();
  };

  // A folder dropped onto the window opens; a patch file is offered to apply. Coming back to
  // the window picks up changes made elsewhere (a commit in the terminal, an edit in the editor).
  const activity = useActivityLog();
  const dropping = useFolderDrop((path) => {
    if (latest.current.dialog) return;
    if (isPatchFile(path) && latest.current.snapshot && !latest.current.snapshot.bare) setDialog({ kind: "applyPatch", file: path });
    else repo.load(path, "open");
  });
  // A folder from Explorer's Open in ForgeGIT, while it's running: it opens in its tab, over
  // any window that was open (it was asked for).
  useOpenFolder((path) => {
    setDialog(null);
    repo.load(path, "open");
  });
  useWindowFocus(() => {
    if (!latest.current.snapshot || !idle() || repo.blockFocusRefresh.current) return;
    if (Date.now() - repo.lastLoad.current < FOCUS_REFRESH_INTERVAL) return;
    latest.current.refresh();
    refreshAround();
  });
  // Changes made outside the app show at once (while nothing of the app's own is running:
  // its own actions reload when they finish).
  useRepositoryWatch(repoPath ?? null, () => {
    if (!latest.current.snapshot || !idle() || repo.blockFocusRefresh.current) return;
    latest.current.refresh();
  });
  // Every workspace's repositories, not just the open one's: their history, the scheduled
  // fetch and background fetches go on while you're in another.
  useLocalHistory({ tabs: workspaces.all, minutes: preferences.historyMinutes, maxMB: preferences.historyMaxMB, days: preferences.historyDays });
  const fetchLatestNow = useScheduledFetch({
    tabs: workspaces.all,
    days: preferences.scheduleDays,
    time: preferences.scheduleTime,
    last: preferences.scheduleLast,
    setLast: preferences.setScheduleLast,
    setRun: preferences.setScheduleRun,
    activePath: snapshot?.path ?? null,
    fetchActive: async () => Boolean(await act({ kind: "fetchLatest" })),
    notify: setToast,
  });
  // Your forks with Auto on, synced by themselves (Settings → Forks), on the servers you sign in to.
  const forkServers = useForkServers();
  useForkSync({
    shown: preferences.forksShown,
    auto: preferences.forksAuto,
    servers: forkServers,
    every: preferences.forksEvery,
    run: preferences.forksRun,
    setRun: preferences.setForksRun,
    notify: setToast,
    onShow: snapshot
      ? () => {
          setTeamOpen(false);
          setShownRequest(null);
          setForksOpen(true);
        }
      : null,
  });
  // A pull request merged or closed on the site moved the remote's branches: fetch now.
  const prLeftOpen = useLeftOpen(repoPath, prs.list);
  // A new version: said once it's ready to install (or if it couldn't be downloaded).
  const showUpdate = useCallback(() => showOverlay("update"), [showOverlay]);
  useUpdateNotice(updates, setToast, showUpdate);
  const tabNews = useBackgroundFetch({
    nudge: prLeftOpen,
    snapshot,
    tabs: workspaces.all,
    enabled: preferences.autoFetch,
    minutes: preferences.fetchMinutes,
    notices: preferences.newCommitNotices,
    isBusy: () => !idle(),
    afterFetch: () => {
      if (idle()) latest.current.refresh();
      refreshAround();
    },
    notify: setToast,
    pull: () => act({ kind: "pull" }),
    show: (id) => selection.select(id),
    // In its workspace, switching to it if that's another.
    switchTab: workspaces.openRepository,
  });
  // The "only this branch" setting changed: reload.
  const firstParentLoaded = snapshot?.firstParent;
  useEffect(() => {
    if (firstParentLoaded !== undefined && firstParentLoaded !== firstParentOnly) latest.current.refresh();
  }, [firstParentOnly, firstParentLoaded]);
  // A file's history shown on its own, another file's, or all of the history again: reload.
  const pathsLoaded = snapshot?.paths.join("\n");
  const pathsWanted = highlight.onlyPaths.join("\n");
  useEffect(() => {
    if (pathsLoaded !== undefined && pathsLoaded !== pathsWanted) latest.current.refresh();
  }, [pathsLoaded, pathsWanted]);
  const zoomBy = useZoom(preferences.zoom, preferences.setZoom);

  // Each recent commit's CI, for the dots in the list.
  // When a pull request's checks change, its commit's dot is asked about again.
  const prChecks = useMemo(() => prs.list.map((pr) => `${pr.remote}/${pr.branch}:${pr.checks}`).join(","), [prs.list]);
  const ciStates = useCiStates(snapshot, prChecks);
  // The editor and terminal "Open in …" uses.
  const openApps = useOpenApps();
  // The menus: in the macOS menu bar, or in the tab bar elsewhere.
  const menuBarContext: MenuBarContext = {
    snapshot,
    running: running !== null,
    head: snapshot?.headCommit ? selection.byId.get(snapshot.headCommit) : undefined,
    preferences,
    hiddenCount: settings.hiddenCount,
    highlightingMine: highlight.highlightingMine,
    teamOpen,
    forksOpen,
    canReopenTab: tabbing.canReopen,
    usesLocks: Boolean(lfs.locks),
    usesLfs: Boolean(checks?.usesLfs),
    lfsPointers: lfsHealth.health?.pointers ?? 0,
    openApps,
    do: {
      open: repo.pick,
      clone: () => setDialog({ kind: "clone" }),
      create: repo.create,
      settings: () => openSettings(),
      palette: () => overlays.show("palette"),
      shortcuts: () => overlays.show("shortcuts"),
      zoom: zoomBy,
      newTab: tabbing.newTab,
      closeTab: tabbing.closeTab,
      reopenTab: tabbing.reopenTab,
      search: search.focus,
      showAllBranches: settings.showAllBranches,
      highlightMine: highlight.highlightMine,
      team: toggleTeam,
      forks: preferences.forksShown ? toggleForks : undefined,
      viewOptions: toggleView,
      resetLayout: () => {
        preferences.setColumnWidths({ refs: null, graph: null });
        preferences.setColumnOptions(DEFAULT_COLUMNS);
        preferences.setSidebarWidth(220);
        preferences.setDetailsWidth(380);
      },
      refresh: repo.refresh,
      act: (action) => act(action),
      dialog: setDialog,
      select: selection.select,
      history: highlight.pickHistory,
      lockFiles,
      reveal: () => repoPath && revealItemInDir(repoPath).catch((e) => repo.setError({ message: String(e) })),
      openIn: (app) => repoPath && openInApp(app.id, repoPath).catch((e) => repo.setError({ message: String(e) })),
      diagnostics: () => overlays.show("diagnostics"),
      tours: () => overlays.show("tours"),
      notices: () => overlays.show("licences"),
      about: () => overlays.show("about"),
    },
  };
  const menus = appMenus(menuBarContext);
  useNativeMenu(menus, { settings: () => openSettings() });
  const menuBar = useMenuBar(menus, menu.setMenu);

  useKeyboardShortcuts({
    togglePalette: () => overlays.toggle("palette"),
    openSettings: () => openSettings(),
    open: repo.pick,
    newTab: tabbing.newTab,
    closeTab: tabbing.closeCurrent,
    reopenTab: tabbing.reopenTab,
    showTab: (index) => tabs[index] && tabbing.switchTab(tabs[index].path),
    showWorkspace: (index) => workspaces.state.list[index] && workspaces.switchWorkspace(workspaces.state.list[index].id),
    cycleTab: tabbing.cycle,
    moveTab: (step) => snapshot && tabbing.nudgeTab(snapshot.path, step),
    refresh: repo.refresh,
    focusSearch: search.focus,
    goToCommit: () => snapshot && setDialog({ kind: "goToCommit" }),
    toggleSidebar: () => preferences.setSidebarOpen((open) => !open),
    toggleActivity: () => preferences.setActivityOpen((open) => !open),
    toggleTeam,
    toggleView: () => snapshot && toggleView(),
    zoom: zoomBy,
    showShortcuts: () => overlays.show("shortcuts"),
    openMenuBar: menuBar.openFirst,
    // Stop highlighting first, then drop a multiple selection, then close the details.
    escape: () => (highlight.focus ? highlight.clear() : selection.clearStep()),
  });

  /** The command palette: everything, with a repository open; otherwise opening one. */
  const workspaceCommands = [
    { id: "workspaces", label: t("app.workspaces"), keywords: t("app.repositoriesOverviewGroupProjectsFetch"), icon: <WorkspacesIcon />, run: () => setWorkspacesOpen(true) },
    ...workspaces.state.list.flatMap((each, index) => {
      if (each.id === workspaces.state.current) return [];
      const keys = workspaceKeys(index);
      return [{ id: `workspace:${each.id}`, label: t("app.switchToEachname", { eachName: each.name }), group: t("app.workspace"), shortcut: keys && shortcutLabel(keys), run: () => workspaces.switchWorkspace(each.id) }];
    }),
  ];
  const commands = () =>
    [...(snapshot
      ? paletteCommands({
          menus,
          snapshot,
          tabs,
          canChange: !snapshot.bare && running === null,
          localBranches: counts.localBranches,
          branchLabel: snapshot.headBranch ?? "HEAD",
          focused: highlight.focus !== null,
          preferences,
          run: (action, options) => act(action, options),
          switchTab: tabbing.switchTab,
          setFocus: highlight.setFocus,
          setHidden: settings.setHidden,
          openSettings: () => openSettings(),
          highlightMine: highlight.highlightMine,
        })
      : [...startCommands(menuBarContext), ...(tabbing.canReopen ? [reopenTabCommand(menuBarContext)] : []), settingsCommand(menuBarContext), ...helpCommandsFor(menuBarContext), ...aboutCommandsFor(menuBarContext)].map((c) => ({
          id: c.id,
          label: c.label,
          keywords: c.keywords,
          icon: c.icon,
          shortcut: c.keys && shortcutLabel(c.keys),
          run: c.run,
        }))),
    ...workspaceCommands,
  ];

  // With more than one workspace, an empty one still shows the switcher to leave it.
  const showTabBar = Boolean(snapshot) || tabs.length > 0 || workspaces.state.list.length > 1 || menuBar.element !== undefined;
  useViewFade(snapshot ? `repository:${snapshot.path}` : "start");
  // Where git is: without it, almost nothing works, so it's said up front.
  const git = useGitInstall(repo.refresh);
  return (
    <ThemeContext.Provider value={theme}>
    <BranchSyncContext.Provider value={counts.aheadBehind}>
    <BisectMarksContext.Provider value={marks}>
    <EditingMarksContext.Provider value={editing}>
    <CiStatesContext.Provider value={ciStates}>
    <ProfilePictures.Provider value={preferences.profilePictures ? repoPath : null}>
      <PullRequestsContext.Provider value={prLookup}>
        <div className="app">
          {showTabBar && (
            <TabBar
              tabs={tabs}
              activePath={repoPath}
              startTab={!snapshot && tabbing.startTab}
              onSelect={tabbing.switchTab}
              onClose={tabbing.closeTab}
              onMove={tabbing.moveTab}
              onCloseStart={tabbing.closeStartTab}
              onNew={tabbing.newTab}
              onContextMenu={tabMenu}
              menuBar={menuBar.element}
              switcher={<WorkspaceSwitcher workspaces={workspaces} tabs={tabs} openPath={repoPath} news={tabNews} open={workspacesOpen} setOpen={setWorkspacesOpen} />}
              extra={
                // Once it's downloaded (or the download failed, to try again).
                updates.available &&
                (updates.ready || updates.error?.step === "download") && (
                  <button
                    className="update-pill"
                    onClick={() => overlays.show("update")}
                    title={
                      updates.ready
                        ? t("app.forgeGitVersionIsReadyRestartTo", { version: updates.available.version })
                        : t("app.forgeGitVersionIsAvailable", { version: updates.available.version })
                    }
                  >
                    <DownloadIcon size={13} />
                    <span className="button-label">{updates.waiting ? t("app.restarting") : updates.ready ? t("app.restartToUpdate") : t("app.update")}</span>
                  </button>
                )
              }
              news={tabNews}
              busy={busyTabs(actions.runs)}
            />
          )}
          {snapshot &&
            git.missing &&
            // Inside WSL, the distribution's own git runs when it has one.
            (snapshot.wsl ? (
              !snapshot.wsl.git && <WslGitNeededBanner install={git} distro={snapshot.wsl.distro} checked={repo.refresh} />
            ) : (
              <GitNeededBanner install={git} />
            ))}
          {snapshot ? (
            <RepositoryView
              snapshot={snapshot}
              repo={repo}
              selection={selection}
              search={search}
              highlight={highlight}
              actions={actions}
              settings={settings}
              preferences={preferences}
              counts={counts}
              lfs={lfs}
              lfsHealth={lfsHealth}
              overlaps={overlaps}
              submodules={submodules}
              lockRelease={lockRelease}
              checks={checks}
              worktrees={worktrees}
              details={details}
              draft={draft}
              activity={activity}
              history={history}
              place={location}
              dialog={dialog}
              openDialog={setDialog}
              menu={menu}
              openTab={tabbing.switchTab}
              closeTab={tabbing.closeTab}
              lockFiles={lockFiles}
              openSettings={openSettings}
              notify={setToast}
              teamOpen={teamOpen}
              onCloseTeam={closeTeam}
              onToggleTeam={toggleTeam}
              account={{
                control: repoAccount,
                signedIn: accounts.signedIn,
                onSignInAnother: () => repoAccount.account && openSignIn(accounts, overlays.show)(repoAccount.account.forge, repoAccount.account.host),
              }}
              identity={{
                control: repoIdentity,
                list: identities.list,
                onNew: newIdentityHere,
                onManage: () => openSettings(IDENTITIES_SECTION),
              }}
              forks={{
                shown: preferences.forksShown,
                open: forksOpen,
                onToggle: toggleForks,
                onClose: closeForks,
                auto: preferences.forksAuto,
                setAuto: preferences.setForksAuto,
                servers: forkServers,
                every: preferences.forksEvery,
                onSignIn: () => overlays.show("signIn"),
              }}
              viewOpen={viewOpen}
              onToggleView={toggleView}
              onCloseView={closeView}
              request={shownRequest}
              onShowRequest={showRequest}
              onCloseRequest={closeRequest}
              onRequestCreated={(pr) => {
                setDialog(null);
                prs.refresh(true);
                const what = requestNoun(pr.forge);
                setToast({ text: t("app.openedWhatRequestnumber", { what, requestNumber: requestNumber(pr) }), action: { label: t("common.show"), onClick: () => showRequest(pr) } });
              }}
            />
          ) : (
            <StartView
              repo={repo}
              tabBar={showTabBar}
              onClone={() => setDialog({ kind: "clone" })}
              accounts={accounts}
              onSignIn={openSignIn(accounts, overlays.show)}
              git={git}
            />
          )}
          <AppOverlays
            overlays={overlays}
            menu={menu}
            commands={commands}
            preferences={preferences}
            onFetchLatestNow={fetchLatestNow}
            updates={updates}
            repoPath={repoPath}
            settingsSection={settingsSection}
            cloning={dialog?.kind === "clone"}
            onCloneCancel={() => setDialog(null)}
            onCloned={(path) => {
              setDialog(null);
              location.rememberPlace();
              repo.load(path, "open");
            }}
            onSignedIn={() => prs.refresh(true)}
            accounts={accounts}
            identities={identities}
            identityEdit={identityEdit}
            onEditIdentity={setIdentityEdit}
            onUseIdentity={(identity) => void repoIdentity.use(identity)}
            toast={toast}
            notify={setToast}
            hideToast={hideToast}
            dropping={dropping}
          />
          {/* With a repository open, its status bar says where a link goes. */}
          {!snapshot && <LinkPreview />}
        </div>
      </PullRequestsContext.Provider>
    </ProfilePictures.Provider>
    </CiStatesContext.Provider>
    </EditingMarksContext.Provider>
    </BisectMarksContext.Provider>
    </BranchSyncContext.Provider>
    </ThemeContext.Provider>
  );
}
