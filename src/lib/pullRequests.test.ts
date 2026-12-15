import { describe, expect, it } from "vitest";
import type { RequestCheck, RequestDetails } from "../api";
import { anyRunning, byStart, forgeSite, opensWhy, rerunHint, rerunLabel, requestNoun, requestNumber, checkName, checksVerdict, checkTime, checkTimeline, formatSpan, runningScale, describeCheckProgress, describeMergeable, describeReviews, suggestRequest, formatElapsed, groupChecks, startedLater, summarizeChecks, titleFromBranch, whyHint, whyTitle } from "./pullRequests";

describe("suggestRequest", () => {
  it("uses a single commit's message", () => {
    expect(suggestRequest("fix/door", [{ summary: "Make the door creak", body: "It was silent." }])).toEqual({
      title: "Make the door creak",
      body: "It was silent.",
    });
  });

  it("lists several commits under a title from the branch", () => {
    const commits = [
      { summary: "Add a sync client", body: "" },
      { summary: "Retry failed requests", body: "Twice." },
    ];
    expect(suggestRequest("feature/sync-retry", commits)).toEqual({ title: "Sync retry", body: "- Add a sync client\n- Retry failed requests" });
    expect(titleFromBranch("main")).toBe("Main");
    expect(titleFromBranch("art/barber_v2")).toBe("Barber v2");
  });
});

describe("summarizeChecks", () => {
  it("counts the worst first", () => {
    const check = (state: "success" | "failure" | "pending" | null) => ({ name: "x", state, url: null, detail: null, startedAt: null, finishedAt: null, workflow: null, trigger: null });
    expect(summarizeChecks([check("success"), check("failure"), check("success"), check(null)])).toBe("1 failed, 2 passed, 1 skipped");
    expect(summarizeChecks([])).toBe("");
  });
});

describe("describeMergeable", () => {
  const details = (overrides: Partial<RequestDetails>): RequestDetails => ({
    number: 1,
    title: "t",
    url: "",
    body: "",
    author: "",
    state: "open",
    base: "main",
    branch: "fix/door",
    created: "",
    additions: null,
    deletions: null,
    files: null,
    comments: 0,
    mergeable: null,
    reviews: [],
    checks: [],
    forge: "github",
    baseSha: null,
    headSha: null,
    autoMerge: false,
    ...overrides,
  });

  it("says why it can't be merged", () => {
    expect(describeMergeable(details({ mergeable: "ready" }))).toEqual({ text: "Ready to merge into main", tone: "good" });
    expect(describeMergeable(details({ mergeable: "conflicts" }))?.tone).toBe("bad");
    expect(describeMergeable(details({ mergeable: "blocked", checks: [{ name: "test", state: "failure", url: null, detail: null, startedAt: null, finishedAt: null, workflow: null, trigger: null }] }))?.text).toBe(
      "Can't be merged yet: checks failed",
    );
    expect(describeMergeable(details({ mergeable: "blocked" }))?.tone).toBe("waiting");
    expect(describeMergeable(details({ mergeable: null }))).toBeNull();
  });
});

describe("describeReviews", () => {
  it("says who approved, who asked for changes and who it waits for", () => {
    expect(
      describeReviews([
        { author: "maya-chen", state: "approved" },
        { author: "lena-fischer", state: "commented" },
        { author: "sam-okafor", state: "requested" },
      ]),
    ).toBe("Approved by maya-chen · lena-fischer commented · waiting for sam-okafor");
    expect(describeReviews([{ author: "diego-ramos", state: "changesRequested" }, { author: "maya-chen", state: "requested" }])).toBe(
      "diego-ramos asked for changes · waiting for maya-chen",
    );
    expect(describeReviews([{ author: "a", state: "approved" }, { author: "b", state: "approved" }, { author: "c", state: "approved" }])).toBe("Approved by a, b and c");
    expect(describeReviews([])).toBeNull();
  });
});

describe("describeCheckProgress", () => {
  const check = (state: "success" | "failure" | "pending" | null) => ({ name: "x", state, url: null, detail: null, startedAt: null, finishedAt: null, workflow: null, trigger: null });
  it("counts passed, failed and running checks, not skipped ones", () => {
    expect(describeCheckProgress([check("success"), check("success"), check("pending"), check(null)])).toBe("2 of 3 checks passed, 1 still running");
    expect(describeCheckProgress([check("failure"), check("success")])).toBe("1 of 2 checks failed");
    expect(describeCheckProgress([check("success"), check("success")])).toBe("All 2 checks passed");
    expect(describeCheckProgress([check("success")], true)).toBe("The job passed");
    expect(describeCheckProgress([check(null)])).toBeNull();
  });
});

