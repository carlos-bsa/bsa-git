//! A commit's builds on Bitbucket: its build statuses, which Bitbucket Pipelines sets ("Pipeline
//! #60 for main") as other CI servers (Jenkins, TeamCity, Bamboo…) do.
//!
//! Each commit is a request of its own, so how a commit's builds went is kept a while (as
//! long as the commit dots keep theirs), shared by the branch labels and the dots.

use std::sync::LazyLock;
use std::time::Instant;

use serde::Deserialize;

use super::{Kept, Page, Repo, get, get_json, status_state};
use crate::git::Credential;
use crate::github::CheckState;
use crate::requests::{Check, sort_checks};

/// At most this many commits are asked about at once, signed in or not.
const MOST_COMMITS: usize = 20;
const MOST_COMMITS_WITHOUT_SIGN_IN: usize = 4;

/// What a commit's builds came to, by repository and commit (its first 12 characters, as
/// Bitbucket's pull requests give it), and when that was asked.
static KNOWN: Kept<(String, String), Option<CheckState>> = LazyLock::new(Default::default);

/// How many commits' builds are asked about at once.
pub(crate) fn most_commits(signed_in: bool) -> usize {
    if signed_in {
        MOST_COMMITS
    } else {
        MOST_COMMITS_WITHOUT_SIGN_IN
    }
}

/// The fields a build status is read for.
const FIELDS: &str = "next,values.key,values.name,values.state,values.description,values.url,values.refname,values.created_on,values.updated_on";

#[derive(Deserialize)]
pub(crate) struct RawStatus {
    #[serde(default)]
    key: String,
    #[serde(default)]
    name: Option<String>,
    /// "SUCCESSFUL", "FAILED", "INPROGRESS" or "STOPPED".
    #[serde(default)]
    state: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    url: Option<String>,
    /// The branch it ran for, when it was set by one.
    #[serde(default)]
    refname: Option<String>,
    #[serde(default)]
    created_on: Option<String>,
    #[serde(default)]
    updated_on: Option<String>,
}

/// "Pipeline #60 for main" → the pipeline's number and branch.
fn pipeline(name: &str) -> Option<(&str, &str)> {
    let rest = name.strip_prefix("Pipeline #")?;
    let (number, branch) = rest.split_once(" for ")?;
    (!number.is_empty() && number.chars().all(|c| c.is_ascii_digit())).then_some((number, branch))
}

/// One build status as a check. A pipeline's is grouped under Pipelines; another server's
/// under its own name before " - ", like Bamboo's "Plan - Job - branch".
pub(crate) fn status_check(raw: RawStatus) -> Check {
    let state = status_state(&raw.state);
    let name = raw
        .name
        .filter(|name| !name.trim().is_empty())
        .unwrap_or_else(|| raw.key.clone());
    let (name, workflow, trigger) = match pipeline(&name) {
        Some((number, branch)) => (
            format!("Pipeline #{number}"),
            Some("Pipelines".to_owned()),
            Some(format!("on push to {branch}")),
        ),
        None => {
            let trigger = raw
                .refname
                .as_deref()
                .filter(|branch| !branch.is_empty())
                .map(|branch| format!("on {branch}"));
            (name, None, trigger)
        }
    };
    // A status is written again each time its build moves on: when it was first written is
    // when it started, and when it was last written is when it finished, once it has.
    let finished = matches!(
        state,
        Some(CheckState::Success | CheckState::Failure | CheckState::Cancelled)
    );
    Check {
        name,
        state,
        url: raw.url.filter(|url| !url.is_empty()),
        detail: raw.description.filter(|text| !text.trim().is_empty()),
        started_at: raw.created_on,
        finished_at: if finished { raw.updated_on } else { None },
        workflow,
        trigger,
        suite: None,
    }
}

/// Commit `sha`'s builds, failed ones first.
pub(crate) async fn commit_checks(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    sha: &str,
) -> Vec<Check> {
    let url = format!(
        "{}/commit/{sha}/statuses?pagelen=100&fields={FIELDS}",
        repo.api()
    );
    let Some(page) = get_json::<Page<RawStatus>>(client, &url, sign_in).await else {
        return Vec::new();
    };
    let mut checks: Vec<Check> = page.values.into_iter().map(status_check).collect();
    sort_checks(&mut checks);
    remember(repo, sha, crate::ci::summary(&checks));
    checks
}

fn key(repo: &Repo, sha: &str) -> (String, String) {
    let short: String = sha.chars().take(12).collect();
    (repo.full_name().to_lowercase(), short.to_lowercase())
}

fn remember(repo: &Repo, sha: &str, state: Option<CheckState>) {
    KNOWN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key(repo, sha), (Instant::now(), state));
}

