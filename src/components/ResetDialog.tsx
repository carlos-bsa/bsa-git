import { useEffect, useMemo, useState } from "react";
import { commitsBetween, runAction, type CommitRow, type RepoSnapshot } from "../api";
import { ancestors, countMissing } from "../lib/graph";
import { shortId } from "../lib/format";
import { labelledRows } from "../lib/refs";
import { Dialog } from "./Dialog";
import { TypeToConfirm } from "./Safety";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  snapshot: RepoSnapshot;
  target: CommitRow;
  /** The checked-out branch, when it's protected: its name must be typed to go ahead. */
  protectedName?: string | null;
  onCancel: () => void;
  /** Called with git's result message once the reset worked. */
  onDone: (message: string) => void;
  /** Throw away every uncommitted change, new files too, to undo later (the action's runner does it). */
  onDiscardAll: () => void;
}

/**
 * Asks for confirmation before `git reset --hard`, saying exactly what will be lost. To the
 * checked-out commit, it only discards uncommitted changes: then new files go too, and it can
 * be undone (except while a merge or rebase is under way, which a reset ends).
 */
export function ResetDialog({ snapshot, target, protectedName, onCancel, onDone, onDiscardAll }: Props) {
  const [typed, setTyped] = useState("");
  const confirmed = !protectedName || typed.trim() === protectedName;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const branch = snapshot.headBranch ?? "HEAD";
  // Resetting to the current commit only throws away uncommitted changes.
  const discardOnly = target.id === snapshot.headCommit;
  // That's discarding them all, new files too, to put back later; not in a merge or a rebase.
  const discardAll = discardOnly && !snapshot.operation;

  // While a file's history is shown on its own, the commits in between aren't loaded: git counts them.
  const filtered = snapshot.paths.length > 0;
  const [counted, setCounted] = useState<number | null>(null);
  useEffect(() => {
    if (!filtered || !snapshot.headCommit || discardOnly) return;
    let live = true;
    commitsBetween(snapshot.path, target.id, snapshot.headCommit)
      .then(({ count }) => live && setCounted(count))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [filtered, snapshot.path, snapshot.headCommit, target.id, discardOnly]);

  const { head, loadedLeaving, lostFiles, untrackedFiles, newFolders } = useMemo(() => {
    const byId = new Map(labelledRows(snapshot).map((commit) => [commit.id, commit]));
    const loadedLeaving = countMissing(ancestors(snapshot.headCommit, byId), ancestors(target.id, byId));
    const changes = [...(snapshot.worktree?.staged ?? []), ...(snapshot.worktree?.unstaged ?? [])];
    const lost = new Set(changes.filter((f) => f.status !== "untracked").map((f) => f.path));
    // A new folder of more than 1,000 files is listed as itself ("exports/"); smaller ones list their files.
    const untracked = changes.filter((f) => f.status === "untracked");
    const newFolders = untracked.filter((f) => f.path.endsWith("/")).length;
    const head = snapshot.headCommit ? byId.get(snapshot.headCommit) : undefined;
    return { head, loadedLeaving, lostFiles: lost.size, untrackedFiles: untracked.length - newFolders, newFolders };
  }, [snapshot, target]);
  // Not known yet: neither said.
  const leaving = !filtered || discardOnly ? loadedLeaving : counted;

  const reset = async () => {
    setRunning(true);
    setError(null);
    try {
      onDone(await runAction(snapshot.path, { kind: "resetHard", id: target.id }));
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };

  return (
    <Dialog
      title={discardOnly ? t("resetDialog.discardAllUncommittedChanges") : t("resetDialog.hardResetBranch", { branch })}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running} autoFocus={!protectedName}>
            {t("common.cancel")}
          </Button>
          <Button kind="danger" onClick={discardAll ? onDiscardAll : reset} disabled={running || !confirmed}>
            {running ? (discardOnly ? t("resetDialog.discarding") : t("resetDialog.resetting")) : discardOnly ? t("resetDialog.discardChanges") : t("resetDialog.resetBranch", { branch })}
          </Button>
        </>
      }
    >
      {discardAll ? (
        <p>{t("resetDialog.yourFilesWillBeChangedBack")}</p>
      ) : discardOnly ? (
        <p>{t("resetDialog.yourFilesWillBeChangedBack2")}</p>
      ) : (
      <p>
        {head && head.id !== target.id
          ? tx("resetDialog.branchWillPointToTargetInstead", { branch: <strong>{branch}</strong>, target: <CommitRef commit={target} />, head: <CommitRef commit={head} /> })
          : tx("resetDialog.branchWillPointToTarget", { branch: <strong>{branch}</strong>, target: <CommitRef commit={target} /> })}
      </p>
      )}
      <ul className="dialog-consequences">
        {leaving !== null && leaving > 0 && (
          <li>
            {tx("resetDialog.commitsWillNoLongerBeOn", { commits: t("count.commit", { count: leaving }), branch, code: <code>git reflog</code> })}
          </li>
        )}
        {discardAll ? (
          <>
            {lostFiles > 0 && <li className="danger">{t("resetDialog.changesToFilesWillBeDiscarded", { files: t("count.file", { count: lostFiles }) })}</li>}
            {untrackedFiles + newFolders > 0 && (
              <li className="danger">
                {t("resetDialog.filterWillBeDeletedValue", { filter: untrackedFiles > 0 && newFolders > 0 ? t("common.namesAndNames2", { names: t("count.newFile", { count: untrackedFiles }), names2: t("count.newFolder", { count: newFolders }) }) : untrackedFiles > 0 ? t("count.newFile", { count: untrackedFiles }) : t("count.newFolder", { count: newFolders }), value: newFolders > 0 ? t("resetDialog.withEverythingInThem", { count: newFolders }) : "" })}
              </li>
            )}
            <li>{t("resetDialog.youCanPutThemBackWith")}</li>
          </>
        ) : (
          <>
            {lostFiles > 0 && (
              <li className="danger">
                {t("resetDialog.uncommittedChangesToFilesWillBe", { files: t("count.file", { count: lostFiles }) })}
              </li>
            )}
            {untrackedFiles + newFolders > 0 && <li>{t("resetDialog.newFilesAreKept")}</li>}
            {leaving === 0 && lostFiles === 0 && <li>{t("resetDialog.noCommitsOrUncommittedChangesWill")}</li>}
          </>
        )}
      </ul>
      {protectedName && <TypeToConfirm name={protectedName} value={typed} onChange={setTyped} />}
    </Dialog>
  );
}

export function CommitRef({ commit }: { commit: CommitRow }) {
  return (
    <span className="commit-ref" title={commit.summary}>
      <code>{shortId(commit.id)}</code> {commit.summary}
    </span>
  );
}
