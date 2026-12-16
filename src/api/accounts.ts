// Your repositories on GitHub, GitLab, Forgejo servers like Codeberg and Bitbucket, and
// signing in to GitLab, Forgejo servers and Bitbucket (GitHub's sign-in is in ./github).
// Tokens are git's: its credential helper keeps them, never ForgeGIT.
import { invoke } from "./invoke";
import type { Access, AccountAccess, AccountRepo, BitbucketAccount, BitbucketStatus, ChosenAccount, ChosenBy, ForgejoAccount, ForgejoStatus, Fork, ForkCommit, ForkForge, ForkParent, Forks, ForkStatus, ForkSync, GitLabAccount, GitLabStatus, KnownAccount, RepoAccount, ServerForks, SignInAs, SyncBy, SyncOutcome } from "./generated";
export type { Access, AccountAccess, AccountRepo, BitbucketAccount, BitbucketStatus, ChosenAccount, ChosenBy, ForgejoAccount, ForgejoStatus, Fork, ForkCommit, ForkForge, ForkParent, Forks, ForkStatus, ForkSync, GitLabAccount, GitLabStatus, KnownAccount, RepoAccount, ServerForks, SignInAs, SyncBy, SyncOutcome };

/** Your repositories on GitHub (of the account `login`, else git's default one), the most recently pushed first (none when you aren't signed in). */
export function gitHubRepositories(login?: string): Promise<AccountRepo[]> {
  return invoke("github_repositories", { login: login ?? null });
}

/** Your forks on GitHub, on the GitLab server `gitlab` and on the Forgejo servers `forgejo`, by server (none where you aren't signed in). */
export function yourForks(gitlab: string, forgejo: string[]): Promise<Forks> {
  return invoke("your_forks", { gitlab, forgejo });
}

/** How a fork's branch compares with its original's: the original's new commits, and its own. */
export function forkStatus(fork: Fork): Promise<ForkStatus> {
  return invoke("fork_status", { fork });
}

/** Sync a fork's branch with its original: on its server when it can (GitHub, Forgejo), else with git. */
export function syncFork(fork: Fork): Promise<ForkSync> {
  return invoke("sync_fork", { fork });
}

/** Who's signed in to a GitLab server: the account `user`, else the one git uses there by default. */
export function gitLabStatus(host: string, user?: string): Promise<GitLabStatus> {
  return invoke("gitlab_status", { host, user: user ?? null });
}

export function signInToGitLab(host: string, token: string): Promise<GitLabAccount> {
  return invoke("gitlab_sign_in", { host, token });
}

export function signInToGitLabWithBrowser(host: string): Promise<GitLabAccount> {
  return invoke("gitlab_sign_in_with_browser", { host });
}

/** Sign out of one of your accounts on a GitLab server (the others stay signed in). */
export function signOutOfGitLab(host: string, user: string): Promise<void> {
  return invoke("gitlab_sign_out", { host, user });
}

/** Your projects on a GitLab server (of the account `user`, else the default one), the most recently active first (none when you aren't signed in). */
export function gitLabRepositories(host: string, user?: string): Promise<AccountRepo[]> {
  return invoke("gitlab_repositories", { host, user: user ?? null });
}

/** Who's signed in to a Forgejo server, like codeberg.org: the account `user`, else the one git uses there by default. */
export function forgejoStatus(host: string, user?: string): Promise<ForgejoStatus> {
  return invoke("forgejo_status", { host, user: user ?? null });
}

export function signInToForgejo(host: string, token: string): Promise<ForgejoAccount> {
  return invoke("forgejo_sign_in", { host, token });
}

/** Sign out of one of your accounts on a Forgejo server (the others stay signed in). */
export function signOutOfForgejo(host: string, user: string): Promise<void> {
  return invoke("forgejo_sign_out", { host, user });
}

/** Your repositories on a Forgejo server (of the account `user`, else the default one), the most recently changed first (none when you aren't signed in). */
export function forgejoRepositories(host: string, user?: string): Promise<AccountRepo[]> {
  return invoke("forgejo_repositories", { host, user: user ?? null });
}

/** Who's signed in to Bitbucket: the account whose Atlassian email is `email`, else the one git uses by default. */
export function bitbucketStatus(email?: string): Promise<BitbucketStatus> {
  return invoke("bitbucket_status", { email: email ?? null });
}

/** Sign in to Bitbucket with your Atlassian account's email and an API token. */
export function signInToBitbucket(email: string, token: string): Promise<BitbucketAccount> {
  return invoke("bitbucket_sign_in", { email, token });
}

/** Sign in to Bitbucket in the browser, with ForgeGIT's OAuth consumer. */
export function signInToBitbucketWithBrowser(): Promise<BitbucketAccount> {
  return invoke("bitbucket_sign_in_with_browser");
}

/** Stop waiting for a Bitbucket sign-in in the browser. */
export function cancelBitbucketBrowserSignIn(): Promise<void> {
  return invoke("bitbucket_browser_cancel");
}

/** Sign out of one of your Bitbucket accounts: its API sign-in (`email`) and git's (`username`). */
export function signOutOfBitbucket(email: string, username: string | null): Promise<void> {
  return invoke("bitbucket_sign_out", { email, username });
}

/** Your repositories in your Bitbucket workspaces (of the account `email`, else the default one), the most recently changed first (none when you aren't signed in). */
export function bitbucketRepositories(email?: string): Promise<AccountRepo[]> {
  return invoke("bitbucket_repositories", { email: email ?? null });
}

/** The account a repository signs in as on its site, and where that's chosen (null when its remotes aren't on a site ForgeGIT knows). */
export function repoAccount(path: string): Promise<RepoAccount | null> {
  return invoke("repo_account", { path });
}

/**
 * When the repository doesn't choose an account and you're signed in to more than one on its site
 * (of `accounts`), ask the site what each may do there and set the best in the repository's settings.
 */
export function chooseRepoAccount(path: string, accounts: KnownAccount[]): Promise<ChosenAccount | null> {
  return invoke("choose_repo_account", { path, accounts });
}

/** What each of your accounts on the repository's site (of `accounts`) may do in it. */
export function repoAccountAccess(path: string, accounts: KnownAccount[]): Promise<AccountAccess[]> {
  return invoke("repo_account_access", { path, accounts });
}

/** Sign in to the repository as `account` from now on (in its settings, so git in a terminal does too). */
export function setRepoAccount(path: string, account: KnownAccount): Promise<RepoAccount> {
  return invoke("set_repo_account", { path, account });
}
