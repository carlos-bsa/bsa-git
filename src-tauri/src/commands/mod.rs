//! The commands the frontend calls. Each one is a thin wrapper: it runs the work on a
//! blocking thread (reading a repository or running git can take a while), and reports
//! progress and activity as events. Each is in the command list too (`list.rs`), which the
//! app's handler, the preview and the TypeScript types are made from.

mod list;

pub use list::{APP_ONLY, camel, dispatch, handler};
#[cfg(test)]
pub(crate) use list::{signatures, visit_types};

use std::path::PathBuf;
use ts_rs::TS;

use tauri::{AppHandle, Emitter};

use crate::actions::{self, Action, Outcome};
use crate::error::{Error, Result};
use crate::{
    accounts, bitbucket, diagnostics, forgejo, forks, git, github, locks, repo, repo_account,
    updates,
};

/// How many commits to load when the frontend doesn't ask for a specific amount.
const DEFAULT_LIMIT: usize = 10_000;

/// Run `work` on a thread that may block, without holding up the async runtime.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| Error::Message(format!("The work stopped unexpectedly ({e})")))?
}

/// Load a repository's history and graph layout, and optionally its uncommitted changes.
/// With `first_parent`, only the checked-out branch's own history is loaded. `hidden`
/// refs (full names) are left out; when `solo` isn't empty, only those refs are shown.
#[tauri::command]
pub async fn open_repository(
    path: String,
    limit: Option<usize>,
    include_status: Option<bool>,
    first_parent: Option<bool>,
    hidden: Option<Vec<String>>,
    solo: Option<Vec<String>>,
    paths: Option<Vec<String>>,
) -> Result<repo::RepoSnapshot> {
    let options = repo::LoadOptions {
        limit: limit.unwrap_or(DEFAULT_LIMIT),
        include_status: include_status.unwrap_or(true),
        first_parent: first_parent.unwrap_or(false),
        hidden: hidden.unwrap_or_default(),
        solo: solo.unwrap_or_default(),
        paths: paths.unwrap_or_default(),
    };
    blocking(move || repo::load_with(&PathBuf::from(path), options)).await
}

/// The full message and changed files of one commit.
#[tauri::command]
pub async fn commit_details(path: String, id: String) -> Result<repo::CommitDetails> {
    blocking(move || repo::details(&PathBuf::from(path), &id)).await
}

/// Watch the open repository for changes made outside the app, emitting `repo-changed`
/// (with its path) after each burst of them. Replaces the repository watched before.
#[tauri::command]
pub async fn watch_repository(
    app: AppHandle,
    state: tauri::State<'_, crate::watch::Watching>,
    path: String,
) -> Result<()> {
    let workdir = PathBuf::from(&path);
    // What's open, for Claude through ForgeGIT's MCP server.
    crate::mcp::note_open(Some(&path));
    let emitter = app.clone();
    let watched = path.clone();
    crate::watch::watch(&state, &workdir, move || {
        let _ = emitter.emit("repo-changed", watched.clone());
    })
    // The window carries on without watching (it refreshes when it gets the focus), so say
    // why in the problems log, where it can be found.
    .inspect_err(|error| crate::problems::note(&format!("Can't watch {path} for changes: {error}")))
    .map_err(Into::into)
}

/// Stop watching (no repository is open).
#[tauri::command]
pub fn stop_watching(state: tauri::State<'_, crate::watch::Watching>) {
    crate::mcp::note_open(None);
    crate::watch::stop(&state);
}

/// The files that differ between two commits (directly, or since they split), and how
/// many commits each has that the other doesn't.
#[tauri::command]
pub async fn compare_commits(
    path: String,
    from: String,
    to: String,
    split: bool,
) -> Result<repo::Comparison> {
    blocking(move || repo::compare(&PathBuf::from(path), &from, &to, split)).await
}

/// What the Unreal actors among `files` are (their names in the editor, classes and
/// levels), at commit `at`, or in the working tree. Files not there are read at
/// `fallback` (by default, the first parent or the checked-out commit).
#[tauri::command]
pub async fn actor_names(
    path: String,
    at: Option<String>,
    fallback: Option<String>,
    files: Vec<String>,
) -> Result<std::collections::HashMap<String, crate::unreal::ActorName>> {
    blocking(move || {
        crate::unreal::actor_names(
            &PathBuf::from(path),
            at.as_deref(),
            fallback.as_deref(),
            &files,
        )
    })
    .await
}

/// An `action-progress` event: how far an action has got, and the repository it runs in
/// (none for a clone), since actions can run in several at once.
#[derive(Clone, serde::Serialize)]
struct ProgressEvent<'a> {
    path: Option<&'a str>,
    #[serde(flatten)]
    progress: &'a git::Progress,
}

/// Change the repository: commit, stash, checkout, branch, merge, fetch, pull, push, …
/// Fetches, pulls and pushes report their progress as `action-progress` events.
#[tauri::command]
pub async fn run_action(app: AppHandle, path: String, action: Action) -> Result<Outcome> {
    blocking(move || {
        actions::run_with_progress(&PathBuf::from(&path), action, &|progress| {
            let event = ProgressEvent {
                path: Some(&path),
                progress: &progress,
            };
            let _ = app.emit("action-progress", event);
        })
    })
    .await
}

/// Clone `url` into a new folder `name` inside `parent`, reporting progress as
/// `action-progress` events. Returns the new repository's folder. `options` can make the
/// clone smaller: without Git LFS files, only some folders, or only recent history.
#[tauri::command]
pub async fn clone_repository(
    app: AppHandle,
    url: String,
    parent: String,
    name: String,
    options: Option<actions::CloneOptions>,
) -> Result<String> {
    let options = options.unwrap_or_default();
    blocking(move || {
        actions::clone_repository(&url, &PathBuf::from(parent), &name, &options, &|progress| {
            let _ = app.emit("action-progress", progress);
        })
        .map(|path| path.display().to_string())
    })
    .await
}

/// Create a new repository in an existing folder.
#[tauri::command]
pub async fn init_repository(path: String) -> Result<String> {
    blocking(move || actions::init_repository(&PathBuf::from(path))).await
}

