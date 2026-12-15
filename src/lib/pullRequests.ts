import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pullRequests, type CommitMessage, type Forge, type PullRequest, type RequestCheck, type RequestDetails, type RequestReview } from "../api";
import { list as listed, t } from "../i18n";

/** Asked for again this often while a repository is open: cheap, since the app asks with
 * each answer's ETag, and an unchanged one costs nothing against GitHub's hourly limit. */
const POLL = 60_000;
/** Don't ask more often than this, unless asked to (a little under POLL, so a timer that
 * fires a moment early still asks). */
const MIN_INTERVAL = 50_000;

/** Finds the pull request for a branch label. */
export interface PullRequestLookup {
  /**
   * A local branch (with the remotes that have it) or a remote branch like "origin/feat/x".
   * `upstream` is the remote branch a local branch tracks, when it's known.
   */
  find(name: string, local: boolean, remotes: string[], upstream?: string): PullRequest | undefined;
  /** An open one by its number. */
  byNumber(number: number): PullRequest | undefined;
  /** Show it in the app. */
  open(pr: PullRequest): void;
  /** Every open one. */
  list: PullRequest[];
}

export const PullRequestsContext = createContext<PullRequestLookup | null>(null);

export function makeLookup(list: PullRequest[], open: (pr: PullRequest) => void): PullRequestLookup {
  const byRemoteBranch = new Map(list.map((pr) => [`${pr.remote}/${pr.branch}`, pr]));
  const byNumber = new Map(list.map((pr) => [pr.number, pr]));
  return {
    list,
    byNumber: (number) => byNumber.get(number),
    find(name, local, remotes, upstream) {
      if (!local) return byRemoteBranch.get(name);
      if (upstream && byRemoteBranch.has(upstream)) return byRemoteBranch.get(upstream);
      for (const remote of remotes) {
        const found = byRemoteBranch.get(`${remote}/${name}`);
        if (found) return found;
      }
      return undefined;
    },
    open,
  };
}

/** "#12" for a pull request, "!12" for a GitLab merge request. */
export function requestNumber(pr: Pick<PullRequest, "forge" | "number">): string {
  return `${pr.forge === "gitlab" ? "!" : "#"}${pr.number}`;
}

/** What a pull request is called where it is: "pull request", or "merge request" on GitLab. */
export function requestNoun(forge: Forge | undefined): string {
  return forge === "gitlab" ? t("pullRequests.mergeRequest") : t("pullRequests.pullRequest");
}

/**
 * The button that runs a commit's failed and cancelled checks again, named for what it runs:
 * "Re-run failed", "Re-run cancelled", or both. Null when nothing failed or was cancelled.
 */
export function rerunLabel(failed: number, cancelled: number): string | null {
  if (failed > 0 && cancelled > 0) return t("pullRequests.reRunFailedAndCancelled");
  if (cancelled > 0) return t("pullRequests.reRunCancelled");
  return failed > 0 ? t("pullRequests.reRunFailed") : null;
}

/** What that button does on `site`: Bitbucket runs each pipeline again whole, as it can't run one step again. */
export function rerunHint(site: string, failed: number, cancelled: number): string {
  const both = failed > 0 && cancelled > 0;
  if (site === "Bitbucket") {
    if (both) return t("pullRequests.runTheFailedAndCancelledPipelinesAgainBitbucket");
    return cancelled > 0 ? t("pullRequests.runTheCancelledPipelinesAgainBitbucket") : t("pullRequests.runTheFailedPipelinesAgainBitbucket");
  }
  if (both) return t("pullRequests.runTheFailedAndCancelledJobsAgain");
  return cancelled > 0 ? t("pullRequests.runTheCancelledJobsAgain") : t("pullRequests.runTheFailedJobsAgain");
}

/**
 * Whether a check in `state` opens the window saying why it stopped (CheckWhy), which can run
 * its job again: a failed one, or a cancelled one.
 */
export function opensWhy(state: string | null | undefined): state is "failure" | "cancelled" {
  return state === "failure" || state === "cancelled";
}

/** That window's title: "Build failed", or "Build was cancelled". */
export function whyTitle(name: string, state: string | null | undefined): string {
  return state === "cancelled" ? t("pullRequests.nameWasCancelled", { name }) : t("pullRequests.nameFailed", { name });
}

