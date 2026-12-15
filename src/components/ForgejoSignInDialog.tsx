import { useState } from "react";
import { signInToForgejo, type ForgejoAccount, type ForgejoStatus } from "../api";
import { forgejoName } from "../app/useAccounts";
import { openInBrowser } from "../lib/weblinks";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

const CREDENTIAL_MANAGER_URL = "https://gh.io/gcm";

/** "https://Git.Example.org/" → "git.example.org" (the server checks it properly). */
const cleanHost = (text: string) =>
  text
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase();

/** The server's page for making an access token. */
export const newForgejoTokenUrl = (host: string) => `https://${host}/user/settings/applications`;

interface Props {
  /** The server to sign in to, or "" for one to type. */
  host: string;
  status: ForgejoStatus | null;
  /** You're signed in to another account there already, which stays signed in. */
  another?: boolean;
  onCancel: () => void;
  onDone: (account: ForgejoAccount, host: string) => void;
}

/** Sign in to Codeberg, or another server running Forgejo or Gitea, with an access token. */
export function ForgejoSignInDialog({ host: startHost, status, another = false, onCancel, onDone }: Props) {
  const [host, setHost] = useState(startHost);
  const [token, setToken] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const server = cleanHost(host);
  // A server already chosen: its name in the title, and no field to change it.
  const fixed = startHost !== "";

  const signIn = async () => {
    if (running || !server || !token.trim()) return;
    setRunning(true);
    setError(null);
    try {
      onDone(await signInToForgejo(server, token), server);
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };

  return (
    <Dialog
      title={fixed ? (another ? t("forgejoSignInDialog.signInToAnotherForgejonameAccount", { forgejoName: forgejoName(startHost) }) : t("forgejoSignInDialog.signInToForgejoname", { forgejoName: forgejoName(startHost) })) : t("forgejoSignInDialog.signInToAForgejoServer")}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={signIn} disabled={running || !server || !token.trim()}>
            {running ? t("common.checking") : t("common.signIn")}
          </Button>
        </>
      }
    >
      {another && fixed ? (
        <p>
          {t("forgejoSignInDialog.yourOtherForgejonameAccountStaysSigned", { forgejoName: forgejoName(startHost) })}
        </p>
      ) : (
        <p>
          {t("forgejoSignInDialog.withYourSignInForgeGitLists")}
        </p>
      )}
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void signIn();
        }}
      >
        {!fixed && (
          <Field label={t("forgejoSignInDialog.server")}>
            <input
              className="text-input"
              value={host}
              onChange={(event) => {
                setHost(event.target.value);
                setError(null);
              }}
              placeholder={t("forgejoSignInDialog.likeGitExampleOrg")}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              autoFocus
              disabled={running}
            />
          </Field>
        )}
        <Field label={t("forgejoSignInDialog.accessToken")}>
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
            autoFocus={fixed}
            disabled={running}
          />
        </Field>
        <p className="hint">
          {tx("forgejoSignInDialog.linkWithReadAndWrite", {
            link: (
              <Button type="button" kind="link" onClick={() => server && openInBrowser(newForgejoTokenUrl(server))} disabled={!server} data-url={server ? newForgejoTokenUrl(server) : undefined}>
                {t("forgejoSignInDialog.makeATokenOnValue", { value: server ? forgejoName(server) : t("forgejoSignInDialog.theServer") })}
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
