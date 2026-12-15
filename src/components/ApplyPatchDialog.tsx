import { useEffect, useState } from "react";
import { errorKind, patchInfo, runAction, type PatchInfo } from "../api";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/**
 * Apply a patch file: what's in it (its commits and files) and whether it applies to your
 * files as they are, then as commits (with their authors and messages) or as changes to
 * commit yourself.
 */
export function ApplyPatchDialog({
  repoPath,
  file,
  branch,
  onCancel,
  onDone,
}: {
  repoPath: string;
  file: string;
  branch: string | null;
  onCancel: () => void;
  onDone: (message: string) => void;
}) {
  const [info, setInfo] = useState<PatchInfo | null>(null);
  const [asCommits, setAsCommits] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
  useEffect(() => {
    let current = true;
    patchInfo(repoPath, file)
      .then((found) => {
        if (!current) return;
        setInfo(found);
        setAsCommits(found.commits.length > 0);
      })
      .catch((e) => current && setError(String(e)));
    return () => {
      current = false;
    };
  }, [repoPath, file]);

  const apply = async () => {
    setRunning(true);
    setError(null);
    try {
      onDone(await runAction(repoPath, { kind: "applyPatch", file, asCommits }));
    } catch (e) {
      const message = String(e);
      // Stopped at a conflict: the bar at the top takes over from here.
      if (errorKind(e)?.kind === "conflicts") onDone(message);
      else {
        setError(message);
        setRunning(false);
      }
    }
  };
  const shown = info?.files.slice(0, 8) ?? [];
  return (
    <Dialog
      title={t("applyPatchDialog.applyName", { name })}
      error={error}
      busy={running}
      onCancel={onCancel}
      wide
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={apply} disabled={running || !info}>
            {running ? t("applyPatchDialog.applying") : asCommits && info && info.commits.length > 0 ? t("applyPatchDialog.applyCommits", { commits: t("count.commit", { count: info.commits.length }) }) : t("applyPatchDialog.applyTheChanges")}
          </Button>
        </>
      }
    >
      {!info ? (
        !error && <p className="muted">{t("applyPatchDialog.readingThePatch")}</p>
      ) : (
        <>
          {info.commits.length > 0 ? (
            <ul className="patch-commits">
              {info.commits.map((commit, index) => (
                <li key={index}>
                  <span className="patch-commit-summary">{commit.summary}</span>
                  {commit.author && <span className="muted">{commit.author}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p>{t("applyPatchDialog.changesToFilesWithoutCommitsOf", { files: t("count.file", { count: info.files.length }) })}</p>
          )}
          <ul className="patch-files mono">
            {shown.map((each) => (
              <li key={each.path}>
                <span className="patch-file">{each.path}</span>
                {each.additions !== null && each.deletions !== null ? (
                  <span>
                    <span className="added">+{each.additions}</span> <span className="removed">−{each.deletions}</span>
                  </span>
                ) : (
                  <span className="muted">{t("applyPatchDialog.binary")}</span>
                )}
              </li>
            ))}
            {info.files.length > shown.length && <li className="muted">{t("common.andMorefiles", { moreFiles: t("count.moreFile", { count: info.files.length - shown.length }) })}</li>}
          </ul>
          <p className={`dialog-note-line${info.applies ? "" : " warning"}`}>
            {info.applies
              ? t("applyPatchDialog.itAppliesToYourFilesAs")
              : t("applyPatchDialog.itConflictsWithYourFilesGit")}
          </p>
          {info.commits.length > 0 && (
            <div className="merge-methods" role="radiogroup" aria-label={t("applyPatchDialog.howToApplyIt")}>
              <label className={`merge-method${asCommits ? " selected" : ""}`}>
                <input type="radio" name="apply-as" checked={asCommits} onChange={() => setAsCommits(true)} />
                <span className="merge-method-label">{t("applyPatchDialog.asCommitsOnValue", { value: branch ?? "HEAD" })}</span>
                <span className="merge-method-hint">{t("applyPatchDialog.eachWithItsAuthorAndMessage")}</span>
              </label>
              <label className={`merge-method${!asCommits ? " selected" : ""}`}>
                <input type="radio" name="apply-as" checked={!asCommits} onChange={() => setAsCommits(false)} />
                <span className="merge-method-label">{t("applyPatchDialog.asChangesToCommitYourself")}</span>
                <span className="merge-method-hint">{t("applyPatchDialog.theFilesChangeNothingIsCommitted")}</span>
              </label>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
