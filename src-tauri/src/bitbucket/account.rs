//! Signing in to Bitbucket with an Atlassian API token, and your repositories there, to clone
//! one from a list. As for the other sites, the token is git's: checked with Bitbucket, then
//! kept by git's credential helper, so cloning and pushing use it too. ForgeGIT never
//! stores it itself.
//!
//! Bitbucket's API and git want the token with different names: the API with the Atlassian
//! account's email, git with the Bitbucket user name (the one in its clone addresses). So
//! it's kept twice, as git's sign-in for api.bitbucket.org and for bitbucket.org.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    HOST, RawHref, SITE, all_pages, api, client, listed, missing_scopes, request, send_request,
};
use crate::accounts::{AccountRepo, LOOKUP, NOWHERE_TO_KEEP, forget_sign_in, git, keep_sign_in};
use crate::error::{Error, Result};
use crate::git::Credential;

/// At most this many workspaces have their repositories listed.
const MOST_WORKSPACES: usize = 10;
/// At most this many repositories are listed, from all of them.
const MOST_REPOSITORIES: usize = 300;

/// The scopes a token needs for what ForgeGIT does on Bitbucket: who you are, your
/// workspaces and repositories, reading and writing pull requests, pushing, and the builds.
pub const SCOPES: [&str; 8] = [
    "read:user:bitbucket",
    "read:workspace:bitbucket",
    "read:repository:bitbucket",
    "write:repository:bitbucket",
    "read:pullrequest:bitbucket",
    "write:pullrequest:bitbucket",
    "read:pipeline:bitbucket",
    "write:pipeline:bitbucket",
];

/// You, on Bitbucket.
#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BitbucketAccount {
    /// Your Bitbucket user name: what git signs in with.
    pub username: String,
    /// Your name, as Bitbucket shows it.
    pub name: Option<String>,
    /// The Atlassian account's email the API is signed in to with.
    pub email: String,
    /// The account's picture, as a `data:` URL (for showing who's signed in).
    pub picture: Option<String>,
    /// Something to know about git's sign-in, when it couldn't be kept as it should.
    pub git_note: Option<String>,
}

/// Who's signed in to Bitbucket.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct BitbucketStatus {
    pub account: Option<BitbucketAccount>,
    /// Git keeps a sign-in that Bitbucket no longer accepts (an expired token, say).
    pub token_rejected: bool,
    /// Git can keep a token: it has a credential helper.
    pub can_keep_token: bool,
    /// This build has ForgeGIT's OAuth consumer: signing in can happen in the browser (see
    /// [`super::oauth`]).
    pub browser_sign_in: bool,
}

#[derive(Deserialize)]
pub(crate) struct RawYou {
    #[serde(default)]
    pub(crate) username: Option<String>,
    #[serde(default)]
    pub(crate) nickname: Option<String>,
    #[serde(default)]
    pub(crate) display_name: Option<String>,
    #[serde(default)]
    pub(crate) uuid: Option<String>,
    #[serde(default)]
    links: Option<RawAvatarLinks>,
}

#[derive(Deserialize)]
struct RawAvatarLinks {
    #[serde(default)]
    avatar: Option<RawHref>,
}

/// What came of asking Bitbucket who an email and token belong to.
pub(crate) enum Who {
    You(RawYou),
    /// Bitbucket didn't accept them.
    Refused,
    /// The token can't read who you are: it lacks these scopes.
    Lacks(Vec<String>),
}

/// Who the email and token in `sign_in` belong to.
pub(crate) async fn who(client: &reqwest::Client, sign_in: &Credential) -> Result<Who> {
    let url = format!("{}/user", api().root);
    let response = send_request(request(client, reqwest::Method::GET, &url, Some(sign_in))).await?;
    match response.status().as_u16() {
        200..=299 => {
            Ok(Who::You(response.json().await.map_err(|e| {
                format!("Couldn't read Bitbucket's answer ({e})")
            })?))
        }
        401 => Ok(Who::Refused),
        403 => {
            let body = response.json().await.unwrap_or_default();
            let scopes = missing_scopes(&body);
            Ok(Who::Lacks(if scopes.is_empty() {
                vec!["read:user:bitbucket".to_owned()]
            } else {
                scopes
            }))
        }
        status => Err(format!("Bitbucket answered with an error ({status}).").into()),
    }
}

