//! Bitbucket Cloud itself. These need bitbucket.org, so a plain `cargo test` leaves them
//! out (`cargo test --test bitbucket_live -- --ignored`):
//!
//! - the `bitbucket_` ones read a public repository, signed in only if the `account_`
//!   one, running beside them, has signed in by then;
//! - the `account_` one signs in to a Bitbucket account and writes to one of its
//!   repositories: a branch, a pull request, comments, a task, a draft and a merge, and,
//!   when the repository has Pipelines turned on, a pipeline that fails on purpose, run
//!   again. It needs the account's email, an API token with the scopes ForgeGIT lists, and
//!   the repository, in `BITBUCKET_TEST_EMAIL`, `BITBUCKET_TEST_TOKEN` and
//!   `BITBUCKET_TEST_REPO` (like "northwind/sandbox"), and passes without doing anything
//!   when they aren't set.
//!
//! Bitbucket allows a computer that isn't signed in 60 requests an hour, so the `bitbucket_`
//! ones ask for little; when Bitbucket says there were too many, they stop there and pass.

// Test code may panic: a failed setup fails the test.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use common::TempRepo;
use forgegit_lib::actions::Action;
use forgegit_lib::bitbucket::account;
use forgegit_lib::forks::{Fork, ForkForge, ForkParent, SyncBy};
use forgegit_lib::github::{CheckState, Forge, open_requests};
use forgegit_lib::requests::{
    NewRequest, RequestChange, RequestState, change_request, create_request, recent_requests,
    request_details,
};
use forgegit_lib::reviews::{self, MergeMethod, MergeRequestOptions};

/// Atlassian's interface library: public, with open pull requests and builds on them.
const PUBLIC_REPO: &str = "https://bitbucket.org/atlassian/aui.git";
const PUBLIC_API: &str = "https://api.bitbucket.org/2.0/repositories/atlassian/aui";

/// One of Atlassian's pipes: public, with Pipelines builds whose steps run side by side.
const PIPELINES_REPO: &str = "https://bitbucket.org/atlassian/aws-s3-deploy.git";
/// A commit of it on master, and its pipeline: a step, then three side by side, then one.
const PIPELINES_COMMIT: &str = "fdd0efb820730333c541a6828dcf06a944d9ae6f";

/// The app's work, waited for.
fn wait<T>(work: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(work)
}

fn on_bitbucket(name: &str) -> TempRepo {
    let repo = TempRepo::new(name);
    repo.git(&["remote", "add", "origin", PUBLIC_REPO]);
    repo
}

/// Whether Bitbucket said there were too many requests from this computer: not something
/// these tests can do anything about.
fn slowed_down(error: &impl std::fmt::Display) -> bool {
    let slowed = error.to_string().contains("slow down");
    if slowed {
        println!("Bitbucket asked to slow down: stopping here. {error}");
    }
    slowed
}

/// The open pull requests from the repository's own branches, newest first: their numbers,
/// straight from Bitbucket's API.
fn open_pulls() -> Option<Vec<u64>> {
    // As the app does before its first request.
    forgegit_lib::github::install_tls_provider();
    wait(async {
        let answer = reqwest::Client::builder()
            .user_agent("ForgeGIT tests")
            .build()
            .unwrap()
            .get(format!(
                "{PUBLIC_API}/pullrequests?state=OPEN&pagelen=10&fields=values.id,values.source.repository.full_name"
            ))
            .send()
            .await
            .unwrap();
        if answer.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            println!("Bitbucket asked to slow down: stopping here.");
            return None;
        }
        let page: serde_json::Value = answer.json().await.unwrap();
        Some(
            page["values"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|pull| pull["source"]["repository"]["full_name"] == "atlassian/aui")
                .map(|pull| pull["id"].as_u64().unwrap())
                .collect(),
        )
    })
}

#[test]
#[ignore = "reads Bitbucket"]
fn bitbucket_pull_requests_for_the_branch_labels() {
    let repo = on_bitbucket("bitbucket-pulls");
    let pulls = match wait(open_requests(repo.path())) {
        Ok(pulls) => pulls,
        Err(error) if slowed_down(&error) => return,
        Err(error) => panic!("{error}"),
    };
    println!(
        "{} open pull requests from the repository's own branches",
        pulls.len()
    );
    for pull in &pulls {
        assert_eq!(pull.forge, Forge::Bitbucket);
        assert_eq!(pull.remote, "origin");
        assert!(!pull.branch.is_empty() && !pull.author.is_empty());
        assert!(
            pull.url
                .starts_with("https://bitbucket.org/atlassian/aui/pull-requests/"),
            "{}",
            pull.url
        );
    }
    println!(
        "{} with builds",
        pulls.iter().filter(|pull| pull.checks.is_some()).count()
    );
}

