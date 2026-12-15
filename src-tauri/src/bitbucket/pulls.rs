//! Pull requests on Bitbucket: opening one, reading one in full (its reviewers, builds and
//! whether it can be merged), its conversation and tasks, and commenting on, approving,
//! asking for changes to and merging it, ticking its tasks off, making it a draft or ready for
//! review, and asking more people to review it.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{Value, json};

use super::account::{RawYou, Who, who};
use super::{
    Kept, Page, RawEnd, RawPull, RawPullLinks, RawUser, Repo, all_pages, api, client, encode,
    explain, from_repo, get, get_json, name_of, send,
};
use crate::error::Result;
use crate::git::{Credential, Git};
use crate::github::{Forge, PullRequest};
use crate::requests::{
    Mergeable, NewRequest, RecentRequest, RequestChange, RequestDetails, RequestState, Review,
    ReviewState,
};
use crate::reviews::{
    Comment, Conversation, LineSide, MergeMethod, MergeRequestOptions, ReviewVerdict, Task,
    in_threads,
};

/// How long a merge that Bitbucket finishes by itself is followed, and how often.
const MERGE_WAIT: Duration = Duration::from_secs(60);
const MERGE_POLL: Duration = Duration::from_secs(2);
/// A branch's merge strategies are asked for again after this long.
const STRATEGIES_HOLD: Duration = Duration::from_secs(10 * 60);

/// Who each sign-in belongs to (by its email and a hash of its token), as Bitbucket said.
static YOU: LazyLock<Mutex<HashMap<String, You>>> = LazyLock::new(Default::default);

/// Who you are on Bitbucket, for what's yours in a pull request.
#[derive(Clone)]
struct You {
    name: String,
    uuid: Option<String>,
}

fn sign_in_key(sign_in: &Credential) -> String {
    crate::conditional::key(&sign_in.username, Some(&sign_in.password))
}

/// Who `sign_in` belongs to: asked once, then kept.
async fn you(client: &reqwest::Client, sign_in: &Credential) -> Option<You> {
    let key = sign_in_key(sign_in);
    if let Some(you) = YOU.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return Some(you.clone());
    }
    let Ok(Who::You(raw)) = who(client, sign_in).await else {
        return None;
    };
    let you = you_from(raw);
    YOU.lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, you.clone());
    Some(you)
}

fn you_from(raw: RawYou) -> You {
    You {
        name: raw
            .display_name
            .clone()
            .filter(|name| !name.trim().is_empty())
            .or(raw.nickname.clone())
            .or(raw.username.clone())
            .unwrap_or_default(),
        uuid: raw.uuid,
    }
}

#[derive(Deserialize)]
struct RawMember {
    user: RawUser,
}

/// The people among `wanted` (`@maya`, `maya`, their name as Bitbucket shows it, or their
/// account id), found among `people`: their uuids, and the names not found.
fn reviewers(wanted: &[String], people: &[RawUser]) -> (Vec<String>, Vec<String>) {
    let mut found = Vec::new();
    let mut missing = Vec::new();
    for name in wanted {
        let name = name.trim().trim_start_matches('@').trim();
        if name.is_empty() {
            continue;
        }
        let same = |other: &Option<String>| {
            other
                .as_deref()
                .is_some_and(|other| other.eq_ignore_ascii_case(name))
        };
        let person = people.iter().find(|person| {
            same(&person.nickname)
                || same(&person.display_name)
                || same(&person.account_id)
                || same(&person.uuid)
        });
        match person.and_then(|person| person.uuid.clone()) {
            Some(uuid) if !found.contains(&uuid) => found.push(uuid),
            Some(_) => {}
            None => missing.push(name.to_owned()),
        }
    }
    (found, missing)
}

/// The uuids of the people `wanted` (as [`reviewers`] takes them), among the members of the
/// repository's workspace, or who isn't one.
async fn reviewer_uuids(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: &Credential,
    wanted: &[String],
) -> Result<Vec<String>> {
    let members: Vec<RawMember> = all_pages(
        client,
        &format!(
            "{}/workspaces/{}/members?pagelen=100",
            api().root,
            repo.workspace
        ),
        Some(sign_in),
        5,
        "look up the reviewers",
    )
    .await?;
    let people: Vec<RawUser> = members.into_iter().map(|member| member.user).collect();
    let (found, missing) = reviewers(wanted, &people);
    if !missing.is_empty() {
        return Err(format!(
            "{} isn't in the {} workspace on Bitbucket: ask for a review from someone who is.",
            super::listed(&missing),
            repo.workspace
        )
        .into());
    }
    Ok(found)
}

/// Open a pull request from `request.branch` into `request.base`, with the people asked to
/// review it and the repository's default reviewers (as Bitbucket's own page adds them).
pub(crate) async fn create(
    repo: &Repo,
    sign_in: &Credential,
    request: &NewRequest,
) -> Result<PullRequest> {
    let client = client()?;
    let me = you(&client, sign_in).await;
    let mut uuids = Vec::new();
    if !request.reviewers.is_empty() {
        uuids.extend(reviewer_uuids(&client, repo, sign_in, &request.reviewers).await?);
    }
    let defaults: Vec<RawUser> = all_pages::<Value>(
        &client,
        &format!("{}/effective-default-reviewers?pagelen=100", repo.api()),
        Some(sign_in),
        1,
        "list the default reviewers",
    )
    .await
    .unwrap_or_default()
    .into_iter()
    .filter_map(|entry| serde_json::from_value(entry.get("user")?.clone()).ok())
    .collect();
    uuids.extend(defaults.into_iter().filter_map(|user| user.uuid));
    // You can't review your own.
    let mine = me.as_ref().and_then(|me| me.uuid.clone());
    let mut seen = HashSet::new();
    uuids.retain(|uuid| Some(uuid) != mine.as_ref() && seen.insert(uuid.clone()));
    let body = json!({
        "title": request.title.trim(),
        "description": request.body,
        "source": { "branch": { "name": request.branch } },
        "destination": { "branch": { "name": request.base } },
        "draft": request.draft,
        "reviewers": uuids.iter().map(|uuid| json!({ "uuid": uuid })).collect::<Vec<_>>(),
    });
    let sent = send(
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pullrequests", repo.api()),
        body,
        "open it",
    )
    .await?;
    let raw: RawPull = serde_json::from_value(sent.body)
        .map_err(|e| format!("Couldn't read Bitbucket's answer ({e})"))?;
    let (pull, _) = from_repo(vec![raw], repo)
        .into_iter()
        .next()
        .ok_or("Bitbucket opened it, but from another repository.")?;
    Ok(pull)
}

