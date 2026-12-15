import type { Action, CommitRow, RepoSnapshot, Submodule, Worktree } from "../api";
import type { DetailsAction } from "../components/CommitDetails";
import type { ColumnOptions } from "../components/CommitList";
import type { MenuItem } from "../components/ContextMenu";
import { BranchIcon, BroomIcon, ColumnsIcon, CopyIcon, DownloadIcon, FolderIcon, PlusIcon, PushIcon, ResetIcon, SyncIcon, StashIcon, SubmoduleIcon, TagIcon, TrashIcon } from "../components/Icons";
import { copyText } from "../lib/clipboard";
import { isMac } from "../lib/platform";
import { stashIndexOf } from "../lib/refs";
import { canResetTo, type OpenDialog } from "../menus";
import { t } from "../i18n";

/** The menu next to Push. */
export function pushMenuItems(push: () => void, sync: () => void, openDialog: (dialog: OpenDialog) => void): MenuItem[] {
  return [
    { label: t("common.push"), icon: <PushIcon />, onSelect: push },
    { label: t("listMenus.syncPullThenPush"), icon: <SyncIcon />, onSelect: sync },
    { label: t("listMenus.pushTags"), detail: t("listMenus.chooseWhichTagsToSend"), icon: <TagIcon />, onSelect: () => openDialog({ kind: "pushTags" }) },
    { label: t("listMenus.pushBranches"), detail: t("listMenus.sendSeveralBranchesAtOnce"), icon: <BranchIcon />, onSelect: () => openDialog({ kind: "pushBranches" }) },
    { label: t("listMenus.forcePush"), icon: <PushIcon />, danger: true, separated: true, onSelect: () => openDialog({ kind: "forcePush" }) },
  ];
}

/** Right-click on the column headings: where the branch labels go, which columns, and how dates are shown. */
export function columnMenuItems(
  options: ColumnOptions,
  setOptions: (options: ColumnOptions) => void,
  daySeparators: boolean,
  setDaySeparators: (on: boolean) => void,
): MenuItem[] {
  const toggle = (key: "author" | "date" | "sha") => setOptions({ ...options, [key]: !options[key] });
  const besideMessage = options.labels === "message";
  return [
    // Where the branch and tag labels go (also in the View panel).
    { label: t("listMenus.branchLabelsInAColumn"), checked: !besideMessage, onSelect: () => setOptions({ ...options, labels: "column" }) },
    { label: t("listMenus.branchLabelsBesideTheMessage"), checked: besideMessage, onSelect: () => setOptions({ ...options, labels: "message" }) },
    { label: t("common.author"), icon: <ColumnsIcon />, checked: options.author, onSelect: () => toggle("author"), separated: true },
    { label: t("common.date"), icon: <ColumnsIcon />, checked: options.date, onSelect: () => toggle("date") },
    { label: "SHA", icon: <ColumnsIcon />, checked: options.sha, onSelect: () => toggle("sha") },
    {
      label: t("listMenus.relativeDates3HoursAgo"),
      separated: true,
      checked: options.dateFormat === "relative",
      disabled: !options.date,
      onSelect: () => setOptions({ ...options, dateFormat: "relative" }),
    },
    {
      label: t("listMenus.exactDatesAndTimes"),
      checked: options.dateFormat === "exact",
      disabled: !options.date,
      onSelect: () => setOptions({ ...options, dateFormat: "exact" }),
    },
    {
      label: t("listMenus.whenItWasWrittenAuthorDate"),
      separated: true,
      checked: options.dateKind === "authored",
      disabled: !options.date,
      onSelect: () => setOptions({ ...options, dateKind: "authored" }),
    },
    {
      label: t("listMenus.whenItWasCommittedCommitDate"),
      checked: options.dateKind === "committed",
      disabled: !options.date,
      onSelect: () => setOptions({ ...options, dateKind: "committed" }),
    },
    { label: t("common.daySeparators"), separated: true, checked: daySeparators, onSelect: () => setDaySeparators(!daySeparators) },
    { label: t("listMenus.checksOnCommitsCi"), checked: options.checks !== false, onSelect: () => setOptions({ ...options, checks: options.checks === false }) },
  ];
}