/// Local branches that could be pruned (gone from the remote, merged, or with no commits for
/// `idle_days`).
#[tauri::command]
pub async fn prune_candidates(path: String, idle_days: Option<u32>) -> Result<actions::PruneInfo> {
    blocking(move || actions::prune_candidates(&PathBuf::from(path), idle_days)).await
}

/// Where branches were before ForgeGIT deleted, reset, rebased or force-pushed them.
#[tauri::command]
pub async fn branch_backups(path: String) -> Result<Vec<actions::Backup>> {
    blocking(move || actions::backups(&PathBuf::from(path))).await
}

/// Commits that deleting a branch would lose.
#[tauri::command]
pub async fn lost_commits(path: String, reference: String) -> Result<actions::LostCommits> {
    blocking(move || actions::lost_commits(&PathBuf::from(path), &reference)).await
}

/// What a branch whose remote branch is gone could go with instead.
#[tauri::command]
pub async fn upstream_choices(path: String, branch: String) -> Result<actions::UpstreamChoices> {
    blocking(move || actions::upstream_choices(&PathBuf::from(path), &branch)).await
}

/// The tags here that a remote (the default remote when none is given) doesn't have yet.
#[tauri::command]
pub async fn tags_to_push(path: String, remote: Option<String>) -> Result<actions::TagsToPush> {
    blocking(move || actions::tags_to_push(&PathBuf::from(path), remote)).await
}

/// The branches with commits a remote doesn't have, to choose which to push.
#[tauri::command]
pub async fn branches_to_push(
    path: String,
    remote: Option<String>,
) -> Result<actions::BranchesToPush> {
    blocking(move || actions::branches_to_push(&PathBuf::from(path), remote)).await
}

/// The branches a fetch set aside, which the remote no longer has and whose work is nowhere
/// else here: to keep them as branches, or forget them.
#[tauri::command]
pub async fn set_aside_branches(path: String) -> Result<Vec<actions::RememberedBranch>> {
    blocking(move || actions::set_aside_branches(&PathBuf::from(path))).await
}

/// Whether `branch`'s remote branch was rebased elsewhere with its commits: each of its own
/// commits, and its version there (None when it hasn't diverged, or none of them are there).
#[tauri::command]
pub async fn rebased_upstream(
    path: String,
    branch: String,
) -> Result<Option<actions::RebasedUpstream>> {
    blocking(move || actions::rebased_upstream(&PathBuf::from(path), &branch)).await
}

/// Before a remote moves to `url`: what the new address has, and which remembered branches
/// it doesn't, whose work would be lost.
#[tauri::command]
pub async fn move_check(path: String, remote: String, url: String) -> Result<actions::MoveCheck> {
    blocking(move || actions::move_check(&PathBuf::from(path), remote, url)).await
}

/// What someone else pushed to a remote branch since it was at `since`, that HEAD doesn't have.
#[tauri::command]
pub async fn unseen_commits(
    path: String,
    reference: String,
    since: Option<String>,
) -> Result<actions::UnseenCommits> {
    blocking(move || actions::unseen_commits(&PathBuf::from(path), &reference, since.as_deref()))
        .await
}

/// The files locked with Git LFS, and who locked them.
#[tauri::command]
pub async fn lfs_locks(path: String) -> Result<locks::Locks> {
    blocking(move || locks::locks(&PathBuf::from(path))).await
}

/// The commits that changed a file or folder.
#[tauri::command]
pub async fn file_history(path: String, file: String) -> Result<actions::FileHistory> {
    blocking(move || actions::file_history(&PathBuf::from(path), &file)).await
}

/// Which changed files are big and not in Git LFS, and which are lockable.
#[tauri::command]
pub async fn file_checks(
    path: String,
    files: Vec<String>,
    deleted: Option<Vec<String>>,
    threshold: u64,
) -> Result<actions::FileChecks> {
    let deleted = deleted.unwrap_or_default();
    blocking(move || actions::file_checks(&PathBuf::from(path), &files, &deleted, threshold)).await
}

/// Whether Git LFS works in the repository: installed, set up, files downloaded.
#[tauri::command]
pub async fn lfs_health(path: String) -> Result<Option<actions::LfsHealth>> {
    blocking(move || actions::lfs_health(&PathBuf::from(path))).await
}

/// Files you're working on (`changed`: your uncommitted changes, plus your branch's
/// commits) that other recently changed branches also changed since yours split off.
#[tauri::command]
pub async fn changed_elsewhere(
    path: String,
    changed: Vec<String>,
) -> Result<Vec<actions::Overlap>> {
    blocking(move || actions::changed_elsewhere(&PathBuf::from(path), &changed)).await
}

/// The diff and merge tools set up in git, and with `list`, the ones it finds here.
#[tauri::command]
pub async fn diff_tool_settings(
    path: Option<String>,
    list: bool,
) -> Result<actions::DiffToolSettings> {
    blocking(move || actions::diff_tool_settings(path.as_deref().map(std::path::Path::new), list))
        .await
}

/// Open diffs (or conflicts) in this tool from now on, in every repository (git's own
/// `diff.tool` or `merge.tool`).
#[tauri::command]
pub async fn set_diff_tool(
    path: Option<String>,
    merge: bool,
    tool: Option<String>,
    command: Option<String>,
) -> Result<String> {
    blocking(move || {
        actions::set_diff_tool(
            path.as_deref().map(std::path::Path::new),
            merge,
            tool,
            command,
            actions::Scope::Global,
        )
    })
    .await
}

/// Which files the repository stores with Git LFS, and which big ones it could.
#[tauri::command]
pub async fn lfs_settings(path: String) -> Result<actions::LfsSettings> {
    blocking(move || actions::lfs_settings(&PathBuf::from(path))).await
}

/// Who commits are made as in the repository, here and usually.
#[tauri::command]
pub async fn repo_identity(path: String) -> Result<actions::RepoIdentity> {
    blocking(move || actions::repo_identity(&PathBuf::from(path))).await
}

/// How the repository is set up for a game project, check by check.
#[tauri::command]
pub async fn take_snapshot(
    path: String,
    max_bytes: u64,
    keep_days: u32,
) -> Result<Option<actions::Snapshot>> {
    blocking(move || actions::take_snapshot(&PathBuf::from(path), max_bytes, keep_days)).await
}