#[derive(Deserialize)]
struct RawParticipant {
    #[serde(default)]
    user: Option<RawUser>,
    /// "PARTICIPANT" or "REVIEWER".
    #[serde(default)]
    role: String,
    #[serde(default)]
    approved: bool,
    /// "approved", "changes_requested", or none.
    #[serde(default)]
    state: Option<String>,
    /// For someone who approved or asked for changes, when.
    #[serde(default)]
    participated_on: Option<String>,
}

impl RawParticipant {
    /// Their say: an approval, a request for changes, or (asked to review) none yet.
    fn verdict(&self) -> Option<ReviewState> {
        match self.state.as_deref() {
            Some("approved") => Some(ReviewState::Approved),
            Some("changes_requested") => Some(ReviewState::ChangesRequested),
            _ if self.approved => Some(ReviewState::Approved),
            _ if self.role == "REVIEWER" => Some(ReviewState::Requested),
            _ => None,
        }
    }
}

#[derive(Deserialize)]
struct RawDetails {
    id: u64,
    title: String,
    #[serde(default)]
    description: Option<String>,
    /// "OPEN", "MERGED", "DECLINED" or "SUPERSEDED".
    state: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    author: Option<RawUser>,
    source: RawEnd,
    destination: RawEnd,
    created_on: String,
    #[serde(default)]
    comment_count: u64,
    #[serde(default)]
    participants: Vec<RawParticipant>,
    links: RawPullLinks,
}

impl RawDetails {
    fn state(&self) -> RequestState {
        match self.state.as_str() {
            "MERGED" => RequestState::Merged,
            "DECLINED" | "SUPERSEDED" => RequestState::Closed,
            _ if self.draft => RequestState::Draft,
            _ => RequestState::Open,
        }
    }
}

/// Each reviewer's say: those who answered first, then those asked who haven't.
fn latest_reviews(participants: &[RawParticipant]) -> Vec<Review> {
    let mut reviews: Vec<Review> = participants
        .iter()
        .filter_map(|participant| {
            let state = participant.verdict()?;
            let author = name_of(participant.user.as_ref());
            (!author.is_empty()).then_some(Review { author, state })
        })
        .collect();
    reviews.sort_by_key(|review| review.state == ReviewState::Requested);
    reviews
}

#[derive(Deserialize)]
struct RawMergeCheck {
    #[serde(rename = "type", default)]
    kind: String,
    /// "PASSED", "FAILED", "PENDING" or "UNKNOWN".
    #[serde(default)]
    status: String,
    #[serde(default)]
    blocking: bool,
}

/// What Bitbucket's mergeability checks say: whether its branch conflicts, or something
/// required is missing (approvals, passing builds, resolved tasks). Without a sign-in,
/// whether you may merge it says nothing.
fn mergeable(checks: &[RawMergeCheck], signed_in: bool) -> Option<Mergeable> {
    let git = checks
        .iter()
        .find(|check| check.kind == "git_mergeability_check");
    if git.is_some_and(|check| check.status == "FAILED") {
        return Some(Mergeable::Conflicts);
    }
    let blocked = checks.iter().any(|check| {
        check.blocking
            && check.status == "FAILED"
            && (signed_in || check.kind != "current_user_permission_check")
    });
    if blocked {
        return Some(Mergeable::Blocked);
    }
    if checks.iter().any(|check| check.status == "PENDING") {
        return Some(Mergeable::Checking);
    }
    (!checks.is_empty()).then_some(Mergeable::Ready)
}

#[derive(Deserialize)]
struct RawDiffStat {
    #[serde(default)]
    lines_added: u64,
    #[serde(default)]
    lines_removed: u64,
    #[serde(default)]
    old: Option<RawDiffFile>,
    #[serde(default)]
    new: Option<RawDiffFile>,
}

#[derive(Deserialize)]
struct RawDiffFile {
    #[serde(default)]
    links: Option<RawSelf>,
}

#[derive(Deserialize)]
struct RawSelf {
    #[serde(rename = "self")]
    this: super::RawHref,
}

/// The commit in a file's address, like `…/src/{commit}/path`.
fn commit_in(href: &str) -> Option<String> {
    let (_, rest) = href.split_once("/src/")?;
    let commit = rest.split('/').next()?;
    (commit.len() == 40 && commit.chars().all(|c| c.is_ascii_hexdigit())).then(|| commit.to_owned())
}

/// What a pull request's changes come to: files, lines added and removed (when all the
/// files were listed), and the whole ids of the commits it's between, from the files'
/// addresses.
#[derive(Clone, Default)]
struct Changes {
    files: Option<u64>,
    additions: Option<u64>,
    deletions: Option<u64>,
    base: Option<String>,
    head: Option<String>,
}

fn changes(page: Page<RawDiffStat>) -> Changes {
    let complete = page.next.is_none();
    let files = page.size.or(Some(page.values.len() as u64));
    let additions = complete.then(|| page.values.iter().map(|stat| stat.lines_added).sum());
    let deletions = complete.then(|| page.values.iter().map(|stat| stat.lines_removed).sum());
    let side = |pick: fn(&RawDiffStat) -> Option<&RawDiffFile>| {
        page.values.iter().find_map(|stat| {
            let file = pick(stat)?;
            commit_in(&file.links.as_ref()?.this.href)
        })
    };
    Changes {
        files,
        additions,
        deletions,
        base: side(|stat| stat.old.as_ref()),
        head: side(|stat| stat.new.as_ref()),
    }
}

/// What a pull request's changes came to, by repository, number and the commits it was
/// between: they stay the same until its branch moves.
static CHANGES: LazyLock<Mutex<HashMap<String, Changes>>> = LazyLock::new(Default::default);

async fn changes_of(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    pull: &RawDetails,
) -> Changes {
    let source = pull
        .source
        .commit
        .as_ref()
        .map(|commit| commit.hash.as_str());
    let destination = pull
        .destination
        .commit
        .as_ref()
        .map(|commit| commit.hash.as_str());
    let key = format!(
        "{}#{}:{source:?}:{destination:?}",
        repo.full_name(),
        pull.id
    );
    if let Some(kept) = CHANGES.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        return kept.clone();
    }
    let url = format!(
        "{}/pullrequests/{}/diffstat?pagelen=500&fields=next,size,values.lines_added,values.lines_removed,values.old.links.self.href,values.new.links.self.href",
        repo.api(),
        pull.id
    );
    let Some(page) = get_json::<Page<RawDiffStat>>(client, &url, sign_in).await else {
        return Changes::default();
    };
    let found = changes(page);
    CHANGES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, found.clone());
    found
}

/// The whole id of commit `short` (the first 12 characters, as Bitbucket gives it), when
/// it's in the repository at `local`.
fn whole_id(local: &Path, short: &str) -> Option<String> {
    if short.is_empty() || !short.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let id = Git::find(local.to_owned())
        .ok()?
        .run(&[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{short}^{{commit}}"),
        ])
        .ok()?;
    let id = id.trim();
    (id.len() >= 40).then(|| id.to_owned())
}

