# Working on ForgeGIT

ForgeGIT is Blacksmith Agency's git client: a Tauri 2 app (Rust in `src-tauri/`, React and
TypeScript in `src/`), plus `agent/`, a small Linux binary that runs inside WSL. It's a hard
fork of Tributary with no upstream link: don't open issues or pull requests there.

## Layout

- `src/`: the window (React 19, Vite). Strings go through i18n (`src/i18n/locales/*.json`).
- `src-tauri/src/`: commands, git, hosts (GitHub, GitLab, Bitbucket, Forgejo), watching.
- `src-tauri/src/git/wsl.rs`: repositories opened as `\\wsl.localhost\<distro>\…` run the
  distribution's git through `wsl.exe`.
- `src-tauri/src/wsl_agent.rs` + `agent/`: the WSL helper (docs/wsl-agent.md).
- `src-tauri/setup/`: the Windows setup and uninstall window.

## Checks before committing

- `npm test` and `npm run lint`
- `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets` and `cargo test` there
- `npm run agent:test` when `agent/` changes
- Changing a Tauri command's types: regenerate `src/api/generated.ts` (docs/development.md)

## Conventions

- The repository is public (Carlos, 2026-12-17) so GitHub Actions' standard runners are free;
  `forge-git-releases` stays private. Never commit a secret: tokens and the signing key live
  only in Actions secrets.
- Branches: `feature/…`, `fix/…`, `docs/…` from `main`, merged by pull request.
- Commit subjects: imperative, specific, under 72 characters; the body says what changed and why.
- The agent protocol (`agent/src/protocol.rs`) and the app's side (`wsl_agent.rs`) change
  together; bump `PROTOCOL` in both for anything an older side couldn't read.
- Windows first: test WSL paths and `wsl.exe` behaviour on Windows, not only on Linux.
