import { createContext, useContext } from "react";
import type { RepoSnapshot, Tracker, WebRemote } from "../api";
import { referenceUrl, type MessagePart } from "./weblinks";

/** The repository's issue tracker, for commit messages, details and new branches. */
export const IssueTrackerContext = createContext<{ repoPath: string; tracker: Tracker | null; remote: WebRemote | undefined }>({
  repoPath: "",
  tracker: null,
  remote: undefined,
});

export function useIssueTracker() {
  return useContext(IssueTrackerContext);
}

/** What a repository's tracker setting says: "off", a tracker, or null (the remote's own issues). */
export type TrackerSetting = Tracker | "off" | null;

/** The tracker in use: the one chosen, or the GitHub, GitLab or Forgejo remote's own issues. */
export function effectiveTracker(setting: TrackerSetting, snapshot: Pick<RepoSnapshot, "webRemotes"> | null): Tracker | null {
  if (setting === "off") return null;
  if (setting) return setting;
  const host = snapshot?.webRemotes.find((remote) => remote.name === "origin")?.host ?? snapshot?.webRemotes[0]?.host;
  if (host === "github") return { kind: "github", site: "", keys: [] };
  if (host === "gitlab") return { kind: "gitlab", site: "", keys: [] };
  if (host === "gitea") return { kind: "forgejo", site: "", keys: [] };
  return null;
}

/** Jira's and Linear's keys look like FEAST-12; GitHub's, GitLab's and Forgejo's like #12. */
const KEY = /\b([A-Z][A-Z0-9_]{1,9})-(\d{1,7})\b/g;
const NUMBER = /(^|[^\w&/])#(\d{1,7})\b/g;

/** The issues `text` mentions, in order, each once. */
export function issueKeys(text: string, tracker: Tracker | null): string[] {
  if (!tracker) return [];
  const found: string[] = [];
  if (tracker.kind === "jira" || tracker.kind === "linear") {
    const projects = new Set(tracker.keys.map((key) => key.trim().toUpperCase()).filter(Boolean));
    for (const match of text.matchAll(KEY)) {
      if (projects.size === 0 || projects.has(match[1])) found.push(match[0]);
    }
  } else {
    for (const match of text.matchAll(NUMBER)) found.push(`#${match[2]}`);
  }
  return [...new Set(found)];
}

/** Where an issue is, without asking the tracker. */
export function issueUrl(key: string, tracker: Tracker, remote: WebRemote | undefined): string | null {
  switch (tracker.kind) {
    case "jira": {
      const site = tracker.site.trim().replace(/\/+$/, "");
      if (!site) return null;
      return `${site.includes("://") ? site : `https://${site}`}/browse/${key}`;
    }
    case "linear":
      return tracker.site.trim() ? `https://linear.app/${encodeURIComponent(tracker.site.trim())}/issue/${key}` : null;
    default:
      return remote ? referenceUrl(remote, key) : null;
  }
}

/** Words as part of a branch name: "Barber's apron" is "barber-s-apron", at most 40 characters. */
function nameSlug(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/** A branch name for working on an issue: "FEAST-12-barber-s-apron", or "12-barber-s-apron". */
export function branchNameFor(issue: { key: string; title: string }): string {
  const slug = nameSlug(issue.title);
  const key = issue.key.replace(/^#/, "");
  return slug ? `${key}-${slug}` : key;
}

/** A name for a new branch to commit to, from the commit's summary: "welcome-tour-for-new-notebooks". */
export const branchNameFromSummary = (summary: string) => nameSlug(summary);

/** Message parts with Jira's or Linear's issue keys (FEAST-12) in their text linked. */
export function linkIssueKeys(parts: MessagePart[], tracker: Tracker | null, remote: WebRemote | undefined): MessagePart[] {
  if (!tracker || (tracker.kind !== "jira" && tracker.kind !== "linear")) return parts;
  const keys = new Set(tracker.keys.map((key) => key.trim().toUpperCase()).filter(Boolean));
  return parts.flatMap((part) => {
    if (part.kind !== "text") return [part];
    const out: MessagePart[] = [];
    let last = 0;
    for (const match of part.text.matchAll(KEY)) {
      const url = keys.size === 0 || keys.has(match[1]) ? issueUrl(match[0], tracker, remote) : null;
      if (!url) continue;
      const start = match.index ?? 0;
      if (start > last) out.push({ kind: "text", text: part.text.slice(last, start) });
      out.push({ kind: "url", text: match[0], url });
      last = start + match[0].length;
    }
    if (last < part.text.length) out.push({ kind: "text", text: part.text.slice(last) });
    return out;
  });
}

/**
 * The Jira or Linear issue a branch is for, from its name: "FEAST-12" for
 * "feature/feast-12-barber-s-apron". Only these trackers' keys: a number alone (12-…) could
 * as well be a year or a version.
 */
export function branchIssueKey(branch: string | null, tracker: Tracker | null): string | null {
  if (!branch || !tracker || (tracker.kind !== "jira" && tracker.kind !== "linear")) return null;
  const projects = new Set(tracker.keys.map((key) => key.trim().toUpperCase()).filter(Boolean));
  for (const match of branch.toUpperCase().matchAll(KEY)) {
    if (projects.size === 0 || projects.has(match[1])) return match[0];
  }
  return null;
}

/** The summary with the branch's issue key in front ("FEAST-12: …"), unless it mentions it already. */
export function withIssueKey(summary: string, key: string | null): string {
  if (!key || summary.toUpperCase().includes(key)) return summary;
  return `${key}: ${summary}`;
}

/** A commit message template as a summary and a description, without git's comment lines. */
export function fromTemplate(text: string): { summary: string; description: string } {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.startsWith("#"));
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  const [summary = "", ...rest] = lines;
  return { summary: summary.trim(), description: rest.join("\n").replace(/^\n+/, "") };
}
