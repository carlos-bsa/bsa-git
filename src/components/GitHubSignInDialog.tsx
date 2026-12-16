import { useEffect, useState } from "react";
import {
  cancelGitHubDeviceSignIn,
  finishGitHubDeviceSignIn,
  signInToGitHub,
  signInToGitHubWithBrowser,
  startGitHubDeviceSignIn,
  type DeviceSignIn,
  type GitHubAccount,
  type GitHubStatus,
} from "../api";
import { copyText } from "../lib/clipboard";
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
 * Sign in to GitHub: in the browser with a code to approve there (ForgeGIT's OAuth app, for
 * any account), else with Git Credential Manager (the first account only), or with a token.
 */
export function GitHubSignInDialog({ status, another = false, onCancel, onDone }: Props) {
  const device = Boolean(status?.deviceSignIn);
  const browser = !device && Boolean(status?.browserSignIn) && !another;
  const [token, setToken] = useState("");
  const [running, setRunning] = useState<"browser" | "device" | "token" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<DeviceSignIn | null>(null);

  // A sign-in still waiting when the dialog closes stops waiting.
  useEffect(() => () => void cancelGitHubDeviceSignIn().catch(() => {}), []);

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

  const signInWithCode = async () => {
    if (running) return;
    setRunning("device");
    setError(null);
    try {
      const started = await startGitHubDeviceSignIn();
      setCode(started);
      await copyText(started.userCode).catch(() => {});
      openInBrowser(started.verificationUri);
      onDone(await finishGitHubDeviceSignIn(started));
    } catch (e) {
      setError(String(e));
      setCode(null);
      setRunning(null);
    }
  };

  const cancel = () => {
    if (running === "device") void cancelGitHubDeviceSignIn().catch(() => {});
    onCancel();
  };

  return (
    <Dialog
      title={another ? t("gitHubSignInDialog.signInToAnotherGithubAccount") : t("gitHubSignInDialog.signInToGithub")}
      error={error}
      busy={running !== null && running !== "device"}
      onCancel={cancel}
      buttons={
        <>
          <Button kind="secondary" onClick={cancel} disabled={running !== null && running !== "device"}>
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
      {device && (
        <div className="sign-in-browser">
          <Button kind="primary" onClick={signInWithCode} disabled={running !== null}>
            <span className="button-label">{running === "device" ? t("gitHubSignInDialog.waitingForTheBrowser") : t("gitHubSignInDialog.signInWithGithub")}</span>
          </Button>
          <span className="hint">{t("gitHubSignInDialog.opensGithubInYourBrowser")}</span>
        </div>
      )}
      {code && (
        <div className="device-code">
          <p className="hint">{t("gitHubSignInDialog.enterThisCodeOnGithub")}</p>
          <div className="device-code-value">
            <code>{code.userCode}</code>
            <Button type="button" kind="link" onClick={() => void copyText(code.userCode)}>
              {t("gitHubSignInDialog.copyTheCode")}
            </Button>
            <Button type="button" kind="link" onClick={() => openInBrowser(code.verificationUri)} data-url={code.verificationUri}>
              {t("gitHubSignInDialog.openGithubAgain")}
            </Button>
          </div>
          <p className="hint">{t("gitHubSignInDialog.itsCopiedPasteItOnThePage")}</p>
        </div>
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
        <Field label={browser || device ? t("gitHubSignInDialog.orAPersonalAccessToken") : t("gitHubSignInDialog.personalAccessToken")}>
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
            autoFocus={!browser && !device}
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
