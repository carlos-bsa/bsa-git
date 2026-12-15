import { useState } from "react";
import { findCommit } from "../api";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  onCancel: () => void;
  /** The commit it found, to go to. */
  onFound: (id: string) => void;
}

/** Go to Commit (Ctrl+G): a commit by its id or the start of it, a branch, a tag, or a day. */
export function GoToCommitDialog({ repoPath, onCancel, onFound }: Props) {
  const [query, setQuery] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async () => {
    const text = query.trim();
    if (!text || running) return;
    setRunning(true);
    setError(null);
    try {
      const id = await findCommit(repoPath, text);
      if (id) {
        onFound(id);
        return;
      }
      setError(t("goToCommitDialog.theresNoCommitBranchOrTag", { text }));
    } catch (e) {
      setError(String(e));
    }
    setRunning(false);
  };

  return (
    <Dialog
      title={t("goToCommitDialog.goToCommit")}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={go} disabled={running || !query.trim()}>
            {t("goToCommitDialog.go")}
          </Button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void go();
        }}
      >
        <Field label={t("goToCommitDialog.aCommitsIdABranchA")}>
          <input
            className="text-input"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setError(null);
            }}
            placeholder={t("goToCommitDialog.a1b2c3dMainV12Or2026")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
          />
        </Field>
        <p className="hint">{t("goToCommitDialog.aDayGoesToTheLast")}</p>
      </form>
    </Dialog>
  );
}
