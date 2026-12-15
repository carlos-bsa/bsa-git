import { describe, expect, it } from "vitest";
import type { WebRemote } from "../api";
import { branchUrl, coAuthors, commitUrl, linkify, newPullRequestUrl, siteName } from "./weblinks";

const github: WebRemote = { name: "origin", host: "github", url: "https://github.com/shikoko/feast" };
const gitlab: WebRemote = { name: "origin", host: "gitlab", url: "https://gitlab.com/shikoko/feast" };

describe("web links", () => {
  it("links commits and branches on each site", () => {
    expect(siteName(github)).toBe("GitHub");
    expect(commitUrl(github, "abc")).toBe("https://github.com/shikoko/feast/commit/abc");
    expect(commitUrl(gitlab, "abc")).toBe("https://gitlab.com/shikoko/feast/-/commit/abc");
    expect(branchUrl(github, "feat/Barber v2")).toBe("https://github.com/shikoko/feast/tree/feat/Barber%20v2");
    expect(newPullRequestUrl(github, "feat/menu")).toContain("feat/menu");
  });

  it("says Codeberg by the remote's host, not by those words anywhere in its address", () => {
    const gitea = (url: string): WebRemote => ({ name: "origin", host: "gitea", url });
    expect(siteName(gitea("https://codeberg.org/shikoko/feast"))).toBe("Codeberg");
    expect(siteName(gitea("https://CODEBERG.org/shikoko/feast"))).toBe("Codeberg");
    expect(siteName(gitea("https://git.example.com/codeberg.org/feast"))).toBe("git.example.com");
    expect(siteName(gitea("https://codeberg.org.example.com:3000/shikoko/feast"))).toBe("codeberg.org.example.com:3000");
  });

  it("links a Forgejo server's branches, commits and new pull requests", () => {
    const codeberg: WebRemote = { name: "origin", host: "gitea", url: "https://codeberg.org/shikoko/feast" };
    expect(branchUrl(codeberg, "feat/menu")).toBe("https://codeberg.org/shikoko/feast/src/branch/feat/menu");
    expect(commitUrl(codeberg, "abc")).toBe("https://codeberg.org/shikoko/feast/commit/abc");
    expect(newPullRequestUrl(codeberg, "feat/menü")).toBe("https://codeberg.org/shikoko/feast/compare/feat/men%C3%BC");
  });

  it("finds links, issue numbers and commit ids in messages", () => {
    const parts = linkify("Fixes #12 (see https://example.com/x.) after a1b2c3d", github, (sha) => (sha === "a1b2c3d" ? "a1b2c3d4e5" : null));
    expect(parts).toEqual([
      { kind: "text", text: "Fixes " },
      { kind: "url", text: "#12", url: "https://github.com/shikoko/feast/issues/12" },
      { kind: "text", text: " (see " },
      { kind: "url", text: "https://example.com/x", url: "https://example.com/x" },
      { kind: "text", text: ".) after " },
      { kind: "commit", text: "a1b2c3d", id: "a1b2c3d4e5" },
    ]);
  });

  it("reads co-authors", () => {
    expect(coAuthors("Text\n\nCo-authored-by: Rosa Bell <rosa@example.com>\nco-authored-by:Theo <theo@example.com>")).toEqual([
      { name: "Rosa Bell", email: "rosa@example.com" },
      { name: "Theo", email: "theo@example.com" },
    ]);
  });
});