#[test]
#[ignore = "reads Bitbucket"]
fn bitbucket_pull_request_view() {
    let repo = on_bitbucket("bitbucket-view");
    let Some(pulls) = open_pulls() else { return };
    let number = *pulls.first().expect("an open pull request");
    let details = match wait(request_details(repo.path(), number)) {
        Ok(details) => details,
        Err(error) if slowed_down(&error) => return,
        Err(error) => panic!("{error}"),
    };
    assert_eq!(details.number, number);
    assert_eq!(details.forge, Forge::Bitbucket);
    assert!(matches!(
        details.state,
        RequestState::Open | RequestState::Draft
    ));
    assert!(!details.title.is_empty() && !details.author.is_empty());
    assert!(!details.base.is_empty() && !details.branch.is_empty());
    // Whole ids, from the changed files' links: the commits aren't fetched here.
    for id in [&details.base_sha, &details.head_sha].into_iter().flatten() {
        assert!(id.len() == 40 || id.len() == 12, "{id}");
    }
    println!(
        "#{number}: {} reviews, {} builds, {:?} files, mergeable {:?}",
        details.reviews.len(),
        details.checks.len(),
        details.files,
        details.mergeable
    );

    let talk = match wait(reviews::conversation(repo.path(), number)) {
        Ok(talk) => talk,
        Err(error) if slowed_down(&error) => return,
        Err(error) => panic!("{error}"),
    };
    // Who `you` are isn't checked: the `account_` test, in this same process, may have
    // signed in by now.
    assert!(!talk.merge_methods.is_empty());
    for comment in &talk.comments {
        assert!(!comment.author.is_empty() && !comment.created.is_empty());
        assert!(comment.line.is_none() || comment.path.is_some());
    }
    println!(
        "#{number}: {} comments; merges with {:?}",
        talk.comments.len(),
        talk.merge_methods
    );
}

#[test]
#[ignore = "reads Bitbucket"]
fn bitbucket_commit_builds() {
    let repo = on_bitbucket("bitbucket-builds");
    let Some(pulls) = open_pulls() else { return };
    // The first open pull request with builds: its last commit's.
    for number in pulls.into_iter().take(3) {
        let details = match wait(request_details(repo.path(), number)) {
            Ok(details) => details,
            Err(error) if slowed_down(&error) => return,
            Err(error) => panic!("{error}"),
        };
        let Some(head) = details.head_sha else {
            continue;
        };
        let checks = match wait(forgegit_lib::ci::commit_checks(repo.path(), head)) {
            Ok(checks) => checks,
            Err(error) if slowed_down(&error) => return,
            Err(error) => panic!("{error}"),
        };
        if checks.checks.is_empty() {
            continue;
        }
        assert_eq!(checks.site, "Bitbucket");
        assert!(!checks.can_rerun);
        for check in &checks.checks {
            assert!(!check.name.is_empty());
            let url = check.url.as_deref().unwrap_or_default();
            assert!(url.is_empty() || url.starts_with("https://"), "{url}");
            println!(
                "{:?} / {} ({:?}): {:?}",
                check.workflow, check.name, check.trigger, check.state
            );
        }
        return;
    }
    println!("None of the first open pull requests had builds.");
}

