//! Bitbucket Cloud, against a stand-in for Bitbucket's API on this computer: it answers as
//! Bitbucket does (with answers recorded from Bitbucket, in `tests/bitbucket/`), and keeps
//! every request it was sent, to check what the app asked for and sent. The app is pointed
//! at it with `FORGEGIT_BITBUCKET_API`, which only a debug build reads.
//!
//! The tests against Bitbucket itself are in `bitbucket_live.rs`.

// Test code may panic: a failed setup fails the test.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use base64::Engine;
use common::TempRepo;
use forgegit_lib::bitbucket::account;
use forgegit_lib::github::{CheckState, Forge, open_requests};
use forgegit_lib::requests::{
    Mergeable, NewRequest, RequestChange, RequestState, ReviewState, change_request,
    create_request, recent_requests, request_details,
};
use forgegit_lib::reviews::{self, LineSide, MergeMethod, MergeRequestOptions, ReviewVerdict};
use serde_json::{Value, json};

/// One request the stand-in was sent.
#[derive(Debug, Clone)]
struct Asked {
    method: String,
    /// Its path after `/2.0`, without the query.
    path: String,
    query: String,
    /// Who it was signed in as: "email:token", from its Basic authorization.
    who: Option<String>,
    if_none_match: Option<String>,
    /// What it takes back, from its Accept header.
    accept: Option<String>,
    body: Value,
}

impl Asked {
    fn token(&self) -> Option<&str> {
        self.who.as_deref()?.split_once(':').map(|(_, token)| token)
    }
}

/// An answer: its status, headers and body.
struct Reply {
    status: u16,
    headers: Vec<(&'static str, String)>,
    body: String,
}

fn reply(status: u16, body: Value) -> Reply {
    Reply {
        status,
        headers: Vec::new(),
        body: body.to_string(),
    }
}

fn recorded(status: u16, text: &str) -> Reply {
    Reply {
        status,
        headers: Vec::new(),
        body: text.to_owned(),
    }
}

/// Bitbucket's error answer.
fn error(status: u16, message: &str, required: &[&str]) -> Reply {
    let mut body = json!({ "type": "error", "error": { "message": message } });
    if !required.is_empty() {
        body["error"]["detail"] = json!({ "required": required, "granted": ["account"] });
    }
    reply(status, body)
}

/// What the stand-in is told to do differently.
#[derive(Default)]
struct Switches {
    /// Turn every sign-in down, as for a token that has expired.
    refuse_all: bool,
    /// Answer the next request with "429 Too Many Requests".
    too_many: bool,
    /// Pipeline #189 was stopped while its tests ran, instead of failing.
    stopped: bool,
}

const MAYA: &str = "{8f3d2c1a-6b7e-4d5f-9a0b-1c2d3e4f5a6b}";
const LENA: &str = "{2a4c6e8f-1b3d-4f5a-8c7e-9d0b1a2c3e4f}";
const SAM: &str = "{5e6f7a8b-9c0d-4e1f-a2b3-c4d5e6f7a8b9}";
const GOOD: &str = "ATATT3x-good-token";
const NO_USER_SCOPE: &str = "ATATT3x-no-account-scope";
const NO_PULL_SCOPE: &str = "ATATT3x-no-pullrequest-scope";
const ROOT: &str = "/repositories/northwind/atlas-ui";
/// The commit whose pipeline (#189) failed, in the stand-in.
const PIPELINE_COMMIT: &str = "fdd0efb820730333c541a6828dcf06a944d9ae6f";

fn person(name: &str, nickname: &str, uuid: &str) -> Value {
    json!({ "type": "user", "display_name": name, "nickname": nickname, "uuid": uuid, "account_id": format!("712020:{nickname}") })
}

/// Bitbucket, as far as these tests go.
fn answer(asked: &Asked, switches: &mut Switches, root: &str) -> Reply {
    if std::mem::take(&mut switches.too_many) {
        return Reply {
            status: 429,
            headers: vec![("Retry-After", "120".into())],
            body: String::new(),
        };
    }
    let token = asked.token().filter(|_| !switches.refuse_all);
    if asked.who.is_some() && !matches!(token, Some(GOOD | NO_USER_SCOPE | NO_PULL_SCOPE)) {
        return error(401, "Unauthorized", &[]);
    }
    let path = asked.path.as_str();
    let get = asked.method == "GET";
    let post = asked.method == "POST";
    // Where the repository's own requests are, and the rest.
    let own = path.strip_prefix(ROOT);
    match (get, post, path, own) {
        (true, _, "/user", _) => match token {
            None => error(401, "Unauthorized", &[]),
            Some(NO_USER_SCOPE) => error(
                403,
                "Your credentials lack one or more required privilege scopes.",
                &["account"],
            ),
            Some(_) => {
                let mut you = person("Maya Chen", "maya", MAYA);
                you["username"] = json!("maya-chen");
                reply(200, you)
            }
        },
        (true, _, "/user/workspaces", _) if token.is_some() => reply(
            200,
            json!({ "values": [{ "type": "workspace_access", "workspace": { "slug": "northwind" } }], "pagelen": 100 }),
        ),
        (true, _, "/repositories/northwind", _) if token.is_some() => {
            if asked.query.contains("parent.uuid") {
                recorded(200, include_str!("bitbucket/forks.json"))
            } else if asked.query.contains("fields=values.slug") {
                reply(200, json!({ "values": [{ "slug": "atlas-ui" }] }))
            } else {
                let repository: Value =
                    serde_json::from_str(include_str!("bitbucket/repository.json")).unwrap();
                reply(200, json!({ "values": [repository], "pagelen": 100 }))
            }
        }
        (true, _, "/workspaces/northwind/members", _) => reply(
            200,
            json!({ "values": [
                { "type": "workspace_membership", "user": person("Lena Ortiz", "lena", LENA) },
                { "type": "workspace_membership", "user": person("Maya Chen", "maya", MAYA) },
                { "type": "workspace_membership", "user": person("Sam Okafor", "sam", SAM) },
            ] }),
        ),
        (_, _, _, Some(own)) => repository(asked, own, token, root, switches.stopped),
        _ => error(404, "Nothing here in the stand-in", &[]),
    }
}

/// The recorded pipelines (names changed), as a commit's: #189, made to have failed (or to
/// have been stopped).
fn commit_pipelines(query: &str, stopped: bool) -> Value {
    let mut page: Value = serde_json::from_str(include_str!("bitbucket/pipelines.json")).unwrap();
    let values = page["values"].as_array_mut().unwrap();
    values
        .retain(|pipeline| query.contains(pipeline["target"]["commit"]["hash"].as_str().unwrap()));
    for pipeline in values.iter_mut() {
        if pipeline["build_number"] == 189 {
            pipeline["state"] =
                json!({ "name": "COMPLETED", "result": { "name": ended(stopped) } });
            // Another pipeline to ForgeGIT, which keeps a finished pipeline's steps.
            if stopped {
                pipeline["uuid"] = json!("{6c1e9a42-3b7d-4f08-a5e2-9d4c7b1f0e63}");
            }
        }
    }
    page
}

/// How #189 and its tests ended, as Bitbucket says it.
fn ended(stopped: bool) -> &'static str {
    if stopped { "STOPPED" } else { "FAILED" }
}

