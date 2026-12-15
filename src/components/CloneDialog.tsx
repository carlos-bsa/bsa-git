import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { cancelAction, cloneRepository, errorKind, onProgress, type CloneOptions, type Progress } from "../api";
import { useStoredState } from "../lib/settings";
import type { Accounts, Forge } from "../app/useAccounts";
import { AccountChips } from "./AccountChips";
import { Dialog } from "./Dialog";
import { ProgressBars, ProgressText } from "./ProgressStrip";
import { YourRepositories, type ListedRepo } from "./YourRepositories";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";

interface Props {
  onCancel: () => void;
  /** Cloned into `path`: open it. */
  onDone: (path: string) => void;
  /** Who's signed in, for picking one of your repositories. */
  accounts: Accounts;
  onSignIn: (forge: Forge, host?: string) => void;
}

/** "https://github.com/owner/repo.git" → "repo". */
export function repoNameFromUrl(url: string): string {
  const trimmed = url.trim().replace(/[/\\]+$/, "").replace(/\.git$/, "");
  const last = trimmed.split(/[/\\:]/).pop() ?? "";
  return last.replace(/[^\w.-]/g, "-");
}

/** "Content/Maps, Source\nDocs" → ["Content/Maps", "Source", "Docs"]. */
export function parseFolders(text: string): string[] {
  return text
    .split(/[\n,]/)
    .map((folder) => folder.trim().replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);
}

/** How much history to download. */
const DEPTHS: { label: string; depth: number | null }[] = [
  { label: t("cloneDialog.allOfIt"), depth: null },
  { label: t("cloneDialog.theLast1000Commits"), depth: 1000 },
  { label: t("cloneDialog.theLast100Commits"), depth: 100 },
  { label: t("cloneDialog.onlyTheLatestCommit"), depth: 1 },
];

/** Joins a folder and a name for display, with the separator the folder already uses. */
function join(folder: string, name: string) {
  const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return folder.endsWith(separator) ? folder + name : folder + separator + name;
}

