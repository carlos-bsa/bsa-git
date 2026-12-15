//! The agent inside WSL (agent/ at the top of the repository): ForgeGIT's helper for
//! repositories opened from Windows as `\\wsl.localhost\<distro>\…`.
//!
//! Windows gets no change notifications through \\wsl.localhost, so the app's own watcher
//! (watch.rs) sees nothing there, and every git command there starts wsl.exe again. The
//! agent runs inside the distribution, where inotify works and git is close: started once
//! per distribution with `wsl.exe --exec`, and spoken to over its stdin and stdout, one JSON
//! line at a time (agent/src/protocol.rs). It stops when the app does, as its stdin closes.
//!
//! The agent ships with the app (a resource, `forgegit-agent`) and is copied into the
//! distribution (`~/.local/share/forgegit/forgegit-agent`) when it's missing or different.
//! For development, `FORGEGIT_AGENT` can name an agent inside the distribution to use as is.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, LazyLock, Mutex, OnceLock};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;
use serde_json::{Value, json};

use crate::git::wsl::Location;

/// The protocol this app speaks (agent/src/protocol.rs).
const PROTOCOL: u64 = 1;
/// How long starting the agent may take (starting WSL itself can take a while).
const START: Duration = Duration::from_secs(30);
/// How long a quick request (watch, unwatch) may take.
const QUICK: Duration = Duration::from_secs(10);

/// The agent that ships with the app, set as it starts.
static BUNDLED: OnceLock<PathBuf> = OnceLock::new();

/// Where the app's own agent is (its resources folder), set once as the app starts.
pub fn set_bundled(path: PathBuf) {
    let _ = BUNDLED.set(path);
}

/// The running agent in each distribution, by its name in lower case.
static AGENTS: LazyLock<Mutex<HashMap<String, Arc<Agent>>>> = LazyLock::new(Default::default);

type Reply = Result<Value, String>;

/// What a watched repository's watcher is told.
struct Listener {
    changed: Box<dyn Fn() + Send>,
}

pub(crate) struct Agent {
    distro: String,
    stdin: Mutex<ChildStdin>,
    child: Mutex<Child>,
    next: AtomicU64,
    pending: Mutex<HashMap<u64, Sender<Reply>>>,
    listeners: Mutex<HashMap<String, Listener>>,
    alive: AtomicBool,
}

impl Drop for Agent {
    fn drop(&mut self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
        }
    }
}

impl Agent {
    /// Send `request` (an object with "op") and wait up to `timeout` for its answer.
    fn request(&self, mut request: Value, timeout: Duration) -> Reply {
        if !self.alive.load(Ordering::SeqCst) {
            return Err(format!("ForgeGIT's helper in {} stopped.", self.distro));
        }
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        request["id"] = json!(id);
        let (send, receive) = channel();
        self.pending
            .lock()
            .map_err(|_| "The WSL helper is stuck.".to_owned())?
            .insert(id, send);
        let mut line = request.to_string();
        line.push('\n');
        {
            let mut stdin = self
                .stdin
                .lock()
                .map_err(|_| "The WSL helper is stuck.".to_owned())?;
            stdin
                .write_all(line.as_bytes())
                .and_then(|()| stdin.flush())
                .map_err(|e| format!("Can't reach ForgeGIT's helper in {}: {e}", self.distro))?;
        }
        let reply = receive.recv_timeout(timeout).map_err(|_| {
            format!(
                "ForgeGIT's helper in {} didn't answer in time.",
                self.distro
            )
        });
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(&id);
        }
        reply?
    }

    /// Send `request` without waiting for its answer.
    fn tell(&self, request: Value) {
        let id = self.next.fetch_add(1, Ordering::SeqCst);
        let mut request = request;
        request["id"] = json!(id);
        if let Ok(mut stdin) = self.stdin.lock() {
            let _ = writeln!(stdin, "{request}").and_then(|()| stdin.flush());
        }
    }

    /// One line the agent wrote: an answer, or an event.
    fn heard(&self, line: &str) {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return;
        };
        if let Some(id) = message.get("id").and_then(Value::as_u64) {
            let reply = if message.get("ok").and_then(Value::as_bool) == Some(true) {
                Ok(message.get("result").cloned().unwrap_or(Value::Null))
            } else {
                Err(message
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("ForgeGIT's WSL helper failed.")
                    .to_owned())
            };
            if let Some(waiting) = self.pending.lock().ok().and_then(|mut p| p.remove(&id)) {
                let _ = waiting.send(reply);
            }
            return;
        }
        let root = message.get("root").and_then(Value::as_str).unwrap_or("");
        match message.get("event").and_then(Value::as_str) {
            Some("changed") => {
                if let Some(listener) = self
                    .listeners
                    .lock()
                    .ok()
                    .as_ref()
                    .and_then(|l| l.get(root))
                {
                    (listener.changed)();
                }
            }
            Some("watch_failed") => {
                let error = message.get("error").and_then(Value::as_str).unwrap_or("");
                crate::problems::note(&format!("WSL watcher for {root} stopped: {error}"));
                if let Ok(mut listeners) = self.listeners.lock() {
                    listeners.remove(root);
                }
            }
            _ => {}
        }
    }

    /// The agent stopped: nothing waits for it any more, and the next use starts another.
    fn stopped(&self) {
        self.alive.store(false, Ordering::SeqCst);
        if let Ok(mut pending) = self.pending.lock() {
            for (_, waiting) in pending.drain() {
                let _ = waiting.send(Err(format!(
                    "ForgeGIT's helper in {} stopped.",
                    self.distro
                )));
            }
        }
        // Whatever it watched shows its changes once more, then on focus.
        if let Ok(mut listeners) = self.listeners.lock() {
            for (_, listener) in listeners.drain() {
                (listener.changed)();
            }
        }
        if let Ok(mut agents) = AGENTS.lock() {
            let key = self.distro.to_ascii_lowercase();
            if agents
                .get(&key)
                .is_some_and(|a| !a.alive.load(Ordering::SeqCst))
            {
                agents.remove(&key);
            }
        }
    }
}

