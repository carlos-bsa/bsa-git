import type { Action, DiffSource, FileChange, FileChecks, InstalledApp, Lock, RepoSnapshot } from "../api";
import type { MenuItem } from "../components/ContextMenu";
import {
  CodeIcon,
  BlameIcon,
  CheckIcon,
  CloudIcon,
  CopyIcon,
  DiffIcon,
  ExternalLinkIcon,
  FileHistoryIcon,
  HistoryIcon,
  FolderIcon,
  IgnoreIcon,
  LockIcon,
  MergeIcon,
  ShelfIcon,
  StashIcon,
  TrashIcon,
  UnlockIcon,
} from "../components/Icons";
import { conflictSides, lfsPattern } from "../components/WorktreeDetails";
import { copyText } from "../lib/clipboard";
import { baseName, folderOf } from "../lib/paths";
import { isMac } from "../lib/platform";
import type { OpenDialog } from "../menus";
import { t } from "../i18n";

/** What the file menus need from the app. */
export interface FileMenuContext {
  snapshot: RepoSnapshot;
  /** False while an action runs, or for a bare repository. */
  canChange: boolean;
  run: (action: Action) => void;
  openDialog: (dialog: OpenDialog) => void;
  showHistory: (path: string) => void;
  /** Git LFS locks by path, or null when the repository doesn't use locking. */
  locks: Map<string, Lock> | null;
  checks: FileChecks | null;
  /** Show a file in Finder or Explorer. */
  reveal: (path: string) => void;
  /** The editor to open files in, if one is installed, and opening one in it. */
  editor: InstalledApp | null;
  openInEditor: (path: string) => void;
  /** Show a file's changes in the diff view. */
  showChanges: (file: FileChange, source: DiffSource) => void;
  /** Show who changed each line of a file, at the commit `source` is from (or as it is now). */
  showBlame: (path: string, source: DiffSource) => void;
}

/** Lock, unlock or force-unlock a file. */
function lockItems(ctx: FileMenuContext, path: string, lock: Lock | undefined, separated: boolean): MenuItem[] {
  const { canChange, run, openDialog } = ctx;
  if (!lock) {
    return [{ label: t("fileMenus.lockFile"), icon: <LockIcon />, separated, disabled: !canChange, onSelect: () => run({ kind: "lockFiles", paths: [path] }) }];
  }
  if (lock.mine) {
    return [
      {
        label: t("fileMenus.unlockFile"),
        icon: <UnlockIcon />,
        separated,
        disabled: !canChange,
        onSelect: () => run({ kind: "unlockFiles", locks: [{ id: lock.id, path: lock.path }] }),
      },
    ];
  }
  return [
    { label: t("fileMenus.lockedByValue", { value: lock.owner || t("common.someoneElse") }), icon: <LockIcon />, separated, disabled: true, onSelect: () => {} },
    { label: t("fileMenus.forceUnlock"), icon: <UnlockIcon />, danger: true, disabled: !canChange, onSelect: () => openDialog({ kind: "forceUnlock", lock }) },
  ];
}

