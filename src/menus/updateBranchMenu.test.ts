import { describe, expect, it } from "vitest";
import type { Action, CommitRow, RepoSnapshot, Worktree } from "../api";
import type { MenuItem } from "../components/ContextMenu";
import type { BranchSync } from "../lib/branchSync";
import type { RefPill } from "../lib/refs";
import type { MenuContext } from "./context";
import { pillMenu } from "./labelMenus";

// main is 3 behind origin/main and isn't checked out; feature/export has gone both ways.
const main = { id: "441b82f0c0ffee", kind: "commit", summary: "Prepare the 0.3 release notes", parents: [], refs: [{ kind: "branch", name: "main", upstream: "origin/main" }] } as unknown as CommitRow;
const remoteMain = { id: "9b9f53e7eec3f", kind: "commit", summary: "Fix sync on slow connections", parents: [main.id], refs: [{ kind: "remote", name: "origin/main" }] } as unknown as CommitRow;
const exported = { id: "e1e1e1e1", kind: "commit", summary: "Name the zip after the notebook", parents: [], refs: [{ kind: "branch", name: "feature/export" }] } as unknown as CommitRow;

function context(options: { canChange?: boolean; head?: string; worktrees?: Worktree[] } = {}) {
  const ran: Action[] = [];
  const snapshot = {
    path: "/work/notebook",
    bare: false,
    headBranch: options.head ?? "feature/offline-mode",
    headCommit: "8257b84aaaaaaa",
    operation: null,
    worktree: null,
    remotes: ["origin"],
    webRemotes: [],
    upstream: null,
    commits: [remoteMain, main, exported],
    unlisted: [],
    paths: [],
  } as unknown as RepoSnapshot;
  const ctx = {
    snapshot,
    canChange: options.canChange ?? true,
    localBranches: new Set(["main", "feature/export", "feature/offline-mode"]),
    branchSyncs: new Map<string, BranchSync>([
      ["main", { ahead: 0, behind: 3, upstream: "origin/main" }],
      ["feature/export", { ahead: 1, behind: 1, upstream: "origin/feature/export" }],
    ]),
    run: (action: Action) => ran.push(action),
    open: () => {},
    requests: null,
    stackOf: () => undefined,
    focus: () => {},
    visibility: { solo: [], hidden: [] },
    setHidden: () => {},
    solo: () => {},
    pins: [],
    togglePin: () => {},
    protectedBranches: ["main"],
    toggleProtected: () => {},
    worktrees: options.worktrees ?? [],
    openWorktree: () => {},
    compare: () => {},
    showRewrite: () => {},
    openUrl: () => {},
    notify: () => {},
  } as unknown as MenuContext;
  return { ctx, ran };
}

const pill = (name: string, local: boolean, current = false): RefPill => ({ key: `branch:${name}`, name, kind: "branch", local, remotes: [], current });
const labels = (items: MenuItem[]) => items.map((item) => item.label);
const find = (items: MenuItem[], label: string) => items.find((item) => item.label === label);

describe("a branch's Update item", () => {
  it("updates a branch you're not on, right after checking it out", () => {
    const { ctx, ran } = context();
    const items = pillMenu(ctx, pill("main", true), main);
    const all = labels(items);
    expect(all.indexOf("Update main from origin/main")).toBe(all.indexOf("Check out main") + 1);
    const update = find(items, "Update main from origin/main")!;
    expect(update.detail).toBe("Adds its 3 new commits. You stay on feature/offline-mode.");
    expect(update.disabled).toBe(false);
    update.onSelect?.();
    expect(ran).toEqual([{ kind: "updateBranch", branch: "main", from: "origin/main", tip: main.id }]);
  });

  it("is offered on the remote branch's label too", () => {
    const { ctx, ran } = context();
    const items = pillMenu(ctx, pill("origin/main", false), remoteMain);
    const all = labels(items);
    expect(all.indexOf("Update main from origin/main")).toBe(all.indexOf("Check out main") + 1);
    find(items, "Update main from origin/main")!.onSelect?.();
    // The local branch's own commit, not the remote branch's.
    expect(ran).toEqual([{ kind: "updateBranch", branch: "main", from: "origin/main", tip: main.id }]);
  });

  it("isn't there for the checked-out branch, which pull brings up to date", () => {
    const { ctx } = context({ head: "main" });
    expect(labels(pillMenu(ctx, pill("main", true, true), main)).some((label) => label.startsWith("Update "))).toBe(false);
    expect(labels(pillMenu(ctx, pill("origin/main", false), remoteMain)).some((label) => label.startsWith("Update "))).toBe(false);
  });

  it("says why not for a branch with commits of its own", () => {
    const { ctx } = context();
    const item = find(pillMenu(ctx, pill("feature/export", true), exported), "Update feature/export: it has commits of its own")!;
    expect(item.disabled).toBe(true);
    expect(item.detail).toBe("Check it out and pull to combine them");
  });

  it("says why not for a branch checked out in another worktree", () => {
    const tree = { path: "/work/notebook-main", branch: "main", head: main.id, main: false, current: false, locked: false, prunable: false };
    const { ctx } = context({ worktrees: [tree] });
    const item = find(pillMenu(ctx, pill("main", true), main), "Update main from origin/main")!;
    expect(item.disabled).toBe(true);
    expect(item.detail).toBe("It's checked out in another worktree. Pull there");
  });

  it("can't be used while something else runs", () => {
    const { ctx } = context({ canChange: false });
    expect(find(pillMenu(ctx, pill("main", true), main), "Update main from origin/main")?.disabled).toBe(true);
  });
});
