import { useState, type ReactNode } from "react";
import { asAppError, runAction, type Action, type AppError } from "../api";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  danger?: boolean;
  action: Action;
  /** After a failure: an alternative to offer, like "Delete anyway". */
  retryFor?: (error: AppError) => { label: string; action: Action } | null;
  onCancel: () => void;
  onDone: (message: string) => void;
}

/** Asks before running `action`, and shows git's error if it fails. */
export function ConfirmDialog(props: Props) {
  const { repoPath, title, children, confirmLabel, busyLabel, danger, action, retryFor, onCancel, onDone } = props;
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  const run = async (what: Action) => {
    setRunning(true);
    setError(null);
    try {
      onDone(await runAction(repoPath, what));
    } catch (e) {
      setError(asAppError(e));
      setRunning(false);
    }
  };
  const retry = error && retryFor ? retryFor(error) : null;

  return (
    <Dialog
      title={title}
      error={error?.message ?? null}
      errorAction={retry && { label: retry.label, onClick: () => run(retry.action) }}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running} autoFocus>
            {t("common.cancel")}
          </Button>
          <button className={danger ? "danger-button" : "primary-small-button"} onClick={() => run(action)} disabled={running}>
            {running ? busyLabel : confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}