describe("check times", () => {
  const check = (state: RequestCheck["state"], startedAt: string | null, finishedAt: string | null): RequestCheck => ({
    name: "Build",
    state,
    url: null,
    detail: null,
    startedAt,
    finishedAt,
    workflow: null,
    trigger: null,
  });
  const start = "2026-11-10T10:00:00Z";
  const at = (iso: string) => Date.parse(iso);

  it("says a length of time briefly", () => {
    expect(formatElapsed(0)).toBe("0s");
    expect(formatElapsed(45_400)).toBe("45s");
    expect(formatElapsed(252_000)).toBe("4m 12s");
    expect(formatElapsed(3_780_000)).toBe("1h 3m");
    expect(formatElapsed(-5000)).toBe("0s");
  });

  it("counts a running check up to now, and a finished one to its end", () => {
    expect(checkTime(check("pending", start, null), at("2026-11-10T10:04:12Z"))).toBe("4m 12s");
    expect(checkTime(check("success", start, "2026-11-10T10:02:13Z"), at("2026-11-10T11:00:00Z"))).toBe("2m 13s");
  });

  it("has no time for a check that hasn't started, or a finished one without an end", () => {
    expect(checkTime(check("pending", null, null), Date.now())).toBeNull();
    expect(checkTime(check("failure", start, null), Date.now())).toBeNull();
    // GitHub gives a skipped check a start and an end, the same moment: it still didn't run.
    expect(checkTime(check(null, start, start), Date.now())).toBeNull();
    expect(anyRunning([check("success", start, "2026-11-10T10:02:13Z"), check("pending", null, null)])).toBe(false);
    expect(anyRunning([check("pending", start, null)])).toBe(true);
  });
});

describe("groupChecks", () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 10, 10, 10, 0, seconds)).toISOString();
  const check = (name: string, start: number | null, workflow: string | null = null, trigger: string | null = null, state: RequestCheck["state"] = "success"): RequestCheck => ({
    name,
    state,
    url: null,
    detail: null,
    startedAt: start === null ? null : at(start),
    finishedAt: null,
    workflow,
    trigger,
  });

  it("orders checks by when they started, ones starting together A to Z", () => {
    const order = byStart([check("Windows", 10), check("skipped", null, null, null, null), check("macOS", 12), check("queued", null, null, null, "pending"), check("Version", 0)]);
    expect(order.map((c) => c.name)).toEqual(["Version", "macOS", "Windows", "queued", "skipped"]);
    // Twenty seconds apart isn't together.
    expect(byStart([check("b", 30), check("a", 50)]).map((c) => c.name)).toEqual(["b", "a"]);
  });

  it("groups them by workflow run, the earliest run first", () => {
    const groups = groupChecks([
      check("App", 540, "Checks", "on the pull request"),
      check("Windows", 0, "Build", "on push to develop"),
      check("footer", 541, "Tidy", "on the pull request"),
      check("Rust (Linux)", 540, "Checks", "on the pull request"),
      check("Version", 0, "Build", "on push to develop"),
    ]);
    expect(groups.map((g) => [g.name, g.trigger, g.checks.map((c) => c.name)])).toEqual([
      ["Build", "on push to develop", ["Version", "Windows"]],
      ["Checks", "on the pull request", ["App", "Rust (Linux)"]],
      ["Tidy", "on the pull request", ["footer"]],
    ]);
  });

  it("says how long after the first check of all each check started, across runs", () => {
    const groups = groupChecks([check("Analyze", 0, "CodeQL"), check("App", 8, "Checks"), check("Lint", 3, "Checks"), check("Slow", 40, "Checks")]);
    const later = startedLater(groups);
    // Lint started with the first: nothing to say.
    expect(Object.fromEntries([...later].map(([c, ms]) => [c.name, ms]))).toEqual({ App: 8_000, Slow: 40_000 });
  });

  it("says how much later than the first check each check started, past a few seconds", () => {
    const groups = groupChecks([
      check("Version", 0, "Build"),
      check("macOS", 15, "Build"),
      check("Windows", 17, "Build"),
      check("Lint", 3, "Build"),
      check("Queued", null, "Build", null, "pending"),
      check("App", 540, "Checks"),
    ]);
    const later = startedLater(groups);
    expect(Object.fromEntries([...later].map(([c, ms]) => [c.name, ms]))).toEqual({ macOS: 15_000, Windows: 17_000, App: 540_000 });
  });

  it("keeps runs of one workflow with different triggers apart, and checks without one together", () => {
    const groups = groupChecks([check("a", 0, "Checks", "on push to develop"), check("b", 0, "Checks", "on the pull request"), check("ci/jenkins", 3)]);
    expect(groups.map((g) => [g.name, g.trigger])).toEqual([
      ["Checks", "on push to develop"],
      ["Checks", "on the pull request"],
      [null, null],
    ]);
  });
});