#[tauri::command]
pub async fn local_history(path: String) -> Result<Vec<actions::Snapshot>> {
    blocking(move || actions::local_history(&PathBuf::from(path))).await
}

#[tauri::command]
pub async fn shelves(path: String, fetch: bool) -> Result<Vec<actions::Shelf>> {
    blocking(move || actions::shelves(&PathBuf::from(path), fetch)).await
}

#[tauri::command]
pub async fn project_setup(path: String) -> Result<actions::ProjectSetup> {
    blocking(move || actions::project_setup(&PathBuf::from(path))).await
}

/// The message new commits start from (git's commit.template).
#[tauri::command]
pub async fn commit_template(path: String) -> Result<actions::CommitTemplate> {
    blocking(move || actions::commit_template(&PathBuf::from(path))).await
}

/// Where a recent repository stands: its branch, ahead and behind, uncommitted changes.
#[tauri::command]
pub async fn repo_summary(path: String) -> Result<repo::RepoSummary> {
    blocking(move || Ok(repo::summary(&PathBuf::from(path)))).await
}

/// Show the app's icon for its theme: dark or light.
#[tauri::command]
pub fn set_app_icon(app: tauri::AppHandle, dark: bool) -> Result<()> {
    crate::app_icon::set(&app, dark)
}

/// The repository's remotes and their addresses (without passwords or tokens).
#[tauri::command]
pub async fn remotes(path: String) -> Result<Vec<actions::RemoteInfo>> {
    blocking(move || actions::remotes(&PathBuf::from(path))).await
}

/// What a patch file holds, and whether it applies to the files as they are.
#[tauri::command]
pub async fn patch_info(path: String, file: String) -> Result<actions::PatchInfo> {
    blocking(move || actions::patch_info(&PathBuf::from(path), &PathBuf::from(file))).await
}

/// How merging `from` into `into` (the checked-out commit, when None) would go, without
/// merging: whether it conflicts, and where.
#[tauri::command]
pub async fn merge_check(
    path: String,
    from: String,
    into: Option<String>,
) -> Result<actions::MergeCheck> {
    blocking(move || actions::merge_check(&PathBuf::from(path), &from, into.as_deref())).await
}

/// Settings files are small: anything bigger isn't one.
const MOST_SETTINGS_BYTES: u64 = 5 * 1024 * 1024;

fn settings_file(file: &str) -> Result<PathBuf> {
    let path = PathBuf::from(file);
    if !path.is_absolute()
        || path
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("json"))
    {
        return Err("Settings are saved as a .json file.".into());
    }
    Ok(path)
}

/// Save exported settings (JSON) to `file`, chosen by the user.
#[tauri::command]
pub async fn save_settings_file(file: String, text: String) -> Result<()> {
    blocking(move || {
        let path = settings_file(&file)?;
        if text.len() as u64 > MOST_SETTINGS_BYTES {
            return Err("Those settings are too big to save.".into());
        }
        std::fs::write(&path, text).map_err(|e| format!("Couldn't save {file}: {e}").into())
    })
    .await
}

/// Read settings exported from ForgeGIT (JSON) from `file`, chosen by the user.
#[tauri::command]
pub async fn read_settings_file(file: String) -> Result<String> {
    blocking(move || {
        let path = settings_file(&file)?;
        let size = std::fs::metadata(&path)
            .map_err(|e| format!("Couldn't read {file}: {e}"))?
            .len();
        if size > MOST_SETTINGS_BYTES {
            return Err("That file is too big to be ForgeGIT's settings.".into());
        }
        std::fs::read_to_string(&path).map_err(|e| format!("Couldn't read {file}: {e}").into())
    })
    .await
}

/// Export the settings (their JSON) to a git repository of your own: committed and pushed.
#[tauri::command]
pub async fn export_settings_to_repository(url: String, contents: String) -> Result<String> {
    blocking(move || crate::settings_repo::export(&url, &contents, &[])).await
}

/// The settings exported to a git repository, as JSON.
#[tauri::command]
pub async fn import_settings_from_repository(url: String) -> Result<String> {
    blocking(move || crate::settings_repo::import(&url)).await
}

/// Change an open pull (or merge) request: ready or a draft, more reviewers, auto-merge.
#[tauri::command]
pub async fn change_request(
    path: String,
    number: u64,
    change: crate::requests::RequestChange,
) -> Result<String> {
    crate::requests::change_request(&PathBuf::from(path), number, change).await
}

/// The CI state of each of `ids` (on GitHub or GitLab) that has one.
#[tauri::command]
pub async fn commit_states(
    path: String,
    ids: Vec<String>,
) -> Result<std::collections::HashMap<String, crate::github::CheckState>> {
    crate::ci::commit_states(&PathBuf::from(path), ids).await
}

/// A commit's checks (GitHub) or latest pipeline's jobs (GitLab).
#[tauri::command]
pub async fn commit_checks(path: String, id: String) -> Result<crate::ci::CommitChecks> {
    crate::ci::commit_checks(&PathBuf::from(path), id).await
}

/// A commit's CI run by run, with each run's jobs in groups and which waits for which.
#[tauri::command]
pub async fn commit_runs(path: String, id: String) -> Result<crate::ci::CommitRuns> {
    crate::ci::commit_runs(&PathBuf::from(path), id).await
}

/// Run a commit's failed checks again.
#[tauri::command]
pub async fn rerun_failed_checks(path: String, id: String) -> Result<String> {
    crate::ci::rerun_failed(&PathBuf::from(path), id).await
}

/// Why a check failed: its job's steps, and the end of the failed step's log.
#[tauri::command]
pub async fn check_log(path: String, url: String) -> Result<crate::ci_log::CheckLog> {
    crate::ci_log::check_log(&PathBuf::from(path), url).await
}

/// Run a check's job again.
#[tauri::command]
pub async fn rerun_job(path: String, url: String) -> Result<String> {
    crate::ci_log::rerun_job(&PathBuf::from(path), url).await
}

/// The editors and terminals installed here.
#[tauri::command]
pub async fn installed_apps() -> Result<Vec<crate::apps::App>> {
    blocking(|| Ok(crate::apps::installed_apps())).await
}

