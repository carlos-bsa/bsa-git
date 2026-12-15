import { describe, expect, it } from "vitest";
import type { CommitRow } from "../api";
import { squashable, squashMessage, type SquashPlan } from "./squash";

const commit = (id: string, parents: string[], author = "Maya Chen", kind = "commit") =>
  ({ id, kind, parents, summary: `Commit ${id}`, authorName: author, authorEmail: `${author.split(" ")[0].toLowerCase()}@example.com`, refs: [] }) as unknown as CommitRow;

describe("squashable", () => {
  // c5 ← c4 ← c3 ← c2 ← c1, on main; x1 on another branch.
  const commits = [commit("c5", ["c4"]), commit("c4", ["c3"]), commit("c3", ["c2"]), commit("c2", ["c1"]), commit("c1", []), commit("x1", ["c1"])];
  const byId = new Map(commits.map((c) => [c.id, c]));
  const history = new Set(["c5", "c4", "c3", "c2", "c1"]);
  const snapshot = { headBranch: "main", headCommit: "c5", commits };
  const pick = (...ids: string[]) => ids.map((id) => byId.get(id)!);
  const ids = (plan: SquashPlan | string) => (typeof plan === "string" ? plan : plan.oldestFirst.map((c) => c.id));

  it("takes commits that follow one another, oldest first, and counts the ones after them", () => {
    expect(ids(squashable(pick("c5", "c4", "c3"), snapshot, history, byId))).toEqual(["c3", "c4", "c5"]);
    expect((squashable(pick("c5", "c4", "c3"), snapshot, history, byId) as SquashPlan).later).toBe(0);
    const middle = squashable(pick("c3", "c2"), snapshot, history, byId) as SquashPlan;
    expect(ids(middle)).toEqual(["c2", "c3"]);
    expect(middle.later).toBe(2);
    // The very first commit too, in whatever order they were selected.
    expect(ids(squashable(pick("c1", "c2"), snapshot, history, byId))).toEqual(["c1", "c2"]);
  });

  it("says what's between them", () => {
    expect(squashable(pick("c5", "c3"), snapshot, history, byId)).toBe("“Commit c4” is between them");
    expect(squashable(pick("c5", "c2"), snapshot, history, byId)).toBe("“Commit c4” and 1 more are between them");
  });

  it("says why it can't", () => {
    expect(squashable(pick("c5", "c4"), { ...snapshot, headBranch: null }, history, byId)).toBe("check out a branch first");
    expect(squashable(pick("c5", "c4"), { ...snapshot, paths: ["a.txt"] }, history, byId)).toContain("Only these commits");
    expect(squashable(pick("c5"), snapshot, history, byId)).toBe("select two or more commits");
    expect(squashable(pick("x1", "c1"), snapshot, history, byId)).toBe("“Commit x1” isn't on main");
    expect(squashable([commit("wt", [], "Maya Chen", "worktree"), ...pick("c5")], snapshot, history, byId)).toBe("they include a stash or the uncommitted changes");
  });

  it("refuses merges among them or after them", () => {
    // m2 merges side into c2's line; c3 comes after it.
    const merged = [commit("c3", ["m2"]), commit("m2", ["c2", "s1"]), commit("s1", ["c1"]), commit("c2", ["c1"]), commit("c1", [])];
    const mergedById = new Map(merged.map((c) => [c.id, c]));
    const mergedHistory = new Set(merged.map((c) => c.id));
    const on = { headBranch: "main", headCommit: "c3", commits: merged };
    const of = (...ids: string[]) => ids.map((id) => mergedById.get(id)!);
    expect(squashable(of("c3", "m2"), on, mergedHistory, mergedById)).toBe("one of them is a merge commit");
    expect(squashable(of("c2", "c1"), on, mergedHistory, mergedById)).toBe("the commits after them include merges");
    expect(squashable(of("c3", "s1"), on, mergedHistory, mergedById)).toBe("they aren't one after another");
  });
});

describe("squashMessage", () => {
  const oldestFirst = [commit("a", [], "Maya Chen"), commit("b", ["a"], "Maya Chen"), commit("c", ["b"], "Lena Fischer"), commit("d", ["c"], "Lena Fischer")];
  oldestFirst[1].summary = "fixup! Commit a";

  it("starts from the oldest one's message, lists the others and credits their authors", () => {
    expect(squashMessage(oldestFirst, { summary: "Commit a", body: "Why it's needed." })).toEqual({
      summary: "Commit a",
      body: "Why it's needed.\n\n- Commit c\n- Commit d\n\nCo-authored-by: Lena Fischer <lena@example.com>",
    });
  });

  it("doesn't credit someone twice", () => {
    expect(squashMessage(oldestFirst, { summary: "Commit a", body: "Co-authored-by: Lena F <LENA@example.com>" }).body).toBe(
      "Co-authored-by: Lena F <LENA@example.com>\n\n- Commit c\n- Commit d",
    );
  });
});