impl RawYou {
    /// The name git signs in with: the user name, which the API gives only to its owner.
    pub(crate) fn git_name(&self) -> Option<String> {
        self.username
            .clone()
            .or_else(|| self.nickname.clone())
            .filter(|name| !name.trim().is_empty())
    }

    pub(crate) fn account(&self, email: &str) -> BitbucketAccount {
        BitbucketAccount {
            username: self.git_name().unwrap_or_default(),
            name: self
                .display_name
                .clone()
                .filter(|name| !name.trim().is_empty()),
            email: email.to_owned(),
            picture: None,
            git_note: None,
        }
    }

    pub(crate) fn avatar(&self) -> Option<&str> {
        self.links
            .as_ref()?
            .avatar
            .as_ref()
            .map(|href| href.href.as_str())
    }
}

/// Who's signed in to Bitbucket with the Atlassian account `email` (or, without one, as the
/// account git uses when nothing else says), going by what git keeps for its API.
pub async fn status(email: Option<&str>) -> Result<BitbucketStatus> {
    // A browser sign-in's access token may have expired while ForgeGIT was closed.
    super::oauth::renew_due(false).await;
    let host = api().host;
    let email = email.map(str::to_owned);
    let (stored, helpers) = tauri::async_runtime::spawn_blocking(move || {
        let git = git()?;
        Ok::<_, Error>((
            git.fill_credential_as(&host, email.as_deref(), false, LOOKUP),
            git.credential_helpers(),
        ))
    })
    .await
    .map_err(|e| e.to_string())??;
    let mut account = None;
    if let Some(kept) = &stored
        && let Who::You(you) = who(&client()?, kept).await?
    {
        let mut found = you.account(&kept.username);
        if let Some(url) = you.avatar() {
            found.picture = crate::avatars::picture_at(url).await;
        }
        account = Some(found);
    }
    Ok(BitbucketStatus {
        token_rejected: stored.is_some() && account.is_none(),
        account,
        can_keep_token: !helpers.is_empty(),
        browser_sign_in: super::oauth::available(),
    })
}

/// The read scopes `sign_in`'s token lacks, of those that can be checked without changing
/// anything: workspaces, repositories and pull requests, on the first of each found.
async fn lacking(client: &reqwest::Client, sign_in: &Credential) -> Result<Vec<String>> {
    let root = api().root;
    let mut missing = Vec::new();
    let probe = |url: String| async move {
        let response =
            send_request(request(client, reqwest::Method::GET, &url, Some(sign_in))).await?;
        let status = response.status();
        let body: serde_json::Value = response.json().await.unwrap_or_default();
        Ok::<_, Error>((status, body))
    };
    let (status, body) = probe(format!("{root}/user/workspaces?pagelen=1")).await?;
    if status == reqwest::StatusCode::FORBIDDEN {
        missing.push("read:workspace:bitbucket".to_owned());
        return Ok(missing);
    }
    let workspace = body
        .pointer("/values/0/workspace/slug")
        .and_then(serde_json::Value::as_str)
        .map(str::to_owned);
    let Some(workspace) = workspace else {
        return Ok(missing);
    };
    let (status, body) = probe(format!(
        "{root}/repositories/{workspace}?role=member&pagelen=1&fields=values.slug"
    ))
    .await?;
    if status == reqwest::StatusCode::FORBIDDEN {
        missing.push("read:repository:bitbucket".to_owned());
        return Ok(missing);
    }
    let Some(slug) = body
        .pointer("/values/0/slug")
        .and_then(serde_json::Value::as_str)
    else {
        return Ok(missing);
    };
    let (status, _) = probe(format!(
        "{root}/repositories/{workspace}/{slug}/pullrequests?pagelen=1&fields=values.id"
    ))
    .await?;
    if status == reqwest::StatusCode::FORBIDDEN {
        missing.push("read:pullrequest:bitbucket".to_owned());
    }
    Ok(missing)
}