/** A check's tooltip when it opens that window: "Build: why it failed", or "…why it was cancelled". */
export function whyHint(name: string, state: string | null | undefined): string {
  return state === "cancelled" ? t("pullRequests.nameWhyItWasCancelled", { name }) : t("pullRequests.nameWhyItFailed", { name });
}

/**
 * What to call the site a request is on: GitHub, GitLab, Bitbucket, or a Forgejo server
 * (Codeberg, or its name, from `url`, any address on it).
 */
export function forgeSite(forge: Forge, url: string): string {
  if (forge === "github") return "GitHub";
  if (forge === "gitlab") return "GitLab";
  if (forge === "bitbucket") return "Bitbucket";
  let host = "";
  try {
    host = new URL(url).host;
  } catch {
    // Not an address: the site's own kind of name.
  }
  return host === "codeberg.org" ? "Codeberg" : host || "Forgejo";
}

/** "feat/sync-retry" → "Sync retry": a title from a branch's name. */
export function titleFromBranch(branch: string): string {
  const name = branch.slice(branch.lastIndexOf("/") + 1).replace(/[-_]+/g, " ").trim();
  return name ? name[0].toUpperCase() + name.slice(1) : branch;
}

/**
 * A new pull request's title and description: one commit's own message, or for several,
 * a title from the branch's name and the commits listed.
 */
export function suggestRequest(branch: string, commits: CommitMessage[]): { title: string; body: string } {
  if (commits.length === 1) return { title: commits[0].summary, body: commits[0].body };
  return { title: titleFromBranch(branch), body: commits.map((commit) => `- ${commit.summary}`).join("\n") };
}

/** "2 failed, 1 running, 5 passed": how a request's checks went, worst first. */
export function summarizeChecks(checks: RequestCheck[]): string {
  const count = (state: RequestCheck["state"]) => checks.filter((check) => check.state === state).length;
  const parts = [
    [count("failure"), "failed"],
    [count("pending"), "running"],
    [count("success"), "passed"],
    [count("cancelled"), "cancelled"],
    [count(null), "skipped"],
  ] as const;
  return parts
    .filter(([n]) => n > 0)
    .map(([n, what]) => `${n} ${what}`)
    .join(", ");
}

/** A length of time, short: "45s", "4m 12s", "1h 3m". */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t("pullRequests.minutesMValueS", { minutes, value: seconds % 60 });
  return t("pullRequests.floorHValueM", { floor: Math.floor(minutes / 60), value: minutes % 60 });
}

/**
 * How long a check has been running (at `now`), or how long it took once it's done. Null
 * when it hasn't started, like one still queued, when it was skipped, or the site didn't say.
 */
export function checkTime(check: RequestCheck, now: number): string | null {
  // A skipped one didn't run, whatever times the site gives it.
  if (check.state === null) return null;
  const start = check.startedAt ? Date.parse(check.startedAt) : NaN;
  const end = check.finishedAt ? Date.parse(check.finishedAt) : check.state === "pending" ? now : NaN;
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return formatElapsed(end - start);
}

/**
 * Which check this is, to light it up in both the tributaries and the timeline: its page,
 * which is its own even when another check has the same name, or else its name.
 */
export const checkKey = (check: RequestCheck) => check.url ?? check.name;

/** Checks that started within this long of each other count as starting together. */
const TOGETHER_MS = 5_000;

/** Started ones by when they started, then queued ones, then skipped ones. */
function startKey(check: RequestCheck): [number, number] {
  if (check.state === null) return [2, 0];
  const start = check.startedAt ? Date.parse(check.startedAt) : NaN;
  return Number.isNaN(start) ? [1, 0] : [0, start];
}

/**
 * The checks in the order they started. Ones that started within a few seconds of each
 * other (the jobs of one run, given to runners one by one) count as starting together and
 * go A to Z; then the queued ones, then the skipped ones, A to Z.
 */
export function byStart(checks: RequestCheck[]): RequestCheck[] {
  const keyed = checks.map((check) => ({ check, key: startKey(check) }));
  keyed.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1]);
  const together: { key: [number, number]; checks: RequestCheck[] }[] = [];
  for (const { check, key } of keyed) {
    const last = together[together.length - 1];
    if (last && last.key[0] === key[0] && key[1] - last.key[1] <= TOGETHER_MS) last.checks.push(check);
    else together.push({ key, checks: [check] });
  }
  return together.flatMap((group) => group.checks.sort((a, b) => a.name.localeCompare(b.name)));
}

