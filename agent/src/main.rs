//! forgegit-agent: ForgeGIT's helper inside WSL.
//!
//! The Windows app can't see file changes in a repository inside WSL (Windows gets no
//! change notifications through \\wsl.localhost), and every git command it runs there
//! starts wsl.exe again. The agent fixes both: the app starts it once per distribution,
//!
//!     wsl.exe --distribution Ubuntu --exec ~/.local/share/forgegit/forgegit-agent serve
//!
//! and talks to it over stdin and stdout (see protocol.rs). It watches repositories with
//! inotify and runs git commands in the distribution. It stops when the app closes its
//! stdin, so it never outlives the app.

mod output;
mod protocol;
mod rules;
mod watcher;

use std::io::{BufRead, Read, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as B64;

use output::Output;
use protocol::{GitOutput, Hello, Op, PROTOCOL, Request};
use watcher::Watchers;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn main() {
    let arg = std::env::args().nth(1).unwrap_or_default();
    match arg.as_str() {
        "serve" => serve(),
        // The app compares this with the agent it ships to decide whether to reinstall.
        "--version" | "version" => println!("forgegit-agent {VERSION} protocol {PROTOCOL}"),
        _ => {
            eprintln!("forgegit-agent {VERSION}: ForgeGIT starts this itself. Usage: forgegit-agent serve | --version");
            std::process::exit(2);
        }
    }
}

fn serve() {
    let out = Output::new();
    let watchers = Arc::new(Watchers::default());
    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let request: Request = match serde_json::from_str(&line) {
            Ok(request) => request,
            Err(e) => {
                // Without an id there's no one to answer: say so on stderr, which the app logs.
                eprintln!("forgegit-agent: can't read request {line:?}: {e}");
                continue;
            }
        };
        let id = request.id;
        match request.op {
            Op::Hello => out.ok(id, Hello { agent: "forgegit-agent", version: VERSION, protocol: PROTOCOL }),
            Op::Watch { root } => match watchers.watch(&root, out.clone()) {
                Ok(()) => out.ok(id, ()),
                Err(e) => out.err(id, e),
            },
            Op::Unwatch { root } => {
                watchers.unwatch(&root);
                out.ok(id, ());
            }
            Op::Git { cwd, args, env, stdin } => {
                // git can take a while (a fetch): run it on its own thread so watching and
                // other requests carry on.
                let out = out.clone();
                std::thread::spawn(move || match git(&cwd, &args, &env, stdin.as_deref()) {
                    Ok(result) => out.ok(id, result),
                    Err(e) => out.err(id, e),
                });
            }
        }
    }
    // stdin closed: the app quit or restarted the agent.
}

fn git(cwd: &str, args: &[String], env: &[(String, String)], input: Option<&str>) -> Result<GitOutput, String> {
    let input = match input {
        Some(text) => Some(B64.decode(text).map_err(|e| format!("Bad stdin for git: {e}"))?),
        None => None,
    };
    let mut child = Command::new("git")
        .args(args)
        .current_dir(cwd)
        // Reads like `git status` don't rewrite the index, which the watcher would report
        // as a change, which would refresh, which would run `git status` again.
        .env("GIT_OPTIONAL_LOCKS", "0")
        // No prompts nobody can answer: the app asks for credentials itself.
        .env("GIT_TERMINAL_PROMPT", "0")
        // The app's own settings last, so it can turn either back on.
        .envs(env.iter().map(|(k, v)| (k, v)))
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Can't run git in {cwd}: {e}"))?;
    if let (Some(bytes), Some(mut pipe)) = (input, child.stdin.take()) {
        std::thread::spawn(move || {
            let _ = pipe.write_all(&bytes);
        });
    }
    let mut stderr = child.stderr.take().expect("piped");
    let errors = std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = stderr.read_to_end(&mut buffer);
        buffer
    });
    let mut stdout = Vec::new();
    if let Some(mut pipe) = child.stdout.take() {
        let _ = pipe.read_to_end(&mut stdout);
    }
    let status = child.wait().map_err(|e| format!("git didn't finish: {e}"))?;
    let stderr = errors.join().unwrap_or_default();
    Ok(GitOutput {
        code: status.code().unwrap_or(-1),
        stdout: B64.encode(stdout),
        stderr: B64.encode(stderr),
    })
}
