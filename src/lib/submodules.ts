import type { Submodule } from "../api";
import { t } from "../i18n";

/** A submodule's folder name, like "editor-kit". */
export function submoduleName(submodule: Submodule): string {
  return submodule.path.split("/").filter(Boolean).pop() ?? submodule.path;
}

/** A word or two about where it is, for the sidebar; null when it's where it should be. */
export function submoduleNote(submodule: Submodule): string | null {
  switch (submodule.state) {
    case "notSetUp":
      return t("submodules.notSetUp");
    case "behind":
    case "different":
      return t("submodules.outOfDate");
    case "ahead":
      return t("submodules.newCommits");
    case "conflicted":
      return "conflicted";
    case "upToDate":
      return submodule.changed ? "changed" : null;
  }
}

/** The whole story, for a tooltip. */
export function submoduleTitle(submodule: Submodule): string {
  const lines = [submodule.path];
  if (submodule.url) lines.push(submodule.url);
  switch (submodule.state) {
    case "notSetUp":
      lines.push(t("submodules.notSetUpYetItsFiles"));
      break;
    case "upToDate":
      lines.push(t("submodules.atTheCommitThisRepositoryRecords"));
      break;
    case "behind":
      lines.push(
        submodule.behind > 0
          ? t("submodules.commitsBehindTheCommitThisRepository", { commits: t("count.commit", { count: submodule.behind }) })
          : t("submodules.notAtTheCommitThisRepository"),
      );
      break;
    case "ahead":
      lines.push(t("submodules.newcommitsInItCommitItHere", { newCommits: t("count.newCommit", { count: submodule.ahead }) }));
      break;
    case "different":
      lines.push(t("submodules.atADifferentCommitFromThe"));
      break;
    case "conflicted":
      lines.push(t("submodules.bothSidesOfTheMergeMoved"));
      break;
  }
  if (submodule.changed) lines.push(t("submodules.itHasUncommittedChangesOfIts"));
  return lines.join("\n");
}

/**
 * Set up, but not where this repository says it should be. Ahead counts only for the
 * submodules in `moved` (left there by a checkout or pull, rather than new work).
 */
export function outOfDate(submodules: Submodule[], moved: ReadonlySet<string> = new Set()): Submodule[] {
  return submodules.filter(
    (submodule) => submodule.state === "behind" || submodule.state === "different" || (submodule.state === "ahead" && moved.has(submodule.path)),
  );
}

/** What the banner says about submodules out of date, or not set up; null when there's nothing to say. */
export function submoduleNotice(submodules: Submodule[], moved: ReadonlySet<string> = new Set()): { text: string; paths: string[]; action: string; update: boolean } | null {
  const late = outOfDate(submodules, moved);
  if (late.length > 0) {
    const names = late.map(submoduleName);
    const [only] = late;
    return {
      text:
        late.length === 1
          ? only.state === "behind"
            ? t("submodules.yourCopyIsOlder", { name: names[0] })
            : only.state === "ahead"
              ? t("submodules.yourCopyIsNewer", { name: names[0] })
              : t("submodules.yourCopyIsntTheVersion", { name: names[0] })
          : t("submodules.yourCopiesOfLatecountSubmodulesNames", { lateCount: late.length, names: names.join(", ") }),
      paths: late.map((submodule) => submodule.path),
      action: t("submodules.updateThem", { count: late.length }),
      update: true,
    };
  }
  const missing = submodules.filter((submodule) => submodule.state === "notSetUp");
  if (missing.length > 0 && missing.length === submodules.length) {
    return {
      text:
        missing.length === 1
          ? t("submodules.theSubmoduleSubmodulenameIsntSetUp", { submoduleName: submoduleName(missing[0]) })
          : t("submodules.thisRepositorysMissingcountSubmodules", { missingCount: missing.length }),
      paths: missing.map((submodule) => submodule.path),
      action: t("submodules.setThemUp", { count: missing.length }),
      update: false,
    };
  }
  return null;
}

/** What a submodule is, and why one gets out of date, for the banner's tooltip. */
export const SUBMODULE_EXPLAINED = t("submodules.whatASubmoduleIs");
