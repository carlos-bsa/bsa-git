import { useEffect, useState } from "react";
import { branchBackups, runAction, type Backup, type BackupEvent } from "../api";
import { relativeTime, shortId } from "../lib/format";
import { Dialog } from "./Dialog";
import { CloseIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  onCancel: () => void;
  onRestore: (backup: Backup) => void;
}

const EVENTS: Record<BackupEvent, string> = {
  deleted: t("common.deleted"),
  deletedFromRemote: t("restoreDialog.deletedFromTheRemote"),
  forcePushed: t("restoreDialog.replacedByAForcePush"),
  reset: t("common.reset"),
  rebased: t("restoreDialog.rebased"),
};

/** What restoring a backup will do, in a few words. */
function outcome(backup: Backup): string {
  const leaf = backup.remote ? backup.name.slice(backup.name.indexOf("/") + 1) : backup.name;
  if (backup.event === "forcePushed") return t("restoreDialog.createsTheLocalBranchLeafBefore", { leaf });
  if (backup.remote) {
    return backup.current === null ? t("restoreDialog.pushesItBackToSplit", { split: backup.name.split("/")[0] }) : t("restoreDialog.createsTheLocalBranchLeafRestored", { leaf });
  }
  if (backup.current === null) return t("restoreDialog.recreatesBackupname", { backupName: backup.name });
  if (backup.current === backup.id) return t("restoreDialog.backupnameIsAlreadyThereAsIt", { backupName: backup.name });
  return t("restoreDialog.backupnameHasMovedOnSoThis", { backupName: backup.name, backupName2: backup.name });
}

/**
 * Where branches were before ForgeGIT deleted, reset, rebased or force-pushed them, for
 * the last 30 days. Restoring never overwrites anything.
 */
export function RestoreDialog({ repoPath, onCancel, onRestore }: Props) {
  const [backups, setBackups] = useState<Backup[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    branchBackups(repoPath)
      .then(setBackups)
      .catch((e) => setError(String(e)));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoPath]);
  const remove = async (backup: Backup) => {
    try {
      await runAction(repoPath, { kind: "removeBackup", reference: backup.reference });
      await load();
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <Dialog
      title={t("restoreDialog.restoreABranch")}
      wide
      error={error}
      onCancel={onCancel}
      buttons={
        <Button kind="secondary" onClick={onCancel}>
          {t("common.close")}
        </Button>
      }
    >
      <p className="hint">
        {t("restoreDialog.wheneverForgeGitDeletesResetsRebases")}
      </p>
      {backups === null ? (
        !error && <p className="hint">{t("common.looking")}</p>
      ) : backups.length === 0 ? (
        <p className="hint">{t("restoreDialog.nothingToRestoreYet")}</p>
      ) : (
        <ul className="restore-list">
          {backups.map((backup) => (
            <li key={backup.reference} className="restore-row">
              <div className="restore-main">
                <div className="restore-top">
                  <span className="restore-name">{backup.name}</span>
                  <span className={`restore-event ${backup.event}`}>{EVENTS[backup.event] ?? backup.event}</span>
                  <span className="restore-when">{relativeTime(backup.time)}</span>
                </div>
                <div className="restore-commit">
                  <span className="mono">{shortId(backup.id)}</span> {backup.summary}
                </div>
                <div className="restore-outcome">{outcome(backup)}</div>
              </div>
              <Button
                kind="outline"
                onClick={() => onRestore(backup)}
                disabled={!backup.remote && backup.current === backup.id}
              >
                <span className="button-label">{t("common.restore")}</span>
              </Button>
              <Button kind="icon" className="restore-remove" onClick={() => remove(backup)} title={t("restoreDialog.forgetThisBackup")} aria-label={t("restoreDialog.forgetThisBackup")}>
                <CloseIcon size={12} />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
