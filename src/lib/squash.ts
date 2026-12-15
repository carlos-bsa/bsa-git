// Squashing selected commits into one: which selections can be, and the message it starts with.
import type { CommitRow } from "../api";
import { NEEDS_ALL_COMMITS, rewritable } from "./graph";
import { coAuthors } from "./weblinks";
import { t } from "../i18n";

/** Commits that can be squashed into one. */
export interface SquashPlan {
  /** The commits, oldest first. */
  oldestFirst: CommitRow[];
  /** How many commits after them are made again on top of the squashed one. */
  later: number;
}

/**
 * Whether `commits` (the selection, in list order) can be squashed into one: commits that follow
 * one another on the checked-out branch, none of them a merge, with no merges after them. If
 * not, why (to follow "Squash into one: ").
 */
export function squashable(
  commits: CommitRow[],
  snapshot: { headBranch: string | null; headCommit: string | null; commits: CommitRow[]; paths?: string[] },
  headHistory: Set<string>,
  byId: Map<string, CommitRow>,
): SquashPlan | string {
  const branch = snapshot.headBranch;
  if (!branch) return t("squash.checkOutABranchFirst");
  if (snapshot.paths?.length) return NEEDS_ALL_COMMITS;
  if (commits.some((commit) => commit.kind !== "commit")) return t("squash.theyIncludeAStashOrThe");
  if (commits.length < 2) return t("squash.selectTwoOrMoreCommits");
  const elsewhere = commits.filter((commit) => !headHistory.has(commit.id));
  if (elsewhere.length === 1) return t("squash.summaryIsntOnBranch", { summary: elsewhere[0].summary, branch });
  if (elsewhere.length > 1) return t("squash.summaryAndCountMoreArentOn", { summary: elsewhere[0].summary, count: elsewhere.length - 1, branch });
  if (commits.some((commit) => commit.parents.length > 1)) return t("squash.oneOfThemIsAMerge");
  // Along the first parents from the newest: the selected ones, and nothing between them.
  const selected = new Set(commits.map((commit) => commit.id));
  const newest = commits.find((commit) => !commits.some((other) => other !== commit && other.parents[0] === commit.id && selected.has(other.id))) ?? commits[0];
  const chain: CommitRow[] = [];
  const between: CommitRow[] = [];
  for (let commit: CommitRow | undefined = newest; commit && chain.length < commits.length; commit = byId.get(commit.parents[0] ?? "")) {
    if (selected.has(commit.id)) chain.push(commit);
    else between.push(commit);
  }
  if (chain.length < commits.length) return t("squash.theyArentOneAfterAnother");
  if (between.length === 1) return t("squash.summaryIsBetweenThem", { summary: between[0].summary });
  if (between.length > 1) return t("squash.summaryAndCountMoreAreBetween", { summary: between[0].summary, count: between.length - 1 });
  const after = newest.id === snapshot.headCommit ? [] : rewritable(newest, snapshot, headHistory, byId);
  if (typeof after === "string") return after.startsWith("the commits after it") ? t("squash.theCommitsAfterThemIncludeMerges") : after;
  return { oldestFirst: chain.reverse(), later: after.length };
}

/**
 * The message a squash starts with: the oldest commit's, then the others' summaries as a list
 * (leaving out fixups of them, which say nothing new), then a Co-authored-by line for each
 * other author not already credited.
 */
export function squashMessage(
  oldestFirst: CommitRow[],
  oldest: { summary: string; body: string },
): { summary: string; body: string } {
  const [first, ...rest] = oldestFirst;
  const list = rest
    .map((commit) => commit.summary.trim())
    .filter((summary) => summary && !/^(fixup|squash|amend)! /.test(summary))
    .map((summary) => `- ${summary}`)
    .join("\n");
  const credited = new Set([first.authorEmail.toLowerCase(), ...coAuthors(oldest.body).map((person) => person.email.toLowerCase())]);
  const credits: string[] = [];
  for (const commit of rest) {
    const email = commit.authorEmail.toLowerCase();
    if (!email || credited.has(email)) continue;
    credited.add(email);
    credits.push(t("squash.coAuthoredByAuthornameAuthoremail", { authorName: commit.authorName, authorEmail: commit.authorEmail }));
  }
  const body = [oldest.body.trim(), list, credits.join("\n")].filter(Boolean).join("\n\n");
  return { summary: oldest.summary, body };
}