#[test]
#[ignore = "reads Bitbucket"]
fn bitbucket_pipeline_steps_side_by_side() {
    let repo = TempRepo::new("bitbucket-pipelines");
    repo.git(&["remote", "add", "origin", PIPELINES_REPO]);
    let runs = match wait(forgegit_lib::ci::commit_runs(
        repo.path(),
        PIPELINES_COMMIT.into(),
    )) {
        Ok(runs) => runs,
        Err(error) if slowed_down(&error) => return,
        Err(error) => panic!("{error}"),
    };
    assert_eq!(runs.site, "Bitbucket");
    let Some(run) = runs.runs.iter().find(|run| run.name == "Pipeline #189") else {
        // Bitbucket answers no pipelines when it has slowed this computer down, too.
        println!(
            "No pipeline #189 now: {:?}",
            runs.runs.iter().map(|run| &run.name).collect::<Vec<_>>()
        );
        return;
    };
    assert_eq!(run.trigger.as_deref(), Some("on push to master"));
    assert_eq!(run.state, Some(CheckState::Success));
    // From the commit's bitbucket-pipelines.yml.
    assert_eq!(
        run.groups
            .iter()
            .map(|group| group.jobs.len())
            .collect::<Vec<_>>(),
        [1, 3, 1]
    );
    assert!(run.groups[1].matrix);
    for job in run.groups.iter().flat_map(|group| &group.jobs) {
        let url = job.url.as_deref().unwrap_or_default();
        assert!(
            url.starts_with(
                "https://bitbucket.org/atlassian/aws-s3-deploy/pipelines/results/189/steps/%7B"
            ),
            "{url}"
        );
        assert!(job.started_at.is_some() && job.finished_at.is_some());
    }
    println!(
        "{}: {:?}",
        run.name,
        run.groups
            .iter()
            .map(|group| group
                .jobs
                .iter()
                .map(|job| job.name.as_str())
                .collect::<Vec<_>>())
            .collect::<Vec<_>>()
    );
}

#[test]
#[ignore = "reads Bitbucket"]
fn bitbucket_fork_compared_with_git() {
    common::sign_ins_kept_apart();
    let fork = Fork {
        forge: ForkForge::Bitbucket,
        server: "bitbucket.org".into(),
        site: "Bitbucket".into(),
        id: 0,
        owner: "atlassian".into(),
        name: "atlassian-pocketknife-dynamic-modules".into(),
        branch: "master".into(),
        private: false,
        url: "https://bitbucket.org/atlassian/atlassian-pocketknife-dynamic-modules".into(),
        git_url: "https://bitbucket.org/atlassian/atlassian-pocketknife-dynamic-modules.git".into(),
        pushed: None,
        compare_url: String::new(),
        sync_by: SyncBy::Git,
        parent: ForkParent {
            id: 0,
            owner: "atlassian".into(),
            name: "atlassian-pocketknife".into(),
            branch: "master".into(),
            url: "https://bitbucket.org/atlassian/atlassian-pocketknife".into(),
            git_url: "https://bitbucket.org/atlassian/atlassian-pocketknife.git".into(),
        },
    };
    let status = wait(forgegit_lib::forks::status(&fork)).unwrap();
    // They went separate ways long ago.
    assert!(status.new > 0 && status.own > 0, "{status:?}");
    assert_eq!(status.commits.len(), (status.new as usize).min(20));
    for commit in &status.commits {
        assert_eq!(commit.id.len(), 40);
        assert!(!commit.summary.is_empty() && !commit.date.is_empty());
    }
    println!(
        "{} new, {} of its own; newest: {}",
        status.new, status.own, status.commits[0].summary
    );
}

#[test]
#[ignore = "reads Bitbucket"]
fn bitbucket_pull_requests_for_team_activity() {
    let repo = on_bitbucket("bitbucket-team");
    let recent = match wait(recent_requests(repo.path())) {
        Ok(recent) => recent,
        Err(error) if slowed_down(&error) => return,
        Err(error) => panic!("{error}"),
    };
    if recent.is_empty() {
        println!("Bitbucket gave none (slowed down?)");
        return;
    }
    for request in &recent {
        assert!(!request.title.is_empty() && !request.created.is_empty());
        if let Some(merged) = &request.merged {
            assert!(merged.as_str() >= request.created.as_str().get(..10).unwrap_or_default());
            assert_eq!(request.closed.as_ref(), Some(merged));
        }
    }
    println!(
        "{} pull requests: {} merged, {} open",
        recent.len(),
        recent
            .iter()
            .filter(|request| request.merged.is_some())
            .count(),
        recent
            .iter()
            .filter(|request| request.merged.is_none() && request.closed.is_none())
            .count()
    );
}

/// The account and repository the `account_` test writes to, from the environment, if
/// they're set.
struct Sandbox {
    email: String,
    token: String,
    /// Like "northwind/sandbox".
    repo: String,
}

