//! CI on GitHub for any commit: the overall state of many commits in one GraphQL query
//! (each commit's "status check rollup", as GitHub shows next to it), and re-running a
//! commit's failed and cancelled workflow jobs.

use std::collections::{HashMap, HashSet};

use serde::Deserialize;

use super::pulls::job_state;
use super::runs::{annotations, stopped};
use super::{CheckState, api_request, client};
use crate::ci::Rerun;
use crate::ci_log::LogStep;
use crate::error::Result;

/// A rollup's state as a dot's colour, when its checks don't say more.
fn rollup_state(state: &str) -> Option<CheckState> {
    match state {
        "SUCCESS" => Some(CheckState::Success),
        "FAILURE" | "ERROR" => Some(CheckState::Failure),
        "PENDING" | "EXPECTED" => Some(CheckState::Pending),
        _ => None,
    }
}

/// The GraphQL query for `shas` (full commit ids) of `owner/name`.
fn query(full_name: &str, shas: &[String]) -> Option<String> {
    let (owner, name) = full_name.split_once('/')?;
    let safe = |text: &str| {
        text.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
    };
    if !safe(owner) || !safe(name) {
        return None;
    }
    let mut fields = String::new();
    for (index, sha) in shas.iter().enumerate() {
        if sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()) {
            fields.push_str(&format!(
                "c{index}: object(oid: \"{sha}\") {{ ... on Commit {{ statusCheckRollup {{ state contexts(first: 100) {{ nodes {{ ... on CheckRun {{ status conclusion }} ... on StatusContext {{ statusState: state }} }} }} }} }} }} "
            ));
        }
    }
    Some(format!(
        "query {{ repository(owner: \"{owner}\", name: \"{name}\") {{ {fields}}} }}"
    ))
}

#[derive(Deserialize)]
struct Answer {
    data: Option<Data>,
}

#[derive(Deserialize)]
struct Data {
    repository: Option<HashMap<String, Option<Object>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Object {
    status_check_rollup: Option<Rollup>,
}

#[derive(Deserialize)]
struct Rollup {
    state: String,
    #[serde(default)]
    contexts: Option<Contexts>,
}

#[derive(Deserialize)]
struct Contexts {
    #[serde(default)]
    nodes: Vec<Context>,
}

/// One of a commit's checks (a check run) or statuses, in GraphQL's words.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct Context {
    status: Option<String>,
    conclusion: Option<String>,
    status_state: Option<String>,
}