/** Right-click on a file in a commit (a "commit" source) or in your changes (staged or unstaged). */
export function fileMenuItems(ctx: FileMenuContext, file: FileChange, source: DiffSource): MenuItem[] {
  const { snapshot, canChange, run, openDialog, showHistory, locks, checks, reveal } = ctx;
  const where = source.kind === "commit" || source.kind === "range" ? "commit" : "worktree";
  const folder = file.path.endsWith("/");
  const path = file.path.replace(/\/+$/, "");
  const dir = folderOf(path);
  const items: MenuItem[] = [];
  const conflicted = where === "worktree" && file.status === "conflicted";
  if (!folder) {
    items.push(
      { label: t("fileMenus.showChanges"), icon: <DiffIcon />, onSelect: () => ctx.showChanges(file, source) },
      conflicted
        ? { label: t("fileMenus.openInMergeTool"), icon: <ExternalLinkIcon />, disabled: !canChange, onSelect: () => run({ kind: "openInMergeTool", path }) }
        : { label: t("fileMenus.openInDiffTool"), icon: <ExternalLinkIcon />, disabled: file.status === "untracked", onSelect: () => run({ kind: "openInDiffTool", source, path }) },
    );
    // Blame needs the file to be there (and, in your changes, to be known to git).
    if (file.status !== "deleted" && file.status !== "untracked") {
      items.push({ label: t("fileMenus.whoChangedEachLine"), icon: <BlameIcon />, onSelect: () => ctx.showBlame(path, source) });
    }
  }
  if (conflicted) {
    const sides = conflictSides(snapshot);
    items.push(
      {
        label: t("fileMenus.keepMineMine", { mine: sides.mine }),
        icon: <CheckIcon />,
        separated: items.length > 0,
        disabled: !canChange,
        onSelect: () => run({ kind: "resolveConflicts", paths: [path], keep: "mine" }),
      },
      { label: t("fileMenus.takeTheirsTheirs", { theirs: sides.theirs }), icon: <MergeIcon />, disabled: !canChange, onSelect: () => run({ kind: "resolveConflicts", paths: [path], keep: "theirs" }) },
    );
  }
  items.push({
    label: folder ? t("fileMenus.showThisFoldersHistory") : t("fileMenus.showThisFilesHistory"),
    icon: <FileHistoryIcon />,
    separated: items.length > 0,
    onSelect: () => showHistory(folder ? `${path}/` : path),
  });
  if (dir) items.push({ label: t("fileMenus.showTheHistoryOfDir", { dir }), icon: <FolderIcon />, onSelect: () => showHistory(`${dir}/`) });
  if (locks && !folder) items.push(...lockItems(ctx, path, locks.get(path), true));
  if (where === "worktree" && file.status !== "conflicted") {
    const paths = file.oldPath ? [file.oldPath, path] : [path];
    const big = checks?.large.some((large) => large.path === file.path);
    if (big) {
      const pattern = lfsPattern(file.path);
      const staged = snapshot.worktree?.staged.some((other) => other.path === file.path);
      items.push({
        label: t("fileMenus.trackPatternWithGitLfs", { pattern }),
        icon: <CloudIcon />,
        separated: true,
        disabled: !canChange,
        onSelect: () => run({ kind: "trackWithLfs", patterns: [pattern], paths: staged ? [file.path] : [] }),
      });
    }
    if (file.status === "untracked") {
      const name = baseName(path);
      const pattern = lfsPattern(path);
      items.push({
        label: folder ? t("fileMenus.ignoreTheFolderName", { name }) : t("fileMenus.ignoreName", { name }),
        icon: <IgnoreIcon />,
        separated: !big,
        disabled: !canChange,
        onSelect: () => run({ kind: "ignorePaths", patterns: [folder ? `/${path}/` : `/${path}`] }),
      });
      if (!folder && pattern !== path) {
        items.push({ label: t("fileMenus.ignoreAllPatternFiles", { pattern }), icon: <IgnoreIcon />, disabled: !canChange, onSelect: () => run({ kind: "ignorePaths", patterns: [pattern] }) });
      }
      if (dir) {
        items.push({ label: t("fileMenus.ignoreTheFolderDir", { dir }), icon: <IgnoreIcon />, disabled: !canChange, onSelect: () => run({ kind: "ignorePaths", patterns: [`/${dir}/`] }) });
      }
    }
    items.push(
      {
        label: folder ? t("fileMenus.stashThisFolder") : t("fileMenus.stashThisFile"),
        icon: <StashIcon />,
        separated: true,
        disabled: !canChange,
        onSelect: () => openDialog({ kind: "stash", paths }),
      },
      ...(folder
        ? []
        : [{ label: t("fileMenus.localHistoryOfThisFile"), icon: <HistoryIcon />, onSelect: () => openDialog({ kind: "localHistory", file: file.path }) }]),
      {
        label: folder ? t("fileMenus.shelveThisFolderForTheTeam") : t("fileMenus.shelveThisFileForTheTeam"),
        icon: <ShelfIcon />,
        disabled: !canChange,
        onSelect: () => openDialog({ kind: "shelves", paths }),
      },
      {
        label: folder ? t("fileMenus.deleteThisFolder") : file.status === "untracked" ? t("fileMenus.deleteThisFile") : t("fileMenus.discardChanges"),
        icon: <TrashIcon />,
        danger: true,
        disabled: !canChange,
        onSelect: () => run({ kind: "discardFiles", paths }),
      },
    );
  }
  items.push({ label: t("common.copyPath"), icon: <CopyIcon />, separated: true, onSelect: () => copyText(path) });
  if (where === "worktree" && file.status !== "deleted") {
    items.push({ label: isMac ? t("common.showInFinder") : t("common.showInExplorer"), icon: <FolderIcon />, onSelect: () => reveal(path) });
    if (ctx.editor) items.push({ label: t("fileMenus.openInName", { name: ctx.editor.name }), icon: <CodeIcon />, onSelect: () => ctx.openInEditor(path) });
  }
  return items;
}

/** A locked file in the sidebar. */
export function lockMenuItems(ctx: FileMenuContext, lock: Lock): MenuItem[] {
  return [
    { label: t("fileMenus.showThisFilesHistory"), icon: <FileHistoryIcon />, onSelect: () => ctx.showHistory(lock.path) },
    ...lockItems(ctx, lock.path, lock, true),
    { label: t("common.copyPath"), icon: <CopyIcon />, separated: true, onSelect: () => copyText(lock.path) },
    { label: isMac ? t("common.showInFinder") : t("common.showInExplorer"), icon: <FolderIcon />, onSelect: () => ctx.reveal(lock.path) },
  ];
}
