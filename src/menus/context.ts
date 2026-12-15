// What the menus need from the app, and helpers they share with the dialogs.
import type { Action, CommitRow, Lock, PullRequest, RebasedUpstream, RepoSnapshot, Rewrite, Stacked, Visibility, Worktree } from "../api";
import type { BranchSync } from "../lib/branchSync";
import type { PullRequestLookup } from "../lib/pullRequests";
import { type RefPill } from "../lib/refs";
import { shortId } from "../lib/format";
import type { SquashPlan } from "../lib/squash";
import type { CompareRequest } from "../app/useComparison";

/** Dialogs the app can show. */
export type OpenDialog =
  | { kind: "reset"; target: CommitRow }
  /** `from`: the branch or tag it starts from, when it was asked for on its label. */
  | { kind: "newBranch"; target: CommitRow; from?: string }
  /**
   * `reason`: why it's asked for, when something stopped for it (a sync, into a rewritten branch).
   * `overwrite`: start with "even if someone else pushed" ticked.
   */
  | { kind: "forcePush"; reason?: string; overwrite?: boolean }
  /** Which of the remote's branches `branch` goes with, now that its own is gone. */
  | { kind: "chooseUpstream"; branch: string }
  /** Go to Commit (Ctrl+G). */
  | { kind: "goToCommit" }
  /** `paths`: the files to start with (all of them when left out). */
  | { kind: "stash"; paths?: string[] }
  | { kind: "rename"; branch: string }
  | { kind: "deleteBranch"; branch: string; commitId: string }
  | { kind: "deleteRemoteBranch"; name: string }
  | { kind: "dropStash"; index: number; id: string; label: string }
  | { kind: "tag"; target: CommitRow }
  /** `restoreId`: what the tag points at (its tag object, when annotated), to undo. */
  | { kind: "deleteTag"; name: string; restoreId: string }
  | { kind: "deleteRemoteTag"; name: string; remote: string }
  /** Give up editing a commit's contents (`summary`: its first line): what changed is lost. */
  | { kind: "stopEditing"; summary: string }
  /** The tags the remote doesn't have yet, to choose which to push. */
  | { kind: "pushTags" }
  | { kind: "pushBranches" }
  /** After a fetch: branches the remote no longer has, with work found nowhere else here. */
  | { kind: "keepRemembered" }
  /**
   * A branch whose remote branch was rebased elsewhere with its commits: take that version
   * (with those it hasn't got on top), and check the branch out after when `checkout`.
   */
  | { kind: "takeUpstream"; found: RebasedUpstream; checkout: boolean }
  | { kind: "clone" }
  /** Clean up local branches that are gone from the remote or merged. */
  | { kind: "prune" }
  /** Put back a branch from a backup. */
  | { kind: "restore" }
  /** A change to the protected, checked-out branch: type its name to go ahead. */
  /** An action that rewrites a protected branch's history (`rewrite` says how): asked about first. */
  | { kind: "protectedAction"; action: Action; branch: string; rewrite: Rewrite }
  /** `commits`: the commits after `onto`, newest first. */
  | { kind: "interactiveRebase"; onto: CommitRow; commits: CommitRow[] }
  /** Release someone else's Git LFS lock. */
  | { kind: "forceUnlock"; lock: Lock }
  /** Clean up the local copies of Git LFS files. */
  | { kind: "pruneLfs" }
  /** HEAD's reflog: get back commits that are on no branch. */
  | { kind: "recover" }
  /** Apply a patch file chosen or dropped on the window. */
  | { kind: "applyPatch"; file: string }
  | { kind: "newWorktree"; branch?: string; start: CommitRow }
  | { kind: "removeWorktree"; worktree: Worktree }
  /** The repository's own settings: protected branches, who commits are made as, Git LFS. */
  | { kind: "repoSettings"; section?: string }
  /** Open a pull request for `branch` (its name on the remote); `url` opens it on the site instead. */
  | { kind: "createPullRequest"; branch: string; local: string | null; url: string | null }
  /** Why a file (absolute, or relative to the repository) is ignored. */
  /** Why a file is ignored: the file, or null to choose one (after an introduction). */
  | { kind: "ignoreReason"; file: string | null }
  /** What makes the repository big, and moving big files into Git LFS. */
  | { kind: "repoSize" }
  | { kind: "projectSetup" }
  /** Shelves: shelve these files (all changes when left out), or open a teammate's. */
  | { kind: "shelves"; paths?: string[] }
  /** Local history: snapshots of uncommitted work (only those of `file`, when given). */
  | { kind: "localHistory"; file?: string }
  /** Release notes for a tag: what went into it since the tag before. */
  | { kind: "releaseNotes"; tag: string }
  /** Split a commit in two; `later`: how many commits come after it on the branch. */
  | { kind: "splitCommit"; commit: CommitRow; later: number }
  /** Start bisecting from `good` (which worked), or one chosen in the dialog, to the checked-out commit. */
  | { kind: "bisect"; good?: CommitRow }
  | null;

