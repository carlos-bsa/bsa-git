//! Pull requests on a Forgejo server: opening one, reading one in full (its reviews and
//! checks), its conversation, and commenting on, reviewing and merging it.

use serde::Deserialize;
use serde_json::{Value, json};

use super::{
    RawBranch, RawPull, RawUser, Repo, from_repo, get, get_json, request, send, unreachable,
};
use crate::error::Result;
use crate::git::Credential;
use crate::github::{Forge, PullRequest, client};
use crate::requests::{Mergeable, NewRequest, RequestDetails, RequestState, Review, ReviewState};
use crate::reviews::{
    Comment, Conversation, MergeMethod, MergeRequestOptions, ReviewVerdict, in_threads,
};

/// Forgejo marks drafts by their title: one starting like this.
const DRAFT: &str = "WIP: ";

/// `title`, marked a draft (when it isn't already).
fn draft_title(title: &str) -> String {
    let lower = title.to_lowercase();
    if lower.starts_with("wip:") || lower.starts_with("[wip]") {
        title.to_owned()
    } else {
        format!("{DRAFT}{title}")
    }
}

/// The people (`@maya`, or `maya`) and teams (`@org/team`) among `wanted`, by their names
/// on the server: (people, teams). Names that can't be one are left out.
fn reviewers(wanted: &[String]) -> (Vec<String>, Vec<String>) {
    let mut people = Vec::new();
    let mut teams = Vec::new();
    for name in wanted {
        let name = name.trim().trim_start_matches('@');
        let fits = |part: &str| {
            !part.is_empty()
                && part
                    .chars()
                    .all(|c| c.is_alphanumeric() || "._-".contains(c))
        };
        match name.split_once('/') {
            Some((org, team)) if fits(org) && fits(team) => teams.push(team.to_owned()),
            None if fits(name) => people.push(name.to_owned()),
            _ => {}
        }
    }
    (people, teams)
}

/// Open a pull request from `request.branch` into `request.base`, and ask for reviews.
pub(crate) async fn create(
    repo: &Repo,
    sign_in: &Credential,
    request: &NewRequest,
) -> Result<PullRequest> {
    let title = request.title.trim();
    let title = if request.draft {
        draft_title(title)
    } else {
        title.to_owned()
    };
    let answer = send(
        repo,
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pulls", repo.api()),
        json!({
            "head": request.branch,
            "base": request.base,
            "title": title,
            "body": request.body,
        }),
        "open it",
    )
    .await?;
    let raw: RawPull = serde_json::from_value(answer)
        .map_err(|e| format!("Couldn't read {}'s answer ({e})", repo.site()))?;
    let (pull, _) = from_repo(vec![raw], repo)
        .into_iter()
        .next()
        .ok_or_else(|| format!("{} opened it, but from another repository.", repo.site()))?;
    let (people, teams) = reviewers(&request.reviewers);
    if !people.is_empty() || !teams.is_empty() {
        send(
            repo,
            sign_in,
            reqwest::Method::POST,
            &format!("{}/pulls/{}/requested_reviewers", repo.api(), pull.number),
            json!({ "reviewers": people, "team_reviewers": teams }),
            "ask for the reviews",
        )
        .await
        .map_err(|e| format!("Opened #{}, but: {e}", pull.number))?;
    }
    Ok(pull)
}

#[derive(Deserialize)]
struct RawDetails {
    number: u64,
    title: String,
    html_url: String,
    #[serde(default)]
    body: Option<String>,
    state: String,
    #[serde(default)]
    merged: bool,
    #[serde(default)]
    draft: bool,
    user: Option<RawUser>,
    head: RawBranch,
    base: RawBranch,
    created_at: String,
    #[serde(default)]
    mergeable: bool,
    #[serde(default)]
    additions: Option<u64>,
    #[serde(default)]
    deletions: Option<u64>,
    #[serde(default)]
    changed_files: Option<u64>,
    #[serde(default)]
    comments: u64,
    /// Where its branch left the one it goes into.
    #[serde(default)]
    merge_base: Option<String>,
    #[serde(default)]
    requested_reviewers: Option<Vec<RawUser>>,
}

