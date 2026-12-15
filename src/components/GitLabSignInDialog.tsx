import { useState } from "react";
import { signInToGitLab, signInToGitLabWithBrowser, type GitLabAccount, type GitLabStatus } from "../api";
import { openInBrowser } from "../lib/weblinks";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

const CREDENTIAL_MANAGER_URL = "https://gh.io/gcm";

/** "https://GitLab.example.com/" → "gitlab.example.com" (the server checks it properly). */
const cleanHost = (text: string) =>
  text
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();

/** GitLab's page for making a token that can use the API and push. */
export const newGitLabTokenUrl = (host: string) => `https://${host}/-/user_settings/personal_access_tokens?name=ForgeGIT&scopes=api,write_repository`;

interface Props {
  /** The server signed in to before (or gitlab.com). */
  host: string;
  status: GitLabStatus | null;
  /** You're signed in to another account there already, which stays signed in. */
  another?: boolean;
  onCancel: () => void;
  onDone: (account: GitLabAccount, host: string) => void;
}

/** Sign in to gitlab.com or your own GitLab: in the browser with Git Credential Manager, or with a token. */
export function GitLabSignInDialog({ host: startHost, status, another = false, onCancel, onDone }: Props) {
  // Git Credential Manager signs in to a server's first account only.
  const browser = Boolean(status?.browserSignIn) && !another;
  const [host, setHost] = useState(startHost);
  const [token, setToken] = useState("");
  const [running, setRunning] = useState<"browser" | "token" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const server = cleanHost(host);

  const signIn = async (how: "browser" | "token") => {
    if (running || !server || (how === "token" && !token.trim())) return;
    setRunning(how);
    setError(null);
    try {
      const account = how === "browser" ? await signInToGitLabWithBrowser(server) : await signInToGitLab(server, token);
      onDone(account, server);
    } catch (e) {
      setError(String(e));
      setRunning(null);
    }
  };

  return (
    <Dialog
      title={another ? t("gitLabSignInDialog.signInToAnotherGitlabAccount") : t("gitLabSignInDialog.signInToGitlab")}
      error={error}
      busy={running !== null}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running !== null}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={() => signIn("token")} disabled={running !== null || !server || !token.trim()}>
            {running === "token" ? t("common.checking") : t("common.signIn")}
          </Button>
        </>
      }
    >
      {another ? (
        <p>
          {t("gitLabSignInDialog.yourOtherGitlabAccountStaysSigned")}
        </p>
      ) : (
        <p>
          {t("gitLabSignInDialog.withYourGitlabSignInForgeGit")}
        </p>
      )}
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          signIn("token");
        }}
      >
        <Field label={t("gitLabSignInDialog.server")}>
          <input
            className="text-input"
            value={host}
            onChange={(event) => {
              setHost(event.target.value);
              setError(null);
            }}
            placeholder={t("gitLabSignInDialog.gitlabComOrYourCompanysLike")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            disabled={running !== null}
          />
        </Field>
        {browser && (
          <div className="sign-in-browser">
            <Button type="button" kind="outline" onClick={() => signIn("browser")} disabled={running !== null || !server}>
              <span className="button-label">{running === "browser" ? t("gitLabSignInDialog.waitingForTheBrowser") : t("gitLabSignInDialog.signInWithBrowser")}</span>
            </Button>
            <span className="hint">{t("gitLabSignInDialog.withGitCredentialManager")}</span>
          </div>
        )}
        <Field label={browser ? t("gitLabSignInDialog.orAPersonalAccessToken") : t("gitLabSignInDialog.personalAccessToken")}>
          <input
            className="text-input"
            type="password"
            value={token}
            onChange={(event) => {
              setToken(event.target.value);
              setError(null);
            }}
            placeholder={t("gitLabSignInDialog.glpat")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoComplete="off"
            autoFocus={!browser}
            disabled={running !== null}
          />
        </Field>
        <p className="hint">
          {tx("gitLabSignInDialog.linkWithTheApiAndWrite", {
            link: (
              <Button type="button" kind="link" onClick={() => server && openInBrowser(newGitLabTokenUrl(server))} disabled={!server} data-url={server ? newGitLabTokenUrl(server) : undefined}>
                {t("gitLabSignInDialog.makeATokenOnValue", { value: server || "GitLab" })}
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