/// Pull request `number` in full. `local` is the repository, to find the whole ids of the
/// commits it's between.
pub(crate) async fn details(
    repo: &Repo,
    sign_in: Option<&Credential>,
    number: u64,
    local: &Path,
) -> Result<RequestDetails> {
    let client = client()?;
    let response = get(
        &client,
        &format!("{}/pullrequests/{number}", repo.api()),
        sign_in,
    )
    .await?;
    let status = response.status();
    if !status.is_success() {
        let body: Value = response.json().await.unwrap_or_default();
        return Err(match status.as_u16() {
            401 | 403 | 404 => format!("Bitbucket didn't show pull request #{number}: it isn't there, or this repository is private and you aren't signed in to Bitbucket.").into(),
            _ => explain(status, &body, &format!("show pull request #{number}"), sign_in.is_some()),
        });
    }
    let pull: RawDetails = response
        .json()
        .await
        .map_err(|e| format!("Couldn't read pull request #{number} ({e})"))?;
    let state = pull.state();
    let head_short = pull
        .source
        .commit
        .as_ref()
        .map(|commit| commit.hash.clone());
    let checks = match &head_short {
        Some(sha) => super::ci::commit_checks(&client, repo, sign_in, sha).await,
        None => Vec::new(),
    };
    let found = changes_of(&client, repo, sign_in, &pull).await;
    let mergeable = if state == RequestState::Open {
        let url = format!(
            "{}/pullrequests/{number}/mergeability/checks?fields=values.type,values.status,values.blocking",
            repo.api()
        );
        match get_json::<Page<RawMergeCheck>>(&client, &url, sign_in).await {
            Some(page) => mergeable(&page.values, sign_in.is_some()),
            None => None,
        }
    } else {
        None
    };
    // The commits' whole ids: from here when they're fetched, else from the changes' files.
    let local = local.to_owned();
    let base_short = pull
        .destination
        .commit
        .as_ref()
        .map(|commit| commit.hash.clone());
    let (base_here, head_here) = {
        let (base, head) = (base_short.clone(), head_short.clone());
        tauri::async_runtime::spawn_blocking(move || {
            (
                base.and_then(|base| whole_id(&local, &base)),
                head.and_then(|head| whole_id(&local, &head)),
            )
        })
        .await
        .unwrap_or((None, None))
    };
    let whole = |here: Option<String>, from_files: Option<String>, short: Option<String>| {
        here.or_else(|| {
            from_files.filter(|id| {
                short
                    .as_ref()
                    .is_none_or(|short| id.starts_with(short.as_str()))
            })
        })
        .or(short)
    };
    Ok(RequestDetails {
        number: pull.id,
        title: pull.title.clone(),
        url: pull.links.html.href.clone(),
        body: pull.description.clone().unwrap_or_default(),
        author: name_of(pull.author.as_ref()),
        state,
        base: pull.destination.branch.name.clone(),
        branch: pull.source.branch.name.clone(),
        created: pull.created_on.clone(),
        additions: found.additions,
        deletions: found.deletions,
        files: found.files,
        comments: pull.comment_count,
        mergeable: mergeable.filter(|_| state == RequestState::Open),
        reviews: latest_reviews(&pull.participants),
        checks,
        forge: Forge::Bitbucket,
        base_sha: whole(base_here, found.base, base_short),
        head_sha: whole(head_here, found.head, head_short),
        auto_merge: false,
    })
}

#[derive(Deserialize)]
struct RawContent {
    #[serde(default)]
    raw: String,
}

#[derive(Deserialize)]
struct RawInline {
    #[serde(default)]
    path: Option<String>,
    /// Its line in the file as it was before the changes.
    #[serde(default)]
    from: Option<u64>,
    /// Its line in the file as it is after them.
    #[serde(default)]
    to: Option<u64>,
}

#[derive(Deserialize)]
struct RawParent {
    id: u64,
}

#[derive(Deserialize)]
struct RawComment {
    id: u64,
    #[serde(default)]
    created_on: String,
    #[serde(default)]
    content: Option<RawContent>,
    #[serde(default)]
    user: Option<RawUser>,
    #[serde(default)]
    deleted: bool,
    /// Not sent yet: part of a review someone is still writing.
    #[serde(default)]
    pending: bool,
    #[serde(default)]
    parent: Option<RawParent>,
    #[serde(default)]
    inline: Option<RawInline>,
}

/// `text` with each mention (`@{account id}`) as the person's name, when they're among
/// `people`, by account id; otherwise "@someone".
fn with_names(text: &str, people: &HashMap<String, String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("@{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        match after.find('}') {
            Some(end) => {
                let id = &after[..end];
                match people.get(id) {
                    Some(name) => out.push_str(&format!("@{name}")),
                    None => out.push_str("@someone"),
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push_str(&rest[start..]);
                rest = "";
            }
        }
    }
    out.push_str(rest);
    out
}

/// The conversation's comments in reading order, each in its thread (named by the first
/// comment in it that wasn't deleted), with a comment on a line's place on its replies too.
/// The approvals and requests for changes go in it too, when they were made.
fn conversation_comments(raw: Vec<RawComment>, participants: &[RawParticipant]) -> Vec<Comment> {
    let raw: Vec<RawComment> = raw.into_iter().filter(|comment| !comment.pending).collect();
    let parents: HashMap<u64, Option<u64>> = raw
        .iter()
        .map(|comment| (comment.id, comment.parent.as_ref().map(|parent| parent.id)))
        .collect();
    let deleted: HashSet<u64> = raw
        .iter()
        .filter(|comment| comment.deleted)
        .map(|comment| comment.id)
        .collect();
    let by_id: HashMap<u64, &RawComment> =
        raw.iter().map(|comment| (comment.id, comment)).collect();
    // The first comment of `id`'s thread that wasn't deleted, and whether `id` answers it.
    let thread_of = |id: u64| -> (u64, bool) {
        let mut chain = vec![id];
        let mut at = id;
        while let Some(Some(parent)) = parents.get(&at) {
            if chain.contains(parent) {
                break;
            }
            chain.push(*parent);
            at = *parent;
        }
        let root = chain
            .iter()
            .rev()
            .find(|each| !deleted.contains(each))
            .copied()
            .unwrap_or(id);
        (root, root != id)
    };
    let mut people: HashMap<String, String> = HashMap::new();
    for user in raw
        .iter()
        .filter_map(|comment| comment.user.as_ref())
        .chain(
            participants
                .iter()
                .filter_map(|participant| participant.user.as_ref()),
        )
    {
        if let Some(id) = &user.account_id {
            people.insert(id.clone(), user.name());
        }
    }
    let mut comments: Vec<Comment> = raw
        .iter()
        .filter(|comment| !comment.deleted)
        .map(|comment| {
            let (root, reply) = thread_of(comment.id);
            // A reply is on the line its thread's first comment is on.
            let inline = by_id
                .get(&root)
                .and_then(|first| first.inline.as_ref())
                .or(comment.inline.as_ref());
            let (line, side) = match inline {
                Some(RawInline { to: Some(line), .. }) => (Some(*line), Some(LineSide::After)),
                Some(RawInline {
                    from: Some(line), ..
                }) => (Some(*line), Some(LineSide::Before)),
                _ => (None, None),
            };
            let body = comment
                .content
                .as_ref()
                .map(|content| with_names(&content.raw, &people))
                .unwrap_or_default();
            Comment {
                id: comment.id.to_string(),
                author: name_of(comment.user.as_ref()),
                body,
                created: comment.created_on.clone(),
                review: None,
                path: inline.and_then(|inline| inline.path.clone()),
                line,
                side,
                outdated: false,
                hunk: None,
                thread: Some(root.to_string()),
                reply,
            }
        })
        .collect();
    for participant in participants {
        let state = participant
            .verdict()
            .filter(|state| *state != ReviewState::Requested);
        let (Some(state), Some(created)) = (state, participant.participated_on.clone()) else {
            continue;
        };
        let author = name_of(participant.user.as_ref());
        let id = participant
            .user
            .as_ref()
            .and_then(|user| user.uuid.clone())
            .unwrap_or_else(|| author.clone());
        comments.push(Comment {
            id: format!("review-{id}"),
            author,
            body: String::new(),
            created,
            review: Some(state),
            path: None,
            line: None,
            side: None,
            outdated: false,
            hunk: None,
            thread: None,
            reply: false,
        });
    }
    in_threads(comments)
}