/// Open the repository at `path` (and `file` in it, relative to its top, for an editor) in
/// an editor or terminal.
#[tauri::command]
pub async fn open_in_app(app: String, path: String, file: Option<String>) -> Result<()> {
    blocking(move || {
        let folder = PathBuf::from(&path);
        let file = match file {
            Some(file) => {
                let relative = std::path::Path::new(&file);
                if relative.is_absolute()
                    || relative
                        .components()
                        .any(|part| matches!(part, std::path::Component::ParentDir))
                {
                    return Err(format!("{file} isn't in this repository.").into());
                }
                Some(folder.join(relative))
            }
            None => None,
        };
        crate::apps::open_in(&app, &folder, file.as_deref())
    })
    .await
}

/// Why a file is ignored: the rule that leaves it out, if one does.
#[tauri::command]
pub async fn ignore_reason(path: String, file: String) -> Result<actions::IgnoreReason> {
    blocking(move || actions::ignore_reason(&PathBuf::from(path), &file)).await
}

/// What makes the repository big: the biggest files in its history, by folder and kind.
#[tauri::command]
pub async fn repo_size(path: String) -> Result<actions::RepoSize> {
    blocking(move || actions::repo_size(&PathBuf::from(path))).await
}

/// What went into `to` since `from` (the tag before it when None).
#[tauri::command]
pub async fn release_notes(
    path: String,
    to: String,
    from: Option<String>,
) -> Result<actions::ReleaseNotes> {
    blocking(move || actions::release_notes(&PathBuf::from(path), &to, from.as_deref())).await
}

/// Publish a release for a tag on the repository's site; returns its page.
#[tauri::command]
pub async fn publish_release(
    path: String,
    tag: String,
    title: String,
    notes: String,
) -> Result<String> {
    crate::requests::publish_release(&PathBuf::from(path), tag, title, notes).await
}

/// What arrived on the remote branches you follow since you last had the repository open.
#[tauri::command]
pub async fn since_then(
    path: String,
    seen: Vec<crate::since::SeenTip>,
    paths: Vec<String>,
) -> Result<Vec<crate::since::SinceThen>> {
    blocking(move || crate::since::since_then(&PathBuf::from(path), seen, paths)).await
}

/// Local branches built on other unmerged branches, and those whose base was rewritten.
#[tauri::command]
pub async fn branch_stacks(path: String) -> Result<Vec<actions::Stacked>> {
    blocking(move || actions::branch_stacks(&PathBuf::from(path))).await
}

/// Where a branch pointed before, newest first (from its reflog).
#[tauri::command]
pub async fn branch_versions(path: String, name: String) -> Result<Vec<actions::BranchVersion>> {
    blocking(move || actions::branch_versions(&PathBuf::from(path), &name)).await
}

/// How version `new` of a branch differs from version `old`, commit by commit.
#[tauri::command]
pub async fn range_diff(
    path: String,
    old: String,
    new: String,
    base: Option<String>,
    branch: Option<String>,
) -> Result<actions::RangeDiff> {
    blocking(move || {
        actions::range_diff(
            &PathBuf::from(path),
            &old,
            &new,
            base.as_deref(),
            branch.as_deref(),
        )
    })
    .await
}

/// Who owns each of `files`, by the repository's CODEOWNERS (empty without one).
#[tauri::command]
pub async fn code_owners(
    path: String,
    files: Vec<String>,
) -> Result<Vec<crate::codeowners::FileOwners>> {
    blocking(move || {
        let path = PathBuf::from(path);
        let top = gix::discover(&path)
            .ok()
            .and_then(|repo| repo.workdir().map(PathBuf::from))
            .unwrap_or(path);
        Ok(crate::codeowners::owners_of(&top, &files))
    })
    .await
}

/// Commits as one patch, oldest first, to copy.
#[tauri::command]
pub async fn patch_text(path: String, ids: Vec<String>) -> Result<String> {
    blocking(move || actions::patch_text(&PathBuf::from(path), &ids)).await
}

/// How big the repository is, and which of git's speed-ups are on.
#[tauri::command]
pub async fn speed_settings(path: String) -> Result<actions::SpeedSettings> {
    blocking(move || actions::speed_settings(&PathBuf::from(path))).await
}

/// Which folders the repository has checked out, and which it could.
#[tauri::command]
pub async fn sparse_settings(path: String) -> Result<actions::SparseSettings> {
    blocking(move || actions::sparse_settings(&PathBuf::from(path))).await
}

/// The repository's Unity project, if it has one, and how Smart Merge is set up for it.
#[tauri::command]
pub async fn unity_setup(path: String) -> Result<actions::UnitySetup> {
    blocking(move || actions::unity_setup(&PathBuf::from(path))).await
}

/// How commits in a repository are signed, and the keys there are to sign with.
#[tauri::command]
pub async fn signing_settings(path: String) -> Result<actions::SigningSettings> {
    blocking(move || actions::signing_settings(&PathBuf::from(path))).await
}

/// The SSH keys in ~/.ssh, by their public halves.
#[tauri::command]
pub async fn ssh_keys() -> Result<Vec<actions::SshKey>> {
    blocking(|| Ok(actions::ssh_keys())).await
}

/// The keys commits could be signed with, for an identity: GPG's and the SSH ones in ~/.ssh.
#[tauri::command]
pub async fn signing_keys() -> Result<Vec<actions::SigningKey>> {
    blocking(actions::signing_keys).await
}

/// Make a new Ed25519 SSH key in ~/.ssh with ssh-keygen (never over one already there).
#[tauri::command]
pub async fn generate_ssh_key(
    name: String,
    comment: String,
    passphrase: String,
) -> Result<actions::SshKey> {
    blocking(move || actions::generate_ssh_key(&name, &comment, &passphrase)).await
}

/// Whether a host (like github.com) lets the key in, and as whom.
#[tauri::command]
pub async fn check_ssh_key(host: String, public_key: String) -> Result<actions::SshCheck> {
    blocking(move || actions::check_ssh_key(&host, &public_key)).await
}

/// The repository's submodules, and whether each is at the commit it records.
#[tauri::command]
pub async fn submodules(path: String) -> Result<Vec<actions::Submodule>> {
    blocking(move || actions::submodules(&PathBuf::from(path))).await
}