/// wsl.exe, without a console window: it's a console program, so Windows would otherwise
/// open one for it, which stays open (and blank) as long as the agent runs.
fn wsl() -> std::process::Command {
    #[allow(unused_mut)]
    let mut command = crate::host::program("wsl.exe");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// The agent in `distro`, started (and installed) if it isn't running.
pub(crate) fn agent(distro: &str) -> Result<Arc<Agent>, String> {
    let key = distro.to_ascii_lowercase();
    let mut agents = AGENTS
        .lock()
        .map_err(|_| "The WSL helper is stuck.".to_owned())?;
    if let Some(agent) = agents.get(&key).filter(|a| a.alive.load(Ordering::SeqCst)) {
        return Ok(agent.clone());
    }
    let agent = start(distro)?;
    agents.insert(key, agent.clone());
    Ok(agent)
}

fn start(distro: &str) -> Result<Arc<Agent>, String> {
    let program = match std::env::var("FORGEGIT_AGENT") {
        Ok(path) if !path.is_empty() => path,
        _ => install(distro)?,
    };
    let mut child = wsl()
        .args(["--distribution", distro, "--exec", &program, "serve"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Can't start ForgeGIT's helper in {distro}: {e}"))?;
    let (Some(stdin), Some(stdout), Some(stderr)) =
        (child.stdin.take(), child.stdout.take(), child.stderr.take())
    else {
        let _ = child.kill();
        return Err(format!("Can't talk to ForgeGIT's helper in {distro}."));
    };
    let agent = Arc::new(Agent {
        distro: distro.to_owned(),
        stdin: Mutex::new(stdin),
        child: Mutex::new(child),
        next: AtomicU64::new(1),
        pending: Mutex::default(),
        listeners: Mutex::default(),
        alive: AtomicBool::new(true),
    });
    // The reader holds the agent weakly, so dropping the last handle stops it.
    let weak = Arc::downgrade(&agent);
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            match weak.upgrade() {
                Some(agent) => agent.heard(&line),
                None => return,
            }
        }
        if let Some(agent) = weak.upgrade() {
            agent.stopped();
        }
    });
    let name = distro.to_owned();
    std::thread::spawn(move || {
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            crate::problems::note(&format!("WSL helper ({name}): {line}"));
        }
    });
    let hello = agent.request(json!({ "op": "hello" }), START)?;
    let protocol = hello.get("protocol").and_then(Value::as_u64).unwrap_or(0);
    if protocol != PROTOCOL {
        return Err(format!(
            "ForgeGIT's helper in {distro} speaks protocol {protocol}, this app {PROTOCOL}: restart ForgeGIT to update it."
        ));
    }
    Ok(agent)
}

