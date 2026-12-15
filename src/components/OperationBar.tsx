import type { Operation } from "../api";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  operation: Operation;
  branch: string;
  /** Files that still have conflicts. */
  conflicts: number;
  /** What the two sides are called, like "main" and "feat/x". */
  sides: { mine: string; theirs: string };
  busy: boolean;
  onContinue: () => void;
  onSkip: () => void;
  onAbort: () => void;
  onShowFiles: () => void;
  /** Take one side's version of every conflicted file. */
  onKeepAll: (keep: "mine" | "theirs") => void;
}

const NAMES = { merge: t("operationBar.merge"), rebase: t("operationBar.rebase"), cherryPick: t("operationBar.cherryPick"), revert: t("operationBar.revert"), applyPatches: t("operationBar.patches"), other: t("operationBar.operation") };
const IN_PROGRESS = { rebase: t("operationBar.rebaseInProgressOn"), cherryPick: t("operationBar.cherryPickInProgressOn"), revert: t("operationBar.revertInProgressOn") };

/** Shown while a merge, rebase, cherry-pick or revert waits for conflicts to be resolved. */
export function OperationBar({ operation, branch, conflicts, sides, busy, onContinue, onSkip, onAbort, onShowFiles, onKeepAll }: Props) {
  const name = NAMES[operation.kind];
  // Stopped for a commit's contents to be edited: it's saved from the commit box.
  if (operation.editing) {
    return (
      <div className="operation-bar editing" role="status">
        <span className="operation-text">
          {tx("operationBar.partChangeItsFilesThenSave", { part: <span className="operation-title">
            {tx("operationBar.editingACommitOfBranch", { branch: <strong>{branch}</strong> })}
          </span> })}
        </span>
        <span className="operation-buttons">
          <button className="danger-outline-button" onClick={onAbort} disabled={busy} title={t("operationBar.putTheCommitBackAsIt")}>
            <span className="button-label">{t("operationBar.stopEditing")}</span>
          </button>
        </span>
      </div>
    );
  }
  if (operation.kind === "other") {
    return (
      <div className="operation-bar" role="status">
        <span>{t("operationBar.aGitOperationIsInProgress")}</span>
      </div>
    );
  }
  return (
    <div className="operation-bar" role="status">
      <span className="operation-text">
        <span className="operation-title">
          {operation.kind === "merge" ? t("operationBar.mergingInto") : operation.kind === "applyPatches" ? t("operationBar.applyingPatchesOn") : IN_PROGRESS[operation.kind]}{" "}
          <strong>{branch}</strong>.
        </span>{" "}
        {conflicts > 0 ? (
          <>
            <Button kind="link" onClick={onShowFiles}>
              {t("operationBar.filesWithConflicts", { files: t("count.file", { count: conflicts }) })}
            </Button>
            {t(operation.kind === "merge" ? "operationBar.pickAVersionOfEachThenCommit" : "operationBar.pickAVersionOfEachThenContinue")}
          </>
        ) : (
          <>{t(operation.kind === "merge" ? "operationBar.noConflictsLeftCommitWhenYoure" : "operationBar.noConflictsLeftContinueWhenYoure")}</>
        )}
      </span>
      <span className="operation-buttons">
        {conflicts > 0 ? (
          <>
            <Button kind="secondary" onClick={() => onKeepAll("mine")} disabled={busy} title={t("operationBar.keepMineSVersionOfEvery", { mine: sides.mine })}>
              {t("operationBar.keepAllMine")}
            </Button>
            <Button kind="secondary" onClick={() => onKeepAll("theirs")} disabled={busy} title={t("operationBar.takeTheirsSVersionOfEvery", { theirs: sides.theirs })}>
              {t("operationBar.takeAllTheirs")}
            </Button>
          </>
        ) : (
          <Button kind="primary" onClick={onContinue} disabled={busy}>
            {operation.kind === "merge" ? t("operationBar.commitMerge") : t("operationBar.continue")}
          </Button>
        )}
        {operation.kind !== "merge" && (
          <Button kind="secondary" onClick={onSkip} disabled={busy} title={operation.kind === "applyPatches" ? t("operationBar.leaveOutThisPatch") : t("operationBar.leaveOutThisCommit")}>
            {operation.kind === "applyPatches" ? t("operationBar.skipPatch") : t("operationBar.skipCommit")}
          </Button>
        )}
        <button className="danger-outline-button" onClick={onAbort} disabled={busy}>
          {operation.kind === "applyPatches" ? t("operationBar.stopApplying") : t("operationBar.abortName", { name })}
        </button>
      </span>
    </div>
  );
}
