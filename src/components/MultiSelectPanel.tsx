import { useEffect, useState } from "react";
import type { CommitDetails, CommitRow } from "../api";
import { copyText } from "../lib/clipboard";
import { shortId } from "../lib/format";
import { squashMessage, type SquashPlan } from "../lib/squash";
import { Avatar } from "./Avatar";
import { CherryIcon, CloseIcon, CompareIcon, CopyIcon, RevertIcon, SquashIcon } from "./Icons";
import { MessageEditor } from "./MessageEditor";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  /** The selected commits, in list order (newest first). */
  commits: CommitRow[];
  branch: string | null;
  canChange: boolean;
  onCherryPick: () => void;
  onRevert: () => void;
  onClose: () => void;
  /** Compare the two selected commits (shown when exactly two are). */
  onCompare?: () => void;
  /** Whether they can be squashed into one (which, oldest first), or why not. */
  squash: SquashPlan | string;
  /** The squashed commit's message is being written, in place of the buttons. */
  squashing: boolean;
  onSquash: () => void;
  onStopSquashing: () => void;
  /** Squash them (oldest first) into one commit with this message. */
  onSaveSquash: (ids: string[], message: string) => void;
  /** The remote branch they're on already, if they are: a force push follows. */
  pushedTo: string | null;
  loadDetails: (id: string) => Promise<CommitDetails>;
  busy: boolean;
}

/** Shown instead of a commit's details while several commits are selected. */
export function MultiSelectPanel(props: Props) {
  const { commits, branch, canChange, onCherryPick, onRevert, onClose, onCompare, squash } = props;
  const merges = commits.filter((commit) => commit.parents.length > 1).length;
  const stashes = commits.some((commit) => commit.kind !== "commit");
  const blocked = merges > 0 ? t("multiSelectPanel.mergeCommitsCanOnlyBeCherry") : stashes ? t("multiSelectPanel.stashesCantBeCherryPickedThis") : null;
  const disabled = !canChange || !branch || blocked !== null;
  if (props.squashing && typeof squash !== "string") return <SquashPanel {...props} plan={squash} branch={branch ?? "HEAD"} />;
  return (
    <aside className="details" aria-label={t("multiSelectPanel.selectedCommits")}>
      <header className="details-header">
        <span className="details-label">{t("multiSelectPanel.commitcountCommitsSelected", { commitCount: commits.length })}</span>
        <span className="spacer" />
        <Button kind="icon" onClick={onClose} title={t("multiSelectPanel.clearTheSelectionEsc")} aria-label={t("multiSelectPanel.clearTheSelection")}>
          <CloseIcon />
        </Button>
      </header>
      <div className="details-scroll">
        <div className="details-actions">
          <Button kind="outline" onClick={props.onSquash} disabled={!canChange || typeof squash === "string"}>
            <SquashIcon size={14} />
            <span className="button-label">{t("multiSelectPanel.squashCommitcountIntoOne", { commitCount: commits.length })}</span>
          </Button>
          {onCompare && (
            <Button kind="outline" onClick={onCompare}>
              <CompareIcon size={14} />
              <span className="button-label">{t("multiSelectPanel.compareTheseTwo")}</span>
            </Button>
          )}
          <Button kind="outline" onClick={onCherryPick} disabled={disabled}>
            <CherryIcon size={14} />
            <span className="button-label">
              {t("multiSelectPanel.cherryPickCommitcountOntoValue", { commitCount: commits.length, value: branch ?? "HEAD" })}
            </span>
          </Button>
          <Button kind="outline" onClick={onRevert} disabled={disabled}>
            <RevertIcon size={14} />
            <span className="button-label">{t("multiSelectPanel.revertCommitcount", { commitCount: commits.length })}</span>
          </Button>
          <Button
            kind="outline"
            onClick={() => copyText(commits.map((commit) => commit.id).join("\n"))}
          >
            <CopyIcon size={14} />
            <span className="button-label">{t("multiSelectPanel.copyShas")}</span>
          </Button>
        </div>
        {blocked && <p className="hint">{blocked}</p>}
        {!blocked && typeof squash === "string" && <p className="hint">{t("multiSelectPanel.cantSquashThemSquash", { squash })}</p>}
        <p className="hint">
          {t("multiSelectPanel.cherryPickingAppliesThemOldestFirst", { value: navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl" })}
        </p>
        <ul className="selected-commits">
          {commits.map((commit) => (
            <li key={commit.id}>
              <Avatar name={commit.authorName} email={commit.authorEmail} size={18} />
              <span className="mono">{shortId(commit.id)}</span>
              <span className="selected-summary" title={commit.summary}>
                {commit.summary}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

/**
 * The squashed commit's message, to write, in place of the buttons: it starts as the oldest
 * one's, with the others listed under it and their authors credited.
 */
function SquashPanel(props: Props & { plan: SquashPlan; branch: string }) {
  const { plan, branch } = props;
  const { oldestFirst, later } = plan;
  const oldest = oldestFirst[0];
  const [start, setStart] = useState<{ summary: string; body: string } | null>(null);
  useEffect(() => {
    let live = true;
    props.loadDetails(oldest.id).then(
      (details) => live && setStart(squashMessage(oldestFirst, details)),
      () => live && setStart(squashMessage(oldestFirst, { summary: oldest.summary, body: "" })),
    );
    return () => {
      live = false;
    };
    // The same commits, the same start: only asked for once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oldest.id, oldestFirst.length]);
  const after = later === 0 ? "" : t("multiSelectPanel.theCountCommitsAfterThemAre", { count: later });
  const pushed = props.pushedTo ? t("multiSelectPanel.theyreOnPushedtoAlreadySoPush", { pushedTo: props.pushedTo }) : "";
  return (
    <aside className="details" aria-label={t("multiSelectPanel.squashCommits")}>
      <header className="details-header">
        <span className="details-label">{t("multiSelectPanel.squashOldestfirstcountCommitsIntoOne", { oldestFirstCount: oldestFirst.length })}</span>
        <span className="spacer" />
        <Button kind="icon" onClick={props.onStopSquashing} title={t("multiSelectPanel.cancelEsc")} aria-label={t("multiSelectPanel.cancelSquashing")}>
          <CloseIcon />
        </Button>
      </header>
      <div className="details-scroll">
        {start ? (
          <MessageEditor
            label={t("multiSelectPanel.theSquashedCommitsMessage")}
            summary={start.summary}
            body={start.body}
            note={t("multiSelectPanel.oneCommitByValueTakesTheir", { value: oldest.authorName || oldest.authorEmail, after, pushed, branch })}
            saveLabel={t("multiSelectPanel.squashOldestfirstcountCommits", { oldestFirstCount: oldestFirst.length })}
            savedAsIs
            busy={props.busy}
            onSave={(message) =>
              props.onSaveSquash(
                oldestFirst.map((commit) => commit.id),
                message,
              )
            }
            onCancel={props.onStopSquashing}
          />
        ) : null}
        <section className="details-section">
          <div className="details-section-head">
            <h3>{t("multiSelectPanel.whatGoesIntoIt")}</h3>
          </div>
          <ul className="selected-commits squash-commits">
            {[...oldestFirst].reverse().map((commit) => (
              <li key={commit.id}>
                <Avatar name={commit.authorName} email={commit.authorEmail} size={18} />
                <span className="mono">{shortId(commit.id)}</span>
                <span className="selected-summary" title={commit.summary}>
                  {commit.summary}
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </aside>
  );
}