/// Copy the app's agent into the distribution when it isn't there or is different, and
/// say where it is there.
fn install(distro: &str) -> Result<String, String> {
    let bundled = BUNDLED
        .get()
        .filter(|path| path.is_file())
        .ok_or_else(|| "ForgeGIT's WSL helper isn't installed with the app.".to_owned())?;
    let source = linux_path_of(distro, bundled)?;
    let output = wsl()
        .args([
            "--distribution",
            distro,
            "--exec",
            "sh",
            "-c",
            INSTALL,
            "sh",
            &source,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Can't install ForgeGIT's helper in {distro}: {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "Can't install ForgeGIT's helper in {distro}: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    let path = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    if path.starts_with('/') {
        Ok(path)
    } else {
        Err(format!("Can't install ForgeGIT's helper in {distro}."))
    }
}

/// Copies $1 (the app's agent, through /mnt/c) to the distribution unless it's the same,
/// and prints where it is. Run with no shell between it and wsl.exe, so `$` stays as it is.
const INSTALL: &str = r#"set -e
dest="${XDG_DATA_HOME:-$HOME/.local/share}/forgegit"
bin="$dest/forgegit-agent"
if ! cmp -s "$1" "$bin" 2>/dev/null; then
  mkdir -p "$dest"
  cp "$1" "$bin.new"
  chmod 755 "$bin.new"
  mv -f "$bin.new" "$bin"
fi
printf '%s\n' "$bin""#;

/// `path` (on a Windows drive) as `distro` sees it.
fn linux_path_of(distro: &str, path: &Path) -> Result<String, String> {
    crate::git::wsl::distro(distro)
        .and_then(|d| d.linux_path(path))
        .ok_or_else(|| {
            format!(
                "{distro} can't reach {}: is git installed there?",
                path.display()
            )
        })
}

/// Watching a repository inside WSL; dropping it stops.
pub(crate) struct WatchHandle {
    agent: Arc<Agent>,
    root: String,
}

impl Drop for WatchHandle {
    fn drop(&mut self) {
        if let Ok(mut listeners) = self.agent.listeners.lock() {
            listeners.remove(&self.root);
        }
        self.agent
            .tell(json!({ "op": "unwatch", "root": self.root }));
    }
}

/// Watch the repository at `location`, calling `changed` after each burst of changes.
pub(crate) fn watch(
    location: &Location,
    changed: impl Fn() + Send + 'static,
) -> Result<WatchHandle, String> {
    let agent = agent(&location.distro)?;
    agent
        .listeners
        .lock()
        .map_err(|_| "The WSL helper is stuck.".to_owned())?
        .insert(
            location.path.clone(),
            Listener {
                changed: Box::new(changed),
            },
        );
    if let Err(error) = agent.request(json!({ "op": "watch", "root": location.path }), QUICK) {
        if let Ok(mut listeners) = agent.listeners.lock() {
            listeners.remove(&location.path);
        }
        return Err(error);
    }
    Ok(WatchHandle {
        agent,
        root: location.path.clone(),
    })
}

/// What git printed, run by the agent.
#[allow(dead_code)] // Phase 2: git commands for WSL repositories go through the agent.
pub(crate) struct GitRun {
    pub(crate) code: i32,
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: Vec<u8>,
}

/// Run git in `cwd` (a Linux path) in `distro`, through its agent, without starting wsl.exe.
#[allow(dead_code)] // Phase 2.
pub(crate) fn git(
    distro: &str,
    cwd: &str,
    args: &[&str],
    env: &[(&str, &str)],
    stdin: Option<&[u8]>,
    timeout: Duration,
) -> Result<GitRun, String> {
    let agent = agent(distro)?;
    let reply = agent.request(
        json!({
            "op": "git",
            "cwd": cwd,
            "args": args,
            "env": env,
            "stdin": stdin.map(|bytes| B64.encode(bytes)),
        }),
        timeout,
    )?;
    let bytes = |name: &str| {
        reply
            .get(name)
            .and_then(Value::as_str)
            .and_then(|text| B64.decode(text).ok())
            .unwrap_or_default()
    };
    Ok(GitRun {
        code: reply.get("code").and_then(Value::as_i64).unwrap_or(-1) as i32,
        stdout: bytes("stdout"),
        stderr: bytes("stderr"),
    })
}