/// #189's steps: its tests failed (or were stopped), so the last step didn't run.
fn failed_steps(stopped: bool) -> Value {
    let mut page: Value =
        serde_json::from_str(include_str!("bitbucket/pipeline-steps.json")).unwrap();
    for step in page["values"].as_array_mut().unwrap() {
        match step["name"].as_str().unwrap() {
            "Test" => {
                step["state"] = json!({ "name": "COMPLETED", "result": { "name": ended(stopped) } })
            }
            "Push and Tag" => {
                step["state"] = json!({ "name": "COMPLETED", "result": { "name": "NOT_RUN" } })
            }
            _ => {}
        }
    }
    page
}

/// The repository northwind/atlas-ui's part of the API: `own` is the path after it.
fn repository(asked: &Asked, own: &str, token: Option<&str>, root: &str, stopped: bool) -> Reply {
    let get = asked.method == "GET";
    let post = asked.method == "POST";
    let put = asked.method == "PUT";
    match own {
        // Team activity's: every state, the most recently changed first.
        "/pullrequests" if get && asked.query.contains("state=MERGED") => {
            recorded(200, include_str!("bitbucket/pullrequests-recent.json"))
        }
        "/pullrequests/5647" if put => {
            let mut changed: Value =
                serde_json::from_str(include_str!("bitbucket/pullrequest-open.json")).unwrap();
            for (key, value) in asked.body.as_object().unwrap() {
                changed[key] = value.clone();
            }
            reply(200, changed)
        }
        "/pullrequests/5647/tasks" if get => recorded(200, include_str!("bitbucket/tasks.json")),
        _ if put && own.starts_with("/pullrequests/5647/tasks/") => {
            let resolved = asked.body["state"] == "RESOLVED";
            reply(
                200,
                json!({
                    "id": own.rsplit('/').next().unwrap().parse::<u64>().unwrap(),
                    "state": asked.body["state"],
                    "content": { "raw": "Update docs (if any functionality changed) [allow-automerge]" },
                    "created_on": "2026-12-07T16:12:55.774857+00:00",
                    "resolved_by": if resolved { person("Maya Chen", "maya", MAYA) } else { Value::Null },
                }),
            )
        }
        "/pipelines/" if get => reply(200, commit_pipelines(&asked.query, stopped)),
        "/pipelines/" if post => reply(
            201,
            json!({ "type": "pipeline", "uuid": "{0b6f3c2e-1d4a-4e8b-9c7f-2a5d6e8f1b3c}", "build_number": 190 }),
        ),
        "/pipelines/189" if get => {
            let page = commit_pipelines(PIPELINE_COMMIT, stopped);
            reply(200, page["values"][0].clone())
        }
        _ if get && own.starts_with("/pipelines/%7B") && own.ends_with("/steps/") => {
            reply(200, failed_steps(stopped))
        }
        // A step's log is a file (application/octet-stream), not JSON: Bitbucket answers a
        // request that takes only JSON back with 406 Not Acceptable.
        _ if get && own.starts_with("/pipelines/%7B") && own.ends_with("/log") => {
            if asked.accept.as_deref() == Some("application/json") {
                error(406, "Not Acceptable", &[])
            } else {
                recorded(200, include_str!("bitbucket/step-log.txt"))
            }
        }
        _ if get && own == format!("/src/{PIPELINE_COMMIT}/bitbucket-pipelines.yml") => {
            recorded(200, include_str!("bitbucket/bitbucket-pipelines.yml"))
        }
        "/pullrequests" if get => {
            if token == Some(NO_PULL_SCOPE) {
                return error(
                    403,
                    "Your credentials lack one or more required privilege scopes.",
                    &["pullrequest"],
                );
            }
            if asked.query.contains("pagelen=1&") {
                return reply(200, json!({ "values": [{ "id": 5647 }] }));
            }
            let etag = "\"open-1\"".to_owned();
            if asked.if_none_match.as_deref() == Some(etag.as_str()) {
                return Reply {
                    status: 304,
                    headers: vec![("ETag", etag)],
                    body: String::new(),
                };
            }
            Reply {
                status: 200,
                headers: vec![("ETag", etag)],
                body: include_str!("bitbucket/pullrequests-open.json").to_owned(),
            }
        }
        "/pullrequests" if post => {
            let branch = asked.body["source"]["branch"]["name"].clone();
            reply(
                201,
                json!({
                    "type": "pullrequest", "id": 5701, "title": asked.body["title"], "draft": asked.body["draft"],
                    "author": person("Maya Chen", "maya", MAYA),
                    "source": { "branch": { "name": branch }, "commit": { "hash": "7d1e5a0c9b2f" }, "repository": { "full_name": "northwind/atlas-ui" } },
                    "links": { "html": { "href": "https://bitbucket.org/northwind/atlas-ui/pull-requests/5701" } }
                }),
            )
        }
        "/effective-default-reviewers" => reply(
            200,
            json!({ "values": [
                { "type": "default_reviewer_and_type", "reviewer_type": "repository", "user": person("Sam Okafor", "sam", SAM) },
                { "type": "default_reviewer_and_type", "reviewer_type": "project", "user": person("Maya Chen", "maya", MAYA) },
            ] }),
        ),
        "/pullrequests/5647" if get => {
            recorded(200, include_str!("bitbucket/pullrequest-open.json"))
        }
        "/pullrequests/5647/diffstat" => recorded(200, include_str!("bitbucket/diffstat.json")),
        "/pullrequests/5647/mergeability/checks" => {
            recorded(200, include_str!("bitbucket/mergeability-checks.json"))
        }
        "/pullrequests/5647/comments" if get => {
            recorded(200, include_str!("bitbucket/comments-inline.json"))
        }
        "/pullrequests/5647/comments" if post => reply(
            201,
            json!({ "type": "pullrequest_comment", "id": 2013900001 }),
        ),
        "/pullrequests/5647/approve" | "/pullrequests/5647/request-changes" if post => reply(
            200,
            json!({ "type": "participant", "approved": own.ends_with("approve") }),
        ),
        "/pullrequests/5647/merge" if post => Reply {
            status: 202,
            headers: vec![(
                "Location",
                format!("{root}{ROOT}/pullrequests/5647/merge/task-status/7e1f04c2"),
            )],
            body: String::new(),
        },
        "/pullrequests/5647/merge/task-status/7e1f04c2" => reply(
            200,
            json!({ "task_status": "SUCCESS", "merge_result": { "type": "pullrequest", "id": 5647, "state": "MERGED" } }),
        ),
        "/pullrequests/5648/merge" if post => error(
            403,
            "Your credentials lack one or more required privilege scopes.",
            &["pullrequest:write"],
        ),
        "/refs/branches/master" => recorded(200, include_str!("bitbucket/branch.json")),
        _ if get && own.starts_with("/commit/") && own.ends_with("/statuses") => {
            if own.starts_with("/commit/019117301360") {
                recorded(200, include_str!("bitbucket/statuses.json"))
            } else {
                reply(200, json!({ "values": [], "pagelen": 100 }))
            }
        }
        _ => recorded(404, include_str!("bitbucket/error-404.json")),
    }
}