fn sandbox_from_env() -> Option<Sandbox> {
    let var = |name: &str| {
        std::env::var(name)
            .ok()
            .filter(|value| !value.trim().is_empty())
    };
    match (
        var("BITBUCKET_TEST_EMAIL"),
        var("BITBUCKET_TEST_TOKEN"),
        var("BITBUCKET_TEST_REPO"),
    ) {
        (Some(email), Some(token), Some(repo)) => Some(Sandbox { email, token, repo }),
        _ => {
            println!(
                "BITBUCKET_TEST_EMAIL, BITBUCKET_TEST_TOKEN and BITBUCKET_TEST_REPO aren't all set: nothing to do."
            );
            None
        }
    }
}

/// A request to Bitbucket's API as the sandbox's account, for what the app doesn't do
/// itself: its answer, None when Bitbucket said no.
fn as_sandbox(
    sandbox: &Sandbox,
    method: reqwest::Method,
    path: &str,
    body: Option<serde_json::Value>,
) -> Option<serde_json::Value> {
    wait(async {
        let request = reqwest::Client::builder()
            .user_agent("ForgeGIT tests")
            .build()
            .unwrap()
            .request(method, format!("https://api.bitbucket.org/2.0{path}"))
            .basic_auth(&sandbox.email, Some(&sandbox.token));
        let request = match body {
            Some(body) => request.json(&body),
            None => request,
        };
        let answer = request.send().await.unwrap();
        if !answer.status().is_success() {
            println!("{path}: {}", answer.status());
            return None;
        }
        answer.json().await.ok()
    })
}

/// The sandbox's pipeline, on the test's branches only: its second command fails, so the
/// app has a failed step to say why of.
const TEST_PIPELINE: &str = "pipelines:
  branches:
    'forgegit-test/**':
      - step:
          name: Fails on purpose
          script:
            - echo \"ForgeGIT's test\"
            - test -f no-such-file
";

/// The test pipeline of `head`, pushed to `branch`: drawn once it's done, why its step failed,
/// and run again. The workspace's build minutes are few (50 a month on Bitbucket's free plan),
/// so the run started again is stopped at once, and a pipeline Bitbucket pauses, as it does
/// once they're used up, is said and left. `unsure` when Pipelines may be off: then no
/// pipeline within a minute means it is.
fn pipeline_checks(sandbox: &Sandbox, repo: &TempRepo, head: &str, branch: &str, unsure: bool) {
    let started = Instant::now();
    let deadline = started + Duration::from_secs(300);
    let run = loop {
        let runs = wait(forgegit_lib::ci::commit_runs(repo.path(), head.to_owned())).unwrap();
        if unsure && runs.runs.is_empty() && started.elapsed() > Duration::from_secs(60) {
            println!(
                "No pipeline started for {head} in a minute: Pipelines seems to be off for {}, so its steps aren't checked.",
                sandbox.repo
            );
            return;
        }
        if let Some(run) = runs
            .runs
            .iter()
            .find(|run| run.state.is_some_and(|state| state != CheckState::Pending))
        {
            break run.clone();
        }
        if let Some(stage) = paused(sandbox, head) {
            println!(
                "Bitbucket paused the pipeline ({stage}): the workspace may be out of build minutes, so it isn't checked."
            );
            return;
        }
        assert!(Instant::now() < deadline, "no finished pipeline: {runs:?}");
        std::thread::sleep(Duration::from_secs(10));
    };
    assert_eq!(run.state, Some(CheckState::Failure), "{run:?}");
    assert_eq!(
        run.trigger.as_deref(),
        Some(format!("on push to {branch}").as_str())
    );
    let step = &run.groups[0].jobs[0];
    assert_eq!(step.name, "Fails on purpose");
    let url = step.url.clone().unwrap();
    // A step's log can come a little after the step has ended.
    let deadline = Instant::now() + Duration::from_secs(90);
    let why = loop {
        let why = wait(forgegit_lib::ci_log::check_log(repo.path(), url.clone())).unwrap();
        if why.missing.is_none() || Instant::now() > deadline {
            break why;
        }
        std::thread::sleep(Duration::from_secs(10));
    };
    if why.missing.is_some() {
        log_answer(sandbox, &url);
    }
    assert_eq!(why.missing, None, "{why:?}");
    assert_eq!(why.step.as_deref(), Some("test -f no-such-file"), "{why:?}");
    assert_eq!(
        why.steps
            .iter()
            .map(|step| (step.name.as_str(), step.state))
            .collect::<Vec<_>>(),
        [
            ("Build setup", Some(CheckState::Success)),
            ("echo \"ForgeGIT's test\"", Some(CheckState::Success)),
            ("test -f no-such-file", Some(CheckState::Failure)),
        ]
    );
    assert!(why.can_rerun);
    let again = match wait(forgegit_lib::ci_log::rerun_job(repo.path(), url)) {
        Err(error) if error.to_string().contains("build minutes") => {
            println!("Bitbucket didn't run it again: {error}");
            return;
        }
        again => again.unwrap(),
    };
    println!("{again}");
    // Stopped before it uses any: it's enough that Bitbucket started it.
    let number: u64 = again
        .strip_prefix("Running the pipeline again, as #")
        .and_then(|rest| rest.split(|c: char| !c.is_ascii_digit()).next())
        .and_then(|digits| digits.parse().ok())
        .unwrap_or_else(|| panic!("no build number in {again:?}"));
    let path = format!("/repositories/{}/pipelines/{number}", sandbox.repo);
    let started = as_sandbox(sandbox, reqwest::Method::GET, &path, None)
        .unwrap_or_else(|| panic!("pipeline #{number} isn't there"));
    let uuid = started["uuid"].as_str().unwrap().replace(['{', '}'], "");
    let stop = format!(
        "/repositories/{}/pipelines/%7B{uuid}%7D/stopPipeline",
        sandbox.repo
    );
    as_sandbox(sandbox, reqwest::Method::POST, &stop, None);
}

