// A stand-in for Tauri in an ordinary browser, loaded before the app by the preview server.
// The app's own commands go to the server, which runs them with the app's Rust code; the
// rest (dialogs, links, notifications, the window, updates) is faked here.
//
// Scripts can set `window.__PREVIEW__` before the page loads to steer the fakes:
//   pick           what the file / folder picker returns (a path, a list of them, or null);
//                  without it, the picker asks with a prompt
//   pullRequests   the pull requests to show, instead of asking GitHub; with it, opening
//                  one is faked too, and their details come from pullRequestDetails (by
//                  number), their comments from conversations (by number), and the new
//                  pull request dialog from newRequest; commenting, reviewing and merging
//                  change those
//   update         an update to offer, like { version: "0.2.0", notes: "…", date: null }
//   github         a stand-in GitHub sign-in, like { account: null, browserSignIn: true },
//                  instead of git's real credential helper; with forks, your forks too, as
//                  [{ fork, status, sync }] (demo.mjs's demoForks), syncing changes them.
//                  gitlab and forgejo take forks the same way (demoForksElsewhere), shown
//                  when they're signed in
//   bitbucket      a stand-in Bitbucket sign-in, like { account: null, repos: [AccountRepo] };
//                  the token "bad" isn't accepted, one ending in "-gcm" signs in with a
//                  note that Git Credential Manager didn't keep it for git; with forks, its
//                  forks too, as github's (shown when GitHub's are faked)
//   issues         a stand-in issue tracker: { all: [issues], mine: [their keys], user },
//                  instead of asking Jira, Linear, GitHub or GitLab
//   recentRequests the pull requests Team activity counts, instead of asking GitHub
//   checkLog       why a failed check failed (a CheckLog), instead of the demo's loudness log
//   wsl            where repositories are inside WSL, as their snapshots say it (a
//                  WslRepository, like { distro: "Debian", path: "/home/sam/notebook",
//                  git: "2.47.3" }), as if they were there
// and read what happened from it afterwards: opened (links and revealed files), notified.
(() => {
  const preview = (window.__PREVIEW__ = {
    pick: undefined,
    pullRequests: undefined,
    update: null,
    opened: [],
    notified: [],
    ...(window.__PREVIEW__ || {}),
  });

  // Events: Tauri calls back through functions registered with transformCallback.
  const callbacks = new Map();
  const listeners = new Map();
  let nextCallback = 1;
  const emit = (event, payload) => {
    for (const id of listeners.get(event) || []) callbacks.get(id)?.({ event, id, payload });
  };
  preview.emit = emit;
  new EventSource("/__preview/events").onmessage = (message) => {
    const { event, payload } = JSON.parse(message.data);
    emit(event, payload);
  };

  // Leaving the page (choosing a language reloads the window) cancels the requests still
  // under way. WebKit rejects them, and the page reports those as unhandled errors on its way
  // out, though nothing is left to care. The cancelling can come seconds after beforeunload,
  // while the preview server is busy answering the new page, so it isn't told by the time:
  // a request that gets no answer at all (a TypeError, where the server, on this computer,
  // would otherwise have answered with a status) was cut off by the page going, and never
  // answers.
  const server = async (command, args) => {
    let reply;
    try {
      const response = await fetch("/__preview/invoke", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-ForgeGIT-Preview": "1" },
        body: JSON.stringify({ command, args }),
      });
      if (!response.ok) throw `The preview server said ${response.status}`;
      reply = await response.json();
    } catch (error) {
      if (error instanceof TypeError) return new Promise(() => {});
      throw error;
    }
    if ("err" in reply) throw reply.err;
    return reply.ok;
  };

  const pick = (options = {}) => {
    if (preview.pick !== undefined) return preview.pick;
    const answer = window.prompt(options.title || (options.directory ? "Folder" : "File"), options.defaultPath || "");
    if (!answer) return null;
    return options.multiple ? answer.split(",").map((path) => path.trim()) : answer;
  };

  // Downloading an update: progress, then ready. Restarting waits while preview.gitBusy is
  // set, as the app waits for git, and is stopped by stop_update_restart.
  const downloadUpdate = () =>
    new Promise((resolve) => {
      const total = 18_000_000;
      let downloaded = 0;
      const timer = setInterval(() => {
        downloaded = Math.min(total, downloaded + 3_000_000);
        emit("update-progress", { downloaded, total });
        if (downloaded >= total) {
          clearInterval(timer);
          preview.downloaded = true;
          resolve(null);
        }
      }, 300);
    });
  const restartToUpdate = () =>
    new Promise((resolve) => {
      preview.stopRestart = false;
      const timer = setInterval(() => {
        if (preview.stopRestart) {
          clearInterval(timer);
          resolve(false);
        } else if (!preview.gitBusy) {
          clearInterval(timer);
          preview.installed = true;
        }
      }, 100);
    });

  /** Any token but "bad" signs in, as a made-up user, after a moment. */
  // Signed in already: the token is another account's (Maya's work one), which joins `others`.
  const fakeSignIn = (token) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        if (token === "bad") return reject("GitHub didn't accept that token. Check that it was copied whole and hasn't expired.");
        if (preview.github.account && preview.github.account.login !== "maya-acme") {
          const work = { login: "maya-acme", name: "Maya Chen" };
          preview.github.others = { ...preview.github.others, [work.login]: work };
          return resolve(work);
        }
        preview.github.account = { login: "maya-chen", name: "Maya Chen" };
        resolve(preview.github.account);
      }, 400),
    );
  /** One of your GitHub accounts, when faked: `login`'s (one of `others`), else the default one. */
  const fakeGitHubAccount = (login) => (login && login !== preview.github.account?.login ? (preview.github.others?.[login] ?? null) : (preview.github.account ?? null));
  /** Signing out of one: when it's the default, another becomes it. */
  const fakeGitHubSignOut = (login) => {
    const others = { ...preview.github.others };
    if (!login || login === preview.github.account?.login) {
      const [next] = Object.keys(others);
      preview.github.account = next ? others[next] : null;
      if (next) delete others[next];
    } else delete others[login];
    preview.github.others = others;
    return null;
  };
  /** The account a repository signs in as, when faked (`repoAccount`: a RepoAccount, with `access` by user). */
  const fakeRepoAccount = () => {
    const { access: _access, chosen: _chosen, ...account } = preview.repoAccount;
    return structuredClone(account);
  };

  /** Your forks, when faked: one by its name, its comparison, and syncing it (which changes it). */
  const allFakeForks = () => [...(preview.github?.forks ?? []), ...(preview.gitlab?.forks ?? []), ...(preview.forgejo?.forks ?? []), ...(preview.bitbucket?.forks ?? [])];
  const fakeFork = (fork) => allFakeForks().find((each) => each.fork.server === fork.server && each.fork.owner === fork.owner && each.fork.name === fork.name);
  /** Your forks on each server, as the backend lists them: GitHub, your GitLab server, your Forgejo ones, then Bitbucket. */
  const fakeForks = ({ gitlab, forgejo }) => {
    const on = (forge, server, site, signedIn, entries) => ({
      forge,
      server,
      site,
      signedIn,
      forks: signedIn ? (entries ?? []).filter((each) => each.fork.server === server).map((each) => structuredClone(each.fork)) : [],
      error: null,
    });
    return {
      servers: [
        on("gitHub", "github.com", "GitHub", Boolean(preview.github.account), preview.github.forks),
        on("gitLab", gitlab, "GitLab", Boolean(preview.gitlab?.account), preview.gitlab?.forks),
        ...forgejo.map((host) => on("forgejo", host, forgejoName(host), Boolean(preview.forgejo?.accounts?.[host]), preview.forgejo?.forks)),
        on("bitbucket", "bitbucket.org", "Bitbucket", Boolean(preview.bitbucket?.account), preview.bitbucket?.forks),
      ],
    };
  };
  const fakeForkStatus = (fork) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        const entry = fakeFork(fork);
        if (!entry) return reject(`${fork.site} didn't compare it with ${fork.parent.owner}/${fork.parent.name} (Not Found).`);
        resolve(structuredClone(entry.status));
      }, 150),
    );
  const fakeSyncFork = (fork) =>
    new Promise((resolve) =>
      setTimeout(() => {
        const entry = fakeFork(fork);
        (preview.syncedForks ??= []).push(fork.server === "github.com" ? `${fork.owner}/${fork.name}` : `${fork.server}/${fork.owner}/${fork.name}`);
        const merges = fork.forge === "gitHub";
        const outcome = entry.sync ?? (entry.status.new === 0 ? "upToDate" : entry.status.own > 0 ? (merges ? "merged" : "refused") : "fastForward");
        if (outcome === "fastForward" || outcome === "merged") entry.status = { new: 0, own: entry.status.own + (outcome === "merged" ? 1 : 0), commits: [] };
        const message =
          outcome === "conflict"
            ? "There are merge conflicts"
            : outcome === "refused"
              ? `It has commits of its own, so it can't move straight on to the original's, and ${fork.site} can't merge them by itself. Merge ${fork.parent.owner}/${fork.parent.name} into it in a clone.`
              : fork.syncBy === "git"
                ? `Pushed ${fork.parent.owner}/${fork.parent.name}'s ${fork.parent.branch} to ${fork.branch}.`
                : `Successfully fetched and ${outcome === "merged" ? "merged" : "fast-forwarded"} from upstream ${fork.parent.owner}:${fork.parent.branch}.`;
        resolve({ outcome, message });
      }, 400),
    );

  /** The same for GitLab. */
  const fakeGitLabSignIn = (token) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        if (token === "bad") return reject("GitLab didn't accept that token. Check that it was copied whole and hasn't expired.");
        preview.gitlab.account = { username: "maya.chen", name: "Maya Chen" };
        resolve(preview.gitlab.account);
      }, 400),
    );

  /**
   * Forgejo servers, when they're faked: preview.forgejo is { accounts: { host: account },
   * repos: { host: [AccountRepo] } }. The token "bad" isn't accepted, and a server named
   * like "nothing.example" doesn't run Forgejo.
   */
  const forgejoName = (host) => (host === "codeberg.org" ? "Codeberg" : host);
  const fakeForgejoSignIn = ({ host, token }) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        if (host.startsWith("nothing.")) return reject(`${host} doesn't answer as a Forgejo server does: check its name.`);
        if (token === "bad") return reject(`${forgejoName(host)} didn't accept that token. Check that it was copied whole and hasn't expired.`);
        const account = { username: "maya", name: "Maya Chen" };
        (preview.forgejo.accounts ??= {})[host] = account;
        (preview.forgejoSignIns ??= []).push(host);
        resolve(account);
      }, 400),
    );

  /** Bitbucket, when it's faked: an email and any token but "bad" sign in, as a made-up user. */
  const fakeBitbucketSignIn = ({ email, token }) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        if (token === "bad")
          return reject(
            "Bitbucket didn't accept that email and token. Check that the email is your Atlassian account's, and that the token was copied whole, is for Bitbucket, and hasn't expired.",
          );
        const gitNote = token.endsWith("-gcm")
          ? "Git Credential Manager didn't keep the token for git: it checks Bitbucket sign-ins in a way API tokens don't pass. Run git config --global credential.bitbucketValidateStoredCredentials false, then sign in again."
          : null;
        preview.bitbucket.account = { username: "maya-chen", name: "Maya Chen", email: email.trim(), picture: null, gitNote };
        resolve(preview.bitbucket.account);
      }, 400),
    );

  /** Pull requests, when they're faked: their details, and opening new ones. */
  const faking = () => preview.pullRequests !== undefined;
  const fakeDetails = ({ path, number }) => {
    const known = preview.pullRequestDetails?.[number];
    if (known) return withCommits(path, structuredClone(known));
    const pr = (preview.pullRequests || []).find((each) => each.number === number);
    if (!pr) return Promise.reject(`GitHub didn't show pull request #${number}: it isn't there.`);
    return {
      number,
      title: pr.title,
      url: pr.url,
      body: "",
      author: pr.author,
      state: pr.draft ? "draft" : "open",
      base: "main",
      branch: pr.branch,
      created: new Date().toISOString(),
      additions: null,
      deletions: null,
      files: null,
      comments: 0,
      mergeable: pr.draft ? null : "checking",
      reviews: [],
      checks: [],
      forge: pr.forge || "github",
    };
  };
  /**
   * A faked request's two commits, when the script didn't give them: as its site would say
   * them, the branch it goes into and its own branch, on its remote, as they are here. The
   * app reads its files from them.
   */
  const withCommits = async (path, details) => {
    if (details.baseSha && details.headSha) return details;
    const remote = (preview.pullRequests || []).find((pr) => pr.number === details.number)?.remote ?? "origin";
    const find = (name) => server("find_commit", { path, query: `${remote}/${name}` }).catch(() => null);
    const [baseSha, headSha] = await Promise.all([details.baseSha ?? find(details.base), details.headSha ?? find(details.branch)]);
    return { ...details, baseSha, headSha };
  };
  /** A request's conversation, made up when the script didn't give one. */
  const conversationOf = (number) => {
    preview.conversations = preview.conversations || {};
    preview.conversations[number] = preview.conversations[number] || { comments: [], you: "maya-chen", mergeMethods: ["merge", "squash", "rebase"], canRequestChanges: true, tasks: [] };
    return preview.conversations[number];
  };
  const later = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 300));

  // Why the demo's audio loudness check failed: its job's steps, and the end of its log.
  const DEMO_CHECK_LOG = {
    steps: [
      { name: "Set up job", state: "success", startedAt: null, finishedAt: null },
      { name: "Check out", state: "success", startedAt: null, finishedAt: null },
      { name: "Install ffmpeg", state: "success", startedAt: null, finishedAt: null },
      { name: "Check loudness", state: "failure", startedAt: null, finishedAt: null },
      { name: "Post Check out", state: null, startedAt: null, finishedAt: null },
    ],
    step: "Check loudness",
    lines: [
      ["command", "Run python tools/check_loudness.py --max -14"],
      ["plain", "Checking 214 sound files in Content/Audio"],
      ["plain", "  ok        Tavern/fire_crackle.wav      -18.2 LUFS"],
      ["plain", "  ok        Tavern/door_creak.wav        -16.9 LUFS"],
      ["plain", "  TOO LOUD  Tavern/door_slam.wav          -9.4 LUFS"],
      ["plain", "  TOO LOUD  Music/tavern_theme.ogg       -11.8 LUFS"],
      ["warning", "warning: Music/tavern_theme.ogg has no loudness tag"],
      ["plain", "212 of 214 files are at -14 LUFS or quieter"],
      ["error", "2 files are louder than -14 LUFS"],
      ["error", "Process completed with exit code 1."],
    ].map(([kind, text]) => ({ kind, text })),
    cut: true,
    missing: null,
    canRerun: true,
  };
  const say = (number, body, more = {}) => {
    const conversation = conversationOf(number);
    const id = `fake${conversation.comments.length + 1}`;
    conversation.comments.push({ id, author: conversation.you, body, created: new Date().toISOString(), review: null, path: null, line: null, side: null, outdated: false, hunk: null, thread: null, reply: false, ...more });
  };
  const fakeComment = ({ number, body, thread }) => {
    if (thread) {
      // After the thread's last comment.
      const comments = conversationOf(number).comments;
      const at = comments.map((comment) => comment.thread).lastIndexOf(thread) + 1;
      // On the line its thread is on, as GitHub says a reply is.
      const first = comments.find((comment) => comment.thread === thread);
      const where = { path: first?.path ?? null, line: first?.line ?? null, side: first?.side ?? null, outdated: first?.outdated ?? false };
      comments.splice(at, 0, { id: `fake${comments.length + 1}`, author: conversationOf(number).you, body, created: new Date().toISOString(), review: null, ...where, hunk: null, thread, reply: true });
    } else say(number, body);
    return later(thread ? "Replied" : "Commented");
  };
  /** A task ticked off, or not done again, by you. */
  const fakeSetTask = ({ number, task, done }) => {
    const found = conversationOf(number).tasks.find((each) => each.id === task);
    if (!found) return Promise.reject("Bitbucket couldn't tick the task off: it isn't there, or you can't see it.");
    Object.assign(found, { done, doneBy: done ? "Maya Chen" : null });
    return later(structuredClone(found));
  };
  const fakeReview = ({ number, verdict, body }) => {
    const state = { approve: "approved", requestChanges: "changesRequested", comment: "commented" }[verdict];
    say(number, body, { review: state });
    const details = preview.pullRequestDetails?.[number];
    if (details) {
      const you = conversationOf(number).you;
      details.reviews = [...details.reviews.filter((review) => review.author !== you), { author: you, state }];
    }
    return later({ approve: `Approved #${number}`, requestChanges: `Asked for changes to #${number}`, comment: `Reviewed #${number}` }[verdict]);
  };
  const fakeChange = ({ number, change }) => {
    const details = preview.pullRequestDetails?.[number];
    if (change.kind === "draft") {
      if (details) details.state = change.draft ? "draft" : "open";
      return later(change.draft ? `#${number} is a draft again` : `#${number} is ready for review`);
    }
    if (change.kind === "autoMerge") {
      if (details) details.autoMerge = change.on;
      return later(change.on ? `#${number} merges by itself once its checks pass` : `#${number} won't merge by itself`);
    }
    if (details) details.reviews = [...details.reviews, ...change.reviewers.map((name) => ({ author: name.replace(/^@/, ""), state: "requested" }))];
    return later(`Asked ${change.reviewers.join(", ")} to review #${number}`);
  };
  const fakeMerge = ({ number, options }) => {
    const details = preview.pullRequestDetails?.[number];
    if (details) Object.assign(details, { state: "merged", mergeable: null });
    preview.merged = { number, ...options };
    return later(`Merged #${number}${options.deleteBranch && details ? ` and deleted ${details.branch}` : ""}`);
  };
  const fakeCreate = ({ request }) =>
    new Promise((resolve, reject) =>
      setTimeout(() => {
        const list = preview.pullRequests || [];
        if (list.some((pr) => pr.branch === request.branch)) return reject(`GitHub didn't open it: A pull request already exists for example:${request.branch}.`);
        const number = Math.max(14, ...list.map((pr) => pr.number)) + 1;
        const pr = { number, title: request.title, url: `https://github.com/example/feast/pull/${number}`, remote: "origin", branch: request.branch, draft: request.draft, author: "maya-chen", checks: null, forge: "github" };
        preview.pullRequests = [...list, pr];
        preview.created = request;
        resolve(pr);
      }, 300),
    );
  const fakeRequestInfo = ({ branch }) => ({
    forge: "github",
    remote: "origin",
    bases: ["main"],
    base: "main",
    signedIn: true,
    onRemote: true,
    unpushed: 0,
    commits: [{ summary: `Work on ${branch}`, body: "" }],
    owners: [],
    ...(preview.newRequest || {}),
  });

  /** Commands that don't need the server, by name. */
  const local = {
    "plugin:event|listen": ({ event, handler }) => {
      listeners.set(event, [...(listeners.get(event) || []), handler]);
      return handler;
    },
    "plugin:event|unlisten": ({ event, eventId }) => {
      listeners.set(event, (listeners.get(event) || []).filter((id) => id !== eventId));
      return null;
    },
    "plugin:app|version": () => window.__PREVIEW_VERSION__ || "preview",
    "plugin:dialog|open": ({ options }) => pick(options),
    "plugin:dialog|save": ({ options }) => pick(options),
    "plugin:opener|open_url": ({ url }) => {
      preview.opened.push(url);
      window.open(url, "_blank", "noopener");
      return null;
    },
    "plugin:opener|reveal_item_in_dir": (args) => {
      preview.opened.push(`reveal:${JSON.stringify(args)}`);
      console.info("Reveal in the file manager:", args);
      return null;
    },
    "plugin:notification|is_permission_granted": () => true,
    "plugin:notification|request_permission": () => "granted",
    "plugin:notification|notify": ({ options }) => {
      preview.notified.push(options);
      console.info("Notification:", options);
      return null;
    },
    "plugin:window|is_maximized": () => false,
    "plugin:window|set_progress_bar": ({ value }) => {
      preview.taskbar = value;
    },
    "plugin:webview|set_webview_zoom": ({ value }) => {
      document.documentElement.style.zoom = String(value);
      return null;
    },
    check_for_update: () => (preview.update ? { ...preview.update, ready: Boolean(preview.downloaded) } : null),
    download_update: downloadUpdate,
    restart_to_update: restartToUpdate,
    stop_update_restart: () => {
      preview.stopRestart = true;
      return null;
    },
    issues: (args) => (preview.issues ? preview.issues.all.filter((issue) => args.keys.includes(issue.key)) : server("issues", args)),
    my_issues: (args) => (preview.issues ? preview.issues.all.filter((issue) => preview.issues.mine.includes(issue.key)) : server("my_issues", args)),
    tracker_status: (args) => (preview.issues ? { signedIn: Boolean(preview.issues.user), user: preview.issues.user ?? null } : server("tracker_status", args)),
    tracker_sign_in: (args) => (preview.issues ? ((preview.issues.user = "Maya Chen"), { signedIn: true, user: "Maya Chen" }) : server("tracker_sign_in", args)),
    tracker_sign_out: (args) => (preview.issues ? ((preview.issues.user = null), null) : server("tracker_sign_out", args)),
    // Writing commit messages with AI: steered by ai ({ key, models, written, delay }) when it's
    // set, for pictures; else the app's own backend (the smoke test runs a stand-in model server).
    ai_key: (args) => (preview.ai ? { kept: Boolean(preview.ai.key), ends: preview.ai.key ? preview.ai.key.slice(-4) : null } : server("ai_key", args)),
    ai_save_key: (args) => (preview.ai ? ((preview.ai.key = args.key), { kept: true, ends: args.key.slice(-4) }) : server("ai_save_key", args)),
    ai_forget_key: (args) => (preview.ai ? ((preview.ai.key = null), null) : server("ai_forget_key", args)),
    ai_models: (args) => (preview.ai?.models ? structuredClone(preview.ai.models) : server("ai_models", args)),
    write_commit_message: (args) =>
      preview.ai?.written
        ? new Promise((resolve) => setTimeout(() => resolve(structuredClone(preview.ai.written)), preview.ai.delay ?? 600))
        : server("write_commit_message", args),
    pull_requests: (args) => (faking() ? structuredClone(preview.pullRequests) : server("pull_requests", args)),
    recent_requests: (args) => (preview.recentRequests !== undefined ? structuredClone(preview.recentRequests) : server("recent_requests", args)),
    pull_request_details: (args) => (faking() ? fakeDetails(args) : server("pull_request_details", args)),
    request_conversation: (args) => (faking() ? structuredClone(conversationOf(args.number)) : server("request_conversation", args)),
    comment_on_request: (args) => (faking() ? fakeComment(args) : server("comment_on_request", args)),
    set_request_task: (args) => (faking() ? fakeSetTask(args) : server("set_request_task", args)),
    review_request: (args) => (faking() ? fakeReview(args) : server("review_request", args)),
    merge_request: (args) => (faking() ? fakeMerge(args) : server("merge_request", args)),
    create_pull_request: (args) => (faking() ? fakeCreate(args) : server("create_pull_request", args)),
    new_request_info: (args) => (faking() ? fakeRequestInfo(args) : server("new_request_info", args)),
    // CI for every commit: steered by ciStates ({ "<id prefix>": "success" | "failure" | "pending" })
    // and commitChecks (what a commit's details show).
    commit_states: ({ ids }) =>
      Object.fromEntries(
        ids.flatMap((id) => {
          const state = Object.entries(preview.ciStates || {}).find(([prefix]) => id.startsWith(prefix))?.[1];
          return state ? [[id, state]] : [];
        }),
      ),
    commit_checks: () => preview.commitChecks || { checks: [], canRerun: false, site: "GitHub" },
    // A commit's checks run by run, as graphs: steered by commitRuns.
    commit_runs: () => preview.commitRuns || { runs: [], others: [], canRerun: false, signedIn: false, site: "GitHub", url: null },
    change_request: (args) => (faking() ? fakeChange(args) : server("change_request", args)),
    // Running a commit's failed and cancelled checks again: what it says is steered by rerunSaid.
    rerun_failed_checks: ({ id }) => ((preview.reranChecks ??= []).push(id), preview.rerunSaid ?? "Running the failed jobs again"),
    // Why a check failed: steered by checkLog (a CheckLog), or the demo's loudness check.
    check_log: ({ url }) => ((preview.askedLogs ??= []).push(url), preview.checkLog || DEMO_CHECK_LOG),
    rerun_job: ({ url }) => ((preview.reranJobs ??= []).push(url), "Running the job again"),
    // Repositories as if they were inside WSL, when faked.
    open_repository: async (args) => {
      const snapshot = await server("open_repository", args);
      return preview.wsl ? { ...snapshot, wsl: structuredClone(preview.wsl) } : snapshot;
    },
    // A computer without git, or with an old one, when faked.
    git_install: () => preview.gitInstall ?? server("git_install", {}),
    look_for_git: () => preview.gitInstall ?? server("look_for_git", {}),
    install_command_line_tools: () => ((preview.opened ??= []).push("xcode-select --install"), null),
    github_status: (args) =>
      preview.github
        ? { account: fakeGitHubAccount(args.login), tokenRejected: false, canKeepToken: true, browserSignIn: Boolean(preview.github.browserSignIn) }
        : server("github_status", args),
    github_sign_in: (args) => (preview.github ? fakeSignIn(args.token) : server("github_sign_in", args)),
    github_sign_in_with_browser: () => (preview.github ? fakeSignIn("browser") : server("github_sign_in_with_browser", {})),
    github_sign_out: (args) => (preview.github ? fakeGitHubSignOut(args.login) : server("github_sign_out", args)),
    github_repositories: (args) =>
      preview.github
        ? fakeGitHubAccount(args.login)
          ? structuredClone(args.login && args.login !== preview.github.account?.login ? (preview.github.reposOf?.[args.login] ?? []) : (preview.github.repos ?? []))
          : []
        : server("github_repositories", args),
    // The account a repository signs in as, when faked; else the backend's (which asks no site with one account).
    repo_account: (args) => (preview.repoAccount ? fakeRepoAccount() : server("repo_account", args)),
    choose_repo_account: (args) =>
      preview.repoAccount ? { account: fakeRepoAccount(), chosen: Boolean(preview.repoAccount.chosen), access: [] } : server("choose_repo_account", args),
    repo_account_access: (args) =>
      preview.repoAccount
        ? new Promise((resolve) =>
            setTimeout(() => resolve(Object.entries(preview.repoAccount.access ?? {}).map(([user, access]) => ({ user, access }))), 300),
          )
        : server("repo_account_access", args),
    set_repo_account: (args) =>
      preview.repoAccount
        ? (Object.assign(preview.repoAccount, { user: args.account.user, chosenBy: "repository" }), fakeRepoAccount())
        : server("set_repo_account", args),
    your_forks: (args) => (preview.github ? fakeForks(args) : server("your_forks", args)),
    fork_status: ({ fork }) => (preview.github ? fakeForkStatus(fork) : server("fork_status", { fork })),
    sync_fork: ({ fork }) => (preview.github ? fakeSyncFork(fork) : server("sync_fork", { fork })),
    gitlab_status: (args) =>
      preview.gitlab
        ? { host: args.host, account: preview.gitlab.account ?? null, tokenRejected: false, canKeepToken: true, browserSignIn: Boolean(preview.gitlab.browserSignIn) }
        : server("gitlab_status", args),
    gitlab_sign_in: (args) => (preview.gitlab ? fakeGitLabSignIn(args.token) : server("gitlab_sign_in", args)),
    gitlab_sign_in_with_browser: (args) => (preview.gitlab ? fakeGitLabSignIn("browser") : server("gitlab_sign_in_with_browser", args)),
    gitlab_sign_out: (args) => (preview.gitlab ? ((preview.gitlab.account = null), null) : server("gitlab_sign_out", args)),
    gitlab_repositories: (args) => (preview.gitlab ? (preview.gitlab.account ? structuredClone(preview.gitlab.repos ?? []) : []) : server("gitlab_repositories", args)),
    forgejo_status: (args) =>
      preview.forgejo
        ? { host: args.host, account: preview.forgejo.accounts?.[args.host] ?? null, tokenRejected: false, canKeepToken: true }
        : server("forgejo_status", args),
    forgejo_sign_in: (args) => (preview.forgejo ? fakeForgejoSignIn(args) : server("forgejo_sign_in", args)),
    forgejo_sign_out: (args) => (preview.forgejo ? (delete preview.forgejo.accounts?.[args.host], null) : server("forgejo_sign_out", args)),
    bitbucket_status: () =>
      preview.bitbucket
        ? { account: preview.bitbucket.account ?? null, tokenRejected: Boolean(preview.bitbucket.tokenRejected), canKeepToken: true }
        : server("bitbucket_status", {}),
    bitbucket_sign_in: (args) => (preview.bitbucket ? fakeBitbucketSignIn(args) : server("bitbucket_sign_in", args)),
    bitbucket_sign_out: () => (preview.bitbucket ? ((preview.bitbucket.account = null), null) : server("bitbucket_sign_out", {})),
    bitbucket_repositories: () =>
      preview.bitbucket ? (preview.bitbucket.account ? structuredClone(preview.bitbucket.repos ?? []) : []) : server("bitbucket_repositories", {}),
    forgejo_repositories: (args) =>
      preview.forgejo
        ? preview.forgejo.accounts?.[args.host]
          ? structuredClone(preview.forgejo.repos?.[args.host] ?? [])
          : []
        : server("forgejo_repositories", args),
  };

  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
    transformCallback: (callback) => {
      const id = nextCallback++;
      callbacks.set(id, callback);
      return id;
    },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (command, args = {}) => {
      if (local[command]) return local[command](args);
      // Menus, window buttons and the like: nothing to do in a browser.
      if (command.startsWith("plugin:")) return null;
      return server(command, args);
    },
  };
})();
