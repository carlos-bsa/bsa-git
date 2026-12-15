import { useState } from "react";
import { signInToGitHub, signInToGitHubWithBrowser, type GitHubAccount, type GitHubStatus } from "../api";
import { openInBrowser } from "../lib/weblinks";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** GitHub's page for making a classic token that can read and push private repositories. */
export const NEW_TOKEN_URL = "https://github.com/settings/tokens/new?description=ForgeGIT&scopes=repo";
const CREDENTIAL_MANAGER_URL = "https://gh.io/gcm";

interface Props {
  status: GitHubStatus | null;
  /** You're signed in to another account there already, which stays signed in. */
  another?: boolean;
  onCancel: () => void;
  onDone: (account: GitHubAccount) => void;
}

/**
 * Sign in to GitHub: in the browser with Git Credential Manager, or with a token. Another
 * account, beside one signed in already, signs in with a token.
 */
export function GitHubSignInDialog({ status, another = false, onCancel, onDone }: Props) {
  const browser = Boolean(status?.browserSignIn) && !another;
  const [token, setToken] = useState("");
  const [running, setRunning] = useState<"browser" | "token" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const signIn = async (how: "browser" | "token") => {
    if (running || (how === "token" && !token.trim())) return;
    setRunning(how);
    setError(null);
    try {
      onDone(how === "browser" ? await signInToGitHubWithBrowser() : await signInToGitHub(token));
    } catch (e) {
      setError(String(e));
      setRunning(null);
    }
  };

  return (
    <Dialog
      title={another ? t("gitHubSignInDialog.signInToAnotherGithubAccount") : t("gitHubSignInDialog.signInToGithub")}
      error={error}
      busy={running !== null}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running !== null}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={() => signIn("token")} disabled={running !== null || !token.trim()}>
            {running === "token" ? t("common.checking") : t("common.signIn")}
          </Button>
        </>
      }
    >
      {another ? (
        <p>
          {t("gitHubSignInDialog.yourOtherGithubAccountStaysSigned")}
        </p>
      ) : (
        <p>
          {t("gitHubSignInDialog.withYourGithubSignInForgeGit")}
        </p>
      )}
      {browser && (
        <div className="sign-in-browser">
          <Button kind="outline" onClick={() => signIn("browser")} disabled={running !== null}>
            <span className="button-label">{running === "browser" ? t("gitHubSignInDialog.waitingForTheBrowser") : t("gitHubSignInDialog.signInWithBrowser")}</span>
          </Button>
          <span className="hint">{t("gitHubSignInDialog.withGitCredentialManager")}</span>
        </div>
      )}
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          signIn("token");
        }}
      >
        <Field label={browser ? t("gitHubSignInDialog.orAPersonalAccessToken") : t("gitHubSignInDialog.personalAccessToken")}>
          <input
            className="text-input"
            type="password"
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              setError(null);
            }}
            placeholder={t("gitHubSignInDialog.ghpOrGithubPat")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            autoFocus={!browser}
            disabled={running !== null}
          />
        </Field>
        <p className="hint">
          {tx("gitHubSignInDialog.linkWithTheRepoScope", {
            link: (
              <Button type="button" kind="link" onClick={() => openInBrowser(NEW_TOKEN_URL)} data-url={NEW_TOKEN_URL}>
                {t("gitHubSignInDialog.makeATokenOnGithub")}
              </Button>
            ),
          })}
        </p>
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
