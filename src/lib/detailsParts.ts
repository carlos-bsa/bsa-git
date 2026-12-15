// The parts of a commit's Details tab that fold down to their heading and one line saying
// what's in them: its pull requests, its checks, the people, and its details. Which are folded
// is remembered, and the same for every commit.
import { shortId } from "./format";
import { t } from "../i18n";

export type DetailsPart = "requests" | "checks" | "people" | "details";

/** Where it's remembered (Settings' export takes it along). */
export const FOLDED_KEY = "details.folded";

const PARTS: readonly DetailsPart[] = ["requests", "checks", "people", "details"];

/** The folded parts, as remembered: anything else in there (from a later version) is left out. */
export function foldedParts(stored: unknown): DetailsPart[] {
  return Array.isArray(stored) ? PARTS.filter((part) => stored.includes(part)) : [];
}

/** `part` folded if it was open, open if it was folded. */
export function toggledPart(folded: readonly DetailsPart[], part: DetailsPart): DetailsPart[] {
  return folded.includes(part) ? folded.filter((each) => each !== part) : PARTS.filter((each) => each === part || folded.includes(each));
}

interface Named {
  name: string;
  email: string;
}

/**
 * Who made a commit, in one line: "Maya Chen", "Maya Chen, with Priya Nair",
 * "Maya Chen, with Priya Nair and 2 more", and ", committed by GitHub" when someone
 * else committed it.
 */
export function peopleSummary(author: Named, committer: Named | undefined, coAuthors: readonly Named[]): string {
  const same = (a: Named, b: Named) => a.email.toLowerCase() === b.email.toLowerCase() || a.name === b.name;
  const others = coAuthors.filter((person, index) => !same(person, author) && coAuthors.findIndex((each) => same(each, person)) === index);
  let line = author.name || author.email;
  if (others.length === 1) line += t("detailsParts.withName", { name: others[0].name });
  else if (others.length === 2) line += t("detailsParts.withNameAndName2", { name: others[0].name, name2: others[1].name });
  else if (others.length > 2) line += t("detailsParts.withNameAndCountMore", { name: others[0].name, count: others.length - 1 });
  if (committer && !same(committer, author)) line += t("detailsParts.committedByValue", { value: committer.name || committer.email });
  return line;
}

/** A commit's details in one line: "8257b84 · parent 441b82f", "… · parents a and b", "… · the first commit", "… · signed". */
export function detailsSummary(id: string, parents: readonly string[], signed: boolean): string {
  const from =
    parents.length === 0
      ? t("detailsParts.theFirstCommit")
      : parents.length === 1
        ? t("detailsParts.parentSha", { sha: shortId(parents[0]) })
        : t("detailsParts.parentsMapAndSha", { map: parents.slice(0, -1).map(shortId).join(", "), sha: shortId(parents[parents.length - 1]) });
  return [shortId(id), from, ...(signed ? ["signed"] : [])].join(" · ");
}
