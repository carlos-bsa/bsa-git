# Claude and BSA Git (MCP)

BSA Git has an MCP server, so Claude (Claude Desktop, Claude Code) can see the repositories
you work on in BSA Git and open them there. It's the same `bsa-git.exe`, started with
`--mcp`: no window, it talks to Claude over stdin and stdout. Code: `src-tauri/src/mcp.rs`.

## Connect Claude Desktop

Add BSA Git to Claude Desktop's config (Settings → Developer → Edit Config, which opens
`%APPDATA%\Claude\claude_desktop_config.json`), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "bsa-git": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\BSA Git\\bsa-git.exe",
      "args": ["--mcp"]
    }
  }
}
```

Installed for everyone, the program is `C:\\Program Files\\BSA Git\\bsa-git.exe`.

## Connect Claude Code

```bash
claude mcp add bsa-git -- "/mnt/c/Users/<you>/AppData/Local/BSA Git/bsa-git.exe" --mcp
```

## Tools

| Tool | What it does |
| --- | --- |
| `current_repository` | The repository open in BSA Git now, its branch and a short status |
| `recent_repositories` | Repositories recently open in BSA Git |
| `repo_status` | Branch, ahead/behind, staged and unstaged changes |
| `log` | Recent commits, optionally of a branch or range (`main..feature`), or of one file |
| `show_commit` | One commit's message, files and diff |
| `diff` | Uncommitted changes, unstaged or staged, plus new files |
| `branches` | Local and remote branches with their last commit and upstream |
| `open_in_bsa_git` | Opens a repository in the BSA Git window and brings it to the front |

Without a `repository`, a tool uses the one open in BSA Git. A repository can be a Windows
path, a `\\wsl.localhost\<distro>\…` path, or a Linux path inside WSL (`/var/www/…`). Git runs
the way BSA Git runs it: inside WSL, the distribution's own git.

All tools only read, apart from `open_in_bsa_git`, which only changes what the window shows.
Nothing commits, pushes or changes files (yet: write actions, each confirmed in BSA Git, are
next).

## How Claude knows what's open

The running app notes the open repository, and the last 20, in
`%APPDATA%\com.blacksmithagency.bsagit\mcp-context.json` whenever you open or close one. The
MCP server reads that file; it works when BSA Git is closed too, with the last one noted.