/// "maya@example.com", trimmed, or what's wrong with it.
fn checked_email(email: &str) -> Result<String> {
    let email = email.trim();
    let fits = email
        .split_once('@')
        .is_some_and(|(name, domain)| !name.is_empty() && domain.contains('.'))
        && !email.contains(char::is_whitespace);
    if fits {
        Ok(email.to_owned())
    } else {
        Err("Type the email address of your Atlassian account.".into())
    }
}

/// Sign in to Bitbucket with your Atlassian account's email and an API token: check them,
/// then keep them, for the API and for git.
pub async fn sign_in(email: &str, token: &str) -> Result<BitbucketAccount> {
    let email = checked_email(email)?;
    let token = token.trim().to_owned();
    if token.is_empty() || token.contains(char::is_whitespace) {
        return Err("Paste the API token Atlassian made for you.".into());
    }
    let client = client()?;
    let sign_in = Credential {
        username: email.clone(),
        password: token.clone(),
    };
    let you = match who(&client, &sign_in).await? {
        Who::You(you) => you,
        Who::Refused => return Err("Bitbucket didn't accept that email and token. Check that the email is your Atlassian account's, and that the token was copied whole, is for Bitbucket, and hasn't expired.".into()),
        Who::Lacks(scopes) => {
            return Err(format!(
                "That token can't read who you are: make one with the {} scope{}.",
                listed(&scopes),
                if scopes.len() == 1 { "" } else { "s" }
            )
            .into());
        }
    };
    let missing = lacking(&client, &sign_in).await?;
    if !missing.is_empty() {
        return Err(format!(
            "That token is missing the {} scope{}: make one with all the scopes listed, and sign in with it.",
            listed(&missing),
            if missing.len() == 1 { "" } else { "s" }
        )
        .into());
    }
    let mut account = you.account(&email);
    let username = account.username.clone();
    let git_note = tauri::async_runtime::spawn_blocking(move || keep(&sign_in, &username))
        .await
        .map_err(|e| e.to_string())??;
    account.git_note = git_note;
    if let Some(url) = you.avatar() {
        account.picture = crate::avatars::picture_at(url).await;
    }
    Ok(account)
}

/// Keep `sign_in` (the email and token) as git's sign-in for the API, and the token with
/// `username` as git's sign-in for bitbucket.org, each beside your other accounts'. Says so
/// when git's own one didn't stick: Git Credential Manager checks a Bitbucket sign-in it
/// keeps the way app passwords were checked, which API tokens don't pass.
fn keep(sign_in: &Credential, username: &str) -> Result<Option<String>> {
    let git = git()?;
    let api_host = api().host;
    keep_sign_in(&git, &api_host, sign_in)?;
    if username.is_empty() {
        return Ok(Some(
            "Bitbucket didn't say your user name, so git will ask for the token when it pushes."
                .to_owned(),
        ));
    }
    let for_git = Credential {
        username: username.to_owned(),
        password: sign_in.password.clone(),
    };
    let kept = keep_sign_in(&git, HOST, &for_git);
    if let Err(Error::Message(message)) = &kept
        && message == NOWHERE_TO_KEEP
    {
        let manager = git
            .credential_helpers()
            .iter()
            .any(|helper| crate::github::account::is_credential_manager(helper));
        return Ok(Some(if manager {
            "Git Credential Manager didn't keep the token for git: it checks Bitbucket sign-ins in a way API tokens don't pass. Run git config --global credential.bitbucketValidateStoredCredentials false, then sign in again.".to_owned()
        } else {
            "Git's credential helper didn't keep the token for git, so git will ask for it when it pushes.".to_owned()
        }));
    }
    kept?;
    Ok(None)
}

