# ForgeGIT roadmap

ForgeGIT is Blacksmith Agency's git client: a hard fork of
[Tributary](https://github.com/shikoko/tributary) (MIT), with no link back to it. Windows
first, with repositories inside WSL; macOS later.

## Phase 0: the fork (done)

- [x] Copy without Tributary's history; version reset to 0.1.0
- [x] Renamed everywhere: app, binaries (`forgegit.exe`), crate (`forgegit_lib`), refs
      (`refs/forgegit/…`), settings file (`forgegit-settings.json`), env vars (`FORGEGIT_*`)
- [x] App ID `com.blacksmithagency.forgegit`; updates from `carlos-bsa/forge-git` releases
- [x] Tributary's website, Flatpak, sponsorship, code-signing and maintainer workflows removed
- [x] Windows-only build and release workflow (`.github/workflows/build.yml`)
- [ ] Updater key: `npm run tauri signer generate -- -w ~/.tauri/forgegit.key`, put the public
      key in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`), and the private key and
      its password in the repository's secrets `TAURI_SIGNING_PRIVATE_KEY` and
      `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`
- [ ] Blacksmith icons: `npm run tauri icon path/to/forgegit-1024.png` (replaces `src-tauri/icons/`)
- [ ] Blacksmith colours (`src/styles/`), and new screenshots for the README (`npm run preview:screenshots`)
- [ ] Code signing for the Windows setup (SmartScreen warns until it's signed)

## Phase 1: fast WSL repositories

See [wsl-agent.md](wsl-agent.md).

- [x] `forgegit-agent`: inotify watching inside WSL, installed and started by the app
- [x] The app's watcher uses it for `\\wsl.localhost\…` repositories
- [ ] Test on a real Windows + WSL machine with a large site (e.g. a WP Engine install with plugins tracked)
- [ ] git commands through the agent (no `wsl.exe` per command)
- [ ] Status and history read inside WSL
- [ ] Open a WSL folder from a list of the distribution's repositories (`/var/www/websites/*`)

## Phase 2: Pantheon and WP Engine

- [ ] Recognise host remotes: WP Engine (`git@git.wpengine.com:production/<install>.git`,
      `staging/`, `development/`) and Pantheon (`ssh://codeserver.dev.<site-uuid>@codeserver.dev.<site-uuid>.drush.in:2222/~/repository.git`)
- [ ] Label them in the sidebar and graph by host and environment (WPE prod/stage/dev,
      Pantheon dev and multidevs), with the install or site name
- [ ] "Deploy to…" a push to the environment's remote, with a confirmation naming it, and a
      stronger one for production
- [ ] Pantheon: show where Dev, Test and Live are on the graph (via `terminus env:code-log`),
      and the multidev for a branch
- [ ] WP Engine: which SSH key goes with which account (`wpengine_ed25519`,
      `wpengine_ed25519-dev`) through `core.sshCommand` per repository
- [ ] Bitbucket Pipelines status on commits (Bitbucket is already supported for pull requests)

## Phase 3: Jira

Tributary already links issue keys and talks to Jira's API (`src-tauri/src/issues.rs`).

- [ ] New branch from a ticket: pick an issue, get `feature/ABC-123-short-summary`
- [ ] Commit messages start with the branch's ticket key
- [ ] The branch's ticket (title, status, assignee) in the commit box and on the branch
- [ ] Optional: move the ticket to In Progress when the branch is made (asks first)

## Later

- [ ] macOS build
- [ ] Lando shortcuts (open the site, `lando wp …`)
