import { useState } from "react";
import { runAction } from "../api";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  branch: string;
  onCancel: () => void;
  onDone: (message: string, newName: string) => void;
}

export function RenameBranchDialog({ repoPath, branch, onCancel, onDone }: Props) {
  const [name, setName] = useState(branch);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unchanged = name.trim() === branch || !name.trim();

  const rename = async () => {
    if (unchanged || running) return;
    setRunning(true);
    setError(null);
    try {
      onDone(await runAction(repoPath, { kind: "renameBranch", name: branch, newName: name.trim() }), name.trim());
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };

  return (
    <Dialog
      title={t("renameBranchDialog.renameBranch", { branch })}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={rename} disabled={running || unchanged}>
            {running ? t("renameBranchDialog.renaming") : t("renameBranchDialog.rename")}
          </Button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          rename();
        }}
      >
        <Field label={t("renameBranchDialog.newName")}>
          <input
            className="text-input"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            onFocus={(event) => event.currentTarget.select()}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
          />
        </Field>
      </form>
    </Dialog>
  );
}