#[derive(Deserialize)]
struct RawReview {
    #[serde(default)]
    id: u64,
    user: Option<RawUser>,
    /// "APPROVED", "REQUEST_CHANGES", "COMMENT", "REQUEST_REVIEW" or "PENDING".
    #[serde(default)]
    state: String,
    #[serde(default)]
    body: String,
    /// Taken back by someone allowed to.
    #[serde(default)]
    dismissed: bool,
    #[serde(default)]
    submitted_at: Option<String>,
}

/// A review's verdict; None for one taken back, or not sent yet.
fn verdict(review: &RawReview) -> Option<ReviewState> {
    if review.dismissed {
        return None;
    }
    match review.state.as_str() {
        "APPROVED" => Some(ReviewState::Approved),
        "REQUEST_CHANGES" => Some(ReviewState::ChangesRequested),
        "COMMENT" => Some(ReviewState::Commented),
        "REQUEST_REVIEW" => Some(ReviewState::Requested),
        _ => None,
    }
}

/// Each reviewer's latest say (oldest reviews first): an approval or a request for changes
/// counts over later comments, and asking someone again waits on them again. Reviewers
/// asked who haven't answered come last.
fn latest_reviews(raw: &[RawReview], requested: Vec<String>) -> Vec<Review> {
    let mut result: Vec<Review> = Vec::new();
    for review in raw {
        let Some(author) = review.user.as_ref().map(|user| user.login.clone()) else {
            continue;
        };
        let existing = result.iter().position(|r| r.author == author);
        match (verdict(review), existing) {
            (None, Some(index)) if review.dismissed => {
                result.remove(index);
            }
            (None, _) => {}
            (Some(ReviewState::Commented), Some(_)) => {}
            (Some(state), Some(index)) => result[index].state = state,
            (Some(state), None) => result.push(Review { author, state }),
        }
    }
    for author in requested {
        if !result.iter().any(|review| review.author == author) {
            result.push(Review {
                author,
                state: ReviewState::Requested,
            });
        }
    }
    // Those asked come after those who answered.
    result.sort_by_key(|review| review.state == ReviewState::Requested);
    result
}

/// What the server says of whether it can be merged: Forgejo only tells whether it
/// conflicts.
fn mergeable(state: RequestState, mergeable: bool) -> Option<Mergeable> {
    (state == RequestState::Open).then_some(if mergeable {
        Mergeable::Ready
    } else {
        Mergeable::Conflicts
    })
}

async fn reviews_of(
    client: &reqwest::Client,
    repo: &Repo,
    sign_in: Option<&Credential>,
    number: u64,
) -> Vec<RawReview> {
    get_json(
        client,
        repo,
        &format!("{}/pulls/{number}/reviews?limit=50", repo.api()),
        sign_in,
    )
    .await
    .unwrap_or_default()
}

/// Pull request `number` in full.
pub(crate) async fn details(
    repo: &Repo,
    sign_in: Option<&Credential>,
    number: u64,
) -> Result<RequestDetails> {
    let client = client()?;
    let site = repo.site();
    let response = get(
        &client,
        repo,
        &format!("{}/pulls/{number}", repo.api()),
        sign_in,
    )
    .await?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 | 404 => format!("{site} didn't show pull request #{number}: it isn't there, or this repository is private and you aren't signed in to {site}.").into(),
            status => format!("{site} didn't show pull request #{number} ({status}).").into(),
        });
    }
    let pull: RawDetails = response
        .json()
        .await
        .map_err(|e| format!("Couldn't read pull request #{number} ({e})"))?;
    let raw_reviews = reviews_of(&client, repo, sign_in, number).await;
    let checks = match &pull.head.sha {
        Some(sha) => super::ci::commit_checks(&client, repo, sign_in, sha).await,
        None => Vec::new(),
    };
    let state = if pull.merged {
        RequestState::Merged
    } else if pull.state == "closed" {
        RequestState::Closed
    } else if pull.draft {
        RequestState::Draft
    } else {
        RequestState::Open
    };
    let requested = pull
        .requested_reviewers
        .unwrap_or_default()
        .into_iter()
        .map(|user| user.login)
        .collect();
    Ok(RequestDetails {
        number: pull.number,
        title: pull.title,
        url: pull.html_url,
        body: pull.body.unwrap_or_default(),
        author: pull.user.map(|user| user.login).unwrap_or_default(),
        mergeable: mergeable(state, pull.mergeable),
        state,
        base: pull.base.branch,
        branch: pull.head.branch,
        created: pull.created_at,
        additions: pull.additions,
        deletions: pull.deletions,
        files: pull.changed_files,
        comments: pull.comments,
        reviews: latest_reviews(&raw_reviews, requested),
        checks,
        forge: Forge::Forgejo,
        base_sha: pull.merge_base,
        head_sha: pull.head.sha,
        auto_merge: false,
    })
}

