//! BSA Git's MCP server, so Claude (Claude Desktop, Claude Code) can see the repositories
//! you work on in BSA Git and open them there.
//!
//! `bsa-git --mcp` speaks the Model Context Protocol over stdin and stdout (one JSON-RPC
//! message per line) instead of opening a window. Claude Desktop starts it from its config:
//!
//! ```json
//! { "mcpServers": { "bsa-git": { "command": "C:\\Users\\you\\AppData\\Local\\BSA Git\\bsa-git.exe", "args": ["--mcp"] } } }
//! ```
//!
//! The tools read with git, the same git BSA Git runs: for a repository inside WSL, the
//! distribution's own (see `git::wsl`). A repository can be given as a Windows path, a
//! `\\wsl.localhost\<distro>\…` path, or a Linux path (`/var/www/…`, in the default
//! distribution); left out, it's the one open in BSA Git. The running app notes which one
//! that is, and the recent ones, in `mcp-context.json` (`note_open`).
//!
//! Read-only for now, apart from `open_in_bsa_git`, which only opens a repository in the
//! window: nothing here commits, pushes or changes files.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// BSA Git's app id (`identifier` in tauri.conf.json): the name of its data folder.
const IDENTIFIER: &str = "com.blacksmithagency.bsagit";
/// The protocol versions this server speaks, newest first.
const PROTOCOLS: [&str; 3] = ["2025-06-18", "2025-03-26", "2024-11-05"];
/// The most text a tool returns; longer output is cut, saying so.
const MAX_OUTPUT: usize = 60_000;
/// How many recent repositories are remembered.
const RECENT: usize = 20;

// ---------------------------------------------------------------------------------------
// What the running app shares: the open repository and the recent ones.

/// Where the running app keeps what it shares with the MCP server: its data folder, as
/// Tauri's `app_data_dir` has it.
fn context_file() -> Option<PathBuf> {
    let data = if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?)
    } else if cfg!(target_os = "macos") {
        PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))?
    };
    Some(data.join(IDENTIFIER).join("mcp-context.json"))
}

fn read_context() -> Value {
    context_file()
        .and_then(|file| std::fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_else(|| json!({ "current": null, "recent": [] }))
}

/// The window opened `path` (or closed its repository, with `None`): noted for the MCP
/// server. Called by the app, never by the server.
pub fn note_open(path: Option<&str>) {
    let Some(file) = context_file() else { return };
    let mut context = read_context();
    let mut recent: Vec<String> = context["recent"]
        .as_array()
        .map(|list| list.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect())
        .unwrap_or_default();
    if let Some(path) = path {
        recent.retain(|known| !known.eq_ignore_ascii_case(path));
        recent.insert(0, path.to_owned());
        recent.truncate(RECENT);
    }
    context["current"] = path.map_or(Value::Null, |p| Value::String(p.to_owned()));
    context["recent"] = json!(recent);
    context["updated"] = json!(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0));
    if let Some(folder) = file.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    let _ = std::fs::write(file, context.to_string());
}

// ---------------------------------------------------------------------------------------
// The server.

/// Serve MCP on stdin and stdout until stdin closes.
pub fn serve() {
    let stdin = std::io::stdin();
    let mut stdout = std::io::stdout();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let reply = match serde_json::from_str::<Value>(&line) {
            Ok(Value::Array(batch)) => {
                let replies: Vec<Value> = batch.iter().filter_map(handle).collect();
                (!replies.is_empty()).then_some(Value::Array(replies))
            }
            Ok(message) => handle(&message),
            Err(e) => Some(error(Value::Null, -32700, &format!("Parse error: {e}"))),
        };
        if let Some(reply) = reply
            && writeln!(stdout, "{reply}").and_then(|()| stdout.flush()).is_err()
        {
            break;
        }
    }
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } })
}

fn result(id: Value, result: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": id, "result": result })
}

