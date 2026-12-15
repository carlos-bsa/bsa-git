// What's new in 0.21.0, for What's New and the release page (see clips.mjs).
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Clicks what the pointer is on (with the right button, for its menu). */
const click = (page, button = "left") => page.mouse.click(page.pointerAt.x, page.pointerAt.y, { button });

/** Types like a person. */
const type = (page, text) => page.keyboard.type(text, { delay: 70 });

/** Points at `target`, then clicks it, and waits `ms`. */
async function press(page, point, pause, target, ms, button) {
  await point(page, target);
  await pause(page, 250);
  await click(page, button);
  await pause(page, ms);
}

/**
 * `point`, by way of the details panel: across the history, each row the pointer passes
 * lights its own lane over the whole graph, which costs a recording nearly as much as a click.
 * So it goes out to the panel, along it, and in at the target's height. With a menu or a
 * dialog open over the history, it goes straight there.
 */
const alongside = (point) => async (page, target) => {
  const panel = await page.locator("aside.details").boundingBox();
  if (!panel || (await page.locator(".context-menu, .dialog").count())) return point(page, target);
  const box = "x" in target && !("boundingBox" in target) ? { ...target, width: 0, height: 0 } : await target.boundingBox();
  const y = box.y + box.height / 2;
  const from = page.pointerAt;
  const x = from.x >= panel.x ? from.x : panel.x + 32;
  if (x !== from.x) await point(page, { x, y: from.y });
  if (Math.abs(y - from.y) > 2) await point(page, { x, y });
  await point(page, target);
};

/** Where the pointer waits, before and after: outside what's recorded. */
async function rest(page, at) {
  page.pointerAt = at;
  await page.mouse.move(at.x, at.y);
}

/** Lena, as the demos' people are: not whoever records, nor signed as them. */
const LENA = { GIT_AUTHOR_NAME: "Lena Fischer", GIT_AUTHOR_EMAIL: "lena@example.com", GIT_COMMITTER_NAME: "Lena Fischer", GIT_COMMITTER_EMAIL: "lena@example.com" };

/** git in `cwd`, as Lena. */
const gitIn = (cwd) => (...args) =>
  execFileSync("git", ["-C", cwd, "-c", "commit.gpgsign=false", "-c", "protocol.file.allow=always", ...args], {
    encoding: "utf8",
    env: { ...process.env, ...LENA },
  }).trim();

/**
 * The notebook's editor kit at the version its commits use: the demo leaves it older, which
 * would show as a change to commit and a bar offering to update it.
 */
function kitUpToDate(notebook) {
  gitIn(notebook)("submodule", "update", "-q");
}

/** The branches the scenes make, here and on origin. */
const SCENE_BRANCHES = ["sidebar-width", "sidebar-polish", "upstairs-rooms"];

/**
 * The notebook as the demo made it, with main checked out: the scenes share it, and another
 * scene's branch would be one more lane in the history, and its commits more rows.
 */
function tidy(notebook) {
  const git = gitIn(notebook);
  git("checkout", "-q", "main");
  kitUpToDate(notebook);
  for (const name of SCENE_BRANCHES) {
    if (git("branch", "--list", name)) git("branch", "-q", "-D", name);
    if (git("branch", "-r", "--list", `origin/${name}`)) git("push", "-q", "origin", "--delete", name);
  }
}

/** `name`, made again from main with `commits` ([file, text, message]) and checked out. */
function branchOfLenas(notebook, name, commits) {
  const git = gitIn(notebook);
  tidy(notebook);
  git("checkout", "-q", "-b", name);
  for (const [file, text, message] of commits) {
    mkdirSync(join(notebook, file, ".."), { recursive: true });
    writeFileSync(join(notebook, file), text);
    git("add", file);
    // Only this file: the demo leaves other changes staged, for the uncommitted changes.
    git("commit", "-q", "-m", message, "--", file);
  }
}

/**
 * The demo's staged file, unstaged: then what a soft reset stages is only its commits' files,
 * and moving the branch back (as Undo does) leaves nothing staged, as its message says.
 */
const nothingStaged = (notebook) => gitIn(notebook)("reset", "-q");

/** sidebar-polish: three commits of Lena's on main, not protected as main is. */
const sidebarPolish = (notebook) =>
  branchOfLenas(notebook, "sidebar-polish", [
    ["src/ui/sidebar/collapse.tsx", "collapse on small windows\n", "Collapse the sidebar in small windows"],
    ["src/ui/sidebar/width.ts", "remember the width\n", "Remember the sidebar's width"],
    ["src/ui/sidebar/scroll.css", "thin scrollbar\n", "Fix the sidebar's scrollbar"],
  ]);

