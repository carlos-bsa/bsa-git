import { t } from "../i18n";
// Guided tours: short walks through the app that point at the real thing, one topic at a
// time. Getting started runs the first time someone new opens a repository; the others are
// offered once, when you first reach their features, and Help → Tours has them all.

export type TourId = "start" | "team" | "lfs" | "safety" | "simple";

/** What a stop needs on screen first. */
export type TourPrep = "sidebar";

export interface TourStop {
  /** What it points at (a `data-tour` name), or null for a stop about something not on screen. */
  target: string | null;
  title: string;
  text: string;
  /** Skipped when its target isn't there (otherwise it's shown in the middle). */
  optional?: boolean;
  prepare?: TourPrep;
}

export interface Tour {
  id: TourId;
  title: string;
  /** What it covers, for Help → Tours and its offer. */
  summary: string;
  stops: TourStop[];
}

export const TOURS: Tour[] = [
  {
    id: "start",
    title: t("tours.gettingStarted"),
    summary: t("tours.theGraphYourChangesAndSending"),
    stops: [
      {
        target: "graph",
        title: t("tours.theGraph"),
        text: t("tours.everyBranchAndCommitNewestAt"),
      },
      {
        target: "current-branch",
        optional: true,
        title: t("tours.yourBranch"),
        text: t("tours.theBranchYoureOnGlowsDouble"),
      },
      {
        target: "changes",
        optional: true,
        title: t("tours.yourChanges"),
        text: t("tours.filesYouveChangedButNotCommitted"),
      },
      {
        target: "remote",
        title: t("tours.fetchPullAndPush"),
        text: t("tours.fetchChecksWhatTheTeamHas"),
      },
      {
        target: "section-branches",
        optional: true,
        prepare: "sidebar",
        title: t("tours.branchesAndMore"),
        text: t("tours.yourBranchesTheRemotesTagsStashes"),
      },
      {
        target: null,
        title: t("tours.everythingFromTheKeyboard"),
        text: t("tours.ctrlKKOnAMac"),
      },
    ],
  },
  {
    id: "team",
    title: t("tours.workingWithATeam"),
    summary: t("tours.whosWorkingOnWhatLocksAnd"),
    stops: [
      {
        target: "team",
        title: t("common.teamActivity"),
        text: t("tours.whosBeenWorkingOnWhatLately"),
      },
      {
        target: "section-locks",
        optional: true,
        prepare: "sidebar",
        title: t("common.lockedFiles"),
        text: t("tours.filesSomeonesWorkingOnSoNobody"),
      },
      {
        target: "elsewhere",
        optional: true,
        title: t("tours.alsoChangedElsewhere"),
        text: t("tours.filesYoureChangingThatSomeoneChanged"),
      },
      {
        target: "menu-repository",
        title: t("common.shelves"),
        text: t("tours.repositoryShelvesSharesUnfinishedWork"),
      },
      {
        target: null,
        title: t("tours.fetchLatestOvernight"),
        text: t("tours.settingsFetchingFetchLatestCanFetch"),
      },
    ],
  },
  {
    id: "lfs",
    title: t("tours.bigFilesAndGitLfs"),
    summary: t("tours.artAudioAndVideoWithoutSlowing"),
    stops: [
      {
        target: "lfs-bar",
        optional: true,
        title: t("tours.filesNotDownloadedYet"),
        text: t("tours.filesStoredWithGitLfsThat"),
      },
      {
        target: "changes",
        optional: true,
        title: t("tours.bigFilesAreFlagged"),
        text: t("tours.bigFilesThatArentStoredWith"),
      },
      {
        target: "menu-repository",
        title: t("tours.checkTheProjectsSetup"),
        text: t("tours.repositoryToolsCheckProjectSetupLooks"),
      },
      {
        target: "menu-repository",
        title: t("tours.whatMakesItBig"),
        text: t("tours.repositoryToolsWhatMakesItBig"),
      },
      {
        target: null,
        title: t("tours.roomOnTheDisk"),
        text: t("tours.beforeDownloadingGitLfsFilesForgeGit"),
      },
    ],
  },
  {
    id: "safety",
    title: t("tours.safetyNets"),
    summary: t("tours.undoYourActionsAndGettingLost"),
    stops: [
      {
        target: null,
        title: t("common.undo"),
        text: t("tours.afterMostThingsYouDoThe"),
      },
      {
        target: "activity",
        title: t("tours.yourActions"),
        text: t("tours.activityYourActionsListsWhatYou"),
      },
      {
        target: "menu-repository",
        title: t("common.localHistory"),
        text: t("tours.yourUncommittedWorkIsKeptEvery"),
      },
      {
        target: "menu-repository",
        title: t("tours.branchesAreBackedUp"),
        text: t("tours.branchesForgeGitDeletesRewritesOrForce"),
      },
    ],
  },
  {
    id: "simple",
    title: t("tours.simpleMode"),
    summary: t("tours.getLatestSubmitYourChangesAnd"),
    stops: [
      {
        target: "simple-changes",
        title: t("tours.myChanges"),
        text: t("tours.tickTheFilesToSendSay"),
      },
      {
        target: "simple-latest",
        title: t("tours.getLatest"),
        text: t("tours.howManyUpdatesTheTeamHas"),
      },
      {
        target: "simple-team",
        title: t("tours.theTeam"),
        text: t("tours.whosWorkingOnWhichLockedFiles"),
      },
      {
        target: "simple-header",
        title: t("tours.shelvesHistoryAndTheFullView"),
        text: t("tours.shareUnfinishedWorkOnAShelf"),
      },
    ],
  },
];

export const tourById = (id: TourId): Tour => TOURS.find((tour) => tour.id === id) ?? TOURS[0];

/** The stops to show: optional ones only when what they point at is there. */
export function shownStops(tour: Tour, present: (target: string) => boolean): TourStop[] {
  return tour.stops.filter((stop) => !stop.optional || (stop.target !== null && present(stop.target)));
}

/** What's known about the open repository, to offer the tours that fit. */
export interface TourFacts {
  /** In Simple mode (its own tour), or the full view. */
  simple: boolean;
  /** How many people committed lately. */
  people: number;
  /** Whether it uses Git LFS, or its locks. */
  usesLfs: boolean;
  /** How many things you've done here. */
  actions: number;
}

/**
 * The tour to offer now: the first that fits and hasn't been offered or taken. Getting
 * started first; in Simple mode, only its own.
 */
export function tourToOffer(facts: TourFacts, seen: TourId[]): TourId | null {
  const fits: [TourId, boolean][] = facts.simple
    ? [["simple", true]]
    : [
        ["start", true],
        ["team", facts.people >= 2],
        ["lfs", facts.usesLfs],
        ["safety", facts.actions >= 1],
      ];
  return fits.find(([id, fit]) => fit && !seen.includes(id))?.[0] ?? null;
}
