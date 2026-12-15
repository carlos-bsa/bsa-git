//! CI on GitLab for any commit: its latest pipeline's state, its jobs, and retrying its
//! failed and cancelled ones.

use serde::Deserialize;

use super::requests::{RawJob, job_check};
use super::{Project, auth_mode, get, pipeline_state};
use crate::ci::{Rerun, failed_and_cancelled};
use crate::error::Result;
use crate::github::{CheckState, client};
use crate::requests::{Check, sort_checks};

#[derive(Deserialize)]
struct RawCommit {
    last_pipeline: Option<RawPipeline>,
}

#[derive(Deserialize)]
struct RawPipeline {
    id: u64,
    status: String,
    web_url: Option<String>,
}

/// How to send the token: as a personal access token or an OAuth token (None: without).
async fn bearer(
    client: &reqwest::Client,
    project: &Project,
    token: Option<&str>,
) -> (Option<String>, bool) {
    match token {
        Some(token) => match auth_mode(client, project, token).await {
            Ok(Some(bearer)) => (Some(token.to_owned()), bearer),
            _ => (None, false),
        },
        None => (None, false),
    }
}

async fn last_pipeline(
    client: &reqwest::Client,
    project: &Project,
    token: Option<&str>,
    bearer: bool,
    sha: &str,
) -> Option<RawPipeline> {
    if !sha.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let url = format!("{}/repository/commits/{sha}", project.api);
    let answer = get(client, &url, token, bearer).await.ok()?;
    if !answer.status().is_success() {
        return None;
    }
    answer.json::<RawCommit>().await.ok()?.last_pipeline
}

/// The latest pipeline's state for each of `shas` that has one.
pub(crate) async fn commit_states(
    project: &Project,
    token: Option<&str>,
    shas: &[String],
) -> Vec<(String, CheckState)> {
    let Ok(client) = client() else {
        return Vec::new();
    };
    let (token, bearer) = bearer(&client, project, token).await;
    let mut tasks = Vec::new();
    for sha in shas {
        let (client, project, token, sha) =
            (client.clone(), project.clone(), token.clone(), sha.clone());
        tasks.push(tauri::async_runtime::spawn(async move {
            let pipeline = last_pipeline(&client, &project, token.as_deref(), bearer, &sha).await;
            pipeline
                .and_then(|p| pipeline_state(&p.status))
                .map(|state| (sha, state))
        }));
    }
    let mut states = Vec::new();
    for task in tasks {
        if let Ok(Some(found)) = task.await {
            states.push(found);
        }
    }
    states
}

/// The jobs of `sha`'s latest pipeline, failures first.
pub(crate) async fn commit_checks(project: &Project, token: Option<&str>, sha: &str) -> Vec<Check> {
    let mut checks = pipeline_jobs(project, token, sha)
        .await
        .map(|(_, jobs)| jobs)
        .unwrap_or_default();
    sort_checks(&mut checks);
    checks
}

/// The jobs of `sha`'s latest pipeline in the order they run, stage by stage (each a check,
/// its stage as its workflow), and the pipeline's page.
pub(crate) async fn pipeline_jobs(
    project: &Project,
    token: Option<&str>,
    sha: &str,
) -> Option<(Option<String>, Vec<Check>)> {
    let client = client().ok()?;
    let (token, bearer) = bearer(&client, project, token).await;
    let pipeline = last_pipeline(&client, project, token.as_deref(), bearer, sha).await?;
    let url = format!(
        "{}/pipelines/{}/jobs?per_page=100",
        project.api, pipeline.id
    );
    let mut jobs: Vec<Check> = match get(&client, &url, token.as_deref(), bearer).await {
        Ok(answer) if answer.status().is_success() => answer
            .json::<Vec<RawJob>>()
            .await
            .map(|jobs| jobs.into_iter().map(job_check).collect())
            .unwrap_or_default(),
        _ => Vec::new(),
    };
    // Newest first: a pipeline's jobs are made stage by stage, so the oldest come first.
    jobs.reverse();
    Some((pipeline.web_url, jobs))
}

/// Retry the failed and cancelled jobs of `sha`'s latest pipeline (GitLab retries both);
/// what that ran.
pub(crate) async fn retry_pipeline(project: &Project, token: &str, sha: &str) -> Result<Rerun> {
    let client = client()?;
    let (token, bearer) = bearer(&client, project, Some(token)).await;
    let token = token.ok_or(
        "GitLab didn't accept the token git keeps for it. Push or fetch to sign in again.",
    )?;
    let pipeline = last_pipeline(&client, project, Some(&token), bearer, sha)
        .await
        .ok_or("That commit has no pipeline on GitLab.")?;
    // Which of its jobs failed and which were cancelled, to say so (when they can't be read,
    // that it's the failed ones).
    let url = format!(
        "{}/pipelines/{}/jobs?per_page=100",
        project.api, pipeline.id
    );
    let (failed, cancelled) = match get(&client, &url, Some(&token), bearer).await {
        Ok(answer) if answer.status().is_success() => match answer.json::<Vec<RawJob>>().await {
            Ok(jobs) => failed_and_cancelled(jobs.into_iter().map(|job| job_check(job).state)),
            Err(_) => (true, false),
        },
        _ => (true, false),
    };
    let mut rerun = Rerun::default();
    if !failed && !cancelled {
        return Ok(rerun);
    }
    let post = client.post(format!("{}/pipelines/{}/retry", project.api, pipeline.id));
    let post = if bearer {
        post.bearer_auth(&token)
    } else {
        post.header("PRIVATE-TOKEN", &token)
    };
    let answer = post
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitLab ({e})"))?;
    if !answer.status().is_success() {
        return Err(format!("GitLab didn't retry it ({}).", answer.status()).into());
    }
    rerun.add(failed, cancelled);
    Ok(rerun)
}

/// GitLab job `job`'s log (None when GitLab didn't give it).
pub(crate) async fn job_trace(
    project: &Project,
    token: Option<&str>,
    job: u64,
) -> Result<Option<String>> {
    let client = client()?;
    let (token, bearer) = bearer(&client, project, token).await;
    let url = format!("{}/jobs/{job}/trace", project.api);
    let answer = get(&client, &url, token.as_deref(), bearer)
        .await
        .map_err(|e| format!("Couldn't reach GitLab ({e})"))?;
    if !answer.status().is_success() {
        return Ok(None);
    }
    let trace = answer
        .text()
        .await
        .map_err(|e| format!("Couldn't read the log ({e})"))?;
    Ok(Some(trace))
}

/// Run GitLab job `job` again.
pub(crate) async fn retry_job(project: &Project, token: &str, job: u64) -> Result<()> {
    let client = client()?;
    let (token, bearer) = bearer(&client, project, Some(token)).await;
    let token = token.ok_or(
        "GitLab didn't accept the token git keeps for it. Push or fetch to sign in again.",
    )?;
    let post = client.post(format!("{}/jobs/{job}/retry", project.api));
    let post = if bearer {
        post.bearer_auth(&token)
    } else {
        post.header("PRIVATE-TOKEN", &token)
    };
    let answer = post
        .send()
        .await
        .map_err(|e| format!("Couldn't reach GitLab ({e})"))?;
    if !answer.status().is_success() {
        return Err(format!("GitLab didn't retry it ({}).", answer.status()).into());
    }
    Ok(())
}
