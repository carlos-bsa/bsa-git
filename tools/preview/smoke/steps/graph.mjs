// The smoke test: The sidebar, a new branch from a label, hiding branches, the scrollbar marks, hover cards, lanes, About, the View panel and where the labels go.
import { execFileSync } from "node:child_process";

export default async function ({ demos, page, preview, step, accessible, expect, row, openNotebook }) {
  // origin's branches, as a fetch brings them.
  execFileSync("git", ["-C", demos.notebook, "fetch", "--quiet"]);
  await openNotebook();

  await step("lists each branch once, with the remote's others folded away", async () => {
    const sidebar = page.locator(".sidebar");
    // feature/export is here and on origin: one row, whose menu offers origin's copy too.
    const exportRows = sidebar.locator(".sidebar-item .sidebar-name").filter({ hasText: /^export$/ });
    expect((await exportRows.count()) === 1, `export is listed ${await exportRows.count()} times`);
    await exportRows.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete feature/export from origin…" }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    // feature/onboarding is only on origin: folded away until its group is opened.
    const onlyOnOrigin = sidebar.getByRole("button", { name: /Only on origin/ });
    expect((await sidebar.locator(".sidebar-name", { hasText: "onboarding" }).count()) === 0, "a branch only on origin is shown before its group is opened");
    await onlyOnOrigin.click();
    await sidebar.locator(".sidebar-name", { hasText: "onboarding" }).waitFor({ timeout: 5000 });
    await onlyOnOrigin.click();
  });

  await step("starts a new branch from a branch's label, in the sidebar and the graph, without checking it out", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const name = "feature/export-epub";
    const head = git("rev-parse", "--abbrev-ref", "HEAD");
    try {
      // The graph's label offers it too.
      await page.locator(".commit-row .ref-pill", { hasText: "feature/themes" }).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "New branch from feature/themes…" }).waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await page.locator(".context-menu").waitFor({ state: "detached", timeout: 5000 });
      // From the sidebar: feature/export, which isn't checked out.
      await page.locator(".sidebar .sidebar-item .sidebar-name").filter({ hasText: /^export$/ }).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "New branch from feature/export…" }).click();
      const dialog = page.getByRole("alertdialog", { name: "New branch" });
      await dialog.getByText("feature/export", { exact: true }).waitFor({ timeout: 5000 });
      await dialog.getByPlaceholder("feature/my-change").fill(name);
      await dialog.getByRole("checkbox", { name: "Check out the new branch" }).uncheck();
      await dialog.getByRole("button", { name: "Create branch" }).click();
      await page.locator(".toast", { hasText: `Created ${name}` }).waitFor({ timeout: 10_000 });
      await page.locator(".sidebar .sidebar-name", { hasText: /^export-epub$/ }).waitFor({ timeout: 10_000 });
      expect(git("rev-parse", name) === git("rev-parse", "feature/export"), `${name} doesn't start where feature/export is`);
      expect(git("rev-parse", "--abbrev-ref", "HEAD") === head, `the new branch was checked out, or ${head} was left`);
    } finally {
      if (git("branch", "--list", name)) git("branch", "-D", name);
      await page.keyboard.press("F5");
    }
    await page.locator(".sidebar .sidebar-name", { hasText: /^export-epub$/ }).waitFor({ state: "detached", timeout: 15_000 });
  });

  await step("hides a branch, then shows everything again", async () => {
    const themes = page.locator(".sidebar-item", { hasText: /^themes/ }).first();
    // Its eye shows on hover or keyboard focus. Focus keeps it shown while the click scrolls
    // the row into place, which can move it from under the pointer, and the eye with it.
    await themes.focus();
    await themes.locator(".sidebar-eye").click();
    await page.locator(".sidebar-visibility", { hasText: "1 hidden" }).waitFor({ timeout: 10_000 });
    await page.locator(".ref-pill", { hasText: "feature/themes" }).waitFor({ state: "detached", timeout: 10_000 });
    await page.locator(".sidebar-visibility").getByRole("button", { name: "Show all" }).click();
    await page.locator(".ref-pill", { hasText: "feature/themes" }).first().waitFor({ timeout: 10_000 });
  });

  await step("says what a mark beside the scrollbar is, and lights it up", async () => {
    // The marks, from their canvas: the middle of each run of painted rows.
    const strip = await page.evaluate(() => {
      const canvas = document.querySelector(".list-markers");
      const box = canvas.getBoundingClientRect();
      const data = canvas.getContext("2d").getImageData(Math.floor(canvas.width / 2), 0, 1, canvas.height).data;
      const marks = [];
      for (let y = 0, start = -1; y <= canvas.height; y++) {
        const painted = y < canvas.height && data[y * 4 + 3] > 0;
        if (painted && start < 0) start = y;
        if (!painted && start >= 0) {
          marks.push(((start + y) / 2) * (box.height / canvas.height));
          start = -1;
        }
      }
      return { x: box.left + box.width / 2, top: box.top, marks };
    });
    expect(strip.marks.length > 0, "no marks beside the scrollbar");
    await page.mouse.move(strip.x, strip.top + strip.marks[0]);
    const card = page.locator(".mark-card");
    await card.locator(".mark-entry-name").first().waitFor({ timeout: 5000 });
    expect((await page.locator(".mark-glow").count()) > 0, "the mark doesn't light up");
    expect((await card.locator(".mark-entry-summary").count()) > 0, "the card doesn't say which commit");
    // The row under the pointer doesn't show its preview over the card.
    await page.mouse.move(strip.x, strip.top + strip.marks[0] + 1);
    await page.waitForTimeout(900);
    expect((await page.locator(".commit-preview").count()) === 0, "a row's preview opened over the mark's card");
    await page.mouse.move(strip.x - 300, strip.top + 200);
    await card.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("says what a branch's label is in the row's hover card, not in a tooltip as well", async () => {
    const label = page.locator(".commit-row .ref-pill.branch").first();
    expect((await label.getAttribute("title")) === null, "a branch's label in the list still has a tooltip");
    const box = await label.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
    const hint = page.locator(".commit-preview .preview-hint");
    await hint.waitFor({ timeout: 5000 });
    expect(/^(Checked out branch|Branch) /.test(await hint.textContent()), `the card says "${await hint.textContent()}"`);
    await page.mouse.move(box.x + box.width / 2, box.y + 400);
    await page.mouse.move(10, 10);
    await page.locator(".commit-preview").waitFor({ state: "detached", timeout: 5000 });
  });

  await step("lights up a branch's lane while the pointer is on it", async () => {
    await page.locator(".sidebar-item", { hasText: /^themes/ }).first().hover();
    await page.locator(".commit-list.lane-lit").waitFor({ timeout: 5000 });
    // Its tip lights up beside the scrollbar too.
    expect((await page.locator(".mark-glow").count()) > 0, "the branch's mark doesn't light up");
    await page.locator(".commit-row .summary").first().hover();
    await page.locator(".commit-list.lane-lit").waitFor({ state: "detached", timeout: 5000 });
    // And from its label in the graph.
    await page.locator(".commit-row .ref-pill.branch").first().hover();
    await page.locator(".commit-list.lane-lit").waitFor({ timeout: 5000 });
    await page.locator(".commit-row .summary").first().hover();
    await page.locator(".commit-list.lane-lit").waitFor({ state: "detached", timeout: 5000 });
  });

  await step("colours the branches by their kind when asked in Settings, and each its own again", async () => {
    const pill = page.locator(".commit-row .ref-pill.branch", { hasText: /themes|export/ }).first();
    // A branch that isn't checked out: a tint of its colour.
    const colour = () => pill.evaluate((element) => element.style.backgroundColor);
    const way = async (name) => {
      await page.keyboard.press("Control+Comma");
      await page.getByRole("tab", { name: "Graph" }).click();
      await page.getByRole("radio", { name: name }).click();
      return page.locator(".settings-window");
    };
    const own = await colour();
    const settings = await way(/By kind of branch/);
    await settings.getByText("Kinds of branches").waitFor({ timeout: 5000 });
    expect((await settings.locator(".kinds-row").count()) === 5, "not main, the three kinds and everything else");
    await accessible("Settings → Graph, by kind of branch");
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached", timeout: 5000 });
    // feature/themes and feature/export are features: the dark theme's blue for them.
    expect((await colour()).startsWith("rgba(31, 181, 255"), `a feature's label is ${await colour()}`);
    await way(/Each its own colour/);
    await page.getByText("Main branch").waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    expect((await colour()) === own, `the label is ${await colour()}, not ${own} again`);
  });

  await step("outlines a commit you jump to for a moment, not one you click in the list", async () => {
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    await page.waitForTimeout(300);
    expect((await page.locator(".arrival").count()) === 0, "a commit clicked in the list was outlined");
    await page.locator(".sidebar-item", { hasText: /^themes/ }).first().click();
    await page.locator(".commit-row.selected .arrival").waitFor({ timeout: 5000 });
    await page.locator(".arrival").waitFor({ state: "detached", timeout: 5000 });
  });

  await step("shows About ForgeGIT, and what's new from it", async () => {
    await page.locator(".menu-bar-item", { hasText: "Help" }).dispatchEvent("mousedown", { button: 0 });
    await page.locator(".menu-item", { hasText: "About ForgeGIT" }).click();
    const whatsNew = page.locator(".about-link", { hasText: "What's New" });
    await whatsNew.waitFor({ timeout: 5000 });
    await accessible("About ForgeGIT");
    await whatsNew.click();
    const dialog = page.locator(".whats-new-dialog");
    await dialog.waitFor({ timeout: 5000 });
    await accessible("What's New");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("changes how the window looks from the View panel, and closes it with Esc", async () => {
    const button = page.getByRole("button", { name: "View options" });
    await button.click();
    const panel = page.locator(".view-panel");
    await panel.waitFor({ timeout: 5000 });
    await accessible("the View panel");
    // Compact rows, straight away; then back.
    await panel.getByRole("button", { name: "Compact" }).click();
    await page.locator(".commit-list.dense").waitFor({ timeout: 5000 });
    await panel.getByRole("button", { name: "Roomy" }).click();
    await page.locator(".commit-list.dense").waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached", timeout: 5000 });
    expect(await button.evaluate((element) => element === document.activeElement), "the focus didn't go back to the View button");
  });

  await step("opens the View panel from the keyboard and the command palette", async () => {
    const panel = page.locator(".view-panel");
    // The shortcut opens it under the View button, and closes it again.
    await page.keyboard.press("Control+Shift+O");
    await panel.waitFor({ timeout: 5000 });
    const button = page.getByRole("button", { name: "View options" });
    const [at, under] = await Promise.all([panel.boundingBox(), button.boundingBox()]);
    expect(Math.abs(at.y - (under.y + under.height + 6)) < 2, `the panel is at ${at.y}, not under the button at ${under.y}`);
    await page.keyboard.press("Control+Shift+O");
    await panel.waitFor({ state: "detached", timeout: 5000 });
    // With nothing focused (as on a Mac, where a click doesn't focus a button), the focus
    // goes to the View button when it closes, not back to the page.
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("Control+Shift+O");
    await panel.waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached", timeout: 5000 });
    expect(await button.evaluate((element) => element === document.activeElement), "the focus didn't go to the View button");
    // View Options in the command palette, with its shortcut beside it.
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Commands" });
    await palette.locator("input").fill("view options");
    await palette.locator("li", { hasText: "View Options" }).filter({ hasText: "Ctrl+Shift+O" }).first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Enter");
    await panel.waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("puts the branch labels beside the message, and back in their column", async () => {
    const list = page.locator(".commit-list");
    const heading = page.locator(".list-header .refs-heading");
    const messageWidth = () => page.locator(".list-header .message-heading").evaluate((element) => element.getBoundingClientRect().width);
    const before = await messageWidth();
    // From the View panel: the column goes, and its width is the messages'.
    await page.getByRole("button", { name: "View options" }).click();
    const panel = page.locator(".view-panel");
    await panel.getByRole("button", { name: "Beside the message" }).click();
    await heading.waitFor({ state: "detached", timeout: 5000 });
    expect((await list.locator(".refs-cell").count()) === 0, "the rows still have a branch and tag column");
    await page.waitForTimeout(400);
    const wider = (await messageWidth()) - before;
    expect(wider > 100, `the messages are only ${wider}px wider without the column`);
    await accessible("the View panel, with the labels beside the message");
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "detached", timeout: 5000 });
    // The checked-out branch's label: first in its message's cell, before the message, joined
    // to its commit's node by a line across the graph that ends where the label starts.
    const head = page.locator(".commit-row", { has: page.locator(".message-labels .ref-pill.current") }).first();
    await head.waitFor({ timeout: 5000 });
    const place = await head.evaluate((element) => {
      const cell = element.querySelector(".description");
      const label = cell.querySelector(".message-labels").getBoundingClientRect();
      const summary = cell.querySelector(".summary").getBoundingClientRect();
      const line = element.querySelector(".ref-connector").getBoundingClientRect();
      const node = element.querySelector(".graph-node")?.getBoundingClientRect() ?? null;
      return { first: cell.firstElementChild?.classList.contains("message-labels"), label, summary, line, node };
    });
    expect(place.first, "the label isn't first in the message's cell");
    expect(place.label.right <= place.summary.left, `the label (to ${place.label.right}px) runs into the message (from ${place.summary.left}px)`);
    expect(Math.abs(place.line.right - place.label.left) <= 1, `the line ends at ${place.line.right}px, not at the label (${place.label.left}px)`);
    if (place.node) expect(place.line.left <= place.node.right && place.line.left >= place.node.left, `the line starts at ${place.line.left}px, not under the node (${place.node.left} to ${place.node.right}px)`);
    await accessible("the commit list, with the labels beside the message");
    // Pointed at, a label beside the message lights up its branch's lanes, as in the column.
    await head.locator(".message-labels .ref-pill.current").hover();
    await page.locator(".commit-list.lane-lit").waitFor({ timeout: 5000 });
    await page.mouse.move(5, 5);
    await page.locator(".commit-list.lane-lit").waitFor({ state: "detached", timeout: 5000 });
    // A long name loses its folders first, and doesn't push the message out of the row.
    const themes = row("High-contrast theme");
    expect((await themes.locator(".message-labels .ref-name").innerText()).includes("themes"), "feature/themes' label isn't beside its message");
    // Back from the column headings' menu, which says where they are.
    await page.locator(".list-header .message-heading").click({ button: "right" });
    const besideItem = page.getByRole("menuitemcheckbox", { name: "Branch labels beside the message" });
    expect((await besideItem.getAttribute("aria-checked")) === "true", "the headings' menu doesn't say the labels are beside the message");
    await page.getByRole("menuitemcheckbox", { name: "Branch labels in a column" }).click();
    await heading.waitFor({ timeout: 5000 });
    expect((await list.locator(".message-labels").count()) === 0, "labels are still beside the messages");
    // And from the command palette, then back in Settings → Commit list.
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Commands" });
    await palette.locator("input").fill("branch labels beside");
    await palette.locator("li", { hasText: "Branch labels beside the message" }).first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Enter");
    await heading.waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press("Control+,");
    const settings = page.locator(".dialog", { hasText: "Settings" }).first();
    await settings.locator(".settings-nav").getByText("Commit list").click();
    const select = settings.getByRole("combobox", { name: "Branch labels" });
    expect((await select.inputValue()) === "message", `Settings says the labels are ${await select.inputValue()}`);
    await select.selectOption("column");
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached", timeout: 5000 });
    await heading.waitFor({ timeout: 5000 });
  });

  await step("shows a branch's whole name in the commit's details, as wide as the panel", async () => {
    const name = "feature/themes-high-contrast-for-the-night-shift";
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    git("branch", name, "feature/themes");
    try {
      // Read again: the new branch shows beside feature/themes's label, as +1.
      await page.keyboard.press("F5");
      const commit = row("High-contrast theme");
      await commit.locator(".ref-pill.more", { hasText: "+1" }).waitFor({ timeout: 15_000 });
      await commit.click();
      const details = page.locator(".details-refs .ref-pill", { hasText: "high-contrast-for-the-night-shift" });
      await details.waitFor({ timeout: 5000 });
      // Wider than a label in the history may be (200px), and whole.
      const shown = await details.locator(".ref-name").innerText();
      expect(shown === name, `the details panel shows "${shown}"`);
      expect((await details.boundingBox()).width > 200, "the label is no wider than in the history");
    } finally {
      git("branch", "-D", name);
      await page.keyboard.press("F5");
    }
    await row("High-contrast theme").locator(".ref-pill.more").waitFor({ state: "detached", timeout: 15_000 });
  });
}