/// Bitbucket's merge strategies, as ForgeGIT names them.
fn method(strategy: &str) -> Option<MergeMethod> {
    match strategy {
        "merge_commit" => Some(MergeMethod::Merge),
        "squash" => Some(MergeMethod::Squash),
        "fast_forward" => Some(MergeMethod::FastForward),
        "squash_fast_forward" => Some(MergeMethod::SquashFastForward),
        "rebase_fast_forward" => Some(MergeMethod::Rebase),
        "rebase_merge" => Some(MergeMethod::RebaseMerge),
        _ => None,
    }
}

fn strategy(method: MergeMethod) -> &'static str {
    match method {
        MergeMethod::Merge => "merge_commit",
        MergeMethod::Squash => "squash",
        MergeMethod::FastForward => "fast_forward",
        MergeMethod::SquashFastForward => "squash_fast_forward",
        MergeMethod::Rebase => "rebase_fast_forward",
        MergeMethod::RebaseMerge => "rebase_merge",
    }
}

#[derive(Deserialize)]
struct RawStrategies {
    #[serde(default)]
    merge_strategies: Vec<String>,
    #[serde(default)]
    default_merge_strategy: Option<String>,
}

/// The ways a branch lets pull requests into it be merged, its default first.
fn merge_methods(raw: &RawStrategies) -> Vec<MergeMethod> {
    let mut methods: Vec<MergeMethod> = raw
        .merge_strategies
        .iter()
        .filter_map(|each| method(each))
        .collect();
    if methods.is_empty() {
        // Not said: the ones every repository has.
        methods = vec![
            MergeMethod::Merge,
            MergeMethod::Squash,
            MergeMethod::FastForward,
        ];
    }
    let default = raw.default_merge_strategy.as_deref().and_then(method);
    if let Some(index) = methods.iter().position(|each| Some(*each) == default) {
        let first = methods.remove(index);
        methods.insert(0, first);
    }
    methods
}

/// Each branch's merge strategies, by repository and branch, and when they were asked.
static STRATEGIES: Kept<String, Vec<MergeMethod>> = LazyLock::new(Default::default);

async fn merge_methods_of(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    branch: &str,
) -> Vec<MergeMethod> {
    let key = format!("{}:{branch}", repo.full_name());
    if let Some((at, kept)) = STRATEGIES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(&key)
        && at.elapsed() < STRATEGIES_HOLD
    {
        return kept.clone();
    }
    let url = format!(
        "{}/refs/branches/{}?fields=merge_strategies,default_merge_strategy",
        repo.api(),
        encode(branch)
    );
    let raw = get_json::<RawStrategies>(client, &url, sign_in)
        .await
        .unwrap_or(RawStrategies {
            merge_strategies: Vec::new(),
            default_merge_strategy: None,
        });
    let methods = merge_methods(&raw);
    STRATEGIES
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(key, (Instant::now(), methods.clone()));
    methods
}

/// The fields a pull request's conversation needs of it.
const CONVERSATION_FIELDS: &str = "destination.branch.name,participants.user.display_name,participants.user.nickname,participants.user.uuid,participants.user.account_id,participants.role,participants.approved,participants.state,participants.participated_on";

#[derive(Deserialize)]
struct RawTalk {
    destination: RawTalkEnd,
    #[serde(default)]
    participants: Vec<RawParticipant>,
}

#[derive(Deserialize)]
struct RawTalkEnd {
    branch: super::RawName,
}

/// Pull request `number`'s conversation: its comments, approvals and requests for changes.
pub(crate) async fn conversation(
    repo: &Repo,
    sign_in: Option<&Credential>,
    number: u64,
) -> Result<Conversation> {
    let client = client()?;
    let response = get(
        &client,
        &format!(
            "{}/pullrequests/{number}?fields={CONVERSATION_FIELDS}",
            repo.api()
        ),
        sign_in,
    )
    .await?;
    let status = response.status();
    if !status.is_success() {
        let body: Value = response.json().await.unwrap_or_default();
        return Err(explain(
            status,
            &body,
            "show the comments",
            sign_in.is_some(),
        ));
    }
    let talk: RawTalk = response
        .json()
        .await
        .map_err(|e| format!("Couldn't read Bitbucket's answer ({e})"))?;
    let raw: Vec<RawComment> = all_pages(
        &client,
        &format!("{}/pullrequests/{number}/comments?pagelen=100", repo.api()),
        sign_in,
        3,
        "show the comments",
    )
    .await?;
    let you = match sign_in {
        Some(sign_in) => you(&client, sign_in).await.map(|you| you.name),
        None => None,
    };
    let merge_methods =
        merge_methods_of(&client, repo, sign_in, &talk.destination.branch.name).await;
    // Without them (a token that can't read them, say), the rest still shows.
    let tasks: Vec<RawPullTask> = all_pages(
        &client,
        &format!("{}/pullrequests/{number}/tasks?pagelen=100", repo.api()),
        sign_in,
        3,
        "list the tasks",
    )
    .await
    .unwrap_or_default();
    Ok(Conversation {
        comments: conversation_comments(raw, &talk.participants),
        you,
        merge_methods,
        can_request_changes: true,
        tasks: tasks_from(tasks),
    })
}