/// The stand-in: its address, what it was asked, and its switches.
struct StandIn {
    root: String,
    asked: Arc<Mutex<Vec<Asked>>>,
    switches: Arc<Mutex<Switches>>,
}

impl StandIn {
    fn start() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let switches = Arc::new(Mutex::new(Switches::default()));
        let (kept, told, at) = (asked.clone(), switches.clone(), root.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let Some(request) = read_request(&stream) else {
                    continue;
                };
                let answer = answer(&request, &mut told.lock().unwrap(), &format!("{at}/2.0"));
                kept.lock().unwrap().push(request);
                let mut head = format!(
                    "HTTP/1.1 {} Stand-in\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n",
                    answer.status,
                    answer.body.len()
                );
                for (name, value) in &answer.headers {
                    head.push_str(&format!("{name}: {value}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(answer.body.as_bytes());
            }
        });
        StandIn {
            root,
            asked,
            switches,
        }
    }

    /// What it was asked since the last time this was called.
    fn asked(&self) -> Vec<Asked> {
        std::mem::take(&mut *self.asked.lock().unwrap())
    }

    fn switch(&self, change: impl FnOnce(&mut Switches)) {
        change(&mut self.switches.lock().unwrap());
    }
}

fn read_request(stream: &std::net::TcpStream) -> Option<Asked> {
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let mut line = String::new();
    reader.read_line(&mut line).ok()?;
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_owned();
    let target = parts.next()?.to_owned();
    let (mut length, mut who, mut if_none_match, mut accept) = (0, None, None, None);
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).ok()?;
        let header = header.trim();
        if header.is_empty() {
            break;
        }
        let (name, value) = header.split_once(':')?;
        let value = value.trim();
        match name.to_ascii_lowercase().as_str() {
            "content-length" => length = value.parse().ok()?,
            "if-none-match" => if_none_match = Some(value.to_owned()),
            "accept" => accept = Some(value.to_owned()),
            "authorization" => {
                let encoded = value.strip_prefix("Basic ")?;
                let decoded = base64::engine::general_purpose::STANDARD
                    .decode(encoded)
                    .ok()?;
                who = Some(String::from_utf8(decoded).ok()?);
            }
            _ => {}
        }
    }
    let mut body = vec![0; length];
    reader.read_exact(&mut body).ok()?;
    let target = target.strip_prefix("/2.0")?;
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    Some(Asked {
        method,
        path: path.to_owned(),
        query: query.to_owned(),
        who,
        if_none_match,
        accept,
        body: serde_json::from_slice(&body).unwrap_or(Value::Null),
    })
}

