import { describe, expect, it } from "vitest";
import type { Action } from "../api";
import type { BranchSync } from "./branchSync";
import { branchesTracking, branchUpdate, withUpdateOthers } from "./branchUpdate";

const behind = (count: number, more: Partial<BranchSync> = {}): BranchSync => ({ ahead: 0, behind: count, upstream: "origin/main", ...more });
const onFeature = { head: "feature/offline-mode", elsewhere: false };

describe("updating a branch you're not on", () => {
  it("brings one that only lags behind up to its remote branch, staying where you are", () => {
    expect(branchUpdate("main", "441b82f", behind(3), onFeature)).toEqual({
      label: "Update main from origin/main",
      detail: "Adds its 3 new commits. You stay on feature/offline-mode.",
      action: { kind: "updateBranch", branch: "main", from: "origin/main", tip: "441b82f" },
    });
    expect(branchUpdate("main", "441b82f", behind(1), onFeature)?.detail).toBe("Adds its 1 new commit. You stay on feature/offline-mode.");
  });

  it("counts every commit it gets, as git does, when merges bring in more", () => {
    expect(branchUpdate("main", "441b82f", behind(2, { behindCommits: 7 }), onFeature)?.detail).toBe("Adds its 7 new commits. You stay on feature/offline-mode.");
  });

  it("doesn't say where you stay when no branch is checked out", () => {
    expect(branchUpdate("main", "441b82f", behind(3), { head: null, elsewhere: false })?.detail).toBe("Adds its 3 new commits.");
  });

  it("offers nothing when there's nothing to bring, or it's the checked-out branch", () => {
    expect(branchUpdate("main", "441b82f", behind(0), onFeature)).toBeNull();
    expect(branchUpdate("main", "441b82f", { ahead: 2, behind: 0, upstream: "origin/main" }, onFeature)).toBeNull();
    expect(branchUpdate("main", "441b82f", undefined, onFeature)).toBeNull();
    expect(branchUpdate("main", "441b82f", behind(3), { head: "main", elsewhere: false })).toBeNull();
  });

  it("leaves a branch whose remote branch was rebased to its own way of taking it", () => {
    expect(branchUpdate("main", "441b82f", behind(3, { ahead: 2, rebased: { inUpstream: 2, onlyHere: 0 } as BranchSync["rebased"] }), onFeature)).toBeNull();
  });

  it("says why it can't, for a branch with commits of its own", () => {
    expect(branchUpdate("feature/export", "e1", behind(2, { ahead: 1, upstream: "origin/feature/export" }), onFeature)).toEqual({
      label: "Update feature/export: it has commits of its own",
      detail: "Check it out and pull to combine them",
      action: null,
    });
  });

  it("says why it can't, for a branch checked out in another worktree", () => {
    expect(branchUpdate("main", "441b82f", behind(3), { head: "feature/offline-mode", elsewhere: true })).toEqual({
      label: "Update main from origin/main",
      detail: "It's checked out in another worktree. Pull there",
      action: null,
    });
  });

  it("finds the branches that track a remote branch, but the checked-out one", () => {
    const syncs = new Map<string, BranchSync>([
      ["main", behind(3)],
      ["trunk", behind(1)],
      ["feature/export", behind(2, { upstream: "origin/feature/export" })],
    ]);
    expect(branchesTracking("origin/main", syncs, "feature/offline-mode")).toEqual(["main", "trunk"]);
    expect(branchesTracking("origin/main", syncs, "main")).toEqual(["trunk"]);
    expect(branchesTracking("upstream/main", syncs, null)).toEqual([]);
  });
});

describe("Update other branches automatically", () => {
  it("asks every fetch to update the other branches when it's on", () => {
    expect(withUpdateOthers({ kind: "fetch" }, true)).toEqual({ kind: "fetch", updateOthers: true });
    expect(withUpdateOthers({ kind: "fetch", background: true }, true)).toEqual({ kind: "fetch", background: true, updateOthers: true });
    expect(withUpdateOthers({ kind: "fetchLatest" }, true)).toEqual({ kind: "fetchLatest", updateOthers: true });
  });

  it("changes nothing when it's off, or for anything but a fetch", () => {
    const fetch: Action = { kind: "fetch", background: true };
    expect(withUpdateOthers(fetch, false)).toBe(fetch);
    const pull: Action = { kind: "pull" };
    expect(withUpdateOthers(pull, true)).toBe(pull);
    const update: Action = { kind: "updateBranch", branch: "main", from: "origin/main", tip: "441b82f" };
    expect(withUpdateOthers(update, true)).toBe(update);
  });

  it("keeps a fetch's own choice", () => {
    expect(withUpdateOthers({ kind: "fetch", updateOthers: false }, true)).toEqual({ kind: "fetch", updateOthers: false });
  });
});
