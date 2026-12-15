import { useState } from "react";
import { signInToBitbucket, type BitbucketAccount, type BitbucketStatus } from "../api";
import { BITBUCKET_SCOPES, NEW_BITBUCKET_TOKEN_URL } from "../lib/bitbucket";
import { copyText } from "../lib/clipboard";
import { openInBrowser } from "../lib/weblinks";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

const CREDENTIAL_MANAGER_URL = "https://gh.io/gcm";

interface Props {
  status: BitbucketStatus | null;
  /** You're signed in to another account there already, which stays signed in. */
  another?: boolean;
  onCancel: () => void;
  onDone: (account: BitbucketAccount) => void;
}

/**
 * Sign in to Bitbucket with your Atlassian account's email and an API token. A note on how
 * git keeps the token (Git Credential Manager may not keep it) stays open until read.
 */
export function BitbucketSignInDialog({ status, another = false, onCancel, onDone }: Props) {
  const [email, setEmail] = useState(another ? "" : (status?.account?.email ?? ""));
  const [token, setToken] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [signedIn, setSignedIn] = useState<BitbucketAccount | null>(null);
  const ready = email.trim() !== "" && token.trim() !== "";

  const signIn = async () => {
    if (running || !ready) return;
    setRunning(true);
    setError(null);
    try {
      const account = await signInToBitbucket(email, token);
      if (account.gitNote) {
        setSignedIn(account);
        setRunning(false);
      } else onDone(account);
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };

  if (signedIn) {
    return (
      <Dialog
        title={t("bitbucketSignInDialog.signedInToBitbucketAsValue", { value: signedIn.username || signedIn.email })}
        onCancel={() => onDone(signedIn)}
        buttons={
          <Button kind="primary" onClick={() => onDone(signedIn)} autoFocus>
            {t("common.done")}
          </Button>
        }
      >
        <p>{t("bitbucketSignInDialog.forgeGitShowsYourPullRequestsAnd")}</p>
        <p className="hint warning">{signedIn.gitNote}</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      title={another ? t("bitbucketSignInDialog.signInToAnotherBitbucketAccount") : t("bitbucketSignInDialog.signInToBitbucket")}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={signIn} disabled={running || !ready}>
            {running ? t("common.checking") : t("common.signIn")}
          </Button>
        </>
      }
    >
      {another ? (
        <p>
          {t("bitbucketSignInDialog.yourOtherBitbucketAccountStaysSigned")}
        </p>
      ) : (
        <p>
          {t("bitbucketSignInDialog.withYourSignInForgeGitLists")}
        </p>
      )}
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void signIn();
        }}
      >
        <Field label={t("bitbucketSignInDialog.atlassianAccountEmail")}>
          <input
            className="text-input"
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setError(null);
            }}
            placeholder={t("common.youExampleCom")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus={!email}
            disabled={running}
          />
        </Field>
        <Field label={t("bitbucketSignInDialog.apiToken")}>
          <input
            className="text-input"
            type="password"
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              setError(null);
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            autoFocus={Boolean(email)}
            disabled={running}
          />
        </Field>
        <div className="hint">
          {tx("bitbucketSignInDialog.linkWithCreateApiToken", {
            link: (
              <Button type="button" kind="link" onClick={() => openInBrowser(NEW_BITBUCKET_TOKEN_URL)} data-url={NEW_BITBUCKET_TOKEN_URL}>
                {t("bitbucketSignInDialog.makeAnApiToken")}
              </Button>
            ),
          })}
          <ul className="token-scopes">
            {BITBUCKET_SCOPES.map((scope) => (
              <li key={scope}>
                <code>{scope}</code>
              </li>
            ))}
          </ul>
          <Button
            type="button"
            kind="link"
            onClick={() => {
              void copyText(BITBUCKET_SCOPES.join("\n")).then(() => setCopied(true));
            }}
          >
            {copied ? t("common.copied") : t("bitbucketSignInDialog.copyTheScopes")}
          </Button>
        </div>
        {status && !status.canKeepToken && (
          <p className="hint warning">
            {tx("common.gitHasNoCredentialHelperInstall", {
              install: (
                <Button type="button" kind="link" onClick={() => openInBrowser(CREDENTIAL_MANAGER_URL)} data-url={CREDENTIAL_MANAGER_URL}>
                  {t("common.installGitCredentialManager")}
                </Button>
              ),
            })}
          </p>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