describe("checkTimeline", () => {
  const check = (state: RequestCheck["state"], startedAt: string | null, finishedAt: string | null): RequestCheck => ({
    name: "Build",
    state,
    url: null,
    detail: null,
    startedAt,
    finishedAt,
    workflow: null,
    trigger: null,
  });

  it("puts every check on one clock, from the first start to the last end", () => {
    const timeline = checkTimeline(
      [check("success", "2026-11-10T10:00:00Z", "2026-11-10T10:05:00Z"), check("failure", "2026-11-10T10:05:00Z", "2026-11-10T10:10:00Z"), check("pending", null, null)],
      Date.parse("2026-11-10T10:30:00Z"),
    );
    expect(timeline?.first).toBe(Date.parse("2026-11-10T10:00:00Z"));
    expect(timeline?.last).toBe(Date.parse("2026-11-10T10:10:00Z"));
    expect(timeline?.running).toBe(false);
    expect(timeline?.bars).toEqual([{ from: 0, to: 0.5 }, { from: 0.5, to: 1 }, null]);
  });

  it("while one runs, gives the clock a round length, so starts stay put as it grows", () => {
    const checks = [check("success", "2026-11-10T10:00:00Z", "2026-11-10T10:05:00Z"), check("pending", "2026-11-10T10:05:00Z", null)];
    const at = (time: string) => checkTimeline(checks, Date.parse(time));
    // 10 minutes in: a 15-minute clock.
    expect(at("2026-11-10T10:10:00Z")?.length).toBe(15 * 60_000);
    expect(at("2026-11-10T10:10:00Z")?.bars).toEqual([{ from: 0, to: 1 / 3 }, { from: 1 / 3, to: 2 / 3 }]);
    // A minute later the running one has grown, and nothing else has moved.
    expect(at("2026-11-10T10:11:00Z")?.bars).toEqual([{ from: 0, to: 1 / 3 }, { from: 1 / 3, to: 11 / 15 }]);
    expect(at("2026-11-10T10:11:00Z")?.running).toBe(true);
  });

  it("has nothing to show when no check has times", () => {
    expect(checkTimeline([check("success", null, null)], Date.now())).toBeNull();
  });

  it("keeps a bar when the clock here is behind the site's", () => {
    const timeline = checkTimeline([check("pending", "2026-11-10T10:00:05Z", null)], Date.parse("2026-11-10T10:00:00Z"));
    expect(timeline?.bars).toEqual([{ from: 0, to: 0 }]);
  });
});

describe("describeCheckProgress for one check", () => {
  const check = (state: RequestCheck["state"]): RequestCheck => ({ name: "Build", state, url: null, detail: null, startedAt: null, finishedAt: null, workflow: null, trigger: null });
  it("speaks of the check, not of counts", () => {
    expect(describeCheckProgress([check("pending")])).toBe("The check is still running");
    expect(describeCheckProgress([check("failure")])).toBe("The check failed");
    expect(describeCheckProgress([check("success")], true)).toBe("The job passed");
  });
});

describe("checksVerdict", () => {
  const check = (state: RequestCheck["state"]): RequestCheck => ({ name: "Build", state, url: null, detail: null, startedAt: null, finishedAt: null, workflow: null, trigger: null });
  it("fails if any failed, runs while any run, and passes once all have", () => {
    expect(checksVerdict([check("success"), check("pending"), check("failure")])).toEqual({ tone: "failure", word: "Failing" });
    expect(checksVerdict([check("success"), check("pending")])).toEqual({ tone: "pending", word: "Running" });
    expect(checksVerdict([check("success"), check("success")])).toEqual({ tone: "success", word: "Passing" });
  });
});

describe("cancelled checks", () => {
  const check = (state: RequestCheck["state"]): RequestCheck => ({ name: "Build", state, url: null, detail: null, startedAt: null, finishedAt: null, workflow: null, trigger: null });
  it("are neither passed nor failed", () => {
    expect(describeCheckProgress([check("success"), check("cancelled")])).toBe("1 of 2 checks passed, 1 cancelled");
    expect(describeCheckProgress([check("cancelled")])).toBe("The check was cancelled");
    expect(checksVerdict([check("success"), check("cancelled")])).toEqual({ tone: "cancelled", word: "Cancelled" });
    // A failure still decides.
    expect(checksVerdict([check("failure"), check("cancelled")]).tone).toBe("failure");
    expect(summarizeChecks([check("success"), check("cancelled")])).toBe("1 passed, 1 cancelled");
  });
});