/// What changed in a file: in a commit, staged, or not staged yet.
#[tauri::command]
pub async fn file_diff(
    path: String,
    source: actions::DiffSource,
    file: String,
    old_path: Option<String>,
    ignore_whitespace: Option<bool>,
) -> Result<actions::FileDiff> {
    blocking(move || {
        actions::file_diff(
            &PathBuf::from(path),
            source,
            &file,
            old_path.as_deref(),
            ignore_whitespace.unwrap_or(false),
        )
    })
    .await
}

/// Download a commit's Git LFS files that aren't here yet, all at once, in the background:
/// looking through its files doesn't wait for each to download as it's opened.
#[tauri::command]
pub async fn prefetch_lfs(path: String, commit: String) -> Result<()> {
    blocking(move || actions::prefetch_lfs(&PathBuf::from(path), &commit)).await
}

/// The commits in every branch that changed a file whose path matches `query`, or that
/// added or removed `query` in their code.
#[tauri::command]
pub async fn search_commits(
    path: String,
    mode: actions::SearchMode,
    query: String,
) -> Result<actions::SearchResult> {
    blocking(move || actions::search_commits(&PathBuf::from(path), mode, &query)).await
}

/// Every kind of match for `query` at once (but code): commits by message and id, authors,
/// and files.
#[tauri::command]
pub async fn search_overview(path: String, query: String) -> Result<actions::SearchOverview> {
    blocking(move || actions::search_overview(&PathBuf::from(path), &query)).await
}

/// The commit `query` names (an id or its start, a branch, a tag, or a day), for Go to Commit.
#[tauri::command]
pub async fn find_commit(path: String, query: String) -> Result<Option<String>> {
    blocking(move || actions::find_commit(&PathBuf::from(path), &query)).await
}

/// What the team changed in the last `days` days: kinds of file, hotspots, lines of code.
#[tauri::command]
pub async fn team_work(path: String, days: u32) -> Result<actions::TeamWork> {
    blocking(move || actions::team_work(&PathBuf::from(path), days)).await
}

/// How many people committed, and how many commits, on any branch in the last `days` days.
#[tauri::command]
pub async fn team_pulse(path: String, days: u32) -> Result<actions::TeamPulse> {
    blocking(move || actions::team_pulse(&PathBuf::from(path), days)).await
}

/// The pull or merge requests opened or updated lately, newest first.
#[tauri::command]
pub async fn recent_requests(path: String) -> Result<Vec<crate::requests::RecentRequest>> {
    crate::requests::recent_requests(&PathBuf::from(path)).await
}

/// Who committed where in the last `days` days, on which branches.
#[tauri::command]
pub async fn team_activity(path: String, days: u32) -> Result<actions::TeamActivity> {
    blocking(move || actions::team_activity(&PathBuf::from(path), days)).await
}

/// Who changed each line of a file last: in the working tree, or at commit `at`.
#[tauri::command]
pub async fn blame_file(path: String, file: String, at: Option<String>) -> Result<actions::Blame> {
    blocking(move || actions::blame(&PathBuf::from(path), &file, at.as_deref())).await
}

/// A conflicted file as it is now, with its conflict markers, to resolve in the app.
#[tauri::command]
pub async fn conflict_text(path: String, file: String) -> Result<actions::ConflictText> {
    blocking(move || actions::conflict_text(&PathBuf::from(path), &file)).await
}

/// How much space the local copies of Git LFS files take.
#[tauri::command]
pub async fn lfs_storage(path: String) -> Result<Option<actions::LfsStorage>> {
    blocking(move || actions::lfs_storage_of(&PathBuf::from(path))).await
}

/// Forget the authors' pictures kept on this computer (profile pictures were turned off).
#[tauri::command]
pub fn forget_avatars() {
    crate::avatars::forget();
}

/// Ask again about the authors found to have no picture (after signing in).
#[tauri::command]
pub fn forget_missing_avatars() {
    crate::avatars::forget_missing();
}

/// Profile pictures of these authors, as `data:` URLs (null for those without one).
#[tauri::command]
pub async fn avatars(
    path: String,
    emails: Vec<String>,
) -> Result<std::collections::HashMap<String, Option<String>>> {
    crate::avatars::avatars(&PathBuf::from(path), emails).await
}

/// The open pull requests on the repository's GitHub remote, or merge requests on its
/// GitLab one.
#[tauri::command]
pub async fn pull_requests(path: String) -> Result<Vec<github::PullRequest>> {
    github::open_requests(&PathBuf::from(path)).await
}

/// What opening a pull request needs: the branches to merge into, and whether git has a token.
#[tauri::command]
pub async fn new_request_info(
    path: String,
    branch: String,
    local: Option<String>,
) -> Result<crate::requests::NewRequestInfo> {
    crate::requests::new_request_info(&PathBuf::from(path), branch, local).await
}

/// Open a pull request (GitHub) or merge request (GitLab).
#[tauri::command]
pub async fn create_pull_request(
    path: String,
    request: crate::requests::NewRequest,
) -> Result<github::PullRequest> {
    crate::requests::create_request(&PathBuf::from(path), request).await
}

/// A pull (or merge) request's description, reviews and checks.
#[tauri::command]
pub async fn pull_request_details(
    path: String,
    number: u64,
) -> Result<crate::requests::RequestDetails> {
    crate::requests::request_details(&PathBuf::from(path), number).await
}

/// A pull (or merge) request's conversation, and how it can be merged.
#[tauri::command]
pub async fn request_conversation(
    path: String,
    number: u64,
) -> Result<crate::reviews::Conversation> {
    crate::reviews::conversation(&PathBuf::from(path), number).await
}

/// Tick a pull request's task off, or mark it not done again (Bitbucket's).
#[tauri::command]
pub async fn set_request_task(
    path: String,
    number: u64,
    task: u64,
    done: bool,
) -> Result<crate::reviews::Task> {
    crate::reviews::set_task(&PathBuf::from(path), number, task, done).await
}

/// Comment on a request, or reply in one of its threads.
#[tauri::command]
pub async fn comment_on_request(
    path: String,
    number: u64,
    body: String,
    thread: Option<String>,
) -> Result<String> {
    crate::reviews::comment(&PathBuf::from(path), number, body, thread).await
}

