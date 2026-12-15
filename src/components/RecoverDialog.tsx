import { useEffect, useMemo, useState } from "react";
import { reflog, type ReflogEntry } from "../api";
import { relativeTime, shortId } from "../lib/format";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  /** Whether a commit is in the loaded history (reachable from a branch, remote branch or tag). */
  isLoaded: (id: string) => boolean;
  /** The history wasn't loaded completely, so "on no branch" is a guess for old commits. */
  truncated: boolean;
  onCancel: () => void;
  onShow: (id: string) => void;
  onCreateBranch: (entry: ReflogEntry) => void;
}

/** "reset: moving to HEAD~2" → ["Reset", "moving to HEAD~2"]. */
export function describeReflog(message: string): { action: string; detail: string } {
  const colon = message.indexOf(": ");
  const kind = colon > 0 ? message.slice(0, colon) : message;
  const detail = colon > 0 ? message.slice(colon + 2) : "";
  const names: Record<string, string> = {
    commit: t("common.commit"),
    "commit (amend)": t("recoverDialog.amend"),
    "commit (initial)": t("recoverDialog.firstCommit"),
    "commit (merge)": t("recoverDialog.mergeCommit"),
    checkout: t("recoverDialog.checkout"),
    reset: t("common.reset"),
    merge: t("common.merge"),
    pull: t("common.pull"),
    "pull --rebase": t("recoverDialog.pullRebase"),
    "cherry-pick": "Cherry-pick",
    revert: t("recoverDialog.revert"),
    clone: t("recoverDialog.clone"),
  };
  const action = names[kind] ?? (kind.startsWith("rebase") ? t("recoverDialog.rebase") : kind[0]?.toUpperCase() + kind.slice(1));
  return { action, detail };
}

/**
 * HEAD's reflog: everything that moved HEAD, newest first. Commits that are on no branch
 * any more (after a reset, a rebase, a deleted branch, …) can be given a branch again.
 */
export function RecoverDialog({ repoPath, isLoaded, truncated, onCancel, onShow, onCreateBranch }: Props) {
  const [entries, setEntries] = useState<ReflogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyLost, setOnlyLost] = useState(false);
  useEffect(() => {
    reflog(repoPath, 400)
      .then(setEntries)
      .catch((e) => setError(String(e)));
  }, [repoPath]);

  // Each commit once, at its most recent entry.
  const rows = useMemo(() => {
    const seen = new Set<string>();
    return (entries ?? []).filter((entry) => {
      if (seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    });
  }, [entries]);
  const lostCount = rows.filter((entry) => !isLoaded(entry.id)).length;
  const shown = onlyLost ? rows.filter((entry) => !isLoaded(entry.id)) : rows;

  return (
    <Dialog
      title={t("recoverDialog.recoverCommits")}
      wide
      error={error}
      onCancel={onCancel}
      buttons={
        <>
          <label className="checkbox small dialog-note">
            <input type="checkbox" checked={onlyLost} onChange={(event) => setOnlyLost(event.target.checked)} />
            {t("recoverDialog.onlyCommitsOnNoBranchLostcount", { lostCount })}
          </label>
          <Button kind="secondary" onClick={onCancel}>
            {t("common.close")}
          </Button>
        </>
      }
    >
      <p className="hint">
        {t("recoverDialog.everythingThatMovedHeadHereCommits", { value: truncated && t("recoverDialog.onlyTheLoadedHistoryIsChecked") })}
      </p>
      {entries === null ? (
        !error && <p className="hint">{t("recoverDialog.reading")}</p>
      ) : shown.length === 0 ? (
        <p className="hint">{onlyLost ? t("recoverDialog.everyCommitHereIsOnA") : t("recoverDialog.nothingRecordedYet")}</p>
      ) : (
        <ul className="recover-list">
          {shown.map((entry) => {
            const loaded = isLoaded(entry.id);
            const { action, detail } = describeReflog(entry.message);
            return (
              <li key={`${entry.id}:${entry.time}`} className={`recover-row${loaded ? "" : " lost"}`}>
                <div className="recover-main">
                  <div className="recover-top">
                    <span className="recover-action">{action}</span>
                    {/* A commit's entry repeats its summary, which is shown below. */}
                    {detail !== entry.summary && (
                      <span className="recover-detail" title={entry.message}>
                        {detail}
                      </span>
                    )}
                    <span className="recover-when">{relativeTime(entry.time)}</span>
                  </div>
                  <div className="recover-commit">
                    <span className="mono">{shortId(entry.id)}</span> {entry.summary}
                    {!loaded && <span className="recover-lost">{t("recoverDialog.onNoBranch")}</span>}
                  </div>
                </div>
                {loaded ? (
                  <Button kind="outline" onClick={() => onShow(entry.id)}>
                    <span className="button-label">{t("common.show")}</span>
                  </Button>
                ) : (
                  <Button kind="outline" onClick={() => onCreateBranch(entry)}>
                    <span className="button-label">{t("recoverDialog.createBranch")}</span>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