/// Forget the sign-ins git keeps for Bitbucket as the Atlassian account `email`: its API's,
/// and git's own, as `username`. Your other accounts stay signed in.
pub fn sign_out(email: &str, username: Option<&str>) -> Result<()> {
    let git = git()?;
    forget_sign_in(&git, &api().host, email)?;
    if super::oauth::is_listed(email) {
        // Signed in in the browser: git's sign-in is x-token-auth's, not the user name's.
        return super::oauth::forget(email);
    }
    match username.filter(|name| !name.is_empty()) {
        Some(username) => forget_sign_in(&git, HOST, username),
        None => Ok(()),
    }
}

#[derive(Deserialize)]
struct RawWorkspaceAccess {
    workspace: RawWorkspace,
}

#[derive(Deserialize)]
struct RawWorkspace {
    slug: String,
}

#[derive(Deserialize)]
pub(crate) struct RawRepo {
    #[serde(default)]
    slug: String,
    #[serde(default)]
    full_name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    is_private: bool,
    #[serde(default)]
    updated_on: Option<String>,
    #[serde(default)]
    links: Option<RawRepoLinks>,
}

#[derive(Deserialize)]
struct RawRepoLinks {
    #[serde(default)]
    clone: Vec<RawClone>,
}

#[derive(Deserialize)]
struct RawClone {
    name: String,
    href: String,
}

/// An address without the user name in it: Bitbucket's clone addresses for someone signed
/// in have theirs (`https://maya@bitbucket.org/…`), which git would then ask for by name.
fn without_user(url: &str) -> String {
    match url.split_once("://") {
        Some((scheme, rest)) => {
            let (authority, path) = rest.split_once('/').unwrap_or((rest, ""));
            let host = authority
                .rsplit_once('@')
                .map_or(authority, |(_, host)| host);
            format!("{scheme}://{host}/{path}")
        }
        None => url.to_owned(),
    }
}

pub(crate) fn account_repo(raw: RawRepo) -> Option<AccountRepo> {
    let (owner, name) = raw.full_name.split_once('/')?;
    let url = raw
        .links
        .as_ref()
        .and_then(|links| links.clone.iter().find(|clone| clone.name == "https"))
        .map(|clone| without_user(&clone.href))
        .unwrap_or_else(|| format!("{}/{}.git", super::WEB, raw.full_name));
    Some(AccountRepo {
        forge: SITE.to_owned(),
        owner: owner.to_owned(),
        name: if raw.slug.is_empty() {
            name.to_owned()
        } else {
            raw.slug.clone()
        },
        description: raw.description.filter(|text| !text.trim().is_empty()),
        private: raw.is_private,
        updated: raw.updated_on.unwrap_or_default(),
        url,
    })
}

/// The fields a repository is read for, in the list to clone from.
const REPO_FIELDS: &str = "next,values.slug,values.full_name,values.description,values.is_private,values.updated_on,values.links.clone";