#[derive(Deserialize)]
struct RawPullTask {
    id: u64,
    /// "RESOLVED" or "UNRESOLVED".
    #[serde(default)]
    state: String,
    content: RawPullTaskContent,
    #[serde(default)]
    created_on: String,
    #[serde(default)]
    creator: Option<RawUser>,
    #[serde(default)]
    comment: Option<RawCommentId>,
    #[serde(default)]
    resolved_by: Option<RawUser>,
}

#[derive(Deserialize)]
struct RawPullTaskContent {
    #[serde(default)]
    raw: String,
}

#[derive(Deserialize)]
struct RawCommentId {
    id: u64,
}

fn task_from(raw: RawPullTask) -> Task {
    let done = raw.state == "RESOLVED";
    Task {
        id: raw.id,
        text: raw.content.raw.trim().to_owned(),
        done,
        author: raw.creator.as_ref().map(RawUser::name),
        created: raw.created_on,
        comment: raw.comment.map(|comment| comment.id.to_string()),
        done_by: raw.resolved_by.as_ref().filter(|_| done).map(RawUser::name),
    }
}

/// A pull request's tasks, the oldest first (Bitbucket lists the newest first).
fn tasks_from(raw: Vec<RawPullTask>) -> Vec<Task> {
    let mut tasks: Vec<Task> = raw.into_iter().map(task_from).collect();
    tasks.sort_by(|a, b| a.created.cmp(&b.created).then(a.id.cmp(&b.id)));
    tasks
}

/// Tick task `task` of pull request `number` off (`done`), or mark it not done again.
pub(crate) async fn set_task(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    task: u64,
    done: bool,
) -> Result<Task> {
    let sent = send(
        sign_in,
        reqwest::Method::PUT,
        &format!("{}/pullrequests/{number}/tasks/{task}", repo.api()),
        json!({ "state": if done { "RESOLVED" } else { "UNRESOLVED" } }),
        if done {
            "tick the task off"
        } else {
            "mark the task not done"
        },
    )
    .await?;
    let raw: RawPullTask = serde_json::from_value(sent.body)
        .map_err(|e| format!("Couldn't read Bitbucket's answer ({e})"))?;
    Ok(task_from(raw))
}

/// The fields a pull request is read for, for Team activity.
const RECENT_FIELDS: &str = "next,values.id,values.title,values.state,values.draft,values.created_on,values.updated_on,values.merge_commit.date,values.author.display_name,values.author.nickname";

#[derive(Deserialize)]
struct RawRecent {
    id: u64,
    #[serde(default)]
    title: String,
    /// "OPEN", "MERGED", "DECLINED" or "SUPERSEDED".
    #[serde(default)]
    state: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    created_on: String,
    #[serde(default)]
    updated_on: Option<String>,
    #[serde(default)]
    merge_commit: Option<RawMergeCommit>,
    #[serde(default)]
    author: Option<RawUser>,
}

#[derive(Deserialize)]
struct RawMergeCommit {
    #[serde(default)]
    date: Option<String>,
}

/// A pull request, for Team activity. Bitbucket doesn't say when one was merged or declined:
/// a merge commit's date is when it was merged, unless it's older than the pull request (a
/// fast-forward, whose commit was written before); otherwise it's when it last changed.
fn recent_from(raw: RawRecent) -> RecentRequest {
    let created = crate::ci_log::seconds(&raw.created_on);
    let merged = (raw.state == "MERGED").then(|| {
        raw.merge_commit
            .and_then(|commit| commit.date)
            .filter(|date| crate::ci_log::seconds(date) >= created)
            .or_else(|| raw.updated_on.clone())
            .unwrap_or_else(|| raw.created_on.clone())
    });
    let closed = match raw.state.as_str() {
        "MERGED" => merged.clone(),
        "DECLINED" | "SUPERSEDED" => Some(raw.updated_on.unwrap_or_else(|| raw.created_on.clone())),
        _ => None,
    };
    RecentRequest {
        number: raw.id,
        title: raw.title,
        author: name_of(raw.author.as_ref()),
        draft: raw.draft,
        created: raw.created_on,
        merged,
        closed,
    }
}

/// The repository's latest pull requests, open or not, the most recently changed first (at
/// most 100), for Team activity: none when Bitbucket doesn't give them.
pub(crate) async fn recent(repo: &Repo, sign_in: Option<&Credential>) -> Vec<RecentRequest> {
    let Ok(client) = client() else {
        return Vec::new();
    };
    let url = format!(
        "{}/pullrequests?state=OPEN&state=MERGED&state=DECLINED&state=SUPERSEDED&sort=-updated_on&pagelen=50&fields={RECENT_FIELDS}",
        repo.api()
    );
    let raw: Vec<RawRecent> = all_pages(&client, &url, sign_in, 2, "list the pull requests")
        .await
        .unwrap_or_default();
    raw.into_iter().map(recent_from).collect()
}

const NO_AUTO_MERGE: &str =
    "Bitbucket can't merge a pull request by itself once its builds pass: merge it when they have.";

/// What a pull request is changed from: Bitbucket's PUT needs its title.
#[derive(Deserialize)]
struct RawEditable {
    title: String,
    #[serde(default)]
    reviewers: Vec<RawUser>,
    #[serde(default)]
    author: Option<RawUser>,
}

/// Change pull request `number`: back to a draft or ready for review, or more people asked to
/// review it. Bitbucket can't merge one by itself once its builds pass.
pub(crate) async fn change(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    change: RequestChange,
) -> Result<String> {
    if let RequestChange::AutoMerge { .. } = change {
        return Err(NO_AUTO_MERGE.into());
    }
    let client = client()?;
    let url = format!("{}/pullrequests/{number}", repo.api());
    let response = get(
        &client,
        &format!("{url}?fields=title,reviewers.uuid,author.uuid"),
        Some(sign_in),
    )
    .await?;
    let status = response.status();
    if !status.is_success() {
        let body: Value = response.json().await.unwrap_or_default();
        return Err(explain(status, &body, "change it", true));
    }
    let current: RawEditable = response
        .json()
        .await
        .map_err(|e| format!("Couldn't read Bitbucket's answer ({e})"))?;
    match change {
        RequestChange::Draft { draft } => {
            send(
                sign_in,
                reqwest::Method::PUT,
                &url,
                json!({ "title": current.title, "draft": draft }),
                if draft {
                    "make it a draft"
                } else {
                    "mark it ready for review"
                },
            )
            .await?;
            Ok(if draft {
                format!("#{number} is a draft again")
            } else {
                format!("#{number} is ready for review")
            })
        }
        RequestChange::Reviewers { reviewers } => {
            let author = current.author.and_then(|author| author.uuid);
            let found = reviewer_uuids(&client, repo, sign_in, &reviewers).await?;
            let asked: Vec<String> = found
                .into_iter()
                .filter(|uuid| Some(uuid) != author.as_ref())
                .collect();
            if asked.is_empty() {
                return Err(
                    "Name someone to ask (not the pull request's author), like maya.".into(),
                );
            }
            // Those already asked stay: Bitbucket takes the whole list.
            let mut uuids: Vec<String> = current
                .reviewers
                .into_iter()
                .filter_map(|reviewer| reviewer.uuid)
                .collect();
            let mut seen: HashSet<String> = uuids.iter().cloned().collect();
            uuids.extend(
                asked
                    .iter()
                    .filter(|uuid| seen.insert((*uuid).clone()))
                    .cloned(),
            );
            send(
                sign_in,
                reqwest::Method::PUT,
                &url,
                json!({
                    "title": current.title,
                    "reviewers": uuids.iter().map(|uuid| json!({ "uuid": uuid })).collect::<Vec<_>>(),
                }),
                "ask them to review it",
            )
            .await?;
            let names: Vec<String> = reviewers
                .iter()
                .map(|name| name.trim().trim_start_matches('@').to_owned())
                .filter(|name| !name.is_empty())
                .collect();
            Ok(format!(
                "Asked {} to review #{number}",
                super::listed(&names)
            ))
        }
        RequestChange::AutoMerge { .. } => Err(NO_AUTO_MERGE.into()),
    }
}

