import { useEffect, useState } from "react";
import { tagsToPush, type TagsToPush } from "../api";
import { compactTime } from "../lib/format";
import { Dialog } from "./Dialog";
import { TagIcon } from "./Icons";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { list, t } from "../i18n";

interface Props {
  repoPath: string;
  onCancel: () => void;
  onPush: (names: string[], remote: string) => void;
}

/**
 * The tags here that the remote doesn't have yet, to choose which to push. Those on commits
 * the remote has (usually releases) are ticked; one on a commit only here (an experiment,
 * say, or a project's old tags in a copy of it) isn't, as a pushed tag is hard to take back.
 */
export function PushTagsDialog({ repoPath, onCancel, onPush }: Props) {
  const [found, setFound] = useState<TagsToPush | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    tagsToPush(repoPath, null)
      .then((result) => {
        if (!live) return;
        setFound(result);
        setChosen(new Set(result.tags.filter((tag) => tag.onRemote).map((tag) => tag.name)));
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [repoPath]);

  const tags = found?.tags ?? [];
  const remote = found?.remote ?? t("common.theRemote");
  const toggle = (name: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  const allChosen = tags.length > 0 && chosen.size === tags.length;
  // In the order they're listed: newest first.
  const push = () => found && onPush(tags.filter((tag) => chosen.has(tag.name)).map((tag) => tag.name), found.remote);

  return (
    <Dialog
      title={found ? t("pushTagsDialog.pushTagsToRemote", { remote }) : t("pushTagsDialog.pushTags")}
      wide
      error={error}
      onCancel={onCancel}
      buttons={
        <>
          {tags.length > 1 && (
            <Button kind="link" className="dialog-note" onClick={() => setChosen(new Set(allChosen ? [] : tags.map((tag) => tag.name)))}>
              {allChosen ? t("common.selectNone") : t("common.selectAll")}
            </Button>
          )}
          <Button kind="secondary" onClick={onCancel}>
            {tags.length === 0 ? t("common.close") : t("common.cancel")}
          </Button>
          {tags.length > 0 && (
            <Button kind="primary" disabled={chosen.size === 0} onClick={push}>
              {t("pushTagsDialog.pushCountTags", { count: chosen.size })}
            </Button>
          )}
        </>
      }
    >
      {!found ? (
        !error && <p className="hint">{t("pushTagsDialog.askingTheRemoteWhichTagsIt")}</p>
      ) : tags.length === 0 ? (
        <p className="hint">{t("pushTagsDialog.everyTagHereIsOnRemote", { remote })}</p>
      ) : (
        <>
          <p className="hint">
            {t("pushTagsDialog.tagsHereThatRemoteDoesntHave", { remote, remote2: remote })}
          </p>
          <ul className="prune-list push-tags-list">
            {tags.map((tag) => (
              <li key={tag.name} className={`prune-row${chosen.has(tag.name) ? " chosen" : ""}`}>
                <label>
                  <input type="checkbox" checked={chosen.has(tag.name)} onChange={() => toggle(tag.name)} />
                  <span className="prune-main">
                    <span className="prune-top">
                      <span className="ref-pill tag">
                        <TagIcon size={12} />
                        <span className="ref-name">{tag.name}</span>
                      </span>
                      {tag.onRemote ? (
                        <Chip className="prune-tag merged">{t("pushTagsDialog.onOnremote", { onRemote: tag.onRemote })}</Chip>
                      ) : (
                        <Chip className="prune-tag idle">{t("pushTagsDialog.commitNotOnRemoteYet", { remote })}</Chip>
                      )}
                    </span>
                    <span className="prune-summary">{tag.summary}</span>
                  </span>
                  <span className="prune-when">{compactTime(tag.time)}</span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      {found && found.different.length > 0 && (
        <p className="dialog-note-line">
          {t("pushTagsDialog.tagsAreOnRemoteTooButOn", { count: found.different.length, tags: list(found.different), remote })}
        </p>
      )}
    </Dialog>
  );
}
