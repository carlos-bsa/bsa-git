// Saying what's wrong with a new file's name, for the warnings before committing.
import type { NameProblem } from "../api";
import { t } from "../i18n";

/** Why `problem.path` will cause trouble, in a few words, like "named like a Windows device (CON)". */
export function describeNameProblem(problem: NameProblem): string {
  // The file's own name, or one of its folders'.
  const own = problem.path.slice(problem.path.lastIndexOf("/") + 1) === problem.detail;
  const which = own ? t("fileNames.itsName") : t("fileNames.itsFolderDetail", { detail: problem.detail });
  switch (problem.problem) {
    case "caseClash":
      return t("fileNames.theSameAsDetailButFor", { detail: problem.detail });
    case "reserved":
      return own ? t("fileNames.aNameWindowsKeepsForDevices") : t("fileNames.valueWindowsKeepsForDevices", { value: t("fileNames.whichIsAName", { which }) });
    case "character":
      return problem.detail === "\\" ? t("fileNames.windowsDoesntAllowABackslash") : t("fileNames.windowsDoesntAllowValueInNames", { value: `“${problem.detail}”` });
    case "trailingDot":
      return t(problem.detail.endsWith(".") ? "fileNames.whichEndsInADot" : "fileNames.whichEndsInASpace", { which });
    case "tooLong":
      return t("fileNames.detailCharactersLong", { detail: problem.detail, folder: "C:\\Users\\you\\Projects" });
  }
}
