# Claude and ForgeGIT (MCP)

ForgeGIT has an MCP server, so Claude (Claude Desktop, Claude Code) can see the repositories
you work on in ForgeGIT and open them there. It's the same `forgegit.exe`, started with
`--mcp`: no window, it talks to Claude over stdin and stdout. Code: `src-tauri/src/mcp.rs`.

## Connect Claude Desktop

Add ForgeGIT to Claude Desktop's config (Settings → Developer → Edit Config, which opens
`%APPDATA%\Claude\claude_desktop_config.json`), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "forgegit": {
      "command": "C:\\Users\\<you>\\AppData\\Local\\ForgeGIT\\forgegit.exe",
      "args": ["--mcp"]
    }
  }
}
```

Installed for everyone, the program is `C:\\Program Files\\ForgeGIT\\forgegit.exe`.

## Connect Claude Code

```bash
claude mcp add forgegit -- "/mnt/c/Users/<you>/AppData/Local/ForgeGIT/forgegit.exe" --mcp
```

## Tools

| Tool | What it does |
| --- | --- |
| `current_repository` | The repository open in ForgeGIT now, its branch and a short status |
| `recent_repositories` | Repositories recently open in ForgeGIT |
| `repo_status` | Branch, ahead/behind, staged and unstaged changes |
| `log` | Recent commits, optionally of a branch or range (`main..feature`), or of one file |
| `show_commit` | One commit's message, files and diff |
| `diff` | Uncommitted changes, unstaged or staged, plus new files |
| `branches` | Local and remote branches with their last commit and upstream |
| `open_in_forgegit` | Opens a repository in the ForgeGIT window and brings it to the front |

Without a `repository`, a tool uses the one open in ForgeGIT. A repository can be a Windows
path, a `\\wsl.localhost\<distro>\…` path, or a Linux path inside WSL (`/var/www/…`). Git runs
the way ForgeGIT runs it: inside WSL, the distribution's own git.

All tools only read, apart from `open_in_forgegit`, which only changes what the window shows.
Nothing commits, pushes or changes files (yet: write actions, each confirmed in ForgeGIT, are
next).

## How Claude knows what's open

The running app notes the open repository, and the last 20, in
`%APPDATA%\com.blacksmithagency.forgegit\mcp-context.json` whenever you open or close one. The
MCP server reads that file; it works when ForgeGIT is closed too, with the last one noted.
