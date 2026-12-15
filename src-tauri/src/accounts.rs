//! Your repositories on GitHub and GitLab, to clone one from a list, and signing in to
//! GitLab (GitHub's sign-in is in [`crate::github::account`]). As there, the token is
//! git's: checked with the server, then kept by git's credential helper, so cloning and
//! pushing use it too. ForgeGIT never stores it itself.
//!
//! You can be signed in to more than one account on a site (your own and your work's, say):
//! git's credential helper keeps each one's sign-in under its user name. Which one git uses
//! is git's own setting, `credential.https://{host}.username`: in a repository's settings
//! for that repository (see [`crate::repo_account`]), and in your git settings for the rest,
//! which [`keep_sign_in`] sets to the account you signed in to first once there's a second.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::git::{Credential, Git};
use crate::github;

/// How long to wait for a stored token.
pub(crate) const LOOKUP: Duration = Duration::from_secs(10);
/// How long to wait for the user to sign in with Git Credential Manager.
const BROWSER_SIGN_IN: Duration = Duration::from_secs(300);
/// At most this many pages of repositories (100 each) are listed.
pub(crate) const MOST_PAGES: u32 = 3;

/// One of your repositories, on GitHub, GitLab or a Forgejo server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct AccountRepo {
    /// "GitHub", "GitLab", or a Forgejo server: "Codeberg", or its name.
    pub forge: String,
    /// The user or organization (a GitLab group, with its subgroups) it belongs to.
    pub owner: String,
    pub name: String,
    pub description: Option<String>,
    pub private: bool,
    /// When it last changed, as the server says it (ISO 8601).
    pub updated: String,
    /// The address to clone it from (HTTPS).
    pub url: String,
}

pub(crate) fn git() -> Result<Git> {
    Ok(Git::find(std::env::temp_dir())?.in_background())
}

