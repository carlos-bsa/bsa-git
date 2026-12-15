import { useEffect, useState } from "react";
import { lostCommits, type LostCommits } from "../api";
import { compactTime, shortId } from "../lib/format";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** The branches protected by default, until you change them for a repository. */
export const DEFAULT_PROTECTED = ["main", "master", "develop"];

/**
 * For changes to a protected branch: type its name to go ahead.
 * Returns whether what's typed matches (always true when `name` is null).
 */
export function TypeToConfirm({ name, value, onChange }: { name: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="type-to-confirm">
      <span>
        {tx("safety.nameIsProtectedTypeItsName", { name: <strong>{name}</strong> })}
      </span>
      <input
        className="text-input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={name}
        spellCheck={false}
        autoComplete="off"
        autoFocus
        aria-label={t("safety.typeNameToConfirm", { name })}
      />
    </label>
  );
}

/**
 * What deleting a branch would lose: its commits that are on no other branch, remote branch
 * or tag. Calls `onChecked` once it knows.
 */
export function LostCommitsNote({
  repoPath,
  reference,
  name,
  onChecked,
}: {
  repoPath: string;
  /** "refs/heads/…" or "refs/remotes/…". */
  reference: string;
  name: string;
  onChecked?: (lost: LostCommits | null) => void;
}) {
  const [lost, setLost] = useState<LostCommits | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    lostCommits(repoPath, reference)
      .then((result) => live && setLost(result))
      .catch(() => live && setLost(null));
    return () => {
      live = false;
    };
  }, [repoPath, reference]);
  useEffect(() => {
    if (lost !== undefined) onChecked?.(lost);
    // Only when the answer arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lost]);

  const restore = <p className="hint">{t("safety.forgeGitKeepsABackupFor30")}</p>;
  if (lost === undefined) return <p className="hint">{t("safety.checkingWhatWouldBeLost")}</p>;
  if (lost === null) return restore;
  if (lost.count === 0) {
    return (
      <>
        <p className="safe-note">{t("safety.nothingIsLostEveryCommitOn", { name })}</p>
        {restore}
      </>
    );
  }
  return (
    <>
      <div className="dialog-warning lost-commits">
        <p>
          {t("safety.countCommitsOnNameArentOn", { count: lost.count, name })}
        </p>
        <ul>
          {lost.commits.map((commit) => (
            <li key={commit.id}>
              <span className="mono">{shortId(commit.id)}</span> {commit.summary}
              <span className="muted"> · {compactTime(commit.time)}</span>
            </li>
          ))}
        </ul>
        {lost.count > lost.commits.length && <p className="muted">{t("safety.andCountMore", { count: lost.count - lost.commits.length })}</p>}
      </div>
      {restore}
    </>
  );
}

/** A change to a protected branch (like rebasing it): type its name to go ahead. */
export function ProtectedActionDialog({
  branch,
  title,
  explanation,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  branch: string;
  title: string;
  explanation: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  const confirmed = typed.trim() === branch;
  return (
    <Dialog
      title={title}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button kind="danger" disabled={!confirmed} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <p>{explanation}</p>
      <TypeToConfirm name={branch} value={typed} onChange={setTyped} />
    </Dialog>
  );
}
