// What's new in 0.22.0, for What's New and the release page (see clips.mjs).
import { STUDIO_PULL_REQUEST_CONVERSATIONS, STUDIO_PULL_REQUEST_DETAILS, STUDIO_PULL_REQUESTS } from "../demo.mjs";

/** Clicks what the pointer is on (with the right button, for its menu). */
const click = (page, button = "left") => page.mouse.click(page.pointerAt.x, page.pointerAt.y, { button });

/** Points at `target`, then clicks it, and waits `ms`. */
async function press(page, point, pause, target, ms, button) {
  await point(page, target);
  await pause(page, 250);
  await click(page, button);
  await pause(page, ms);
}

/** Where the pointer waits, before and after: outside what's recorded. */
async function rest(page, at) {
  page.pointerAt = at;
  await page.mouse.move(at.x, at.y);
}

/**
 * The window for the clips: 16 by 10, with the history and the details side by side. (A
 * recording is 1200 pixels wide whatever the window: a smaller one would show everything
 * bigger, and every change would cost more.)
 */
const WINDOW = { width: 1280, height: 800, storage: { "forgegit.sidebar.open": false } };

/** The bottom right corner of the window: where the pointer waits. */
const CORNER = { x: WINDOW.width - 1, y: WINDOW.height - 1 };

/** From under the toolbar to the bottom of the window. */
async function underToolbar(page) {
  const toolbar = await page.locator(".toolbar").boundingBox();
  const top = Math.round(toolbar.y + toolbar.height);
  return { x: 0, y: top, width: WINDOW.width, height: WINDOW.height - top };
}

/** A studio pull request (or its details), as Codeberg would have it. */
function onCodeberg(request) {
  const codeberg = (url) => url?.replace("https://github.com/example/feast/pull/", "https://codeberg.org/example/feast/pulls/").replace("https://github.com/", "https://codeberg.org/");
  // The list's checks are one verdict; the details' are each check, with a link to its run.
  const checks = Array.isArray(request.checks) ? request.checks.map((check) => ({ ...check, url: codeberg(check.url) })) : request.checks;
  return { ...request, forge: "forgejo", url: codeberg(request.url), checks };
}

export default {
  /**
   * The studio's pull requests on Codeberg: #12's badge opens it, with its checks and reviews,
   * and it's merged with Codeberg's own merge methods.
   */
  async codeberg({ open, point, pause, demos, record }) {
    const details = Object.fromEntries(Object.entries(STUDIO_PULL_REQUEST_DETAILS).map(([number, request]) => [number, onCodeberg(request)]));
    const page = await open(demos.studio, {
      ...WINDOW,
      fakes: {
        pullRequests: STUDIO_PULL_REQUESTS.map(onCodeberg),
        pullRequestDetails: details,
        conversations: structuredClone(STUDIO_PULL_REQUEST_CONVERSATIONS),
      },
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const badge = page.locator(".commit-list .pr-badge", { hasText: "#12" }).first();
    await badge.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const region = await underToolbar(page);
    const view = page.locator(".request-view");
    await rest(page, CORNER);
    await record(
      page,
      region,
      async () => {
        await pause(page, 900);
        await press(page, point, pause, badge, 0);
        await view.locator(".request-checks-head .site-chip", { hasText: "Codeberg" }).waitFor({ timeout: 10_000 });
        await pause(page, 1800);
        // Round the checks, not across them: each one shows its time where the pointer passes.
        const card = await view.locator(".request-status").boundingBox();
        await point(page, { x: card.x + card.width + 30, y: card.y + card.height + 14 });
        await point(page, { x: card.x + card.width + 30, y: card.y });
        await point(page, view.getByRole("button", { name: "Open on Codeberg" }));
        await pause(page, 900);
        await press(page, point, pause, view.locator(".request-status button", { hasText: "Merge…" }), 900);
        const dialog = page.locator(".dialog", { hasText: "Merge pull request #12?" });
        await press(page, point, pause, dialog.locator("button.primary-button"), 0);
        await page.locator(".toast", { hasText: "Merged #12" }).waitFor({ timeout: 5000 });
        await pause(page, 1600);
        await point(page, CORNER);
        await pause(page, 300);
      },
      { fadeBack: true },
    );
    await page.close();
  },

  /**
   * store.ts's history, from its menu in a commit's details: the switch in the banner lists
   * only the commits that changed it, then every commit again, and Esc closes it.
   */
  async "only-these-commits"({ open, point, pause, demos, record }) {
    const page = await open(demos.notebook, WINDOW);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator(".commit-row", { hasText: "Speed up opening large notebooks" }).first().click();
    const file = page.locator(".details .file", { hasText: "store.ts" }).first();
    await file.waitFor({ timeout: 15_000 });
    await page.waitForTimeout(800);
    const region = await underToolbar(page);
    const banner = page.locator(".view-banner", { hasText: "store.ts" });
    const only = banner.getByRole("switch", { name: "Only these commits" });
    await rest(page, CORNER);
    await record(page, region, async () => {
      await pause(page, 800);
      await press(page, point, pause, file, 600, "right");
      await press(page, point, pause, page.locator(".menu-item", { hasText: "Show this file's history" }), 0);
      await banner.waitFor({ timeout: 10_000 });
      await pause(page, 1600);
      // Up the details' right side, clear of their Hard reset button.
      await point(page, { x: WINDOW.width - 50, y: page.pointerAt.y - 200 });
      await press(page, point, pause, only, 0);
      await page.locator(".commit-row", { hasText: "Update dependencies" }).waitFor({ state: "detached", timeout: 10_000 });
      await pause(page, 2600);
      await press(page, point, pause, only, 0);
      await page.locator(".commit-row", { hasText: "Update dependencies" }).first().waitFor({ timeout: 10_000 });
      await pause(page, 1200);
      await press(page, point, pause, banner.getByRole("button", { name: "Close (Esc)" }), 0);
      await banner.waitFor({ state: "detached", timeout: 5000 });
      await pause(page, 600);
      await point(page, CORNER);
      await pause(page, 300);
    });
    await page.close();
  },
};
