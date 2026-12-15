import { useEffect, useMemo, useState } from "react";
import { shelves as loadShelves, type Action, type FileChange, type Shelf, type WorktreeStatus } from "../api";
import { relativeTime } from "../lib/format";
import { baseName, folderOf } from "../lib/paths";
import { Avatar } from "./Avatar";
import { Dialog } from "./Dialog";
import { ShelfIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  repoPath: string;
  /** Your uncommitted changes, to shelve (null when there are none, or it can't change). */
  status: WorktreeStatus | null;
  /** The files to start with; all of them when left out. */
  paths?: string[];
  /** The commit checked out, to say when a shelf was made on another one. */
  head: string | null;
  /** Whether shelves can be opened here (not in a bare repository). */
  canChange: boolean;
  /** Runs a git action (closing this first); resolves to whether it worked. */
  run: (action: Action) => Promise<boolean>;
  onClose: () => void;
}

/**
 * Shelves: unfinished work shared with the team without committing it to a branch. Shelve
 * your changes, or open someone's: its files are taken into your copy as they were shelved.
 */
export function ShelvesDialog({ repoPath, status, paths, head, canChange, run, onClose }: Props) {
  const files = useMemo(() => {
    const byPath = new Map<string, FileChange>();
    for (const file of [...(status?.staged ?? []), ...(status?.unstaged ?? [])]) {
      if (file.status !== "conflicted" && !byPath.has(file.path)) byPath.set(file.path, file);
    }
    return [...byPath.values()];
  }, [status]);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(files.filter((file) => !paths || paths.includes(file.path)).map((file) => file.path)));
  const [description, setDescription] = useState("");
  const [keep, setKeep] = useState(true);
  const [list, setList] = useState<Shelf[] | null>(null);
  const [fetching, setFetching] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);

  // The ones here at once, then the remote's.
  useEffect(() => {
    let current = true;
    loadShelves(repoPath, false)
      .then((found) => current && setList((before) => before ?? found))
      .catch(() => {});
    loadShelves(repoPath, true)
      .then((found) => current && setList(found))
      .catch((error) => current && setFetchError(String(error)))
      .finally(() => current && setFetching(false));
    return () => {
      current = false;
    };
  }, [repoPath]);

  const toggle = (path: string) =>
    setChosen((now) => {
      const next = new Set(now);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const picked = files.filter((file) => chosen.has(file.path));
  const everything = picked.length === files.length;
  const shelve = () => {
    if (picked.length === 0 || !description.trim()) return;
    const list = everything ? [] : picked.flatMap((file) => (file.oldPath ? [file.oldPath, file.path] : [file.path]));
    onClose();
    void run({ kind: "shelve", paths: list, description: description.trim(), keep });
  };
  const remove = async (shelf: Shelf) => {
    if (deleting !== shelf.reference) {
      setDeleting(shelf.reference);
      return;
    }
    if (await run({ kind: "deleteShelf", reference: shelf.reference })) {
      setList((now) => (now ?? []).filter((each) => each.reference !== shelf.reference));
    }
    setDeleting(null);
  };

  return (
    <Dialog
      title={t("common.shelves")}
      wide
      className="shelves-dialog"
      onCancel={onClose}
      buttons={
        <Button kind="secondary" onClick={onClose}>
          {t("common.close")}
        </Button>
      }
    >
      <p className="dialog-note-line">
        {t("shelvesDialog.unfinishedWorkSharedWithYourTeam")}
      </p>

      {files.length > 0 && (
        <form
          className="shelve-form"
          onSubmit={(event) => {
            event.preventDefault();
            shelve();
          }}
        >
          <h3>{t("shelvesDialog.shelveYourChanges")}</h3>
          <input
            className="text-input"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder={t("shelvesDialog.whatItIsLikeTavernSign")}
            aria-label={t("shelvesDialog.whatTheShelfIsFor")}
            autoFocus
          />
          <ul className="stash-files shelve-files">
            {files.map((file) => (
              <li key={file.path}>
                <label className="checkbox">
                  <input type="checkbox" checked={chosen.has(file.path)} onChange={() => toggle(file.path)} />
                  <span className="stash-file-name">{baseName(file.path)}</span>
                  <span className="stash-file-dir">{file.status === "untracked" ? t("common.newFile") : folderOf(file.path)}</span>
                </label>
              </li>
            ))}
          </ul>
          <div className="shelve-actions">
            <label className="checkbox" title={t("shelvesDialog.untickedTheyreTakenOutOfYour")}>
              <input type="checkbox" checked={keep} onChange={(event) => setKeep(event.target.checked)} />
              {t("shelvesDialog.keepThemInMyCopyToo")}
            </label>
            <span className="spacer" />
            <Button
              type="button"
              kind="link"
              onClick={() => setChosen(new Set(chosen.size === files.length ? [] : files.map((file) => file.path)))}
            >
              {chosen.size === files.length ? t("common.selectNone") : t("common.selectAll")}
            </Button>
            <Button type="submit" kind="primary" disabled={picked.length === 0 || !description.trim()}>
              <ShelfIcon size={13} />
              {t("shelvesDialog.shelveFiles", { files: t("count.file", { count: picked.length }) })}
            </Button>
          </div>
        </form>
      )}

      <div className="shelves-head">
        <h3>{t("shelvesDialog.onTheShelves")}</h3>
        {fetching && <span className="shelves-status">{t("shelvesDialog.fetchingTheTeams")}</span>}
        {!fetching && fetchError && <span className="shelves-status error">{fetchError}</span>}
      </div>
      {list === null ? (
        <p className="shelves-empty">{t("common.looking")}</p>
      ) : list.length === 0 ? (
        <p className="shelves-empty">{fetching ? t("shelvesDialog.noneHereYet") : t("shelvesDialog.noneYetShelveYourChangesTo")}</p>
      ) : (
        <ul className="shelves-list">
          {list.map((shelf) => {
            const expanded = open === shelf.reference;
            const elsewhere = shelf.base && head && shelf.base !== head;
            return (
              <li key={shelf.reference} className={`shelf${shelf.mine ? " mine" : ""}`}>
                <Avatar name={shelf.author} email={shelf.email} size={28} />
                <div className="shelf-text">
                  <strong className="shelf-description">{shelf.description}</strong>
                  <ShelfMeta shelf={shelf} expanded={expanded} onToggle={() => setOpen(expanded ? null : shelf.reference)} />
                  {expanded && (
                    <ul className="shelf-files">
                      {shelf.files.map((file) => (
                        <li key={file.path}>
                          <span className={`shelf-change ${file.change}`}>{file.change === "added" ? "A" : file.change === "deleted" ? "D" : "M"}</span>
                          <span className="mono">{file.path}</span>
                        </li>
                      ))}
                      {elsewhere && <li className="shelf-note">{t("shelvesDialog.shelvedOnAnotherCommitThanYours")}</li>}
                    </ul>
                  )}
                </div>
                <div className="shelf-buttons">
                  <Button
                    kind="outline"
                    disabled={!canChange}
                    title={canChange ? t("shelvesDialog.takeItsFilesIntoYourCopy") : undefined}
                    onClick={() => {
                      onClose();
                      void run({ kind: "openShelf", reference: shelf.reference });
                    }}
                  >
                    <span className="button-label">{t("common.open")}</span>
                  </Button>
                  <Button
                    kind="outline" className={deleting === shelf.reference ? "danger" : undefined}
                    onClick={() => void remove(shelf)}
                    onBlur={() => deleting === shelf.reference && setDeleting(null)}
                    title={shelf.mine ? t("shelvesDialog.deleteItForEveryone") : t("shelvesDialog.deleteAuthorSShelfForEveryone", { author: shelf.author })}
                  >
                    <span className="button-label">{deleting === shelf.reference ? (shelf.mine ? t("shelvesDialog.deleteIt") : t("shelvesDialog.deleteSplitS", { split: shelf.author.split(" ")[0] })) : t("shelvesDialog.delete")}</span>
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}

/** Under a shelf's description: who shelved it and when, the branch it was on, and its files (which open its list). */
export function ShelfMeta({ shelf, expanded, onToggle }: { shelf: Shelf; expanded: boolean; onToggle: () => void }) {
  return (
    <span className="shelf-meta">
      {shelf.mine ? t("shelvesDialog.you") : shelf.author} · {relativeTime(shelf.time)}
      {shelf.branch && (
        <>
          {" · "}
          {tx("shelvesDialog.onBranch", { branch: <span className="mono">{shelf.branch}</span> })}
        </>
      )}
      {" · "}
      <Button kind="link" className="shelf-files-toggle" onClick={onToggle} aria-expanded={expanded}>
        {t("count.file", { count: shelf.files.length })}
      </Button>
    </span>
  );
}