/** What the menus need from the app. */
export interface MenuContext {
  snapshot: RepoSnapshot;
  /** False while an action runs, or for a bare repository. */
  canChange: boolean;
  /** Local branch names anywhere in the history. */
  localBranches: Set<string>;
  /** How far each local branch is ahead of and behind the remote branch it tracks, by name. */
  branchSyncs: Map<string, BranchSync>;
  run: (action: Action) => void;
  open: (dialog: OpenDialog) => void;
  /** The open pull requests, to find a branch's. */
  requests: PullRequestLookup | null;
  /** Show a pull request in the app. */
  showRequest: (pr: PullRequest) => void;
  /** Show what changed when a branch was rewritten (rebased, amended, force-pushed). */
  showRewrite: (rewrite: { branch: string; base: string | null }) => void;
  /** Whether the site has checks for a commit (it has a CI dot). */
  hasChecks: (id: string) => boolean;
  /** Show a commit's checks, each run as a graph of its jobs. */
  showChecks: (commit: CommitRow) => void;
  /** Edit a commit's message, in the details panel: `later` commits after it are made again. */
  editMessage: (commit: CommitRow, later: number) => void;
  /** The branch a local branch is built on, when that's another unmerged branch. */
  stackOf: (branch: string) => Stacked | undefined;
  /** Highlight the history of a branch, tag or commit. */
  focus: (name: string, commitId: string) => void;
  /** Highlight everything an author committed. */
  focusAuthor: (name: string, email: string) => void;
  /** Which branches the graph shows. */
  visibility: Visibility;
  /** Hide these refs (full names), or show them again. */
  setHidden: (names: string[], hidden: boolean) => void;
  /** Show only these refs (full names), adding them to what's already soloed. */
  solo: (names: string[]) => void;
  /** Pinned refs in the sidebar (full names). */
  pins: string[];
  togglePin: (name: string) => void;
  /** Protected branch names: they can't be deleted, and rewriting them needs their name typed. */
  protectedBranches: string[];
  toggleProtected: (name: string) => void;
  /** The commits after `commit` on the checked-out branch, newest first, or why they can't be rewritten. */
  rewritable: (commit: CommitRow) => CommitRow[] | string;
  /** Whether selected commits can be squashed into one (which, oldest first), or why not. */
  squashable: (commits: CommitRow[]) => SquashPlan | string;
  /** Squash the selected commits into one: their message is written in the details panel. */
  squash: () => void;
  /** The commit is in the checked-out commit's history (and isn't it). */
  beforeHead: (commit: CommitRow) => boolean;
  openUrl: (url: string) => void;
  /** The repository's working trees, to know which branches are checked out elsewhere. */
  worktrees: Worktree[];
  /** Open a working tree in a tab. */
  openWorktree: (path: string) => void;
  /** Compare two commits or branches, in the details panel. */
  compare: (request: CompareRequest) => void;
  /** Say what was done, like "Copied the commit as a patch". */
  notify: (text: string) => void;
}

/** What to call a commit when comparing: its (first) local branch, or its short id. */
export function commitLabel(commit: CommitRow): string {
  return commit.refs.find((ref) => ref.kind === "branch")?.name ?? shortId(commit.id);
}

/** The checked-out commit as one side of a comparison, if there is one. */
export function headSide(snapshot: RepoSnapshot): { id: string; label: string } | null {
  return snapshot.headCommit ? { id: snapshot.headCommit, label: snapshot.headBranch ?? shortId(snapshot.headCommit) } : null;
}

/** The other working tree that has `branch` checked out, if one does. */
export function worktreeOf(ctx: MenuContext, branch: string): Worktree | undefined {
  return ctx.worktrees.find((worktree) => !worktree.current && worktree.branch === branch);
}

/** The full names of the refs a label stands for: a local branch and its remote copies, a remote branch, or a tag. */
export function pillRefNames(pill: RefPill): string[] {
  if (pill.kind === "tag") return [`refs/tags/${pill.name}`];
  if (pill.kind !== "branch") return [];
  if (!pill.local) return [`refs/remotes/${pill.name}`];
  return [`refs/heads/${pill.name}`, ...pill.remotes.map((remote) => `refs/remotes/${remote}/${pill.name}`)];
}

/** Whether the checked-out branch can be hard reset to `commit`. */
export function canResetTo(snapshot: RepoSnapshot, commit: CommitRow): boolean {
  if (snapshot.bare || commit.kind !== "commit") return false;
  // Resetting to the current commit only makes sense when there are changes to discard.
  return commit.id !== snapshot.headCommit || snapshot.worktree !== null;
}

/** Splits "origin/feature/x" into the remote and the branch, using the known remote names. */
export function splitRemoteBranch(name: string, remotes: string[]): { remote: string; branch: string } {
  const remote =
    remotes.filter((r) => name.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0] ??
    name.slice(0, Math.max(0, name.indexOf("/")));
  return { remote, branch: name.slice(remote.length + 1) };
}

