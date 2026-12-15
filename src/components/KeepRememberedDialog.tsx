import { useEffect, useState } from "react";
import { setAsideBranches, type RememberedBranch } from "../api";
import { compactTime } from "../lib/format";
import { Dialog } from "./Dialog";
import { BranchIcon } from "./Icons";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  onCancel: () => void;
  onKeep: (references: string[]) => void;
  onForget: (references: string[]) => void;
}

/**
 * After a fetch: branches the remote no longer has, whose work isn't on any branch here, and
 * branches a remote's new address doesn't have (it was pointed there outside ForgeGIT), even
 * with no commits of their own, which the fetch set aside rather than forget. Keep them as
 * branches here, or forget them (Restore keeps a copy). Closed without choosing, they're asked
 * about again after the next fetch.
 */
export function KeepRememberedDialog({ repoPath, onCancel, onKeep, onForget }: Props) {
  const [found, setFound] = useState<RememberedBranch[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setAsideBranches(repoPath)
      .then((list) => live && setFound(list))
      .catch((e) => live && setError(String(e)));
    return () => {
      live = false;
    };
  }, [repoPath]);

  const list = found ?? [];
  const remotes = [...new Set(list.map((branch) => branch.remote))];
  const remote = remotes.length === 1 ? remotes[0] : null;
  const references = list.map((branch) => branch.reference);
  const one = list.length === 1;
  const moved = list.filter((branch) => branch.moved).length;
  // Why they were kept: not at the remote's new address, or holding work found nowhere else.
  const why =
    moved === list.length
      ? remote === null
        ? t("keepRememberedDialog.theRemotesNewAddressesDontHaveThese")
        : t(one ? "keepRememberedDialog.remotesNewAddressDoesntHaveThis" : "keepRememberedDialog.remotesNewAddressDoesntHaveThese", { remote })
      : moved === 0
        ? remote === null
          ? t("keepRememberedDialog.theRemotesDontHaveTheseAnyMore")
          : t(one ? "keepRememberedDialog.remoteDoesntHaveThisAnyMore" : "keepRememberedDialog.remoteDoesntHaveTheseAnyMore", { remote })
        : t("keepRememberedDialog.someOfTheseArentAtThe");
  const keep = one
    ? t(moved > 0 ? "keepRememberedDialog.keepItHerePushBranchesThen" : "keepRememberedDialog.keepItHere")
    : t(moved > 0 ? "keepRememberedDialog.keepThemHerePushBranchesThen" : "keepRememberedDialog.keepThemHere");
  return (
    <Dialog
      title={
        !found
          ? t("keepRememberedDialog.branchesTheRemoteNoLongerHas")
          : list.length > 0 && list.every((branch) => branch.moved)
            ? remote === null
              ? t("keepRememberedDialog.keepBranchesTheRemotesNewAddresses", { branches: t("count.branch", { count: list.length }) })
              : t("keepRememberedDialog.keepBranchesRemotesNewAddress", { branches: t("count.branch", { count: list.length }), remote })
            : remote === null
              ? t("keepRememberedDialog.keepBranchesTheRemotesNoLongerHave", { branches: t("count.branch", { count: list.length }) })
              : t("keepRememberedDialog.keepBranchesRemoteNoLongerHas", { branches: t("count.branch", { count: list.length }), remote })
      }
      wide
      error={error}
      onCancel={onCancel}
      buttons={
        list.length === 0 ? (
          <Button kind="secondary" onClick={onCancel}>
            {t("common.close")}
          </Button>
        ) : (
          <>
            <Button kind="secondary" onClick={() => onForget(references)}>
              {t("keepRememberedDialog.forgetThem", { count: list.length })}
            </Button>
            <Button kind="primary" onClick={() => onKeep(references)}>
              {t("keepRememberedDialog.keepThemAsBranches", { count: list.length })}
            </Button>
          </>
        )
      }
    >
      {found && list.length === 0 ? (
        <p className="hint">{t("keepRememberedDialog.theresNothingToKeepTheirWork")}</p>
      ) : (
        found && (
          <>
            <p>
              {why} {keep}
            </p>
            <ul className="prune-list keep-remembered-list">
              {list.map((branch) => (
                <li key={branch.reference} className="prune-row">
                  <div className="prune-line">
                    <span className="prune-main">
                      <span className="prune-top">
                        <span className="ref-pill">
                          <BranchIcon size={12} />
                          <span className="ref-name">{`${branch.remote}/${branch.name}`}</span>
                        </span>
                        {branch.commits > 0 ? (
                          <Chip className="prune-tag idle" title={t("keepRememberedDialog.commitsNotOnAnyBranchTag", { commits: t("count.commit", { count: branch.commits }) })}>
                            {t("keepRememberedDialog.commitsOnlyThere", { commits: t("count.commit", { count: branch.commits }) })}
                          </Chip>
                        ) : (
                          <Chip className="prune-tag idle" title={t("keepRememberedDialog.itsCommitsAreAllOnOther")}>
                            {t("keepRememberedDialog.commitsOnOtherBranchesToo")}
                          </Chip>
                        )}
                      </span>
                      <span className="prune-summary">{branch.summary}</span>
                    </span>
                    <span className="prune-when">{compactTime(branch.time)}</span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )
      )}
    </Dialog>
  );
}
