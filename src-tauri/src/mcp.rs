//! ForgeGIT's MCP server, so Claude (Claude Desktop, Claude Code) can see the repositories
//! you work on in ForgeGIT and open them there.
//!
//! `forgegit --mcp` speaks the Model Context Protocol over stdin and stdout (one JSON-RPC
//! message per line) instead of opening a window. Claude Desktop starts it from its config:
//!
//! ```json
//! { "mcpServers": { "forgegit": { "command": "C:\\Users\\you\\AppData\\Local\\ForgeGIT\\forgegit.exe", "args": ["--mcp"] } } }
//! ```
//!
//! The tools read with git, the same git ForgeGIT runs: for a repository inside WSL, the
//! distribution's own (see `git::wsl`). A repository can be given as a Windows path, a
//! `\\wsl.localhost\<distro>\…` path, or a Linux path (`/var/www/…`, in the default
//! distribution); left out, it's the one open in ForgeGIT. The running app notes which one
//! that is, and the recent ones, in `mcp-context.json` (`note_open`).
//!
//! The reading tools change nothing. The writing ones (stage, unstage, commit, create or
//! switch a branch, pull, push) each ask first, in a ForgeGIT dialog on the user's screen
//! that says exactly what will happen, and run only on Yes (`confirm`). Nothing here
//! discards changes, resets, rewrites history or force-pushes.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::{Value, json};
use ts_rs::TS;

/// ForgeGIT's app id (`identifier` in tauri.conf.json): the name of its data folder.
const IDENTIFIER: &str = "com.blacksmithagency.forgegit";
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
    Some(data_dir()?.join("mcp-context.json"))
}

/// The app's data folder, as Tauri's `app_data_dir` has it, for what's kept outside the
/// app's own process too.
pub(crate) fn data_dir() -> Option<PathBuf> {
    let data = if cfg!(windows) {
        PathBuf::from(std::env::var_os("APPDATA")?)
    } else if cfg!(target_os = "macos") {
        PathBuf::from(std::env::var_os("HOME")?).join("Library/Application Support")
    } else {
        std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| Some(PathBuf::from(std::env::var_os("HOME")?).join(".local/share")))?
    };
    Some(data.join(IDENTIFIER))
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
        .map(|list| {
            list.iter()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    if let Some(path) = path {
        recent.retain(|known| !known.eq_ignore_ascii_case(path));
        recent.insert(0, path.to_owned());
        recent.truncate(RECENT);
    }
    context["current"] = path.map_or(Value::Null, |p| Value::String(p.to_owned()));
    context["recent"] = json!(recent);
    context["updated"] = json!(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    );
    if let Some(folder) = file.parent() {
        let _ = std::fs::create_dir_all(folder);
    }
    let _ = std::fs::write(file, context.to_string());
}

// ---------------------------------------------------------------------------------------
// Connecting Claude: Settings > Claude (MCP) adds ForgeGIT to Claude Desktop's config.

/// Name ForgeGIT has in Claude's MCP config.
const SERVER_NAME: &str = "forgegit";
/// Its name in Claude's config before the app was ForgeGIT.
const OLD_SERVER_NAME: &str = "bsa-git";

/// How ForgeGIT is connected to Claude.
#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpSetup {
    /// The program Claude starts (with `--mcp`): this ForgeGIT.
    pub program: String,
    /// Claude Desktop's config files on this computer, and whether ForgeGIT is in each.
    pub configs: Vec<McpConfig>,
    /// Claude Desktop is installed (one of its config folders is there).
    pub desktop_found: bool,
    /// The command that adds ForgeGIT to Claude Code.
    pub claude_code: String,
}

#[derive(Debug, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct McpConfig {
    pub path: String,
    /// ForgeGIT is in it, starting this ForgeGIT.
    pub added: bool,
}

/// Where Claude Desktop keeps its config. On Windows, the Microsoft Store's Claude reads it
/// from its package's own folder (`%LOCALAPPDATA%\Packages\Claude_*\LocalCache\Roaming\Claude`),
/// the installer's from `%APPDATA%\Claude`: both, where they're there (as SiteMan does).
fn desktop_config_files() -> Vec<PathBuf> {
    let mut files = Vec::new();
    let name = "claude_desktop_config.json";
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA")
            && let Ok(packages) = std::fs::read_dir(PathBuf::from(local).join("Packages"))
        {
            for package in packages.flatten() {
                if package.file_name().to_string_lossy().starts_with("Claude_") {
                    files.push(
                        package
                            .path()
                            .join("LocalCache")
                            .join("Roaming")
                            .join("Claude")
                            .join(name),
                    );
                }
            }
        }
        if let Some(roaming) = std::env::var_os("APPDATA") {
            files.push(PathBuf::from(roaming).join("Claude").join(name));
        }
    } else if let Some(home) = std::env::var_os("HOME").map(PathBuf::from) {
        files.push(if cfg!(target_os = "macos") {
            home.join("Library/Application Support/Claude").join(name)
        } else {
            home.join(".config/Claude").join(name)
        });
    }
    files
}

