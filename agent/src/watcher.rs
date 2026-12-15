//! Watching repositories with inotify, where it works: inside the distribution. Windows
//! can't see these changes through \\wsl.localhost, which is why the agent exists.
//!
//! inotify needs one watch per folder, so ignored folders (node_modules, vendor,
//! wp-content/uploads when it's ignored) aren't watched. Changes come in bursts (a build,
//! a checkout, `composer install`), so they're gathered for a moment and reported once.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;

use ignore::gitignore::Gitignore;
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::protocol::Event as Out;
use crate::rules::{ignore_rules, matters};
use crate::output::Output;

/// How long changes have to stop before they're reported.
const QUIET: Duration = Duration::from_millis(300);
/// Folders watched at most per repository.
const MAX_FOLDERS: usize = 50_000;

type Shared = Arc<Mutex<RecommendedWatcher>>;

/// The repositories being watched, by working tree.
#[derive(Default)]
pub struct Watchers(Mutex<HashMap<PathBuf, Shared>>);

impl Watchers {
    /// Start watching `root`. Watching it again is fine (nothing changes).
    pub fn watch(&self, root: &str, out: Output) -> Result<(), String> {
        let root = Path::new(root)
            .canonicalize()
            .map_err(|e| format!("Can't watch {root}: {e}"))?;
        let mut all = self.0.lock().map_err(|_| "The watcher is stuck.".to_owned())?;
        if all.contains_key(&root) {
            return Ok(());
        }
        let watcher = start(&root, out)?;
        all.insert(root, watcher);
        Ok(())
    }

    /// Stop watching `root`.
    pub fn unwatch(&self, root: &str) {
        let root = Path::new(root)
            .canonicalize()
            .unwrap_or_else(|_| PathBuf::from(root));
        if let Ok(mut all) = self.0.lock() {
            all.remove(&root);
        }
    }
}

fn start(root: &Path, out: Output) -> Result<Shared, String> {
    let ignored = Arc::new(ignore_rules(root));
    let (send, receive) = channel::<Event>();
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if let Ok(event) = event {
            let _ = send.send(event);
        }
    })
    .map_err(|e| format!("Can't watch for changes: {e}"))?;

    let mut folders = Vec::new();
    for entry in ignore::WalkBuilder::new(root)
        .hidden(false)
        .filter_entry(|entry| entry.file_name() != ".git")
        .build()
        .flatten()
    {
        if entry.file_type().is_some_and(|kind| kind.is_dir()) {
            folders.push(entry.into_path());
            if folders.len() > MAX_FOLDERS {
                return Err(format!(
                    "{} has more than {MAX_FOLDERS} folders git doesn't ignore: changes show when you come back to the window.",
                    root.display()
                ));
            }
        }
    }
    for folder in &folders {
        watcher
            .watch(folder, RecursiveMode::NonRecursive)
            .map_err(|e| limit_hint(format!("Can't watch {}: {e}", folder.display())))?;
    }
    let git_dir = root.join(".git");
    if git_dir.is_dir() {
        let _ = watcher.watch(&git_dir, RecursiveMode::NonRecursive);
        let _ = watcher.watch(&git_dir.join("refs"), RecursiveMode::Recursive);
    }

    let watcher = Arc::new(Mutex::new(watcher));
    let weak: Weak<Mutex<RecommendedWatcher>> = Arc::downgrade(&watcher);
    let root = root.to_path_buf();
    std::thread::spawn(move || {
        let name = root.to_string_lossy().into_owned();
        loop {
            let Ok(first) = receive.recv() else { return };
            if weak.strong_count() == 0 {
                return;
            }
            watch_new_folders(&weak, &first, &root, &ignored);
            let mut relevant = relevant(&first, &root, &ignored);
            loop {
                match receive.recv_timeout(QUIET) {
                    Ok(event) => {
                        watch_new_folders(&weak, &event, &root, &ignored);
                        relevant |= self::relevant(&event, &root, &ignored);
                    }
                    Err(RecvTimeoutError::Timeout) => break,
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
            if relevant && weak.strong_count() > 0 {
                out.event(&Out::Changed { root: &name });
            }
            if !root.is_dir() {
                out.event(&Out::WatchFailed {
                    root: &name,
                    error: "The folder isn't there any more.".into(),
                });
                return;
            }
        }
    });
    Ok(watcher)
}

fn relevant(event: &Event, root: &Path, ignored: &Gitignore) -> bool {
    !matches!(event.kind, EventKind::Access(_))
        && event.paths.iter().any(|path| matters(path, root, ignored))
}

/// A folder created after watching started gets a watch of its own, and so do the folders
/// made inside it at the same time (`mkdir -p`, `git checkout`), which send no events.
fn watch_new_folders(watcher: &Weak<Mutex<RecommendedWatcher>>, event: &Event, root: &Path, ignored: &Gitignore) {
    if !matches!(event.kind, EventKind::Create(_)) {
        return;
    }
    let Some(watcher) = watcher.upgrade() else { return };
    for path in &event.paths {
        if !path.is_dir() || !matters(path, root, ignored) || path.starts_with(root.join(".git")) {
            continue;
        }
        let Ok(mut watcher) = watcher.lock() else { return };
        for entry in ignore::WalkBuilder::new(path).hidden(false).build().flatten() {
            if entry.file_type().is_some_and(|kind| kind.is_dir()) {
                let _ = watcher.watch(entry.path(), RecursiveMode::NonRecursive);
            }
        }
    }
}

/// inotify's watch limit is the usual reason watching fails: say how to raise it.
fn limit_hint(message: String) -> String {
    if message.contains("No space left") || message.contains("os error 28") || message.contains("MaxFilesWatch") {
        format!(
            "{message}. The distribution's inotify watch limit is reached: raise it with \
             `echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-forgegit.conf && sudo sysctl --system`."
        )
    } else {
        message
    }
}