#[derive(Deserialize)]
struct RawComment {
    id: u64,
    user: Option<RawUser>,
    #[serde(default)]
    body: String,
    created_at: String,
}

#[derive(Deserialize)]
struct RawMergeSettings {
    #[serde(default = "yes")]
    allow_merge_commits: bool,
    #[serde(default = "yes")]
    allow_squash_merge: bool,
    #[serde(default = "yes")]
    allow_rebase: bool,
    #[serde(default)]
    default_merge_style: Option<String>,
}

/// When the repository's settings can't be read: every way, and the server says no to the
/// ones it doesn't allow.
impl Default for RawMergeSettings {
    fn default() -> Self {
        Self {
            allow_merge_commits: true,
            allow_squash_merge: true,
            allow_rebase: true,
            default_merge_style: None,
        }
    }
}

fn yes() -> bool {
    true
}

/// The ways the repository lets a pull request be merged, its default first.
fn merge_methods(settings: &RawMergeSettings) -> Vec<MergeMethod> {
    let mut methods: Vec<MergeMethod> = [
        (settings.allow_merge_commits, MergeMethod::Merge),
        (settings.allow_squash_merge, MergeMethod::Squash),
        (settings.allow_rebase, MergeMethod::Rebase),
    ]
    .into_iter()
    .filter_map(|(allowed, method)| allowed.then_some(method))
    .collect();
    let default = match settings.default_merge_style.as_deref() {
        Some("squash") => Some(MergeMethod::Squash),
        Some("rebase") => Some(MergeMethod::Rebase),
        Some("merge") => Some(MergeMethod::Merge),
        _ => None,
    };
    if let Some(index) = methods.iter().position(|method| Some(*method) == default) {
        let method = methods.remove(index);
        methods.insert(0, method);
    }
    methods
}

/// The conversation's comments, and the reviews that say something, oldest first.
fn conversation_comments(comments: Vec<RawComment>, reviews: Vec<RawReview>) -> Vec<Comment> {
    let comment = |id: String, author: Option<RawUser>, body: String, created: String| Comment {
        id,
        author: author.map(|user| user.login).unwrap_or_default(),
        body,
        created,
        review: None,
        path: None,
        line: None,
        side: None,
        outdated: false,
        hunk: None,
        // Forgejo's conversation has no threads: an answer is a comment of its own.
        thread: None,
        reply: false,
    };
    let mut all: Vec<Comment> = comments
        .into_iter()
        .map(|raw| comment(raw.id.to_string(), raw.user, raw.body, raw.created_at))
        .collect();
    for review in reviews {
        let state = verdict(&review).filter(|state| *state != ReviewState::Requested);
        let (Some(state), Some(created)) = (state, review.submitted_at.clone()) else {
            continue;
        };
        // An approval says something even without words; a comment only with them.
        if review.body.trim().is_empty() && state == ReviewState::Commented {
            continue;
        }
        let mut entry = comment(
            format!("review-{}", review.id),
            review.user,
            review.body,
            created,
        );
        entry.review = Some(state);
        all.push(entry);
    }
    in_threads(all)
}

/// Pull request `number`'s conversation: its comments and reviews.
pub(crate) async fn conversation(
    repo: &Repo,
    sign_in: Option<&Credential>,
    number: u64,
) -> Result<Conversation> {
    let client = client()?;
    let response = get(
        &client,
        repo,
        &format!("{}/issues/{number}/comments?limit=100", repo.api()),
        sign_in,
    )
    .await?;
    if !response.status().is_success() {
        return Err(format!(
            "{} didn't show the comments ({}).",
            repo.site(),
            response.status()
        )
        .into());
    }
    let comments: Vec<RawComment> = response.json().await.unwrap_or_default();
    let reviews = reviews_of(&client, repo, sign_in, number).await;
    let you = match sign_in {
        Some(sign_in) => request(
            &client,
            reqwest::Method::GET,
            &format!("{}/user", repo.root()),
            Some(sign_in),
        )
        .send()
        .await
        .map_err(|e| unreachable(repo, &e))?
        .json::<RawUser>()
        .await
        .ok()
        .map(|user| user.login),
        None => None,
    };
    let settings: RawMergeSettings = get_json(&client, repo, &repo.api(), sign_in)
        .await
        .unwrap_or_default();
    Ok(Conversation {
        comments: conversation_comments(comments, reviews),
        you,
        merge_methods: merge_methods(&settings),
        can_request_changes: true,
        tasks: Vec::new(),
    })
}

