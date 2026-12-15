import { useState } from "react";
import type { RepoSummary } from "../api";
import type { Accounts, Forge } from "../app/useAccounts";
import type { GitInstallState } from "../app/useGitInstall";
import type { RecentRepo } from "../lib/recent";
import { avatarColor } from "../lib/colors";
import { relativeTime } from "../lib/format";
import { modKey } from "../lib/platform";
import { AccountChips } from "./AccountChips";
import { GitNeededCard, GitOldNote } from "./GitNeeded";
import { BranchIcon, CloneIcon, CloseIcon, FolderIcon, Logo, NewRepoIcon, PinIcon, SearchIcon } from "./Icons";
import { LanguageButton } from "./LanguageButton";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { availableLanguages, t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  recent: RecentRepo[];
  /** Where each one stands now, by path, as they come in. */
  summaries: Map<string, RepoSummary>;
  /** The path being opened, while it loads. */
  opening: string | null;
  error: string | null;
  /** What can be done about the error, when something can: a button beside it. */
  errorChoice?: { label: string; run: () => void } | null;
  onPick: () => void;
  onClone: () => void;
  onCreate: () => void;
  onOpen: (path: string) => void;
  onForget: (path: string) => void;
  onPin: (path: string, pinned: boolean) => void;
  /** Who's signed in to GitHub, GitLab, Bitbucket and Forgejo servers, for the chips under the buttons. */
  accounts: Accounts;
  onSignIn: (forge: Forge, host?: string) => void;
  /** Where git is: when it isn't anywhere, that comes first. */
  git: GitInstallState;
}

/** Shown when no repository is open: open, clone or create one, or pick a recent one. */
export function Welcome({ recent, summaries, opening, error, errorChoice, onPick, onClone, onCreate, onOpen, onForget, onPin, accounts, onSignIn, git }: Props) {
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = recent.filter(
    (repo) => !needle || repo.name.toLowerCase().includes(needle) || repo.path.toLowerCase().includes(needle),
  );
  const pinned = shown.filter((repo) => repo.pinned);
  const others = shown.filter((repo) => !repo.pinned);

  const row = (repo: RecentRepo) => {
    const summary = summaries.get(repo.path);
    const missing = summary !== undefined && !summary.found;
    // The branch checked out now, or (until that's known) when it was last opened.
    const branch = summary?.found ? summary.branch : missing ? null : repo.branch;
    return (
    <li key={repo.path} className={missing ? "missing" : undefined}>
      <button
        className="recent-item"
        onClick={() => onOpen(repo.path)}
        disabled={opening !== null}
        title={missing ? t("welcome.theFolderIsntThereAnyMore") : repo.path}
      >
        <span className="recent-dot" style={{ background: avatarColor(repo.path) }} />
        <span className="recent-text">
          <span className="recent-name">
            {repo.name}
            {branch && (
              <span className="recent-branch">
                <BranchIcon size={11} />
                {branch}
              </span>
            )}
            {summary?.found && summary.branch === null && <span className="recent-branch">{t("welcome.detached")}</span>}
          </span>
          <span className="recent-path">{repo.path}</span>
        </span>
        <span className="recent-state">
          {missing && <Chip className="recent-chip missing">{t("welcome.folderNotFound")}</Chip>}
          {summary?.found && summary.conflicts > 0 && <Chip className="recent-chip conflicts">{t("count.conflict", { count: summary.conflicts })}</Chip>}
          {summary?.found && summary.changes > summary.conflicts && (
            <Chip className="recent-chip changes" title={t("welcome.filesWithUncommittedChanges", { files: t("count.file", { count: summary.changes }) })}>
              {t("count.change", { count: summary.changes - summary.conflicts })}
            </Chip>
          )}
          {summary?.found && (summary.ahead > 0 || summary.behind > 0) && (
            <Chip className="recent-chip sync" title={t("welcome.aheadToPushBehindToPull", { ahead: summary.ahead, behind: summary.behind, upstream: summary.upstream })}>
              {summary.ahead > 0 && <span>↑{summary.ahead}</span>}
              {summary.behind > 0 && <span>↓{summary.behind}</span>}
            </Chip>
          )}
          {repo.openedAt && <span className="recent-when">{relativeTime(repo.openedAt / 1000)}</span>}
        </span>
      </button>
      <Button
        kind="icon" className={`recent-pin${repo.pinned ? " pinned" : ""}`}
        onClick={() => onPin(repo.path, !repo.pinned)}
        title={repo.pinned ? t("welcome.unpin") : t("welcome.pinToTheTop")}
        aria-label={repo.pinned ? t("welcome.unpinReponame", { repoName: repo.name }) : t("welcome.pinReponame", { repoName: repo.name })}
      >
        <PinIcon size={14} />
      </Button>
      <Button
        kind="icon"
        onClick={() => onForget(repo.path)}
        title={t("welcome.removeFromRecent")}
        aria-label={t("welcome.removeReponameFromRecent", { repoName: repo.name })}
      >
        <CloseIcon size={14} />
      </Button>
    </li>
    );
  };

  if (opening) {
    const name = recent.find((repo) => repo.path === opening)?.name ?? opening.split(/[\\/]/).filter(Boolean).pop() ?? opening;
    return (
      <div className="welcome">
        <Loader title={t("welcome.openingName", { name })} detail={opening} />
      </div>
    );
  }

  return (
    <div className="welcome">
      <div className="welcome-card">
        <Logo size={92} tile />
        <h1>ForgeGIT</h1>
        <p className="tagline">{t("welcome.seeTheHistoryOfAGit")}</p>

        {git.missing && <GitNeededCard install={git} />}
        <div className="welcome-actions">
          <Button kind="primary" size="large" onClick={onPick} disabled={opening !== null}>
            <FolderIcon />
            {tx("welcome.openRepositoryKey", { key: <kbd><span className="chip-text">{`${modKey}O`}</span></kbd> })}
          </Button>
          <Button kind="secondary" size="large" onClick={onClone} disabled={opening !== null}>
            <CloneIcon />
            {t("welcome.clone")}
          </Button>
          <Button kind="secondary" size="large" onClick={onCreate} disabled={opening !== null}>
            <NewRepoIcon />
            {t("welcome.new")}
          </Button>
        </div>
        <AccountChips accounts={accounts} onSignIn={onSignIn} />
        {git.install?.old && <GitOldNote install={git} />}
        <p className="welcome-hint">{t("welcome.youCanAlsoDropAFolder")}</p>
        {availableLanguages().length > 1 && <LanguageButton />}

        {error && (
          <div className="error-banner welcome-error" role="alert">
            <span>{error}</span>
            {errorChoice && (
              <Button kind="secondary" size="small" onClick={errorChoice.run}>
                <span className="button-label">{errorChoice.label}</span>
              </Button>
            )}
          </div>
        )}

        {recent.length > 0 && (
          <section className="recent">
            <div className="recent-heading">
              <h2>{t("welcome.recent")}</h2>
              {recent.length > 5 && (
                <label className="recent-filter">
                  <SearchIcon size={12} />
                  <input
                    value={filter}
                    onChange={(event) => setFilter(event.target.value)}
                    placeholder={t("welcome.findARepository")}
                    spellCheck={false}
                    aria-label={t("welcome.findARecentRepository")}
                  />
                </label>
              )}
            </div>
            {shown.length === 0 && <div className="muted recent-none">{t("welcome.noRecentRepositoryMatchesFilter", { filter })}</div>}
            <ul>
              {pinned.map(row)}
              {pinned.length > 0 && others.length > 0 && <li className="recent-divider" role="separator" />}
              {others.map(row)}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