/** Checks that ran together: one GitHub workflow run (or app), or one GitLab stage. */
export interface CheckGroup {
  /** Null for checks that don't say what they're part of. */
  name: string | null;
  trigger: string | null;
  checks: RequestCheck[];
}

/** The checks in groups by what they're part of, each in the order they started, the earliest group first. */
export function groupChecks(checks: RequestCheck[]): CheckGroup[] {
  const groups: CheckGroup[] = [];
  for (const check of byStart(checks)) {
    const [name, trigger] = [check.workflow ?? null, check.trigger ?? null];
    const group = groups.find((each) => each.name === name && each.trigger === trigger);
    if (group) group.checks.push(check);
    else groups.push({ name, trigger, checks: [check] });
  }
  return groups;
}

/**
 * For each check that started more than a few seconds after the first check of all (waiting
 * for another job, for a runner, or in a run that started later): how long after, in ms.
 * One start for everything.
 */
export function startedLater(groups: CheckGroup[]): Map<RequestCheck, number> {
  const later = new Map<RequestCheck, number>();
  const checks = groups.flatMap((group) => group.checks);
  const starts = checks.map((check) => (check.state !== null && check.startedAt ? Date.parse(check.startedAt) : NaN));
  const known = starts.filter((start) => !Number.isNaN(start));
  if (known.length === 0) return later;
  const first = Math.min(...known);
  checks.forEach((check, index) => {
    if (starts[index] - first > TOGETHER_MS) later.set(check, starts[index] - first);
  });
  return later;
}

/** One clock for a request's checks: where each one's bar starts and ends on it, from 0 to 1. */
export interface CheckTimeline {
  /** A bar for each check, in order, or null for one that hasn't started (or has no times). */
  bars: ({ from: number; to: number } | null)[];
  /** When the first one started and the last one ended (or now, if one is running), in ms. */
  first: number;
  last: number;
  /** How long the clock is, from the first start: the next round length while any runs. */
  length: number;
  /** Whether any is still running. */
  running: boolean;
}

/**
 * How long the clock is while checks are still running, for the `elapsed` time since the
 * first started: the next of a few round lengths with room to grow, so the clock changes now
 * and then, not every second. Between changes, every bar's start stays where it is, and a
 * running one grows to the right.
 */
export function runningScale(elapsed: number): number {
  const wanted = elapsed * 1.15;
  const steps = [30, 60, 120, 180, 300, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10800, 14400, 21600, 43200, 86400];
  const step = steps.find((seconds) => seconds * 1000 >= wanted);
  return step ? step * 1000 : Math.ceil(wanted / 86_400_000) * 86_400_000;
}

/** A length of time as briefly as it can be said, like "2m", "1h 30m" or "45s". */
export function formatSpan(ms: number): string {
  return formatElapsed(ms).replace(/ 0[sm]$/, "");
}

/**
 * A check's name to show. GitHub names a matrix job that was skipped after its template,
 * like "Rust (${{ matrix.name }})", since it never got its values: that part is left out.
 */
export function checkName(name: string): string {
  return name.replace(/\s*\(\s*\$\{\{[^}]*\}\}\s*\)/g, "").replace(/\$\{\{[^}]*\}\}/g, "…").trim() || name;
}

/** Lays the checks out on one clock, or null when none of them has times to show. */
export function checkTimeline(checks: RequestCheck[], now: number): CheckTimeline | null {
  const spans = checks.map((check) => {
    // A skipped check didn't run: no bar, and it doesn't stretch the clock.
    if (check.state === null) return null;
    const start = check.startedAt ? Date.parse(check.startedAt) : NaN;
    const end = check.finishedAt ? Date.parse(check.finishedAt) : check.state === "pending" ? now : NaN;
    // A clock a little behind the site's could put a running check's start after now.
    return Number.isNaN(start) || Number.isNaN(end) ? null : { start, end: Math.max(end, start) };
  });
  const known = spans.filter((span) => span !== null);
  if (known.length === 0) return null;
  const first = Math.min(...known.map((span) => span.start));
  const last = Math.max(...known.map((span) => span.end));
  // While any runs, the clock goes up in steps (so bars stay put); once all are done, it
  // fits them exactly.
  const running = checks.some((check) => check.state === "pending" && check.startedAt && !check.finishedAt);
  const length = running ? runningScale(last - first) : Math.max(last - first, 1);
  return {
    bars: spans.map((span) => span && { from: (span.start - first) / length, to: (span.end - first) / length }),
    first,
    last,
    length,
    running,
  };
}

