import { describe, expect, it } from "vitest";
import type { CommitRow, RepoSnapshot } from "../api";
import type { MenuItem } from "../components/ContextMenu";
import type { RefPill } from "../lib/refs";
import type { MenuContext, OpenDialog } from "./context";
import { pillMenu } from "./labelMenus";

const commit = {
  id: "441b82f0c0ffee",
  kind: "commit",
  summary: "Prepare the 0.3 release notes",
  parents: ["3a1d2e0"],
  refs: [],
} as unknown as CommitRow;

/** A repository on feature/offline-mode, with origin, and nothing on a site. */
function context(options: { canChange?: boolean } = {}) {
  const opened: OpenDialog[] = [];
  const snapshot = {
    path: "/work/notebook",
    bare: false,
    headBranch: "feature/offline-mode",
    headCommit: "8257b84aaaaaaa",
    operation: null,
    worktree: null,
    remotes: ["origin"],
    webRemotes: [],
    upstream: null,
    commits: [commit],
    unlisted: [],
    paths: [],
  } as unknown as RepoSnapshot;
  const ctx = {
    snapshot,
    canChange: options.canChange ?? true,
    localBranches: new Set(["main", "feature/offline-mode"]),
    branchSyncs: new Map(),
    run: () => {},
    open: (dialog: OpenDialog) => opened.push(dialog),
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
    worktrees: [],
    openWorktree: () => {},
    compare: () => {},
    showRewrite: () => {},
    openUrl: () => {},
    notify: () => {},
  } as unknown as MenuContext;
  return { ctx, opened };
}

const pill = (name: string, kind: RefPill["kind"], local: boolean, remotes: string[] = []): RefPill => ({
  key: `${kind}:${name}`,
  name,
  kind,
  local,
  remotes,
  current: false,
});

const find = (items: MenuItem[], label: string) => items.find((item) => item.label === label);

describe("a label's New branch item", () => {
  it("starts a branch from a local branch that isn't checked out", () => {
    const { ctx, opened } = context();
    const items = pillMenu(ctx, pill("main", "branch", true, ["origin"]), commit);
    const item = find(items, "New branch from main…");
    expect(item?.disabled).toBe(false);
    item!.onSelect();
    expect(opened).toEqual([{ kind: "newBranch", target: commit, from: "main" }]);
  });

  it("comes after checking out and before renaming", () => {
    const { ctx } = context();
    const labels = pillMenu(ctx, pill("main", "branch", true, ["origin"]), commit).map((item) => item.label);
    const at = labels.indexOf("New branch from main…");
    expect(at).toBeGreaterThan(labels.indexOf("Check out main"));
    expect(at).toBeLessThan(labels.indexOf("Rename main…"));
  });

  it("starts a branch from a remote branch, named as it is there", () => {
    const { ctx, opened } = context();
    const items = pillMenu(ctx, pill("origin/feature/onboarding", "branch", false), commit);
    const labels = items.map((item) => item.label);
    expect(labels.indexOf("New branch from origin/feature/onboarding…")).toBe(labels.indexOf("Check out feature/onboarding (tracking origin/feature/onboarding)") + 1);
    find(items, "New branch from origin/feature/onboarding…")!.onSelect();
    expect(opened).toEqual([{ kind: "newBranch", target: commit, from: "origin/feature/onboarding" }]);
  });

  it("starts a branch from a tag", () => {
    const { ctx, opened } = context();
    const items = pillMenu(ctx, pill("v0.2.0", "tag", false), commit);
    const labels = items.map((item) => item.label);
    expect(labels.indexOf("New branch from v0.2.0…")).toBe(labels.indexOf("Check out v0.2.0 (detached)") + 1);
    find(items, "New branch from v0.2.0…")!.onSelect();
    expect(opened).toEqual([{ kind: "newBranch", target: commit, from: "v0.2.0" }]);
  });

  it("is offered on the checked-out branch too", () => {
    const { ctx } = context();
    const current = { ...pill("feature/offline-mode", "branch", true, ["origin"]), current: true };
    expect(find(pillMenu(ctx, current, commit), "New branch from feature/offline-mode…")?.disabled).toBe(false);
  });

  it("can't be chosen while something else is running", () => {
    const { ctx } = context({ canChange: false });
    expect(find(pillMenu(ctx, pill("main", "branch", true), commit), "New branch from main…")?.disabled).toBe(true);
    expect(find(pillMenu(ctx, pill("v0.2.0", "tag", false), commit), "New branch from v0.2.0…")?.disabled).toBe(true);
  });

  it("isn't on HEAD's label", () => {
    const { ctx } = context();
    const head = pillMenu(ctx, pill("HEAD", "head", false), commit).map((item) => item.label);
    expect(head.some((label) => label.startsWith("New branch"))).toBe(false);
  });
});
