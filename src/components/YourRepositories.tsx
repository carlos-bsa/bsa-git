import { useEffect, useMemo, useRef, useState } from "react";
import { bitbucketRepositories, forgejoRepositories, gitHubRepositories, gitLabRepositories, type AccountRepo } from "../api";
import { accountsOn, avatarName, type Accounts, type SignedInAccount } from "../app/useAccounts";
import { relativeTime } from "../lib/format";
import { Avatar } from "./Avatar";
import { ChevronDownIcon, LockIcon, SearchIcon } from "./Icons";
import { t } from "../i18n";

/** One of your repositories, and the account it's listed for. */
export interface ListedRepo extends AccountRepo {
  account: SignedInAccount;
  /** You're signed in to more than one account on its site. */
  severalOnSite: boolean;
}

/** An account's repositories, as its site lists them. */
function repositoriesOf(account: SignedInAccount): Promise<AccountRepo[]> {
  switch (account.forge) {
    case "github":
      return gitHubRepositories(account.user);
    case "gitlab":
      return gitLabRepositories(account.host, account.user);
    case "bitbucket":
      return bitbucketRepositories(account.user);
    case "forgejo":
      return forgejoRepositories(account.host, account.user);
  }
}

/**
 * The repositories of the accounts you're signed in to, newest first, and what went wrong
 * asking. One that more than one of your accounts can see is listed once, for the account
 * named like its owner, else the first.
 */
function useYourRepositories(accounts: Accounts) {
  const signedIn = useMemo(() => accounts.signedIn.filter((account) => !account.rejected), [accounts.signedIn]);
  // The accounts, as one key, so a new status alone doesn't ask again.
  const key = signedIn.map((account) => `${account.forge} ${account.host} ${account.user}`).join("|");
  const current = useRef(signedIn);
  current.current = signedIn;
  const [repos, setRepos] = useState<ListedRepo[] | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  useEffect(() => {
    const asked = current.current;
    if (asked.length === 0) {
      setRepos([]);
      return;
    }
    let live = true;
    setRepos(null);
    Promise.allSettled(asked.map(repositoriesOf)).then((answers) => {
      if (!live) return;
      const byUrl = new Map<string, ListedRepo>();
      answers.forEach((answer, index) => {
        if (answer.status !== "fulfilled") return;
        const account = asked[index];
        const severalOnSite = accountsOn(asked, account.host).filter((other) => other.forge === account.forge).length > 1;
        for (const repo of answer.value) {
          const before = byUrl.get(repo.url);
          const owns = repo.owner.toLowerCase() === account.login.toLowerCase();
          if (!before || (owns && before.owner.toLowerCase() !== before.account.login.toLowerCase())) byUrl.set(repo.url, { ...repo, account, severalOnSite });
        }
      });
      setRepos([...byUrl.values()].sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated)));
      setErrors(answers.flatMap((answer) => (answer.status === "rejected" ? [String(answer.reason)] : [])));
    });
    return () => {
      live = false;
    };
  }, [key]);
  return { repos, errors };
}

/** The account a repository is listed for, when you're signed in to more than one on its site. */
function AccountBadge({ repo }: { repo: ListedRepo }) {
  if (!repo.severalOnSite) return null;
  const { account } = repo;
  return (
    <span className="your-repo-forge your-repo-account" title={t("yourRepositories.listedForYourForgeAccountLogin", { forge: repo.forge, login: account.login })}>
      {account.picture ? <img src={account.picture} alt="" /> : <Avatar name={avatarName(account.login)} email="" size={12} />}@{account.login}
    </span>
  );
}

/**
 * Your repositories to clone one from: a search field, with the matches in a list that opens
 * over the window (so the window keeps its size). ↑ ↓ move, Enter picks, Esc closes the list.
 */
