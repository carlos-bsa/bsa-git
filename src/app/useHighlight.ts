import { useCallback, useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { fileHistory, type CommitRow, type Identity } from "../api";
import { ancestors } from "../lib/graph";
import { baseName } from "../lib/paths";
import { stepThrough } from "../lib/search";
import { useStoredState } from "../lib/settings";
import type { Focus } from "./constants";
import { t } from "../i18n";

const sameAuthor = (commit: CommitRow, name: string, email: string) =>
  email ? commit.authorEmail.toLowerCase() === email.toLowerCase() : commit.authorName === name;

interface Options {
  repoPath: string | null;
  commits: CommitRow[] | undefined;
  /** Only the commits that changed a file or folder are loaded (its history on its own). */
  filtered: boolean;
  byId: Map<string, CommitRow>;
  indexById: Map<string, number>;
  selectedIndex: number | undefined;
  select: (id: string) => void;
  /** The repository's git identity, for "Highlight my commits". */
  user: Identity | null;
  notify: (text: string) => void;
  /** Show a file picker, without refreshing on focus while it's open. */
  whilePicking: (work: () => Promise<void>) => Promise<void>;
}

/**
 * Highlighting: a branch's history, an author's commits, or the commits that changed a
 * file or folder stay bright, and everything else fades. A file's or folder's commits can
 * also be shown on their own ("Only these commits", remembered).
 */
export function useHighlight({ repoPath, commits, filtered, byId, indexById, selectedIndex, select, user, notify, whilePicking }: Options) {
  const [focus, setFocus] = useState<Focus | null>(null);
  const [onlyCommits, setOnlyCommits] = useStoredState("history.onlyFileCommits", false);

  /** What to load on its own: the file (under each name it had) or folder whose history is shown. */
  const onlyPaths = useMemo(
    () => (focus?.kind === "path" && onlyCommits ? (focus.folder ? [focus.path] : focus.names) : []),
    [focus, onlyCommits],
  );
  /** The file's or folder's commits are the ones loaded. */
  const showingOnly = focus?.kind === "path" && filtered;

  const focusIds = useMemo(() => {
    if (!focus || !commits) return null;
    if (focus.kind === "history") return ancestors(focus.commitId, byId);
    // On their own, every row is one of them (even past the ones counted).
    if (focus.kind === "path" && showingOnly) return new Set(commits.map((c) => c.id));
    if (focus.kind === "path") return new Set(focus.ids);
    return new Set(commits.filter((c) => c.kind === "commit" && sameAuthor(c, focus.name, focus.email)).map((c) => c.id));
  }, [focus, byId, commits, showingOnly]);

  // The highlighted commit went away (after a reset, say): stop highlighting.
  useEffect(() => {
    if (focus?.kind === "history" && commits && !byId.has(focus.commitId)) setFocus(null);
  }, [focus, commits, byId]);

  const highlightingMine = Boolean(
    focus?.kind === "author" && user && (user.email ? focus.email.toLowerCase() === user.email.toLowerCase() : focus.name === user.name),
  );
  const highlightMine = () =>
    highlightingMine || !user ? setFocus(null) : setFocus({ kind: "author", name: user.name ?? "", email: user.email ?? "" });

  /** Highlight the commits that changed a file or folder ("dir/"), and select the newest loaded one. */
  const showHistory = useCallback(
    async (file: string) => {
      if (!repoPath) return;
      const history = await fileHistory(repoPath, file);
      setFocus({ kind: "path", ...history });
      const newest = history.ids.find((id) => indexById.has(id));
      if (newest) select(newest);
      else if (!history.ids.length) notify(t("useHighlight.noCommitsChangedBasename", { baseName: baseName(history.path) }));
      // On their own, they're loaded next.
      else if (!onlyCommits) notify(t("useHighlight.noneOfTheCommitsThatChanged", { baseName: baseName(history.path) }));
    },
    [repoPath, indexById, select, notify, onlyCommits],
  );

  /** Choose a file or folder, and show its history. */
  const pickHistory = (directory: boolean) =>
    whilePicking(async () => {
      if (!repoPath) return;
      const picked = await open({
        directory,
        multiple: false,
        defaultPath: repoPath,
        title: directory ? t("useHighlight.showTheHistoryOfAFolder") : t("useHighlight.showTheHistoryOfAFile"),
      });
      if (typeof picked === "string") await showHistory(directory ? `${picked}/` : picked);
    });

  /** The loaded commits that changed the file or folder whose history is shown, in list order. */
  const pathMatches = useMemo(() => {
    if (focus?.kind !== "path") return [];
    if (showingOnly) return (commits ?? []).flatMap((c, index) => (c.kind === "commit" ? [index] : []));
    return focus.ids
      .map((id) => indexById.get(id))
      .filter((index): index is number => index !== undefined)
      .sort((a, b) => a - b);
  }, [focus, indexById, showingOnly, commits]);

  const stepHistory = (direction: 1 | -1) => {
    const next = stepThrough(pathMatches, selectedIndex ?? -1, direction);
    if (commits && next !== undefined) select(commits[next].id);
  };

  /** Files in a commit that belong to the history being shown. */
  const isHistoryFile =
    focus?.kind === "path"
      ? (path: string) => (focus.folder ? path === focus.path || path.startsWith(`${focus.path}/`) : focus.names.includes(path))
      : undefined;

  return {
    focus,
    setFocus,
    focusIds,
    clear: useCallback(() => setFocus(null), []),
    highlightHistory: (name: string, commitId: string) => setFocus({ kind: "history", name, commitId }),
    highlightAuthor: (name: string, email: string) => setFocus({ kind: "author", name, email }),
    highlightingMine,
    highlightMine,
    showHistory,
    pickHistory,
    pathMatches,
    stepHistory,
    isHistoryFile,
    onlyCommits,
    setOnlyCommits,
    onlyPaths,
    showingOnly,
  };
}

export type Highlight = ReturnType<typeof useHighlight>;