/// The token git keeps for `https://{host}`, if it keeps one: `user`'s, or without one,
/// the one git uses when nothing else says.
pub(crate) async fn stored_token(host: &str, user: Option<&str>) -> Result<Option<String>> {
    let host = host.to_owned();
    let user = user.map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        Ok(git()?
            .fill_credential_as(&host, user.as_deref(), false, LOOKUP)
            .map(|credential| credential.password))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The sign-in git uses for `host` in the repository at `path`, as it would to push to its
/// remote `remote`: the account named in the remote's address (`https://maya@github.com/…`),
/// else the one the repository's settings choose, else the one git uses when nothing else
/// says. None when git keeps none. `host` can be another than the remote's (Bitbucket's API
/// has its own); the address only counts when it's on `host`.
pub(crate) fn repo_sign_in(path: &Path, remote: &str, host: &str) -> Option<Credential> {
    let git = Git::find(path.to_owned()).ok()?;
    let url = crate::repo::remote_https_url(path, remote)
        .filter(|url| crate::repo::url_host(url).is_some_and(|on| on.eq_ignore_ascii_case(host)));
    git.repo_credential(host, url.as_deref())
}

/// What git can't keep a token without.
pub(crate) const NOWHERE_TO_KEEP: &str = "Git has nowhere safe to keep the token: set up a credential helper, like Git Credential Manager (https://gh.io/gcm), and try again.";

/// Keep `credential` as git's sign-in for `https://{host}`, beside those of your other
/// accounts there: one kept before for the same account is replaced. When it's a second
/// account, the one git used until now stays the one it uses when nothing else says (in
/// your git settings), so repositories that don't choose go on as before. Fails when git
/// has nowhere to keep it.
pub(crate) fn keep_sign_in(git: &Git, host: &str, credential: &Credential) -> Result<()> {
    if credential.username.is_empty() {
        return Err("A sign-in needs the account's name.".into());
    }
    if git.default_user(host).is_none()
        && let Some(before) = git.fill_credential(host, false, LOOKUP)
        && !before.username.is_empty()
        && before.username != credential.username
    {
        git.set_default_user(host, Some(&before.username))?;
    }
    // This account's sign-in from before would be found first: forget it.
    git.reject_credential_as(host, &credential.username)?;
    git.approve_credential(host, credential)?;
    // Without a credential helper, git keeps nothing, and says nothing about it.
    let kept = git.fill_credential_as(host, Some(&credential.username), false, LOOKUP);
    if kept.is_none_or(|kept| kept.password != credential.password) {
        return Err(Error::Message(NOWHERE_TO_KEEP.into()));
    }
    Ok(())
}

/// Forget git's sign-in for `https://{host}` as `user`, leaving your other accounts there.
/// When git used it when nothing else says, another one it keeps takes its place.
pub(crate) fn forget_sign_in(git: &Git, host: &str, user: &str) -> Result<()> {
    git.reject_credential_as(host, user)?;
    if git.default_user(host).as_deref() == Some(user) {
        git.set_default_user(host, None)?;
        if let Some(other) = git.fill_credential(host, false, LOOKUP)
            && !other.username.is_empty()
        {
            git.set_default_user(host, Some(&other.username))?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct RawGitHubRepo {
    name: String,
    owner: RawGitHubOwner,
    description: Option<String>,
    private: bool,
    pushed_at: Option<String>,
    updated_at: String,
    clone_url: String,
}

#[derive(Deserialize)]
struct RawGitHubOwner {
    login: String,
}

/// Your repositories on GitHub (yours, your organizations' and those you collaborate on),
/// the most recently pushed first: `user`'s, or the account git uses when nothing else says.
/// Empty when you aren't signed in.
pub async fn github_repositories(user: Option<&str>) -> Result<Vec<AccountRepo>> {
    let Some(token) = stored_token(github::HOST, user).await? else {
        return Ok(Vec::new());
    };
    let client = github::client()?;
    let mut repos = Vec::new();
    for page in 1..=MOST_PAGES {
        let url = format!("https://api.github.com/user/repos?per_page=100&sort=pushed&page={page}");
        let response = github::api_request(&client, url, Some(&token))
            .send()
            .await
            .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
        if !response.status().is_success() {
            return Err(format!(
                "GitHub didn't list your repositories ({}).",
                response.status().as_u16()
            )
            .into());
        }
        let raw: Vec<RawGitHubRepo> = response
            .json()
            .await
            .map_err(|e| format!("Couldn't read GitHub's answer ({e})"))?;
        let full = raw.len() == 100;
        repos.extend(raw.into_iter().map(|repo| AccountRepo {
            forge: "GitHub".into(),
            owner: repo.owner.login,
            name: repo.name,
            description: repo.description.filter(|text| !text.trim().is_empty()),
            private: repo.private,
            updated: repo.pushed_at.unwrap_or(repo.updated_at),
            url: repo.clone_url,
        }));
        if !full {
            break;
        }
    }
    Ok(repos)
}

/// A GitLab user.
#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GitLabAccount {
    pub username: String,
    #[serde(default)]
    pub name: Option<String>,
    /// Where the server keeps the account's picture (maybe Gravatar).
    #[serde(default, rename(deserialize = "avatar_url"), skip_serializing)]
    pub avatar_url: Option<String>,
    /// The account's picture, as a `data:` URL (for showing who's signed in).
    #[serde(default, skip_deserializing)]
    pub picture: Option<String>,
}

/// Who's signed in to a GitLab server, and how one can sign in.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct GitLabStatus {
    /// Like "gitlab.com".
    pub host: String,
    pub account: Option<GitLabAccount>,
    /// Git keeps a token that the server no longer accepts.
    pub token_rejected: bool,
    /// Git can keep a token: it has a credential helper.
    pub can_keep_token: bool,
    /// Git Credential Manager is set up, so signing in can happen in the browser.
    pub browser_sign_in: bool,
}

/// "https://GitLab.example.com/" → "gitlab.example.com": the server's name (and port), or an
/// error when it isn't one.
pub fn gitlab_host(input: &str) -> Result<String> {
    server_name(input).ok_or_else(|| {
        Error::Message(
            "That isn't a server's name: type it like gitlab.com or gitlab.example.com.".into(),
        )
    })
}

/// "https://Git.Example.com/" → "git.example.com": a server's name (and port), or None when
/// it isn't one.
pub(crate) fn server_name(input: &str) -> Option<String> {
    let host = input.trim();
    let host = host
        .strip_prefix("https://")
        .or_else(|| host.strip_prefix("http://"))
        .unwrap_or(host);
    let host = host.trim_end_matches('/').to_ascii_lowercase();
    let (name, port) = match host.split_once(':') {
        Some((name, port)) => (name, Some(port)),
        None => (host.as_str(), None),
    };
    let name_ok = !name.is_empty()
        && name.split('.').all(|part| {
            !part.is_empty() && part.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        });
    let port_ok = port.is_none_or(|port| {
        !port.is_empty() && port.len() <= 5 && port.chars().all(|c| c.is_ascii_digit())
    });
    (name_ok && port_ok).then_some(host)
}

/// A GET from a GitLab server's API, with a personal access token (GitLab's own header) or
/// an OAuth token (which Git Credential Manager keeps), as a bearer token.
pub(crate) async fn gitlab_get(
    client: &reqwest::Client,
    url: &str,
    token: &str,
    bearer: bool,
) -> Result<reqwest::Response> {
    let request = client.get(url);
    let request = if bearer {
        request.bearer_auth(token)
    } else {
        request.header("PRIVATE-TOKEN", token)
    };
    request
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitLab ({e})").into())
}

/// Who `token` belongs to on `host`, and whether it's sent as a bearer token; None if the
/// server accepts it neither way.
pub(crate) async fn gitlab_user(
    client: &reqwest::Client,
    host: &str,
    token: &str,
) -> Result<Option<(GitLabAccount, bool)>> {
    let url = format!("https://{host}/api/v4/user");
    for bearer in [false, true] {
        let response = gitlab_get(client, &url, token, bearer).await?;
        match response.status().as_u16() {
            200..=299 => {
                let account = response
                    .json()
                    .await
                    .map_err(|e| format!("Couldn't read GitLab's answer ({e})"))?;
                return Ok(Some((account, bearer)));
            }
            401 => continue,
            status => return Err(format!("{host} answered with an error ({status}).").into()),
        }
    }
    Ok(None)
}

/// Who's signed in to the GitLab server `host` as `user` (or, without one, as the account
/// git uses when nothing else says), going by the token git keeps for it.
pub async fn gitlab_status(host: &str, user: Option<&str>) -> Result<GitLabStatus> {
    let host = gitlab_host(host)?;
    let lookup = host.clone();
    let user = user.map(str::to_owned);
    let (stored, helpers) = tauri::async_runtime::spawn_blocking(move || {
        let git = git()?;
        Ok::<_, Error>((
            git.fill_credential_as(&lookup, user.as_deref(), false, LOOKUP),
            git.credential_helpers(),
        ))
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut account = match &stored {
        Some(credential) => gitlab_user(&github::client()?, &host, &credential.password)
            .await?
            .map(|(account, _)| account),
        None => None,
    };
    // The picture: what the account's chip shows.
    if let Some(account) = account.as_mut()
        && let Some(url) = &account.avatar_url
    {
        account.picture = crate::avatars::picture_at(url).await;
    }
    Ok(GitLabStatus {
        token_rejected: stored.is_some() && account.is_none(),
        account,
        host,
        can_keep_token: !helpers.is_empty(),
        browser_sign_in: helpers
            .iter()
            .any(|helper| github::account::is_credential_manager(helper)),
    })
}

/// Sign in to the GitLab server `host` with a personal access token: check it, then keep it,
/// beside your other accounts there.
pub async fn gitlab_sign_in(host: &str, token: &str) -> Result<GitLabAccount> {
    let host = gitlab_host(host)?;
    let token = token.trim().to_owned();
    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err("Paste the token GitLab made for you.".into());
    }
    let (account, _) = gitlab_user(&github::client()?, &host, &token)
        .await?
        .ok_or(
            "GitLab didn't accept that token. Check that it was copied whole and hasn't expired.",
        )?;
    let username = account.username.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let credential = Credential {
            username,
            password: token,
        };
        keep_sign_in(&git()?, &host, &credential)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(account)
}

/// Sign in to the GitLab server `host` with Git Credential Manager, which opens its sign-in
/// page in the browser.
pub async fn gitlab_sign_in_with_browser(host: &str) -> Result<GitLabAccount> {
    let host = gitlab_host(host)?;
    let lookup = host.clone();
    let credential = tauri::async_runtime::spawn_blocking(move || {
        git()?
            .fill_credential(&lookup, true, BROWSER_SIGN_IN)
            .ok_or_else(|| Error::Message("Signing in didn't finish.".into()))
    })
    .await
    .map_err(|e| e.to_string())??;
    let (account, _) = gitlab_user(&github::client()?, &host, &credential.password)
        .await?
        .ok_or("GitLab didn't accept the sign-in. Try again.")?;
    tauri::async_runtime::spawn_blocking(move || git()?.approve_credential(&host, &credential))
        .await
        .map_err(|e| e.to_string())??;
    Ok(account)
}

/// Forget the token git keeps for the GitLab server `host` as `user`, leaving your other
/// accounts there.
pub fn gitlab_sign_out(host: &str, user: &str) -> Result<()> {
    forget_sign_in(&git()?, &gitlab_host(host)?, user)
}

#[derive(Deserialize)]
struct RawGitLabProject {
    path: String,
    namespace: RawGitLabNamespace,
    description: Option<String>,
    #[serde(default)]
    visibility: Option<String>,
    last_activity_at: String,
    http_url_to_repo: String,
}

#[derive(Deserialize)]
struct RawGitLabNamespace {
    full_path: String,
}

/// Your projects on the GitLab server `host` (those you're a member of), the most recently
/// active first: `user`'s, or the account git uses when nothing else says. Empty when you
/// aren't signed in there.
pub async fn gitlab_repositories(host: &str, user: Option<&str>) -> Result<Vec<AccountRepo>> {
    let host = gitlab_host(host)?;
    let Some(token) = stored_token(&host, user).await? else {
        return Ok(Vec::new());
    };
    let client = github::client()?;
    let Some((_, bearer)) = gitlab_user(&client, &host, &token).await? else {
        return Ok(Vec::new());
    };
    let mut repos = Vec::new();
    for page in 1..=MOST_PAGES {
        let url = format!(
            "https://{host}/api/v4/projects?membership=true&archived=false&order_by=last_activity_at&sort=desc&per_page=100&page={page}"
        );
        let response = gitlab_get(&client, &url, &token, bearer).await?;
        if !response.status().is_success() {
            return Err(format!(
                "GitLab didn't list your projects ({}).",
                response.status().as_u16()
            )
            .into());
        }
        let raw: Vec<RawGitLabProject> = response
            .json()
            .await
            .map_err(|e| format!("Couldn't read GitLab's answer ({e})"))?;
        let full = raw.len() == 100;
        repos.extend(raw.into_iter().map(|project| AccountRepo {
            forge: "GitLab".into(),
            owner: project.namespace.full_path,
            name: project.path,
            description: project.description.filter(|text| !text.trim().is_empty()),
            private: project.visibility.as_deref() != Some("public"),
            updated: project.last_activity_at,
            url: project.http_url_to_repo,
        }));
        if !full {
            break;
        }
    }
    Ok(repos)
}

#[cfg(test)]
mod tests {
    use super::gitlab_host;

    #[test]
    fn reads_a_gitlab_servers_name() {
        assert_eq!(gitlab_host("gitlab.com").unwrap(), "gitlab.com");
        assert_eq!(
            gitlab_host(" https://GitLab.Example.com/ ").unwrap(),
            "gitlab.example.com"
        );
        assert_eq!(
            gitlab_host("gitlab.example.com:8443").unwrap(),
            "gitlab.example.com:8443"
        );
        for bad in [
            "",
            "gitlab.com/group",
            "gitlab..com",
            "git lab.com",
            "gitlab.com:",
            "gitlab.com:abc",
            "user@gitlab.com",
            "gitlab.com\nhost=evil",
        ] {
            assert!(gitlab_host(bad).is_err(), "{bad:?} isn't a server's name");
        }
    }
}
