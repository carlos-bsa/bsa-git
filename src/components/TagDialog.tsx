import { useState } from "react";
import { runAction, type CommitRow } from "../api";
import { shortId } from "../lib/format";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  repoPath: string;
  target: CommitRow;
  /** The remote to offer pushing the tag to, if there is one. */
  remote: string | null;
  onCancel: () => void;
  /** `name`: the new tag, for undoing. */
  onDone: (message: string, name: string) => void;
}

/** Create a tag on a commit: annotated with a message, or lightweight without one. */
export function TagDialog({ repoPath, target, remote, onCancel, onDone }: Props) {
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [push, setPush] = useState(false);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    const tag = name.trim();
    if (!tag || running) return;
    setRunning(true);
    setError(null);
    try {
      let result = await runAction(repoPath, { kind: "createTag", name: tag, id: target.id, message: message.trim() || null });
      if (push && remote) {
        try {
          await runAction(repoPath, { kind: "pushTag", name: tag, remote });
          result = t("tagDialog.resultAndPushedItToRemote", { result, remote });
        } catch (e) {
          // The tag exists now; say why pushing it didn't work.
          setError(t("tagDialog.createdTagTagButPushingIt", { tag, string: String(e) }));
          setRunning(false);
          return;
        }
      }
      onDone(result, tag);
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };

  return (
    <Dialog
      title={t("tagDialog.newTag")}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={create} disabled={running || !name.trim()}>
            {running ? t("common.creating") : t("tagDialog.createTag")}
          </Button>
        </>
      }
    >
      <p>
        {tx("tagDialog.onShaSummary", { sha: <span className="mono">{shortId(target.id)}</span>, summary: target.summary })}
      </p>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
      >
        <Field label={t("common.name")}>
          <input
            className="text-input"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            placeholder={"v1.2.0"}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
          />
        </Field>
        <Field label={t("tagDialog.messageOptional")}>
          <textarea
            className="text-input"
            rows={3}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder={t("tagDialog.withAMessageTheTagIs")}
          />
        </Field>
        {remote && (
          <label className="checkbox">
            <input type="checkbox" checked={push} onChange={(event) => setPush(event.target.checked)} />
            {t("tagDialog.pushItToRemote", { remote })}
          </label>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