fn program() -> String {
    std::env::current_exe()
        .map(|path| {
            let text = path.to_string_lossy().into_owned();
            text.strip_prefix("\\\\?\\")
                .map(str::to_owned)
                .unwrap_or(text)
        })
        .unwrap_or_default()
}

fn read_json(file: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(file) {
        Ok(text) if text.trim().is_empty() => Ok(json!({})),
        Ok(text) => serde_json::from_str(&text).map_err(|e| {
            format!(
                "{} isn't valid JSON ({e}): fix or remove it, then try again.",
                file.display()
            )
        }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(format!("Can't read {}: {e}", file.display())),
    }
}

/// How ForgeGIT is connected to Claude now.
pub fn setup() -> McpSetup {
    let program = program();
    let files = desktop_config_files();
    let desktop_found = files
        .iter()
        .any(|file| file.parent().is_some_and(Path::is_dir));
    let configs = files
        .into_iter()
        .filter(|file| file.exists())
        .map(|file| {
            let entry = read_json(&file)
                .ok()
                .map(|config| config["mcpServers"][SERVER_NAME].clone());
            let added = entry.is_some_and(|entry| {
                entry["command"]
                    .as_str()
                    .is_some_and(|c| c.eq_ignore_ascii_case(&program))
                    && entry["args"] == json!(["--mcp"])
            });
            McpConfig {
                path: file.to_string_lossy().into_owned(),
                added,
            }
        })
        .collect();
    let claude_code = format!(
        "claude mcp add {SERVER_NAME} -- \"{}\" --mcp",
        wsl_path(&program)
    );
    McpSetup {
        program,
        configs,
        desktop_found,
        claude_code,
    }
}

/// `C:\Users\…` as WSL sees it (`/mnt/c/Users/…`), for Claude Code running there.
fn wsl_path(windows: &str) -> String {
    let mut chars = windows.chars();
    match (chars.next(), chars.next()) {
        (Some(letter), Some(':')) if cfg!(windows) => {
            format!(
                "/mnt/{}{}",
                letter.to_ascii_lowercase(),
                chars.as_str().replace('\\', "/")
            )
        }
        _ => windows.to_owned(),
    }
}

/// Add ForgeGIT to Claude Desktop's config (every one of its config files, the others' servers
/// and settings kept as they are), starting this ForgeGIT with `--mcp`. Claude Desktop reads
/// it when it starts.
pub fn add_to_claude_desktop() -> Result<McpSetup, String> {
    edit_desktop_configs(|servers| {
        // Its name before ForgeGIT was BSA Git: that entry goes, so there aren't two.
        servers.remove(OLD_SERVER_NAME);
        servers.insert(
            SERVER_NAME.into(),
            json!({ "command": program(), "args": ["--mcp"] }),
        );
    })?;
    Ok(setup())
}

/// Take ForgeGIT out of Claude Desktop's config, leaving the rest.
pub fn remove_from_claude_desktop() -> Result<McpSetup, String> {
    edit_desktop_configs(|servers| {
        servers.remove(SERVER_NAME);
    })?;
    Ok(setup())
}

fn edit_desktop_configs(
    change: impl Fn(&mut serde_json::Map<String, Value>),
) -> Result<(), String> {
    let files: Vec<PathBuf> = desktop_config_files()
        .into_iter()
        // Each Claude that's installed: its folder is there.
        .filter(|file| file.parent().is_some_and(Path::is_dir))
        .collect();
    if files.is_empty() {
        return Err("Claude Desktop isn't installed on this computer (its settings folder isn't there). Install it from claude.ai/download, open it once, then try again.".into());
    }
    for file in files {
        edit_config_file(&file, &change)?;
    }
    Ok(())
}

/// Change the `mcpServers` of one Claude config file, keeping everything else in it, with
/// the file as it was beside it (`.json.bak`).
fn edit_config_file(
    file: &Path,
    change: &impl Fn(&mut serde_json::Map<String, Value>),
) -> Result<(), String> {
    let mut config = read_json(file)?;
    if !config.is_object() {
        return Err(format!(
            "{} isn't a JSON object: fix it, then try again.",
            file.display()
        ));
    }
    if !config["mcpServers"].is_object() {
        config["mcpServers"] = json!({});
    }
    if let Some(servers) = config["mcpServers"].as_object_mut() {
        change(servers);
    }
    if file.exists() {
        let _ = std::fs::copy(file, file.with_extension("json.bak"));
    }
    let text = serde_json::to_string_pretty(&config).map_err(|e| e.to_string())?;
    std::fs::write(file, text + "\n").map_err(|e| format!("Can't write {}: {e}", file.display()))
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
            && writeln!(stdout, "{reply}")
                .and_then(|()| stdout.flush())
                .is_err()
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
            let version = PROTOCOLS
                .iter()
                .find(|v| **v == asked)
                .unwrap_or(&PROTOCOLS[0]);
            result(
                id,
                json!({
                    "protocolVersion": version,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "forgegit", "title": "ForgeGIT", "version": env!("CARGO_PKG_VERSION") },
                    "instructions": "ForgeGIT is the git client the user works in. Without a `repository`, tools use the one open in ForgeGIT. Repositories inside WSL can be given as Linux paths (/var/www/...). Reading tools change nothing; open_in_forgegit shows a repository in the window. Writing tools (stage, unstage, commit, create_branch, switch_branch, pull, push) each show the user a ForgeGIT dialog first and run only if they say yes; if they say no, don't retry without asking them.",
                }),
            )
        }
        "ping" => result(id, json!({})),
        "tools/list" => result(id, json!({ "tools": tools() })),
        "tools/call" => {
            let name = params["name"].as_str().unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            match call(name, &args) {
                Ok(text) => result(
                    id,
                    json!({ "content": [{ "type": "text", "text": cut(text) }] }),
                ),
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
        "description": "The repository: a Windows path, a \\\\wsl.localhost\\<distro>\\... path, or a Linux path inside WSL (/var/www/...). Leave it out for the one open in ForgeGIT."
    });
    let read_only = json!({ "readOnlyHint": true, "openWorldHint": false });
    let write = json!({ "readOnlyHint": false, "destructiveHint": false, "idempotentHint": false, "openWorldHint": false });
    json!([
        {
            "name": "current_repository",
            "title": "Repository open in ForgeGIT",
            "description": "The repository open in ForgeGIT right now, with its branch and a short status. Start here to see what the user is working on.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": read_only,
        },
        {
            "name": "recent_repositories",
            "title": "Recent repositories",
            "description": "Repositories recently open in ForgeGIT, newest first.",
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
            "name": "stage",
            "title": "Stage",
            "description": "Stage files for the next commit (git add). The user confirms in a ForgeGIT dialog first.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "files": { "type": "array", "items": { "type": "string" }, "description": "Paths relative to the repository." },
                "all": { "type": "boolean", "description": "Stage every change, new files included, instead of `files`." }
            } },
            "annotations": write,
        },
        {
            "name": "unstage",
            "title": "Unstage",
            "description": "Take files out of the next commit, keeping their changes in the working tree. The user confirms first.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "files": { "type": "array", "items": { "type": "string" }, "description": "Paths relative to the repository." },
                "all": { "type": "boolean", "description": "Unstage everything instead of `files`." }
            } },
            "annotations": write,
        },
        {
            "name": "commit",
            "title": "Commit",
            "description": "Commit the staged changes with a message. With `all`, stage every change first. The user sees the message and files and confirms first.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "message": { "type": "string", "description": "The commit message: a short summary line, then optionally a blank line and more." },
                "all": { "type": "boolean", "description": "Stage every change (new files included) before committing." }
            }, "required": ["message"] },
            "annotations": write,
        },
        {
            "name": "create_branch",
            "title": "Create branch",
            "description": "Create a branch, from the current commit or `from`, and switch to it (unless `switch` is false). The user confirms first.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "name": { "type": "string", "description": "The new branch's name, like feature/ABC-123-short-summary." },
                "from": { "type": "string", "description": "Branch, tag or commit to start from (default: the current commit)." },
                "switch": { "type": "boolean", "description": "Switch to the new branch (default true)." }
            }, "required": ["name"] },
            "annotations": write,
        },
        {
            "name": "switch_branch",
            "title": "Switch branch",
            "description": "Switch to another branch (git switch). Uncommitted changes come along, or git refuses if they'd be overwritten. The user confirms first.",
            "inputSchema": { "type": "object", "properties": {
                "repository": repository,
                "name": { "type": "string", "description": "The branch to switch to (a remote branch's name makes a local one tracking it)." }
            }, "required": ["name"] },
            "annotations": write,
        },
        {
            "name": "pull",
            "title": "Pull",
            "description": "Bring the current branch up to date with its upstream, fast-forward only (no merge commits; if the branches have split, it says so and changes nothing). The user confirms first.",
            "inputSchema": { "type": "object", "properties": { "repository": repository } },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": true },
        },
        {
            "name": "push",
            "title": "Push",
            "description": "Push the current branch to its upstream (setting one on the first remote if it has none). Never forces. The user sees what goes and confirms first.",
            "inputSchema": { "type": "object", "properties": { "repository": repository } },
            "annotations": { "readOnlyHint": false, "destructiveHint": false, "idempotentHint": true, "openWorldHint": true },
        },
        {
            "name": "open_in_forgegit",
            "title": "Open in ForgeGIT",
            "description": "Open a repository in the ForgeGIT window (starting ForgeGIT if it isn't running) and bring it to the front, to show the user.",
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
    let text = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
    };
    match name {
        "current_repository" => {
            let context = read_context();
            let Some(current) = context["current"].as_str() else {
                return Ok("No repository is open in ForgeGIT (or ForgeGIT isn't running). recent_repositories lists the ones open before.".into());
            };
            let path = PathBuf::from(current);
            let status = git(&path, &["status", "--short", "--branch"]).unwrap_or_default();
            Ok(format!(
                "Open in ForgeGIT: {current}{}\n\n{status}",
                linux_note(&path)
            ))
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
                "No repositories noted yet: open one in ForgeGIT.".into()
            } else {
                recent.join("\n")
            })
        }
        "repo_status" => {
            let path = repository(text("repository"))?;
            Ok(git(
                &path,
                &["status", "--branch", "--untracked-files=normal"],
            )?)
        }
        "log" => {
            let path = repository(text("repository"))?;
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .unwrap_or(30)
                .clamp(1, 500)
                .to_string();
            let mut argv = vec![
                "log",
                "--date=short",
                "--format=%h  %ad  %an  %s%d",
                "-n",
                &limit,
            ];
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
                let new = git(
                    &path,
                    &["ls-files", "--others", "--exclude-standard", "--directory"],
                )
                .unwrap_or_default();
                if !new.trim().is_empty() {
                    out.push_str("\n\nNew files git doesn't track yet:\n");
                    out.push_str(&new);
                }
            }
            Ok(if out.trim().is_empty() {
                if staged {
                    "Nothing staged."
                } else {
                    "No uncommitted changes."
                }
                .into()
            } else {
                out
            })
        }
        "branches" => {
            let path = repository(text("repository"))?;
            Ok(git(
                &path,
                &["branch", "--all", "-vv", "--sort=-committerdate"],
            )?)
        }
        "stage" | "unstage" => {
            let path = repository(text("repository"))?;
            let all = args.get("all").and_then(Value::as_bool).unwrap_or(false);
            let files = list(args, "files");
            if !all && files.is_empty() {
                return Err("Say which files, or all.".into());
            }
            let staging = name == "stage";
            let what = if all {
                "every change".to_owned()
            } else {
                files.join("\n")
            };
            ask(&format!(
                "Claude wants to {} in {}:\n\n{what}",
                if staging { "stage" } else { "unstage" },
                place(&path)
            ))?;
            let mut argv: Vec<&str> = if staging {
                vec!["add"]
            } else {
                vec!["restore", "--staged"]
            };
            if all {
                argv.extend(if staging {
                    ["-A", "--"].as_slice()
                } else {
                    ["--", "."].as_slice()
                });
            } else {
                argv.push("--");
                argv.extend(files.iter().map(String::as_str));
            }
            git(&path, &argv)?;
            Ok(format!(
                "{}\n\n{}",
                if staging { "Staged." } else { "Unstaged." },
                git(&path, &["status", "--short"])?
            ))
        }
        "commit" => {
            let path = repository(text("repository"))?;
            let message = text("message").ok_or("Give the commit message.")?;
            let all = args.get("all").and_then(Value::as_bool).unwrap_or(false);
            let files = if all {
                git(&path, &["status", "--short", "--untracked-files=normal"])?
            } else {
                git(&path, &["diff", "--cached", "--name-status"])?
            };
            if files.trim().is_empty() {
                return Err(if all {
                    "There are no changes to commit."
                } else {
                    "Nothing is staged: stage files first, or commit with all."
                }
                .into());
            }
            ask(&format!(
                "Claude wants to commit {} in {}:\n\n\u{201c}{}\u{201d}\n\n{}",
                if all {
                    "every change"
                } else {
                    "the staged changes"
                },
                place(&path),
                message.trim(),
                shorten(&files, 25)
            ))?;
            if all {
                git(&path, &["add", "-A", "--"])?;
            }
            git(&path, &["commit", "-m", message])?;
            Ok(git(
                &path,
                &["log", "-1", "--stat", "--format=Committed %h (%D)%n%n%B"],
            )?)
        }
        "create_branch" => {
            let path = repository(text("repository"))?;
            let branch = text("name").ok_or("Give the branch's name.")?;
            git(&path, &["check-ref-format", "--branch", branch])
                .map_err(|_| format!("{branch:?} isn't a valid branch name."))?;
            let from = text("from").map(safe).transpose()?;
            let switch = args.get("switch").and_then(Value::as_bool).unwrap_or(true);
            ask(&format!(
                "Claude wants to create the branch {branch} in {}, from {}{}.",
                place(&path),
                from.unwrap_or("the current commit"),
                if switch { ", and switch to it" } else { "" }
            ))?;
            let mut argv = if switch {
                vec!["switch", "-c", branch]
            } else {
                vec!["branch", branch]
            };
            argv.extend(from);
            git(&path, &argv)?;
            Ok(format!(
                "Created {branch}{}.",
                if switch { " and switched to it" } else { "" }
            ))
        }
        "switch_branch" => {
            let path = repository(text("repository"))?;
            let branch = safe(text("name").ok_or("Say which branch.")?)?;
            ask(&format!(
                "Claude wants to switch {} to the branch {branch}.",
                place(&path)
            ))?;
            git(&path, &["switch", branch])?;
            Ok(git(&path, &["status", "--short", "--branch"])?)
        }
        "pull" => {
            let path = repository(text("repository"))?;
            let upstream = git(
                &path,
                &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
            )
            .map_err(|_| "The current branch has no upstream to pull from.".to_owned())?;
            ask(&format!(
                "Claude wants to pull {} into {} (fast-forward only: no merge commits).",
                upstream.trim(),
                place(&path)
            ))?;
            Ok(git_asking(&path, &["pull", "--ff-only"])?)
        }
        "push" => {
            let path = repository(text("repository"))?;
            let branch = git(&path, &["rev-parse", "--abbrev-ref", "HEAD"])?
                .trim()
                .to_owned();
            if branch == "HEAD" {
                return Err(
                    "No branch is checked out (detached HEAD): switch to a branch first.".into(),
                );
            }
            let upstream = git(
                &path,
                &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
            )
            .ok();
            let (target, commits, argv) = match upstream.as_deref().map(str::trim) {
                Some(upstream) => {
                    let commits = git(
                        &path,
                        &["log", "--format=%h %s", &format!("{upstream}..HEAD")],
                    )
                    .unwrap_or_default();
                    if commits.trim().is_empty() {
                        return Ok(format!(
                            "{branch} has nothing to push: {upstream} has all its commits."
                        ));
                    }
                    (upstream.to_owned(), commits, vec!["push".to_owned()])
                }
                None => {
                    let remote = git(&path, &["remote"])?
                        .lines()
                        .next()
                        .map(str::to_owned)
                        .ok_or("The repository has no remote to push to.")?;
                    let commits = git(
                        &path,
                        &[
                            "log",
                            "--format=%h %s",
                            "-n",
                            "20",
                            "HEAD",
                            "--not",
                            "--remotes",
                        ],
                    )
                    .unwrap_or_default();
                    (
                        format!("{remote}/{branch} (new)"),
                        commits,
                        vec!["push".to_owned(), "-u".to_owned(), remote, branch.clone()],
                    )
                }
            };
            ask(&format!(
                "Claude wants to push {branch} to {target} from {}:\n\n{}",
                place(&path),
                shorten(&commits, 15)
            ))?;
            let argv: Vec<&str> = argv.iter().map(String::as_str).collect();
            let out = git_asking(&path, &argv)?;
            Ok(if out.trim().is_empty() {
                format!("Pushed {branch}.")
            } else {
                out
            })
        }
        "open_in_forgegit" => {
            let path = repository(text("repository"))?;
            let program =
                std::env::current_exe().map_err(|e| format!("Can't find ForgeGIT: {e}"))?;
            // The running ForgeGIT takes it (single instance), or this starts one.
            std::process::Command::new(program)
                .arg(&path)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("Can't open ForgeGIT: {e}"))?;
            Ok(format!("Opened {} in ForgeGIT.", path.display()))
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

