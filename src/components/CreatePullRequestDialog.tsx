import { useEffect, useState } from "react";
import { createPullRequest, newRequestInfo, type Forge, type NewRequestInfo, type PullRequest } from "../api";
import { forgeSite, requestNoun, suggestRequest } from "../lib/pullRequests";
import { Dialog } from "./Dialog";
import { Loader } from "./Loader";
import { MarkdownField } from "./MarkdownField";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";

interface Props {
  repoPath: string;
  /** The branch's name on the remote, and the local branch (if there is one). */
  branch: string;
  local: string | null;
  /** The local branch is the checked-out one, so it can be pushed from here. */
  checkedOut: boolean;
  /** The site's own page for opening it, when there is one. */
  browserUrl: string | null;
  onCancel: () => void;
  onCreated: (pr: PullRequest) => void;
  openUrl: (url: string) => void;
  /** Push the checked-out branch; resolves to whether it worked. */
  push: () => Promise<boolean>;
  /** Open Settings at the site's section, to sign in. */
  signIn: (forge: Forge) => void;
}

/** Whether the site can be asked for `owner`'s review: people, and teams except on GitLab and Bitbucket (not email addresses). */
function canAsk(owner: string, forge: NewRequestInfo["forge"]): boolean {
  return owner.startsWith("@") && ((forge !== "gitlab" && forge !== "bitbucket") || !owner.includes("/"));
}

/**
 * Open a pull request (or a GitLab merge request) for a branch without leaving the app:
 * its title and description (suggested from its commits), the branch to merge it into,
 * and whether it's a draft. Without a token for the site, it's opened in the browser.
 */