/// The sign-in git keeps for Bitbucket's API, if any: as the Atlassian account `email`, or
/// without one, the account git uses when nothing else says.
pub(crate) async fn kept(email: Option<&str>) -> Result<Option<Credential>> {
    let host = api().host;
    let email = email.map(str::to_owned);
    tauri::async_runtime::spawn_blocking(move || {
        Ok::<_, Error>(git()?.fill_credential_as(&host, email.as_deref(), false, LOOKUP))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The slugs of the workspaces you're in, the first [`MOST_WORKSPACES`] of them.
pub(crate) async fn workspaces(
    client: &reqwest::Client,
    sign_in: &Credential,
) -> Result<Vec<String>> {
    let root = api().root;
    let found: Vec<RawWorkspaceAccess> = all_pages(
        client,
        &format!("{root}/user/workspaces?pagelen=100&fields=next,values.workspace.slug"),
        Some(sign_in),
        1,
        "list your workspaces",
    )
    .await?;
    Ok(found
        .into_iter()
        .take(MOST_WORKSPACES)
        .map(|access| access.workspace.slug)
        .collect())
}

/// Your repositories on Bitbucket, from each of your workspaces, the most recently changed
/// first: the Atlassian account `email`'s, or the account git uses when nothing else says.
/// Empty when you aren't signed in.
pub async fn repositories(email: Option<&str>) -> Result<Vec<AccountRepo>> {
    let Some(kept) = kept(email).await? else {
        return Ok(Vec::new());
    };
    let client = client()?;
    let root = api().root;
    let mut repos = Vec::new();
    for workspace in workspaces(&client, &kept).await? {
        let url = format!(
            "{root}/repositories/{workspace}?role=member&sort=-updated_on&pagelen=100&fields={REPO_FIELDS}"
        );
        let raw: Vec<RawRepo> =
            all_pages(&client, &url, Some(&kept), 3, "list your repositories").await?;
        repos.extend(raw.into_iter().filter_map(account_repo));
    }
    repos.sort_by(|a, b| b.updated.cmp(&a.updated));
    repos.truncate(MOST_REPOSITORIES);
    Ok(repos)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bitbucket::Page;

    #[test]
    fn checks_the_email_before_asking() {
        assert_eq!(
            checked_email(" maya@example.com ").unwrap_or_default(),
            "maya@example.com"
        );
        for bad in [
            "",
            "maya",
            "maya@",
            "@example.com",
            "maya@example",
            "ma ya@example.com",
        ] {
            assert!(checked_email(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn reads_who_you_are() {
        // Bitbucket's /user, as its API description has it (only its owner gets `username`).
        let you: RawYou = serde_json::from_value(serde_json::json!({
            "type": "user", "username": "maya-chen", "nickname": "Maya", "display_name": "Maya Chen",
            "uuid": "{a249531f-f080-4260-8a01-6be368a7ad86}", "account_id": "712020:4c1b0e3d9f2a",
            "links": {"avatar": {"href": "https://avatar-management.example/initials/MC-1.png"}}
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let account = you.account("maya@example.com");
        assert_eq!(account.username, "maya-chen");
        assert_eq!(account.name.as_deref(), Some("Maya Chen"));
        assert_eq!(account.email, "maya@example.com");
        assert_eq!(
            you.avatar(),
            Some("https://avatar-management.example/initials/MC-1.png")
        );
        // Without a user name, the nickname.
        let you: RawYou =
            serde_json::from_value(serde_json::json!({"nickname": "theo", "display_name": " "}))
                .unwrap_or_else(|e| panic!("{e}"));
        let account = you.account("theo@example.com");
        assert_eq!((account.username.as_str(), account.name), ("theo", None));
    }

    #[test]
    fn lists_repositories_with_addresses_git_can_use() {
        // Recorded from Bitbucket: a repository, as a workspace's list gives it.
        let raw: RawRepo =
            serde_json::from_str(include_str!("../../tests/bitbucket/repository.json"))
                .unwrap_or_else(|e| panic!("{e}"));
        let repo = account_repo(raw).unwrap_or_else(|| panic!("no repository"));
        assert_eq!(repo.forge, "Bitbucket");
        assert_eq!(
            (repo.owner.as_str(), repo.name.as_str()),
            ("northwind", "atlas-ui")
        );
        assert_eq!(repo.url, "https://bitbucket.org/northwind/atlas-ui.git");
        assert_eq!(
            repo.description.as_deref(),
            Some("The studio's interface library.")
        );
        assert!(!repo.private);
        assert!(repo.updated.starts_with("2026-12-08"));
        // Signed in, Bitbucket puts your user name in the address: git shouldn't ask by it.
        assert_eq!(
            without_user("https://maya-chen@bitbucket.org/maya/sketch.git"),
            "https://bitbucket.org/maya/sketch.git"
        );
        let page: Page<RawWorkspaceAccess> = serde_json::from_value(serde_json::json!({
            "values": [
                {"type": "workspace_access", "administrator": true, "workspace": {"type": "workspace_base", "slug": "maya-chen", "uuid": "{1}"}},
                {"type": "workspace_access", "administrator": false, "workspace": {"type": "workspace_base", "slug": "northwind", "uuid": "{2}"}}
            ],
            "pagelen": 100
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let slugs: Vec<String> = page
            .values
            .into_iter()
            .map(|access| access.workspace.slug)
            .collect();
        assert_eq!(slugs, ["maya-chen", "northwind"]);
    }
}