/// A list of strings argument.
fn list(args: &Value, key: &str) -> Vec<String> {
    args.get(key)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// "kem-flow (feature/kem-build)": the repository's folder and branch, for a question.
fn place(path: &Path) -> String {
    let name = crate::git::wsl::locate(&path.to_string_lossy())
        .map(|location| location.path.rsplit('/').next().unwrap_or("").to_owned())
        .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
        .unwrap_or_else(|| path.display().to_string());
    match git(path, &["rev-parse", "--abbrev-ref", "HEAD"]) {
        Ok(branch) => format!("{name} ({})", branch.trim()),
        Err(_) => name,
    }
}

/// At most `lines` lines of `text`, saying how many more there are.
fn shorten(text: &str, lines: usize) -> String {
    let all: Vec<&str> = text.lines().collect();
    if all.len() <= lines {
        return text.trim_end().to_owned();
    }
    format!(
        "{}\n… and {} more",
        all[..lines].join("\n"),
        all.len() - lines
    )
}

/// Ask the user, on their screen, before a change: Ok on Yes, the refusal for Claude on No.
fn ask(question: &str) -> Result<(), String> {
    if confirm(question) {
        Ok(())
    } else {
        Err(
            "The user said no in ForgeGIT, so nothing changed. Ask them before trying again."
                .into(),
        )
    }
}

/// A Yes/No dialog from ForgeGIT, in front of every window; No is the default button.
#[cfg(all(windows, not(test)))]
#[allow(unsafe_code)] // MessageBoxW, a Windows API call.
fn confirm(question: &str) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{
        IDYES, MB_DEFBUTTON2, MB_ICONQUESTION, MB_SETFOREGROUND, MB_TOPMOST, MB_YESNO, MessageBoxW,
    };
    use windows::core::HSTRING;
    let text = HSTRING::from(format!("{question}\n\nAllow it?"));
    let caption = HSTRING::from("ForgeGIT: Claude asks");
    // SAFETY: both strings outlive the call; there's no owner window.
    let answer = unsafe {
        MessageBoxW(
            None,
            &text,
            &caption,
            MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_TOPMOST | MB_SETFOREGROUND,
        )
    };
    answer == IDYES
}