/// Approve a request, ask for changes, or comment on it as a review.
#[tauri::command]
pub async fn review_request(
    path: String,
    number: u64,
    verdict: crate::reviews::ReviewVerdict,
    body: String,
) -> Result<String> {
    crate::reviews::review(&PathBuf::from(path), number, verdict, body).await
}

/// The issues `keys` mentions (like "FEAST-12", or "#12") in the repository's tracker.
#[tauri::command]
pub async fn issues(
    path: String,
    tracker: crate::issues::Tracker,
    keys: Vec<String>,
) -> Result<Vec<crate::issues::Issue>> {
    crate::issues::issues(&PathBuf::from(path), &tracker, &keys).await
}

/// The open issues assigned to you in the repository's tracker.
#[tauri::command]
pub async fn my_issues(
    path: String,
    tracker: crate::issues::Tracker,
) -> Result<Vec<crate::issues::Issue>> {
    crate::issues::my_issues(&PathBuf::from(path), &tracker).await
}

/// Whether you're signed in to the tracker.
#[tauri::command]
pub async fn tracker_status(
    path: String,
    tracker: crate::issues::Tracker,
) -> Result<crate::issues::TrackerStatus> {
    crate::issues::tracker_status(&PathBuf::from(path), &tracker).await
}

/// Sign in to Jira or Linear: the key is checked, then kept by git's credential helper.
#[tauri::command]
pub async fn tracker_sign_in(
    tracker: crate::issues::Tracker,
    user: String,
    token: String,
) -> Result<crate::issues::TrackerStatus> {
    crate::issues::tracker_sign_in(&tracker, &user, &token).await
}

/// Forget Jira's or Linear's key.
#[tauri::command]
pub async fn tracker_sign_out(tracker: crate::issues::Tracker) -> Result<()> {
    blocking(move || crate::issues::tracker_sign_out(&tracker)).await
}

/// Whether a key is kept for the AI that writes commit messages.
#[tauri::command]
pub async fn ai_key(setup: crate::ai::AiSetup) -> Result<crate::ai::AiKey> {
    blocking(move || crate::ai::key(&setup)).await
}

/// Check an AI provider's key, then hand it to git's credential helper.
#[tauri::command]
pub async fn ai_save_key(setup: crate::ai::AiSetup, key: String) -> Result<crate::ai::AiKey> {
    crate::ai::save_key(&setup, &key).await
}

/// Forget an AI provider's key.
#[tauri::command]
pub async fn ai_forget_key(setup: crate::ai::AiSetup) -> Result<()> {
    blocking(move || crate::ai::forget_key(&setup)).await
}

/// How ForgeGIT is connected to Claude (Settings > Claude).
#[tauri::command]
pub async fn mcp_setup() -> Result<crate::mcp::McpSetup> {
    blocking(|| Ok(crate::mcp::setup())).await
}

/// Add ForgeGIT's MCP server to Claude Desktop's config.
#[tauri::command]
pub async fn mcp_add_to_claude_desktop() -> Result<crate::mcp::McpSetup> {
    blocking(|| crate::mcp::add_to_claude_desktop().map_err(Into::into)).await
}

/// Take ForgeGIT's MCP server out of Claude Desktop's config.
#[tauri::command]
pub async fn mcp_remove_from_claude_desktop() -> Result<crate::mcp::McpSetup> {
    blocking(|| crate::mcp::remove_from_claude_desktop().map_err(Into::into)).await
}

/// An AI provider's models, from the provider.
#[tauri::command]
pub async fn ai_models(setup: crate::ai::AiSetup) -> Result<crate::ai::AiModels> {
    crate::ai::models(&setup).await
}

/// Write a commit message for the staged changes with AI.
#[tauri::command]
pub async fn write_commit_message(
    path: String,
    setup: crate::ai::AiSetup,
    style: crate::ai::MessageStyle,
    draft: String,
) -> Result<crate::ai::WrittenMessage> {
    crate::ai::write_commit_message(&PathBuf::from(path), &setup, style, &draft).await
}

/// Merge a request on its site.
#[tauri::command]
pub async fn merge_request(
    path: String,
    number: u64,
    options: crate::reviews::MergeRequestOptions,
) -> Result<String> {
    crate::reviews::merge(&PathBuf::from(path), number, options).await
}

/// Where git is and which version, or what's in the way when it isn't there.
#[tauri::command]
pub async fn git_install() -> Result<git::install::GitInstall> {
    blocking(|| Ok(git::install::installed())).await
}

/// Look for git again (after installing it, say).
#[tauri::command]
pub async fn look_for_git() -> Result<git::install::GitInstall> {
    blocking(|| Ok(git::install::look_again())).await
}

/// Open Apple's installer for the Command Line Tools, which bring git (macOS).
#[tauri::command]
pub async fn install_command_line_tools() -> Result<()> {
    blocking(git::install::install_command_line_tools).await
}

/// Who's signed in to GitHub as `login` (or, without one, as the account git uses when
/// nothing else says), going by the token git keeps, and how one can sign in.
#[tauri::command]
pub async fn github_status(login: Option<String>) -> Result<github::account::GitHubStatus> {
    github::account::status(login.as_deref()).await
}

/// Sign in to GitHub with a personal access token, kept by git's credential helper.
#[tauri::command]
pub async fn github_sign_in(token: String) -> Result<github::account::Account> {
    github::account::sign_in_with_token(&token).await
}

/// Sign in to GitHub in the browser, with Git Credential Manager.
#[tauri::command]
pub async fn github_sign_in_with_browser() -> Result<github::account::Account> {
    github::account::sign_in_with_browser().await
}

/// Start signing in to GitHub with a code to approve in the browser (its device flow).
#[tauri::command]
pub async fn github_device_start() -> Result<github::oauth::DeviceSignIn> {
    github::oauth::start().await
}

/// Wait while the code is approved on GitHub, then keep the token git signs in with.
#[tauri::command]
pub async fn github_device_finish(
    sign_in: github::oauth::DeviceSignIn,
) -> Result<github::account::Account> {
    github::oauth::finish(sign_in).await
}

/// Stop waiting for a GitHub sign-in in the browser.
#[tauri::command]
pub fn github_device_cancel() {
    github::oauth::cancel();
}

