import { useEffect, useState } from "react";
import { branchesToPush, type BranchToPush, type BranchesToPush } from "../api";
import { compactTime } from "../lib/format";
import { Dialog } from "./Dialog";
import { BranchIcon } from "./Icons";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { list, t } from "../i18n";

interface Props {
  repoPath: string;
  onCancel: () => void;
  /** `names`: branches here; `remembered`: the remote's own, remembered from its last fetch. */
  onPush: (names: string[], remote: string, remembered: string[]) => void;
}

/** "main", "main and dev", or "main, dev and docs". */
const listed = (names: string[]) => list(names);

/**
 * Ticked to start with: those on the remote already (only ahead of their branch there), and
 * those that push to it but that it doesn't have. One never pushed isn't, as pushing shares it
 * with everyone; nor one only remembered from the remote, unless the remote has none of those
 * (it's new, or emptied, as when a repository moves).
 */
const ticked = (branch: BranchToPush, found: BranchesToPush) =>
  branch.reason === "ahead" || branch.reason === "missing" || (branch.reason === "remembered" && found.fresh);

/** Each branch's key in the choice: a remembered one's apart, as it can share a name. */
const keyOf = (branch: BranchToPush) => `${branch.reason === "remembered" ? "remembered" : "here"}:${branch.name}`;

/**
 * The branches with commits the remote doesn't have, asked of the remote itself, to push
 * several at once: those here, then those only remembered from the remote's last fetch that
 * it no longer has. One behind its branch there isn't offered: the push would be refused
 * until it's pulled.
 */
export function PushBranchesDialog({ repoPath, onCancel, onPush }: Props) {
  const [found, setFound] = useState<BranchesToPush | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());

  useEffect(() => {
    let live = true;
    branchesToPush(repoPath, null)
      .then((result) => {
        if (!live) return;
        setFound(result);
        setChosen(new Set(result.branches.filter((branch) => ticked(branch, result)).map(keyOf)));
      })
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [repoPath]);

  const branches = found?.branches ?? [];
  const here = branches.filter((branch) => branch.reason !== "remembered");
  const remembered = branches.filter((branch) => branch.reason === "remembered");
  const remote = found?.remote ?? t("common.theRemote");
  const toggle = (key: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const allChosen = branches.length > 0 && chosen.size === branches.length;
  // In the order they're listed: the newest first.
  const push = () =>
    found &&
    onPush(
      here.filter((branch) => chosen.has(keyOf(branch))).map((branch) => branch.name),
      found.remote,
      remembered.filter((branch) => chosen.has(keyOf(branch))).map((branch) => branch.name),
    );
  const behind = found?.behind ?? [];

  const chip = (branch: BranchToPush) => {
    switch (branch.reason) {
      case "ahead":
        return (
          <Chip className="prune-tag merged" title={t("pushBranchesDialog.commitsThatOnremoteDoesntHave", { commits: t("count.commit", { count: branch.ahead }), onRemote: branch.onRemote })}>
            {t("pushBranchesDialog.aheadToPush", { ahead: branch.ahead })}
          </Chip>
        );
      case "missing":
        return (
          <Chip className="prune-tag merged" title={t("pushBranchesDialog.branchnamePushesToRemoteWhichDoesnt", { branchName: branch.name, remote })}>
            {t("pushBranchesDialog.notOnRemote", { remote })}
          </Chip>
        );
      case "new":
        return (
          <Chip className="prune-tag idle" title={t("pushBranchesDialog.pushingMakesRemoteBranchnameWhichIt", { remote, branchName: branch.name })}>
            {t("pushBranchesDialog.neverPushed")}
          </Chip>
        );
      case "remembered":
        return (
          <Chip className="prune-tag idle" title={t("pushBranchesDialog.remoteHadItAtTheLast", { remote })}>
            {branch.ahead > 0 ? t("pushBranchesDialog.commitsOnlyHere", { commits: t("count.commit", { count: branch.ahead }) }) : t("pushBranchesDialog.notOnRemoteNow", { remote })}
          </Chip>
        );
    }
  };
  const rows = (list: BranchToPush[]) => (
    <ul className="prune-list push-branches-list">
      {list.map((branch) => (
        <li key={keyOf(branch)} className={`prune-row${chosen.has(keyOf(branch)) ? " chosen" : ""}`}>
          <label>
            <input type="checkbox" checked={chosen.has(keyOf(branch))} onChange={() => toggle(keyOf(branch))} />
            <span className="prune-main">
              <span className="prune-top">
                <span className="ref-pill">
                  <BranchIcon size={12} />
                  <span className="ref-name">{branch.name}</span>
                </span>
                {chip(branch)}
              </span>
              <span className="prune-summary">{branch.summary}</span>
            </span>
            <span className="prune-when">{compactTime(branch.time)}</span>
          </label>
        </li>
      ))}
    </ul>
  );

  return (
    <Dialog
      title={found ? t("pushBranchesDialog.pushBranchesToRemote", { remote }) : t("pushBranchesDialog.pushBranches")}
      wide
      error={error}
      onCancel={onCancel}
      buttons={
        <>
          {branches.length > 1 && (
            <Button kind="link" className="dialog-note" onClick={() => setChosen(new Set(allChosen ? [] : branches.map(keyOf)))}>
              {allChosen ? t("common.selectNone") : t("common.selectAll")}
            </Button>
          )}
          <Button kind="secondary" onClick={onCancel}>
            {branches.length === 0 ? t("common.close") : t("common.cancel")}
          </Button>
          {branches.length > 0 && (
            <Button kind="primary" disabled={chosen.size === 0} onClick={push}>
              {t("pushBranchesDialog.pushCountBranches", { count: chosen.size })}
            </Button>
          )}
        </>
      }
    >
      {!found ? (
        !error && <p className="hint">{t("pushBranchesDialog.askingRemoteWhatItHas", { remote })}</p>
      ) : (
        <>
          {found.checked ? (
            <p className="push-checked">
              <span className="push-checked-dot" aria-hidden />
              {branches.length === 0 ? t("pushBranchesDialog.checkedWithAddressJustNowEvery", { address: found.address }) : t("pushBranchesDialog.checkedWithAddressJustNow", { address: found.address })}
            </p>
          ) : (
            <p className="hint warning">
              {t("pushBranchesDialog.remoteCouldntBeReachedSplitSo", { remote, split: (found.problem ?? "").split("\n")[0] })}
              {branches.length === 0 && t("pushBranchesDialog.everyBranchHereWasOnIt")}
            </p>
          )}
          {here.length > 0 && (
            <>
              <p className="hint">
                {t("pushBranchesDialog.branchesWithCommitsRemoteDoesntHave", { remote })}
              </p>
              {rows(here)}
            </>
          )}
          {remembered.length > 0 && (
            <>
              <h3 className="push-section">{t("pushBranchesDialog.onlyRememberedFromRemoteNoBranch", { remote })}</h3>
              <p className="hint">
                {found.fresh
                  ? t("pushBranchesDialog.remoteHasNoneOfTheBranches", { remote })
                  : t("pushBranchesDialog.remoteHadTheseAtTheLast", { remote })}
              </p>
              {rows(remembered)}
            </>
          )}
        </>
      )}
      {behind.length > 0 && (
        <p className="dialog-note-line">
          {t("pushBranchesDialog.listedAreBehindRemoteSoThey", { count: behind.length, listed: listed(behind), remote })}
        </p>
      )}
    </Dialog>
  );
}