/// Elsewhere (macOS and Linux builds, for now): no dialog yet, so the answer is no.
#[cfg(all(not(windows), not(test)))]
fn confirm(_question: &str) -> bool {
    false
}

#[cfg(test)]
thread_local! {
    /// The tests' answer to `confirm`, and the questions asked.
    static ANSWER: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static ASKED: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
fn confirm(question: &str) -> bool {
    ASKED.with(|asked| asked.borrow_mut().push(question.to_owned()));
    ANSWER.with(std::cell::Cell::get)
}

/// Like `git`, for talking to a remote (pull, push): git's credential helper may ask the
/// user to sign in, as it would for a push from ForgeGIT.
fn git_asking(path: &Path, args: &[&str]) -> Result<String, String> {
    let git = crate::git::Git::find(path.to_owned()).map_err(|e| e.to_string())?;
    git.run(args).map_err(|e| e.to_string())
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

/// The repository a tool works on: the one given, or the one open in ForgeGIT.
fn repository(given: Option<&str>) -> Result<PathBuf, String> {
    let path = match given {
        Some(given) => resolve(given)?,
        None => read_context()["current"]
            .as_str()
            .map(PathBuf::from)
            .ok_or("No repository is open in ForgeGIT: say which one (a path).")?,
    };
    if !path.is_dir() {
        return Err(format!("{} isn't a folder that's there.", path.display()));
    }
    Ok(path)
}

/// A path as Windows reaches it. A Linux path (`/var/www/…`) is inside WSL, in the
/// distribution of the repository open in ForgeGIT when that's in WSL, else the default one.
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
        let reply = ask(
            json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } }),
        );
        assert_eq!(reply["result"]["protocolVersion"], "2025-03-26");
        assert_eq!(reply["result"]["serverInfo"]["name"], "forgegit");
        let newest = ask(
            json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": { "protocolVersion": "1999-01-01" } }),
        );
        assert_eq!(newest["result"]["protocolVersion"], PROTOCOLS[0]);
        assert!(
            handle(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).is_none()
        );
        let tools = ask(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }));
        let names: Vec<&str> = tools["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "current_repository",
                "recent_repositories",
                "repo_status",
                "log",
                "show_commit",
                "diff",
                "branches",
                "stage",
                "unstage",
                "commit",
                "create_branch",
                "switch_branch",
                "pull",
                "push",
                "open_in_forgegit"
            ]
        );
        let unknown = ask(
            json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "nope" } }),
        );
        assert_eq!(unknown["error"]["code"], -32602);
        assert_eq!(
            ask(json!({ "jsonrpc": "2.0", "id": 5, "method": "nope" }))["error"]["code"],
            -32601
        );
    }

    #[test]
    fn adds_itself_to_a_claude_config_and_keeps_the_rest() {
        let dir = std::env::temp_dir().join(format!("forgegit-mcp-config-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("claude_desktop_config.json");
        std::fs::write(&file, r#"{"mcpServers":{"siteman":{"command":"C:\\SiteMan\\siteman-helper.exe","args":["mcp"]}},"preferences":{"x":1}}"#).unwrap();
        let add = |servers: &mut serde_json::Map<String, Value>| {
            servers.insert(
                SERVER_NAME.into(),
                json!({ "command": "C:\\ForgeGIT\\forgegit.exe", "args": ["--mcp"] }),
            );
        };
        edit_config_file(&file, &add).unwrap();
        let config: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert_eq!(config["mcpServers"]["siteman"]["args"], json!(["mcp"]));
        assert_eq!(config["mcpServers"]["forgegit"]["args"], json!(["--mcp"]));
        assert_eq!(config["preferences"]["x"], 1);
        assert!(dir.join("claude_desktop_config.json.bak").exists());
        edit_config_file(&file, &|servers: &mut serde_json::Map<String, Value>| {
            servers.remove(SERVER_NAME);
        })
        .unwrap();
        let config: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        assert!(config["mcpServers"].get("forgegit").is_none());
        assert!(config["mcpServers"].get("siteman").is_some());
        // A missing file starts empty; a broken one is left alone.
        let fresh = dir.join("new.json");
        edit_config_file(&fresh, &add).unwrap();
        assert!(
            std::fs::read_to_string(&fresh)
                .unwrap()
                .contains("forgegit")
        );
        let broken = dir.join("broken.json");
        std::fs::write(&broken, "{ not json").unwrap();
        assert!(edit_config_file(&broken, &add).is_err());
        assert_eq!(std::fs::read_to_string(&broken).unwrap(), "{ not json");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn writes_only_after_the_user_says_yes() {
        let root = std::env::temp_dir().join(format!("forgegit-mcp-write-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (remote, dir) = (root.join("remote.git"), root.join("site"));
        std::fs::create_dir_all(&dir).unwrap();
        let run = |cwd: &Path, args: &[&str]| {
            let out = std::process::Command::new("git")
                .args(["-c", "user.name=Tess", "-c", "user.email=t@t"])
                .args(args)
                .current_dir(cwd)
                .output()
                .unwrap();
            String::from_utf8_lossy(&out.stdout).into_owned()
        };
        run(&root, &["init", "-q", "--bare", "remote.git"]);
        run(&dir, &["init", "-q", "-b", "main"]);
        run(&dir, &["config", "user.name", "Tess"]);
        run(&dir, &["config", "user.email", "t@t"]);
        run(
            &dir,
            &["remote", "add", "origin", &remote.to_string_lossy()],
        );
        std::fs::write(dir.join("a.php"), "<?php\n").unwrap();
        run(&dir, &["add", "."]);
        run(&dir, &["commit", "-qm", "First"]);
        run(&dir, &["push", "-q", "-u", "origin", "main"]);
        let repo = dir.to_string_lossy().into_owned();
        let tool = |name: &str, args: Value| {
            let reply = ask(
                json!({ "jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": { "name": name, "arguments": args } }),
            );
            (
                reply["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap_or("")
                    .to_owned(),
                reply["result"]["isError"].as_bool().unwrap_or(false),
            )
        };
        let asked = || ASKED.with(|a| a.borrow_mut().drain(..).collect::<Vec<_>>());

        std::fs::write(dir.join("b.php"), "<?php // new\n").unwrap();
        // No: nothing staged, and the question says what it was.
        ANSWER.with(|a| a.set(false));
        let (said, failed) = tool("stage", json!({ "repository": repo, "files": ["b.php"] }));
        assert!(failed && said.contains("said no"), "{said}");
        assert!(
            asked()[0].contains("stage")
                && run(&dir, &["diff", "--cached", "--name-only"]).is_empty()
        );
        let (said, failed) = tool(
            "commit",
            json!({ "repository": repo, "message": "Nope", "all": true }),
        );
        assert!(failed, "{said}");
        let question = asked().remove(0);
        assert!(
            question.contains("Nope")
                && question.contains("b.php")
                && question.contains("site (main)"),
            "{question}"
        );
        assert_eq!(run(&dir, &["rev-list", "--count", "HEAD"]).trim(), "1");

        // Yes: stage, commit, branch, push a new branch, switch back, pull.
        ANSWER.with(|a| a.set(true));
        let (said, failed) = tool("stage", json!({ "repository": repo, "files": ["b.php"] }));
        assert!(!failed && said.contains("A  b.php"), "{said}");
        let (said, failed) = tool(
            "commit",
            json!({ "repository": repo, "message": "Add b.php" }),
        );
        assert!(!failed && said.contains("Add b.php"), "{said}");
        let (said, failed) = tool("commit", json!({ "repository": repo, "message": "Empty" }));
        assert!(failed && said.contains("Nothing is staged"), "{said}");
        let (said, failed) = tool(
            "create_branch",
            json!({ "repository": repo, "name": "feature/BSA-1-test" }),
        );
        assert!(!failed, "{said}");
        let (bad, failed) = tool(
            "create_branch",
            json!({ "repository": repo, "name": "bad..name" }),
        );
        assert!(failed && bad.contains("isn't a valid"), "{bad}");
        std::fs::write(dir.join("c.php"), "<?php\n").unwrap();
        tool(
            "commit",
            json!({ "repository": repo, "message": "Add c.php", "all": true }),
        );
        let (said, failed) = tool("push", json!({ "repository": repo }));
        assert!(!failed, "{said}");
        assert!(
            asked()
                .iter()
                .any(|q| q.contains("origin/feature/BSA-1-test (new)") && q.contains("Add c.php"))
        );
        assert!(
            run(
                &root.join("remote.git"),
                &["branch", "--list", "feature/BSA-1-test"]
            )
            .contains("feature/BSA-1-test")
        );
        let (said, _) = tool("push", json!({ "repository": repo }));
        assert!(said.contains("nothing to push"), "{said}");
        let (said, failed) = tool(
            "switch_branch",
            json!({ "repository": repo, "name": "main" }),
        );
        assert!(!failed && said.contains("## main"), "{said}");
        let (said, failed) = tool("pull", json!({ "repository": repo }));
        assert!(!failed, "{said}");
        let (refused, failed) = tool(
            "switch_branch",
            json!({ "repository": repo, "name": "--force" }),
        );
        assert!(failed && refused.contains("isn't a commit"), "{refused}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_a_repository() {
        let dir = std::env::temp_dir().join(format!("forgegit-mcp-{}", std::process::id()));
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
            let reply = ask(
                json!({ "jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": { "name": name, "arguments": args } }),
            );
            (
                reply["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap_or("")
                    .to_owned(),
                reply["result"]["isError"].as_bool().unwrap_or(false),
            )
        };
        let (status, failed) = tool("repo_status", json!({ "repository": repo }));
        assert!(!failed, "{status}");
        assert!(
            status.contains("style.css") && status.contains("new.php"),
            "{status}"
        );
        let (log, _) = tool("log", json!({ "repository": repo, "limit": 5 }));
        assert!(
            log.contains("Add the stylesheet") && log.contains("Tess"),
            "{log}"
        );
        let (diff, _) = tool("diff", json!({ "repository": repo }));
        assert!(
            diff.contains("+body{color:red}") && diff.contains("new.php"),
            "{diff}"
        );
        let (shown, _) = tool(
            "show_commit",
            json!({ "repository": repo, "commit": "HEAD" }),
        );
        assert!(
            shown.contains("Add the stylesheet") && shown.contains("+body{}"),
            "{shown}"
        );
        let (refused, failed) = tool(
            "show_commit",
            json!({ "repository": repo, "commit": "--output=/tmp/x" }),
        );
        assert!(failed && refused.contains("isn't a commit"), "{refused}");
        let (missing, failed) = tool("repo_status", json!({ "repository": "/no/such/repo" }));
        assert!(failed, "{missing}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
