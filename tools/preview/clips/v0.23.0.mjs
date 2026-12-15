// What's new in 0.23.0, for What's New and the release page (see clips.mjs).
import { demoForks, demoForksElsewhere } from "../demo.mjs";

/** Clicks what the pointer is on. */
const click = (page) => page.mouse.click(page.pointerAt.x, page.pointerAt.y);

/** Points at `target`, then clicks it, and waits `ms`. */
async function press(page, point, pause, target, ms) {
  await point(page, target);
  await pause(page, 250);
  await click(page);
  await pause(page, ms);
}

/** Where the pointer waits, before and after: outside what's recorded. */
async function rest(page, at) {
  page.pointerAt = at;
  await page.mouse.move(at.x, at.y);
}

/**
 * The window for the clips: tall enough for all eight forks. (A recording is 1200 pixels
 * wide whatever the window: a smaller one would show everything bigger, and every change
 * would cost more.)
 */
const WINDOW = { width: 1280, height: 840, storage: { "forgegit.sidebar.open": false } };

/** The bottom right corner of the window: where the pointer waits. */
const CORNER = { x: WINDOW.width - 1, y: WINDOW.height - 1 };

/** From under the toolbar to the bottom of the window. */
async function underToolbar(page) {
  const toolbar = await page.locator(".toolbar").boundingBox();
  const top = Math.round(toolbar.y + toolbar.height);
  return { x: 0, y: top, width: WINDOW.width, height: WINDOW.height - top };
}

export default {
  /**
   * Your forks on GitHub, GitLab and Codeberg in one list: GitLab's alone, one of them
   * opened to its original's new commits and synced with git, then Codeberg's, then all.
   */
  async "forks-elsewhere"({ open, point, pause, demos, record }) {
    const elsewhere = demoForksElsewhere();
    const page = await open(demos.notebook, {
      ...WINDOW,
      fakes: {
        github: { account: { login: "maya-chen", name: "Maya Chen" }, forks: demoForks() },
        gitlab: { account: { username: "maya.chen", name: "Maya Chen" }, forks: elsewhere.gitlab },
        forgejo: { accounts: { "codeberg.org": { username: "maya", name: "Maya Chen" } }, forks: elsewhere.forgejo },
      },
      // Shown, and looked at just now, so Auto doesn't sync anything while it's recorded.
      storage: { ...WINDOW.storage, "forgegit.forks.shown": true, "forgegit.forks.run": { time: Date.now(), results: [] } },
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const button = page.locator(".toolbar").getByRole("button", { name: "Your forks", exact: true });
    await button.waitFor({ timeout: 15_000 });
    await button.click();
    const view = page.locator(".forks-view");
    await view.locator(".forks-summary", { hasText: "on GitHub, GitLab and Codeberg" }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(900);
    const sites = view.getByRole("group", { name: "Show the forks on" });
    const fonts = view.getByRole("listitem", { name: "maya.chen/pixel-fonts on GitLab" });
    const region = await underToolbar(page);
    await rest(page, CORNER);
    await record(
      page,
      region,
      async () => {
        await pause(page, 1000);
        await press(page, point, pause, sites.getByRole("button", { name: /^GitLab/ }), 0);
        await view.locator(".forks-summary", { hasText: "on GitLab" }).waitFor({ timeout: 5000 });
        await pause(page, 1300);
        await press(page, point, pause, fonts.locator(".forks-name"), 0);
        await fonts.getByText("Kerning for the small sizes").waitFor({ timeout: 5000 });
        await pause(page, 1500);
        await press(page, point, pause, view.getByRole("button", { name: "Sync maya.chen/pixel-fonts on GitLab" }), 0);
        await fonts.locator(".forks-state.good", { hasText: "Synced" }).waitFor({ timeout: 10_000 });
        await pause(page, 1800);
        await press(page, point, pause, sites.getByRole("button", { name: /^Codeberg/ }), 0);
        await view.getByRole("listitem", { name: "maya/glyph-maps on Codeberg" }).waitFor({ timeout: 5000 });
        await pause(page, 1500);
        await press(page, point, pause, sites.getByRole("button", { name: /^All/ }), 0);
        await view.locator(".forks-summary", { hasText: "on GitHub, GitLab and Codeberg" }).waitFor({ timeout: 5000 });
        await pause(page, 1200);
        await point(page, CORNER);
        await pause(page, 300);
      },
      // A sync can't be undone on screen: the end fades back to the start.
      { fadeBack: true },
    );
    await page.close();
  },
};