/// What's known of commit `sha`'s builds, while it still holds.
fn known(repo: &Repo, sha: &str) -> Option<Option<CheckState>> {
    let known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    let (at, state) = known.get(&key(repo, sha))?;
    (at.elapsed() < crate::ci::holds_for(*state)).then_some(*state)
}

/// How commit `sha`'s builds went, all together: as last asked, while that holds.
pub(crate) async fn state(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    sha: &str,
) -> Option<CheckState> {
    if let Some(state) = known(repo, sha) {
        return state;
    }
    let url = format!(
        "{}/commit/{sha}/statuses?pagelen=100&fields=values.state",
        repo.api()
    );
    // Not read (Bitbucket left alone a while, say): nothing to say, and nothing kept.
    let answer = get(client, &url, sign_in).await.ok()?;
    if !answer.status().is_success() {
        remember(repo, sha, None);
        return None;
    }
    let page: Page<RawStatus> = answer.json().await.ok()?;
    let checks: Vec<Check> = page.values.into_iter().map(status_check).collect();
    let state = crate::ci::summary(&checks);
    remember(repo, sha, state);
    state
}

/// How the builds of each of `ids` (full commit ids, newest first) went, for those that have
/// any: the newest few, as Bitbucket allows few requests.
pub(crate) async fn commit_states(
    repo: &Repo,
    sign_in: Option<&Credential>,
    ids: &[String],
) -> Vec<(String, CheckState)> {
    let Ok(client) = super::client() else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for id in ids.iter().take(most_commits(sign_in.is_some())) {
        if let Some(state) = state(&client, repo, sign_in, id).await {
            found.push((id.clone(), state));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_builds_from_pipelines_and_other_servers() {
        // Recorded from Bitbucket: a pull request's two Bamboo builds, and a commit's pipeline.
        let page: Page<RawStatus> =
            serde_json::from_str(include_str!("../../tests/bitbucket/statuses.json"))
                .unwrap_or_else(|e| panic!("{e}"));
        let mut checks: Vec<Check> = page.values.into_iter().map(status_check).collect();
        sort_checks(&mut checks);
        assert_eq!(checks.len(), 3);
        let pipeline = checks
            .iter()
            .find(|check| check.workflow.as_deref() == Some("Pipelines"))
            .unwrap_or_else(|| panic!("no pipeline in {checks:?}"));
        assert_eq!(pipeline.name, "Pipeline #60");
        assert_eq!(pipeline.trigger.as_deref(), Some("on push to master"));
        assert_eq!(pipeline.state, Some(CheckState::Success));
        assert_eq!(pipeline.detail, None);
        assert_eq!(
            pipeline.url.as_deref(),
            Some("https://bitbucket.org/northwind/brush-engine/addon/pipelines/home#!/results/60")
        );
        assert_eq!(
            pipeline.started_at.as_deref(),
            Some("2018-06-04T16:27:02.306156+00:00")
        );
        assert_eq!(
            pipeline.finished_at.as_deref(),
            Some("2018-06-04T16:31:40.634344+00:00")
        );
        let bamboo = checks
            .iter()
            .find(|check| check.detail.as_deref() == Some("9878 passed"))
            .unwrap_or_else(|| panic!("no Bamboo build in {checks:?}"));
        assert_eq!(
            bamboo.name,
            "Atlas UI - master (AUIM) - issue-ATLAS-212-reviewers"
        );
        assert_eq!(bamboo.workflow, None);
        assert_eq!(crate::ci::summary(&checks), Some(CheckState::Success));
    }

    #[test]
    fn reads_a_running_build_without_an_end() {
        let raw: RawStatus = serde_json::from_value(serde_json::json!({
            "key": "{3f2a}", "name": "Pipeline #61 for feature/brushes", "state": "INPROGRESS",
            "url": "https://bitbucket.org/maya/sketch/pipelines/results/61",
            "refname": "feature/brushes",
            "created_on": "2026-12-08T10:00:00+00:00", "updated_on": "2026-12-08T10:01:00+00:00"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let check = status_check(raw);
        assert_eq!(check.state, Some(CheckState::Pending));
        assert_eq!(
            check.started_at.as_deref(),
            Some("2026-12-08T10:00:00+00:00")
        );
        assert_eq!(check.finished_at, None);
        assert_eq!(check.trigger.as_deref(), Some("on push to feature/brushes"));
        // A status with no name goes by its key; one set for a branch says which.
        let raw: RawStatus = serde_json::from_value(serde_json::json!({
            "key": "LINT", "state": "STOPPED", "refname": "main"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let check = status_check(raw);
        assert_eq!(
            (check.name.as_str(), check.state),
            ("LINT", Some(CheckState::Cancelled))
        );
        assert_eq!(check.trigger.as_deref(), Some("on main"));
        assert_eq!(pipeline("Pipeline #abc for main"), None);
    }
}