/** Clone a repository from an address into a new folder, then open it. */
export function CloneDialog({ onCancel, onDone, accounts, onSignIn }: Props) {
  const [url, setUrl] = useState("");
  const [parent, setParent] = useStoredState<string>("clone.parent", "");
  const [name, setName] = useState("");
  /** The name follows the address until it's edited by hand. */
  const [nameEdited, setNameEdited] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);
  // For big repositories: download less.
  const [showOptions, setShowOptions] = useState(false);
  const [skipLfs, setSkipLfs] = useState(false);
  const [folders, setFolders] = useState("");
  const [depth, setDepth] = useState<number | null>(null);
  const [submodules, setSubmodules] = useState(true);
  const signedIn = accounts.signedIn.some((account) => !account.rejected);
  // The repository picked from yours: the clone signs in as the account it's listed for.
  const [listed, setListed] = useState<ListedRepo | null>(null);

  useEffect(() => {
    if (!nameEdited) setName(repoNameFromUrl(url));
  }, [url, nameEdited]);

  const choose = async () => {
    const folder = await open({ directory: true, multiple: false, title: t("cloneDialog.cloneIntoWhichFolder") }).catch(() => null);
    if (typeof folder === "string") setParent(folder);
  };

  const clone = async () => {
    if (!url.trim() || !parent || !name.trim() || running) return;
    setRunning(true);
    setError(null);
    setProgress(null);
    const stop = await onProgress(setProgress).catch(() => undefined);
    try {
      // With more than one account on its site, the clone keeps the one it was listed for.
      const account = listed && listed.url === url.trim() && listed.severalOnSite ? listed.account : null;
      const signInAs = account ? [{ host: account.host, user: account.user, login: account.login }] : [];
      const options: CloneOptions = { skipLfs, folders: parseFolders(folders), depth, submodules, signInAs };
      const path = await cloneRepository(url.trim(), parent, name.trim(), options);
      onDone(path);
    } catch (e) {
      setError(errorKind(e)?.kind === "cancelled" ? null : String(e));
      setRunning(false);
    } finally {
      stop?.();
    }
  };

  return (
    <Dialog
      title={t("cloneDialog.cloneARepository")}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        running ? (
          <Button kind="secondary" onClick={() => cancelAction().catch(() => {})}>
            {t("common.cancel")}
          </Button>
        ) : (
          <>
            <Button kind="secondary" onClick={onCancel}>
              {t("common.cancel")}
            </Button>
            <Button kind="primary" onClick={clone} disabled={!url.trim() || !parent || !name.trim()}>
              {t("cloneDialog.clone")}
            </Button>
          </>
        )
      }
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          clone();
        }}
      >
        {signedIn ? (
          <Field group label={t("common.yourRepositories")}>
            <YourRepositories
              accounts={accounts}
              picked={url.trim()}
              onPick={(repo) => {
                setListed(repo);
                setUrl(repo.url);
                setNameEdited(false);
                setError(null);
              }}
            />
            {!running && <AccountChips accounts={accounts} onSignIn={onSignIn} />}
          </Field>
        ) : (
          !running && (
            <div className="field clone-sign-in">
              <span>{t("cloneDialog.signInToPickOneOf")}</span>
              <AccountChips accounts={accounts} onSignIn={onSignIn} />
            </div>
          )
        )}
        <Field label={signedIn ? t("cloneDialog.orItsAddress") : t("cloneDialog.address")}>
          <input
            className="text-input"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setError(null);
            }}
            placeholder={t("cloneDialog.httpsGithubComOwnerRepoGit")}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus={!signedIn}
            disabled={running}
          />
        </Field>
        <Field group label={t("cloneDialog.into")}>
          <div className="field-row">
            <input className="text-input" value={parent} readOnly placeholder={t("cloneDialog.chooseAFolder")} onClick={choose} disabled={running} />
            <Button type="button" kind="secondary" onClick={choose} disabled={running}>
              {t("common.choose")}
            </Button>
          </div>
        </Field>
        <Field label={t("cloneDialog.folderName")}>
          <input
            className="text-input"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setNameEdited(true);
            }}
            spellCheck={false}
            disabled={running}
          />
        </Field>
        {parent && name.trim() && <p className="hint">{t("cloneDialog.theRepositoryWillBeInJoin", { join: join(parent, name.trim()) })}</p>}
        <label className="checkbox clone-submodules">
          <input type="checkbox" checked={submodules} onChange={(event) => setSubmodules(event.target.checked)} disabled={running} />
          {t("cloneDialog.alsoCloneItsSubmodulesIfIt")}
        </label>
        {showOptions ? (
          <fieldset className="clone-options" disabled={running}>
            <legend>{t("cloneDialog.forBigRepositories")}</legend>
            <label className="checkbox">
              <input type="checkbox" checked={skipLfs} onChange={(event) => setSkipLfs(event.target.checked)} />
              {t("cloneDialog.downloadGitLfsFilesLater")}
            </label>
            <p className="hint checkbox-hint">{t("cloneDialog.theyArriveAsSmallPointerFiles")}</p>
            <Field label={t("cloneDialog.onlyTheseFolders")}>
              <input
                className="text-input"
                value={folders}
                onChange={(event) => setFolders(event.target.value)}
                placeholder={t("cloneDialog.everythingOrLikeContentMapsSource")}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
              />
            </Field>
            {parseFolders(folders).length > 0 && (
              <p className="hint">{t("cloneDialog.otherFoldersArentCheckedOutAnd")}</p>
            )}
            <Field label={t("cloneDialog.history")}>
              <select
                className="text-input"
                value={depth ?? ""}
                onChange={(event) => setDepth(event.target.value ? Number(event.target.value) : null)}
              >
                {DEPTHS.map((choice) => (
                  <option key={choice.label} value={choice.depth ?? ""}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </Field>
          </fieldset>
        ) : (
          !running && (
            <Button type="button" kind="link" className="clone-options-toggle" onClick={() => setShowOptions(true)}>
              {t("cloneDialog.optionsForBigRepositories")}
            </Button>
          )
        )}
        {running && (
          <div className="clone-progress">
            <ProgressText label={t("cloneDialog.cloning")} progress={progress} />
            <ProgressBars progress={progress} />
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
