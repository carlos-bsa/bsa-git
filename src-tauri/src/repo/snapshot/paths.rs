//! A file's or folder's history on its own: only the commits that changed it, each
//! joined to the nearest earlier ones that did, as git's simplified history has them.

use std::collections::HashMap;
use std::path::Path;

use gix::ObjectId;

use super::{RowKind, Walked};
use crate::error::Error;
use crate::git::Git;
use crate::repo::status::FileChange;

/// Paths are names, not patterns (a file called `*.ts` is just that file).
const LITERAL: [(&str, &str); 1] = [("GIT_LITERAL_PATHSPECS", "1")];

pub(super) struct PathHistory {
    /// Newest first, as git lists them.
    pub walked: Vec<Walked>,
    /// Each commit's parents in the simplified history: the nearest commits before it
    /// that changed the paths too.
    pub drawn: HashMap<ObjectId, Vec<ObjectId>>,
    /// More commits changed the paths than were loaded.
    pub truncated: bool,
}

/// Up to `limit` of the commits reachable from `tips` that changed `paths`.
pub(super) fn path_history(
    repo: &gix::Repository,
    location: &Path,
    tips: &[ObjectId],
    paths: &[String],
    first_parent: bool,
    limit: usize,
) -> Result<PathHistory, Error> {
    let mut history = PathHistory {
        walked: Vec::new(),
        drawn: HashMap::new(),
        truncated: false,
    };
    if tips.is_empty() {
        return Ok(history);
    }
    let git = Git::find(location.to_owned())?;
    let max = format!("--max-count={}", limit + 1);
    let tips: Vec<String> = tips.iter().map(ToString::to_string).collect();
    // `--parents` rewrites each commit's parents to the nearest ones that changed the paths.
    let mut args = vec!["log", "--parents", "--format=%H %P", &max];
    if first_parent {
        args.push("--first-parent");
    }
    args.extend(tips.iter().map(String::as_str));
    args.push("--");
    args.extend(paths.iter().map(String::as_str));
    let output = git.run_with_env(&args, &LITERAL)?;

    for line in output.lines() {
        let mut ids = line
            .split_whitespace()
            .filter_map(|id| ObjectId::from_hex(id.as_bytes()).ok());
        let Some(id) = ids.next() else { continue };
        if history.walked.len() == limit {
            history.truncated = true;
            break;
        }
        let commit = repo
            .find_commit(id)
            .map_err(|e| format!("Could not read commit {id}: {e}"))?;
        history.drawn.insert(id, ids.collect());
        history
            .walked
            .push(Walked::read(id, &commit, RowKind::Commit));
    }
    Ok(history)
}

/// The newest commit from `from` (itself included) that changed `paths`, following the
/// same parents as the simplified history.
pub(super) fn newest_change(
    location: &Path,
    from: ObjectId,
    paths: &[String],
    first_parent: bool,
) -> Option<ObjectId> {
    let git = Git::find(location.to_owned()).ok()?;
    let from = from.to_string();
    let mut args = vec!["rev-list", "--max-count=1"];
    if first_parent {
        args.push("--first-parent");
    }
    args.extend([from.as_str(), "--"]);
    args.extend(paths.iter().map(String::as_str));
    let output = git.run_with_env(&args, &LITERAL).ok()?;
    ObjectId::from_hex(output.trim().as_bytes()).ok()
}

/// Whether an uncommitted change is to one of `paths`, or to something in one (a folder).
pub(super) fn touches(change: &FileChange, paths: &[String]) -> bool {
    let inside = |file: &str| {
        paths.iter().any(|path| {
            file == path
                || file
                    .strip_prefix(path.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    };
    inside(&change.path) || change.old_path.as_deref().is_some_and(inside)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::repo::status::FileStatus;

    fn change(path: &str, old_path: Option<&str>) -> FileChange {
        FileChange {
            path: path.into(),
            old_path: old_path.map(Into::into),
            status: FileStatus::Modified,
        }
    }

    #[test]
    fn touches_the_file_or_what_is_in_the_folder() {
        let paths = vec!["src/store.ts".to_owned(), "docs".to_owned()];
        assert!(touches(&change("src/store.ts", None), &paths));
        assert!(touches(&change("docs/offline.md", None), &paths));
        assert!(touches(
            &change("lib/store.ts", Some("src/store.ts")),
            &paths
        ));
        assert!(!touches(&change("src/store.tsx", None), &paths));
        assert!(!touches(&change("docsite/index.md", None), &paths));
    }
}