/// Comment on pull request `number`, or reply in a thread (`thread`, its first comment).
pub(crate) async fn comment(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    body: &str,
    thread: Option<&str>,
) -> Result<String> {
    let mut payload = json!({ "content": { "raw": body } });
    if let Some(parent) = thread.and_then(|thread| thread.parse::<u64>().ok()) {
        payload["parent"] = json!({ "id": parent });
    }
    send(
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pullrequests/{number}/comments", repo.api()),
        payload,
        if thread.is_some() {
            "reply"
        } else {
            "comment on it"
        },
    )
    .await?;
    Ok(if thread.is_some() {
        "Replied"
    } else {
        "Commented"
    }
    .to_owned())
}

/// Review pull request `number`: approve it or ask for changes (with what's written as a
/// comment, when something is), or only comment.
pub(crate) async fn review(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    verdict: ReviewVerdict,
    body: &str,
) -> Result<String> {
    let (path, doing, done) = match verdict {
        ReviewVerdict::Approve => ("approve", "approve it", format!("Approved #{number}")),
        ReviewVerdict::RequestChanges => (
            "request-changes",
            "ask for changes",
            format!("Asked for changes to #{number}"),
        ),
        ReviewVerdict::Comment => {
            return comment(repo, sign_in, number, body, None).await;
        }
    };
    send(
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pullrequests/{number}/{path}", repo.api()),
        Value::Null,
        doing,
    )
    .await?;
    if !body.trim().is_empty() {
        comment(repo, sign_in, number, body, None)
            .await
            .map_err(|e| format!("{done}, but: {e}"))?;
    }
    Ok(done)
}

/// The methods that make no commit of their own, so take no message.
fn takes_message(method: MergeMethod) -> bool {
    !matches!(method, MergeMethod::FastForward | MergeMethod::Rebase)
}

/// What to send to merge a pull request.
fn merge_payload(options: &MergeRequestOptions) -> Value {
    let mut payload = json!({
        "type": "pullrequest",
        "merge_strategy": strategy(options.method),
        "close_source_branch": options.delete_branch,
    });
    let title = options.title.trim();
    if takes_message(options.method) && !title.is_empty() {
        let message = options.message.trim();
        payload["message"] = json!(if message.is_empty() {
            title.to_owned()
        } else {
            format!("{title}\n\n{message}")
        });
    }
    payload
}

#[derive(Deserialize)]
struct RawTask {
    #[serde(default)]
    task_status: String,
    #[serde(default)]
    queued_pullrequest: Option<Value>,
}

/// Merge pull request `number`, and delete its branch if asked. A merge that takes a while,
/// or goes into the branch's merge queue, is followed for a minute.
pub(crate) async fn merge(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    options: &MergeRequestOptions,
) -> Result<String> {
    let sent = send(
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pullrequests/{number}/merge", repo.api()),
        merge_payload(options),
        "merge it",
    )
    .await?;
    let merged = format!(
        "Merged #{number}{}",
        if options.delete_branch {
            " and deleted its branch"
        } else {
            ""
        }
    );
    if sent.status != reqwest::StatusCode::ACCEPTED {
        return Ok(merged);
    }
    let Some(location) = sent.location.filter(|url| url.starts_with(&api().root)) else {
        return Ok(format!("Bitbucket is merging #{number}"));
    };
    let client = client()?;
    let deadline = Instant::now() + MERGE_WAIT;
    let mut queued = false;
    while Instant::now() < deadline {
        tokio_sleep(MERGE_POLL).await;
        let response = get(&client, &location, Some(sign_in)).await?;
        let status = response.status();
        let body: Value = response.json().await.unwrap_or_default();
        if !status.is_success() {
            return Err(explain(status, &body, "merge it", true));
        }
        let task: RawTask = serde_json::from_value(body).unwrap_or(RawTask {
            task_status: String::new(),
            queued_pullrequest: None,
        });
        match task.task_status.as_str() {
            "SUCCESS" => return Ok(merged),
            "PENDING" if task.queued_pullrequest.is_some() => queued = true,
            _ => {}
        }
    }
    Ok(if queued {
        format!("#{number} is in its branch's merge queue on Bitbucket")
    } else {
        format!("Bitbucket is still merging #{number}")
    })
}