/// One message: its reply, or nothing for a notification.
fn handle(message: &Value) -> Option<Value> {
    let id = message.get("id").cloned();
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let id = id?; // Notifications (initialized, cancelled) need no answer.
    Some(match method {
        "initialize" => {
            let asked = params["protocolVersion"].as_str().unwrap_or("");
            let version = PROTOCOLS.iter().find(|v| **v == asked).unwrap_or(&PROTOCOLS[0]);
            result(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "bsa-git", "title": "BSA Git", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "BSA Git is the git client the user works in. Without a `repository`, tools use the one open in BSA Git. Repositories inside WSL can be given as Linux paths (/var/www/...). These tools only read; open_in_bsa_git shows a repository in the window.",
                }),
            )
        }
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({ "tools": tools() })),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            match call(name, &args) {
                Ok(text) => result(id, json!({ "content": [{ "type": "text", "text": cut(text) }] })),
                Err(Unknown) => error(id, -32602, &format!("Unknown tool: {name}")),
                Err(Failed(message)) => result(
                    id,
                    json!({ "content": [{ "type": "text", "text": message }], "isError": true }),
                ),
            }
        }
        _ => error(id, -32601, &format!("Method not found: {method}")),
    })
}

fn cut(text: String) -> String {
    if text.len() <= MAX_OUTPUT {
        return text;
    }
    let mut end = MAX_OUTPUT;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!(
        "{}\n\n[Cut at {MAX_OUTPUT} of {} characters: ask for less, for example one file.]",
        &text[..end],
        text.len()
    )
}

// ---------------------------------------------------------------------------------------
// The tools.

fn tools() -> Value {
    let repository = json!({
        "type": "string",
        "description": "The repository: a Windows path, a \\\\wsl.localhost\\<distro>\\... path, or a Linux path inside WSL (/var/www/...). Leave it out for the one open in BSA Git."
    });
    let read_only = json!({ "readOnlyHint": true, "openWorldHint": false });
    json!([
        {
            "name": "current_repository",
            "title": "Repository open in BSA Git",
            "description": "The repository open in BSA Git right now, with its branch and a short status. Start here to see what the user is working on.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": read_only,
        },
        {
            "name": "recent_repositories",
            "title": "Recent repositories",
            "description": "Repositories recently open in BSA Git, newest first.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": read_only,
        },
        {
            "name": "repo_status",
            "title": "Status",
            "description": "Branch, upstream (ahead/behind) and uncommitted changes, staged and not, like `git status`.",
            "inputSchema": { "type": "object", "properties": { "repository": repository } },
            "annotations": read_only,
        },
        {
            "name": "log",
            "title": "History",
            "description": "Recent commits: hash, date, author, subject. Optionally of one branch or ref, or touching one file.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "limit": { "type": "integer", "description": "How many commits (default 30, at most 500).", "minimum": 1, "maximum": 500 },
                "ref": { "type": "string", "description": "A branch, tag or commit to list from (default: the current branch). Two refs like main..feature list what feature has that main hasn't." },
                "file": { "type": "string", "description": "Only commits touching this path (relative to the repository)." }
            } },
            "annotations": read_only,
        },
        {
            "name": "show_commit",
            "title": "Commit",
            "description": "One commit: its message, the files it changed, and its diff.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "commit": { "type": "string", "description": "A commit hash (short is fine), branch or tag." },
                "file": { "type": "string", "description": "Only this file's part of the diff." }
            }, "required": ["commit"] },
            "annotations": read_only,
        },
        {
            "name": "diff",
            "title": "Uncommitted changes",
            "description": "The diff of uncommitted changes: unstaged by default, or staged (what the next commit holds). New files git doesn't track yet are listed by name.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "staged": { "type": "boolean", "description": "The staged changes instead (what will be committed)." },
                "file": { "type": "string", "description": "Only this file." }
            } },
            "annotations": read_only,
        },
        {
            "name": "branches",
            "title": "Branches",
            "description": "Local and remote branches, each with its last commit and upstream.",
            "inputSchema": { "type": "object", "properties": { "repository": repository } },
            "annotations": read_only,
        },
        {
            "name": "open_in_bsa_git",
            "title": "Open in BSA Git",
            "description": "Open a repository in the BSA Git window (starting BSA Git if it isn't running) and bring it to the front, to show the user.",
            "inputSchema": { "type": "object", "properties": { "repository": repository } },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false },
        },
    ])
}

enum Failure {
    Unknown,
    Failed(String),
}
use Failure::{Failed, Unknown};

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Failed(message)
    }
}

impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        Failed(message.to_owned())
    }
}

