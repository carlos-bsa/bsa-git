// Unity's .meta files: saying what's wrong, and which of the staged files are being
// committed without their .meta.
import type { FileChange, MetaProblem } from "../api";
import { t, type MessageKey } from "../i18n";

/** The phrase for what's wrong, with the file's name as {name}. */
export function metaPhrase(problem: MetaWarning["problem"]): MessageKey {
  switch (problem) {
    case "missing":
      return "unityMeta.nameHasNoMetaYet";
    case "orphan":
      return "unityMeta.nameIsAMetaWhoseFileIsGone";
    case "leftBehind":
      return "unityMeta.nameIsDeletedButItsMetaIsnt";
    case "notStaged":
      return "unityMeta.nameIsStagedWithoutItsMeta";
  }
}

/** What's wrong, in a few words, like "Gone.png is deleted, but its .meta isn't: delete that too". */
export function describeMeta(problem: MetaWarning): string {
  return t(metaPhrase(problem.problem), { name: problem.path.slice(problem.path.lastIndexOf("/") + 1) });
}

/** A problem, or a staged asset whose .meta is changed but not staged ("notStaged"). */
export type MetaWarning = MetaProblem | { path: string; problem: "notStaged" };

/**
 * What committing the staged files would get wrong: their own .meta problems (a file, or a
 * folder with staged files in it), and new assets staged while their new .meta isn't.
 */
export function stagedMetaWarnings(problems: MetaProblem[], staged: FileChange[], unstaged: FileChange[]): MetaWarning[] {
  const stagedPaths = new Set(staged.map((file) => file.path));
  const isStaged = (path: string) => stagedPaths.has(path) || staged.some((file) => file.path.startsWith(`${path}/`));
  const own = problems.filter((problem) => isStaged(problem.path));
  const waiting = new Set(unstaged.filter((file) => file.status === "added" || file.status === "untracked").map((file) => file.path));
  const notStaged: MetaWarning[] = staged
    .filter((file) => (file.status === "added" || file.status === "renamed") && !file.path.endsWith(".meta") && waiting.has(`${file.path}.meta`))
    .map((file) => ({ path: file.path, problem: "notStaged" }));
  return [...own, ...notStaged];
}