/// Forget the GitHub token git keeps for `login`, leaving your other accounts.
#[tauri::command]
pub async fn github_sign_out(login: String) -> Result<()> {
    blocking(move || github::account::sign_out(&login)).await
}

/// Your repositories on GitHub, as `login` (or the account git uses when nothing else says),
/// to clone one from a list (none when you aren't signed in).
#[tauri::command]
pub async fn github_repositories(login: Option<String>) -> Result<Vec<accounts::AccountRepo>> {
    accounts::github_repositories(login.as_deref()).await
}

/// Your forks on GitHub, on the GitLab server `gitlab` and on the Forgejo servers
/// `forgejo`, by server (none on one you aren't signed in to).
#[tauri::command]
pub async fn your_forks(gitlab: String, forgejo: Vec<String>) -> Result<forks::Forks> {
    forks::forks(&gitlab, &forgejo).await
}

/// How a fork's branch compares with its original's: the original's new commits, and its own.
#[tauri::command]
pub async fn fork_status(fork: forks::Fork) -> Result<forks::ForkStatus> {
    forks::status(&fork).await
}

/// Sync a fork's branch with its original: on its server when it can, else with git.
#[tauri::command]
pub async fn sync_fork(fork: forks::Fork) -> Result<forks::ForkSync> {
    forks::sync(&fork).await
}

/// Who's signed in to a GitLab server as `user` (or, without one, as the account git uses
/// when nothing else says), going by the token git keeps, and how one can sign in.
#[tauri::command]
pub async fn gitlab_status(host: String, user: Option<String>) -> Result<accounts::GitLabStatus> {
    accounts::gitlab_status(&host, user.as_deref()).await
}

/// Sign in to a GitLab server with a personal access token, kept by git's credential helper.
#[tauri::command]
pub async fn gitlab_sign_in(host: String, token: String) -> Result<accounts::GitLabAccount> {
    accounts::gitlab_sign_in(&host, &token).await
}

/// Sign in to a GitLab server in the browser, with Git Credential Manager.
#[tauri::command]
pub async fn gitlab_sign_in_with_browser(host: String) -> Result<accounts::GitLabAccount> {
    accounts::gitlab_sign_in_with_browser(&host).await
}

/// Forget the token git keeps for a GitLab server as `user`, leaving your other accounts.
#[tauri::command]
pub async fn gitlab_sign_out(host: String, user: String) -> Result<()> {
    blocking(move || accounts::gitlab_sign_out(&host, &user)).await
}

/// Your projects on a GitLab server, as `user` (or the account git uses when nothing else
/// says), to clone one from a list (none when you aren't signed in).
#[tauri::command]
pub async fn gitlab_repositories(
    host: String,
    user: Option<String>,
) -> Result<Vec<accounts::AccountRepo>> {
    accounts::gitlab_repositories(&host, user.as_deref()).await
}

/// Who's signed in to Codeberg or another Forgejo server as `user` (or, without one, as the
/// account git uses when nothing else says), going by what git keeps for it.
#[tauri::command]
pub async fn forgejo_status(
    host: String,
    user: Option<String>,
) -> Result<forgejo::account::ForgejoStatus> {
    forgejo::account::status(&host, user.as_deref()).await
}

/// Sign in to Codeberg or another Forgejo server with an access token, kept by git's
/// credential helper.
#[tauri::command]
pub async fn forgejo_sign_in(
    host: String,
    token: String,
) -> Result<forgejo::account::ForgejoAccount> {
    forgejo::account::sign_in(&host, &token).await
}

/// Forget the sign-in git keeps for a Forgejo server as `user`, leaving your other accounts.
#[tauri::command]
pub async fn forgejo_sign_out(host: String, user: String) -> Result<()> {
    blocking(move || forgejo::account::sign_out(&host, &user)).await
}

/// Your repositories on a Forgejo server, as `user` (or the account git uses when nothing
/// else says), to clone one from a list (none when you aren't signed in).
#[tauri::command]
pub async fn forgejo_repositories(
    host: String,
    user: Option<String>,
) -> Result<Vec<accounts::AccountRepo>> {
    forgejo::account::repositories(&host, user.as_deref()).await
}

/// Who's signed in to Bitbucket as the Atlassian account `email` (or, without one, as the
/// account git uses when nothing else says), going by what git keeps for its API.
#[tauri::command]
pub async fn bitbucket_status(
    email: Option<String>,
) -> Result<bitbucket::account::BitbucketStatus> {
    bitbucket::account::status(email.as_deref()).await
}

/// Sign in to Bitbucket with an Atlassian account's email and an API token, kept by git's
/// credential helper for the API and for git.
#[tauri::command]
pub async fn bitbucket_sign_in(
    email: String,
    token: String,
) -> Result<bitbucket::account::BitbucketAccount> {
    bitbucket::account::sign_in(&email, &token).await
}

/// Sign in to Bitbucket in the browser, with ForgeGIT's OAuth consumer.
#[tauri::command]
pub async fn bitbucket_sign_in_with_browser() -> Result<bitbucket::account::BitbucketAccount> {
    bitbucket::oauth::sign_in().await
}

/// Stop waiting for a Bitbucket sign-in in the browser.
#[tauri::command]
pub fn bitbucket_browser_cancel() {
    bitbucket::oauth::cancel();
}

/// Forget the sign-ins git keeps for Bitbucket as the Atlassian account `email` (and, for
/// git, as `username`), leaving your other accounts.
#[tauri::command]
pub async fn bitbucket_sign_out(email: String, username: Option<String>) -> Result<()> {
    blocking(move || bitbucket::account::sign_out(&email, username.as_deref())).await
}

/// Your repositories on Bitbucket, in each of your workspaces, as the Atlassian account
/// `email` (or the account git uses when nothing else says), to clone one from a list (none
/// when you aren't signed in).
#[tauri::command]
pub async fn bitbucket_repositories(email: Option<String>) -> Result<Vec<accounts::AccountRepo>> {
    bitbucket::account::repositories(email.as_deref()).await
}

/// Which of your accounts the repository signs in as on its site, and where that's chosen
/// (none when its remotes aren't on a site ForgeGIT knows).
#[tauri::command]
pub async fn repo_account(path: String) -> Result<Option<repo_account::RepoAccount>> {
    blocking(move || repo_account::account(&PathBuf::from(path))).await
}

