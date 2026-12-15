//! A commit's checks on a Forgejo server: its commit statuses, which Forgejo's own Actions
//! set (one for each job, like "CI / test (push)") as other CI services do.

use serde::Deserialize;

use super::{Repo, get_json, status_state};
use crate::git::Credential;
use crate::github::CheckState;
use crate::requests::{Check, sort_checks};

/// At most this many commits are asked about at once (each is a request of its own).
const MOST_COMMITS: usize = 30;

#[derive(Deserialize)]
struct RawCombined {
    #[serde(default)]
    statuses: Vec<RawStatus>,
}

#[derive(Deserialize)]
pub(crate) struct RawStatus {
    #[serde(default)]
    context: String,
    /// "pending", "success", "error", "failure", "warning" or "skipped".
    #[serde(default)]
    status: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    target_url: Option<String>,
    #[serde(default)]
    created_at: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
}

/// "CI / test (push)", as Forgejo's Actions name a job's status, as (workflow, job,
/// trigger): ("CI", "test", "push"). Another service's, like "ci/woodpecker/pr/test", is
/// all job.
fn read_context(context: &str) -> (Option<&str>, &str, Option<&str>) {
    let (workflow, rest) = match context.split_once(" / ") {
        Some((workflow, rest)) => (Some(workflow.trim()), rest),
        // A workflow without a name: "/ build (push)".
        None => match context.strip_prefix("/ ") {
            Some(rest) => (None, rest),
            None => (None, context),
        },
    };
    let workflow = workflow.filter(|workflow| !workflow.is_empty());
    // The event in brackets at the end, like "(push)" or "(pull_request)".
    let event = rest
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("));
    match event {
        Some((job, event))
            if !event.is_empty() && event.chars().all(|c| c.is_ascii_lowercase() || c == '_') =>
        {
            (workflow, job, Some(event))
        }
        _ => (workflow, rest, None),
    }
}

/// How long a finished job took, from the end of its description, like "Successful in
/// 1m2s" or "Failing after 30s", in seconds.
fn took(description: &str) -> Option<u64> {
    let time = description
        .rsplit_once(" in ")
        .or_else(|| description.rsplit_once(" after "))?
        .1
        .trim();
    if time.is_empty() {
        return None;
    }
    let mut seconds = 0;
    let mut number = String::new();
    for c in time.chars() {
        if c.is_ascii_digit() {
            number.push(c);
            continue;
        }
        let value: u64 = number.parse().ok()?;
        number.clear();
        seconds += value
            * match c {
                'h' => 3600,
                'm' => 60,
                's' => 1,
                _ => return None,
            };
    }
    number.is_empty().then_some(seconds)
}

/// One of a commit's statuses as a check.
pub(crate) fn status_check(repo: &Repo, raw: RawStatus) -> Check {
    let description = raw.description.unwrap_or_default();
    let state = status_state(&raw.status, &description);
    let (workflow, job, event) = read_context(&raw.context);
    // A status is written again each time its job moves on: when it was last written is
    // when it started (while it runs) or finished. Its description says how long it took.
    let finished = matches!(
        state,
        Some(CheckState::Success | CheckState::Failure | CheckState::Cancelled)
    );
    let (started_at, finished_at) = if finished {
        let started = raw
            .updated_at
            .as_deref()
            .and_then(crate::ci_log::seconds)
            .zip(took(&description))
            .and_then(|(end, took)| u64::try_from(end).ok()?.checked_sub(took))
            .map(crate::problems::rfc3339);
        (started, raw.updated_at)
    } else if description.starts_with("Has started running") {
        (raw.created_at, None)
    } else {
        (None, None)
    };
    Check {
        name: job.to_owned(),
        state,
        url: raw
            .target_url
            .filter(|url| !url.is_empty())
            .map(|url| repo.page(&url)),
        detail: Some(description).filter(|text| !text.is_empty()),
        started_at,
        finished_at,
        workflow: workflow.map(str::to_owned),
        trigger: event.map(|event| format!("on {}", event.replace('_', " "))),
        suite: None,
    }
}

/// Commit `sha`'s checks: the latest status of each, failed ones first.
pub(crate) async fn commit_checks(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    sha: &str,
) -> Vec<Check> {
    let url = format!("{}/commits/{sha}/status?limit=100", repo.api());
    let Some(combined) = get_json::<RawCombined>(client, repo, &url, sign_in).await else {
        return Vec::new();
    };
    let mut checks: Vec<Check> = combined
        .statuses
        .into_iter()
        .map(|raw| status_check(repo, raw))
        .collect();
    sort_checks(&mut checks);
    checks
}

/// How commit `sha`'s checks went, all together.
pub(crate) async fn state(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    sha: &str,
) -> Option<CheckState> {
    crate::ci::summary(&commit_checks(client, repo, sign_in, sha).await)
}

/// How the checks of each of `ids` (full commit ids) went, for those that have any.
pub(crate) async fn commit_states(
    repo: &Repo,
    sign_in: Option<&Credential>,
    ids: &[String],
) -> Vec<(String, CheckState)> {
    let Ok(client) = crate::github::client() else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for id in ids.iter().take(MOST_COMMITS) {
        if let Some(state) = state(&client, repo, sign_in, id).await {
            found.push((id.clone(), state));
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    fn codeberg() -> Repo {
        Repo {
            remote: "origin".into(),
            host: "codeberg.org".into(),
            base: "https://codeberg.org".into(),
            full_name: "maya/notebook".into(),
        }
    }

    #[test]
    fn reads_an_actions_jobs_name() {
        assert_eq!(
            read_context("CI / test (push)"),
            (Some("CI"), "test", Some("push"))
        );
        assert_eq!(
            read_context("testing-integration / test-mariadb (v10.6) (pull_request)"),
            (
                Some("testing-integration"),
                "test-mariadb (v10.6)",
                Some("pull_request")
            )
        );
        assert_eq!(
            read_context("/ build (push)"),
            (None, "build", Some("push"))
        );
        assert_eq!(
            read_context("ci/woodpecker/pr/test"),
            (None, "ci/woodpecker/pr/test", None)
        );
        // Brackets that aren't an event stay in the name.
        assert_eq!(
            read_context("Build / package (Linux x64)"),
            (Some("Build"), "package (Linux x64)", None)
        );
    }

    #[test]
    fn reads_how_long_a_job_took() {
        assert_eq!(took("Successful in 18s"), Some(18));
        assert_eq!(took("Successful in 1m2s"), Some(62));
        assert_eq!(took("Failing after 1h0m30s"), Some(3630));
        assert_eq!(took("Has been cancelled"), None);
        assert_eq!(took("Waiting to run"), None);
        assert_eq!(took("Successful in a while"), None);
    }

    // A status as Codeberg answers it (from a real answer, trimmed).
    fn raw(status: &str, description: &str) -> RawStatus {
        serde_json::from_value(serde_json::json!({
            "context": "testing / test-unit (push)",
            "status": status,
            "description": description,
            "target_url": "/maya/notebook/actions/runs/223682/jobs/2",
            "created_at": "2026-12-05T14:06:02+01:00",
            "updated_at": "2026-12-05T14:06:02+01:00"
        }))
        .unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn makes_a_status_a_check() {
        let check = status_check(&codeberg(), raw("success", "Successful in 5m16s"));
        assert_eq!(check.name, "test-unit");
        assert_eq!(check.workflow.as_deref(), Some("testing"));
        assert_eq!(check.trigger.as_deref(), Some("on push"));
        assert_eq!(check.state, Some(CheckState::Success));
        assert_eq!(
            check.url.as_deref(),
            Some("https://codeberg.org/maya/notebook/actions/runs/223682/jobs/2")
        );
        // It finished at 13:06:02 UTC after 5m16s: it started at 13:00:46.
        assert_eq!(check.started_at.as_deref(), Some("2026-12-05T13:00:46Z"));
        assert_eq!(
            check.finished_at.as_deref(),
            Some("2026-12-05T14:06:02+01:00")
        );

        let running = status_check(&codeberg(), raw("pending", "Has started running"));
        assert_eq!(running.state, Some(CheckState::Pending));
        assert_eq!(
            running.started_at.as_deref(),
            Some("2026-12-05T14:06:02+01:00")
        );
        assert_eq!(running.finished_at, None);

        let waiting = status_check(&codeberg(), raw("pending", "Waiting to run"));
        assert_eq!((waiting.started_at, waiting.finished_at), (None, None));

        let cancelled = status_check(&codeberg(), raw("failure", "Has been cancelled"));
        assert_eq!(cancelled.state, Some(CheckState::Cancelled));
        assert_eq!(cancelled.started_at, None);
    }
}
