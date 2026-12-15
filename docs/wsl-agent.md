# The WSL helper (forgegit-agent)

ForgeGIT runs on Windows, but the team's repositories live inside WSL (`/var/www/websites/…`
in Ubuntu), opened from Windows as `\\wsl.localhost\Ubuntu\var\www\websites\…`. Two things
are slow or broken across that boundary:

| Problem | Why | What the helper does |
| --- | --- | --- |
| Outside changes don't show (an edit in VS Code or PhpStorm, `git pull` in a terminal, `composer install`) | Windows gets no change notifications through `\\wsl.localhost` (the 9P file server doesn't send them), so the app's watcher sees nothing | Watches with inotify inside the distribution and tells the app |
| Every git command is slow to start | Each one starts `wsl.exe`, around 100–300 ms before git even runs | Runs git in the distribution from one long-lived process (phase 2) |
| Reading big repositories is slow | History and status are read through 9P | Reads them inside the distribution (phase 3) |

## How it works

```
Windows                                          WSL (Ubuntu)
ForgeGIT ──wsl.exe --exec forgegit-agent serve──▶  forgegit-agent
   │  stdin:  {"id":2,"op":"watch","root":"/var/www/websites/stemilt"}
   │  stdout: {"id":2,"ok":true}
   │  stdout: {"event":"changed","root":"/var/www/websites/stemilt"}   ◀── inotify
```

- **One agent per distribution**, started the first time a repository there is opened, and
  kept for the app's lifetime. It stops when the app closes its stdin, so it never outlives
  the app.
- **Installed by the app.** The setup carries the agent (a static Linux binary,
  `x86_64-unknown-linux-musl`, ~1.5 MB). The app copies it to
  `~/.local/share/forgegit/forgegit-agent` in the distribution when it's missing or different
  (`cmp`), so updating the app updates the agent. Nothing to install by hand.
- **Protocol:** one JSON object per line (`agent/src/protocol.rs`). Requests carry an `id`
  and get one response with the same `id`; events have none. `hello` returns the protocol
  version, and the app refuses an agent that speaks another one.
- **Same rules as the app's watcher:** files git ignores don't count (so `wp-content/uploads`
  or `node_modules` churn doesn't refresh anything), and inside `.git` only the index, HEAD,
  refs and merge or rebase state do. Bursts are gathered for 300 ms and reported once.
- **No refresh loops:** git run by the agent gets `GIT_OPTIONAL_LOCKS=0`, so a `git status`
  doesn't rewrite the index and trigger another change.
- **If it fails** (no git in the distribution, the watch limit reached), the app falls back to
  what it did before: refreshing when the window gets the focus. Problems go to the app's
  problems log.

## Code

| Where | What |
| --- | --- |
| `agent/src/main.rs` | The request loop, and `git` runs |
| `agent/src/watcher.rs` | inotify watching, one watch per folder git doesn't ignore |
| `agent/src/rules.rs` | Which changes matter (same as `src-tauri/src/watch.rs`) |
| `agent/src/protocol.rs` | The messages |
| `src-tauri/src/wsl_agent.rs` | The app's side: installs, starts and talks to the agent |
| `src-tauri/src/watch.rs` | Uses the agent for repositories inside WSL |
| `src-tauri/tauri.windows.conf.json` | Ships the agent as a resource |

## Building and testing

```bash
npm run agent:build   # on Windows this builds inside WSL (needs Rust there)
npm run agent:test
```

For development, point the app at an agent you built inside WSL instead of the bundled
one, before `npm run tauri dev`:

```powershell
$env:FORGEGIT_AGENT = "/var/www/forgegit/agent/target/release/forgegit-agent"
```

Try it by hand inside WSL:

```bash
agent/target/release/forgegit-agent serve
{"id":1,"op":"hello"}
{"id":2,"op":"watch","root":"/var/www/websites/some-site"}
# edit a tracked file in another terminal: {"event":"changed","root":"/var/www/websites/some-site"}
```

## inotify limit

Each folder git doesn't ignore takes one inotify watch. WSL's default limit is usually
enough, but a repository with a lot of tracked folders can hit it. The error says so, and
raising it is:

```bash
echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-forgegit.conf && sudo sysctl --system
```

## Next phases

1. **Watching** (done): changes in WSL repositories show at once.
2. **git through the agent:** `GitRunner::command` (`src-tauri/src/git/mod.rs`) builds a
   `std::process::Command` wrapped in `wsl.exe` for WSL repositories. Route those through
   `wsl_agent::git` instead (already implemented on both sides) to drop the `wsl.exe` start
   per command. Needs an adapter for the call sites that stream output (fetch and clone
   progress) or pipe input, which the current `git` request doesn't do: add a streaming
   variant to the protocol for those.
3. **Reads inside WSL:** status, diff and history are read with gitoxide through
   `\\wsl.localhost`. Moving the heaviest reads (status of the working tree, the commit
   graph) into the agent removes 9P from the hot path.
