//! Your forks on Bitbucket, and how far each is behind the repository it was forked from.
//! Bitbucket's API can neither compare two repositories nor sync a fork, so git does both
//! (see `crate::forks::status_with_git` and `crate::forks::sync_with_git`).

use serde::Deserialize;

use super::account::{kept, workspaces};
use super::{HOST, RawName, SITE, WEB, all_pages, api, client, encode};
use crate::error::Result;
use crate::forks::{Fork, ForkForge, ForkParent, ServerForks, SyncBy, listed};

/// At most this many pages of a workspace's forks are read, of 100 each.
const MOST_PAGES: usize = 3;

/// The fields a fork is read for.
const FORK_FIELDS: &str = "next,values.full_name,values.is_private,values.updated_on,values.mainbranch.name,values.parent.full_name,values.parent.mainbranch.name";

#[derive(Deserialize)]
struct RawFork {
    full_name: String,
    #[serde(default)]
    is_private: bool,
    #[serde(default)]
    updated_on: Option<String>,
    #[serde(default)]
    mainbranch: Option<RawName>,
    #[serde(default)]
    parent: Option<RawParent>,
}

#[derive(Deserialize)]
struct RawParent {
    full_name: String,
    #[serde(default)]
    mainbranch: Option<RawName>,
}

/// One of your repositories, as a fork: None when it isn't one (or either has no main
/// branch, as an empty one hasn't). Bitbucket's repositories have no number, so theirs is 0.
fn fork_from(raw: RawFork) -> Option<Fork> {
    let parent = raw.parent?;
    let branch = raw.mainbranch?.name;
    let parent_branch = parent.mainbranch?.name;
    let (owner, name) = raw.full_name.split_once('/')?;
    let (parent_owner, parent_name) = parent.full_name.split_once('/')?;
    let url = format!("{WEB}/{}", raw.full_name);
    // On the fork's page: what the original's branch has that the fork's doesn't.
    let compare_url = format!(
        "{url}/branches/compare/{}:{}%0D{}:{}#commits",
        parent.full_name,
        encode(&parent_branch),
        raw.full_name,
        encode(&branch)
    );
    Some(Fork {
        forge: ForkForge::Bitbucket,
        server: HOST.to_owned(),
        site: SITE.to_owned(),
        id: 0,
        owner: owner.to_owned(),
        name: name.to_owned(),
        branch,
        private: raw.is_private,
        git_url: format!("{url}.git"),
        url,
        pushed: raw.updated_on,
        compare_url,
        sync_by: SyncBy::Git,
        parent: ForkParent {
            id: 0,
            owner: parent_owner.to_owned(),
            name: parent_name.to_owned(),
            branch: parent_branch,
            url: format!("{WEB}/{}", parent.full_name),
            git_url: format!("{WEB}/{}.git", parent.full_name),
        },
    })
}

/// Your forks on Bitbucket: the repositories you can push to, in each of your workspaces,
/// that are forks.
pub async fn forks() -> ServerForks {
    listed(ForkForge::Bitbucket, HOST, SITE, listing().await)
}

async fn listing() -> Result<Option<Vec<Fork>>> {
    let Some(sign_in) = kept(None).await? else {
        return Ok(None);
    };
    let client = client()?;
    let root = api().root;
    let mut forks = Vec::new();
    for workspace in workspaces(&client, &sign_in).await? {
        let url = format!(
            "{root}/repositories/{workspace}?role=contributor&q={}&pagelen=100&fields={FORK_FIELDS}",
            encode("parent.uuid != null")
        );
        let raw: Vec<RawFork> =
            all_pages(&client, &url, Some(&sign_in), MOST_PAGES, "list your forks").await?;
        forks.extend(raw.into_iter().filter_map(fork_from));
    }
    Ok(Some(forks))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bitbucket::Page;

    #[test]
    fn reads_forks_and_the_repositories_they_were_forked_from() {
        // A workspace's repositories, as Bitbucket gave them (names changed); the first isn't
        // a fork.
        let page: Page<RawFork> =
            serde_json::from_str(include_str!("../../tests/bitbucket/forks.json")).unwrap();
        let forks: Vec<Fork> = page.values.into_iter().filter_map(fork_from).collect();
        assert_eq!(forks.len(), 2);
        let fork = &forks[0];
        assert_eq!(
            (
                fork.forge,
                fork.sync_by,
                fork.server.as_str(),
                fork.site.as_str()
            ),
            (
                ForkForge::Bitbucket,
                SyncBy::Git,
                "bitbucket.org",
                "Bitbucket"
            )
        );
        assert_eq!(
            (
                fork.owner.as_str(),
                fork.name.as_str(),
                fork.branch.as_str()
            ),
            ("northwind", "atlas-tools-modules", "master")
        );
        assert_eq!(
            (
                fork.parent.owner.as_str(),
                fork.parent.name.as_str(),
                fork.parent.branch.as_str()
            ),
            ("harbour", "atlas-tools", "master")
        );
        assert_eq!(
            fork.git_url,
            "https://bitbucket.org/northwind/atlas-tools-modules.git"
        );
        assert_eq!(
            fork.parent.git_url,
            "https://bitbucket.org/harbour/atlas-tools.git"
        );
        assert_eq!(
            fork.compare_url,
            "https://bitbucket.org/northwind/atlas-tools-modules/branches/compare/harbour/atlas-tools:master%0Dnorthwind/atlas-tools-modules:master#commits"
        );
        assert_eq!(
            fork.pushed.as_deref(),
            Some("2026-11-25T13:40:26.979378+00:00")
        );
        assert_eq!(forks[1].parent.branch, "main");
    }

    #[test]
    fn leaves_out_a_fork_without_a_main_branch() {
        let raw: RawFork = serde_json::from_value(serde_json::json!({
            "full_name": "maya-chen/empty",
            "mainbranch": null,
            "parent": { "full_name": "northwind/atlas", "mainbranch": { "name": "main" } }
        }))
        .unwrap();
        assert!(fork_from(raw).is_none());
    }
}
