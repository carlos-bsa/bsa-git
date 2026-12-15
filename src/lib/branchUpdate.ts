// Updating a local branch you're not on from its remote branch, when it only lags behind:
// from its menu, or after every fetch when "Update other branches automatically" is on.
import type { Action } from "../api";
import type { BranchSync } from "./branchSync";
import { t } from "../i18n";

/** The setting: after a fetch, bring the other branches that only lag behind their remote branches up to them. Off unless switched on. */
export const UPDATE_OTHERS_KEY = "fetch.updateOthers";

/** A fetch (or fetch latest) that also updates the other branches, when `on`; any other action as it is. */
export function withUpdateOthers(action: Action, on: boolean): Action {
  if (!on) return action;
  if ((action.kind === "fetch" || action.kind === "fetchLatest") && action.updateOthers === undefined) return { ...action, updateOthers: true };
  return action;
}

/** A menu item that updates a branch: what it says, and what it does (null when it can't, and the detail says why). */
export interface BranchUpdate {
  label: string;
  detail: string;
  action: Action | null;
}

interface Where {
  /** The checked-out branch, to say you stay on it; null when HEAD is detached. */
  head: string | null;
  /** It's checked out in another working tree. */
  elsewhere: boolean;
}

/**
 * What a local branch's menu offers to bring it up to its remote branch without checking it
 * out (`tip`: the commit it's on), or null when there's nothing to bring: it isn't behind, it
 * isn't on a remote, its counts aren't known, or it's the checked-out branch (pull does that).
 * A remote branch rebased with its commits has its own way to take it, so it's left out too.
 */
export function branchUpdate(branch: string, tip: string, sync: BranchSync | undefined, { head, elsewhere }: Where): BranchUpdate | null {
  if (!sync || sync.behind === 0 || sync.rebased || branch === head) return null;
  const from = sync.upstream;
  if (elsewhere) return { label: t("branchUpdate.updateBranchFromFrom", { branch, from }), detail: t("branchUpdate.itsCheckedOutInAnotherWorktree"), action: null };
  if (sync.ahead > 0) return { label: t("branchUpdate.updateBranchItHasCommitsOf", { branch }), detail: t("branchUpdate.checkItOutAndPullTo"), action: null };
  const commits = sync.behindCommits ?? sync.behind;
  return {
    label: t("branchUpdate.updateBranchFromFrom", { branch, from }),
    detail: t("branchUpdate.addsItsNewcommitsValue", { newCommits: t("count.newCommit", { count: commits }), value: head ? t("branchUpdate.youStayOnHead", { head }) : "" }),
    action: { kind: "updateBranch", branch, from, tip },
  };
}

/** The local branches (but the checked-out one) that track `remote`, a remote branch like "origin/main". */
export function branchesTracking(remote: string, syncs: Map<string, BranchSync>, head: string | null): string[] {
  return [...syncs].filter(([name, sync]) => sync.upstream === remote && name !== head).map(([name]) => name);
}
