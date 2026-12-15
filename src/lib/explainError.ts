/**
 * git's errors in plain words: what happened, and what can be done about it. git's own
 * message stays available beside it, for whoever wants the details.
 */
import type { ErrorKind } from "../api/invoke";
import { t } from "../i18n";

/** What can be done about an error, when the app can do it. */
export type ErrorFix =
  /** Get the remote branch's commits, then push this one's on top. */
  | "sync"
  /** Replace the remote branch with this one (asks first). */
  | "forcePush"
  /** Replace it even with commits someone else pushed since the last fetch (asks first). */
  | "forcePushAnyway"
  /** Go to the commits someone else pushed. */
  | "showUnseen"
  /** Run the same thing again (the network was down, say). */
  | "retry"
  /** Push the branch, which links it to a remote branch. */
  | "push"
  /** Put the changes in the way aside, do it, and bring them back. */
  | "stash"
  /** Make a branch for the commits (the branch they're on is protected). */
  | "newBranch"
  /** Move the files too big for the host into Git LFS. */
  | "moveToLfs"
  /** The branch's remote branch is gone: go with the likely one instead. */
  | "useUpstream"
  /** The branch's remote branch is gone: choose which of the remote's it goes with. */
  | "chooseUpstream"
  /** The branch's remote branch is gone: push it, which puts it back. */
  | "pushBack"
  /** The folder isn't a repository: make it one, and open it. */
  | "createRepository";

export interface Explained {
  /** What happened, in one line: "Push stopped: origin/main has commits you don't have yet". */
  headline: string;
  /** Why, in a sentence or two. */
  detail?: string;
  /** What can be done, the likeliest first. */
  fixes: ErrorFix[];
}

/** What was going on when it failed, for the words. */
export interface ErrorContext {
  /** The checked-out branch. */
  branch?: string | null;
  /** Its remote branch: "origin/main". */
  upstream?: string | null;
  /** The commits a force push stopped for, once they're known: how many, and whose ("Theo Park"). */
  unseen?: { count: number; by: string | null } | null;
}


/**
 * A failure in plain words, from its kind (the backend says which it is), or null when it
 * isn't one explained here: then its message is shown as it is.
 */