/** The buttons under a commit's (or stash's) details. */
export function detailsActionsFor(
  commit: CommitRow,
  snapshot: RepoSnapshot,
  canChange: boolean,
  run: (action: Action) => void,
  openDialog: (dialog: OpenDialog) => void,
): DetailsAction[] {
  if (commit.kind === "stash") {
    const index = stashIndexOf(commit);
    if (index === null || !canChange) return [];
    return [
      { label: t("listMenus.apply"), icon: <StashIcon size={14} />, onClick: () => run({ kind: "stashApply", index, id: commit.id }) },
      { label: t("listMenus.pop"), icon: <StashIcon size={14} />, onClick: () => run({ kind: "stashPop", index, id: commit.id }) },
      {
        label: t("listMenus.drop"),
        icon: <TrashIcon size={14} />,
        danger: true,
        onClick: () => openDialog({ kind: "dropStash", index, id: commit.id, label: `stash@{${index}}` }),
      },
    ];
  }
  if (!canChange || !canResetTo(snapshot, commit)) return [];
  return [
    {
      label: t("listMenus.hardResetValueToThisCommit", { value: snapshot.headBranch ?? "HEAD" }),
      icon: <ResetIcon size={14} />,
      danger: true,
      onClick: () => openDialog({ kind: "reset", target: commit }),
    },
  ];
}

/** What the menu of a working tree in the sidebar needs. */
export interface WorktreeMenuContext {
  canChange: boolean;
  open: (path: string) => void;
  reveal: (path: string) => void;
  remove: (worktree: Worktree) => void;
  /** Forget the working trees whose folders are gone. */
  prune: () => void;
}

/** A working tree in the sidebar: open it, show its folder, or remove it. */
export function worktreeMenuItems(worktree: Worktree, ctx: WorktreeMenuContext): MenuItem[] {
  if (worktree.prunable) {
    return [{ label: t("listMenus.forgetWorktreesWhoseFoldersAreGone"), icon: <BroomIcon />, disabled: !ctx.canChange, onSelect: ctx.prune }];
  }
  return [
    { label: worktree.current ? t("listMenus.thisWorktreeIsOpen") : t("common.open"), icon: <FolderIcon />, disabled: worktree.current, onSelect: () => ctx.open(worktree.path) },
    { label: isMac ? t("common.showInFinder") : t("common.showInExplorer"), icon: <FolderIcon />, onSelect: () => ctx.reveal(worktree.path) },
    { label: t("common.copyPath"), icon: <CopyIcon />, onSelect: () => copyText(worktree.path) },
    {
      label: worktree.main ? t("listMenus.theMainWorktreeStays") : worktree.current ? t("listMenus.removeOpenAnotherOneFirst") : t("listMenus.removeWorktree"),
      icon: <TrashIcon />,
      danger: true,
      separated: true,
      disabled: !ctx.canChange || worktree.main || worktree.current || worktree.locked,
      onSelect: () => ctx.remove(worktree),
    },
  ];
}

/** What the submodule menu needs from the app. */
export interface SubmoduleMenuContext {
  canChange: boolean;
  /** Open it in a tab. */
  open: (submodule: Submodule) => void;
  update: (paths: string[]) => void;
  /** Stage it: record the commit it's at. */
  stage: (path: string) => void;
  reveal: (submodule: Submodule) => void;
}

/** A submodule in the sidebar: open it, bring it to the commit recorded for it, or record where it is. */
export function submoduleMenuItems(submodule: Submodule, ctx: SubmoduleMenuContext): MenuItem[] {
  const items: MenuItem[] = [];
  const { state } = submodule;
  if (state === "notSetUp") {
    items.push({ label: t("listMenus.setItUpCloneItHere"), icon: <DownloadIcon />, disabled: !ctx.canChange, onSelect: () => ctx.update([submodule.path]) });
  } else {
    items.push({ label: t("listMenus.openInANewTab"), icon: <SubmoduleIcon />, onSelect: () => ctx.open(submodule) });
    if (state === "behind" || state === "different" || state === "ahead") {
      items.push({
        label: t("listMenus.updateItToTheRecordedCommit"),
        icon: <DownloadIcon />,
        separated: true,
        disabled: !ctx.canChange || submodule.changed,
        onSelect: () => ctx.update([submodule.path]),
      });
    }
    if (state === "ahead" || state === "different" || state === "conflicted") {
      items.push({
        label: t("listMenus.stageItToRecordTheCommit"),
        icon: <PlusIcon />,
        separated: state === "conflicted",
        disabled: !ctx.canChange,
        onSelect: () => ctx.stage(submodule.path),
      });
    }
    items.push({ label: isMac ? t("common.showInFinder") : t("common.showInExplorer"), icon: <FolderIcon />, separated: true, onSelect: () => ctx.reveal(submodule) });
  }
  items.push({ label: t("common.copyPath"), icon: <CopyIcon />, separated: state === "notSetUp", onSelect: () => copyText(submodule.path) });
  if (submodule.url) items.push({ label: t("listMenus.copyItsAddress"), icon: <CopyIcon />, onSelect: () => copyText(submodule.url!) });
  return items;
}
