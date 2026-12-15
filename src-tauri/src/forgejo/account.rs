//! Signing in to Codeberg and other Forgejo servers, and your repositories there, to clone
//! one from a list. As for GitHub and GitLab, the token is git's: checked with the server,
//! then kept by git's credential helper with your user name, so cloning and pushing use it
//! too. ForgeGIT never stores it itself.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{PAGE, servers, site_name};
use crate::accounts::{
    AccountRepo, LOOKUP, MOST_PAGES, forget_sign_in, git, keep_sign_in, server_name,
};
use crate::error::{Error, Result};
use crate::git::Credential;
use crate::github;

/// You, on a Forgejo server.
#[derive(Debug, Clone, Deserialize, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ForgejoAccount {
    #[serde(rename(deserialize = "login"))]
    pub username: String,
    #[serde(default, rename(deserialize = "full_name"))]
    pub name: Option<String>,
    /// Where the server keeps the account's picture.
    #[serde(default, rename(deserialize = "avatar_url"), skip_serializing)]
    #[ts(skip)]
    pub avatar_url: Option<String>,
    /// The account's picture, as a `data:` URL (for showing who's signed in).
    #[serde(default, skip_deserializing)]
    pub picture: Option<String>,
}

/// Who's signed in to a Forgejo server.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ForgejoStatus {
    /// Like "codeberg.org".
    pub host: String,
    pub account: Option<ForgejoAccount>,
    /// Git keeps a sign-in that the server no longer accepts.
    pub token_rejected: bool,
    /// Git can keep a token: it has a credential helper.
    pub can_keep_token: bool,
}

/// A Forgejo server's name, from what was typed: "https://Codeberg.org/" → "codeberg.org".
pub fn forgejo_host(input: &str) -> Result<String> {
    server_name(input).ok_or_else(|| {
        Error::Message(
            "That isn't a server's name: type it like codeberg.org or git.example.org.".into(),
        )
    })
}

/// How to ask a server who you are: with a token alone (signing in), or with what git
/// keeps (a user name and a token or password).
enum Who<'a> {
    Token(&'a str),
    Kept(&'a Credential),
}

/// Who you are on `host`; None when the server doesn't accept the sign-in.
async fn you(client: &reqwest::Client, host: &str, who: Who<'_>) -> Result<Option<ForgejoAccount>> {
    let request = client
        .get(format!("https://{host}/api/v1/user"))
        .header("Accept", "application/json");
    let request = match who {
        Who::Token(token) => request.header("Authorization", format!("token {token}")),
        Who::Kept(kept) => request.basic_auth(&kept.username, Some(&kept.password)),
    };
    let site = site_name(host);
    let response = request
        .send()
        .await
        .map_err(|e| format!("Couldn't reach {site} ({e})"))?;
    match response.status().as_u16() {
        200..=299 => {
            let mut account: ForgejoAccount = response
                .json()
                .await
                .map_err(|e| format!("Couldn't read {site}'s answer ({e})"))?;
            account.name = account.name.filter(|name| !name.trim().is_empty());
            Ok(Some(account))
        }
        401 | 403 => Ok(None),
        404 => {
            Err(format!("{host} doesn't answer as a Forgejo server does: check its name.").into())
        }
        status => Err(format!("{site} answered with an error ({status}).").into()),
    }
}

/// Who's signed in to the Forgejo server `host` as `user` (or, without one, as the account
/// git uses when nothing else says), going by what git keeps for it.
pub async fn status(host: &str, user: Option<&str>) -> Result<ForgejoStatus> {
    let host = forgejo_host(host)?;
    // One of your servers: its repositories' pull requests show from now on.
    servers::remember(&host, true);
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
        Some(kept) => you(&github::client()?, &host, Who::Kept(kept)).await?,
        None => None,
    };
    if let Some(account) = account.as_mut()
        && let Some(url) = &account.avatar_url
    {
        account.picture = crate::avatars::picture_at(url).await;
    }
    Ok(ForgejoStatus {
        token_rejected: stored.is_some() && account.is_none(),
        account,
        host,
        can_keep_token: !helpers.is_empty(),
    })
}

/// Sign in to the Forgejo server `host` with an access token: check it, then keep it, with
/// your user name, as git's sign-in for the server, beside your other accounts there.
pub async fn sign_in(host: &str, token: &str) -> Result<ForgejoAccount> {
    let host = forgejo_host(host)?;
    let site = site_name(&host);
    let token = token.trim().to_owned();
    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err(format!("Paste the token {site} made for you.").into());
    }
    let account = you(&github::client()?, &host, Who::Token(&token))
        .await?
        .ok_or_else(|| {
            format!("{site} didn't accept that token. Check that it was copied whole and hasn't expired.")
        })?;
    let username = account.username.clone();
    let keep = host.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let credential = Credential {
            username,
            password: token,
        };
        keep_sign_in(&git()?, &keep, &credential)
    })
    .await
    .map_err(|e| e.to_string())??;
    servers::remember(&host, true);
    Ok(account)
}