export function CreatePullRequestDialog({ repoPath, branch, local, checkedOut, browserUrl, onCancel, onCreated, openUrl, push, signIn }: Props) {
  const [info, setInfo] = useState<NewRequestInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState("");
  const [draft, setDraft] = useState(false);
  const [pushFirst, setPushFirst] = useState(true);
  // The owners of the files it changes to ask for a review: those the site can ask.
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [running, setRunning] = useState<"push" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    newRequestInfo(repoPath, branch, local)
      .then((found) => {
        if (!current) return;
        setInfo(found);
        const suggested = suggestRequest(branch, found.commits);
        setTitle(suggested.title);
        setBody(suggested.body);
        setBase(found.base ?? found.bases.find((name) => name !== branch) ?? "");
        setReviewers(found.owners.filter((owner) => canAsk(owner, found.forge)));
      })
      .catch((e) => current && setLoadError(String(e)));
    return () => {
      current = false;
    };
  }, [repoPath, branch, local]);

  const noun = requestNoun(info?.forge);
  const site = info ? forgeSite(info.forge, browserUrl ?? "") : "";
  const unpushed = info ? (info.onRemote ? info.unpushed : Math.max(info.unpushed, 1)) : 0;
  // A branch not on the remote yet can only be opened once it's pushed.
  const mustPush = Boolean(info && !info.onRemote);
  const willPush = Boolean(info && checkedOut && unpushed > 0 && (pushFirst || mustPush));
  const blocked = mustPush && !checkedOut;
  const canCreate = Boolean(info?.signedIn && title.trim() && base && base !== branch && !blocked && running === null);

  const create = async () => {
    if (!canCreate) return;
    setError(null);
    if (willPush) {
      setRunning("push");
      if (!(await push())) {
        setRunning(null);
        setError(t("createPullRequestDialog.couldntPushLocalSeeTheMessage", { local }));
        return;
      }
    }
    setRunning("create");
    try {
      onCreated(await createPullRequest(repoPath, { branch, base, title: title.trim(), body, draft, reviewers }));
    } catch (e) {
      setError(String(e));
      setRunning(null);
    }
  };

  const browserButton = browserUrl && (
    <Button kind="secondary" onClick={() => openUrl(browserUrl)} disabled={running !== null} data-url={browserUrl}>
      {t("createPullRequestDialog.openOnSiteInstead", { site })}
    </Button>
  );

  if (loadError) {
    return (
      <Dialog
        title={t("createPullRequestDialog.newPullRequest")}
        error={loadError}
        onCancel={onCancel}
        buttons={
          <>
            <Button kind="secondary" onClick={onCancel}>
              {t("common.close")}
            </Button>
            {browserUrl && (
              <Button kind="primary" onClick={() => openUrl(browserUrl)} data-url={browserUrl}>
                {t("createPullRequestDialog.openInTheBrowser")}
              </Button>
            )}
          </>
        }
      >
        <p>{t("createPullRequestDialog.couldntGetReadyToOpenIt")}</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={t("createPullRequestDialog.newNoun", { noun })}
      error={error}
      busy={running !== null}
      wide
      className="request-dialog"
      onCancel={onCancel}
      buttons={
        <>
          {browserButton}
          <span className="spacer" />
          <Button kind="secondary" onClick={onCancel} disabled={running !== null}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={() => void create()} disabled={!canCreate}>
            {running === "push" ? t("createPullRequestDialog.pushingLocal", { local }) : running === "create" ? t("createPullRequestDialog.opening") : `${willPush ? t("createPullRequestDialog.pushAndOpen") : t("common.open")} ${noun}`}
          </Button>
        </>
      }
    >
      {!info ? (
        <Loader size={56} title={t("createPullRequestDialog.readingItsCommits")} />
      ) : (
        <form
          className="dialog-form"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <div className="request-branches">
            <span className="request-branch mono" title={`${info.remote}/${branch}`}>
              {branch}
            </span>
            <span className="request-into">{t("createPullRequestDialog.into")}</span>
            <select className="text-input mono request-base" value={base} onChange={(event) => setBase(event.target.value)} aria-label={t("createPullRequestDialog.theBranchToMergeItInto")}>
              {info.bases
                .filter((name) => name !== branch)
                .map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
            </select>
            {info.commits.length > 0 && <span className="request-commits">{t("count.commit", { count: info.commits.length })}</span>}
          </div>
          <Field label={t("createPullRequestDialog.title")}>
            <input className="text-input" value={title} onChange={(event) => setTitle(event.target.value)} autoFocus spellCheck />
          </Field>
          <Field label={t("common.description")}>
            <MarkdownField
              className="request-body"
              rows={8}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder={t("createPullRequestDialog.whatItChangesAndWhyHow")}
            />
          </Field>
          <label className="checkbox">
            <input type="checkbox" checked={draft} onChange={(event) => setDraft(event.target.checked)} />
            {t("createPullRequestDialog.draftNotReadyForReviewYet")}
          </label>
          {info.owners.length > 0 && (
            <div className="request-owners" role="group" aria-label={t("createPullRequestDialog.askForReviews")}>
              <span className="request-owners-label">{t("createPullRequestDialog.askTheOwnersOfTheFiles")}</span>
              <div className="request-owner-list">
                {info.owners.slice(0, 12).map((owner) => {
                  const askable = canAsk(owner, info.forge);
                  return (
                    <label
                      key={owner}
                      className="checkbox"
                      title={
                        askable
                          ? undefined
                          : owner.includes("/") && (info.forge === "gitlab" || info.forge === "bitbucket")
                            ? t("createPullRequestDialog.valueCantAskAGroup", { value: info.forge === "gitlab" ? "GitLab" : "Bitbucket" })
                            : t("createPullRequestDialog.onlyPeopleWithAnAccountCan")
                      }
                    >
                      <input
                        type="checkbox"
                        disabled={!askable}
                        checked={reviewers.includes(owner)}
                        onChange={(event) => setReviewers((now) => (event.target.checked ? [...now, owner] : now.filter((name) => name !== owner)))}
                      />
                      <span className="mono">{owner}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          {checkedOut && unpushed > 0 && (
            <label className="checkbox">
              <input type="checkbox" checked={pushFirst || mustPush} disabled={mustPush} onChange={(event) => setPushFirst(event.target.checked)} />
              {mustPush ? t("createPullRequestDialog.pushLocalToRemoteFirstIt", { local, remote: info.remote }) : t("createPullRequestDialog.pushLocalSNewcommitsFirst", { local, newCommits: t("count.newCommit", { count: unpushed }) })}
            </label>
          )}
          {!checkedOut && local && unpushed > 0 && (
            <p className="dialog-note-line">
              {mustPush
                ? t("createPullRequestDialog.localIsntOnRemoteYetCheck", { local, remote: info.remote })
                : t("createPullRequestDialog.commitsOfLocalArentPushedYet", { commits: t("count.commit", { count: unpushed }), local })}
            </p>
          )}
          {!info.signedIn && (
            <p className="dialog-note-line request-sign-in">
              {info.forge !== "gitlab" ? (
                <>
                  {t("createPullRequestDialog.toOpenItFromHereSign", { site })}{" "}
                  <Button type="button" kind="link" onClick={() => signIn(info.forge)}>
                    {t("createPullRequestDialog.signIn")}
                  </Button>
                </>
              ) : (
                t("createPullRequestDialog.gitHasNoTokenForThis")
              )}
            </p>
          )}
          <button type="submit" hidden />
        </form>
      )}
    </Dialog>
  );
}
