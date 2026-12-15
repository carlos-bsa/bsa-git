import { useEffect, useState, type ReactNode } from "react";
import { initRepository, unseenCommits, upstreamChoices, type Action, type CommitRow, type UnseenCommits, type UpstreamChoices } from "../api";
import { ErrorBanner, type ErrorChoice } from "../components/ErrorBanner";
import { byWhom, explainError, gitHeadline, type ErrorFix } from "../lib/explainError";
import { relativeTime, shortId } from "../lib/format";
import type { Running } from "./constants";
import type { RepoError } from "./useRepository";
import { useOpenRepository } from "./OpenRepository";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  error: RepoError;
  /** The checked-out commit's row, for a new branch from it. */
  head: CommitRow | undefined;
  running: Running;
  onDismiss: () => void;
}

/**
 * The last error, in plain words when it's one git often gives, with what can be done about
 * it. A force push that stopped for someone else's commits lists them.
 */
export function RepoErrorBanner({ error, head, running, onDismiss }: Props) {
  const { snapshot, act, openDialog, openTab: openWorktree, goTo, notify } = useOpenRepository();
  const branch = snapshot.headBranch ?? "HEAD";
  const upstream = snapshot.upstream?.name ?? null;
  // A safe force push stopped for commits someone else pushed: the push fetched them, to
  // be listed here.
  const stale = error.kind?.kind === "staleLease";
  const [unseen, setUnseen] = useState<UnseenCommits | null>(null);
  useEffect(() => {
    if (!stale || !upstream) return;
    let live = true;
    unseenCommits(snapshot.path, upstream, error.upstreamWas ?? null)
      .then((found) => live && setUnseen(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [stale, snapshot.path, upstream, error.upstreamWas, error.message]);

  // The branch's remote branch is gone: what it could go with instead.
  const gone = error.kind?.kind === "upstreamGone";
  const [others, setOthers] = useState<UpstreamChoices | null>(null);
  useEffect(() => {
    if (!gone || !snapshot.headBranch) return;
    let live = true;
    upstreamChoices(snapshot.path, snapshot.headBranch)
      .then((found) => live && setOthers(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [gone, snapshot.path, snapshot.headBranch, error.message]);

  // Whose commits they are: who pushed them isn't known (a merge brings in others' commits).
  const by = unseen ? byWhom(unseen.commits.map((commit) => commit.author), unseen.count > unseen.commits.length) : null;
  const explained = explainError(error.kind ?? null, { branch, upstream, unseen: unseen && unseen.count > 0 ? { count: unseen.count, by } : null });
  const headline = explained?.headline ?? gitHeadline(error.message);
  const busy = running !== null;

  const choice = (fix: ErrorFix): ErrorChoice | null => {
    switch (fix) {
      case "sync":
        return {
          label: t("common.sync"),
          says: (
            <>
              {tx("repoErrorBanner.getTheirCommitsThenPushYours", { bold: <b>{t("repoErrorBanner.nothingIsLost")}</b> })}
            </>
          ),
          run: () => act({ kind: "sync" }),
          disabled: busy,
        };
      case "forcePush":
        return {
          label: t("repoErrorBanner.forcePush"),
          says: (
            <>
              {tx("repoErrorBanner.replaceValueWithYourBranchBold", { value: upstream ?? t("repoErrorBanner.theRemoteBranch"), branch, bold: <b>{t("repoErrorBanner.theirCommitsAreRemovedFromIt")}</b> })}
            </>
          ),
          run: () => openDialog({ kind: "forcePush" }),
          disabled: busy,
        };
      case "forcePushAnyway":
        return {
          label: t("repoErrorBanner.forcePushAnyway"),
          says: (
            <>
              {tx("repoErrorBanner.replaceThemWithYourBranchBold", { count: unseen?.count ?? 0, branch, bold: <b>{t("repoErrorBanner.theyreRemovedFromValue", { count: unseen?.count, value: upstream ?? t("repoErrorBanner.theRemoteBranch") })}</b> })}
            </>
          ),
          run: () => openDialog({ kind: "forcePush", overwrite: true }),
          disabled: busy,
        };
      case "showUnseen": {
        const newest = unseen?.commits[0];
        return newest
          ? { label: t("repoErrorBanner.showThem", { count: unseen.count }), says: t("repoErrorBanner.goToTheNewestInThe", { count: unseen.count }), run: () => goTo(newest.id) }
          : null;
      }
      case "retry":
        return error.action
          ? { label: t("common.tryAgain"), says: t("repoErrorBanner.runItAgain"), run: () => act(error.action!), disabled: busy }
          : null;
      case "push":
        return {
          label: t("common.push"),
          says: t("repoErrorBanner.pushBranchWhichLinksItTo", { branch }),
          run: () => act({ kind: "push", force: false }),
          disabled: busy,
        };
      case "stash":
        return error.retry ? stashChoice(error.retry) : null;
      case "newBranch":
        return head
          ? {
              label: t("repoErrorBanner.newBranch"),
              says: t("repoErrorBanner.makeABranchForYourCommits"),
              run: () => openDialog({ kind: "newBranch", target: head }),
              disabled: busy,
            }
          : null;
      case "useUpstream": {
        const suggested = others?.suggested;
        if (!suggested || !others) return null;
        const why = suggested === others.defaultBranch ? t("repoErrorBanner.itsRemoteSMainBranch", { remote: others.remote }) : t("repoErrorBanner.itHasTheSameNameAs", { branch });
        return {
          label: t("repoErrorBanner.useSuggested", { suggested }),
          says: t("repoErrorBanner.pullFromAndPushToSuggested", { suggested, why, value: others.suggestedHasAll ? t("repoErrorBanner.andHasEverythingGoneHad", { gone: others.gone }) : "." }),
          run: () => act({ kind: "setUpstream", branch, upstream: suggested }),
          disabled: busy,
        };
      }
      case "chooseUpstream":
        return {
          label: others?.suggested ? t("repoErrorBanner.chooseAnother") : t("common.choose"),
          says: t("repoErrorBanner.pickWhichOfValueSBranches", { value: others?.remote ?? t("common.theRemote"), branch }),
          run: () => openDialog({ kind: "chooseUpstream", branch }),
          disabled: busy,
        };
      case "pushBack":
        return {
          label: t("repoErrorBanner.pushBranch", { branch }),
          says: t("repoErrorBanner.putBranchBackOnValueAs", { branch, value: others?.remote ?? t("common.theRemote") }),
          run: () => act({ kind: "push", force: false }),
          disabled: busy,
        };
      case "moveToLfs":
        return { label: t("repoErrorBanner.moveIntoGitLfs"), says: t("repoErrorBanner.seeWhichFilesAreTooBig"), run: () => openDialog({ kind: "repoSize" }) };
      case "createRepository": {
        // A folder opened from outside (Explorer, say) that isn't a repository yet.
        const path = error.kind?.kind === "notARepository" ? error.kind.path : null;
        if (!path) return null;
        return {
          label: t("repoErrorBanner.createARepositoryHere"),
          says: t("repoErrorBanner.makeTheFolderAGitRepository"),
          run: () =>
            initRepository(path)
              .then((message) => {
                openWorktree(path);
                notify(message);
              })
              .catch((failed) => notify(String(failed))),
        };
      }
    }
  };
  const stashChoice = (retry: Action): ErrorChoice => ({
    label: t("repoErrorBanner.stashChangesAndRetry"),
    says: t("repoErrorBanner.putYourChangesAsideDoIt"),
    run: () => act(retry),
    disabled: busy,
  });

  const fixes = explained?.fixes ?? [];
  const choices = fixes.map(choice).filter((found): found is ErrorChoice => found !== null);
  // What the error came with, beyond what the words above offer.
  if (error.retry && !fixes.includes("stash")) choices.push(stashChoice(error.retry));
  if (error.anyway) {
    const anyway = error.anyway;
    choices.push({ label: t("repoErrorBanner.downloadAnyway"), says: t("repoErrorBanner.ifTheDiskFillsUpThe"), run: () => act(anyway), disabled: busy });
  }
  if (error.worktree) {
    const worktree = error.worktree;
    choices.push({ label: t("repoErrorBanner.openThatWorktree"), says: t("repoErrorBanner.itsCheckedOutInThatWorking"), run: () => openWorktree(worktree) });
  }

  let detail: ReactNode = explained?.detail;
  if (stale && unseen && unseen.count > 0) detail = `${explained?.detail ?? ""} ${t("repoErrorBanner.theseWouldBe", { count: unseen.count })}`;
  // git's own words, when there's more to them than the headline.
  const raw = error.message.trim() !== headline ? error.message.trim() : undefined;

  return (
    <ErrorBanner headline={headline} detail={detail} choices={choices} raw={raw} onDismiss={onDismiss}>
      {stale && unseen && unseen.count > 0 && (
        <ul className="error-commits">
          {unseen.commits.map((commit) => (
            <li key={commit.id}>
              <code>{shortId(commit.id)}</code>
              <strong>{commit.summary}</strong>
              <span>
                {commit.author}, {relativeTime(commit.time)}
              </span>
            </li>
          ))}
          {unseen.count > unseen.commits.length && <li className="error-commits-more">{t("repoErrorBanner.andCountMore", { count: unseen.count - unseen.commits.length })}</li>}
        </ul>
      )}
    </ErrorBanner>
  );
}