/// Comment on pull request `number`.
pub(crate) async fn comment(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    body: &str,
) -> Result<String> {
    send(
        repo,
        sign_in,
        reqwest::Method::POST,
        &format!("{}/issues/{number}/comments", repo.api()),
        json!({ "body": body }),
        "comment on it",
    )
    .await?;
    Ok("Commented".to_owned())
}

/// Review pull request `number`: approve it, ask for changes, or comment.
pub(crate) async fn review(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    verdict: ReviewVerdict,
    body: &str,
) -> Result<String> {
    let (event, done) = match verdict {
        ReviewVerdict::Approve => ("APPROVED", format!("Approved #{number}")),
        ReviewVerdict::RequestChanges => {
            ("REQUEST_CHANGES", format!("Asked for changes to #{number}"))
        }
        ReviewVerdict::Comment => ("COMMENT", "Commented".to_owned()),
    };
    send(
        repo,
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pulls/{number}/reviews", repo.api()),
        json!({ "event": event, "body": body }),
        "review it",
    )
    .await?;
    Ok(done)
}

/// What to send to merge a pull request.
fn merge_payload(options: &MergeRequestOptions) -> Value {
    let mut payload = json!({
        "Do": match options.method {
            MergeMethod::Merge => "merge",
            MergeMethod::Squash => "squash",
            MergeMethod::Rebase => "rebase",
            // Turned away before: only Bitbucket has them.
            MergeMethod::FastForward | MergeMethod::SquashFastForward | MergeMethod::RebaseMerge => {
                "merge"
            }
        },
        "delete_branch_after_merge": options.delete_branch,
    });
    if !options.title.trim().is_empty() && options.method != MergeMethod::Rebase {
        payload["MergeTitleField"] = json!(options.title.trim());
        payload["MergeMessageField"] = json!(options.message.trim());
    }
    payload
}

