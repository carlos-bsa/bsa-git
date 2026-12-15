import { useState } from "react";
import type { RebasedCommit, RebasedUpstream } from "../api";
import { shortId } from "../lib/format";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  found: RebasedUpstream;
  onCancel: () => void;
  /** Keep the branch as it is. */
  onKeepMine: () => void;
  /** Take the remote branch's version, with `keep` (its commits that version hasn't got, oldest first) on top. */
  onTake: (keep: string[]) => void;
  /** What changed in the remote branch when it was rebased. */
  onShowChanges: () => void;
}

/**
 * A branch whose remote branch was rebased elsewhere (on another computer, or by someone
 * else) while it still has the old commits. When all of them are in the remote branch's
 * version, that version is offered in their place: nothing is lost, and Restore keeps the old
 * one. When some aren't, they're offered on top of it instead.
 */
export function TakeUpstreamDialog({ found, onCancel, onKeepMine, onTake, onShowChanges }: Props) {
  const [showThere, setShowThere] = useState(false);
  const remote = found.upstream.split("/")[0];
  const there = found.commits.filter((commit) => commit.now);
  const onlyHere = found.commits.filter((commit) => !commit.now);
  const all = onlyHere.length === 0;
  const row = (commit: RebasedCommit) => (
    <li key={commit.id} className={`rebased-row${commit.now ? "" : " only-here"}`}>
      <span className="rebased-id">{shortId(commit.id)}</span>
      {commit.now && (
        <>
          <span className="rebased-arrow" aria-label={t("takeUpstreamDialog.isNow")}>
            →
          </span>
          <span className="rebased-id">{commit.now}</span>
        </>
      )}
      <span className="rebased-summary" title={commit.summary}>
        {commit.summary}
      </span>
      {!commit.now ? (
        <Chip className="prune-tag gone" title={t("takeUpstreamDialog.remoteSVersionHasntGotThis", { remote })}>
          {t("takeUpstreamDialog.onlyHere")}
        </Chip>
      ) : commit.changed ? (
        <Chip className="prune-tag idle" title={t("takeUpstreamDialog.itsChangesDifferALittleThere")}>
          {t("takeUpstreamDialog.changedThere")}
        </Chip>
      ) : (
        <Chip className="prune-tag merged" title={t("takeUpstreamDialog.theSameChangesInRemoteS", { remote })}>
          {t("takeUpstreamDialog.inRemoteS", { remote })}
        </Chip>
      )}
    </li>
  );
  return (
    <Dialog
      title={
        all
          ? t("takeUpstreamDialog.useRemoteSBranch", { remote, branch: found.branch })
          : t("takeUpstreamDialog.countOfYourCommitsArentIn", { count: onlyHere.length, remote })
      }
      wide
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="link" className="dialog-note" onClick={onShowChanges}>
            {t("takeUpstreamDialog.seeWhatChanged")}
          </Button>
          <Button kind="secondary" onClick={onKeepMine}>
            {t("takeUpstreamDialog.keepMine")}
          </Button>
          <Button kind="primary" onClick={() => onTake(onlyHere.map((commit) => commit.id))}>
            {all ? t("takeUpstreamDialog.useRemoteSVersion", { remote }) : t("takeUpstreamDialog.putCommitsOnTop", { commits: t("count.commit", { count: onlyHere.length }) })}
          </Button>
        </>
      }
    >
      {all ? (
        <p>
          {tx("takeUpstreamDialog.branchWasRebasedOnRemoteAll", { count: there.length, branch: <strong>{found.branch}</strong>, remote })}
        </p>
      ) : (
        <p>
          {tx("takeUpstreamDialog.branchWasRebasedOnRemoteIt", { count: onlyHere.length, branch: <strong>{found.branch}</strong>, remote, thereCount: there.length })}
        </p>
      )}
      <ul className="prune-list rebased-list">
        {all ? (
          found.commits.map(row)
        ) : (
          <>
            {onlyHere.map(row)}
            {showThere ? (
              there.map(row)
            ) : (
              <li className="rebased-row rebased-more">
                <span>{t("takeUpstreamDialog.andCountCommitsThatAreIn", { count: there.length, remote })}</span>
                <Button kind="link" onClick={() => setShowThere(true)}>
                  {t("common.show")}
                </Button>
              </li>
            )}
          </>
        )}
      </ul>
      {!all && (
        <p>
          {t("takeUpstreamDialog.putThemOnTopOfRemote", { count: onlyHere.length, remote, branch: found.branch })}
        </p>
      )}
      <p className="safe-note">{t("takeUpstreamDialog.yourVersionIsKeptUndoPuts")}</p>
    </Dialog>
  );
}
