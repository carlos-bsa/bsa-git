// The smoke test: Opening a repository, its commits and their files, checking out, stashing, fetching, tags, resets and wrapping lines.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default async function ({ page, demos, step, accessible, expect, toast, dismissToast, row, scrollList }) {
  await step("shows the welcome screen", async () => {
    await page.getByText("Open repository").first().waitFor();
    await accessible("the welcome screen");
  });

  await step("opens a repository", async () => {
    await page.getByText("Open repository").first().click();
    await page.waitForSelector(".commit-row");
    const rows = await page.locator(".commit-row").count();
    expect(rows > 20, `only ${rows} rows`);
    await page.waitForSelector(".summary.wip", { timeout: 5000 });
  });

  await step("starts the search box where the history starts, with the sidebar shown or hidden", async () => {
    // What happened, for when this fails on CI and nowhere else: every click and key, the
    // sidebar's button and frame coming and going, and every tenth of a second where the
    // history and the search box start.
    await page.evaluate(() => {
      const started = performance.now();
      const log = (window.__sidebarLog = []);
      const at = () => `${Math.round(performance.now() - started)}ms`;
      const name = (element) => (element instanceof Element ? `${element.tagName.toLowerCase()}${element.getAttribute("aria-label") ? `[${element.getAttribute("aria-label")}]` : ""}.${[...element.classList].join(".")}` : String(element));
      for (const type of ["click", "keydown"]) window.addEventListener(type, (event) => log.push(`${at()} ${type} ${event.key ?? name(event.target)}`), true);
      const toggle = document.querySelector("[aria-label='Toggle the branches sidebar']");
      new MutationObserver(() => log.push(`${at()} pressed=${toggle?.getAttribute("aria-pressed")}`)).observe(toggle, { attributes: true, attributeFilter: ["aria-pressed"] });
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) if (node instanceof Element && node.matches(".sidebar-frame, .sidebar-over, .sidebar-strip")) log.push(`${at()} + ${name(node)}`);
          for (const node of change.removedNodes) if (node instanceof Element && node.matches(".sidebar-frame, .sidebar-over, .sidebar-strip")) log.push(`${at()} - ${name(node)}`);
        }
      }).observe(document.body, { childList: true, subtree: true });
      let last = "";
      const sample = () => {
        const left = (selector) => Math.round(document.querySelector(selector)?.getBoundingClientRect().left ?? -1);
        const frame = document.querySelector(".sidebar-frame");
        const now = `list ${left(".commit-list")} search ${left(".search")} frame ${frame ? Math.round(frame.getBoundingClientRect().width) : "none"}${frame?.classList.contains("closing") ? " closing" : ""} stored ${localStorage.getItem("forgegit.sidebar.open")} tabs ${document.querySelectorAll(".tab").length} lists ${document.querySelectorAll(".commit-list").length} toggles ${document.querySelectorAll("[aria-label='Toggle the branches sidebar']").length}`;
        if (now !== last) log.push(`${at()} ${now}`);
        last = now;
      };
      sample();
      window.__sidebarSampler = setInterval(sample, 100);
    });
    const said = async () => `; what happened: ${await page.evaluate(() => window.__sidebarLog.join(" | ")).catch(() => "(no log)")}`;
    const left = async (selector) => Math.round((await page.locator(selector).first().boundingBox()).x);
    const lined = async (when) => {
      // Once the sidebar has finished coming or going.
      await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"), null, { timeout: 5000 }).catch(() => {});
      await page.waitForFunction(() => Math.abs(document.querySelector(".search").getBoundingClientRect().left - document.querySelector(".commit-list").getBoundingClientRect().left) <= 1, null, { timeout: 3000 }).catch(() => {});
      const search = await left(".search");
      const list = await left(".commit-list");
      expect(Math.abs(search - list) <= 1, `${when}, the search box starts at ${search}px and the history at ${list}px${Math.abs(search - list) <= 1 ? "" : await said()}`);
    };
    const toggle = page.getByRole("button", { name: "Toggle the branches sidebar" });
    try {
      await lined("with the sidebar");
      await toggle.click();
      await page.locator(".sidebar-frame").waitFor({ state: "detached", timeout: 5000 });
      // Without the sidebar, the history starts at the window's edge: the search box follows the branch's chip.
      await page.waitForFunction(() => document.querySelector(".search").getBoundingClientRect().left < 200, null, { timeout: 3000 }).catch(() => {});
      const repo = await page.locator(".toolbar-repo").boundingBox();
      const search = await left(".search");
      const follows = search > repo.x + repo.width && search < repo.x + repo.width + 40;
      expect(follows, `without the sidebar, the search box starts at ${search}px${follows ? "" : await said()}`);
      await toggle.click();
      await page.locator(".sidebar-frame").waitFor({ timeout: 5000 });
      await lined("with the sidebar back");
    } finally {
      // Shown again whatever happened above: the steps after this one use the sidebar.
      await page.evaluate(() => clearInterval(window.__sidebarSampler)).catch(() => {});
      if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
      await page.locator(".sidebar-frame:not(.closing)").waitFor({ timeout: 5000 });
    }
  });

  await step("offers to update a submodule a pull left behind, and updates it", async () => {
    const banner = page.locator(".notice-banner", { hasText: "editor-kit" });
    await banner.waitFor({ timeout: 10_000 });
    await page
      .locator(".sidebar-submodule", { hasText: "out of date" })
      .waitFor({ timeout: 5000 })
      .catch(async (error) => {
        const sidebar = await page.evaluate(() => ({
          pressed: document.querySelector("[aria-label='Toggle the branches sidebar']")?.getAttribute("aria-pressed"),
          frame: document.querySelector(".sidebar-frame")?.className ?? "none",
          submodules: [...document.querySelectorAll(".sidebar-submodule")].map((row) => row.innerText.replace(/\s+/g, " ")),
          tabs: document.querySelectorAll(".tab").length,
          lists: document.querySelectorAll(".commit-list").length,
        }));
        throw new Error(`${error.message.split("\n")[0]} (the sidebar: ${JSON.stringify(sidebar)})`);
      });
    await banner.getByRole("button", { name: "Update it" }).click();
    await banner.waitFor({ state: "detached", timeout: 15_000 });
    await page.locator(".sidebar-submodule", { hasText: "out of date" }).waitFor({ state: "detached", timeout: 5000 });
    await dismissToast();
  });

  await step("shows a submodule's change as the commits it moved by", async () => {
    await row("Use the editor kit's faster rendering").click();
    await page.locator(".details .file", { hasText: "editor-kit" }).click();
    const view = page.locator(".diff-submodule");
    await view.waitFor({ timeout: 10_000 });
    const text = await view.innerText();
    expect(text.includes("Moved forward by 2 commits") && text.includes("Render long notes faster"), `diff "${text.slice(0, 80)}"`);
    await page.keyboard.press("Escape");
  });

  await step("shows a commit's details", async () => {
    // It's near the end, which isn't drawn until it's scrolled to: how near depends on how
    // many days the commits cross, which depends on the time of day the demo is made.
    await scrollList("end");
    await row("Add the note model").click();
    await page.locator(".details", { hasText: "Sam Okafor" }).waitFor({ timeout: 5000 });
    await accessible("a commit's details");
    await scrollList("top");
  });

  await step("searches commits", async () => {
    await page.keyboard.press("Control+f");
    await page.keyboard.type("sync");
    const count = await page.locator(".search-count").innerText();
    expect(/\d/.test(count), `search count "${count}"`);
    await page.keyboard.press("Escape");
  });

  await step("checks out a branch, taking the changes along", async () => {
    await page.locator(".ref-pill", { hasText: "feature/tags" }).first().dblclick();
    const text = await toast();
    expect(/feature\/tags/.test(text), `toast "${text}"`);
    await page.locator(".head-chip", { hasText: "feature/tags" }).waitFor({ timeout: 5000 });
  });

  await step("undoes the checkout", async () => {
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await page.locator(".head-chip", { hasText: "main" }).waitFor({ timeout: 15_000 });
    await dismissToast();
  });

  await step("stashes changes in the way of a checkout, and puts them back", async () => {
    // A change to a file that's different on the other branch.
    const store = join(demos.notebook, "src", "store.ts");
    writeFileSync(store, `// Draft: batch writes\n${readFileSync(store, "utf8")}`);
    await page.locator(".ref-pill", { hasText: "feature/tags" }).first().dblclick();
    await page.getByRole("button", { name: "Stash changes and retry" }).click({ timeout: 15_000 });
    const text = await toast();
    expect(/feature\/tags/.test(text), `toast "${text}"`);
    expect(readFileSync(store, "utf8").startsWith("// Draft"), "the change wasn't put back");
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await page.locator(".head-chip", { hasText: "main" }).waitFor({ timeout: 15_000 });
    expect(readFileSync(store, "utf8").startsWith("// Draft"), "the change was lost on undo");
    await dismissToast();
  });

  await step("fetches a teammate's commit", async () => {
    await page.locator(".tool-button", { hasText: "Fetch" }).click();
    await toast();
    await row("Tidy up the settings screen").waitFor({ timeout: 10_000 });
    // Two labels on that commit: the one that doesn't fit is a click away.
    await row("Tidy up the settings screen").locator(".ref-pill.more").click();
    await page.locator(".menu-item", { hasText: /origin\/(main|feature\/onboarding)/ }).first().click();
    await page.locator(".menu-item", { hasText: /Highlight origin\/(main|feature\/onboarding)'s history/ }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    // A teammate merged main into feature/export: the local branch's label says it's behind.
    const exportLabel = page.locator(".commit-list .ref-pill:is([title^='Branch feature/export (local)'], [data-hint^='Branch feature/export (local)'])");
    await exportLabel.locator(".ref-sync", { hasText: "↓" }).waitFor({ timeout: 10_000 });
    expect((await exportLabel.getAttribute("data-hint"))?.includes("behind origin/feature/export"), "the label doesn't say it's behind");
    await dismissToast();
  });

  await step("makes a tag in a dialog, and undoes it", async () => {
    await scrollList("end");
    await row("Add the note model").click({ button: "right" });
    await page.locator(".menu-item", { hasText: "New tag here" }).click();
    await page.getByPlaceholder("v1.2.0").fill("v0.0.9");
    await accessible("the new tag dialog");
    await page.getByRole("button", { name: "Create tag" }).click();
    const tag = page.locator(".ref-pill", { hasText: "v0.0.9" });
    await tag.first().waitFor({ timeout: 10_000 });
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await page.waitForFunction(() => ![...document.querySelectorAll(".ref-pill")].some((pill) => pill.textContent?.includes("v0.0.9")), null, { timeout: 10_000 });
    await dismissToast();
    await scrollList("top");
  });

  await step("soft resets main from a commit's menu, keeping the changes staged, and undoes it", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const lines = (text) => text.split("\n").filter(Boolean);
    const tip = git("rev-parse", "main");
    const target = git("rev-parse", "main~2");
    await row("Fix the note counter in the sidebar").click({ button: "right" });
    const item = page.locator(".menu-item", { hasText: "Soft reset main to this commit" });
    await item.locator(".menu-detail", { hasText: "Keeps the changes of the commits after it" }).waitFor({ timeout: 5000 });
    await item.click();
    // main is protected: its name is typed first.
    await page.getByLabel("Type main to confirm").fill("main");
    await accessible("soft resetting a protected branch");
    await page.getByRole("button", { name: "Reset it" }).click();
    const said = await toast("Moved main back");
    expect(said.startsWith(`Moved main back to ${target.slice(0, 7)}; the changes are staged`), `the toast says "${said}"`);
    expect(git("rev-parse", "main") === target, "main didn't move back");
    // What the two commits changed is staged now.
    const staged = lines(git("diff", "--cached", "--name-only"));
    const changed = lines(git("diff", "--name-only", target, tip));
    expect(changed.every((file) => staged.includes(file)), `staged ${staged}, the commits changed ${changed}`);
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    for (const until = Date.now() + 10_000; git("rev-parse", "main") !== tip; ) {
      expect(Date.now() < until, "undo didn't put main back");
      await page.waitForTimeout(200);
    }
    // The undo's own toast, gone before the next step reads its own.
    await toast(`Moved main back to ${tip.slice(0, 7)}`);
    await dismissToast();
  });

  await step("edits an older commit's message in the details panel, and undoes it", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const tip = git("rev-parse", "main");
    const open = async () => {
      await row("Fix the note counter in the sidebar").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Edit this commit's message…" }).click();
      // Off the list: resting on a row opens its preview, which can cover the details panel.
      await page.mouse.move(10, 10);
      await page.locator(".commit-preview").waitFor({ state: "detached", timeout: 5000 });
      return page.getByLabel("Commit summary");
    };
    // Esc puts the message back as it was.
    await open();
    await page.keyboard.press("Escape");
    await page.locator(".message-edit").waitFor({ state: "detached", timeout: 5000 });
    const summary = await open();
    const note = await page.locator(".message-edit-note").innerText();
    expect(note.startsWith("The 2 commits after it are made again on top of it."), `the note says "${note}"`);
    expect((await summary.inputValue()) === "Fix the note counter in the sidebar", "the summary didn't start from the commit's");
    await summary.fill("Fix the note counter in nested folders");
    await accessible("editing a commit's message");
    await page.locator(".message-edit").getByRole("button", { name: "Save message" }).click();
    // main is protected: its name is typed first.
    await page.getByLabel("Type main to confirm").fill("main");
    await page.locator(".dialog").getByRole("button", { name: "Save message" }).click();
    const said = await toast("Edited the message");
    expect(said.startsWith("Edited the message: Fix the note counter in nested folders"), `the toast says "${said}"`);
    expect(git("log", "--format=%s", "-3").split("\n")[2] === "Fix the note counter in nested folders", "main's history didn't get the new message");
    // The commit made in its place is the one shown.
    await page.locator(".details-summary", { hasText: "Fix the note counter in nested folders" }).waitFor({ timeout: 5000 });
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    for (const until = Date.now() + 10_000; git("rev-parse", "main") !== tip; ) {
      expect(Date.now() < until, "undo didn't put main back");
      await page.waitForTimeout(200);
    }
    // The undo's own toast, gone before the next step reads its own.
    await toast(`Moved main back to ${tip.slice(0, 7)}`);
    await dismissToast();
  });

  await step("squashes two selected commits into one in the details panel, and undoes it", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const tip = git("rev-parse", "main");
    const below = git("rev-parse", "main~3");
    // One by one: a range would take in the other branches' commits between them.
    await row("Use the editor kit's faster rendering").click();
    await row("Fix the note counter in the sidebar").click({ modifiers: ["ControlOrMeta"] });
    await page.locator(".details").getByText("2 commits selected").waitFor({ timeout: 5000 });
    await row("Fix the note counter in the sidebar").click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Squash 2 commits into one…" }).click();
    // It starts from the oldest one's message, lists the other and credits its author.
    const summary = page.getByLabel("Commit summary");
    await summary.waitFor({ timeout: 5000 });
    expect((await summary.inputValue()) === "Fix the note counter in the sidebar", "the summary didn't start from the oldest commit's");
    const body = await page.getByLabel("Commit description").inputValue();
    expect(body === "- Use the editor kit's faster rendering\n\nCo-authored-by: Priya Nair <priya@example.com>", `the description starts as "${body}"`);
    const note = await page.locator(".message-edit-note").innerText();
    expect(note.includes("The commit after them is made again on top of it."), `the note says "${note}"`);
    await accessible("squashing commits");
    await page.locator(".message-edit").getByRole("button", { name: "Squash 2 commits" }).click();
    // main is protected: its name is typed first.
    await page.getByLabel("Type main to confirm").fill("main");
    await page.locator(".dialog").getByRole("button", { name: "Squash them" }).click();
    const said = await toast("Squashed 2 commits into one");
    expect(said.startsWith("Squashed 2 commits into one"), `the toast says "${said}"`);
    const log = git("log", "--format=%an: %s", "-2").split("\n");
    expect(log[1] === "Lena Fischer: Fix the note counter in the sidebar", `main's history is ${log}`);
    expect(git("rev-parse", "main~2") === below, "the squashed commit isn't on the one before them");
    expect(git("rev-parse", "main^{tree}") === git("rev-parse", `${tip}^{tree}`), "the files changed");
    // The commit made in their place is the one shown.
    await page.locator(".details-summary", { hasText: "Fix the note counter in the sidebar" }).waitFor({ timeout: 5000 });
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    for (const until = Date.now() + 10_000; git("rev-parse", "main") !== tip; ) {
      expect(Date.now() < until, "undo didn't put main back");
      await page.waitForTimeout(200);
    }
    // The undo's own toast, gone before the next step reads its own.
    await toast(`Moved main back to ${tip.slice(0, 7)}`);
    await dismissToast();
  });

  await step("edits an older commit's contents in the details panel, saves it, undoes it, and gives up on it", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const tip = git("rev-parse", "main");
    const before = git("status", "--porcelain");
    const edit = async () => {
      await row("Fix the note counter in the sidebar").click({ button: "right" });
      await page.locator(".menu-item", { hasText: "Edit this commit's contents…" }).click();
      // main is protected: its name is typed first.
      await page.getByLabel("Type main to confirm").fill("main");
      await page.getByRole("button", { name: "Edit it" }).click();
      await page.locator(".operation-bar.editing").waitFor({ timeout: 15_000 });
      await toast("Editing");
      await dismissToast();
    };
    await edit();
    // Only its own changes are there, staged; the uncommitted ones are put aside. The
    // submodule, as main's newest commit has it, isn't one of them.
    const status = git("status", "--porcelain", "--ignore-submodules=all");
    expect(status === "A  src/ui/sidebar.tsx", `git status says "${status}"`);
    expect((await page.locator(".details").getByText("editor-kit").count()) === 0, "the submodule is listed as a change");
    const card = await page.locator(".editing-card").innerText();
    expect(card.includes("the 2 commits after it are made again on top"), `the card says "${card}"`);
    const summary = await page.getByLabel("Commit summary").inputValue();
    expect(summary === "Fix the note counter in the sidebar", `the summary starts as "${summary}"`);
    const tags = (await page.locator(".commit-list .edit-tag").allInnerTexts()).join(", ");
    expect(tags === "editing, to replay, to replay, original", `the history says "${tags}"`);
    // A file added to it.
    writeFileSync(join(demos.notebook, "CHANGELOG-sidebar.md"), "The note counter counts notes in folders too.\n");
    await page.keyboard.press("F5");
    await page.locator(".details").getByRole("button", { name: "Stage all", exact: true }).click();
    for (const until = Date.now() + 10_000; !git("diff", "--cached", "--name-only").includes("CHANGELOG-sidebar.md"); ) {
      expect(Date.now() < until, "the new file wasn't staged");
      await page.waitForTimeout(200);
    }
    await page.locator(".details").getByText("CHANGELOG-sidebar.md").first().waitFor({ timeout: 10_000 });
    await accessible("editing a commit's contents");
    await page.locator(".details").getByRole("button", { name: "Save commit" }).click();
    const said = await toast("Saved the edited commit");
    expect(said.startsWith("Saved the edited commit: Fix the note counter in the sidebar"), `the toast says "${said}"`);
    const files = git("show", "--name-only", "--format=", "main~2").split("\n");
    expect(files.includes("CHANGELOG-sidebar.md") && files.includes("src/ui/sidebar.tsx"), `the edited commit has ${files}`);
    const made = git("log", "-1", "--format=%an: %s", "main~2");
    expect(made === "Lena Fischer: Fix the note counter in the sidebar", `the edited commit is "${made}"`);
    expect(git("status", "--porcelain") === before, "the uncommitted changes didn't come back as they were");
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    for (const until = Date.now() + 10_000; git("rev-parse", "main") !== tip; ) {
      expect(Date.now() < until, "undo didn't put main back");
      await page.waitForTimeout(200);
    }
    await toast(`Moved main back to ${tip.slice(0, 7)}`);
    await dismissToast();
    // Given up, it's as it was.
    await edit();
    await page.locator(".operation-bar.editing").getByRole("button", { name: "Stop editing" }).click();
    await page.locator(".dialog").getByRole("button", { name: "Stop editing" }).click();
    await toast("Stopped editing");
    await page.locator(".operation-bar.editing").waitFor({ state: "detached", timeout: 10_000 });
    expect(git("rev-parse", "main") === tip, "main moved");
    expect(git("status", "--porcelain") === before, "the uncommitted changes didn't come back as they were");
    await dismissToast();
  });

  await step("offers a hard reset from a branch label, and uses your own colours", async () => {
    await page.locator(".commit-list .ref-pill:is([title^='Branch feature/export (local'], [data-hint^='Branch feature/export (local'])").first().click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Hard reset main to feature/export…" }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+,");
    const settings = page.locator(".dialog", { hasText: "Settings" }).first();
    await settings.locator(".settings-nav").getByText("Graph").click();
    await settings.getByRole("radio", { name: /Your own/ }).click();
    expect((await settings.locator(".lane-editor-swatch").count()) >= 8, "your own colours didn't start from the vivid ones");
    // Drag the first colour to the third's place, then move it back with the keyboard.
    const colours = () => settings.locator(".lane-editor-swatch input").evaluateAll((inputs) => inputs.map((input) => input.value));
    const before = await colours();
    const swatches = settings.locator(".lane-editor-swatch");
    const from = await swatches.nth(0).boundingBox();
    const to = await swatches.nth(2).boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
    await page.mouse.up();
    const dragged = await colours();
    expect(dragged[2] === before[0] && dragged[0] === before[1] && dragged[1] === before[2], `dragging didn't move the colour (${dragged.slice(0, 3)})`);
    await swatches.nth(2).locator("input").focus();
    for (const _ of [1, 2]) {
      await page.keyboard.press("Alt+ArrowLeft");
      await page.waitForTimeout(100);
    }
    expect(JSON.stringify(await colours()) === JSON.stringify(before), "Alt+arrows didn't move it back");
    // Back up to Appearance from the title ("Appearance › Graph").
    await settings.locator(".settings-panel-parent", { hasText: "Appearance" }).click();
    await settings.getByLabel("Accent colour, as a hex code").fill("#e8702a");
    const accent = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--accent"));
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--accent") === "#e8702a", null, { timeout: 5000 });
    await settings.getByRole("button", { name: "Reset appearance" }).click();
    await page.waitForFunction(() => document.documentElement.style.getPropertyValue("--accent") === "#1fb5ff", null, { timeout: 5000 });
    expect((await accent()) === "#1fb5ff", "the accent wasn't reset");
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("highlights a file's history, until Esc", async () => {
    await row("Speed up opening large notebooks").click();
    await page.locator(".details .file", { hasText: "store.ts" }).first().click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Show this file's history" }).click();
    const banner = page.locator(".view-banner", { hasText: "store.ts" });
    await banner.waitFor({ timeout: 10_000 });
    await banner.getByRole("button", { name: "Close (Esc)" }).waitFor({ timeout: 5000 });
    // Only its commits: the others leave the list, and their branches stay in the sidebar.
    const only = banner.getByRole("switch", { name: "Only these commits" });
    expect((await only.getAttribute("aria-checked")) === "false", "the switch starts off");
    await only.click();
    await page.locator(".view-banner", { hasText: "Showing the" }).waitFor({ timeout: 10_000 });
    await page.locator(".commit-row", { hasText: "Update dependencies" }).waitFor({ state: "detached", timeout: 10_000 });
    await row("Store notes in IndexedDB").waitFor({ timeout: 5000 });
    await row("Speed up opening large notebooks").waitFor({ timeout: 5000 });
    await page.locator(".sidebar-scroll", { hasText: "export-pdf" }).waitFor({ timeout: 5000 });
    await accessible("a file's history on its own");
    // Off again (it's remembered): every commit is back, the file's still highlighted.
    await only.click();
    await page.locator(".view-banner", { hasText: "Highlighting the" }).waitFor({ timeout: 10_000 });
    await row("Update dependencies").waitFor({ timeout: 10_000 });
    await page.locator("body").press("Escape");
    await banner.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("shows a file's changes in a commit, with the changed words marked", async () => {
    await row("Speed up opening large notebooks").click();
    await page.locator(".details .file", { hasText: "store.ts" }).first().click();
    const view = page.locator(".diff-view");
    await view.locator(".diff-row.added mark").first().waitFor({ timeout: 10_000 });
    const stats = await view.locator(".diff-stats").innerText();
    expect(/^\+\d+ −\d+$/.test(stats.trim()), `stats "${stats}"`);
    await accessible("a file's changes");
    // Side by side: a removed line next to the line that replaced it, then back to one column.
    await view.getByRole("button", { name: "Side by side" }).click();
    await view.locator(".diff-split-row", { has: page.locator(".diff-half.removed") }).filter({ has: page.locator(".diff-half.added") }).first().waitFor({ timeout: 5000 });
    expect((await view.locator(".diff-row").count()) === 0, "lines in one column while side by side");
    await view.getByRole("button", { name: "Side by side" }).click();
    await view.locator(".diff-row").first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
    // Esc closed the changes, not the details.
    await page.locator(".details", { hasText: "Priya Nair" }).waitFor({ timeout: 5000 });
  });

  await step("copies a commit's code without its line numbers and signs, and from one side when side by side", async () => {
    await row("Speed up opening large notebooks").click();
    await page.locator(".details .file", { hasText: "store.ts" }).first().click();
    const view = page.locator(".diff-view");
    await view.locator(".diff-row.added mark").first().waitFor({ timeout: 10_000 });
    // What's copied: by Ctrl+C (the copy event's text), and by the right-click menu (the clipboard).
    await page.evaluate(() => {
      window.__copied = null;
      window.__written = null;
      if (window.__copying) return;
      window.__copying = true;
      window.addEventListener("copy", (event) => (window.__copied = event.clipboardData.getData("text/plain")));
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => void (window.__written = text) } });
    });
    const read = async (what) => {
      for (let tries = 0; tries < 30 && (await page.evaluate((what) => window[what], what)) === null; tries++) await page.waitForTimeout(100);
      const text = await page.evaluate((what) => window[what], what);
      await page.evaluate((what) => (window[what] = null), what);
      return text;
    };
    const copied = async () => {
      await page.keyboard.press("ControlOrMeta+c");
      return read("__copied");
    };
    // Selects from a character of one line's code to a character of another's (by the lines' text).
    const select = (from, to) =>
      page.evaluate(
        ([from, to]) => {
          const cells = [...document.querySelectorAll(".diff-view .diff-text")];
          const point = ([text, at]) => {
            const cell = cells.find((each) => each.textContent === text);
            const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            let left = at;
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
              if (left <= node.length) return [node, left];
              left -= node.length;
            }
            return [cell, cell.childNodes.length];
          };
          const range = document.createRange();
          range.setStart(...point(from));
          range.setEnd(...point(to));
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        },
        [from, to],
      );
    const removed = "    upgrade(db) {";
    const between = '      db.createObjectStore("notes", { keyPath: "id" });';
    const added = "    upgrade(db, oldVersion, _newVersion, transaction) {";
    await select([removed, 4], [added, 15]);
    let text = await copied();
    expect(text === `upgrade(db) {\n${between}\n${added.slice(0, 15)}`, `Ctrl+C copied ${JSON.stringify(text)}`);

    // Right-click: the selection, the whole lines it reaches, or these changes.
    const menu = page.locator(".context-menu");
    const line = (code) => view.locator(".diff-row", { has: page.locator(".diff-text", { hasText: code }) }).first();
    await line(between).locator(".diff-text").click({ button: "right" });
    const items = (await menu.first().locator(".menu-item").allInnerTexts()).map((item) => item.split("\n")[0]);
    expect(items.join(", ") === "Copy, Copy whole lines, Copy these changes", `the menu has ${items.join(", ")}`);
    await menu.getByRole("menuitem", { name: "Copy whole lines" }).click();
    text = await read("__written");
    expect(text === [removed, between, added].join("\n"), `Copy whole lines copied ${JSON.stringify(text)}`);
    expect((await toast("Copied 3 lines")).includes("Copied 3 lines"), "no toast for the lines copied");
    await dismissToast();

    // With nothing selected: the line right-clicked (on its number), and its hunk.
    await page.evaluate(() => getSelection().removeAllRanges());
    const changes = async (choice) => {
      await line("const VERSION = 2;").locator(".diff-number").nth(1).click({ button: "right" });
      await menu.getByRole("menuitem", { name: "Copy these changes" }).click();
      await page.getByRole("menuitem", { name: choice }).click();
      return read("__written");
    };
    await line("const VERSION = 2;").locator(".diff-number").nth(1).click({ button: "right" });
    expect(await menu.locator(".menu-item").first().isDisabled(), "Copy isn't greyed with nothing selected");
    await menu.getByRole("menuitem", { name: "Copy this line" }).click();
    text = await read("__written");
    expect(text === "const VERSION = 2;", `Copy this line copied ${JSON.stringify(text)}`);
    await dismissToast();
    text = await changes("As a patch, with + and −");
    expect(/^@@ -\d+,\d+ \+\d+,\d+ @@/.test(text) && text.includes("\n-const VERSION = 1;\n+const VERSION = 2;\n"), `the patch: ${JSON.stringify(text.slice(0, 160))}`);
    await dismissToast();
    text = await changes("As they were");
    expect(text.includes("const VERSION = 1;") && !text.includes("PAGE_SIZE"), `as they were: ${JSON.stringify(text.slice(0, 160))}`);
    await dismissToast();
    text = await changes("As they are now");
    expect(text.includes("const PAGE_SIZE = 200;") && !text.includes("VERSION = 1"), `as they are now: ${JSON.stringify(text.slice(0, 160))}`);
    await dismissToast();

    // Ctrl+A: all of the code, and only the code.
    await line("const VERSION = 2;").locator(".diff-text").click();
    await page.keyboard.press("ControlOrMeta+a");
    text = await copied();
    const cells = await view.locator(".diff-text").count();
    expect(text.split("\n").length === cells && text.startsWith("import type { Note }") && !text.includes("⋯"), `Ctrl+A then Ctrl+C copied ${text.split("\n").length} lines of ${cells}`);

    // Side by side: dragged from the right down over the left, it keeps to the right.
    await page.evaluate(() => getSelection().removeAllRanges());
    await view.getByRole("button", { name: "Side by side" }).click();
    const half = (code) => view.locator(".diff-half", { has: page.locator(".diff-text", { hasText: code }) }).first().locator(".diff-text");
    const start = await half(added).boundingBox();
    const end = await half("    },").boundingBox();
    await page.mouse.move(start.x + 30, start.y + 8);
    await page.mouse.down();
    await page.mouse.move(start.x + 80, start.y + 30, { steps: 4 });
    await page.mouse.move(end.x + 40, end.y + 8, { steps: 8 });
    await page.mouse.up();
    text = await copied();
    expect(text.includes("oldVersion < 2") && !text.includes(removed.trim()), `side by side copied ${JSON.stringify(text)}`);
    await page.evaluate(() => getSelection().removeAllRanges());
    await view.getByRole("button", { name: "Side by side" }).click();
    await view.locator(".diff-row").first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });

    // A picture written into a line, folded into its label, is copied as its letters.
    await row("High-contrast theme").click();
    await page.locator(".details .file", { hasText: "icons.css" }).first().click();
    await view.locator(".diff-picture-chip").first().waitFor({ timeout: 10_000 });
    await page.evaluate(() => {
      const chip = document.querySelector(".diff-view .diff-picture-chip");
      const cell = chip.closest(".diff-text");
      const range = document.createRange();
      // From inside the label to the end of the line.
      range.setStart(chip.querySelector(".button-label").firstChild, 3);
      range.setEnd(cell, cell.childNodes.length);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    text = await copied();
    expect(/^data:image\/png;base64,[A-Za-z0-9+/]+=*/.test(text) && !text.includes("PNG picture"), `the picture copied as ${JSON.stringify(text.slice(0, 80))}`);
    await page.evaluate(() => getSelection().removeAllRanges());
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("steps to the same file in the newer and older commits, without closing it", async () => {
    await row("Speed up opening large notebooks").click();
    await page.locator(".details .file", { hasText: "store.ts" }).first().click();
    const view = page.locator(".diff-view");
    const bar = view.locator(".diff-commit-bar");
    await bar.locator(".diff-commit-summary", { hasText: "Speed up opening large notebooks" }).waitFor({ timeout: 10_000 });
    await accessible("a commit's file, with the way to the commits next to it");
    const place = async () => Number((await bar.locator(".diff-count").innerText()).match(/^Commit (\d+) of/)[1]);
    const at = await place();
    // Waits for what `read` reads to be `want`, for up to 5 seconds.
    const until = async (read, want, what) => {
      for (let tries = 0; tries < 50 && (await read()) !== want; tries++) await page.waitForTimeout(100);
      const got = await read();
      expect(got === want, `${what}: ${got}, not ${want}`);
    };
    const shown = async () => ({
      commit: (await bar.locator(".diff-commit-summary").innerText()).trim(),
      selected: (await page.locator(".commit-row.selected .summary").innerText()).trim(),
      details: (await page.locator(".details .details-summary").innerText()).trim(),
    });
    // Alt+↓: the commit before it (older), still with a file's changes open; it's selected,
    // and the details show it.
    await page.keyboard.press("Alt+ArrowDown");
    await until(place, at + 1, "the commit's place");
    let now = await shown();
    expect(now.commit !== "Speed up opening large notebooks", `still on the same commit: ${now.commit}`);
    await until(async () => (await shown()).selected, now.commit, "the commit selected");
    await until(async () => (await shown()).details, now.commit, "the commit in the details");
    // The button the other way, back to where it started, and the same file in it.
    await bar.getByRole("button", { name: "Newer commit" }).click();
    await until(place, at, "the commit's place");
    await view.locator(".diff-name", { hasText: "store.ts" }).waitFor({ timeout: 5000 });
    now = await shown();
    expect(now.commit === "Speed up opening large notebooks" && now.selected === now.commit, JSON.stringify(now));
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("shows an SVG as a picture, and pictures written into a stylesheet under their lines", async () => {
    await row("High-contrast theme").click();
    const view = page.locator(".diff-view");
    // The logo, a drawing: before and after at its own size, and line by line as well.
    await page.locator(".details .file", { hasText: "logo.svg" }).first().click();
    await view.locator(".diff-image img").nth(1).waitFor({ timeout: 10_000 });
    await view.locator(".diff-media-facts", { hasText: "64 × 64" }).first().waitFor({ timeout: 5000 });
    await view.getByRole("button", { name: "Text", exact: true }).click();
    await view.locator(".diff-row.added").first().waitFor({ timeout: 5000 });
    await view.getByRole("button", { name: "Picture", exact: true }).click();
    await view.locator(".diff-image img").first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
    // The theme icons, written into a stylesheet: each folded into a label, and the three
    // that changed shown before → after under their lines.
    await page.locator(".details .file", { hasText: "icons.css" }).first().click();
    await view.locator(".diff-picture-chip", { hasText: "PNG picture" }).first().waitFor({ timeout: 10_000 });
    const changed = await view.locator(".diff-picture-inline").count();
    expect(changed === 3, `${changed} pictures shown as changed`);
    expect((await view.locator(".diff-text", { hasText: "base64," }).count()) === 0, "a picture's letters still showing");
    await accessible("pictures written into a stylesheet");
    // Compared in full: a 32 × 32 icon, made bigger in whole steps.
    await view.getByRole("button", { name: "Compare" }).first().click();
    await view.locator(".diff-picture-inline .diff-image img").nth(1).waitFor({ timeout: 5000 });
    await view.locator(".diff-media-facts", { hasText: "32 × 32, shown 8× bigger" }).first().waitFor({ timeout: 5000 });
    // A label shows the letters it folded when clicked.
    await view.locator(".diff-picture-chip").first().click();
    await view.locator(".diff-text", { hasText: "data:image/png;base64," }).first().waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("shows every file's changes in the Changes tab, folds them, and goes from file to file", async () => {
    await row("High-contrast theme").click();
    const panel = page.locator(".details");
    const frame = page.locator(".details-frame");
    const width = () => frame.evaluate((element) => Math.round(element.getBoundingClientRect().width));
    const narrow = await width();
    await panel.getByRole("button", { name: /^Changes/ }).click();
    const changes = panel.locator(".commit-changes");
    const file = (name) => changes.locator(".changes-file", { hasText: name });
    await file("logo.svg").waitFor({ timeout: 5000 });
    expect((await changes.locator(".changes-file").count()) === 3, "not three files");
    // Text line by line, the stylesheet's pictures folded into labels, and the logo, a
    // picture, to open over the commit list.
    await file("contrast.ts").locator(".diff-row.added").first().waitFor({ timeout: 10_000 });
    await file("icons.css").locator(".diff-picture-chip", { hasText: "PNG picture" }).first().waitFor({ timeout: 10_000 });
    await file("logo.svg").locator(".changes-note", { hasText: "A picture" }).waitFor({ timeout: 10_000 });
    const wide = await width();
    expect(wide > narrow + 100, `the Changes tab is ${wide}px wide, the details ${narrow}px`);
    await accessible("a commit's changes, file after file");
    // ] goes to the next file (the first is under the commit's summary), [ back.
    const focused = () => page.evaluate(() => document.activeElement?.closest(".changes-file")?.getAttribute("aria-label") ?? "");
    await page.keyboard.press("]");
    await page.keyboard.press("]");
    expect((await focused()) === "Changes to src/ui/themes/icons.css", `] went to "${await focused()}"`);
    const scrolled = await changes.evaluate((element) => element.scrollTop);
    expect(scrolled > 0, "] didn't scroll");
    await page.keyboard.press("[");
    expect((await focused()) === "Changes to src/ui/themes/contrast.ts", `[ went to "${await focused()}"`);
    // Folded one at a time, then all at once, and open again.
    await file("icons.css").locator(".changes-fold").click();
    await file("icons.css").locator(".diff-lines").waitFor({ state: "detached", timeout: 5000 });
    expect((await file("icons.css").locator(".changes-fold").getAttribute("aria-expanded")) === "false", "icons.css didn't fold");
    await changes.getByRole("button", { name: "Expand all" }).click();
    await file("icons.css").locator(".diff-lines").waitFor({ timeout: 5000 });
    await changes.getByRole("button", { name: "Collapse all" }).click();
    await changes.locator(".diff-lines").first().waitFor({ state: "detached", timeout: 5000 });
    expect((await changes.locator(".changes-note").count()) === 0, "a folded file still shows something");
    await changes.getByRole("button", { name: "Expand all" }).click();
    // A file opens over the commit list, with everything there is to do with it.
    await file("logo.svg").getByRole("button", { name: "Open logo.svg over the commit list" }).click();
    const view = page.locator(".diff-view");
    await view.locator(".diff-image img").nth(1).waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
    // Back to the details, at their own width (the steps after expect them).
    await panel.getByRole("button", { name: "Details", exact: true }).click();
    await panel.locator(".file", { hasText: "logo.svg" }).first().waitFor({ timeout: 5000 });
    await page.waitForFunction((narrow) => Math.round(document.querySelector(".details-frame").getBoundingClientRect().width) === narrow, narrow, { timeout: 5000 });
  });

  await step("folds a commit's people and details to a line each, for every commit, and opens them again", async () => {
    await row("High-contrast theme").click();
    const panel = page.locator(".details");
    const part = (name) => panel.locator(`.details-section[data-part="${name}"]`);
    const fold = (name) => part(name).locator(".details-fold");
    const files = panel.locator(".details-section.files h3");
    const filesAt = async () => (await files.boundingBox()).y;
    await panel.locator(".people").waitFor({ timeout: 5000 });
    const before = await filesAt();
    await fold("people").click();
    await panel.locator(".people").waitFor({ state: "detached", timeout: 5000 });
    await fold("details").click();
    await panel.locator(".meta").waitFor({ state: "detached", timeout: 5000 });
    expect((await fold("people").getAttribute("aria-expanded")) === "false", "the author's heading doesn't say it's folded");
    const people = await part("people").locator(".details-fold-summary").innerText();
    expect(people === "Maya Chen", `the folded author says "${people}"`);
    const details = await part("details").locator(".details-fold-summary").innerText();
    expect(/^[0-9a-f]{7} · parent [0-9a-f]{7}$/.test(details), `the folded details say "${details}"`);
    const after = await filesAt();
    expect(after < before - 80, `the files only came up from ${before}px to ${after}px`);
    await accessible("a commit's details, with parts folded");
    // Folded for the next commit too, and remembered.
    await row("Add a theme picker").click();
    await panel.locator(".details-summary", { hasText: "Add a theme picker" }).waitFor({ timeout: 5000 });
    expect((await part("people").getAttribute("class")).includes("folded"), "the next commit's author isn't folded");
    expect((await part("details").getAttribute("class")).includes("folded"), "the next commit's details aren't folded");
    const stored = await page.evaluate(() => localStorage.getItem("forgegit.details.folded"));
    expect(stored === JSON.stringify(["people", "details"]), `remembered as ${stored}`);
    // Open again.
    await fold("people").click();
    await fold("details").click();
    await panel.locator(".people").waitFor({ timeout: 5000 });
    await panel.locator(".meta").waitFor({ timeout: 5000 });
    expect((await fold("details").getAttribute("aria-expanded")) === "true", "the details' heading doesn't say they're open");
  });

  await step("wraps long lines when asked, and remembers it", async () => {
    const store = join(demos.notebook, "src", "store.ts");
    const before = readFileSync(store, "utf8");
    writeFileSync(store, `${before}// ${"How notebooks are kept, a note that goes on and on. ".repeat(6).trim()}\n`);
    try {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
      const open = async () => {
        await page.locator(".details .file", { hasText: "store.ts" }).first().click();
        await view.locator(".diff-row.added", { hasText: "goes on and on" }).waitFor({ timeout: 10_000 });
      };
      const close = async () => {
        await view.getByRole("button", { name: "Close the changes" }).click();
        await view.waitFor({ state: "detached", timeout: 5000 });
      };
      const view = page.locator(".diff-view");
      const wrap = view.getByRole("button", { name: "Wrap lines" });
      const pressed = async () => (await wrap.getAttribute("aria-pressed")) === "true";
      const sideways = () => view.locator(".diff-body").evaluate((element) => element.scrollWidth > element.clientWidth + 1);
      await open();
      expect(!(await pressed()) && (await sideways()), "the long line didn't need scrolling to");
      await wrap.click();
      expect(!(await sideways()), "wrapped, the changes still scroll sideways");
      const tall = (await view.locator(".diff-row.added", { hasText: "goes on and on" }).boundingBox()).height;
      expect(tall >= 40, `the wrapped line is ${tall}px tall`);
      // Remembered the next time.
      await close();
      await open();
      expect(await pressed(), "Wrap lines wasn't remembered");
      // Side by side, lines always wrap: pressed, and not to be turned off there.
      await view.getByRole("button", { name: "Side by side" }).click();
      await view.locator(".diff-split-row").first().waitFor({ timeout: 5000 });
      expect((await pressed()) && (await wrap.isDisabled()), "side by side, Wrap lines isn't pressed and greyed");
      await view.getByRole("button", { name: "Side by side" }).click();
      await view.locator(".diff-row").first().waitFor({ timeout: 5000 });
      await wrap.click();
      expect(await sideways(), "unwrapped again, the long line doesn't need scrolling to");
      await close();
    } finally {
      writeFileSync(store, before);
    }
  });
}