export function YourRepositories({ accounts, picked, onPick }: { accounts: Accounts; picked: string; onPick: (repo: ListedRepo) => void }) {
  const { repos, errors } = useYourRepositories(accounts);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () => (repos ?? []).filter((repo) => !needle || `${repo.owner}/${repo.name} ${repo.description ?? ""}`.toLowerCase().includes(needle)),
    [repos, needle],
  );
  const chosen = (repos ?? []).find((repo) => repo.url === picked) ?? null;
  // Which site each is on, only when both are listed.
  const both = new Set((repos ?? []).map((repo) => repo.forge)).size > 1;
  const pick = (repo: ListedRepo) => {
    onPick(repo);
    setQuery("");
    setOpen(false);
  };
  // The highlighted one stays in view as ↑ ↓ move it.
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  return (
    <div
      className="your-repos"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <div className={`your-repos-field${open ? " open" : ""}`}>
        <SearchIcon size={13} />
        <input
          role="combobox"
          aria-expanded={open}
          aria-controls="your-repos-list"
          aria-activedescendant={open && shown[active] ? `your-repo-${active}` : undefined}
          aria-label={t("yourRepositories.findOneOfYourRepositories")}
          value={open || !chosen ? query : `${chosen.owner}/${chosen.name}`}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
            setOpen(true);
          }}
          onClick={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!open) setOpen(true);
              else if (shown.length > 0) setActive((at) => (at + (event.key === "ArrowDown" ? 1 : shown.length - 1)) % shown.length);
            } else if (event.key === "Enter" && open && shown[active]) {
              event.preventDefault();
              pick(shown[active]);
            } else if (event.key === "Escape" && open) {
              // Closes the list, not the window.
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
          }}
          placeholder={repos === null ? t("yourRepositories.gettingYourRepositories") : t("yourRepositories.findOneOfYourRepositories")}
          spellCheck={false}
          autoComplete="off"
          autoFocus
        />
        {chosen && !open && both && <span className="your-repo-forge">{chosen.forge}</span>}
        {chosen && !open && <AccountBadge repo={chosen} />}
        <button
          type="button"
          className="your-repos-toggle"
          tabIndex={-1}
          aria-label={open ? t("yourRepositories.hideYourRepositories") : t("yourRepositories.showYourRepositories")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen(!open)}
        >
          <ChevronDownIcon size={14} />
        </button>
      </div>
      {open && (
        <ul ref={list} id="your-repos-list" className="your-repos-menu" role="listbox" aria-label={t("common.yourRepositories")}>
          {repos === null && <li className="your-repos-note">{t("yourRepositories.gettingYourRepositories")}</li>}
          {repos !== null && shown.length === 0 && (
            <li className="your-repos-note">{needle ? t("yourRepositories.noneOfYourRepositoriesMatchesQuery", { query: query.trim() }) : t("yourRepositories.youDontHaveAnyRepositoriesYet")}</li>
          )}
          {shown.map((repo, index) => (
            <li
              key={repo.url}
              id={`your-repo-${index}`}
              data-index={index}
              role="option"
              aria-selected={index === active}
              className={`your-repo${index === active ? " active" : ""}${picked === repo.url ? " picked" : ""}`}
              title={repo.url}
              // Keep the focus in the field.
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setActive(index)}
              onClick={() => pick(repo)}
            >
              <span className="your-repo-text">
                <span className="your-repo-name">
                  <span className="your-repo-owner">{repo.owner}/</span>
                  {repo.name}
                  {repo.private && <LockIcon size={11} />}
                  {both && <span className="your-repo-forge">{repo.forge}</span>}
                  <AccountBadge repo={repo} />
                </span>
                {repo.description && <span className="your-repo-desc">{repo.description}</span>}
              </span>
              <span className="your-repo-when">{relativeTime(Date.parse(repo.updated) / 1000)}</span>
            </li>
          ))}
        </ul>
      )}
      {errors.map((error) => (
        <p key={error} className="hint warning">
          {error}
        </p>
      ))}
    </div>
  );
}