/// The app's work, waited for.
fn wait<T>(work: impl Future<Output = T>) -> T {
    tauri::async_runtime::block_on(work)
}

fn paths(asked: &[Asked]) -> Vec<String> {
    asked
        .iter()
        .map(|asked| format!("{} {}", asked.method, asked.path))
        .collect()
}

/// Every step from a clone of a public repository to merging a pull request, in one test:
/// each step needs the one before, and the app keeps what Bitbucket said for a while.
#[test]
fn from_a_clone_to_merging() {
    common::sign_ins_kept_apart();
    let bitbucket = StandIn::start();
    // SAFETY: before the test runs the app's code, which reads it only through
    // `std::env::var`; this file's only test.
    #[allow(unsafe_code)]
    unsafe {
        std::env::set_var("FORGEGIT_BITBUCKET_API", &bitbucket.root);
    }
    let api_host = bitbucket.root.trim_start_matches("http://").to_owned();
    let mut repo = TempRepo::new("bitbucket-stand-in");
    repo.git(&[
        "remote",
        "add",
        "origin",
        "git@ssh.bitbucket.org:northwind/atlas-ui.git",
    ]);
    repo.commit("README.md", "First");

    // Without signing in: the open pull requests from the repository's own branches, and
    // the builds of the first few only.
    let pulls = wait(open_requests(repo.path())).unwrap();
    assert_eq!(
        pulls.iter().map(|pull| pull.number).collect::<Vec<_>>(),
        [5624, 5620, 5648, 5647]
    );
    assert!(pulls.iter().all(|pull| pull.forge == Forge::Bitbucket));
    let reviewers = pulls.iter().find(|pull| pull.number == 5647).unwrap();
    assert_eq!(reviewers.branch, "issue/ATLAS-212-reviewers");
    assert_eq!(reviewers.checks, Some(CheckState::Success));
    assert_eq!(
        reviewers.url,
        "https://bitbucket.org/northwind/atlas-ui/pull-requests/5647"
    );
    let asked = bitbucket.asked();
    assert!(asked.iter().all(|asked| asked.who.is_none()), "{asked:?}");
    assert!(asked[0].query.contains("state=OPEN"));
    assert!(asked[0].query.contains("fields="));
    assert_eq!(
        asked
            .iter()
            .filter(|asked| asked.path.ends_with("/statuses"))
            .count(),
        4
    );
    // Asked again within minutes, without a sign-in: Bitbucket isn't.
    assert_eq!(wait(open_requests(repo.path())).unwrap().len(), 4);
    assert!(
        bitbucket
            .asked()
            .iter()
            .all(|asked| !asked.path.ends_with("/pullrequests")),
    );

    // Signing in: an email that isn't one, tokens Bitbucket turns down or that lack scopes.
    let typo = wait(account::sign_in("maya.example.com", GOOD)).unwrap_err();
    assert_eq!(
        typo.to_string(),
        "Type the email address of your Atlassian account."
    );
    assert!(bitbucket.asked().is_empty());
    let refused = wait(account::sign_in("maya@example.com", "ATATT3x-wrong")).unwrap_err();
    assert!(
        refused
            .to_string()
            .starts_with("Bitbucket didn't accept that email and token."),
        "{refused}"
    );
    let no_user = wait(account::sign_in("maya@example.com", NO_USER_SCOPE)).unwrap_err();
    assert_eq!(
        no_user.to_string(),
        "That token can't read who you are: make one with the read:user:bitbucket scope."
    );
    let no_pulls = wait(account::sign_in("maya@example.com", NO_PULL_SCOPE)).unwrap_err();
    assert!(
        no_pulls
            .to_string()
            .starts_with("That token is missing the read:pullrequest:bitbucket scope"),
        "{no_pulls}"
    );
    bitbucket.asked();
    let status = wait(account::status(None)).unwrap();
    assert!(status.account.is_none() && !status.token_rejected && status.can_keep_token);

    let you = wait(account::sign_in(
        " maya@example.com ",
        &format!(" {GOOD}\n"),
    ))
    .unwrap();
    assert_eq!(you.username, "maya-chen");
    assert_eq!(you.name.as_deref(), Some("Maya Chen"));
    assert_eq!(you.email, "maya@example.com");
    assert_eq!(you.git_note, None);
    let asked = bitbucket.asked();
    assert!(
        asked
            .iter()
            .all(|asked| asked.who.as_deref() == Some(&format!("maya@example.com:{GOOD}"))),
        "{asked:?}"
    );
    // Git keeps the email and token for the API, and the user name and token for git.
    let kept = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("forgegit-tests.credentials"),
    )
    .unwrap();
    assert!(
        kept.contains(&format!(
            "https://maya%40example.com:{GOOD}@{}",
            api_host.replace(':', "%3a")
        )),
        "{kept}"
    );
    assert!(
        kept.contains(&format!("https://maya-chen:{GOOD}@bitbucket.org")),
        "{kept}"
    );
    let status = wait(account::status(None)).unwrap();
    assert_eq!(
        status.account.map(|account| account.username).as_deref(),
        Some("maya-chen")
    );

    // Your repositories, to clone one: with addresses git signs in to by itself.
    bitbucket.asked();
    let yours = wait(account::repositories(None)).unwrap();
    assert_eq!(yours.len(), 1);
    assert_eq!(yours[0].forge, "Bitbucket");
    assert_eq!(yours[0].url, "https://bitbucket.org/northwind/atlas-ui.git");
    assert_eq!(
        paths(&bitbucket.asked()),
        ["GET /user/workspaces", "GET /repositories/northwind"]
    );

    // Signed in: the list is asked for again, then with its ETag, which Bitbucket answers
    // with "304 Not Modified".
    assert_eq!(wait(open_requests(repo.path())).unwrap().len(), 4);
    assert_eq!(wait(open_requests(repo.path())).unwrap().len(), 4);
    let lists: Vec<Asked> = bitbucket
        .asked()
        .into_iter()
        .filter(|asked| asked.path.ends_with("/pullrequests"))
        .collect();
    assert_eq!(lists.len(), 2);
    assert!(lists.iter().all(|asked| asked.token() == Some(GOOD)));
    assert_eq!(lists[0].if_none_match, None);
    assert_eq!(lists[1].if_none_match.as_deref(), Some("\"open-1\""));

    // The commit dots: the newest commits only.
    let ids: Vec<String> = (0..30)
        .map(|n| format!("{n:02}{}", "a".repeat(38)))
        .chain(["019117301360".to_owned() + &"b".repeat(28)])
        .collect();
    wait(forgegit_lib::ci::commit_states(repo.path(), ids)).unwrap();
    let asked = bitbucket.asked();
    assert_eq!(asked.len(), 20, "{:?}", paths(&asked));

    // A pull request in full.
    let details = wait(request_details(repo.path(), 5647)).unwrap();
    assert_eq!(details.forge, Forge::Bitbucket);
    assert_eq!(details.state, RequestState::Open);
    assert_eq!(details.author, "Theo Park");
    assert_eq!(
        (details.base.as_str(), details.branch.as_str()),
        ("master", "issue/ATLAS-212-reviewers")
    );
    assert_eq!(details.mergeable, Some(Mergeable::Blocked));
    assert_eq!(
        details
            .reviews
            .iter()
            .map(|review| (review.author.as_str(), review.state))
            .collect::<Vec<_>>(),
        [
            ("Maya Chen", ReviewState::Approved),
            ("Lena Ortiz", ReviewState::Requested),
            ("Sam Okafor", ReviewState::Requested),
        ]
    );
    assert_eq!(details.checks.len(), 3);
    assert_eq!(details.files, Some(1));
    // The commits aren't fetched here: their whole ids come from the changed files' links.
    assert_eq!(
        details.base_sha.as_deref(),
        Some("d3d92ee74d85d920f1e62cb915e6ae29f876a425")
    );
    assert!(!details.auto_merge);

    // Its conversation: comments on lines, a reply in its thread, and what you can merge with.
    bitbucket.asked();
    let talk = wait(reviews::conversation(repo.path(), 5647)).unwrap();
    assert_eq!(talk.you.as_deref(), Some("Maya Chen"));
    assert_eq!(talk.merge_methods[0], MergeMethod::Squash);
    assert_eq!(talk.merge_methods.len(), 6);
    let on_lines: Vec<_> = talk
        .comments
        .iter()
        .filter(|comment| comment.path.is_some())
        .collect();
    assert!(on_lines.len() >= 3);
    let first = talk
        .comments
        .iter()
        .find(|comment| comment.id == "2012490935")
        .unwrap();
    assert_eq!((first.line, first.side), (Some(234), Some(LineSide::After)));
    let reply_at = talk
        .comments
        .iter()
        .position(|comment| comment.id == "2012491435")
        .unwrap();
    let reply = &talk.comments[reply_at];
    assert!(reply.reply);
    assert_eq!(reply.thread, first.thread);
    assert_eq!(reply.path, first.path);
    assert_eq!(talk.comments[reply_at - 1].thread, first.thread);
    // Its tasks, the oldest first.
    assert_eq!(talk.tasks.len(), 6);
    assert_eq!(talk.tasks[0].id, 2003311184);
    assert_eq!(talk.tasks[5].comment.as_deref(), Some("2013938448"));
    assert!(
        paths(&bitbucket.asked())
            .contains(&"GET /repositories/northwind/atlas-ui/pullrequests/5647/tasks".to_owned())
    );

    // Ticking one off, and back.
    let ticked = wait(reviews::set_task(repo.path(), 5647, 2003311184, true)).unwrap();
    assert!(ticked.done);
    assert_eq!(ticked.done_by.as_deref(), Some("Maya Chen"));
    let asked = bitbucket.asked();
    assert_eq!(
        paths(&asked),
        ["PUT /repositories/northwind/atlas-ui/pullrequests/5647/tasks/2003311184"]
    );
    assert_eq!(asked[0].body, json!({ "state": "RESOLVED" }));
    let open = wait(reviews::set_task(repo.path(), 5647, 2003311184, false)).unwrap();
    assert!(!open.done && open.done_by.is_none());
    assert_eq!(bitbucket.asked()[0].body, json!({ "state": "UNRESOLVED" }));

    // Back to a draft, and ready for review: Bitbucket's PUT takes the title with it.
    let drafted = wait(change_request(
        repo.path(),
        5647,
        RequestChange::Draft { draft: true },
    ))
    .unwrap();
    assert_eq!(drafted, "#5647 is a draft again");
    let asked = bitbucket.asked();
    assert_eq!(
        paths(&asked),
        [
            "GET /repositories/northwind/atlas-ui/pullrequests/5647",
            "PUT /repositories/northwind/atlas-ui/pullrequests/5647"
        ]
    );
    assert_eq!(
        asked[1].body,
        json!({ "title": "ATLAS-212: Let the review bot count as an owner", "draft": true })
    );
    // More reviewers: those already asked stay, as Bitbucket takes the whole list.
    let asked_more = wait(change_request(
        repo.path(),
        5647,
        RequestChange::Reviewers {
            reviewers: vec!["@maya".into()],
        },
    ))
    .unwrap();
    assert_eq!(asked_more, "Asked maya to review #5647");
    let sent = bitbucket
        .asked()
        .into_iter()
        .find(|asked| asked.method == "PUT")
        .unwrap();
    let recorded: Value =
        serde_json::from_str(include_str!("bitbucket/pullrequest-open.json")).unwrap();
    let mut wanted: Vec<Value> = recorded["reviewers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|reviewer| json!({ "uuid": reviewer["uuid"] }))
        .collect();
    wanted.push(json!({ "uuid": MAYA }));
    assert_eq!(sent.body["reviewers"], Value::Array(wanted));
    assert_eq!(sent.body["title"], recorded["title"]);
    let unknown = wait(change_request(
        repo.path(),
        5647,
        RequestChange::Reviewers {
            reviewers: vec!["rosa".into()],
        },
    ))
    .unwrap_err();
    assert!(
        unknown
            .to_string()
            .starts_with("rosa isn't in the northwind workspace"),
        "{unknown}"
    );
    let by_itself = wait(change_request(
        repo.path(),
        5647,
        RequestChange::AutoMerge {
            on: true,
            method: None,
        },
    ))
    .unwrap_err();
    assert!(
        by_itself
            .to_string()
            .starts_with("Bitbucket can't merge a pull request by itself"),
        "{by_itself}"
    );
    bitbucket.asked();

    // Replying, approving with a comment, and asking for changes.
    bitbucket.asked();
    let replied = wait(reviews::comment(
        repo.path(),
        5647,
        " Good catch, fixed. ".into(),
        first.thread.clone(),
    ))
    .unwrap();
    assert_eq!(replied, "Replied");
    let asked = bitbucket.asked();
    assert_eq!(
        paths(&asked),
        ["POST /repositories/northwind/atlas-ui/pullrequests/5647/comments"]
    );
    assert_eq!(
        asked[0].body,
        json!({ "content": { "raw": "Good catch, fixed." }, "parent": { "id": 2012490935u64 } })
    );
    let approved = wait(reviews::review(
        repo.path(),
        5647,
        ReviewVerdict::Approve,
        "Ship it".into(),
    ))
    .unwrap();
    assert_eq!(approved, "Approved #5647");
    let asked = bitbucket.asked();
    assert_eq!(
        paths(&asked),
        [
            "POST /repositories/northwind/atlas-ui/pullrequests/5647/approve",
            "POST /repositories/northwind/atlas-ui/pullrequests/5647/comments"
        ]
    );
    assert_eq!(asked[0].body, Value::Null);
    assert_eq!(asked[1].body, json!({ "content": { "raw": "Ship it" } }));
    wait(reviews::review(
        repo.path(),
        5647,
        ReviewVerdict::RequestChanges,
        "The reviewers list needs sorting.".into(),
    ))
    .unwrap();
    assert_eq!(
        paths(&bitbucket.asked())[0],
        "POST /repositories/northwind/atlas-ui/pullrequests/5647/request-changes"
    );

    // Merging: Bitbucket takes a while, and says where to follow it.
    let merged = wait(reviews::merge(
        repo.path(),
        5647,
        MergeRequestOptions {
            method: MergeMethod::Squash,
            title: "Let the automerger bot satisfy CODEOWNERS".into(),
            message: "Reviewers come from the workspace.".into(),
            delete_branch: true,
        },
    ))
    .unwrap();
    assert_eq!(merged, "Merged #5647 and deleted its branch");
    let asked = bitbucket.asked();
    assert_eq!(
        paths(&asked),
        [
            "POST /repositories/northwind/atlas-ui/pullrequests/5647/merge",
            "GET /repositories/northwind/atlas-ui/pullrequests/5647/merge/task-status/7e1f04c2"
        ]
    );
    assert_eq!(
        asked[0].body,
        json!({
            "type": "pullrequest",
            "merge_strategy": "squash",
            "close_source_branch": true,
            "message": "Let the automerger bot satisfy CODEOWNERS\n\nReviewers come from the workspace."
        })
    );
    // A fast-forward makes no commit: no message is sent.
    let refused = wait(reviews::merge(
        repo.path(),
        5648,
        MergeRequestOptions {
            method: MergeMethod::FastForward,
            title: "Ignored".into(),
            message: String::new(),
            delete_branch: false,
        },
    ))
    .unwrap_err();
    assert!(
        refused
            .to_string()
            .contains("write:pullrequest:bitbucket scope"),
        "{refused}"
    );
    let asked = bitbucket.asked();
    assert_eq!(
        asked[0].body,
        json!({ "type": "pullrequest", "merge_strategy": "fast_forward", "close_source_branch": false })
    );

    // Opening one: the people asked for are found in the workspace, the repository's default
    // reviewers are added, and you aren't asked to review your own.
    let request = |reviewers: &[&str]| NewRequest {
        branch: "art/icons".into(),
        base: "master".into(),
        title: "Redraw the toolbar icons".into(),
        body: "At 2x as well.".into(),
        draft: true,
        reviewers: reviewers.iter().map(|name| (*name).to_owned()).collect(),
    };
    let missing = wait(create_request(repo.path(), request(&["@lena", "@rosa"]))).unwrap_err();
    assert!(
        missing
            .to_string()
            .starts_with("rosa isn't in the northwind workspace"),
        "{missing}"
    );
    assert!(
        bitbucket.asked().iter().all(|asked| asked.method == "GET"),
        "nothing opened"
    );
    let opened = wait(create_request(repo.path(), request(&["@lena", "maya"]))).unwrap();
    assert_eq!(opened.number, 5701);
    assert_eq!(opened.forge, Forge::Bitbucket);
    assert_eq!(opened.branch, "art/icons");
    assert!(opened.draft);
    let sent = bitbucket
        .asked()
        .into_iter()
        .find(|asked| asked.method == "POST")
        .unwrap();
    assert_eq!(
        sent.body,
        json!({
            "title": "Redraw the toolbar icons",
            "description": "At 2x as well.",
            "source": { "branch": { "name": "art/icons" } },
            "destination": { "branch": { "name": "master" } },
            "draft": true,
            "reviewers": [{ "uuid": LENA }, { "uuid": SAM }],
        })
    );

    // Team activity: every state, the most recently changed first.
    let recent = wait(recent_requests(repo.path())).unwrap();
    assert_eq!(recent.len(), 5);
    assert!(
        recent
            .iter()
            .any(|request| request.number == 5510 && request.closed.is_some())
    );
    let asked = bitbucket.asked();
    assert!(
        asked[0].query.contains("sort=-updated_on"),
        "{:?}",
        asked[0]
    );
    assert!(asked[0].query.contains("state=DECLINED"), "{:?}", asked[0]);

    // Your forks, in each of your workspaces: the repositories that are forks.
    let forks = wait(forgegit_lib::bitbucket::forks::forks());
    assert!(forks.signed_in && forks.error.is_none(), "{forks:?}");
    assert_eq!(
        forks
            .forks
            .iter()
            .map(|fork| format!(
                "{}/{} from {}/{}",
                fork.owner, fork.name, fork.parent.owner, fork.parent.name
            ))
            .collect::<Vec<_>>(),
        [
            "northwind/atlas-tools-modules from harbour/atlas-tools",
            "northwind/forge-workshop from harbour/getting-started"
        ]
    );
    let asked = bitbucket.asked();
    assert_eq!(
        paths(&asked),
        ["GET /user/workspaces", "GET /repositories/northwind"]
    );
    assert!(
        asked[1].query.contains("role=contributor"),
        "{:?}",
        asked[1]
    );
    assert!(
        asked[1].query.contains("q=parent.uuid%20%21%3D%20null"),
        "{:?}",
        asked[1]
    );

    // A commit's pipeline: its steps, those side by side from its bitbucket-pipelines.yml.
    let runs = wait(forgegit_lib::ci::commit_runs(
        repo.path(),
        PIPELINE_COMMIT.into(),
    ))
    .unwrap();
    assert!(runs.signed_in);
    assert_eq!(runs.runs.len(), 1);
    let run = &runs.runs[0];
    assert_eq!(run.name, "Pipeline #189");
    assert_eq!(run.state, Some(CheckState::Failure));
    assert_eq!(
        run.groups
            .iter()
            .map(|group| group.jobs.len())
            .collect::<Vec<_>>(),
        [1, 3, 1]
    );
    let test = run.groups[1]
        .jobs
        .iter()
        .find(|job| job.name == "Test")
        .unwrap();
    assert_eq!(test.state, Some(CheckState::Failure));
    let step_url = test.url.clone().unwrap();
    assert!(
        step_url.starts_with(
            "https://bitbucket.org/northwind/atlas-ui/pipelines/results/189/steps/%7B"
        )
    );
    let asked = paths(&bitbucket.asked());
    assert!(
        asked.contains(&format!(
            "GET /repositories/northwind/atlas-ui/src/{PIPELINE_COMMIT}/bitbucket-pipelines.yml"
        )),
        "{asked:?}"
    );

    // Why its tests failed: the step's log, split by its commands.
    let why = wait(forgegit_lib::ci_log::check_log(
        repo.path(),
        step_url.clone(),
    ))
    .unwrap();
    assert_eq!(why.missing, None);
    assert!(why.can_rerun);
    assert_eq!(
        why.step.as_deref(),
        Some("pytest test/test.py --verbose --capture=no")
    );
    assert_eq!(why.steps[0].name, "Build setup");
    assert!(paths(&bitbucket.asked()).last().unwrap().ends_with("/log"));

    // Running it again: the whole pipeline, on the same commit and branch.
    let again = wait(forgegit_lib::ci_log::rerun_job(
        repo.path(),
        step_url.clone(),
    ))
    .unwrap();
    assert_eq!(again, "Running the pipeline again, as #190");
    let sent = bitbucket
        .asked()
        .into_iter()
        .find(|asked| asked.method == "POST")
        .unwrap();
    assert_eq!(sent.path, "/repositories/northwind/atlas-ui/pipelines/");
    assert_eq!(sent.body["target"]["commit"]["hash"], PIPELINE_COMMIT);
    assert_eq!(sent.body["target"]["ref_name"], "master");
    assert!(sent.body["target"].get("links").is_none());
    let failed = wait(forgegit_lib::ci::rerun_failed(
        repo.path(),
        PIPELINE_COMMIT.into(),
    ))
    .unwrap();
    assert_eq!(failed, "Running the failed pipeline again");
    bitbucket.asked();

    // The same pipeline stopped while its tests ran: cancelled, not failed, and it can be
    // run again all the same.
    bitbucket.switch(|switches| switches.stopped = true);
    let runs = wait(forgegit_lib::ci::commit_runs(
        repo.path(),
        PIPELINE_COMMIT.into(),
    ))
    .unwrap();
    assert!(runs.can_rerun);
    let run = &runs.runs[0];
    assert_eq!(run.state, Some(CheckState::Cancelled));
    let test = run.groups[1]
        .jobs
        .iter()
        .find(|job| job.name == "Test")
        .unwrap();
    assert_eq!(test.state, Some(CheckState::Cancelled));
    // Where it was stopped: the command it was on (its last), marked as stopped.
    let why = wait(forgegit_lib::ci_log::check_log(
        repo.path(),
        test.url.clone().unwrap(),
    ))
    .unwrap();
    assert!(why.can_rerun);
    assert_eq!(
        why.step.as_deref(),
        Some("pytest test/test.py --verbose --capture=no")
    );
    assert_eq!(
        why.steps.iter().map(|step| step.state).collect::<Vec<_>>(),
        [
            Some(CheckState::Success),
            Some(CheckState::Success),
            Some(CheckState::Success),
            Some(CheckState::Cancelled)
        ]
    );
    bitbucket.asked();
    let again = wait(forgegit_lib::ci::rerun_failed(
        repo.path(),
        PIPELINE_COMMIT.into(),
    ))
    .unwrap();
    assert_eq!(again, "Running the cancelled pipeline again");
    let sent = bitbucket
        .asked()
        .into_iter()
        .find(|asked| asked.method == "POST")
        .unwrap();
    assert_eq!(sent.path, "/repositories/northwind/atlas-ui/pipelines/");
    assert_eq!(sent.body["target"]["commit"]["hash"], PIPELINE_COMMIT);
    bitbucket.switch(|switches| switches.stopped = false);

    // A token that has expired: ForgeGIT says so, and reads a public repository without it.
    bitbucket.switch(|switches| switches.refuse_all = true);
    let status = wait(account::status(None)).unwrap();
    assert!(status.account.is_none() && status.token_rejected);
    bitbucket.asked();
    wait(request_details(repo.path(), 5647)).unwrap();
    let first_two: Vec<Option<String>> = bitbucket
        .asked()
        .into_iter()
        .take(2)
        .map(|asked| asked.who)
        .collect();
    assert!(
        first_two[0].is_some() && first_two[1].is_none(),
        "{first_two:?}"
    );
    bitbucket.switch(|switches| switches.refuse_all = false);

    // One that isn't there.
    let gone = wait(request_details(repo.path(), 404)).unwrap_err();
    assert!(
        gone.to_string()
            .starts_with("Bitbucket didn't show pull request #404"),
        "{gone}"
    );

    // Too many requests: Bitbucket is left alone for as long as it says.
    bitbucket.switch(|switches| switches.too_many = true);
    let slow = wait(request_details(repo.path(), 5647)).unwrap_err();
    assert!(
        slow.to_string()
            .starts_with("Bitbucket asked ForgeGIT to slow down"),
        "{slow}"
    );
    assert!(slow.to_string().contains("in 2 minutes"), "{slow}");
    bitbucket.asked();
    assert!(wait(request_details(repo.path(), 5647)).is_err());
    assert!(bitbucket.asked().is_empty(), "asked while waiting");

    // Signing out forgets both sign-ins.
    account::sign_out("maya@example.com", Some("maya-chen")).unwrap();
    let kept = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_TARGET_TMPDIR")).join("forgegit-tests.credentials"),
    )
    .unwrap_or_default();
    assert!(!kept.contains("@"), "{kept}");
}