/** Whether any of these checks is running, so its time keeps growing. */
export const anyRunning = (checks: RequestCheck[]) => checks.some((check) => check.state === "pending" && check.startedAt && !check.finishedAt);

/** A list of names in words: "maya", "maya and theo", "maya, theo and sam". */
function names(list: string[]): string {
  return listed(list);
}

/** Where a request's reviews stand, in words, like "Approved by maya · waiting for sam". */
export function describeReviews(reviews: RequestReview[]): string | null {
  const who = (state: RequestReview["state"]) => reviews.filter((review) => review.state === state).map((review) => review.author);
  const parts: string[] = [];
  const [changes, approved, commented, requested] = [who("changesRequested"), who("approved"), who("commented"), who("requested")];
  if (changes.length > 0) parts.push(t("pullRequests.namesAskedForChanges", { names: names(changes) }));
  if (approved.length > 0) parts.push(t(parts.length === 0 ? "pullRequests.approvedByNamesFirst" : "pullRequests.approvedByNames", { names: names(approved) }));
  if (commented.length > 0) parts.push(t("pullRequests.namesCommented", { names: names(commented) }));
  if (requested.length > 0) parts.push(t(parts.length === 0 ? "pullRequests.waitingForNamesFirst" : "pullRequests.waitingForNames", { names: names(requested) }));
  return parts.length === 0 ? null : parts.join(" · ");
}

/** How far a request's checks have got, like "3 of 5 checks passed, 2 still running". Skipped ones don't count. */
export function describeCheckProgress(checks: RequestCheck[], gitlab = false): string | null {
  const counted = checks.filter((check) => check.state !== null);
  if (counted.length === 0) return null;
  const count = (state: RequestCheck["state"]) => counted.filter((check) => check.state === state).length;
  const [failed, running, passed, cancelled] = [count("failure"), count("pending"), count("success"), count("cancelled")];
  if (counted.length === 1) {
    if (failed) return gitlab ? t("pullRequests.theJobFailed") : t("pullRequests.theCheckFailed");
    if (running) return gitlab ? t("pullRequests.theJobIsStillRunning") : t("pullRequests.theCheckIsStillRunning");
    if (cancelled) return gitlab ? t("pullRequests.theJobWasCancelled") : t("pullRequests.theCheckWasCancelled");
    return gitlab ? t("pullRequests.theJobPassed") : t("pullRequests.theCheckPassed");
  }
  const all = t(gitlab ? "count.job" : "count.check", { count: counted.length });
  const still = running > 0 ? t("pullRequests.runningStillRunning", { running }) : "";
  if (failed > 0) return t("pullRequests.failedOfAllFailed", { failed, all, still });
  if (running > 0) return t("pullRequests.passedOfAllPassed", { passed, all, still });
  if (cancelled > 0) return t("pullRequests.passedOfAllPassedCancelled", { passed, all, cancelled });
  return t("pullRequests.allPassed", { all });
}

/** How a request's checks went, in a word: failing if any failed, running if any still are, passing once all have passed. */
export function checksVerdict(checks: RequestCheck[]): { tone: "success" | "failure" | "pending" | "cancelled"; word: string } {
  if (checks.some((check) => check.state === "failure")) return { tone: "failure", word: t("pullRequests.failing") };
  if (checks.some((check) => check.state === "pending")) return { tone: "pending", word: t("common.running") };
  if (checks.some((check) => check.state === "cancelled")) return { tone: "cancelled", word: t("common.cancelled") };
  return { tone: "success", word: t("pullRequests.passing") };
}