/// Merge pull request `number`, and delete its branch if asked.
pub(crate) async fn merge(
    repo: &Repo,
    sign_in: &Credential,
    number: u64,
    options: &MergeRequestOptions,
) -> Result<String> {
    send(
        repo,
        sign_in,
        reqwest::Method::POST,
        &format!("{}/pulls/{number}/merge", repo.api()),
        merge_payload(options),
        "merge it",
    )
    .await?;
    Ok(format!(
        "Merged #{number}{}",
        if options.delete_branch {
            " and deleted its branch"
        } else {
            ""
        }
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reviews(json: Value) -> Vec<RawReview> {
        serde_json::from_value(json).unwrap_or_else(|e| panic!("{e}"))
    }

    #[test]
    fn marks_drafts_by_their_title() {
        assert_eq!(draft_title("Add tags"), "WIP: Add tags");
        assert_eq!(draft_title("WIP: Add tags"), "WIP: Add tags");
        assert_eq!(draft_title("[WIP] Add tags"), "[WIP] Add tags");
    }

    #[test]
    fn asks_people_and_teams_for_reviews() {
        let (people, teams) = reviewers(&[
            "@maya".into(),
            "theo".into(),
            "@studio/art".into(),
            "@not a name".into(),
            "@a/b/c".into(),
        ]);
        assert_eq!(people, ["maya", "theo"]);
        assert_eq!(teams, ["art"]);
    }

    #[test]
    fn keeps_each_reviewers_latest_say() {
        let raw = reviews(json!([
            { "id": 1, "user": { "login": "lena" }, "state": "REQUEST_CHANGES", "submitted_at": "2026-12-01T10:00:00Z" },
            { "id": 2, "user": { "login": "lena" }, "state": "COMMENT", "body": "Better.", "submitted_at": "2026-12-02T10:00:00Z" },
            { "id": 3, "user": { "login": "sam" }, "state": "APPROVED", "submitted_at": "2026-12-02T11:00:00Z" },
            { "id": 4, "user": { "login": "lena" }, "state": "APPROVED", "submitted_at": "2026-12-03T10:00:00Z" },
            { "id": 5, "user": { "login": "rosa" }, "state": "APPROVED", "dismissed": true },
            { "id": 6, "user": { "login": "diego" }, "state": "PENDING" },
            { "id": 7, "user": { "login": "sam" }, "state": "REQUEST_REVIEW" }
        ]));
        let found: Vec<(String, ReviewState)> =
            latest_reviews(&raw, vec!["sam".into(), "theo".into()])
                .into_iter()
                .map(|review| (review.author, review.state))
                .collect();
        assert_eq!(
            found,
            [
                ("lena".into(), ReviewState::Approved),
                // Asked again after approving: waiting on them again.
                ("sam".into(), ReviewState::Requested),
                ("theo".into(), ReviewState::Requested),
            ]
        );
    }

    #[test]
    fn says_whether_it_can_be_merged() {
        assert_eq!(mergeable(RequestState::Open, true), Some(Mergeable::Ready));
        assert_eq!(
            mergeable(RequestState::Open, false),
            Some(Mergeable::Conflicts)
        );
        assert_eq!(mergeable(RequestState::Draft, true), None);
        assert_eq!(mergeable(RequestState::Merged, false), None);
    }

    #[test]
    fn offers_the_ways_the_repository_merges() {
        let settings: RawMergeSettings = serde_json::from_value(json!({
            "allow_merge_commits": true, "allow_squash_merge": true, "allow_rebase": false,
            "default_merge_style": "squash"
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            merge_methods(&settings),
            [MergeMethod::Squash, MergeMethod::Merge]
        );
        let every = [MergeMethod::Merge, MergeMethod::Squash, MergeMethod::Rebase];
        assert_eq!(merge_methods(&RawMergeSettings::default()), every);
        let unsaid: RawMergeSettings =
            serde_json::from_value(json!({})).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(merge_methods(&unsaid), every);
    }

    #[test]
    fn puts_reviews_that_say_something_in_the_conversation() {
        let comments: Vec<RawComment> = serde_json::from_value(json!([
            { "id": 10, "user": { "login": "theo" }, "body": "Looks close.", "created_at": "2026-12-02T09:00:00Z" }
        ]))
        .unwrap_or_else(|e| panic!("{e}"));
        let raw = reviews(json!([
            { "id": 1, "user": { "login": "lena" }, "state": "APPROVED", "body": "", "submitted_at": "2026-12-03T10:00:00Z" },
            { "id": 2, "user": { "login": "sam" }, "state": "COMMENT", "body": "", "submitted_at": "2026-12-01T10:00:00Z" },
            { "id": 3, "user": { "login": "sam" }, "state": "REQUEST_CHANGES", "body": "Rename it.", "submitted_at": "2026-12-01T11:00:00Z" },
            { "id": 4, "user": { "login": "rosa" }, "state": "REQUEST_REVIEW" }
        ]));
        let found: Vec<(String, Option<ReviewState>)> = conversation_comments(comments, raw)
            .into_iter()
            .map(|comment| (comment.id, comment.review))
            .collect();
        assert_eq!(
            found,
            [
                ("review-3".into(), Some(ReviewState::ChangesRequested)),
                ("10".into(), None),
                ("review-1".into(), Some(ReviewState::Approved)),
            ]
        );
    }

    #[test]
    fn merges_as_asked() {
        let options = |method| MergeRequestOptions {
            method,
            title: "Add tags (#12)".into(),
            message: "Tags in the sidebar.".into(),
            delete_branch: true,
        };
        let merge = merge_payload(&options(MergeMethod::Squash));
        assert_eq!(merge["Do"], "squash");
        assert_eq!(merge["MergeTitleField"], "Add tags (#12)");
        assert_eq!(merge["delete_branch_after_merge"], true);
        // Rebasing makes no commit of its own to name.
        let rebase = merge_payload(&options(MergeMethod::Rebase));
        assert_eq!(rebase["Do"], "rebase");
        assert!(rebase.get("MergeTitleField").is_none());
    }
}