fn call(name: &str, args: &Value) -> Result<String, Failure> {
    let text = |key: &str| args.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty());
    match name {
        "current_repository" => {
            let context = read_context();
            let Some(current) = context["current"].as_str() else {
                return Ok("No repository is open in BSA Git (or BSA Git isn't running). recent_repositories lists the ones open before.".into());
            };
            let path = PathBuf::from(current);
            let status = git(&path, &["status", "--short", "--branch"]).unwrap_or_default();
            Ok(format!("Open in BSA Git: {current}{}\n\n{status}", linux_note(&path)))
        }
        "recent_repositories" => {
            let context = read_context();
            let recent: Vec<String> = context["recent"]
                .as_array()
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_str)
                        .map(|path| format!("{path}{}", linux_note(Path::new(path))))
                        .collect()
                })
                .unwrap_or_default();
            Ok(if recent.is_empty() {
                "No repositories noted yet: open one in BSA Git.".into()
            } else {
                recent.join("\n")
            })
        }
        "repo_status" => {
            let path = repository(text("repository"))?;
            Ok(git(&path, &["status", "--branch", "--untracked-files=normal"])?)
        }
        "log" => {
            let path = repository(text("repository"))?;
            let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(30).clamp(1, 500).to_string();
            let mut argv = vec!["log", "--date=short", "--format=%h  %ad  %an  %s%d", "-n", &limit];
            let reference = text("ref").map(safe).transpose()?;
            if let Some(reference) = reference {
                argv.push(reference);
            }
            if let Some(file) = text("file") {
                argv.extend(["--", file]);
            }
            Ok(git(&path, &argv)?)
        }
        "show_commit" => {
            let path = repository(text("repository"))?;
            let commit = safe(text("commit").ok_or("Say which commit.")?)?;
            let mut argv = vec!["show", "--format=fuller", "--stat", "--patch", commit];
            if let Some(file) = text("file") {
                argv.extend(["--", file]);
            }
            Ok(git(&path, &argv)?)
        }
        "diff" => {
            let path = repository(text("repository"))?;
            let staged = args.get("staged").and_then(Value::as_bool).unwrap_or(false);
            let mut argv = vec!["diff"];
            if staged {
                argv.push("--cached");
            }
            if let Some(file) = text("file") {
                argv.extend(["--", file]);
            }
            let mut out = git(&path, &argv)?;
            if !staged {
                let new = git(&path, &["ls-files", "--others", "--exclude-standard", "--directory"]).unwrap_or_default();
                if !new.trim().is_empty() {
                    out.push_str("\n\nNew files git doesn't track yet:\n");
                    out.push_str(&new);
                }
            }
            Ok(if out.trim().is_empty() {
                if staged { "Nothing staged." } else { "No uncommitted changes." }.into()
            } else {
                out
            })
        }
        "branches" => {
            let path = repository(text("repository"))?;
            Ok(git(&path, &["branch", "--all", "-vv", "--sort=-committerdate"])?)
        }
        "open_in_bsa_git" => {
            let path = repository(text("repository"))?;
            let program = std::env::current_exe().map_err(|e| format!("Can't find BSA Git: {e}"))?;
            // The running BSA Git takes it (single instance), or this starts one.
            std::process::Command::new(program)
                .arg(&path)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("Can't open BSA Git: {e}"))?;
            Ok(format!("Opened {} in BSA Git.", path.display()))
        }
        _ => Err(Unknown),
    }
}

/// A ref or commit as given, refused when it would read as an option to git.
fn safe(value: &str) -> Result<&str, String> {
    if value.starts_with('-') {
        Err(format!("{value:?} isn't a commit or branch name."))
    } else {
        Ok(value)
    }
}

/// git's output for `args` in the repository at `path`: the distribution's git inside WSL.
fn git(path: &Path, args: &[&str]) -> Result<String, String> {
    let git = crate::git::Git::find(path.to_owned())
        .map_err(|e| e.to_string())?
        .in_background();
    git.run(args).map_err(|e| e.to_string())
}

/// For a repository inside WSL, its Linux path too, which Claude's own tools may use.
fn linux_note(path: &Path) -> String {
    crate::git::wsl::locate(&path.to_string_lossy())
        .map(|location| format!(" (in WSL {}: {})", location.distro, location.path))
        .unwrap_or_default()
}

