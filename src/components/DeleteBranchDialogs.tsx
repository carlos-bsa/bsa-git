import { useState } from "react";
import type { Action, AppError } from "../api";
import { ConfirmDialog } from "./ConfirmDialog";
import { LostCommitsNote } from "./Safety";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** Delete a local branch, saying first exactly which commits would be lost. */
export function DeleteBranchDialog({
  repoPath,
  branch,
  retryFor,
  onCancel,
  onDone,
}: {
  repoPath: string;
  branch: string;
  retryFor: (error: AppError) => { label: string; action: Action } | null;
  onCancel: () => void;
  onDone: (message: string) => void;
}) {
  // Once the commits that would be lost have been shown, git needn't ask again.
  const [checked, setChecked] = useState(false);
  return (
    <ConfirmDialog
      repoPath={repoPath}
      title={t("deleteBranchDialogs.deleteBranch", { branch })}
      confirmLabel={t("deleteBranchDialogs.deleteBranch2")}
      busyLabel={t("deleteBranchDialogs.deleting")}
      danger
      action={{ kind: "deleteBranch", name: branch, force: checked }}
      retryFor={retryFor}
      onCancel={onCancel}
      onDone={onDone}
    >
      <LostCommitsNote
        repoPath={repoPath}
        reference={`refs/heads/${branch}`}
        name={branch}
        onChecked={(lost) => setChecked(lost !== null)}
      />
    </ConfirmDialog>
  );
}

/** Delete a branch from its remote, saying first which commits only it has. */
export function DeleteRemoteBranchDialog({
  repoPath,
  name,
  remote,
  branch,
  onCancel,
  onDone,
}: {
  repoPath: string;
  /** Like "origin/feat/x". */
  name: string;
  remote: string;
  branch: string;
  onCancel: () => void;
  onDone: (message: string) => void;
}) {
  return (
    <ConfirmDialog
      repoPath={repoPath}
      title={t("deleteBranchDialogs.deleteBranchFromRemote", { branch, remote })}
      confirmLabel={t("deleteBranchDialogs.deleteFromRemote")}
      busyLabel={t("deleteBranchDialogs.deleting")}
      danger
      action={{ kind: "deleteRemoteBranch", name }}
      onCancel={onCancel}
      onDone={onDone}
    >
      <p>
        {tx("deleteBranchDialogs.nameWillBeRemovedFromThe", { name: <strong>{name}</strong> })}
      </p>
      <LostCommitsNote repoPath={repoPath} reference={`refs/remotes/${name}`} name={name} />
    </ConfirmDialog>
  );
}
