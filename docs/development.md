# Development

ForgeGIT is a [Tauri 2](https://tauri.app) app: a Rust backend reads the repository and runs git, and a React + TypeScript frontend draws it.

- [Prerequisites](#prerequisites)
- [Run it](#run-it)
- [Try it in a browser](#try-it-in-a-browser)
- [Build installers for your platform](#build-installers-for-your-platform)
- [Test](#test)
- [Branches](#branches)
- [Release](#release)
- [Project layout](#project-layout)

## Prerequisites

- [Node.js](https://nodejs.org) 20 or newer
- [Rust](https://rustup.rs) (stable)
- **macOS:** Xcode Command Line Tools (`xcode-select --install`)
- **Windows:** [Microsoft C++ Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with "Desktop development with C++". WebView2 comes with Windows 10 and 11.
- **Linux:** WebKitGTK and the other packages listed for your distribution in Tauri's guide (`.github/scripts/linux-libraries.sh` installs them on Ubuntu).

The [Tauri prerequisites guide](https://tauri.app/start/prerequisites/) has more detail.

## Run it

```bash
npm install
```

```bash
npm run tauri dev
```

## Try it in a browser

The interface runs in an ordinary browser too, against real repositories, with the app's own Rust code answering it (`tools/preview`). That's quicker for working on the interface, and it's how the screenshots are made:

```bash
npm run preview:build
```

```bash
npm run preview:demo
```

That builds demo repositories with made-up people and history and serves the app on <http://127.0.0.1:4173>; choose **Open repository** and paste a path it printed. `npm run preview` does the same for your own repositories. See [tools/preview](../tools/preview/README.md).

The pictures in this README are taken the same way, from the demos. After changing the interface, take them again (into `docs/images`). The README's opening image and the repository's social preview (`social-preview.png`, uploaded in its settings) are made from the overview with `tools/preview/hero.html`:

```bash
npm run preview:screenshots
```

### The catalogue

The app's building blocks are on one page: the type scale, the corners, every colour of the theme, the graph's lane colours, each kind of button in its sizes, switches, fields, chips and every icon, dark and light side by side. Open the app with `?catalogue` added to its address, in the browser preview (<http://127.0.0.1:4173/?catalogue>) or with `npm run dev` (<http://localhost:1420/?catalogue>); `?catalogue&theme=light` (or `dark`) shows one theme. It reads the tokens from the stylesheets, so it's always complete, and it's only loaded when asked for. The smoke test opens it in both themes.

Each section of it, in each theme, has a screenshot in `tools/preview/catalogue/`, and the checks compare the catalogue with them (`npm run preview:catalogue`, after `npm run preview:build`). When something looks different, the check fails and saves the screenshot it compared with, the new one and the pixels that changed, side by side; on GitHub they're the run's `catalogue-changes` artifact. When the change is meant, `npm run preview:catalogue -- --update` saves the new screenshots: commit them with it. They're taken on Ubuntu 24.04, as the checks are; on another system text can come out a pixel off, so update them there, or from the artifact.

When you make something, start from the parts in `src/components/ui`: `Button` (with its `kind`: primary, secondary, outline, danger, link, icon or tool, and a `size` where the kind has one), `Switch`, `Field` and `Chip`, and the steps in `theme.css` for sizes and corners. Chips come in two sizes and two shapes, all set in `chips.css`: a state (Open, Approved, Beta) is a pill with its words in bold, and a name (a branch) is a tag in the code font; their text is trimmed to its letters (`<Chip>`), so it sits in the middle. If the catalogue shows two things that should match but don't, that's worth fixing.

## Build installers for your platform

```bash
npm run tauri build
```

The installers end up in `src-tauri/target/release/bundle/`.

On Windows, the release build also wraps the NSIS installers in ForgeGIT's own setup (`src-tauri/setup/`): a small window in the app's style, with the terms of use (`TERMS.txt`), just for you or for everyone, and the folder, that runs the right installer silently. The automatic updates run it too. It carries two installers, named when it's built: `FORGEGIT_INSTALLER` (just for you) and `FORGEGIT_INSTALLER_ALL` (for everyone, `installMode: "perMachine"`). Built without them, it's the uninstall window: the release build installs it with the app as `forgegit-uninstall.exe`, and `src-tauri/windows/hooks.nsh` points the uninstall entry to it (it runs `uninstall.exe` silently; `QuietUninstallString` stays `uninstall.exe /S`). To work on its window, build the page and run it (it opens, but has nothing to install without them):

```bash
npm run setup:build
cargo run --manifest-path src-tauri/Cargo.toml -p forgegit-setup
```

## Test

```bash
cargo test --manifest-path src-tauri/Cargo.toml
```

The integration tests create small repositories with the `git` command, so git needs to be installed to run them (and Git LFS, for the LFS tests; they're skipped without it).

The tests for Codeberg and other Forgejo servers (`src-tauri/tests/forgejo.rs`) need a server, so a plain `cargo test` leaves them out. The `codeberg_` ones read a public repository on Codeberg, without signing in:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test forgejo -- --ignored codeberg_
```

The `server_` ones sign in to a Forgejo server and write to it: they open, review and merge pull requests, post checks and open issues. `.github/scripts/forgejo.sh` runs one in Docker, on Linux, with a certificate from a test authority it adds to the system's certificates, and its name in `/etc/hosts` (so it's meant for a throwaway computer, as the checks run it), and prints its address and two people's access tokens as `FORGEGIT_FORGEJO_HOST`, `FORGEGIT_FORGEJO_TOKEN` and `FORGEGIT_FORGEJO_REVIEWER_TOKEN` to export. Git keeps the tests' sign-ins in a file of their own, never in your credential helper. Then:

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test forgejo -- --ignored server_
```

Bitbucket Cloud has no server to run, so `src-tauri/tests/bitbucket.rs` runs a stand-in for its API that answers with replies recorded from Bitbucket (in `src-tauri/tests/bitbucket/`, with the names changed) and checks what the app sent it, from signing in to merging, and its tasks, drafts, reviewers, forks and a failed pipeline (its graph, its step's log and running it again), and the same pipeline stopped instead. A debug build talks to it through `FORGEGIT_BITBUCKET_API`, which a release build ignores. It's part of a plain `cargo test`. The tests against bitbucket.org itself are in `src-tauri/tests/bitbucket_live.rs`: the `bitbucket_` ones read public repositories without signing in (pull requests, a pipeline's steps, a fork compared with git), and the `account_` one signs in to an account and writes to one of its repositories (a branch, a pull request, comments, a task, a draft and a merge). With Pipelines turned on in that repository, it also pushes a `bitbucket-pipelines.yml` whose step fails on purpose, on its `forgegit-test/` branches only, waits for it, reads why it failed and runs it again, stopping that second run at once to save the workspace's build minutes (50 a month on Bitbucket's free plan); that needs the token's `write:pipeline:bitbucket` scope. When Bitbucket pauses the pipeline, as it does once the build minutes are used up, the test says so and leaves that part. It needs the account's email, an API token with the scopes the sign-in dialog lists, and the repository, as `BITBUCKET_TEST_EMAIL`, `BITBUCKET_TEST_TOKEN` and `BITBUCKET_TEST_REPO` (like `northwind/sandbox`), and does nothing without them. The checks run them after each merge into `develop`, with the repository's secrets of those names (and its variable, for the repository).

```bash
cargo test --manifest-path src-tauri/Cargo.toml --test bitbucket_live -- --ignored
```

The TypeScript types for what the commands take and give back, and for the events, are made from the Rust types: `src/api/generated.ts`, which a test in `src-tauri/src/bindings.rs` writes, so the two sides can't drift apart. When you change a Rust type the interface sees, `cargo test` brings the file up to date and fails once, so the change shows up to commit; `npx tsc --noEmit` then shows what it means for the interface. A type to add derives `TS`, and if a command returns or takes it, goes in the list in `bindings.rs` (the types it uses are found by themselves). TypeScript can't know two things serde does, so they're marked: a field the backend leaves out when it's empty (`skip_serializing_if`) takes `#[ts(optional)]`, and in a type only the interface sends, a field it may leave out takes `#[ts(optional = nullable)]` (an `Option`) or `#[ts(as = "Option<_>", optional)]` (one with a serde default).

The interface's own logic has tests too:

```bash
npm test
```

ESLint checks the interface's code, with React's rules of hooks:

```bash
npm run lint
```

A smoke test clicks through the main parts of the app in Chromium, on fresh demo repositories (it needs Playwright, see [tools/preview](../tools/preview/README.md)). Its steps are in `tools/preview/smoke/steps`, a file for each area of the app, which run three at a time, each in a browser of its own on fresh demos; a file that fails is run once more, and passes as flaky if it passes then. `npm run preview:smoke -- --browser webkit` runs it in WebKit, Safari's engine, which draws the Mac app's window:

```bash
npm run preview:smoke
```

End-to-end tests drive the real desktop app (its backend, its permissions and its window, not the browser preview) through WebDriver, on fresh demo repositories with a temporary home folder, so your own settings aren't touched. They run on Linux and Windows (macOS has no WebDriver for the app's web view); the checks run them on Windows. On your computer, they need [tauri-driver](https://v2.tauri.app/develop/tests/webdriver/) and the platform's WebDriver, once:

```bash
cargo install tauri-driver --locked
```

On Debian and Ubuntu, also the WebKit WebDriver (and `xvfb-run` from the `xvfb` package, to run them without a screen):

```bash
sudo apt install webkit2gtk-driver xvfb
```

On Windows, `msedgedriver.exe` matching the version of WebView2 (which is Edge's), on the `PATH`: `.github/scripts/edge-driver.sh` downloads it, as the checks do. Then:

```bash
npm run e2e
```

That builds the app first; `npm run e2e -- --no-build` tests the one already built. When a step fails, a screenshot of the window goes into `tools/e2e/output/`.

The checks run them on Windows, and keep a screenshot of each step that failed as the run's `desktop-test-failures` artifact.

## Translations

The interface's words are in `src/i18n/locales/en.json`, by key, and each other language's in a file of its own beside it; the code asks for them with `t("area.name")` (or `tx()` for a phrase with something drawn in it, like a link), never writes them itself. `src/i18n/locales/README.md` says how to add a language. `npm run i18n:check` runs the translation tests, which `npm test` runs too: each language has every phrase English has and no others, with the same placeholders; English has every phrase the code uses and none it doesn't; and no words are written straight into the interface's code (`src/i18n/hardcoded.test.ts`). Git runs in English whatever the language (`LANGUAGE=en`), as the app reads what it says. The backend's own messages are in English for now.

## Branches

- **`develop`** is where work comes together. Make a branch from it for each change, and open pull requests into it.
- **`main`** is what's been released. It only changes through a pull request from `develop`, when a release is made.

Merge every pull request with **Create a merge commit**, never squash or rebase. Those copy the commits instead: a branch merged that way looks unmerged in the graph, and between `develop` and `main` the two would drift apart, so the next release's pull request would show old changes again.

Before merging a pull request into `develop`, rebase its branch onto the latest `develop` and push it (with `--force-with-lease`). The branch then starts from the tip of `develop`, and the history shows each change as a short loop that joins straight back in. If its checks had passed and the rebase had no conflicts, merge it straight away: there's no need to wait for them to run again, since each merge into `develop` is checked again as merged (see below). Pull requests from `develop` into `main` aren't rebased.

Every pull request into `develop` or `main` runs the **Checks** workflow (`.github/workflows/checks.yml`): types, lint and unit tests; Rust formatting, clippy and tests on Linux, macOS and Windows; the smoke test, in Chromium on Linux and in WebKit on a Mac; and the desktop end-to-end tests on Windows. They run on GitHub's standard runners, which are free for public repositories. Its first job, **What changed**, checks that every workflow's shell scripts read as bash (`.github/scripts/check-workflows.py`: a script is otherwise only read when its step runs, some only on a release), and decides what runs. A pull request that only changes documentation (Markdown, `docs/`, the issue forms, the licence) skips all of them. One that changes nothing on the Rust side (`src-tauri/`, the types made from it in `src/api/generated.ts`, `package.json`, the workflow and its scripts) skips the Rust jobs, which take longest (Windows about 15 minutes); the smoke test still builds the Rust side on Linux. Each merge into `develop` runs the checks again as merged, with the same choices. Each merge has its own run, which the next merge doesn't cancel: otherwise a documentation-only merge straight after a code one would cancel the code's run, then skip everything itself. The Linux jobs install their system libraries with `.github/scripts/linux-libraries.sh`, which tries again with mirrors outside ubuntu.com (kernel.org's) when Ubuntu's can't be reached. A pull request into `main` also checks that it's ready to release (see below). A ruleset on `develop` and `main` makes the checks required, so a pull request merges only once they pass. Every job in the workflows has a time limit of about twice its longest run (30 minutes for the Rust checks, 45 for building the installers, which can take twice as long without their cache), so one that hangs stops and frees its runner, instead of holding it, and the queue behind it, for GitHub's six hours.

## Release

The **Build** workflow (`.github/workflows/build.yml`) makes the installers:

- **macOS:** `.dmg` with a universal app (Apple Silicon and Intel)
- **Windows:** `-setup.exe`, ForgeGIT's own setup, which the automatic updates run too: `_x64-setup.exe`, and `_arm64-setup.exe` for Windows on ARM, built on an ARM runner (`windows-11-arm`)
- **Linux:** `.AppImage` (`_amd64`, and `_aarch64` for ARM, built on Ubuntu 22.04's ARM runner), built on Ubuntu 22.04 (an AppImage runs where the C library is as new as the one it was built with, or newer), which the automatic updates replace. A copy of ForgeGIT built from source isn't offered updates (`src-tauri/src/updates.rs`).

Every merge into `develop` (but one of only documentation or the website) is a **beta**: the installers are signed for updates and published as a GitHub pre-release, like `v0.3.0-beta.4`, with what was merged since the beta before. GitHub's latest release skips pre-releases, so only the copies of ForgeGIT that get betas are offered it (**About ForgeGIT → Get beta versions**): they read `beta/latest.json` from the `updates` branch, the beta channel, which each new beta and each new release points at itself if it's newer than what it offered (`.github/scripts/beta-channel.sh`). It's a file on a branch, not a release's, because it changes, and a published release's files can't once releases are immutable (copies of 0.17.0 and earlier read the release tagged `beta`, kept in step while GitHub lets it change). Betas, like releases, are made as drafts with all their files, then published. The newest five betas are kept. Each installer of a beta or a release is attested as it's built (`actions/attest`): a signed record that the Build workflow made it from that commit, which `gh attestation verify <file> -R carlos-bsa/forge-git` checks. To try a branch before it's merged, start a build by hand: **Actions → Build → Run workflow**, and choose the branch, then download the installers from the run's **Artifacts**. These aren't signed for updates, so they install by hand but aren't offered as an update.

Nobody sets the version by hand: it's worked out from the pull requests merged into `develop` since the last release (`.github/scripts/next-version.mjs`). Each pull request into `develop` gets one label for its kind of change, and the **Labels** check asks for it:

| Label | The next release |
| --- | --- |
| `fix` (fixes and other small changes) | 0.2.0 → 0.2.1 |
| `feature` | 0.2.0 → 0.3.0 |
| `breaking` | 0.2.0 → 1.0.0 |

Dependabot's pull requests (`.github/dependabot.yml`: security fixes as they come, and a weekly round of version updates) are labelled `fix` already.

The biggest change since the last release decides, once: two features and a fix after 0.2.0 make 0.3.0. Betas are named after the release they lead to and the number of pull requests merged since the last one, like `0.3.0-beta.3`, so About shows which beta it is, the next beta counts as newer, and so does the release they lead to. Before the first release, the version is the one in `package.json`. The version in the other files (`Cargo.toml`, `tauri.conf.json`) is only for builds on your own computer.

A merge into `main` makes a release. To make one:

1. In a pull request into `develop` as usual, write the release's notes in `docs/release-notes/v<version>.md` (like `v0.5.0.md`): the latest beta shows the version, like `0.3.0-beta.3` for 0.3.0. They become the release page's notes, What's New shows them in the app after the update, and the update window shows them up to the `<!-- release page only -->` comment (put install steps and the like after it).
   - **Every item under New needs a picture of it working:** a short recording made with `npm run preview:clips -- v<version>` from the scenes in `tools/preview/clips/v<version>.mjs` (see `tools/preview/README.md`), on its own indented line under the item, as `![what it shows](v<version>/<name>.webp)`. What's New shows it beside the item, and the release page under it; the update window leaves it out. The tests fail without one, or if one is over 400 KB.
   - **Check them** with `npm run preview:build && npm run release:check -- <version>` (`tools/release-check.mjs`), on the commit that has them. It does the checklist's checks that need no person:
     - What's New as the version shows it after updating from the one before, in both themes: each page, whether the window keeps its height, whether the recordings play, and any errors on the page. Each page's screenshot is saved, so you can read them.
     - The update window's notes, made as the release build makes them: every platform, stopping before Installing, without pictures.
     - The release page's pictures, linked at the commit.

     It ends with what it found, ready to go under the checklist's items, and fails if something needs putting right.
2. Open a pull request from `develop` into `main`, with the release checklist (`.github/release-checklist.md`) as its description. Its **Ready to release** check says which version merging it releases, and fails if that version's notes aren't there. It also lists the boxes on the checklist that aren't ticked, as warnings: they're reminders, and don't stop the release. It runs again whenever the description is edited.
   - Whoever prepares the release ticks what they've checked: the version, develop's latest checks (the smoke test in WebKit and the desktop end-to-end tests on Windows among them), the notes, the recordings, What's New in both themes, the update notes and release page, and develop's latest beta build.
   - The maintainer's items need real computers: the latest beta on Windows and on macOS, at the display scales they use.
   - Tick a box only once it's done, with a line under it saying how when that isn't obvious.
3. Merge it with **Create a merge commit**. The merge starts the Build workflow on `main`, which signs the installers with the key in the protected `release` environment (if the environment asks for approval, open the run, choose **Review deployments**, tick **release** and approve).
4. When it finishes, the release is published on its own: it's made as a draft with the installers attached, given its `latest.json`, then published, so nobody is offered it before it can be installed. From then on, ForgeGIT offers the update to everyone running an older version, and to the copies that get betas. Publishing tags the release, and the next version counts from there. Betas count from it as soon as it's merged: a pull request merged into `develop` while the release is being built gets a beta of the version after it. A feature merged then, after 0.3.0, is `0.4.0-beta.1`, not `0.3.0-beta.5`, which copies on 0.3.0 would never be offered.
5. The last step of the build checks what was published, the way ForgeGIT sees it (`.github/scripts/check-release.sh`): the release is the latest one, its `latest.json` is this version's and every platform's file downloads, the update window's notes have no pictures, and the pictures on the release page load. If it fails, the release is out but something in it needs fixing; the run's errors say what.

If a release build fails, nothing is published: **Re-run failed jobs** on its run, or start **Build** by hand on `main`. A draft of the same version is replaced, and a version that's already been published is never built again.

Each release is also published in the releases-only repository `carlos-bsa/forge-git-releases` (another with the `UPDATE_REPO` Actions variable), one per app so its latest release is always ForgeGIT's, with its own `latest.json` linking its own files. Publishing there needs the `RELEASES_TOKEN` secret: a fine-grained token with Contents read and write on that repository (`GITHUB_TOKEN` can't write to another repository). Without it, the release is only published here, and installed copies fall back to it. The releases repository is public, so the updater reads it without a token, and needs one commit (a README) for the tags.

ForgeGIT finds new versions by reading `latest.json` from the latest release (`plugins.updater.endpoints` in `src-tauri/tauri.conf.json`: the releases repository's, then this one's), or, for betas, from the beta channel first (`src-tauri/src/updates.rs`), and installs them only if they're signed with the key whose public half is `plugins.updater.pubkey` there. A fork that publishes its own releases needs to change all three.

The private key lives in the `release` environment's secrets (which `main` and `develop` can use: betas are signed too), as `TAURI_SIGNING_PRIVATE_KEY` (and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, if it has a password). Without them, builds still work, but they can't be installed as updates. To make a new key pair:

```bash
npm run tauri signer generate -- -w ~/.tauri/forgegit.key
```

Then save the private key in the environment:

```bash
gh secret set TAURI_SIGNING_PRIVATE_KEY --env release < ~/.tauri/forgegit.key
```

and put the public key in `tauri.conf.json`. Apps signed with the old key can't install updates signed with a new one, so they need to be reinstalled by hand once.

### Code signing on Windows

The Windows files are code-signed by [SignPath](https://signpath.io), with SignPath Foundation's certificate for open-source projects (the policy is on the website, `site/code-signing.html`). The Build workflow sends them to SignPath from each Windows job, a layer at a time, as each is put inside the next:

1. the program (`forgegit.exe`) and the uninstall window (`forgegit-uninstall.exe`);
2. the two installers made around them (just for you, and for everyone on the PC);
3. the setup that carries the installers, which is what people download. It's signed for updates after this, so the update signature covers SignPath's.

What SignPath may sign is the project's artifact configuration, kept in `.github/signpath/artifact-configuration.xml`: only those files, named so, with ForgeGIT's name and the build's version in them. It's pasted into the SignPath project (Artifact Configurations → the default one → Edit). Change both together: SignPath refuses a request that doesn't match.

The token SignPath's CI user signs in with is the `SIGNPATH_API_TOKEN` repository secret.

For now it signs only with SignPath's test certificate, which Windows doesn't trust, when a build is started by hand: **Actions → Build → Run workflow**, with **Sign the Windows files with SignPath's test certificate** ticked. Releases will be signed with the real certificate, once SignPath has issued it, and each signing request will need the maintainer's approval in SignPath.

The NSIS installers' own `uninstall.exe`, which the uninstall window runs, isn't signed: the installer writes it out as it installs.

### Third-party notices

`THIRD_PARTY_NOTICES.txt` lists the licence of every Rust crate and npm package that goes into the app, and is installed with it (Help → Third-Party Licences opens it). The Build workflow makes it afresh before building; to update the copy in the repository after changing dependencies:

```bash
npm run notices
```

## Website

The website is in `site/`: plain HTML, CSS and JavaScript, with no build step. Its fonts, logo and two pictures are in `site/assets/`; the only thing it asks for elsewhere is the latest release's list of files, from GitHub's API, for the download buttons. Open `site/index.html` in a browser to see it, or serve the folder with `python3 -m http.server --directory site`. It's dark only, follows the system's reduced motion setting, and its demos show made-up people and repositories, like the preview's.

The Website workflow (`.github/workflows/website.yml`) publishes it on GitHub Pages on every merge into develop, every day, after a release is built, or when it's run from the Actions tab. Each time, it draws the README's badges (`.github/scripts/badges.mjs`, with shields.io's library, badge-maker) as SVG files in `site/badges/`: the latest release, how many times the installers were downloaded (by hand or by automatic updates, but not the update checks), the stars, how long ago develop last changed, and the ones that don't change (licence, systems, what it's built with). The README shows them from the website rather than from shields.io, whose badges often fail to load on GitHub: GitHub's image proxy gives up waiting for them. If GitHub's API doesn't answer, nothing is published, and the site and the badges stay as they were. The site is packed in one job (Pack) and published in another (Publish): when publishing fails, as it sometimes does when GitHub can't yet find what was just packed, **Re-run failed jobs** publishes what was packed. Packing it twice in the same run would leave Pages two copies, and it publishes neither. Pages has to be switched on once, in the repository's Settings, Pages, Source: GitHub Actions; until then the workflow says so and publishes nothing. Each download button downloads its system's file from the latest release (the processor's, for Windows and Linux), found by its name: `_universal.dmg`, `_x64-setup.exe`, `_arm64-setup.exe`, `_amd64.AppImage` or `_aarch64.AppImage` at the end (`site/site.js`). So a release needs no change to the site, unless those names change. When GitHub can't be reached, the buttons go to the release's page.

## Project layout

| Path | What it does |
| --- | --- |
| `src-tauri/src/repo/` | Reads commits, branches, tags, changed files, the reflog and worktrees with gix |
| `src-tauri/src/graph.rs` | Gives each commit a lane and works out the lines to draw in each row |
| `src-tauri/src/actions/` | Runs git for everything that changes the repository, one module per area (branches, history, stashes, conflicts, Git LFS, worktrees, backups, …). `describe.rs` says what each action is like, for the frontend: its progress bar's words, whether it can be stopped, run again with changes put aside, or rewrites history, and what undoes it (which comes back with its outcome) |
| `src-tauri/src/git/` | Runs the user's git: progress and cancel, Git LFS progress, the activity log, credentials |
| `src-tauri/src/commands/` | The commands the frontend calls. `list.rs` lists each one once, with its arguments and result: the app's handler, the preview's backend and the TypeScript types of every call (`Commands` in `src/api/generated.ts`, which `invoke` in `src/api/invoke.ts` checks calls against) are made from it. A new command goes in `mod.rs` and in the list; the tests say what's missing |
| `src-tauri/src/error/` | The error every command can return: its message, and the kind of failure it is when the app knows (a rejected push, a hook that stopped a commit, changes in the way, …), said where the app makes it or recognised from git's message (`kind.rs`). The frontend explains a failure and offers its fix from the kind, never from the message's words (`src/lib/explainError.ts`); a command's failure reaches it as an `AppError` (`src/api/invoke.ts`) |
| `src-tauri/src/bindings.rs` | Makes `src/api/generated.ts`, the TypeScript types of what the commands take and give back, from the Rust ones (a test) |
| `src-tauri/src/github/` | Open pull requests and their checks, opening one and reading one in full; signing in |
| `src-tauri/src/gitlab/` | The same for merge requests on GitLab and their pipelines |
| `src-tauri/src/requests.rs` | Pull and merge requests in the app, whichever site the repository is on |
| `src-tauri/src/reviews.rs` | A request's conversation, reviewing, commenting on and merging it (GitHub's and GitLab's sides in their folders) |
| `src-tauri/src/issues.rs` | Issue trackers: GitHub and GitLab issues, Jira and Linear |
| `src-tauri/src/textures.rs` | Reads textures the window can't show (Photoshop, Targa, DDS, OpenEXR, TIFF, HDR, Blender's and Unreal's previews) into PNG previews |
| `src-tauri/src/codeowners.rs` | Reads `CODEOWNERS`: who owns which files |
| `src-tauri/src/ci.rs` | CI for any commit on GitHub or GitLab: each one's state, its checks or jobs, re-running failed ones |
| `src-tauri/src/apps.rs` | Finds the editors and terminals installed, and opens a repository or file in one |
| `src-tauri/src/unreal.rs` | Names Unreal actors saved in their own files, from their asset registry tags |
| `src-tauri/src/locks.rs` | Lists Git LFS file locks, telling yours from everyone else's |
| `src-tauri/src/diagnostics.rs` | What **Copy Diagnostics** shows |
| `src-tauri/src/problems.rs` | The problems log (the window's errors, WebKit's web content process stopping), loading the window again when it stops, and copies of macOS's crash reports |
| `src-tauri/src/links.rs` | Turns remote addresses into web pages (GitHub, GitLab, …) |
| `src-tauri/src/updates.rs` | Finds, downloads and installs new versions from the GitHub releases |
| `src-tauri/tests/` | Integration tests, one file per area, on throwaway repositories |
| `src-tauri/examples/headless.rs` | The app's commands without a window, for the browser preview: the same functions, from the command list, except the few that need the app itself (its window, its events, the files it's installed with), which have their own versions here or a fake in `tools/preview/shim.js` |
| `src/App.tsx` | Connects the parts: the tabs, the open repository or the start screen, and what opens over them |
| `src/app/` | The app's state, in hooks (the open repository, tabs, selection, search, highlighting, actions, per-repository settings, …), and its screens, menus, command palette and dialogs |
| `src/api/` | The commands the frontend calls, one file per area; the shapes of what they take and give back are in `generated.ts`, made from the Rust types (see [Test](#test)) |
| `src/menus/` | The right-click menus of commits, branch and tag labels and the sidebar |
| `src/components/` | The interface: the commit list (only the rows on screen are rendered; its layout, header, rows and canvases in `commitList/`), the sidebar (`sidebar/`), the changes panel (`worktree/`), the details panel, the dialogs, … |
| `src/components/ui/` | The parts the interface is built from: `Button`, `Switch`, `Field` and `Chip` |
| `src/catalogue/` | The catalogue page (`?catalogue`): the building blocks together, dark and light |
| `src/lib/` | Logic without an interface (search, selection, undo, paths, diagnostics, …), with its tests |
| `src/i18n/` | The interface's words: `t()` and `tx()`, the language in use and the pickers' choices, and each language's phrases in `locales/` (see [Translations](#translations)) |
| `site/` | The website, published on GitHub Pages (see [Website](#website)) |
| `src/styles/` | The styles, an area per file, applied in the order `src/styles.css` lists them. `theme.css` holds the colours and themes, and the scales for text (`--type-xs` to `--type-4xl`), corners (`--radius-xs` to `--radius-pill`) and space (`--space-2` to `--space-96`): sizes, corners, padding, margins and gaps use those steps, never their own pixels, which a test checks (`src/lib/styles.test.ts`). An offset that lines something up with something else can stay in pixels, with its reason in a comment beside it. Colours come from `theme.css` too; one that's the same in every theme on purpose has its reason beside it, which the same test checks. Keyboard focus shows the same ring everywhere (`--focus-ring`), which `src/lib/focus.test.ts` checks. Words on controls are trimmed to their capitals (`.button-label`, which `Button` and `labelled()` in `ui/Button.tsx` add), so they sit in the middle; the smoke test checks every control on its screens, at 100% to 200% (`tools/preview/aligned.mjs`). Browsers draw letters on whole screen pixels, so the words' box is their capitals' height in whole pixels (`--cap-pixels`), and a control with words at `--type-sm` or `--type-base` is an odd number of pixels tall, at `--type-xs` an even number; the smoke test and the desktop tests on Windows check that in a screenshot at 100% (`tools/e2e/centred.mjs`) |
| `tools/preview/` | The browser preview, demo repositories and the smoke test |
| `tools/e2e/` | End-to-end tests of the desktop app, through tauri-driver and WebDriver |
| `tools/icons/` | Renders the app icon, light and dark, at every size |

The app icon comes in a light and a dark version, and the app shows the one that matches its theme while it runs (in the Dock on macOS, on the taskbar elsewhere); the installed app carries the light one. Both are the same: a white Inter G over a gold bar on a charcoal tile with a gold rim, in the style of SiteMan's icon, in `src-tauri/icons/app-icon.svg` and `app-icon-dark.svg` (edited by hand), rendered at every size with Chromium. The same G is drawn in code by `Logo` (`src/components/Icons.tsx`) and the setup window (`src-tauri/setup/ui/setup.ts`). The macOS icon keeps Apple's margins around the tile; the Windows and Linux ones fill their square, so they're as big as they can be in a taskbar:

```bash
node tools/icons/render.mjs
```

The in-app logo (`Logo` in `src/components/Icons.tsx`, which the loading animation in `Loader.tsx` also draws from) is the same drawing, with or without its tile, and so are the Windows setup's (`src-tauri/setup/ui/setup.ts`) and the website's (`site/assets/logo.svg`, and the marks in `site/index.html`); change them together.
