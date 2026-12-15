import { useEffect, useState } from "react";
import { lfsStorage, type LfsStorage } from "../api";
import { formatBytes } from "../lib/format";
import { ConfirmDialog } from "./ConfirmDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** How much space the repository's Git LFS files take here; null while looking, or without LFS. */
function useLfsStorage(repoPath: string): LfsStorage | null | undefined {
  const [storage, setStorage] = useState<LfsStorage | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    lfsStorage(repoPath)
      .then((found) => live && setStorage(found))
      .catch(() => live && setStorage(null));
    return () => {
      live = false;
    };
  }, [repoPath]);
  return storage;
}

/** For Settings: the space LFS files take, with a button to clean up. */
export function LfsStorageSummary({ repoPath, onCleanUp }: { repoPath: string; onCleanUp: () => void }) {
  const storage = useLfsStorage(repoPath);
  if (storage === undefined) return <span className="settings-hint">{t("lfsCleanup.measuring")}</span>;
  if (storage === null) return <span className="settings-hint">{t("lfsCleanup.notUsedHere")}</span>;
  return (
    <span className="settings-inline">
      <span className="settings-value">{formatBytes(storage.bytes)}</span>
      <Button kind="outline" onClick={onCleanUp} disabled={storage.files === 0}>
        <span className="button-label">{t("lfsCleanup.cleanUp")}</span>
      </Button>
    </span>
  );
}

/** Delete local copies of Git LFS files that aren't needed any more (`git lfs prune`). */
export function PruneLfsDialog({ repoPath, onCancel, onDone }: { repoPath: string; onCancel: () => void; onDone: (message: string) => void }) {
  const storage = useLfsStorage(repoPath);
  return (
    <ConfirmDialog
      repoPath={repoPath}
      title={t("lfsCleanup.cleanUpGitLfsFiles")}
      confirmLabel={t("lfsCleanup.cleanUp2")}
      busyLabel={t("lfsCleanup.cleaningUp")}
      action={{ kind: "pruneLfs" }}
      onCancel={onCancel}
      onDone={onDone}
    >
      <p>
        {tx("lfsCleanup.gitLfsKeepsACopyOf", { value: storage ? (
          <>
            {tx("lfsCleanup.sizeInFilesForThisRepository", { size: <strong>{formatBytes(storage.bytes)}</strong>, files: t("count.file", { count: storage.files }) })}
          </>
        ) : null })}
      </p>
      <p className="dialog-note-line">
        {t("lfsCleanup.theFilesYouHaveCheckedOut")}
      </p>
    </ConfirmDialog>
  );
}