/// The repository a tool works on: the one given, or the one open in BSA Git.
fn repository(given: Option<&str>) -> Result<PathBuf, String> {
    let path = match given {
        Some(given) => resolve(given)?,
        None => read_context()["current"]
            .as_str()
            .map(PathBuf::from)
            .ok_or("No repository is open in BSA Git: say which one (a path).")?,
    };
    if !path.is_dir() {
        return Err(format!("{} isn't a folder that's there.", path.display()));
    }
    Ok(path)
}

/// A path as Windows reaches it. A Linux path (`/var/www/…`) is inside WSL, in the
/// distribution of the repository open in BSA Git when that's in WSL, else the default one.
fn resolve(given: &str) -> Result<PathBuf, String> {
    if !(cfg!(windows) && given.starts_with('/')) {
        return Ok(PathBuf::from(given));
    }
    let distro = read_context()["current"]
        .as_str()
        .and_then(crate::git::wsl::locate)
        .map(|location| location.distro)
        .or_else(default_distro)
        .ok_or("Can't tell which WSL distribution that path is in: give it as \\\\wsl.localhost\\<distro>\\....")?;
    Ok(PathBuf::from(format!(
        "\\\\wsl.localhost\\{distro}{}",
        given.replace('/', "\\")
    )))
}

/// WSL's default distribution's name.
fn default_distro() -> Option<String> {
    let mut wsl = std::process::Command::new("wsl.exe");
    wsl.args(["--exec", "sh", "-c", "printf %s \"$WSL_DISTRO_NAME\""]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        wsl.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let output = wsl.output().ok()?;
    let name = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!name.is_empty()).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(message: Value) -> Value {
        handle(&message).expect("a reply")
    }

    #[test]
    fn introduces_itself_and_lists_its_tools() {
        let reply = ask(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }));
        assert_eq!(reply["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(reply["result"]["serverInfo"]["name"], "bsa-git");
        let newest = ask(json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": { "protocolVersion": "1999-01-01" } }));
        assert_eq!(newest["result"]["protocolVersion"], PROTOCOLS[0]);
        assert!(handle(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none());
        let tools = ask(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }));
        let names: Vec<&str> = tools["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["current_repository", "recent_repositories", "repo_status", "log", "show_commit", "diff", "branches", "open_in_bsa_git"]);
        let unknown = ask(json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "nope" } }));
        assert_eq!(unknown["error"]["code"], -32602);
        assert_eq!(ask(json!({ "jsonrpc": "2.0", "id": 5, "method": "nope" }))["error"]["code"], -32601);
    }

    #[test]
    fn reads_a_repository() {
        let dir = std::env::temp_dir().join(format!("bsa-git-mcp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let run = |args: &[&str]| {
            std::process::Command::new("git")
                .args(["-c", "user.name=Tess", "-c", "user.email=t@t"])
                .args(args)
                .current_dir(&dir)
                .output()
                .unwrap();
        };
        run(&["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("style.css"), "body{}\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-qm", "Add the stylesheet"]);
        std::fs::write(dir.join("style.css"), "body{color:red}\n").unwrap();
        std::fs::write(dir.join("new.php"), "<?php\n").unwrap();
        let repo = dir.to_string_lossy().into_owned();
        let tool = |name: &str, args: Value| {
            let reply = ask(json!({ "jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": { "name": name, "arguments": args } }));
            (reply["result"]["content"][0]["text"].as_str().unwrap_or("").to_owned(), reply["result"]["isError"].as_bool().unwrap_or(false))
        };
        let (status, failed) = tool("repo_status", json!({ "repository": repo }));
        assert!(!failed, "{status}");
        assert!(status.contains("style.css") && status.contains("new.php"), "{status}");
        let (log, _) = tool("log", json!({ "repository": repo, "limit": 5 }));
        assert!(log.contains("Add the stylesheet") && log.contains("Tess"), "{log}");
        let (diff, _) = tool("diff", json!({ "repository": repo }));
        assert!(diff.contains("+body{color:red}") && diff.contains("new.php"), "{diff}");
        let (shown, _) = tool("show_commit", json!({ "repository": repo, "commit": "HEAD" }));
        assert!(shown.contains("Add the stylesheet") && shown.contains("+body{}"), "{shown}");
        let (refused, failed) = tool("show_commit", json!({ "repository": repo, "commit": "--output=/tmp/x" }));
        assert!(failed && refused.contains("isn't a commit"), "{refused}");
        let (missing, failed) = tool("repo_status", json!({ "repository": "/no/such/repo" }));
        assert!(failed, "{missing}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
