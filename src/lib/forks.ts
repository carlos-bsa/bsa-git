// Your forks on GitHub, GitLab, Forgejo servers like Codeberg, and Bitbucket: their names, which to sync
// by themselves and when, and what to say about how syncing went. The Forks screen (components/ForksView) and the automatic sync
// (app/useForkSync) share these.
import type { Fork, ForkStatus, ForkSync, SyncOutcome } from "../api";
import { list, t } from "../i18n";

/** How often the forks with Auto on are synced, while ForgeGIT is open. */
export type ForkSyncEvery = "hour" | "day" | "off";

const EVERY_MS: Record<Exclude<ForkSyncEvery, "off">, number> = { hour: 60 * 60_000, day: 24 * 60 * 60_000 };

/** A fork's server and name, like "github.com/rosa-bell/notebook-sync": how Auto remembers it. */
export const forkKey = (fork: Pick<Fork, "server" | "owner" | "name">) => `${fork.server}/${fork.owner}/${fork.name}`;

/**
 * A fork's key as Auto remembers it now. Before forks on other servers, Auto remembered
 * GitHub's by name alone ("rosa-bell/notebook-sync"); a server's name has a dot or a colon,
 * which a GitHub user's never does.
 */
export const fullForkKey = (key: string) => (/[.:]/.test(key.split("/")[0]) ? key : `github.com/${key}`);

/** A fork's name for a sentence: "notebook-sync", or "notebook-sync on GitLab" when your forks are on more than one site. */
export const forkName = (fork: Pick<Fork, "name" | "site">, sites: number) => (sites > 1 ? t("forks.forknameOnSite", { forkName: fork.name, site: fork.site }) : fork.name);

/** The sites a list of forks is on, each once, in the list's order. */
export const forkSites = (forks: Pick<Fork, "site">[]) => [...new Set(forks.map((fork) => fork.site))];

/** Its original's, like "mayachen/notebook-sync". */
export const parentKey = (fork: Fork) => `${fork.parent.owner}/${fork.parent.name}`;

/** Whether the forks with Auto on are due to be synced at `now`, last synced at `last` (both in milliseconds). */
export function syncDue(every: ForkSyncEvery, last: number | null, now: number): boolean {
  if (every === "off") return false;
  return last === null || now - last >= EVERY_MS[every];
}

/**
 * Whether Sync can bring the original's new commits into a fork. GitHub merges them into a
 * fork with commits of its own; Forgejo's Sync fork and git only move a fork on, so a fork
 * on those with commits of its own is merged in a clone instead.
 */
export const syncable = (fork: Pick<Fork, "forge">, status: Pick<ForkStatus, "new" | "own">) => status.new > 0 && (fork.forge === "gitHub" || status.own === 0);

/** Whether a sync brought the original's commits in. */
export const synced = (outcome: SyncOutcome) => outcome === "fastForward" || outcome === "merged";

/** What syncing a fork did, in a sentence without its full stop, under it. */
export function outcomeText(sync: ForkSync): string {
  switch (sync.outcome) {
    case "fastForward":
      return t("forks.syncedItMovedStraightOnTo");
    case "merged":
      return t("forks.syncedTheOriginalsCommitsWereMerged");
    case "upToDate":
      return t("forks.itAlreadyHadAllOfThe");
    case "conflict":
      return t("forks.itsOwnChangesClashWithThe");
    case "refused":
      return sync.message || t("forks.itDidntSync");
  }
}

/** How one fork's automatic sync went: a sync's outcome, or "failed" when it couldn't be asked. */
export interface ForkRunResult {
  name: string;
  outcome: SyncOutcome | "failed";
  message: string;
}

/** The last automatic sync: when, and how each fork with Auto on went. */
export interface ForkRun {
  /** Milliseconds since the epoch. */
  time: number;
  results: ForkRunResult[];
}

/** "a", "a and b", "a, b and c". */
export function listNames(names: string[]): string {
  return list(names);
}

/** What an automatic sync did, in a sentence or two; null when it had nothing to say (all up to date). */
export function describeForkRun(run: ForkRun): string | null {
  const done = run.results.filter((result) => result.outcome === "fastForward" || result.outcome === "merged").map((result) => result.name);
  const clashed = run.results.filter((result) => result.outcome === "conflict").map((result) => result.name);
  const failed = run.results.filter((result) => result.outcome === "refused" || result.outcome === "failed");
  const parts: string[] = [];
  if (done.length > 0) parts.push(t("forks.syncedListnamesWithTheirOriginals", { count: done.length, listNames: listNames(done) }));
  if (clashed.length > 0)
    parts.push(
      t("forks.listnamesCouldntSyncByThemselvesTheir", { count: clashed.length, listNames: listNames(clashed) }),
    );
  for (const result of failed) parts.push(t("forks.resultnameCouldntSyncReplace", { resultName: result.name, replace: result.message.replace(/\.$/, "") }));
  return parts.length > 0 ? parts.join(" ") : null;
}

/** What the automatic sync is doing to a fork: compared it, syncing it, or done (how it went). */
export type ForkSyncNews =
  | { kind: "compared"; fork: Fork; status: ForkStatus }
  | { kind: "syncing"; fork: Fork }
  | { kind: "done"; fork: Fork; sync: ForkSync | null; error: string | null };

const listeners = new Set<(news: ForkSyncNews) => void>();

/** Hear what the automatic sync does (the Forks screen, while it's open); returns how to stop. */
export function onForkSyncNews(listener: (news: ForkSyncNews) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tell whoever is listening what the automatic sync is doing. */
export function tellForkSyncNews(news: ForkSyncNews) {
  for (const listener of listeners) listener(news);
}

/** A bar's width for `count` commits, where `most` gets `full` pixels: never under 6 when there are any. */
export function barWidth(count: number, most: number, full: number): number {
  if (count <= 0 || most <= 0) return 0;
  return Math.max(6, Math.round((Math.min(count, most) / most) * full));
}

/** A count of commits short enough for beside a bar: 999, then 1.7k, 17k, 170k, then 1.7M. */
export function shortCount(count: number): string {
  if (count < 1000) return String(count);
  const [value, unit] = count < 999_500 ? [count / 1000, "k"] : [count / 1_000_000, "M"];
  return `${value < 9.95 ? Math.round(value * 10) / 10 : Math.round(value)}${unit}`;
}
