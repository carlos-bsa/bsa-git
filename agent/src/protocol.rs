//! What ForgeGIT (on Windows) and the agent (inside WSL) say to each other: one JSON object
//! per line. The app writes requests to the agent's stdin; the agent writes responses (with
//! the request's id) and events (no id) to its stdout. Nothing else goes to stdout.
//!
//! Bump [`PROTOCOL`] when a change would break an older app or agent: the app checks it with
//! `hello` and reinstalls the agent when it doesn't match.

use serde::{Deserialize, Serialize};

/// The protocol's version.
pub const PROTOCOL: u32 = 1;

#[derive(Debug, Deserialize)]
pub struct Request {
    pub id: u64,
    #[serde(flatten)]
    pub op: Op,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    /// The agent's version and protocol.
    Hello,
    /// Start watching the repository whose working tree is `root` (a Linux path). Changes
    /// that matter are reported as `changed` events, a burst at a time.
    Watch { root: String },
    /// Stop watching `root`.
    Unwatch { root: String },
    /// Run git in `cwd` with `args`, and `stdin` (base64) as its input, and wait for it.
    /// Saves starting wsl.exe for every command.
    Git {
        cwd: String,
        args: Vec<String>,
        #[serde(default)]
        env: Vec<(String, String)>,
        #[serde(default)]
        stdin: Option<String>,
    },
}

#[derive(Debug, Serialize)]
pub struct Response<T: Serialize> {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Hello {
    pub agent: &'static str,
    pub version: &'static str,
    pub protocol: u32,
}

#[derive(Debug, Serialize)]
pub struct GitOutput {
    /// git's exit code (-1 when a signal stopped it).
    pub code: i32,
    /// stdout and stderr, base64, as git can print bytes that aren't UTF-8 (file contents).
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum Event<'a> {
    /// Something that can change what the app shows changed in `root`.
    Changed { root: &'a str },
    /// `root` can't be watched any more (too many folders, the folder was deleted, …):
    /// the app goes back to refreshing when its window gets the focus.
    WatchFailed { root: &'a str, error: String },
}