export function explainError(kind: ErrorKind | null, context: ErrorContext = {}): Explained | null {
  if (!kind) return null;
  // The branch a push was refused for, as git named it; else the checked-out one.
  const pushed = kind.kind === "pushRejected" || kind.kind === "staleLease" ? kind.branch : null;
  const branch = pushed ?? context.branch ?? t("explainError.theBranch");
  const remoteBranch = context.upstream ?? (pushed ? t("explainError.theRemotesBranch", { branch }) : t("explainError.theRemoteBranch"));
  const where = "host" in kind ? kind.host : null;

  switch (kind.kind) {
    case "notARepository": {
      const name = kind.path.split(/[\\/]/).filter(Boolean).pop() ?? kind.path;
      return {
        headline: t("explainError.nameIsntAGitRepositoryYet", { name }),
        detail: t("explainError.makeItOneToKeepIts"),
        fixes: ["createRepository"],
      };
    }
    case "pushRejected":
      return {
        headline: t("explainError.pushStoppedRemotebranchHasCommitsYou", { remoteBranch }),
        detail: t("explainError.someonePushedToBranchAfterYou", { branch }),
        fixes: ["sync", "forcePush"],
      };
    case "staleLease": {
      const { unseen } = context;
      return {
        headline: unseen
          ? t("explainError.forcePushStoppedRemotebranchHasValue", { remoteBranch, value: unseen.count === 1 ? t("explainError.aCommit") : t("count.commit", { count: unseen.count }), value2: unseen.by ? t("explainError.byBy", { by: unseen.by }) : "" })
          : t("explainError.forcePushStoppedRemotebranchHasCommits", { remoteBranch }),
        detail: t("explainError.aForcePushStopsForCommits"),
        fixes: ["forcePushAnyway", "showUnseen"],
      };
    }
    case "upstreamGone": {
      const named = context.upstream?.split("/")[0];
      const remote = named ?? t("common.theRemote");
      return {
        headline: t("explainError.remoteHasNoBranchCalledBranch", { remote, branch: kind.branch }),
        detail: t("explainError.yourBranchPullsFromValueWhich", { branch, value: named === undefined ? kind.branch : `${named}/${kind.branch}`, remote }),
        fixes: ["useUpstream", "chooseUpstream", "pushBack"],
      };
    }
    case "notFastForward":
      return {
        headline: t("explainError.pullStoppedBranchAndRemotebranchBoth", { branch, remoteBranch }),
        detail: t("explainError.gitIsSetToOnlyFast"),
        fixes: ["sync"],
      };
    case "tooLarge":
      return {
        headline: t("explainError.valueIsTooBigForValue2", { value: kind.file ?? t("explainError.aFile"), value2: where ?? "GitHub" }),
        detail: t("explainError.githubTakesFilesUpTo100"),
        fixes: ["moveToLfs"],
      };
    case "protected":
      return {
        headline: t("explainError.branchIsProtectedValue", { branch, value: where ? t("explainError.onWhere", { where }) : "" }),
        detail: t("explainError.changesGoIntoBranchThroughA", { branch }),
        fixes: ["newBranch"],
      };
    case "signIn":
      return {
        headline: t("explainError.gitCouldntSignInToValue", { value: where ?? t("common.theRemote") }),
        detail: t("explainError.signInOnceWithGitIn"),
        fixes: ["retry"],
      };
    case "repositoryNotFound":
      return {
        headline: t("explainError.gitCantFindTheRepositoryValue", { value: where ? t("explainError.onWhere", { where }) : "" }),
        detail: t("explainError.itsAddressMayBeWrongSee"),
        fixes: [],
      };
    case "unreachable":
      return {
        headline: t("explainError.couldntReachValue", { value: where ?? t("common.theRemote") }),
        detail: t("explainError.checkYourInternetConnectionAndVpn"),
        fixes: ["retry"],
      };
    case "connectionDropped":
      return {
        headline: t("explainError.theConnectionToValueDroppedPartway", { value: where ?? t("common.theRemote") }),
        detail: t("explainError.bigPushesAndPullsSometimesDo"),
        fixes: ["retry"],
      };
    case "changesInTheWay":
      return kind.untracked
        ? {
            headline: kind.files > 0 ? t("explainError.filesOfYoursAreInThe", { count: kind.files, files: t("count.newFile", { count: kind.files }) }) : t("explainError.newFilesOfYoursAreIn"),
            detail: t("explainError.filesWithTheSameNamesWould"),
            fixes: ["stash"],
          }
        : {
            headline: kind.files > 0 ? t("explainError.yourChangesToFilesAreIn", { files: t("count.file", { count: kind.files }) }) : t("explainError.yourChangesAreInTheWay"),
            detail: t("explainError.doingThisWouldOverwriteThem"),
            fixes: ["stash"],
          };
    case "noUpstream":
      return {
        headline: t("explainError.branchIsntLinkedToARemote", { branch }),
        detail: t("explainError.gitDoesntKnowWhichRemoteBranch"),
        fixes: ["push"],
      };
    case "indexLocked":
      return {
        headline: t("explainError.anotherGitProgramIsBusyIn"),
        detail: t("explainError.waitForItToFinishIf"),
        fixes: ["retry"],
      };
    case "unrelatedHistories":
      return {
        headline: t("explainError.theseTwoHistoriesHaveNoCommit"),
        detail: t("explainError.theyDontComeFromTheSame"),
        fixes: [],
      };
    case "diskFull":
      return {
        headline: t("explainError.theDiskIsFull"),
        detail: t("explainError.makeSomeRoomThenTryAgain"),
        fixes: ["retry"],
      };
    case "noLfs":
      return {
        headline: t("explainError.gitLfsIsntInstalled"),
        detail: t("explainError.thisRepositoryKeepsBigFilesIn"),
        fixes: [],
      };
    default:
      // The rest have a banner or a dialog of their own, or their message says it all.
      return null;
  }
}

/**
 * The line of git's message that says what went wrong, for a headline when it isn't one of
 * the errors explained here: the first "fatal:" or "error:" line without that word, or else
 * the first line. "fatal: bad revision 'x'" → "Bad revision 'x'".
 */
export function gitHeadline(message: string): string {
  const lines = message
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const said = lines.find((line) => /^(?:fatal|error):\s/i.test(line)) ?? lines[0] ?? t("common.somethingWentWrong");
  const plain = said.replace(/^(?:fatal|error):\s+/i, "");
  // git's own words start lower case after "fatal:"; the app's are left as they are.
  return plain === said ? said : plain.charAt(0).toUpperCase() + plain.slice(1);
}

/**
 * Whose commits these are, by their authors: "Theo Park", "Theo Park and Rosa Bell", "Theo
 * Park and 2 others". With `more`, some commits weren't listed, so their authors aren't
 * known: "Theo Park and others".
 */
export function byWhom(authors: string[], more = false): string | null {
  const names = [...new Set(authors)];
  if (names.length === 0) return null;
  if (more) return t("explainError.namesAndOthers", { names: names.slice(0, 2).join(", ") });
  if (names.length === 1) return names[0];
  if (names.length === 2) return t("common.namesAndNames2", { names: names[0], names2: names[1] });
  return t("explainError.namesAndCountOthers", { names: names[0], count: names.length - 1 });
}