/// What Bitbucket answers for the log of the step at `url` (its page), without following a
/// redirect: its status, where it sends the request (the host only, as the address is signed)
/// and the start of its body. For when the app couldn't read it.
fn log_answer(sandbox: &Sandbox, url: &str) {
    let Some((build, step)) = url
        .split_once("/pipelines/results/")
        .and_then(|(_, rest)| rest.split_once("/steps/"))
    else {
        return println!("No pipeline step in {url}");
    };
    let step = step.replace("%7B", "").replace("%7D", "");
    let path = format!("/repositories/{}/pipelines/{build}", sandbox.repo);
    let Some(pipeline) = as_sandbox(sandbox, reqwest::Method::GET, &path, None) else {
        return;
    };
    let pipeline = pipeline["uuid"]
        .as_str()
        .unwrap_or_default()
        .replace(['{', '}'], "");
    let log = format!(
        "https://api.bitbucket.org/2.0/repositories/{}/pipelines/%7B{pipeline}%7D/steps/%7B{step}%7D/log",
        sandbox.repo
    );
    wait(async {
        let answer = reqwest::Client::builder()
            .user_agent("ForgeGIT tests")
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap()
            .get(&log)
            .basic_auth(&sandbox.email, Some(&sandbox.token))
            .send()
            .await
            .unwrap();
        let status = answer.status();
        let to = answer
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|location| location.to_str().ok())
            .and_then(|location| reqwest::Url::parse(location).ok())
            .and_then(|location| location.host_str().map(str::to_owned));
        let body = answer.text().await.unwrap_or_default();
        println!(
            "The step's log: {status}, to {to:?}: {}",
            body.chars().take(300).collect::<String>()
        );
    });
}

/// The stage of `head`'s pipeline when Bitbucket has paused or halted it, as it does once the
/// workspace's build minutes are used up (the test pipeline has no manual step to pause it).
fn paused(sandbox: &Sandbox, head: &str) -> Option<String> {
    let path = format!(
        "/repositories/{}/pipelines/?target.commit.hash={head}&sort=-created_on",
        sandbox.repo
    );
    let found = as_sandbox(sandbox, reqwest::Method::GET, &path, None)?;
    found["values"].as_array()?.iter().find_map(|pipeline| {
        let stage = pipeline["state"]["stage"]["name"].as_str()?;
        matches!(stage, "PAUSED" | "HALTED").then(|| stage.to_owned())
    })
}

