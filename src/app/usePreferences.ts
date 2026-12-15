import { useMemo } from "react";
import type { Tab } from "../components/TabBar";
import { DEFAULT_COLUMNS, type ColumnOptions, type ColumnWidths } from "../components/CommitList";
import type { Appearance } from "../lib/appearance";
import type { ScheduleDays, ScheduledRun } from "../lib/schedule";
import { fullForkKey, type ForkRun, type ForkSyncEvery } from "../lib/forks";
import type { TourId } from "../lib/tours";
import { useStoredState } from "../lib/settings";
import { UPDATE_OTHERS_KEY } from "../lib/branchUpdate";
import { APPEARANCE_KEY } from "./useAppearance";
import { SKIP_INTRO_KEY } from "../components/IgnoreReasonDialog";
import type { DetailsTab } from "../components/CommitDetails";

/** How wide the details panel is at first: its Changes tab, every file's changes, is wider. */
export const DETAILS_WIDTH = 380;
export const CHANGES_WIDTH = 600;

/** How new commits found by a background fetch are announced. */
export type NewCommitNotices = "off" | "app" | "system";

/** Everything remembered between launches: layout, view options and settings. */
export function usePreferences() {
  const [tabs, setTabs] = useStoredState<Tab[]>("tabs.list", []);
  const [, setActiveTab] = useStoredState<string | null>("tabs.active", null);
  const [sidebarOpen, setSidebarOpen] = useStoredState("sidebar.open", true);
  const [sidebarWidth, setSidebarWidth] = useStoredState("sidebar.width", 220);
  const [detailsWidth, setDetailsWidth] = useStoredState("details.width", DETAILS_WIDTH);
  /** A commit's details, or every file's changes, in the details panel: the Changes tab is wider. */
  const [detailsTab, setDetailsTab] = useStoredState<DetailsTab>("details.tab", "details");
  const [changesWidth, setChangesWidth] = useStoredState("details.changesWidth", CHANGES_WIDTH);
  const [columnWidths, setColumnWidths] = useStoredState<ColumnWidths>("columns", { refs: null, graph: null });
  const [columnOptions, setColumnOptions] = useStoredState<ColumnOptions>("columns.shown", DEFAULT_COLUMNS);
  const [daySeparators, setDaySeparators] = useStoredState("list.daySeparators", true);
  /** Pull requests' numbers beside the icon for their checks, on the commit list's labels. */
  const [prNumbers, setPrNumbers] = useStoredState("list.prNumbers", false);
  /** The sidebar's sections that are switched off (see SIDEBAR_SECTIONS); the Sidebar reads the same key. */
  const [hiddenSections, setHiddenSections] = useStoredState<string[]>("sidebar.hiddenSections", []);
  const [dense, setDense] = useStoredState("rows.compact", false);
  const [zoom, setZoom] = useStoredState("zoom", 1);
  const [autoFetch, setAutoFetch] = useStoredState("fetch.auto", true);
  const [reopenTabs, setReopenTabs] = useStoredState("reopenLast", true);
  const [firstParentOnly, setFirstParentOnly] = useStoredState("history.firstParent", false);
  const [profilePictures, setProfilePictures] = useStoredState("avatars.pictures", true);
  const [previews, setPreviews] = useStoredState("previews", true);
  const [activityOpen, setActivityOpen] = useStoredState("activity.open", false);
  const [fetchMinutes, setFetchMinutes] = useStoredState("fetch.minutes", 5);
  /** After every fetch, bring the branches you're not on up to their remote branches, when they only lag behind. */
  const [updateOthers, setUpdateOthers] = useStoredState(UPDATE_OTHERS_KEY, false);
  /** New commits found by a background fetch: not mentioned, a message in the window, or a system notification too. */
  const [newCommitNotices, setNewCommitNotices] = useStoredState<NewCommitNotices>("notify.newCommits", "app");
  /** News of your pull requests (reviews, comments, checks, merges): the same choices. */
  const [requestNotices, setRequestNotices] = useStoredState<NewCommitNotices>("notify.pullRequests", "app");
  const [autoUpdate, setAutoUpdate] = useStoredState("updates.auto", true);
  // Betas: a version of what's coming, from each change merged into develop.
  const [betaUpdates, setBetaUpdates] = useStoredState("updates.beta", false);
  /** Warn about files at least this big (in MB) that aren't in Git LFS. */
  const [largeFileMB, setLargeFileMB] = useStoredState("files.largeMB", 10);
  /** Lock lockable files as soon as you change them. */
  const [autoLock, setAutoLock] = useStoredState("locks.auto", false);
  /** After pushing: ask to release the locks on the pushed files, release them, or keep them. */
  const [releaseLocks, setReleaseLocks] = useStoredState<ReleaseLocks>("locks.release", "ask");
  const [submoduleUpdates, setSubmoduleUpdates] = useStoredState<SubmoduleUpdates>("submodules.update", "ask");
  /** Guided tours: never offered (Help → Tours still has them), offered or taken already, finished, and Getting started waiting for someone new's first repository. */
  const [toursOff, setToursOff] = useStoredState("tours.off", false);
  const [skipIgnoreIntro, setSkipIgnoreIntro] = useStoredState(SKIP_INTRO_KEY, false);
  const [toursSeen, setToursSeen] = useStoredState<TourId[]>("tours.seen", []);
  const [toursDone, setToursDone] = useStoredState<TourId[]>("tours.done", []);
  const [toursFirst, setToursFirst] = useStoredState("tours.first", false);
  /** Simple mode: Get latest, your changes and Submit, and the team, without the graph. */
  const [simpleMode, setSimpleMode] = useStoredState("view.simple", false);
  /** Local history: a snapshot of uncommitted work this often (minutes, 0 for never), of files up to so big (MB), kept so many days. */
  const [historyMinutes, setHistoryMinutes] = useStoredState("history.minutes", 10);
  const [historyMaxMB, setHistoryMaxMB] = useStoredState("history.maxMB", 50);
  const [historyDays, setHistoryDays] = useStoredState("history.days", 7);
  /** Fetch latest on a schedule: on which days, at what time, the last run started (its key) and how the last one went. */
  const [scheduleDays, setScheduleDays] = useStoredState<ScheduleDays>("schedule.days", "off");
  const [scheduleTime, setScheduleTime] = useStoredState("schedule.time", "07:00");
  const [scheduleLast, setScheduleLast] = useStoredState<string | null>("schedule.last", null);
  const [scheduleRun, setScheduleRun] = useStoredState<ScheduledRun | null>("schedule.run", null);
  /** Your forks: whether the Forks screen and its button show, which forks sync by themselves (as "server/owner/name"), how often, and how the last time went. */
  const [forksShown, setForksShown] = useStoredState("forks.shown", false);
  const [forksAutoKept, setForksAuto] = useStoredState<string[]>("forks.auto", []);
  // Kept from before forks on other servers: GitHub's, by name alone.
  const forksAuto = useMemo(() => forksAutoKept.map(fullForkKey), [forksAutoKept]);
  const [forksEvery, setForksEvery] = useStoredState<ForkSyncEvery>("forks.every", "hour");
  const [forksRun, setForksRun] = useStoredState<ForkRun | null>("forks.run", null);
  /** Light or dark, the accent colour, the graph's and the diffs' colours (filled in by normalizeAppearance). */
  const [appearance, setAppearance] = useStoredState<Partial<Appearance>>(APPEARANCE_KEY, {});
  return {
    tabs, setTabs, setActiveTab,
    sidebarOpen, setSidebarOpen, sidebarWidth, setSidebarWidth, detailsWidth, setDetailsWidth,
    detailsTab, setDetailsTab, changesWidth, setChangesWidth,
    columnWidths, setColumnWidths, columnOptions, setColumnOptions, daySeparators, setDaySeparators, prNumbers, setPrNumbers,
    hiddenSections, setHiddenSections,
    dense, setDense, zoom, setZoom, autoFetch, setAutoFetch, reopenTabs, setReopenTabs,
    firstParentOnly, setFirstParentOnly, profilePictures, setProfilePictures, previews, setPreviews,
    activityOpen, setActivityOpen, fetchMinutes, setFetchMinutes, updateOthers, setUpdateOthers, newCommitNotices, setNewCommitNotices, requestNotices, setRequestNotices,
    autoUpdate, setAutoUpdate, betaUpdates, setBetaUpdates, largeFileMB, setLargeFileMB, autoLock, setAutoLock, releaseLocks, setReleaseLocks,
    submoduleUpdates, setSubmoduleUpdates, appearance, setAppearance,
    simpleMode, setSimpleMode,
    toursOff, setToursOff, skipIgnoreIntro, setSkipIgnoreIntro, toursSeen, setToursSeen, toursDone, setToursDone, toursFirst, setToursFirst,
    historyMinutes, setHistoryMinutes, historyMaxMB, setHistoryMaxMB, historyDays, setHistoryDays,
    scheduleDays, setScheduleDays, scheduleTime, setScheduleTime, scheduleLast, setScheduleLast, scheduleRun, setScheduleRun,
    forksShown, setForksShown, forksAuto, setForksAuto, forksEvery, setForksEvery, forksRun, setForksRun,
  };
}

export type Preferences = ReturnType<typeof usePreferences>;

/** What to do with your locks on files you've just pushed. */
export type ReleaseLocks = "ask" | "always" | "never";
/** After a checkout or pull leaves submodules behind: offer to update them, update them, or say nothing. */
export type SubmoduleUpdates = "ask" | "always" | "never";