/// A commit's state from its checks. GitHub's rollup counts a cancelled run (a build
/// replaced by a newer one, say) as failed; here it's cancelled, unless something failed.
fn contexts_state(contexts: &[Context]) -> Option<CheckState> {
    if contexts.is_empty() {
        return None;
    }
    let (mut failed, mut running, mut cancelled) = (false, false, false);
    for context in contexts {
        match (
            context.status.as_deref(),
            context.conclusion.as_deref(),
            context.status_state.as_deref(),
        ) {
            (_, _, Some("FAILURE" | "ERROR")) => failed = true,
            (_, _, Some("PENDING" | "EXPECTED")) => running = true,
            (Some(status), _, _) if status != "COMPLETED" => running = true,
            (_, Some("CANCELLED"), _) => cancelled = true,
            (
                _,
                Some("FAILURE" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE" | "STALE"),
                _,
            ) => failed = true,
            _ => {}
        }
    }
    Some(if failed {
        CheckState::Failure
    } else if running {
        CheckState::Pending
    } else if cancelled {
        CheckState::Cancelled
    } else {
        CheckState::Success
    })
}

/// The overall CI state of each of `shas` that has one (GraphQL needs a token).
pub(crate) async fn commit_states(
    full_name: &str,
    token: &str,
    shas: &[String],
) -> HashMap<String, CheckState> {
    let mut states = HashMap::new();
    let Some(query) = query(full_name, shas) else {
        return states;
    };
    let Ok(client) = client() else {
        return states;
    };
    let answer = client
        .post("https://api.github.com/graphql")
        .bearer_auth(token)
        .json(&serde_json::json!({ "query": query }))
        .send()
        .await;
    let Ok(answer) = answer else {
        return states;
    };
    let Ok(Answer {
        data: Some(Data {
            repository: Some(objects),
        }),
    }) = answer.json::<Answer>().await
    else {
        return states;
    };
    for (alias, object) in objects {
        let index = alias
            .strip_prefix('c')
            .and_then(|n| n.parse::<usize>().ok());
        if let (Some(sha), Some(state)) = (
            index.and_then(|index| shas.get(index)),
            object
                .and_then(|o| o.status_check_rollup)
                .and_then(|rollup| {
                    rollup
                        .contexts
                        .as_ref()
                        .and_then(|contexts| contexts_state(&contexts.nodes))
                        .or_else(|| rollup_state(&rollup.state))
                }),
        ) {
            states.insert(sha.clone(), state);
        }
    }
    states
}

#[derive(Deserialize)]
struct Runs {
    workflow_runs: Vec<Run>,
}

#[derive(Deserialize)]
struct Run {
    id: u64,
    conclusion: Option<String>,
    workflow_id: u64,
    event: String,
}

#[derive(Deserialize)]
struct Jobs {
    #[serde(default)]
    jobs: Vec<RunJob>,
}

/// A job of a run, as far as running it again goes.
#[derive(Deserialize)]
struct RunJob {
    id: u64,
    conclusion: Option<String>,
}

/// The runs to run again of a commit's: each workflow's latest for each reason it ran (as
/// the checks show them: an older one was replaced), if it failed or was cancelled.
fn runs_to_rerun(mut runs: Vec<Run>) -> Vec<Run> {
    runs.sort_by_key(|run| std::cmp::Reverse(run.id));
    let mut seen = HashSet::new();
    runs.retain(|run| seen.insert((run.workflow_id, run.event.clone())));
    runs.retain(|run| {
        matches!(
            run.conclusion.as_deref(),
            Some("failure" | "cancelled" | "timed_out")
        )
    });
    runs
}

/// Whether a run's jobs failed, and whether any were cancelled, as the checks show them: a
/// job cancelled because it ran out of time (one of `out_of_time`) failed.
fn failed_and_cancelled(jobs: &[RunJob], out_of_time: &HashSet<u64>) -> (bool, bool) {
    let failed = jobs.iter().any(|job| {
        matches!(job.conclusion.as_deref(), Some("failure" | "timed_out"))
            || out_of_time.contains(&job.id)
    });
    let cancelled = jobs.iter().any(|job| {
        job.conclusion.as_deref() == Some("cancelled") && !out_of_time.contains(&job.id)
    });
    (failed, cancelled)
}

/// Re-run the failed and cancelled jobs of `sha`'s workflow runs (GitHub's "Re-run failed
/// jobs" runs the cancelled ones again too); what that ran.
pub(crate) async fn rerun_failed(full_name: &str, token: &str, sha: &str) -> Result<Rerun> {
    let client = client()?;
    let base = format!("https://api.github.com/repos/{full_name}/actions/runs");
    let runs: Runs = api_request(
        &client,
        format!("{base}?head_sha={sha}&per_page=100"),
        Some(token),
    )
    .send()
    .await
    .map_err(|e| format!("Couldn't reach GitHub ({e})"))?
    .json()
    .await
    .map_err(|e| format!("Couldn't read GitHub's answer ({e})"))?;
    let mut rerun = Rerun::default();
    for run in runs_to_rerun(runs.workflow_runs) {
        let id = run.id;
        let jobs: Jobs = api_request(
            &client,
            format!("{base}/{id}/jobs?per_page=100"),
            Some(token),
        )
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitHub ({e})"))?
        .json()
        .await
        .map_err(|e| format!("Couldn't read GitHub's answer ({e})"))?;
        // Failed, with no job failed: some were stopped. What GitHub says on each says
        // whether it ran out of time (failed) or had no machine (cancelled), as in the checks.
        let mut out_of_time = HashSet::new();
        if run.conclusion.as_deref() == Some("failure")
            && failed_and_cancelled(&jobs.jobs, &out_of_time) == (false, true)
        {
            for job in jobs
                .jobs
                .iter()
                .filter(|job| job.conclusion.as_deref() == Some("cancelled"))
            {
                let said = annotations(&client, full_name, Some(token), job.id).await;
                if stopped(&said).is_some_and(|(state, _)| state == CheckState::Failure) {
                    out_of_time.insert(job.id);
                }
            }
        }
        let (failed, cancelled) = failed_and_cancelled(&jobs.jobs, &out_of_time);
        // A run cancelled before its jobs started has none to run again.
        if !failed && !cancelled {
            continue;
        }
        let answer = client
            .post(format!("{base}/{id}/rerun-failed-jobs"))
            .header("Accept", "application/vnd.github+json")
            .header("X-GitHub-Api-Version", "2022-11-28")
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
        if !answer.status().is_success() {
            return Err(match answer.status().as_u16() {
                403 | 404 => "GitHub didn't let you re-run them: the token may not be allowed to run workflows here.".into(),
                _ => format!("GitHub didn't re-run them ({}).", answer.status()).into(),
            });
        }
        rerun.add(failed, cancelled);
    }
    Ok(rerun)
}

#[derive(Deserialize)]
struct JobSteps {
    #[serde(default)]
    steps: Vec<JobStep>,
}

#[derive(Deserialize)]
struct JobStep {
    name: String,
    status: String,
    conclusion: Option<String>,
    started_at: Option<String>,
    completed_at: Option<String>,
}

/// GitHub Actions job `job`'s steps, and its log (None when GitHub didn't give it: it does
/// only with a token, and keeps logs for a while).
pub(crate) async fn job_log(
    full_name: &str,
    token: Option<&str>,
    job: u64,
) -> Result<(Vec<LogStep>, Option<String>)> {
    let client = client()?;
    let url = format!("https://api.github.com/repos/{full_name}/actions/jobs/{job}");
    let answer = api_request(&client, url.clone(), token)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
    if !answer.status().is_success() {
        return Err(format!("GitHub didn't find that job ({}).", answer.status()).into());
    }
    let steps = answer
        .json::<JobSteps>()
        .await
        .map_err(|e| format!("Couldn't read GitHub's answer ({e})"))?
        .steps
        .into_iter()
        .map(|step| LogStep {
            state: job_state(&step.status, step.conclusion.as_deref()).0,
            name: step.name,
            started_at: step.started_at,
            finished_at: step.completed_at,
        })
        .collect();
    let Some(token) = token else {
        return Ok((steps, None));
    };
    // GitHub answers with where to download it from, which reqwest follows (without the token).
    let answer = api_request(&client, format!("{url}/logs"), Some(token))
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
    if !answer.status().is_success() {
        return Ok((steps, None));
    }
    let log = answer
        .text()
        .await
        .map_err(|e| format!("Couldn't read the log ({e})"))?;
    Ok((steps, Some(log)))
}

/// Run GitHub Actions job `job` again.
pub(crate) async fn rerun_job(full_name: &str, token: &str, job: u64) -> Result<()> {
    let answer = client()?
        .post(format!(
            "https://api.github.com/repos/{full_name}/actions/jobs/{job}/rerun"
        ))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .bearer_auth(token)
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitHub ({e})"))?;
    if answer.status().is_success() {
        return Ok(());
    }
    Err(match answer.status().as_u16() {
        403 | 404 => "GitHub didn't let you run it again: the token may not be allowed to run workflows here.".into(),
        409 => "GitHub can't run it again yet: its workflow is still running.".into(),
        _ => format!("GitHub didn't run it again ({}).", answer.status()).into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(status: &str, conclusion: Option<&str>) -> Context {
        Context {
            status: Some(status.into()),
            conclusion: conclusion.map(Into::into),
            status_state: None,
        }
    }

    #[test]
    fn a_cancelled_build_is_cancelled_not_failed() {
        let done = |conclusion| run("COMPLETED", Some(conclusion));
        // A build replaced by a newer one: cancelled, grey.
        assert_eq!(
            contexts_state(&[done("SUCCESS"), done("CANCELLED")]),
            Some(CheckState::Cancelled)
        );
        // Something that really failed still fails, and running still runs.
        assert_eq!(
            contexts_state(&[done("CANCELLED"), done("FAILURE")]),
            Some(CheckState::Failure)
        );
        assert_eq!(
            contexts_state(&[done("CANCELLED"), run("IN_PROGRESS", None)]),
            Some(CheckState::Pending)
        );
        assert_eq!(
            contexts_state(&[done("SUCCESS"), done("SKIPPED")]),
            Some(CheckState::Success)
        );
        // Commit statuses count too.
        let status = Context {
            status_state: Some("ERROR".into()),
            ..Context::default()
        };
        assert_eq!(
            contexts_state(&[done("SUCCESS"), status]),
            Some(CheckState::Failure)
        );
        assert_eq!(contexts_state(&[]), None);
    }

    #[test]
    fn asks_for_many_commits_in_one_query() {
        let shas = vec!["a".repeat(40), "not-an-id".into(), "b".repeat(40)];
        let asked = query("studio/feast", &shas).unwrap();
        assert!(asked.starts_with("query { repository(owner: \"studio\", name: \"feast\")"));
        assert!(asked.contains(&format!("c0: object(oid: \"{}\")", "a".repeat(40))));
        assert!(asked.contains(&format!("c2: object(oid: \"{}\")", "b".repeat(40))));
        assert!(!asked.contains("not-an-id"));
        assert!(query(r#"studio/fe"ast"#, &shas).is_none());
        assert_eq!(rollup_state("EXPECTED"), Some(CheckState::Pending));
    }

    fn workflow_run(id: u64, workflow_id: u64, event: &str, conclusion: Option<&str>) -> Run {
        Run {
            id,
            conclusion: conclusion.map(Into::into),
            workflow_id,
            event: event.into(),
        }
    }

    #[test]
    fn runs_again_each_workflows_latest_run_that_failed_or_was_cancelled() {
        let ids = |runs: Vec<Run>| -> Vec<u64> {
            runs_to_rerun(runs).into_iter().map(|run| run.id).collect()
        };
        assert_eq!(
            ids(vec![
                // Checks on a pull request: run twice (its description edited); the first was
                // cancelled by the second, which passed. Nothing to run again there.
                workflow_run(10, 1, "pull_request", Some("cancelled")),
                workflow_run(12, 1, "pull_request", Some("success")),
                // Build on the push: no machine was free for a job (GitHub calls it failed).
                workflow_run(11, 2, "push", Some("failure")),
                // The same workflow for another reason is a run of its own.
                workflow_run(13, 1, "push", Some("cancelled")),
                // Still running, and one that ran out of time.
                workflow_run(14, 3, "push", None),
                workflow_run(15, 4, "push", Some("timed_out")),
                workflow_run(16, 5, "push", Some("skipped")),
            ]),
            [15, 13, 11]
        );
        assert!(ids(Vec::new()).is_empty());
    }

    fn job(id: u64, conclusion: Option<&str>) -> RunJob {
        RunJob {
            id,
            conclusion: conclusion.map(Into::into),
        }
    }

    #[test]
    fn tells_failed_jobs_from_cancelled_ones() {
        let none = HashSet::new();
        // As seen on ForgeGIT's own checks: macOS had no machine free, the rest passed.
        let no_machine = [
            job(1, Some("success")),
            job(2, Some("cancelled")),
            job(3, Some("success")),
        ];
        assert_eq!(failed_and_cancelled(&no_machine, &none), (false, true));
        let both = [job(1, Some("failure")), job(2, Some("cancelled"))];
        assert_eq!(failed_and_cancelled(&both, &none), (true, true));
        assert_eq!(
            failed_and_cancelled(&[job(1, Some("timed_out")), job(2, Some("skipped"))], &none),
            (true, false)
        );
        // Cancelled because it ran out of time: the checks call it failed.
        let out_of_time = HashSet::from([2]);
        assert_eq!(
            failed_and_cancelled(&no_machine, &out_of_time),
            (true, false)
        );
        // Cancelled before any job started: nothing to run again.
        assert_eq!(failed_and_cancelled(&[], &none), (false, false));
        assert_eq!(
            failed_and_cancelled(&[job(1, Some("success")), job(2, None)], &none),
            (false, false)
        );
    }
}
