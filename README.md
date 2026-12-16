# ForgeGIT

Blacksmith Agency's git client for Windows, built for WordPress repositories that live in
WSL. A readable commit graph, Undo for almost everything, staging by line, pull requests
for GitHub, GitLab and Bitbucket in the app, and conflict resolution, with changes in WSL
repositories showing up the moment they happen.

ForgeGIT is a fork of [Tributary](https://github.com/shikoko/tributary) by Bogdan Roatis
(MIT licence), maintained separately.

## Install

Download `ForgeGIT_<version>_x64-setup.exe` from the
[releases](https://github.com/carlos-bsa/forge-git-releases/releases/latest). Git must be installed in
your WSL distribution (`sudo apt install git`); ForgeGIT uses that git, with its SSH keys and
settings, for repositories inside WSL. Installed copies update themselves.

Open a repository through its WSL path, like `\\wsl.localhost\Ubuntu\var\www\websites\my-site`.

## What's different from Tributary

- **WSL repositories are fast:** a small helper inside WSL watches them with inotify, as
  Windows can't see file changes there. See [docs/wsl-agent.md](docs/wsl-agent.md).
- **Claude can connect:** `forgegit.exe --mcp` is an MCP server for Claude Desktop and Claude
  Code, to read your repositories and open them in ForgeGIT. See [docs/mcp.md](docs/mcp.md).
- Planned: Pantheon and WP Engine remotes and deploys, and Jira ticket branches. See
  [docs/roadmap.md](docs/roadmap.md).

Everything Tributary does is described in [docs/features.md](docs/features.md).

## Develop

Needs Node.js 20+, Rust, [Tauri's prerequisites](https://tauri.app/start/prerequisites/)
on Windows, and Rust inside WSL for the helper.

```powershell
npm install
npm run agent:build     # the WSL helper, built inside WSL
npm run tauri dev
```

Tests: `npm test` (frontend), `cargo test --manifest-path src-tauri/Cargo.toml` (app),
`npm run agent:test` (helper). More in [docs/development.md](docs/development.md).

## Release

Like ForgeSites: raise the version in `package.json`, `src-tauri/tauri.conf.json`,
`src-tauri/Cargo.toml` and `agent/Cargo.toml`, add `docs/release-notes/v<version>.md`, and
merge to `main`. The Build workflow sees a version with no release yet, builds and signs the
setup, releases it here, and publishes a copy to
[forge-git-releases](https://github.com/carlos-bsa/forge-git-releases) with `latest.json`,
which installed copies read (with a read-only token built in) to update themselves.

Secrets: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `UPDATE_TOKEN`
(read-only, the releases repo) and `RELEASES_TOKEN` (writes its releases and contents).

## Licence

MIT. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