/// Every step from signing in to merging a pull request, on a repository of the account's
/// own: in one test, as each step needs the one before.
#[test]
#[ignore = "writes to a Bitbucket repository"]
fn account_from_signing_in_to_merging() {
    let Some(sandbox) = sandbox_from_env() else {
        return;
    };
    common::sign_ins_kept_apart();
    forgegit_lib::github::install_tls_provider();

    // Signing in keeps the token for the API and for git.
    let you = wait(account::sign_in(&sandbox.email, &sandbox.token)).unwrap();
    assert!(!you.username.is_empty());
    assert_eq!(you.git_note, None);
    let status = wait(account::status(None)).unwrap();
    assert_eq!(
        status.account.map(|found| found.username),
        Some(you.username.clone())
    );

    // The repository is among yours, and git clones it with the sign-in it keeps.
    let repos = wait(account::repositories(None)).unwrap();
    let listed = repos
        .iter()
        .find(|listed| {
            format!("{}/{}", listed.owner, listed.name).eq_ignore_ascii_case(&sandbox.repo)
        })
        .unwrap_or_else(|| {
            panic!(
                "{} isn't among {:?}",
                sandbox.repo,
                repos
                    .iter()
                    .map(|r| format!("{}/{}", r.owner, r.name))
                    .collect::<Vec<_>>()
            )
        });
    assert_eq!(listed.forge, "Bitbucket");
    let mut repo = TempRepo::empty("bitbucket-account");
    repo.git(&["clone", "--quiet", &listed.url, "."]);
    let base = repo.git(&["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    let base = base.trim_start_matches("origin/").to_owned();

    // A branch of its own, pushed with the sign-in git keeps.
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let branch = format!("forgegit-test/{seconds}");
    repo.git(&["switch", "--quiet", "--create", &branch]);
    // A file of the run's own: each run's pull request is merged, so a file an earlier run
    // added is already there, and two runs at once don't touch the same file.
    std::fs::create_dir_all(repo.path().join("forgegit-test")).unwrap();
    // A pipeline that fails on purpose (merged with the rest, as the repository's main branch
    // doesn't run it). Whether Pipelines is on: its settings say, when the token may read them
    // (that takes admin:repository:bitbucket, which ForgeGIT doesn't ask for); else whether a
    // pipeline starts.
    let pipelines = as_sandbox(
        &sandbox,
        reqwest::Method::GET,
        &format!("/repositories/{}/pipelines_config", sandbox.repo),
        None,
    )
    .map(|config| config["enabled"] == true);
    let file = repo.path().join("bitbucket-pipelines.yml");
    let new_file = pipelines != Some(false)
        && std::fs::read_to_string(&file).ok().as_deref() != Some(TEST_PIPELINE);
    if new_file {
        std::fs::write(&file, TEST_PIPELINE).unwrap();
        repo.git(&["add", "bitbucket-pipelines.yml"]);
    }
    if pipelines == Some(false) {
        println!(
            "Pipelines isn't on for {}: its steps aren't checked.",
            sandbox.repo
        );
    }
    let head = repo.commit(&format!("{branch}.md"), "Check ForgeGIT against Bitbucket");
    repo.git(&["push", "--quiet", "origin", &branch]);

    // A pull request opened in ForgeGIT.
    let opened = wait(create_request(
        repo.path(),
        NewRequest {
            branch: branch.clone(),
            base: base.clone(),
            title: "Check ForgeGIT against Bitbucket".into(),
            body: "Opened by ForgeGIT's tests; merged by them too.".into(),
            draft: false,
            reviewers: Vec::new(),
        },
    ))
    .unwrap();
    assert_eq!(opened.forge, Forge::Bitbucket);
    assert_eq!(opened.branch, branch);
    let number = opened.number;
    let pulls = wait(open_requests(repo.path())).unwrap();
    assert!(pulls.iter().any(|pull| pull.number == number), "{pulls:?}");
    let details = wait(request_details(repo.path(), number)).unwrap();
    assert_eq!(details.state, RequestState::Open);
    assert_eq!(
        (details.base.as_str(), details.branch.as_str()),
        (base.as_str(), branch.as_str())
    );
    assert_eq!(details.head_sha.as_deref(), Some(head.as_str()));
    assert_eq!(details.files, Some(if new_file { 2 } else { 1 }));

    // Fetching it, as the pull request view does.
    let fetched = common::run(
        &repo,
        Action::FetchRequest {
            remote: "origin".into(),
            number,
            forge: Forge::Bitbucket,
            base: base.clone(),
            branch: Some(branch.clone()),
        },
    )
    .unwrap();
    assert_eq!(fetched, format!("Fetched #{number} from origin"));

    // A comment, and a reply in its thread.
    assert_eq!(
        wait(reviews::comment(
            repo.path(),
            number,
            "Looks right.".into(),
            None
        ))
        .unwrap(),
        "Commented"
    );
    let talk = wait(reviews::conversation(repo.path(), number)).unwrap();
    let mine = talk
        .comments
        .iter()
        .find(|comment| comment.body == "Looks right.")
        .expect("the comment");
    assert_eq!(talk.you.as_deref(), Some(mine.author.as_str()));
    wait(reviews::comment(
        repo.path(),
        number,
        "And reads right.".into(),
        mine.thread.clone(),
    ))
    .unwrap();
    let talk = wait(reviews::conversation(repo.path(), number)).unwrap();
    let reply = talk
        .comments
        .iter()
        .find(|comment| comment.body == "And reads right.")
        .expect("the reply");
    assert!(reply.reply);
    assert_eq!(reply.thread, mine.thread);

    // A task, made on Bitbucket: listed, and ticked off here.
    let task = as_sandbox(
        &sandbox,
        reqwest::Method::POST,
        &format!("/repositories/{}/pullrequests/{number}/tasks", sandbox.repo),
        Some(serde_json::json!({ "content": { "raw": "Check the test's file" } })),
    )
    .expect("a task");
    let task = task["id"].as_u64().unwrap();
    let talk = wait(reviews::conversation(repo.path(), number)).unwrap();
    let listed = talk
        .tasks
        .iter()
        .find(|each| each.id == task)
        .expect("the task");
    assert_eq!(
        (listed.text.as_str(), listed.done),
        ("Check the test's file", false)
    );
    let ticked = wait(reviews::set_task(repo.path(), number, task, true)).unwrap();
    assert!(ticked.done, "{ticked:?}");
    let talk = wait(reviews::conversation(repo.path(), number)).unwrap();
    assert!(talk.tasks.iter().any(|each| each.id == task && each.done));

    // Back to a draft, and ready for review again.
    let drafted = wait(change_request(
        repo.path(),
        number,
        RequestChange::Draft { draft: true },
    ))
    .unwrap();
    assert_eq!(drafted, format!("#{number} is a draft again"));
    assert_eq!(
        wait(request_details(repo.path(), number)).unwrap().state,
        RequestState::Draft
    );
    wait(change_request(
        repo.path(),
        number,
        RequestChange::Draft { draft: false },
    ))
    .unwrap();
    assert_eq!(
        wait(request_details(repo.path(), number)).unwrap().state,
        RequestState::Open
    );

    // You can't review your own.
    if let Some(name) = &you.name {
        let refused = wait(change_request(
            repo.path(),
            number,
            RequestChange::Reviewers {
                reviewers: vec![name.clone()],
            },
        ))
        .unwrap_err();
        assert!(
            refused
                .to_string()
                .contains("not the pull request's author"),
            "{refused}"
        );
    }

    // Team activity counts it, and your forks are listed without trouble.
    let recent = wait(recent_requests(repo.path())).unwrap();
    assert!(
        recent.iter().any(|request| request.number == number),
        "{recent:?}"
    );
    let forks = wait(forgegit_lib::bitbucket::forks::forks());
    assert!(forks.signed_in && forks.error.is_none(), "{forks:?}");
    println!("{} forks in your workspaces", forks.forks.len());

    // Its pipeline: drawn once it's done, why it failed, and run again.
    if pipelines != Some(false) {
        pipeline_checks(&sandbox, &repo, &head, &branch, pipelines.is_none());
    }

    // Merged, with a merge commit when the branch allows one, and its branch deleted.
    let method = if talk.merge_methods.contains(&MergeMethod::Merge) {
        MergeMethod::Merge
    } else {
        talk.merge_methods[0]
    };
    let merged = wait(reviews::merge(
        repo.path(),
        number,
        MergeRequestOptions {
            method,
            title: "Merge ForgeGIT's test".into(),
            message: String::new(),
            delete_branch: true,
        },
    ))
    .unwrap();
    println!("{merged}");
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        let state = wait(request_details(repo.path(), number)).unwrap().state;
        if state == RequestState::Merged {
            break;
        }
        assert!(Instant::now() < deadline, "still {state:?}");
        std::thread::sleep(Duration::from_secs(3));
    }

    account::sign_out(&sandbox.email, Some(&you.username)).unwrap();
    assert!(wait(account::status(None)).unwrap().account.is_none());
}