/**
 * The window for the history's clips: 16 by 10, with the history and the details side by side,
 * and tall enough for a commit's whole menu. (A recording is 1200 pixels wide whatever the
 * window: a smaller one would show everything bigger, and every change would cost more.)
 */
const HISTORY = { width: 1280, height: 800, storage: { "forgegit.sidebar.open": false } };

/** The bottom right corner of a window `{ width, height }`: where the pointer waits. */
const corner = ({ width, height }) => ({ x: width - 1, y: height - 1 });

/**
 * The checked-out commit's row: selected when a history clip starts, and again at its end, so
 * the fade back to the start changes little.
 */
const headRow = (page) => page.locator(".commit-row", { has: page.locator(".ref-pill.current") }).first();

/** From under the toolbar to the bottom of the window. */
async function underToolbar(page) {
  const toolbar = await page.locator(".toolbar").boundingBox();
  const top = Math.round(toolbar.y + toolbar.height);
  const { width, height } = page.viewportSize();
  return { x: 0, y: top, width, height: height - top };
}

export default {
  /**
   * The notebook as if it were inside WSL, in Ubuntu: the status bar names the distribution
   * and shows the folder as it's known there. (Which git it uses is the chip's tooltip, which
   * a headless browser doesn't draw.)
   */
  async wsl({ open, point, pause, demos, record }) {
    tidy(demos.notebook);
    const page = await open(demos.notebook, {
      width: 1152,
      height: 720,
      fakes: { wsl: { distro: "Ubuntu", path: "/home/sam/notebook", git: "2.43.0" } },
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const chip = page.locator(".wsl-chip");
    await chip.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    // The bottom right of the window, where the status bar ends: 16 by 10.
    const width = 576;
    const height = 360;
    await rest(page, { x: 1151, y: 400 });
    await record(page, { x: 1152 - width, y: 720 - height, width, height }, async () => {
      await pause(page, 800);
      await point(page, chip);
      await pause(page, 1500);
      await point(page, { x: 1151, y: 400 });
      await pause(page, 600);
    });
    await page.close();
  },

  /**
   * Three commits of Lena's, each changing the sidebar's width.ts: from the newest one's
   * changes, the bar over them steps to the same file in the older commits and back, the
   * details following along.
   */
  async "step-commits"({ open, point, pause, demos, record }) {
    const min = "export const MIN = 180;\n";
    const max = "export const MAX = 420;\n";
    const saved = 'export const SAVED = "sidebar.width";\n';
    branchOfLenas(demos.notebook, "sidebar-width", [
      ["src/ui/sidebar/width.ts", min, "Give the sidebar a smallest width"],
      ["src/ui/sidebar/width.ts", min + max, "Give the sidebar a largest width"],
      ["src/ui/sidebar/width.ts", min + max + saved, "Remember the sidebar's width"],
    ]);
    const page = await open(demos.notebook, HISTORY);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".commit-row", { hasText: "Remember the sidebar's width" }).click();
    await page.locator(".details .file", { hasText: "width.ts" }).first().click();
    const bar = page.locator(".diff-view .diff-commit-bar");
    await bar.locator(".diff-commit-summary", { hasText: "Remember the sidebar's width" }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(1000);
    const region = await underToolbar(page);
    const older = bar.getByRole("button", { name: "Older commit" });
    const newer = bar.getByRole("button", { name: "Newer commit" });
    await rest(page, corner(HISTORY));
    await record(page, region, async () => {
      await pause(page, 900);
      await press(page, point, pause, older, 1500);
      await press(page, point, pause, older, 1500);
      await press(page, point, pause, newer, 1200);
      await press(page, point, pause, newer, 1300);
      await point(page, corner(HISTORY));
      await pause(page, 300);
    });
    await page.close();
  },

  /**
   * sidebar-polish soft reset to its first commit: the two after it come off, their files
   * staged in the uncommitted changes, then Undo puts them back.
   */
  async "soft-reset"({ open, point, pause, demos, record }) {
    sidebarPolish(demos.notebook);
    nothingStaged(demos.notebook);
    const page = await open(demos.notebook, HISTORY);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const first = page.locator(".commit-row", { hasText: "Collapse the sidebar in small windows" });
    await first.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const region = await underToolbar(page);
    await rest(page, corner(HISTORY));
    const go = alongside(point);
    await record(
      page,
      region,
      async () => {
        await pause(page, 500);
        await press(page, go, pause, first, 800, "right");
        await press(page, go, pause, page.locator(".menu-item", { hasText: "Soft reset sidebar-polish to this commit" }), 0);
        const toast = page.locator(".toast", { hasText: "Moved sidebar-polish back" });
        await toast.waitFor({ timeout: 15_000 });
        await pause(page, 500);
        await press(page, go, pause, page.locator(".commit-row", { has: page.locator(".summary.wip") }), 2000);
        await press(page, go, pause, toast.getByRole("button", { name: "Undo" }), 0);
        await page.locator(".commit-row", { hasText: "Fix the sidebar's scrollbar" }).waitFor({ timeout: 15_000 });
        await pause(page, 1000);
        await press(page, go, pause, headRow(page), 400);
        await go(page, corner(HISTORY));
        await pause(page, 200);
      },
      { fadeBack: true },
    );
    await page.close();
  },

  /**
   * An older commit's message, edited in the panel on the right: the commit after it is
   * made again on top, then Undo puts the branch back.
   */
  async "edit-message"({ open, point, pause, demos, record }) {
    sidebarPolish(demos.notebook);
    nothingStaged(demos.notebook);
    const page = await open(demos.notebook, HISTORY);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const row = page.locator(".commit-row", { hasText: "Remember the sidebar's width" });
    await row.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const region = await underToolbar(page);
    await rest(page, corner(HISTORY));
    const go = alongside(point);
    await record(
      page,
      region,
      async () => {
        await pause(page, 500);
        await press(page, go, pause, row, 800, "right");
        await press(page, go, pause, page.locator(".menu-item", { hasText: "Edit this commit's message…" }), 600);
        await press(page, go, pause, page.getByLabel("Commit summary"), 200);
        await page.keyboard.press("End");
        await type(page, " between launches");
        await pause(page, 500);
        await press(page, go, pause, page.locator(".message-edit").getByRole("button", { name: "Save message" }), 0);
        const toast = page.locator(".toast", { hasText: "Edited the message" });
        await toast.waitFor({ timeout: 15_000 });
        await pause(page, 1800);
        await press(page, go, pause, toast.getByRole("button", { name: "Undo" }), 0);
        await page.locator(".commit-row", { hasText: "between launches" }).waitFor({ state: "detached", timeout: 15_000 });
        await pause(page, 900);
        await press(page, go, pause, headRow(page), 400);
        await go(page, corner(HISTORY));
        await pause(page, 200);
      },
      { fadeBack: true },
    );
    await page.close();
  },

  /**
   * An older commit's contents, edited: its file comes back staged with its message, the
   * history marks what's being edited, a new test file is staged too, and it's saved. Undo
   * then puts the branch back, so the clip ends where it began.
   */
  async "edit-contents"({ open, point, pause, demos, record }) {
    sidebarPolish(demos.notebook);
    nothingStaged(demos.notebook);
    const page = await open(demos.notebook, HISTORY);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const row = page.locator(".commit-row", { hasText: "Collapse the sidebar in small windows" });
    await row.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const region = await underToolbar(page);
    await rest(page, corner(HISTORY));
    const go = alongside(point);
    await record(
      page,
      region,
      async () => {
        await pause(page, 500);
        await press(page, go, pause, row, 800, "right");
        await press(page, go, pause, page.locator(".menu-item", { hasText: "Edit this commit's contents…" }), 400);
        const editIt = page.getByRole("button", { name: "Edit it" });
        if (await editIt.isVisible().catch(() => false)) await press(page, go, pause, editIt, 0);
        await page.locator(".operation-bar.editing").waitFor({ timeout: 15_000 });
        await pause(page, 1800);
        // A file added to it, as if saved from an editor.
        writeFileSync(join(demos.notebook, "src/ui/sidebar/collapse.test.tsx"), "collapses below 900 pixels\n");
        await page.keyboard.press("F5");
        await page.locator(".details").getByText("collapse.test.tsx").first().waitFor({ timeout: 10_000 });
        await pause(page, 500);
        await press(page, go, pause, page.locator(".details").getByRole("button", { name: "Stage all", exact: true }), 800);
        await press(page, go, pause, page.locator(".details").getByRole("button", { name: "Save commit" }), 0);
        const saved = page.locator(".toast", { hasText: "Saved the edited commit" });
        await saved.waitFor({ timeout: 15_000 });
        await pause(page, 1600);
        await press(page, go, pause, saved.getByRole("button", { name: "Undo" }), 0);
        await page.locator(".toast", { hasText: "Moved sidebar-polish back" }).waitFor({ timeout: 15_000 });
        await pause(page, 900);
        await press(page, go, pause, headRow(page), 400);
        await go(page, corner(HISTORY));
        await pause(page, 200);
      },
      { fadeBack: true },
    );
    await page.close();
  },

  /**
   * upstairs-rooms, checked out, rebased onto a newer main elsewhere and force-pushed, while
   * it still has its old commits here: the sidebar marks it, double-clicking origin's version
   * shows that both commits are in it, and takes it, then Undo puts them back. Last, as it
   * moves origin's main for the rebase.
   */
  async "take-rebased"({ open, point, pause, demos, record }) {
    const notebook = gitIn(demos.notebook);
    tidy(demos.notebook);
    const scratch = mkdtempSync(join(tmpdir(), "forgegit-clip-rebased-"));
    try {
      const tree = join(scratch, "tree");
      notebook("worktree", "add", "-q", "-b", "upstairs-rooms", tree, "origin/main");
      const git = gitIn(tree);
      for (const [file, text, message] of [
        ["rooms/landing.md", "A narrow landing.\n", "Add the upstairs landing"],
        ["rooms/bedrooms.md", "Three bedrooms.\n", "Sketch the three bedrooms"],
      ]) {
        mkdirSync(join(tree, "rooms"), { recursive: true });
        writeFileSync(join(tree, file), text);
        git("add", file);
        git("commit", "-q", "-m", message);
      }
      git("push", "-q", "-u", "origin", "upstairs-rooms");
      notebook("worktree", "remove", "--force", tree);
      const elsewhere = join(scratch, "elsewhere");
      execFileSync("git", ["clone", "-q", notebook("remote", "get-url", "origin"), elsewhere]);
      const there = gitIn(elsewhere);
      writeFileSync(join(elsewhere, "kitchen.md"), "A hearth.\n");
      there("add", "kitchen.md");
      there("commit", "-q", "-m", "Furnish the kitchen");
      there("push", "-q", "origin", "HEAD");
      there("checkout", "-q", "upstairs-rooms");
      there("rebase", "-q", "origin/main");
      there("push", "-q", "--force", "origin", "upstairs-rooms");
      notebook("fetch", "-q", "origin");
      notebook("checkout", "-q", "upstairs-rooms");
      kitUpToDate(demos.notebook);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    // With the sidebar, for its mark (HISTORY leaves it closed).
    const size = { width: HISTORY.width, height: HISTORY.height };
    const page = await open(demos.notebook, size);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const mark = page.locator(".sidebar-item", { hasText: "upstairs-rooms" }).locator(".sidebar-counts.rebased");
    await mark.waitFor({ timeout: 15_000 });
    const label = page.locator('.commit-row .ref-pill[data-hint^="Branch origin/upstairs-rooms"]').first();
    await label.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const region = await underToolbar(page);
    await rest(page, corner(size));
    const go = alongside(point);
    await record(
      page,
      region,
      async () => {
        await pause(page, 400);
        await go(page, mark);
        await pause(page, 1000);
        // Up the sidebar first, then across: through the history, each row lights its lane.
        const at = await label.boundingBox();
        await point(page, { x: page.pointerAt.x, y: at.y + at.height / 2 });
        await point(page, label);
        await pause(page, 250);
        await label.dblclick();
        const dialog = page.locator(".dialog", { hasText: "origin's" });
        await dialog.getByRole("button", { name: "Use origin's version" }).waitFor({ timeout: 10_000 });
        await pause(page, 1600);
        await press(page, point, pause, dialog.getByRole("button", { name: "Use origin's version" }), 0);
        const toast = page.locator(".toast", { hasText: "upstairs-rooms now matches origin/upstairs-rooms" });
        await toast.waitFor({ timeout: 15_000 });
        await pause(page, 1200);
        await press(page, go, pause, toast.getByRole("button", { name: "Undo" }), 0);
        await mark.waitFor({ timeout: 15_000 });
        await pause(page, 800);
        await press(page, go, pause, headRow(page), 400);
        await go(page, corner(size));
        await pause(page, 200);
      },
      { fadeBack: true },
    );
    await page.close();
  },
};
