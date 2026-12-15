// What's new in 0.25.0, for What's New and the release page (see clips.mjs).

/** Clicks what the pointer is on. */
const click = (page, options) => page.mouse.click(page.pointerAt.x, page.pointerAt.y, options);

/**
 * Points at `target`, then clicks it (with `options`: the button, or the pointer's pace), and
 * waits `ms`.
 */
async function press(page, point, pause, target, ms, options = {}) {
  await point(page, target, { pace: options.pace });
  await pause(page, 250);
  await click(page, { button: options.button });
  await pause(page, ms);
}

/** Where the pointer waits, before and after: outside what's recorded. */
async function rest(page, at) {
  page.pointerAt = at;
  await page.mouse.move(at.x, at.y);
}

/** Where a line's code starts (after `chars` characters) or ends, in the window. */
function textAt(cell, chars) {
  return cell.evaluate((element, chars) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let left = chars ?? Infinity;
    let last = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      last = node;
      if (left <= node.length) {
        range.setStart(node, left);
        range.collapse(true);
        const box = range.getBoundingClientRect();
        return { x: box.left, y: box.top + box.height / 2 };
      }
      left -= node.length;
    }
    range.selectNodeContents(last);
    const box = range.getBoundingClientRect();
    return { x: box.right, y: box.top + box.height / 2 };
  }, chars);
}

/** The window for the clips, without the sidebar: 16:10. */
const WINDOW = { width: 1280, height: 800, storage: { "forgegit.sidebar.open": false } };

/** The bottom right corner of the window: where the pointer waits. */
const CORNER = { x: WINDOW.width - 1, y: WINDOW.height - 1 };

/** A quicker pointer than the default, for moves across the window. */
const BRISK = 40;

export default {
  /**
   * A commit's changes to the notebook's store: code selected from a removed line into the
   * added ones (the numbers and signs stay out of it), then right-clicked, and the changes
   * copied as a patch.
   */
  async "copy-from-the-changes"({ open, point, pause, demos, record }) {
    const page = await open(demos.notebook, WINDOW);
    try {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const commit = page.locator(".commit-row", { hasText: "Speed up opening large notebooks" }).first();
      await commit.waitFor({ timeout: 15_000 });
      await commit.locator(".summary").click();
      await page.locator(".details .file", { hasText: "store.ts" }).first().click();
      const view = page.locator(".diff-view");
      const code = (text) => view.locator(".diff-row", { has: page.locator(".diff-text", { hasText: text }) }).first().locator(".diff-text");
      await code("upgrade(db) {").waitFor({ timeout: 10_000 });
      const menu = page.locator(".context-menu");
      await page.waitForTimeout(900);
      await rest(page, CORNER);
      await record(
        page,
        { x: 0, y: 0, width: WINDOW.width, height: WINDOW.height },
        async () => {
          await pause(page, 700);
          // From the start of a removed line, down into the added ones.
          await point(page, await textAt(code("upgrade(db) {"), 4), { pace: BRISK });
          await pause(page, 300);
          await page.mouse.down();
          await point(page, await textAt(code("if (oldVersion < 1)")), { pace: 10 });
          await page.mouse.up();
          await pause(page, 900);
          // Right-clicked: copied as a patch, with + and −.
          await press(page, point, pause, await textAt(code('db.createObjectStore("notes", { keyPath: "id" });'), 30), 0, { button: "right", pace: BRISK });
          await menu.first().waitFor({ timeout: 5000 });
          await pause(page, 1100);
          await point(page, menu.getByRole("menuitem", { name: "Copy these changes" }), { pace: BRISK });
          const patch = page.getByRole("menuitem", { name: "As a patch, with + and −" });
          await patch.waitFor({ timeout: 5000 });
          await pause(page, 500);
          await point(page, patch, { pace: BRISK });
          await pause(page, 600);
          await press(page, point, pause, patch, 0, { pace: BRISK });
          await page.locator(".toast", { hasText: "Copied these changes as a patch" }).waitFor({ timeout: 5000 });
          await point(page, CORNER, { pace: BRISK });
          await pause(page, 2200);
        },
        // The selection stays: the end fades back to the start.
        { fadeBack: true },
      );
    } finally {
      await page.close();
    }
  },
};