describe("runningScale", () => {
  it("goes up in round lengths, with room to grow", () => {
    expect(runningScale(10_000)).toBe(30_000);
    expect(runningScale(39_000)).toBe(60_000);
    expect(runningScale(55_000)).toBe(120_000);
    expect(runningScale(25 * 60_000)).toBe(30 * 60_000);
    expect(runningScale(30 * 3600_000)).toBe(2 * 86_400_000);
  });

  it("is said briefly", () => {
    expect(formatSpan(60_000)).toBe("1m");
    expect(formatSpan(5_400_000)).toBe("1h 30m");
    expect(formatSpan(3_600_000)).toBe("1h");
    expect(formatSpan(30_000)).toBe("30s");
  });
});

describe("checkName", () => {
  it("leaves out a skipped matrix job's unfilled template", () => {
    expect(checkName("Rust (${{ matrix.name }})")).toBe("Rust");
    expect(checkName("Build ${{ matrix.os }} app")).toBe("Build … app");
    expect(checkName("Analyze (python)")).toBe("Analyze (python)");
  });
});

describe("forgeSite", () => {
  it("names the site a request is on", () => {
    expect(forgeSite("github", "https://github.com/x/y/pull/3")).toBe("GitHub");
    expect(forgeSite("gitlab", "https://gitlab.example.org/x/y/-/merge_requests/3")).toBe("GitLab");
    expect(forgeSite("forgejo", "https://codeberg.org/x/y/pulls/3")).toBe("Codeberg");
    expect(forgeSite("forgejo", "https://git.example.org:3000/x/y/pulls/3")).toBe("git.example.org:3000");
    expect(forgeSite("forgejo", "")).toBe("Forgejo");
    expect(forgeSite("bitbucket", "https://bitbucket.org/northwind/atlas-ui/pull-requests/5647")).toBe("Bitbucket");
  });

  it("numbers and names Bitbucket's as GitHub's are", () => {
    expect(requestNumber({ forge: "bitbucket", number: 5647 })).toBe("#5647");
    expect(requestNoun("bitbucket")).toBe("pull request");
  });

  it("numbers and names Forgejo's as GitHub's are", () => {
    expect(requestNumber({ forge: "forgejo", number: 12 })).toBe("#12");
    expect(requestNumber({ forge: "gitlab", number: 12 })).toBe("!12");
    expect(requestNoun("forgejo")).toBe("pull request");
  });
});

describe("rerunLabel", () => {
  it("names what it runs again: the failed checks, the cancelled ones, or both", () => {
    expect(rerunLabel(2, 0)).toBe("Re-run failed");
    // A job GitHub had no machine free for: cancelled, with nothing failed.
    expect(rerunLabel(0, 1)).toBe("Re-run cancelled");
    expect(rerunLabel(1, 3)).toBe("Re-run failed and cancelled");
  });

  it("isn't there when nothing failed or was cancelled", () => {
    expect(rerunLabel(0, 0)).toBeNull();
  });
});

describe("rerunHint", () => {
  it("says Bitbucket runs whole pipelines again, and the others their jobs", () => {
    expect(rerunHint("Bitbucket", 1, 0)).toBe("Run the failed pipelines again: Bitbucket can't run a single step again");
    expect(rerunHint("GitHub", 1, 0)).toBe("Run the failed jobs again");
    expect(rerunHint("GitLab", 1, 0)).toBe("Run the failed jobs again");
  });

  it("says which: failed, cancelled, or both", () => {
    expect(rerunHint("GitHub", 0, 2)).toBe("Run the cancelled jobs again");
    expect(rerunHint("GitLab", 1, 1)).toBe("Run the failed and cancelled jobs again");
    expect(rerunHint("Bitbucket", 0, 1)).toBe("Run the cancelled pipelines again: Bitbucket can't run a single step again");
    expect(rerunHint("Codeberg", 1, 1)).toBe("Run the failed and cancelled jobs again");
  });
});

describe("opensWhy", () => {
  it("opens the window saying why for failed and cancelled checks, which can be run again there", () => {
    expect(opensWhy("failure")).toBe(true);
    expect(opensWhy("cancelled")).toBe(true);
    for (const state of ["success", "pending", "running", "queued", "waiting", "skipped", null, undefined]) expect(opensWhy(state)).toBe(false);
  });

  it("says in its title and tooltip whether it failed or was cancelled", () => {
    expect(whyTitle("Rust (macOS)", "cancelled")).toBe("Rust (macOS) was cancelled");
    expect(whyTitle("Audio loudness", "failure")).toBe("Audio loudness failed");
    // Without a state (a window opened from somewhere that didn't say): failed, as before.
    expect(whyTitle("Audio loudness", undefined)).toBe("Audio loudness failed");
    expect(whyHint("Rust (macOS)", "cancelled")).toBe("Rust (macOS): why it was cancelled");
    expect(whyHint("Audio loudness", "failure")).toBe("Audio loudness: why it failed");
  });
});