/// When the repository doesn't choose which account it signs in as, and you're signed in to
/// more than one of `accounts` on its site, choose the one that can push to it, in its
/// settings.
#[tauri::command]
pub async fn choose_repo_account(
    path: String,
    accounts: Vec<repo_account::KnownAccount>,
) -> Result<Option<repo_account::ChosenAccount>> {
    repo_account::choose(&PathBuf::from(path), &accounts).await
}

/// What each of `accounts` on the repository's site may do in it, as the site says.
#[tauri::command]
pub async fn repo_account_access(
    path: String,
    accounts: Vec<repo_account::KnownAccount>,
) -> Result<Vec<repo_account::AccountAccess>> {
    repo_account::access(&PathBuf::from(path), &accounts).await
}

/// Sign in to the repository as `account` from now on (in its settings, and in its remote's
/// address when that names an account).
#[tauri::command]
pub async fn set_repo_account(
    path: String,
    account: repo_account::KnownAccount,
) -> Result<repo_account::RepoAccount> {
    blocking(move || repo_account::set(&PathBuf::from(path), &account)).await
}

/// The repository's working trees: the main one and the linked ones.
#[tauri::command]
pub async fn worktrees(path: String) -> Result<Vec<repo::Worktree>> {
    blocking(move || repo::worktrees(&PathBuf::from(path))).await
}

/// HEAD's reflog, newest first.
#[tauri::command]
pub async fn reflog(path: String, limit: Option<usize>) -> Result<Vec<repo::ReflogEntry>> {
    blocking(move || repo::reflog(&PathBuf::from(path), limit.unwrap_or(300))).await
}

/// Where the remote branches point, and which one the checked-out branch tracks.
#[tauri::command]
pub async fn remote_state(path: String) -> Result<repo::RemoteState> {
    blocking(move || repo::remote_state(&PathBuf::from(path))).await
}

/// The commits reachable from `to` but not from `from`.
#[tauri::command]
pub async fn commits_between(path: String, from: String, to: String) -> Result<repo::NewCommits> {
    blocking(move || repo::commits_between(&PathBuf::from(path), &from, &to)).await
}

/// A newer version of ForgeGIT, if there is one (a beta too, if `beta`).
#[tauri::command]
pub async fn check_for_update(
    app: AppHandle,
    beta: Option<bool>,
) -> Result<Option<updates::UpdateInfo>> {
    updates::check(&app, beta.unwrap_or(false)).await
}

/// Download the update found by `check_for_update`, without installing it. Reports the
/// download as `update-progress` events.
#[tauri::command]
pub async fn download_update(app: AppHandle) -> Result<()> {
    updates::download(&app).await
}

/// Install the downloaded update and restart, once no git command is running. False if
/// `stop_update_restart` stopped the wait.
#[tauri::command]
pub async fn restart_to_update(app: AppHandle) -> Result<bool> {
    updates::restart(&app).await
}

/// Stop waiting to restart for an update.
#[tauri::command]
pub fn stop_update_restart() {
    updates::stop_waiting();
}

/// The licences of the software ForgeGIT is made with (THIRD_PARTY_NOTICES.txt) and
/// ForgeGIT's own (LICENSE), both installed beside the app.
#[tauri::command]
pub fn third_party_notices(app: AppHandle) -> Result<Notices> {
    use tauri::Manager;
    use tauri::path::BaseDirectory;

    let read = |name: &str| {
        app.path()
            .resolve(name, BaseDirectory::Resource)
            .ok()
            .and_then(|path| std::fs::read_to_string(path).ok())
    };
    let notices = read("THIRD_PARTY_NOTICES.txt").ok_or(
        "This copy of ForgeGIT was installed without its list of licences: it's THIRD_PARTY_NOTICES.txt in ForgeGIT's source code.",
    )?;
    Ok(Notices {
        notices,
        license: read("LICENSE"),
    })
}

/// What `third_party_notices` gives back.
#[derive(serde::Serialize, TS)]
#[ts(rename = "ThirdPartyNotices")]
pub struct Notices {
    /// THIRD_PARTY_NOTICES.txt, as tools/notices.mjs writes it (see lib/notices.ts).
    pub notices: String,
    /// ForgeGIT's own licence, when it's installed too.
    pub license: Option<String>,
}

/// Something that went wrong in the interface (an error that stopped it), kept in the
/// problems log. Returns where the log is.
#[tauri::command]
pub fn report_problem(what: String) -> Option<String> {
    // Bounded, so a runaway error can't fill the log in one go.
    let what: String = what.chars().take(4000).collect();
    crate::problems::note(&format!("interface: {what}"));
    crate::problems::log_file().map(|file| file.display().to_string())
}

/// The folders ForgeGIT was started with (Explorer's Open in ForgeGIT), once: the window
/// opens them as it starts. Those of a later start come as `open_folder::EVENT`.
#[tauri::command]
pub fn startup_folders() -> Vec<String> {
    crate::open_folder::take()
}

/// Why the window was loaded again (its web content process stopped), once, if it was.
#[tauri::command]
pub fn take_recovery_note() -> Option<String> {
    crate::problems::take_recovery()
}

/// Versions, the platform, and how the repository at `path` (if any) is set up, for
/// reporting a problem.
#[tauri::command]
pub async fn diagnostics(path: Option<String>) -> Result<diagnostics::Diagnostics> {
    blocking(move || {
        Ok(diagnostics::diagnostics(
            path.as_deref().map(std::path::Path::new),
        ))
    })
    .await
}

/// What `action` is like: how it shows while it runs, whether it can be stopped or run again
/// with changes put aside, and whether it rewrites history.
#[tauri::command]
pub fn action_info(action: Action) -> actions::ActionInfo {
    action.info()
}

/// Stop the fetch, pull or push running in the repository at `path`, or without a path,
/// everything that is running (a clone).
#[tauri::command]
pub fn cancel_action(path: Option<String>) -> bool {
    git::cancel(path.as_deref().map(std::path::Path::new))
}

/// The git commands ForgeGIT ran recently, oldest first. New ones arrive as `activity`
/// events.
#[tauri::command]
pub fn activity_log() -> Vec<git::LogEntry> {
    git::activity()
}