/// Forget the sign-in git keeps for the Forgejo server `host` as `user`, leaving your other
/// accounts there.
pub fn sign_out(host: &str, user: &str) -> Result<()> {
    forget_sign_in(&git()?, &forgejo_host(host)?, user)
}

#[derive(Deserialize)]
struct RawRepo {
    name: String,
    owner: RawOwner,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    private: bool,
    updated_at: String,
    clone_url: String,
}

#[derive(Deserialize)]
struct RawOwner {
    login: String,
}

fn account_repo(raw: RawRepo, site: &str) -> AccountRepo {
    AccountRepo {
        forge: site.to_owned(),
        owner: raw.owner.login,
        name: raw.name,
        description: raw.description.filter(|text| !text.trim().is_empty()),
        private: raw.private,
        updated: raw.updated_at,
        url: raw.clone_url,
    }
}

/// Your repositories on the Forgejo server `host` (yours, and those of organizations you're
/// in), the most recently changed first: `user`'s, or the account git uses when nothing else
/// says. Empty when you aren't signed in there.
pub async fn repositories(host: &str, user: Option<&str>) -> Result<Vec<AccountRepo>> {
    let host = forgejo_host(host)?;
    let site = site_name(&host);
    let Some(kept) = ({
        let host = host.clone();
        let user = user.map(str::to_owned);
        tauri::async_runtime::spawn_blocking(move || {
            Ok::<_, Error>(git()?.fill_credential_as(&host, user.as_deref(), false, LOOKUP))
        })
        .await
        .map_err(|e| e.to_string())??
    }) else {
        return Ok(Vec::new());
    };
    let client = github::client()?;
    let mut repos = Vec::new();
    // As many as GitHub's and GitLab's lists, at the server's page size.
    let pages = MOST_PAGES as usize * 100 / PAGE;
    for page in 1..=pages {
        let response = client
            .get(format!(
                "https://{host}/api/v1/user/repos?order_by=recentupdate&limit={PAGE}&page={page}"
            ))
            .header("Accept", "application/json")
            .basic_auth(&kept.username, Some(&kept.password))
            .send()
            .await
            .map_err(|e| format!("Couldn't reach {site} ({e})"))?;
        if !response.status().is_success() {
            return Err(format!(
                "{site} didn't list your repositories ({}).",
                response.status().as_u16()
            )
            .into());
        }
        let raw: Vec<RawRepo> = response
            .json()
            .await
            .map_err(|e| format!("Couldn't read {site}'s answer ({e})"))?;
        let full = raw.len() == PAGE;
        repos.extend(raw.into_iter().map(|repo| account_repo(repo, &site)));
        if !full {
            break;
        }
    }
    Ok(repos)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_forgejo_servers_name() {
        assert_eq!(
            forgejo_host(" https://Codeberg.org/ ").unwrap_or_default(),
            "codeberg.org"
        );
        assert_eq!(
            forgejo_host("git.studio.example:3000").unwrap_or_default(),
            "git.studio.example:3000"
        );
        for bad in [
            "",
            "codeberg.org/maya",
            "user@codeberg.org",
            "codeberg.org\nhost=evil",
        ] {
            assert!(forgejo_host(bad).is_err(), "{bad:?} isn't a server's name");
        }
    }

    #[test]
    fn reads_who_you_are_and_your_repositories() {
        let account: ForgejoAccount = serde_json::from_value(serde_json::json!({
            "id": 7, "login": "maya", "full_name": "Maya Chen",
            "avatar_url": "https://codeberg.org/avatars/abc", "email": "maya@noreply.codeberg.org"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            (account.username.as_str(), account.name.as_deref()),
            ("maya", Some("Maya Chen"))
        );
        let raw: RawRepo = serde_json::from_value(serde_json::json!({
            "name": "notebook", "owner": { "login": "maya" }, "description": " ",
            "private": true, "updated_at": "2026-12-01T10:00:00Z",
            "clone_url": "https://codeberg.org/maya/notebook.git"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let repo = account_repo(raw, "Codeberg");
        assert_eq!(
            (repo.forge.as_str(), repo.owner.as_str(), repo.name.as_str()),
            ("Codeberg", "maya", "notebook")
        );
        assert_eq!(repo.description, None);
        assert!(repo.private);
    }
}