/** Whether a request can be merged, in words, and how it looks: good, bad or waiting. */
export function describeMergeable(details: RequestDetails): { text: string; tone: "good" | "bad" | "waiting" } | null {
  const base = details.base;
  switch (details.mergeable) {
    case "ready":
      return { text: t("pullRequests.readyToMergeIntoBase", { base }), tone: "good" };
    case "conflicts":
      return { text: t("pullRequests.conflictsWithBaseMergeBase2Into", { base, base2: base, branch: details.branch }), tone: "bad" };
    case "behind":
      return { text: t("pullRequests.behindBaseBringBase2SNew", { base, base2: base, branch: details.branch }), tone: "waiting" };
    case "blocked": {
      const changes = details.reviews.some((review) => review.state === "changesRequested");
      const failed = details.checks.some((check) => check.state === "failure");
      const reason = changes ? t("pullRequests.changesWereAskedFor") : failed ? t("pullRequests.checksFailed") : t("pullRequests.itNeedsApprovalsOrPassingChecks");
      return { text: t("pullRequests.cantBeMergedYetReason", { reason }), tone: changes || failed ? "bad" : "waiting" };
    }
    case "checking":
      return { text: t("pullRequests.checkingWhetherItCanBeMerged", { base }), tone: "waiting" };
    default:
      return null;
  }
}

/** Where a pull request stands, in words, and its tone: what its view's status card says. */
export interface Standing {
  text: string;
  tone: "good" | "bad" | "waiting" | "merged" | "closed" | "neutral";
}

/**
 * Where a pull request stands, as its view says it at the top of its status card: merged,
 * closed, a draft, or whether it can be merged (and if not, why). Null for an open one the
 * site hasn't said that of; the view checks it here then, and others just say it's open.
 */
export function requestStanding(details: RequestDetails): Standing | null {
  const merge = describeMergeable(details);
  if (details.state === "merged") return { text: t("pullRequests.mergedIntoBase", { base: details.base }), tone: "merged" };
  if (details.state === "closed") return { text: t("pullRequests.closedWithoutMerging"), tone: "closed" };
  if (details.state === "draft" && merge?.tone !== "bad") return { text: t("pullRequests.aDraftNotReadyForReview"), tone: "neutral" };
  return merge;
}

/** "Checks passed", for a pull request's badge. */
export function describeChecks(pr: PullRequest): string {
  const gitlab = pr.forge === "gitlab";
  const what = gitlab ? "pipeline" : "checks";
  const checks =
    pr.checks === "success"
      ? t("pullRequests.whatPassed", { what })
      : pr.checks === "failure"
        ? t("pullRequests.whatFailed", { what })
        : pr.checks === "pending"
          ? t("pullRequests.whatRunning", { what })
          : pr.checks === "cancelled"
            ? t("pullRequests.whatCancelled", { what })
            : null;
  return `${gitlab ? t("pullRequests.mergeRequest2") : t("pullRequests.pullRequest2")} ${requestNumber(pr)}${pr.draft ? t("pullRequests.draftAfter") : ""}: ${pr.title}${pr.author ? t("pullRequests.byAuthor", { author: pr.author }) : ""}${checks ? ` · ${checks}` : ""}`;
}

/**
 * The open pull requests of the repository's GitHub remote (or merge requests of its GitLab one), kept per repository and asked
 * for again every minute, and when `refresh` is called (after fetching or coming back to the window).
 */
export function usePullRequests(path: string | null, enabled: boolean) {
  const cache = useRef(new Map<string, { list: PullRequest[]; at: number }>());
  const [list, setList] = useState<PullRequest[]>([]);
  const latest = useRef({ path, enabled });
  latest.current = { path, enabled };
  const asking = useRef(new Set<string>());

  const refresh = useCallback((force = false) => {
    const { path: repo, enabled } = latest.current;
    if (!repo || !enabled || asking.current.has(repo)) return;
    const known = cache.current.get(repo);
    if (!force && known && Date.now() - known.at < MIN_INTERVAL) return;
    asking.current.add(repo);
    pullRequests(repo)
      .then((found) => {
        cache.current.set(repo, { list: found, at: Date.now() });
        if (latest.current.path === repo) setList(found);
      })
      .catch(() => {})
      .finally(() => asking.current.delete(repo));
  }, []);

  useEffect(() => {
    setList(path && enabled ? (cache.current.get(path)?.list ?? []) : []);
    if (!path || !enabled) return;
    refresh();
    const timer = window.setInterval(() => refresh(), POLL);
    return () => window.clearInterval(timer);
  }, [path, enabled, refresh]);

  return useMemo(() => ({ list, refresh }), [list, refresh]);
}
