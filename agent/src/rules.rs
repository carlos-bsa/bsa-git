//! Which changes matter, the same rules as the app's own watcher (src-tauri/src/watch.rs):
//! files git ignores don't count, and inside .git only the index, HEAD, refs and the merge
//! or rebase state do.

use std::path::Path;

use ignore::gitignore::{Gitignore, GitignoreBuilder};

/// Whether a change at `path` (absolute, inside `workdir`) can change what the app shows.
pub fn matters(path: &Path, workdir: &Path, ignored: &Gitignore) -> bool {
    let Ok(relative) = path.strip_prefix(workdir) else {
        return false;
    };
    let mut parts = relative.components();
    if parts
        .next()
        .is_some_and(|first| first.as_os_str() == ".git")
    {
        let rest: Vec<String> = parts
            .map(|part| part.as_os_str().to_string_lossy().into_owned())
            .collect();
        let name = rest.last().map(String::as_str).unwrap_or("");
        return !rest.is_empty()
            && rest[0] != "objects"
            && rest[0] != "logs"
            && rest[0] != "lfs"
            && !name.ends_with(".lock");
    }
    !ignored
        .matched_path_or_any_parents(relative, path.is_dir())
        .is_ignore()
}

/// What .gitignore (at the top) and .git/info/exclude ignore.
pub fn ignore_rules(workdir: &Path) -> Gitignore {
    let mut builder = GitignoreBuilder::new(workdir);
    builder.add(workdir.join(".gitignore"));
    builder.add(workdir.join(".git").join("info").join("exclude"));
    builder.build().unwrap_or_else(|_| Gitignore::empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn leaves_out_ignored_files_and_git_internals() {
        let root = std::env::temp_dir().join(format!("forgegit-agent-rules-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join(".git").join("info")).unwrap();
        std::fs::write(root.join(".gitignore"), "wp-content/uploads/\n*.log\n").unwrap();
        let rules = ignore_rules(&root);
        assert!(matters(&root.join("wp-content/themes/anvil/style.css"), &root, &rules));
        assert!(!matters(&root.join("wp-content/uploads/2026/12/a.jpg"), &root, &rules));
        assert!(!matters(&root.join("debug.log"), &root, &rules));
        assert!(matters(&root.join(".git/index"), &root, &rules));
        assert!(matters(&root.join(".git/refs/heads/main"), &root, &rules));
        assert!(!matters(&root.join(".git/objects/ab/cdef"), &root, &rules));
        assert!(!matters(&root.join(".git/index.lock"), &root, &rules));
        assert!(!matters(Path::new("/elsewhere/file"), &root, &rules));
        let _ = std::fs::remove_dir_all(&root);
    }
}