/// Wait `time` without holding a thread.
async fn tokio_sleep(time: Duration) {
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(time)).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture<T: serde::de::DeserializeOwned>(text: &str) -> T {
        serde_json::from_str(text).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn reads_an_open_pull_request() {
        // Recorded from Bitbucket: an open pull request with two reviewers and an approval.
        let pull: RawDetails = fixture(include_str!("../../tests/bitbucket/pullrequest-open.json"));
        assert_eq!(pull.state(), RequestState::Open);
        assert_eq!(pull.source.branch.name, "issue/ATLAS-212-reviewers");
        assert_eq!(pull.destination.branch.name, "master");
        let reviews: Vec<(String, ReviewState)> = latest_reviews(&pull.participants)
            .into_iter()
            .map(|review| (review.author, review.state))
            .collect();
        assert_eq!(
            reviews,
            [
                ("Maya Chen".into(), ReviewState::Approved),
                ("Lena Ortiz".into(), ReviewState::Requested),
                ("Sam Okafor".into(), ReviewState::Requested),
            ]
        );
        // Merged, and declined.
        let merged: RawDetails = fixture(include_str!(
            "../../tests/bitbucket/pullrequest-merged.json"
        ));
        assert_eq!(merged.state(), RequestState::Merged);
        let declined: RawDetails = fixture(include_str!(
            "../../tests/bitbucket/pullrequest-declined.json"
        ));
        assert_eq!(declined.state(), RequestState::Closed);
    }

    #[test]
    fn reads_requests_for_changes_and_drafts() {
        let mut pull: Value = fixture(include_str!("../../tests/bitbucket/pullrequest-open.json"));
        pull["participants"][2]["state"] = json!("changes_requested");
        pull["participants"][2]["participated_on"] = json!("2026-12-08T09:00:00+00:00");
        pull["draft"] = json!(true);
        let pull: RawDetails = serde_json::from_value(pull).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(pull.state(), RequestState::Draft);
        let reviews = latest_reviews(&pull.participants);
        assert_eq!(reviews[1].author, "Lena Ortiz");
        assert_eq!(reviews[1].state, ReviewState::ChangesRequested);
    }

    #[test]
    fn says_whether_it_can_be_merged() {
        // Recorded from Bitbucket, without signing in: one task isn't resolved yet.
        let page: Page<RawMergeCheck> = fixture(include_str!(
            "../../tests/bitbucket/mergeability-checks.json"
        ));
        assert_eq!(mergeable(&page.values, false), Some(Mergeable::Blocked));
        let check = |kind: &str, status: &str, blocking: bool| RawMergeCheck {
            kind: kind.into(),
            status: status.into(),
            blocking,
        };
        // Not signed in, you may not merge it: that's no reason it can't be.
        let mut checks = vec![
            check("pullrequest_state_check", "PASSED", false),
            check("current_user_permission_check", "FAILED", true),
            check("git_mergeability_check", "PASSED", false),
        ];
        assert_eq!(mergeable(&checks, false), Some(Mergeable::Ready));
        assert_eq!(mergeable(&checks, true), Some(Mergeable::Blocked));
        checks[2] = check("git_mergeability_check", "FAILED", true);
        assert_eq!(mergeable(&checks, false), Some(Mergeable::Conflicts));
        checks[2] = check("git_mergeability_check", "PENDING", false);
        assert_eq!(mergeable(&checks, false), Some(Mergeable::Checking));
        assert_eq!(mergeable(&[], false), None);
    }

    #[test]
    fn reads_what_the_changes_come_to() {
        // Recorded from Bitbucket: one file changed, a line added and one removed.
        let page: Page<RawDiffStat> = fixture(include_str!("../../tests/bitbucket/diffstat.json"));
        let found = changes(page);
        assert_eq!(
            (found.files, found.additions, found.deletions),
            (Some(1), Some(1), Some(1))
        );
        assert_eq!(
            found.base.as_deref(),
            Some("d3d92ee74d85d920f1e62cb915e6ae29f876a425")
        );
        assert_eq!(
            found.head.as_deref(),
            Some("019117301360bbffee9f4560adbc56d7026e6246")
        );
        // More files than one page: the lines can't be counted.
        let partial: Page<RawDiffStat> = serde_json::from_value(json!({
            "values": [{"lines_added": 3, "lines_removed": 0}], "size": 812, "next": "https://api.bitbucket.org/2.0/…?page=2"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let found = changes(partial);
        assert_eq!((found.files, found.additions), (Some(812), None));
        assert_eq!(
            commit_in("https://api.bitbucket.org/2.0/repositories/a/b/src/abc/x"),
            None
        );
    }

    #[test]
    fn puts_comments_in_their_threads() {
        // Recorded from Bitbucket: replies several deep, and deleted comments.
        let page: Page<RawComment> =
            fixture(include_str!("../../tests/bitbucket/comments-threads.json"));
        let pull: RawDetails = fixture(include_str!(
            "../../tests/bitbucket/pullrequest-merged.json"
        ));
        let comments = conversation_comments(page.values, &pull.participants);
        // Deleted ones are left out; the approvals are in.
        assert!(
            comments
                .iter()
                .all(|comment| !comment.body.is_empty() || comment.review.is_some())
        );
        assert_eq!(
            comments
                .iter()
                .filter(|comment| comment.review == Some(ReviewState::Approved))
                .count(),
            2
        );
        // Each reply follows its thread's first comment, however deep it is.
        let first = comments
            .iter()
            .position(|comment| comment.id == "2013748351")
            .unwrap_or_else(|| panic!("no thread"));
        assert!(!comments[first].reply);
        let thread: Vec<&Comment> = comments
            .iter()
            .filter(|comment| comment.thread.as_deref() == Some("2013748351"))
            .collect();
        assert_eq!(thread.len(), 9);
        assert!(thread.iter().skip(1).all(|comment| comment.reply));
        // Mentions name the person.
        let mention = comments
            .iter()
            .find(|comment| comment.id == "2013814525")
            .unwrap_or_else(|| panic!("no mention"));
        assert!(
            mention.body.starts_with("@Lena Ortiz what about"),
            "{}",
            mention.body
        );
    }

    #[test]
    fn puts_comments_on_their_lines() {
        // Recorded from Bitbucket: comments on lines (one moved to a removed line, one to
        // several lines), and a reply.
        let page: Page<RawComment> =
            fixture(include_str!("../../tests/bitbucket/comments-inline.json"));
        let comments = conversation_comments(page.values, &[]);
        let at = |id: &str| {
            comments
                .iter()
                .find(|comment| comment.id == id)
                .unwrap_or_else(|| panic!("no comment {id}"))
        };
        let first = at("2012490935");
        assert_eq!(
            first.path.as_deref(),
            Some("atlasplugin/src/main/resources/northwind-plugin.xml")
        );
        assert_eq!((first.line, first.side), (Some(234), Some(LineSide::After)));
        let removed = at("2012490936");
        assert_eq!(
            (removed.line, removed.side),
            (Some(12), Some(LineSide::Before))
        );
        let span = at("2012490937");
        assert_eq!((span.line, span.side), (Some(9), Some(LineSide::After)));
        // The reply is on its thread's line, so it counts for the file.
        let reply = at("2012491435");
        assert!(reply.reply);
        assert_eq!(reply.thread.as_deref(), Some("2012490935"));
        assert_eq!(
            (reply.path.as_deref(), reply.line),
            (first.path.as_deref(), Some(234))
        );
    }

    #[test]
    fn names_people_in_mentions() {
        let people = HashMap::from([("712020:abc".to_owned(), "Maya Chen".to_owned())]);
        assert_eq!(
            with_names("@{712020:abc} and @{557058:zzz}, see @{unclosed", &people),
            "@Maya Chen and @someone, see @{unclosed"
        );
        assert_eq!(with_names("no mentions", &people), "no mentions");
    }

    #[test]
    fn offers_the_ways_the_branch_merges() {
        // Recorded from Bitbucket: every strategy, squash by default.
        let raw: RawStrategies = fixture(include_str!("../../tests/bitbucket/branch.json"));
        assert_eq!(
            merge_methods(&raw),
            [
                MergeMethod::Squash,
                MergeMethod::Merge,
                MergeMethod::FastForward,
                MergeMethod::SquashFastForward,
                MergeMethod::Rebase,
                MergeMethod::RebaseMerge,
            ]
        );
        let unsaid = RawStrategies {
            merge_strategies: vec!["merge_commit".into(), "something_new".into()],
            default_merge_strategy: Some("something_new".into()),
        };
        assert_eq!(merge_methods(&unsaid), [MergeMethod::Merge]);
        for each in [
            MergeMethod::Merge,
            MergeMethod::Squash,
            MergeMethod::FastForward,
            MergeMethod::SquashFastForward,
            MergeMethod::Rebase,
            MergeMethod::RebaseMerge,
        ] {
            assert_eq!(method(strategy(each)), Some(each));
        }
        assert_eq!(encode("feature/tags & more"), "feature/tags%20%26%20more");
    }

    #[test]
    fn merges_as_asked() {
        let options = |method| MergeRequestOptions {
            method,
            title: "Add tags (#12)".into(),
            message: "Tags in the sidebar.".into(),
            delete_branch: true,
        };
        let squash = merge_payload(&options(MergeMethod::Squash));
        assert_eq!(squash["merge_strategy"], "squash");
        assert_eq!(squash["message"], "Add tags (#12)\n\nTags in the sidebar.");
        assert_eq!(squash["close_source_branch"], true);
        // Fast-forwarding makes no commit of its own to name.
        let forward = merge_payload(&options(MergeMethod::FastForward));
        assert_eq!(forward["merge_strategy"], "fast_forward");
        assert!(forward.get("message").is_none());
        let rebase = merge_payload(&options(MergeMethod::Rebase));
        assert_eq!(rebase["merge_strategy"], "rebase_fast_forward");
        assert!(rebase.get("message").is_none());
        // No title: Bitbucket's own message.
        let mut plain = options(MergeMethod::RebaseMerge);
        plain.title = String::new();
        let plain = merge_payload(&plain);
        assert_eq!(plain["merge_strategy"], "rebase_merge");
        assert!(plain.get("message").is_none());
    }

    #[test]
    fn finds_reviewers_by_their_names() {
        let people: Vec<RawUser> = serde_json::from_value(json!([
            {"display_name": "Maya Chen", "nickname": "maya", "uuid": "{1}", "account_id": "712020:a"},
            {"display_name": "Theo Park", "nickname": "theo-p", "uuid": "{2}", "account_id": "712020:b"},
        ]))
        .unwrap_or_else(|e| panic!("{e}"));
        let (found, missing) = reviewers(
            &[
                "@maya".into(),
                "Theo Park".into(),
                "712020:a".into(),
                "@nobody".into(),
                " ".into(),
            ],
            &people,
        );
        assert_eq!(found, ["{1}", "{2}"]);
        assert_eq!(missing, ["nobody"]);
    }

    #[test]
    fn says_when_pull_requests_were_merged_or_declined() {
        // As Bitbucket gave them (names changed): open and declined ones, then merged ones.
        let page: Page<RawRecent> = serde_json::from_str(include_str!(
            "../../tests/bitbucket/pullrequests-recent.json"
        ))
        .unwrap_or_else(|e| panic!("{e}"));
        let recent: Vec<RecentRequest> = page.values.into_iter().map(recent_from).collect();
        assert_eq!(recent.len(), 5);
        let open = &recent[0];
        assert_eq!(
            (
                open.number,
                open.author.as_str(),
                open.merged.as_deref(),
                open.closed.as_deref()
            ),
            (5624, "studio-renovate-bot", None, None)
        );
        let declined = recent
            .iter()
            .find(|request| request.number == 5510)
            .unwrap();
        assert_eq!(declined.merged, None);
        assert!(declined.closed.is_some());

        let page: Page<RawRecent> = serde_json::from_str(include_str!(
            "../../tests/bitbucket/pullrequests-merged.json"
        ))
        .unwrap_or_else(|e| panic!("{e}"));
        let merged: Vec<RecentRequest> = page.values.into_iter().map(recent_from).collect();
        assert_eq!(merged[1].author, "Rosa Bell");
        assert_eq!(
            merged[1].merged.as_deref(),
            Some("2026-12-07T09:01:09+00:00")
        );
        assert_eq!(merged[1].closed, merged[1].merged);

        // A fast-forward's commit was written before the pull request: when it last changed.
        let fast = recent_from(
            serde_json::from_value(json!({
                "id": 9, "title": "Fix the export", "state": "MERGED",
                "created_on": "2026-12-04T10:00:00+00:00",
                "updated_on": "2026-12-05T08:30:00.5+00:00",
                "merge_commit": {"hash": "abc", "date": "2026-12-03T22:00:00+02:00"},
                "author": {"display_name": "Maya Chen", "nickname": "maya"},
            }))
            .unwrap_or_else(|e| panic!("{e}")),
        );
        assert_eq!(fast.merged.as_deref(), Some("2026-12-05T08:30:00.5+00:00"));
        assert_eq!(fast.author, "Maya Chen");
    }

    #[test]
    fn lists_a_pull_requests_tasks_oldest_first() {
        // A pull request's tasks, as Bitbucket gave them (names changed): the newest first,
        // five made with it, one a bot made on a comment.
        let page: Page<RawPullTask> =
            serde_json::from_str(include_str!("../../tests/bitbucket/tasks.json"))
                .unwrap_or_else(|e| panic!("{e}"));
        let tasks = tasks_from(page.values);
        assert_eq!(tasks.len(), 6);
        assert_eq!(
            (tasks[0].id, tasks[0].text.as_str(), tasks[0].done),
            (
                2003311184,
                "Update docs (if any functionality changed) [allow-automerge]",
                false
            )
        );
        assert_eq!(
            (tasks[0].author.as_deref(), tasks[0].comment.as_deref()),
            (None, None)
        );
        let bots = &tasks[5];
        assert_eq!(bots.author.as_deref(), Some("studio-review-bot"));
        assert_eq!(bots.comment.as_deref(), Some("2013938448"));
        assert!(
            bots.text
                .starts_with("Verify if the visual changes are intended\n")
        );

        // One ticked off says who did.
        let done = task_from(
            serde_json::from_value(json!({
                "id": 7, "state": "RESOLVED", "content": {"raw": " Rename the export button "},
                "created_on": "2026-12-01T10:00:00+00:00",
                "creator": {"display_name": "Maya Chen"},
                "resolved_by": {"display_name": "Theo Park"},
            }))
            .unwrap_or_else(|e| panic!("{e}")),
        );
        assert_eq!(
            (
                done.text.as_str(),
                done.done,
                done.done_by.as_deref(),
                done.author.as_deref()
            ),
            (
                "Rename the export button",
                true,
                Some("Theo Park"),
                Some("Maya Chen")
            )
        );
    }
}
