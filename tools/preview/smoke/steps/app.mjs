// The smoke test: Worktrees, shortcuts, menus, the smallest window, signing in, who you commit as, signing, identities, remotes, diagnostics, updates and WSL.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crowded } from "../../fits.mjs";
import { demoEnv } from "../../demo.mjs";
import { removeFolder, tempFolder } from "../folders.mjs";

export default async function ({ page, demos, folder, preview, step, restoreSize, accessible, expect, toast, dismissToast, row, openNotebook }) {
  await openNotebook();

  await step("opens a branch in a new worktree", async () => {
    await page.locator(".tab", { hasText: "notebook" }).first().dispatchEvent("mousedown", { button: 0 });
    await page.locator(".head-chip", { hasText: "main" }).waitFor({ timeout: 10_000 });
    await page.locator(".ref-pill", { hasText: "feature/themes" }).first().click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Open in a new worktree" }).click();
    await page.getByRole("button", { name: "Create worktree" }).click();
    await page.locator(".head-chip", { hasText: "feature/themes" }).waitFor({ timeout: 15_000 });
    await page.locator(".tab.active", { hasText: "notebook-feature-themes" }).waitFor({ timeout: 5000 });
    // The sidebar reads the worktrees after the tab opens: counted once they're there, as
    // counting straight away found none now and then.
    await page.waitForFunction(() => document.querySelectorAll(".sidebar-worktree").length === 2, null, { timeout: 10_000 }).catch(() => {});
    const entries = await page.locator(".sidebar-worktree").count();
    expect(entries === 2, `${entries} worktrees in the sidebar`);
    await dismissToast();
  });

  await step("lists the keyboard shortcuts in groups, finds one, and fits a short window", async () => {
    const size = page.viewportSize();
    // Shorter than the list: it used to run past the window's top and bottom.
    await page.setViewportSize({ width: 1100, height: 560 });
    try {
      await page.locator(".menu-bar-item", { hasText: "Help" }).dispatchEvent("mousedown", { button: 0 });
      await page.locator(".menu-item", { hasText: "Keyboard Shortcuts" }).click();
      const dialog = page.locator(".shortcuts-window");
      const rows = dialog.locator(".shortcut-row");
      await rows.filter({ hasText: "Cherry-pick it onto that branch" }).waitFor({ timeout: 5000 });
      const box = await dialog.boundingBox();
      expect(box.y >= 0 && box.y + box.height <= 560, `the window runs from ${box.y} to ${box.y + box.height}, past the 560px window`);
      expect(await dialog.locator(".shortcuts-body").evaluate((element) => element.scrollHeight > element.clientHeight), "the list doesn't scroll inside the window");
      // Each key a keycap of its own: Ctrl and K apart.
      expect((await rows.filter({ hasText: "Command palette" }).locator("kbd").count()) === 2, "the palette's keys aren't two keycaps");
      await accessible("the keyboard shortcuts");
      // Typing finds them in every group: the search box has the keyboard from the start.
      await page.keyboard.type("cherry");
      await page.waitForFunction(() => document.querySelectorAll(".shortcuts-window .shortcut-row").length === 1, null, { timeout: 5000 });
      expect((await rows.first().textContent()).includes("Cherry-pick"), "searching for cherry didn't find the cherry-pick");
      await dialog.locator(".shortcuts-find").fill("");
      // A group on its own, then all again.
      await dialog.locator(".shortcuts-nav button", { hasText: "Tabs" }).click();
      await page.waitForFunction(() => [...document.querySelectorAll(".shortcuts-window .shortcuts-group h3")].map((h) => h.textContent).join() === "Tabs", null, { timeout: 5000 });
      await dialog.locator(".shortcuts-nav button", { hasText: "All" }).click();
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 5000 });
    } finally {
      await restoreSize(size);
    }
  });

  await step("works the menus from the keyboard", async () => {
    await page.locator("body").press("F10");
    const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
    await page.locator(".context-menu").waitFor();
    const first = await focused();
    await page.keyboard.press("ArrowDown");
    const second = await focused();
    await page.keyboard.press("ArrowRight");
    const nextMenu = await focused();
    await accessible("a menu");
    await page.keyboard.press("Escape");
    await page.locator(".context-menu").waitFor({ state: "detached" });
    expect(first && second && first !== second && nextMenu !== second, `focus went ${first} → ${second} → ${nextMenu}`);
  });

  await step("opens menus and panels joined to what opened them: the menu bar, a tab, the workspaces and a toolbar button", async () => {
    // Each hangs from its button, an edge lined up with the button's, the outline round the
    // button running down into it (Joint.tsx), and the button in the panel's colour; and
    // none of that once it's closed.
    const joined = async (button, open, panel, align, what) => {
      await open();
      await page.locator(panel).waitFor({ timeout: 5000 });
      const wrong = await button.evaluate(
        (element, [selector, align]) => {
          const panel = document.querySelector(selector).getBoundingClientRect();
          const joint = document.querySelector(".joint")?.getBoundingClientRect();
          const b = element.getBoundingClientRect();
          const box = { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom) };
          const off = (a, b) => Math.abs(a - b) > 0.5;
          const problems = [];
          if (off(panel[align], box[align])) problems.push(`its ${align} edge is at ${panel[align]}, the button's at ${box[align]}`);
          if (off(panel.top, box.bottom + 6)) problems.push(`its top is at ${panel.top}, the button's bottom at ${box.bottom}`);
          if (!joint) problems.push("there's no outline joining them");
          else if (off(joint.left, box.left) || off(joint.right, box.right) || off(joint.top, box.top) || off(joint.bottom, panel.top + 1))
            problems.push(`the outline is at ${joint.left}–${joint.right}, ${joint.top}–${joint.bottom}`);
          if (element.dataset.joined === undefined) problems.push("the button isn't in the panel's colour");
          return problems.join("; ");
        },
        [panel, align],
      );
      expect(!wrong, `${what}: ${wrong}`);
      await page.mouse.click(5, page.viewportSize().height - 5);
      await page.locator(panel).waitFor({ state: "detached", timeout: 5000 });
      const left = [await page.locator(".joint, .joint-flare").count(), await button.getAttribute("data-joined")];
      expect(left[0] === 0 && left[1] === null, `${what}, closed: ${left[0]} outlines left, the button's colour ${left[1]}`);
    };
    const file = page.locator(".menu-bar-item", { hasText: "File" });
    if (await file.count()) await joined(file, () => file.dispatchEvent("mousedown", { button: 0 }), ".context-menu", "left", "the File menu");
    const tab = page.locator(".tab[data-path]").first();
    await joined(tab, () => tab.click({ button: "right" }), ".context-menu", "left", "a tab's menu");
    const switcher = page.locator(".workspace-switch");
    await joined(switcher, () => switcher.click(), ".workspace-panel", "left", "the workspaces");
    const push = page.getByRole("button", { name: "More push options" });
    if (await push.isEnabled()) await joined(push, () => push.click(), ".context-menu", "right", "Push's menu");
  });

  await step("fits the smallest window: the sidebar as a strip, every window a command opens, Settings, About, the View panel and a long menu", async () => {
    // 900 by 560, the smallest the window can be (tauri.conf.json), with the sidebar and the
    // details open: no window inside it runs past its edges out of reach, and no words sit on
    // other words or are cut off without an ellipsis (fits.mjs).
    const size = page.viewportSize();
    await page.setViewportSize({ width: 900, height: 560 });
    const fits = async (where) => {
      await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running" || animation.effect?.getComputedTiming().iterations === Infinity), null, { timeout: 5000 });
      const found = await page.evaluate(`(${crowded})()`);
      expect(found.length === 0, `${where}, in the smallest window: ${found.slice(0, 4).join("; ")}`);
    };
    const open = ".dialog-backdrop, .context-menu, .view-panel";
    const closeAll = async () => {
      for (let tries = 0; tries < 4 && (await page.locator(open).count()) > 0; tries++) await page.keyboard.press("Escape");
      await page.locator(open).first().waitFor({ state: "detached", timeout: 5000 });
    };
    const palette = page.getByRole("dialog", { name: "Commands" });
    const command = async (label) => {
      await page.keyboard.press("Control+k");
      await palette.locator("input").fill(label);
      const first = palette.locator("li").first();
      await first.waitFor({ timeout: 5000 });
      // One this repository doesn't offer just now is left out.
      if (!((await first.textContent()) ?? "").startsWith(label)) {
        await page.keyboard.press("Escape");
        return false;
      }
      await page.keyboard.press("Enter");
      await palette.waitFor({ state: "detached", timeout: 5000 });
      await page.waitForTimeout(300);
      return true;
    };
    try {
      await closeAll();
      await fits("the repository");
      // The sidebar is a strip of icons beside the list. One opens it over the list, at its
      // section; Esc closes it, with the focus back on the icon.
      await page.locator(".sidebar-strip").waitFor({ timeout: 5000 });
      expect((await page.locator(".sidebar-frame").count()) === 0, "the sidebar takes its full width in the smallest window");
      const tagsIcon = page.locator(".sidebar-strip-button[data-section=tags]");
      await tagsIcon.click();
      const over = page.locator(".sidebar-over");
      await over.locator('[data-tour="section-tags"] .sidebar-heading[aria-expanded="true"]').waitFor({ timeout: 5000 });
      await fits("the sidebar over the list");
      await accessible("the sidebar's strip, open at Tags");
      // A tag's lane lights up from its label there too, and goes out with the sidebar when
      // Esc closes it under the pointer. The pointer rests on a part of the tag's row with no
      // label of the list under it: a label it's left on when the sidebar goes lights its own
      // lane, as it should, and WebKit tells the page so straight away, without the pointer moving.
      const tag = over.locator('[data-tour="section-tags"] .sidebar-item').first();
      const spot = await tag.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const y = box.top + box.height / 2;
        const middle = box.left + box.width / 2;
        for (let step = 0; step < box.width / 2 - 8; step += 6) {
          for (const x of [middle - step, middle + step]) {
            if (!document.elementsFromPoint(x, y).some((under) => under.closest(".commit-list .ref-pill"))) return { x: x - box.left, y: y - box.top };
          }
        }
        return null;
      });
      expect(spot !== null, "every part of the tag's row in the sidebar has a label of the list under it");
      await tag.hover({ position: spot });
      await page.locator(".commit-list.lane-lit").waitFor({ timeout: 5000 });
      await page.keyboard.press("Escape");
      await over.waitFor({ state: "detached", timeout: 5000 });
      await page.waitForFunction(() => !document.querySelector(".commit-list.lane-lit"), null, { timeout: 2000 }).catch(() => {
        throw new Error("a tag's lane stayed lit after its label went with the sidebar");
      });
      expect(await tagsIcon.evaluate((element) => element === document.activeElement), "the focus didn't go back to the strip's Tags icon");
      for (const label of ["Go to Commit", "New Branch", "New Tag", "New Worktree", "Stash Changes", "Prune Branches", "Restore Branch", "Recover Commits", "Find What Broke (Bisect)", "Repository Settings", "Shelves", "Local History", "What Makes It Big", "Check Project Setup", "Clean Up Git LFS Files", "Force Push", "Clone Repository", "Tours", "Third-Party Licences", "Why Is a File Ignored", "Keyboard Shortcuts"]) {
        if (!(await command(label))) continue;
        await fits(label);
        await closeAll();
      }
      // Settings, section by section.
      await page.keyboard.press("Control+,");
      const sections = page.locator(".settings-nav [role=tab]");
      await sections.first().waitFor({ timeout: 5000 });
      for (let index = 0; index < (await sections.count()); index++) {
        await sections.nth(index).click();
        await fits(`Settings → ${((await sections.nth(index).textContent()) ?? "").trim()}`);
      }
      await closeAll();
      // About is taller than the window: it scrolls, from its top down to its buttons.
      expect(await command("About ForgeGIT"), "About ForgeGIT isn't in the command palette");
      await fits("About");
      const about = page.locator(".about-window");
      const backdrop = page.locator(".dialog-backdrop");
      await backdrop.evaluate((element) => element.scrollTo(0, 0));
      expect((await about.boundingBox()).y >= 0, "About's top is out of reach");
      await backdrop.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      const buttons = await about.locator(".dialog-buttons").boundingBox();
      expect(buttons.y + buttons.height <= 560, "About's buttons are out of reach");
      await closeAll();
      // The View panel ends inside the window, and scrolls to the rest.
      await page.keyboard.press("Control+Shift+O");
      const panel = page.locator(".view-panel");
      await panel.waitFor({ timeout: 5000 });
      await fits("the View panel");
      expect(await panel.evaluate((element) => element.scrollHeight > element.clientHeight), "the View panel doesn't scroll in the smallest window");
      await closeAll();
      // The menu bar's View menu, taller than the window: its last item is in reach.
      await page.locator("body").press("F10");
      await page.locator(".context-menu").waitFor({ timeout: 5000 });
      await page.keyboard.press("ArrowRight");
      await fits("the View menu");
      await page.keyboard.press("End");
      const last = await page.evaluate(() => document.activeElement?.getBoundingClientRect().bottom ?? 0);
      expect(last > 0 && last <= 560, `the View menu's last item ends ${Math.round(last)}px down, below the window`);
      await closeAll();
    } finally {
      await restoreSize(size);
    }
  });

  await step("signs in to GitHub with a token, from its page under Accounts", async () => {
    await page.evaluate(() => (window.__PREVIEW__.github = { account: null }));
    await page.keyboard.press("Control+Comma");
    await page.getByRole("tab", { name: "Accounts" }).click();
    // Accounts lists the sites, each with whether you're signed in, and opens its page.
    const overview = page.getByRole("button", { name: /^GitHub / });
    await overview.getByText("Not signed in.").waitFor({ timeout: 5000 });
    await overview.click();
    await page.locator(".settings-panel-parent", { hasText: "Accounts" }).waitFor();
    await page.locator(".settings-row", { hasText: "GitHub" }).getByRole("button", { name: "Sign in…" }).click();
    await page.getByPlaceholder(/ghp_/).fill("ghp_example");
    await page.locator(".dialog").getByRole("button", { name: "Sign in", exact: true }).click();
    const text = await toast();
    expect(text.includes("Signed in to GitHub as maya-chen"), `toast "${text}"`);
    await page.getByText("Signed in as maya-chen").waitFor({ timeout: 5000 });
    // Back on Accounts, its row says so.
    await page.locator(".settings-panel-parent", { hasText: "Accounts" }).click();
    await page.getByRole("button", { name: /^GitHub / }).getByText(/^Signed in as maya-chen\b/).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await dismissToast();
  });

  await step("signs in to GitLab with a token, on a company's server", async () => {
    await page.evaluate(() => (window.__PREVIEW__.gitlab = { account: null }));
    await page.keyboard.press("Control+Comma");
    await page.getByRole("tab", { name: "GitLab", exact: true }).click();
    await page.locator(".settings-row", { hasText: "GitLab" }).getByRole("button", { name: "Sign in…" }).click();
    const dialog = page.locator(".dialog", { hasText: "Sign in to GitLab" });
    await dialog.getByPlaceholder(/your company's/).fill("https://GitLab.example.com/");
    await dialog.getByPlaceholder("glpat-…").fill("glpat-example");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    const text = await toast();
    expect(text.includes("Signed in to gitlab.example.com as maya.chen"), `toast "${text}"`);
    await page.getByText("Signed in as maya.chen").waitFor({ timeout: 5000 });
    await page.locator(".settings-row", { hasText: "GitLab (gitlab.example.com)" }).waitFor();
    await page.keyboard.press("Escape");
    await dismissToast();
  });

  await step("signs in to Codeberg and another Forgejo server, and out of it", async () => {
    await page.evaluate(() => (window.__PREVIEW__.forgejo = { accounts: {} }));
    await page.keyboard.press("Control+Comma");
    await page.getByRole("tab", { name: "Accounts" }).click();
    await page.locator(".settings-page-row", { hasText: "Codeberg and Forgejo" }).click();
    const panel = page.locator(".settings-panel");
    await panel.getByText("Codeberg, and any other server running Forgejo or Gitea.").waitFor({ timeout: 5000 });
    // Codeberg is always there to sign in to.
    await page.locator(".settings-row", { hasText: "Codeberg" }).getByRole("button", { name: "Sign in…" }).click();
    let dialog = page.locator(".dialog", { hasText: "Sign in to Codeberg" });
    const make = dialog.getByRole("button", { name: "Make a token on Codeberg" });
    expect((await make.getAttribute("data-url")) === "https://codeberg.org/user/settings/applications", `the token page is ${await make.getAttribute("data-url")}`);
    expect((await dialog.getByLabel("Server").count()) === 0, "Codeberg's sign-in asks which server");
    await dialog.getByLabel("Access token").fill("bad");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await dialog.getByText("Codeberg didn't accept that token.").waitFor({ timeout: 5000 });
    await dialog.getByLabel("Access token").fill("forgejo-token");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    let text = await toast();
    expect(text.includes("Signed in to Codeberg as maya"), `toast "${text}"`);
    await page.locator(".settings-row", { hasText: "Codeberg" }).getByText("Signed in as maya (Maya Chen).").waitFor({ timeout: 5000 });
    await dismissToast();

    // Another server: typed, checked, then listed under Codeberg.
    await page.locator(".settings-row", { hasText: "Another server" }).getByRole("button", { name: "Add…" }).click();
    dialog = page.locator(".dialog", { hasText: "Sign in to a Forgejo server" });
    await dialog.getByLabel("Server").fill("nothing.example");
    await dialog.getByLabel("Access token").fill("forgejo-token");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await dialog.getByText("nothing.example doesn't answer as a Forgejo server does").waitFor({ timeout: 5000 });
    await dialog.getByLabel("Server").fill("https://Git.Studio.example/");
    expect((await dialog.getByRole("button", { name: "Make a token on git.studio.example" }).getAttribute("data-url")) === "https://git.studio.example/user/settings/applications", "the token page isn't the server's");
    await accessible("the Forgejo sign-in");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    text = await toast();
    expect(text.includes("Signed in to git.studio.example as maya"), `toast "${text}"`);
    const server = page.locator(".settings-row", { hasText: "git.studio.example" });
    await server.getByText("Signed in as maya (Maya Chen).").waitFor({ timeout: 5000 });
    await dismissToast();
    await accessible("Settings → Codeberg and Forgejo");

    // Accounts says where you're signed in.
    await page.locator(".settings-panel-parent", { hasText: "Accounts" }).click();
    await page.locator(".settings-page-row", { hasText: "Codeberg and Forgejo" }).getByText("Signed in on Codeberg and git.studio.example.").waitFor({ timeout: 5000 });
    await accessible("Settings → Accounts");

    // Signing out of a server other than Codeberg forgets it.
    await page.getByRole("tab", { name: "Codeberg and Forgejo" }).click();
    await server.getByRole("button", { name: "Sign out" }).click();
    text = await toast();
    expect(text.includes("Signed out of git.studio.example"), `toast "${text}"`);
    await server.waitFor({ state: "detached", timeout: 5000 });
    await page.locator(".settings-row", { hasText: "Codeberg" }).getByText("Signed in as maya (Maya Chen).").waitFor();
    await page.keyboard.press("Escape");
    await dismissToast();
  });

  await step("signs in to Bitbucket with an email and an API token, and out of it", async () => {
    await page.evaluate(() => (window.__PREVIEW__.bitbucket = { account: null }));
    await page.keyboard.press("Control+Comma");
    await page.getByRole("tab", { name: "Accounts" }).click();
    const overview = page.locator(".settings-page-row", { hasText: "Bitbucket" });
    await overview.getByText("Not signed in.").waitFor({ timeout: 5000 });
    await overview.click();
    const row = page.locator(".settings-row", { hasText: "Bitbucket" });
    await row.getByRole("button", { name: "Sign in…" }).click();
    let dialog = page.locator(".dialog", { hasText: "Sign in to Bitbucket" });
    // Where to make a token, and the scopes it needs.
    const make = dialog.getByRole("button", { name: "Make an API token" });
    expect((await make.getAttribute("data-url")) === "https://id.atlassian.com/manage-profile/security/api-tokens", `the token page is ${await make.getAttribute("data-url")}`);
    expect((await dialog.locator(".token-scopes li").count()) === 8, "the scopes aren't all listed");
    // Running a pipeline again needs its own scope.
    await dialog.locator(".token-scopes li", { hasText: "write:pipeline:bitbucket" }).waitFor({ timeout: 5000 });
    await dialog.getByLabel("Atlassian account email").fill("maya@example.com");
    await dialog.getByLabel("API token").fill("bad");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await dialog.getByText("Bitbucket didn't accept that email and token.").waitFor({ timeout: 5000 });
    await accessible("the Bitbucket sign-in");
    // Git Credential Manager didn't keep it for git: that stays on screen until read.
    await dialog.getByLabel("API token").fill("ATATT3x-example-gcm");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    dialog = page.locator(".dialog", { hasText: "Signed in to Bitbucket as maya-chen" });
    await dialog.getByText("credential.bitbucketValidateStoredCredentials false").waitFor({ timeout: 5000 });
    await dialog.getByRole("button", { name: "Done" }).click();
    let text = await toast();
    expect(text.includes("Signed in to Bitbucket as maya-chen"), `toast "${text}"`);
    await row.getByText("Signed in as maya-chen (Maya Chen).").waitFor({ timeout: 5000 });
    await dismissToast();
    await row.getByRole("button", { name: "Sign out" }).click();
    text = await toast();
    expect(text.includes("Signed out of Bitbucket"), `toast "${text}"`);
    await row.getByRole("button", { name: "Sign in…" }).waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await dismissToast();
  });

  await step("signs in to a second GitHub account, and switches the repository's from the status bar", async () => {
    await page.evaluate(() => {
      window.__PREVIEW__.github = { account: { login: "maya-chen", name: "Maya Chen" } };
      // Only the work account can see the repository.
      window.__PREVIEW__.repoAccount = {
        forge: "github",
        site: "GitHub",
        host: "github.com",
        name: "acme-studio/notebook",
        user: "maya-chen",
        chosenBy: "default",
        access: { "maya-chen": "none", "maya-acme": "push" },
      };
    });
    await page.keyboard.press("Control+Comma");
    await page.getByRole("tab", { name: "GitHub", exact: true }).click();
    await page.getByText("Signed in as maya-chen (Maya Chen).").waitFor({ timeout: 5000 });
    // One account: nothing about it in the status bar.
    expect((await page.locator(".status-bar .status-account").count()) === 0, "the status bar shows the only account");
    await page.locator(".settings-row", { hasText: "Another account" }).getByRole("button", { name: "Add…" }).click();
    const dialog = page.locator(".dialog", { hasText: "Sign in to another GitHub account" });
    await dialog.getByText("Your other GitHub account stays signed in.").waitFor({ timeout: 5000 });
    await dialog.getByPlaceholder(/ghp_/).fill("ghp_work");
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    let text = await toast();
    expect(text.includes("Signed in to GitHub as maya-acme"), `toast "${text}"`);
    // Both are listed, the first still the one git uses by default.
    await page.getByText(/^Signed in as maya-chen \(Maya Chen\)\. Git uses it unless a repository chooses another\./).waitFor({ timeout: 5000 });
    await page.getByText(/^Also signed in as maya-acme/).waitFor({ timeout: 5000 });
    await accessible("Settings → GitHub with two accounts");
    await page.keyboard.press("Escape");
    await dismissToast();

    // The repository's account, in the status bar: a click says what each may do there.
    const chip = page.locator(".status-bar .status-account");
    await chip.filter({ hasText: "maya-chen" }).waitFor({ timeout: 5000 });
    await chip.click();
    const menu = page.locator(".context-menu");
    await menu.locator(".menu-item", { hasText: "maya-acme" }).getByText("Can push to acme-studio/notebook").waitFor({ timeout: 5000 });
    await menu.locator(".menu-item", { hasText: "maya-chen" }).getByText("Can't see this repository").waitFor();
    await menu.locator(".menu-item", { hasText: "Sign in to another GitHub account…" }).waitFor();
    await accessible("the account menu", page, { within: ".context-menu" });
    await menu.locator(".menu-item", { hasText: "maya-acme" }).click();
    text = await toast();
    expect(text.includes("acme-studio/notebook now uses your GitHub account maya-acme"), `toast "${text}"`);
    await chip.filter({ hasText: "maya-acme" }).waitFor({ timeout: 5000 });
    await dismissToast();

    // Signed out of the work account, which the repository still uses: the chip stays, to
    // switch back. With the one account left, it goes.
    await page.keyboard.press("Control+Comma");
    await page.getByRole("tab", { name: "GitHub", exact: true }).click();
    await page.getByRole("button", { name: "Sign out of maya-acme" }).click();
    text = await toast();
    expect(text.includes("Signed out of GitHub as maya-acme"), `toast "${text}"`);
    await page.getByText(/^Also signed in as maya-acme/).waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press("Escape");
    await dismissToast();
    await chip.filter({ hasText: "maya-acme" }).click();
    await menu.locator(".menu-item", { hasText: "maya-acme" }).getByText(/^Not signed in here/).waitFor({ timeout: 5000 });
    await menu.locator(".menu-item", { hasText: "maya-chen" }).click();
    await chip.waitFor({ state: "detached", timeout: 5000 });
    await dismissToast();
    await page.evaluate(() => delete window.__PREVIEW__.repoAccount);
  });

  await step("lists your SSH keys in Settings, the public key shown only when asked", async () => {
    await page.keyboard.press("Control+,");
    await page.locator(".settings-nav [role=tab]", { hasText: "SSH keys" }).click();
    const card = page.locator(".ssh-key", { hasText: "id_ed25519" });
    await card.waitFor({ timeout: 10_000 });
    expect((await card.innerText()).includes("Ed25519 · maya@studio-laptop"), await card.innerText());
    expect((await card.locator(".ssh-key-fingerprint").innerText()).startsWith("SHA256:"), "no fingerprint");
    // The key itself is hidden until the eye button shows it.
    expect((await card.locator(".ssh-key-public").count()) === 0, "the public key showed before it was asked for");
    await card.getByRole("button", { name: "Show the public key" }).click();
    await card.locator(".ssh-key-public", { hasText: "ssh-ed25519 AAAAC3" }).waitFor({ timeout: 5000 });
    await accessible("Settings → SSH keys");
    await card.getByRole("button", { name: "Hide the public key" }).click();
    await card.locator(".ssh-key-public").waitFor({ state: "detached", timeout: 5000 });
    // Making a new key starts with a name that isn't taken.
    await page.getByRole("button", { name: "Make a new key…" }).click();
    expect((await page.getByLabel("The new key's name").inputValue()) === "id_ed25519_forgegit", "the new key's name is one already taken");
    await page.keyboard.press("Escape");
    await page.locator(".settings-window").waitFor({ state: "detached", timeout: 5000 });
  });

  await step("sets who you commit as in one repository, from its tab's menu", async () => {
    await page.locator(".tab", { hasText: "notebook" }).first().click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Repository Settings…" }).click();
    const dialog = page.locator(".dialog", { hasText: "Settings for notebook" });
    await dialog.waitFor({ timeout: 10_000 });
    await dialog.getByLabel("Name for commits in this repository").fill("Maya Chen");
    await dialog.getByLabel("Email for commits in this repository").fill("maya@work.example.com");
    // "Save" when the repository already has a name and email of its own (the demos do).
    await dialog.getByRole("button", { name: /^(Save|Use for this repository)$/ }).click();
    await dialog.getByText("Here you commit as Maya Chen <maya@work.example.com>").waitFor({ timeout: 10_000 });
    await dialog.getByRole("tab", { name: "Branches" }).click();
    await dialog.getByText("Protected branches").waitFor();
    // The notebook doesn't use Git LFS: it can start here.
    await dialog.getByRole("tab", { name: "Git LFS" }).click();
    const lfsInstalled = (await dialog.getByText("Git LFS isn't installed").count()) === 0;
    if (lfsInstalled) {
      await dialog.getByRole("button", { name: "Store *.psd files with Git LFS" }).click();
      await dialog.locator(".name-chip", { hasText: "*.psd" }).waitFor({ timeout: 10_000 });
      await dialog.getByRole("button", { name: "Remove *.psd" }).click();
      await dialog.locator(".name-chip", { hasText: "*.psd" }).waitFor({ state: "detached", timeout: 10_000 });
      await dismissToast();
    }
    await dialog.getByRole("button", { name: "Done" }).click();
    await dialog.waitFor({ state: "detached", timeout: 5000 });
    await dismissToast();
    // The toolbar's gear opens it too.
    await page.getByRole("button", { name: "Repository settings" }).click();
    await dialog.waitFor({ timeout: 5000 });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 5000 });
    // The app's own Settings don't have it any more.
    await page.keyboard.press("Control+,");
    const settings = page.locator(".dialog", { hasText: "Settings" }).first();
    await settings.waitFor();
    expect((await settings.getByRole("tab", { name: /This repository/ }).count()) === 0, "Settings still has This repository");
    await page.keyboard.press("Escape");
  });

  await step("signs commits with a GPG key set for the repository, and shows them verified", async () => {
    const gpg = spawnSync("gpg", ["--version"]);
    if (gpg.error || gpg.status !== 0) {
      console.log("    (skipped: GPG isn't installed)");
      return;
    }
    // A throwaway key, in a short folder (GPG's agent puts its socket there), used through gpg.program.
    const home = tempFolder("trg");
    chmodSync(home, 0o700);
    const made = spawnSync("gpg", ["--batch", "--pinentry-mode", "loopback", "--passphrase", "", "--quick-gen-key", "Maya Chen <maya@example.com>", "ed25519", "sign", "never"], {
      env: { ...process.env, GNUPGHOME: home },
    });
    expect(made.status === 0, `GPG couldn't make a key: ${made.stderr}`);
    const wrapper = join(home, "gpg.sh");
    writeFileSync(wrapper, `#!/bin/sh\nGNUPGHOME='${home}' exec gpg "$@"\n`, { mode: 0o755 });
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8", env: { ...process.env, ...demoEnv(demos) } }).trim();
    git("config", "gpg.program", wrapper);
    try {
      await page.locator(".tab", { hasText: /^notebook$/ }).dispatchEvent("mousedown", { button: 0 });
      await row("Prepare the 0.3 release notes").waitFor({ timeout: 10_000 });
      await page.getByRole("button", { name: "Repository settings" }).click();
      const dialog = page.locator(".dialog", { hasText: "Settings for notebook" });
      await dialog.getByRole("tab", { name: "Signing" }).click();
      await dialog.getByLabel("How to sign commits in this repository").selectOption("gpg");
      await dialog.getByLabel("Key to sign with").selectOption({ label: "Maya Chen <maya@example.com>" });
      await dialog.getByRole("button", { name: "Use for this repository" }).click();
      await dialog.getByText(/^Commits here are signed with GPG/).waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 5000 });
      await dismissToast();
      git("commit", "-q", "--allow-empty", "-m", "Signed in the smoke test");
      await page.keyboard.press("F5");
      await row("Signed in the smoke test").click();
      const mark = page.locator(".details .signature-mark.good", { hasText: "Verified" });
      await mark.waitFor({ timeout: 10_000 });
      await page.locator(".details .signature-signer", { hasText: "Maya Chen" }).waitFor({ timeout: 5000 });
      // A commit that isn't signed has no mark.
      await row("Prepare the 0.3 release notes").click();
      await page.locator(".details", { hasText: "Prepare the 0.3 release notes" }).waitFor({ timeout: 5000 });
      expect((await page.locator(".details .signature-mark").count()) === 0, "an unsigned commit shows a signature");
    } finally {
      // As it was, for the steps after this one.
      git("reset", "-q", "--soft", "HEAD~1");
      for (const key of ["commit.gpgsign", "gpg.format", "user.signingkey", "gpg.program"]) spawnSync("git", ["-C", demos.notebook, "config", "--local", "--unset", key]);
      spawnSync("gpgconf", ["--kill", "gpg-agent"], { env: { ...process.env, GNUPGHOME: home } });
      removeFolder(home);
      await page.keyboard.press("F5");
    }
  });

  await step("makes Work and Personal identities in Settings, and changes the repository's from the status bar", async () => {
    const git = (...args) => spawnSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8", env: { ...process.env, ...demoEnv(demos) } }).stdout.trim();
    const before = { name: git("config", "--local", "user.name"), email: git("config", "--local", "user.email") };
    git("config", "--local", "user.name", "Maya Chen");
    git("config", "--local", "user.email", "maya@work.example.com");
    // A second SSH key, for work (its private half a stand-in: nothing connects with it).
    const acme = join(demos.sshDir, "id_ed25519_acme");
    writeFileSync(acme, "stand-in private key\n");
    writeFileSync(`${acme}.pub`, "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGxQ4oTTN0iSGKNPhlrkKZHzrqLmVp7HmVi2cQ6HTFxa maya@acme\n");
    const settings = page.locator(".settings-window");
    const editor = page.locator(".identity-dialog");
    const chip = page.locator(".status-bar .status-identity");
    const menu = page.locator(".context-menu");
    try {
      await page.locator(".tab", { hasText: /^notebook$/ }).dispatchEvent("mousedown", { button: 0 });
      await row("Prepare the 0.3 release notes").waitFor({ timeout: 10_000 });
      // No identities yet: nothing about them in the status bar.
      expect((await chip.count()) === 0, "the status bar shows an identity before there are any");

      // Accounts says what identities are, and opens them.
      await page.keyboard.press("Control+Comma");
      await page.getByRole("tab", { name: "Accounts" }).click();
      await page.getByRole("button", { name: /^Identities Who you commit and push as/ }).click();
      await settings.getByText(/^An identity is the name and email on your commits/).waitFor({ timeout: 5000 });

      // Saving asks for what's missing.
      await settings.getByRole("button", { name: "Add an identity" }).click();
      await editor.getByRole("heading", { name: "New identity" }).waitFor({ timeout: 5000 });
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.getByText("Give the identity a name, like Work.").waitFor({ timeout: 5000 });
      await editor.getByLabel("Identity name").fill("Work");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.getByText("Enter the name to put on commits.").waitFor({ timeout: 5000 });
      await editor.getByLabel("Name on commits").fill("Maya Chen");
      await editor.getByLabel("Email on commits").fill("maya at work");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.getByText(`"maya at work" doesn't look like an email address.`).waitFor({ timeout: 5000 });
      // Work: the address notebook commits with already, signed and pushed with the work key.
      await editor.getByLabel("Email on commits").fill("maya@work.example.com");
      await editor.getByLabel("Sign commits").selectOption({ label: "With the SSH key id_ed25519_acme" });
      await editor.getByLabel("SSH key for pushing").selectOption({ label: "id_ed25519_acme (maya@acme)" });
      await accessible("the identity window", page, { within: ".identity-dialog" });
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.waitFor({ state: "detached", timeout: 5000 });
      let text = await toast();
      expect(text.includes("Added the identity Work"), `toast "${text}"`);
      await settings
        .locator(".settings-row", { hasText: "Work" })
        .getByText("Commits as Maya Chen <maya@work.example.com>, signed with the SSH key id_ed25519_acme. Pushes over SSH with the key id_ed25519_acme.")
        .waitFor({ timeout: 5000 });
      await dismissToast();

      // Personal, never signed. No two identities have the same name.
      await settings.getByRole("button", { name: "Add an identity" }).click();
      await editor.getByLabel("Identity name").fill("work");
      await editor.getByLabel("Name on commits").fill("Maya Chen");
      await editor.getByLabel("Email on commits").fill("maya.chen@example.com");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.getByText("You already have an identity called work.").waitFor({ timeout: 5000 });
      await editor.getByLabel("Identity name").fill("Personal");
      await editor.getByLabel("Sign commits").selectOption({ label: "Don't sign them" });
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.waitFor({ state: "detached", timeout: 5000 });
      await settings.locator(".settings-row", { hasText: "Personal" }).getByText("Commits as Maya Chen <maya.chen@example.com>, not signed.").waitFor({ timeout: 5000 });
      await page.locator(".settings-panel-parent", { hasText: "Accounts" }).click();
      await page.getByRole("button", { name: /^Identities 2 identities: Work, Personal\./ }).waitFor({ timeout: 5000 });
      await page.getByRole("tab", { name: "Identities" }).click();
      await accessible("Settings → Identities");
      await page.keyboard.press("Escape");
      await settings.waitFor({ state: "detached", timeout: 5000 });
      await dismissToast();

      // The status bar knows notebook commits as Work (its email), and changes it.
      await chip.filter({ hasText: "Work" }).waitFor({ timeout: 5000 });
      expect((await chip.getAttribute("title")).startsWith("This repository uses your Work identity"), await chip.getAttribute("title"));
      await chip.click();
      await menu.locator(".menu-item", { hasText: "Work" }).getByText("maya@work.example.com").waitFor({ timeout: 5000 });
      await menu.locator(".menu-item", { hasText: "Personal" }).getByText("maya.chen@example.com").waitFor();
      await menu.locator(".menu-item", { hasText: "New identity…" }).waitFor();
      await menu.locator(".menu-item", { hasText: "Manage identities…" }).waitFor();
      await accessible("the identity menu", page, { within: ".context-menu" });
      await menu.locator(".menu-item", { hasText: "Personal" }).click();
      text = await toast();
      expect(text === "Commits here are made as Personal (maya.chen@example.com)", `toast "${text}"`);
      await chip.filter({ hasText: "Personal" }).waitFor({ timeout: 5000 });
      expect(git("config", "--local", "user.email") === "maya.chen@example.com", "notebook's email didn't change");
      expect(git("config", "--local", "commit.gpgsign") === "false", "notebook's commits are still signed");
      expect(git("config", "--local", "core.sshCommand") === "", "notebook still pushes with the work key");
      await dismissToast();

      // Back to Work: its key signs and pushes.
      await chip.click();
      await menu.locator(".menu-item", { hasText: "Work" }).click();
      await chip.filter({ hasText: "Work" }).waitFor({ timeout: 5000 });
      expect(git("config", "--local", "gpg.format") === "ssh", "notebook doesn't sign with SSH");
      expect(git("config", "--local", "user.signingkey") === `${acme}.pub`, `notebook signs with ${git("config", "--local", "user.signingkey")}`);
      const ssh = git("config", "--local", "core.sshCommand");
      expect(ssh === `ssh -i '${acme.replaceAll("\\", "/")}' -o IdentitiesOnly=yes`, `notebook pushes with "${ssh}"`);
      await dismissToast();

      // Repository settings say which, and change it too.
      await page.getByRole("button", { name: "Repository settings" }).click();
      const dialog = page.locator(".dialog", { hasText: "Settings for notebook" });
      await dialog.getByText("This repository uses your Work identity").waitFor({ timeout: 10_000 });
      await dialog.getByLabel("Identity for this repository").selectOption({ label: "Personal" });
      await dialog.getByText("This repository uses your Personal identity").waitFor({ timeout: 10_000 });
      await dialog.getByRole("tab", { name: "Signing" }).click();
      await dialog.getByText("Commits here aren't signed").waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", timeout: 5000 });
      await chip.filter({ hasText: "Personal" }).waitFor({ timeout: 5000 });
      await dismissToast();

      // A change to an identity reaches the repositories that use it.
      await chip.click();
      await menu.locator(".menu-item", { hasText: "Manage identities…" }).click();
      await settings.getByText(/^An identity is the name and email on your commits/).waitFor({ timeout: 5000 });
      await settings.getByRole("button", { name: "Edit the identity Personal" }).click();
      await editor.getByRole("heading", { name: "Edit identity" }).waitFor({ timeout: 5000 });
      await editor.getByLabel("Email on commits").fill("maya@home.example.com");
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      text = await toast();
      expect(text === "Saved Personal. 1 repository using it was updated too.", `toast "${text}"`);
      expect(git("config", "--local", "user.email") === "maya@home.example.com", "notebook's email didn't follow the identity");
      await page.keyboard.press("Escape");
      await settings.waitFor({ state: "detached", timeout: 5000 });
      await chip.filter({ hasText: "Personal" }).waitFor({ timeout: 5000 });
      await dismissToast();

      // A new identity from the status bar starts from what notebook commits as, and is used there.
      await chip.click();
      await menu.locator(".menu-item", { hasText: "New identity…" }).click();
      await editor.getByRole("heading", { name: "New identity" }).waitFor({ timeout: 5000 });
      expect((await editor.getByLabel("Email on commits").inputValue()) === "maya@home.example.com", "the new identity didn't start from notebook's email");
      await editor.getByLabel("Identity name").fill("Client");
      await editor.getByLabel("Email on commits").fill("maya@client.example.com");
      await editor.getByRole("button", { name: "Save and use in notebook" }).click();
      await chip.filter({ hasText: "Client" }).waitFor({ timeout: 5000 });
      expect(git("config", "--local", "user.email") === "maya@client.example.com", "notebook doesn't use the new identity");
      await dismissToast();

      // Removing identities leaves the repository's settings as they are; with none left, the chip goes.
      await page.keyboard.press("Control+Comma");
      await page.getByRole("tab", { name: "Identities" }).click();
      for (const label of ["Client", "Personal", "Work"]) {
        await settings.getByRole("button", { name: `Edit the identity ${label}` }).click();
        await editor.getByRole("button", { name: "Remove" }).click();
        await editor.waitFor({ state: "detached", timeout: 5000 });
        await settings.getByRole("button", { name: `Edit the identity ${label}` }).waitFor({ state: "detached", timeout: 5000 });
      }
      await page.keyboard.press("Escape");
      await chip.waitFor({ state: "detached", timeout: 5000 });
      expect(git("config", "--local", "user.email") === "maya@client.example.com", "removing the identity changed notebook");
      await dismissToast();
    } finally {
      // As it was, for the steps after this one.
      for (const key of ["commit.gpgsign", "gpg.format", "user.signingkey", "core.sshCommand"]) git("config", "--local", "--unset", key);
      for (const [key, value] of [["user.name", before.name], ["user.email", before.email]]) {
        if (value) git("config", "--local", key, value);
        else git("config", "--local", "--unset", key);
      }
      rmSync(acme, { force: true });
      rmSync(`${acme}.pub`, { force: true });
    }
  });

  await step("adds, renames and removes a remote", async () => {
    await page.getByRole("button", { name: "Manage remotes" }).click();
    const dialog = page.locator(".dialog", { hasText: "Settings for notebook" });
    await dialog.getByRole("tab", { name: "Remotes", selected: true }).waitFor({ timeout: 10_000 });
    const address = "https://maya:ghp_example@github.com/example/notebook.git";
    await dialog.getByLabel("New remote's name").fill("upstream");
    await dialog.getByLabel("New remote's address").fill(address);
    // Both as typed (a change undoing the one before left Add remote disabled, in WebKit).
    const typed = [await dialog.getByLabel("New remote's name").inputValue(), await dialog.getByLabel("New remote's address").inputValue()];
    expect(typed[0] === "upstream" && typed[1] === address, `the new remote's fields say ${JSON.stringify(typed)}`);
    await dialog.getByRole("button", { name: "Add remote" }).click({ timeout: 10_000 });
    await page.locator(".toast", { hasText: "Added the remote upstream" }).waitFor({ timeout: 10_000 });
    // The token isn't shown.
    await dialog.getByText("https://github.com/example/notebook.git · (with a saved password or token)").waitFor({ timeout: 5000 });
    expect((await dialog.getByText("ghp_example").count()) === 0, "the token is shown");
    await dialog.getByRole("button", { name: "Edit upstream" }).click();
    await dialog.getByLabel("Name", { exact: true }).fill("mirror");
    await dialog.getByRole("button", { name: "Save" }).click();
    await page.locator(".toast", { hasText: "Renamed the remote upstream to mirror" }).waitFor({ timeout: 10_000 });
    expect(execFileSync("git", ["-C", demos.notebook, "remote"], { encoding: "utf8" }).split("\n").includes("mirror"), "not renamed");
    await dialog.getByRole("button", { name: "Remove mirror" }).click();
    await dialog.getByRole("button", { name: "Remove", exact: true }).click();
    await page.locator(".toast", { hasText: "Removed the remote mirror" }).waitFor({ timeout: 10_000 });
    expect(!execFileSync("git", ["-C", demos.notebook, "remote"], { encoding: "utf8" }).includes("mirror"), "not removed");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached", timeout: 5000 });
    await dismissToast();
  });

  await step("shows diagnostics to copy", async () => {
    await page.locator(".menu-bar-item", { hasText: "Help" }).dispatchEvent("mousedown", { button: 0 });
    await page.locator(".menu-item", { hasText: "Copy Diagnostics" }).click();
    const text = page.locator(".diagnostics-text");
    await text.filter({ hasText: "Repository:" }).waitFor({ timeout: 10_000 });
    const shown = await text.innerText();
    expect(shown.includes("ForgeGIT") && shown.includes("Git:"), `diagnostics "${shown.slice(0, 80)}"`);
    await page.locator(".dialog").getByRole("button", { name: "Close", exact: true }).click();
  });

  await step("checks for updates in Help → About ForgeGIT", async () => {
    await page.locator(".menu-bar-item", { hasText: "Help" }).dispatchEvent("mousedown", { button: 0 });
    await page.locator(".menu-item", { hasText: "About ForgeGIT" }).click();
    const about = page.locator(".about-window");
    // Opening it checks; the preview has no newer version.
    await about.locator(".about-status.current", { hasText: "You're up to date" }).waitFor({ timeout: 10_000 });
    const auto = about.getByRole("switch", { name: "Check for updates automatically" });
    const before = await auto.getAttribute("aria-checked");
    await auto.click();
    expect((await auto.getAttribute("aria-checked")) !== before, "the automatic check didn't change");
    await auto.click();
    // Betas: off to begin with; turning them on looks again, and they're turned off again.
    const beta = about.getByRole("switch", { name: "Get beta versions" });
    expect((await beta.getAttribute("aria-checked")) === "false", "betas are on to begin with");
    await beta.click();
    expect((await beta.getAttribute("aria-checked")) === "true", "betas didn't turn on");
    await about.locator(".about-status.current").waitFor({ timeout: 10_000 });
    await beta.click();
    await about.getByRole("button", { name: "Check again" }).click();
    await about.locator(".about-status.current").waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await about.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("downloads an update, and waits for git before restarting for it", async () => {
    await page.evaluate(() => {
      window.__PREVIEW__.update = { version: "9.9.0", notes: "## Fixes\n- Faster start-up", date: null };
      window.__PREVIEW__.gitBusy = true;
    });
    await page.locator(".menu-bar-item", { hasText: "Help" }).dispatchEvent("mousedown", { button: 0 });
    await page.locator(".menu-item", { hasText: "About ForgeGIT" }).click();
    const about = page.locator(".about-window");
    // It checked a moment ago (the step before), so it's checked again by hand.
    await about.getByRole("button", { name: "Check again" }).click();
    // Found, downloaded in the background, then ready.
    await about.locator(".about-status", { hasText: "ForgeGIT 9.9.0 is ready" }).waitFor({ timeout: 15_000 });
    await page.locator(".update-pill", { hasText: "Restart to update" }).waitFor({ timeout: 5000 });
    await about.getByRole("button", { name: "Restart now" }).click();
    await about.locator(".about-status", { hasText: "Restarting when git is done" }).waitFor({ timeout: 5000 });
    await about.getByRole("button", { name: "Don't restart" }).click();
    await about.getByRole("button", { name: "Restart now" }).waitFor({ timeout: 5000 });
    expect(!(await page.evaluate(() => window.__PREVIEW__.installed)), "installed while git was busy");
    await page.keyboard.press("Escape");
    await about.waitFor({ state: "detached", timeout: 5000 });
    // It said so too, once ready, with Restart.
    const notice = await toast();
    expect(/ForgeGIT 9\.9\.0 is ready/.test(notice), `toast "${notice}"`);
    await dismissToast();
  });

  await step("shows the WSL distribution whose git runs, and asks for git there when it has none", async () => {
    const debian = { distro: "Debian", path: "/home/sam/notebook", git: "2.47.3" };
    await page.evaluate((wsl) => (window.__PREVIEW__.wsl = wsl), debian);
    await page.keyboard.press("F5");
    const chip = page.locator(".status-bar .wsl-chip");
    await chip.waitFor({ timeout: 10_000 });
    expect((await chip.getAttribute("title")) === "Uses git 2.47.3 from Debian (WSL)", `the chip says "${await chip.getAttribute("title")}"`);
    expect((await page.locator(".status-bar .status-path").textContent()) === debian.path, "the folder isn't shown as Debian knows it");
    await accessible("the WSL chip", page, { within: ".status-bar" });

    // Neither Debian nor Windows has git: what to do, in Debian. Faked from the start, as the
    // app asks where git is when it opens, through sessionStorage, which outlives reloading.
    await page.addInitScript(() => {
      const fakes = sessionStorage.getItem("smoke.fakes");
      if (fakes) Object.assign(window.__PREVIEW__, JSON.parse(fakes));
    });
    const noGit = { path: null, version: null, old: false, needsCommandLineTools: false };
    await page.evaluate((fakes) => sessionStorage.setItem("smoke.fakes", JSON.stringify(fakes)), { wsl: { ...debian, git: null }, gitInstall: noGit });
    await page.reload();
    await page.locator(".status-bar .wsl-chip.fallback").waitFor({ timeout: 15_000 });
    const banner = page.locator(".git-needed-banner");
    await banner.waitFor({ timeout: 5000 });
    const says = await banner.textContent();
    expect(/git isn't installed in Debian \(WSL\)/.test(says) && !/this PC|this Mac/.test(says), `the banner says "${says}"`);
    // The reload reads the submodules again, and their notice (editor-kit is behind) comes in
    // after this banner, moving everything under it down: checked before it's there, the words
    // measured in one place are in another in the screenshot.
    await page.locator(".notice-banner", { hasText: "submodule editor-kit" }).waitFor({ timeout: 10_000 });
    await accessible("the banner asking for git in WSL", page, { within: ".git-needed-banner" });
    // Installed there: checking again finds it, and the banner goes.
    await page.evaluate((wsl) => (window.__PREVIEW__.wsl = wsl), debian);
    await banner.getByRole("button", { name: "Check again" }).click();
    await banner.waitFor({ state: "detached", timeout: 10_000 });
    await page.locator(".status-bar .wsl-chip:not(.fallback)").waitFor({ timeout: 5000 });

    await page.evaluate(() => sessionStorage.removeItem("smoke.fakes"));
    await page.reload();
    await page.waitForSelector(".commit-row", { timeout: 15_000 });
    expect((await page.locator(".status-bar .wsl-chip").count()) === 0, "the WSL chip stayed");
  });

  await step("shows its words in English, also for a language it has none for, and switches language in Settings", async () => {
    expect((await page.evaluate(() => document.documentElement.lang)) === "en", "the page isn't marked as English");
    // A language chosen that has no file (one taken out since, say) leaves it in English.
    await page.evaluate(() => localStorage.setItem("forgegit.language", JSON.stringify("xx")));
    await page.reload();
    await page.waitForSelector(".commit-row", { timeout: 15_000 });
    const lang = await page.evaluate(() => document.documentElement.lang);
    expect(lang === "en", `the page is marked as ${lang}`);
    await page.locator(".menu-bar-item", { hasText: "Repository" }).waitFor({ timeout: 5000 });
    // The languages there are files for besides English (src/i18n/languages.ts).
    const others = [...readFileSync(new URL("../../../../src/i18n/languages.ts", import.meta.url), "utf8").matchAll(/code: "([^"]+)"/g)].map((match) => match[1]).filter((code) => code !== "en");
    // The Language row's picker, whatever language the page is in: its first choice is the system's.
    const picker = page.locator("select.settings-select:has(option[value='system'])");
    const general = async () => {
      await page.keyboard.press("Control+Comma");
      await page.locator("#settings-tab-General").click();
      await page.locator(".settings-row").first().waitFor({ timeout: 5000 });
    };
    await general();
    if (others.length === 0) {
      // With English alone there's nothing to choose: no Language row in Settings.
      expect((await picker.count()) === 0, "Settings offers a language with only English");
      await page.keyboard.press("Escape");
    } else {
      // The language with no file shows as the system's, which is English here.
      expect((await picker.inputValue()) === "system", `the picker shows "${await picker.inputValue()}"`);
      // Choosing another one reloads the window in it, with its words.
      const code = others[0];
      const words = JSON.parse(readFileSync(new URL(`../../../../src/i18n/locales/${code}.json`, import.meta.url), "utf8"));
      await picker.selectOption(code);
      await page.waitForFunction((code) => document.documentElement.lang === code, code, { timeout: 15_000 });
      await page.waitForSelector(".commit-row", { timeout: 15_000 });
      await page.locator(".menu-bar-item", { hasText: words["common.repository"] }).waitFor({ timeout: 5000 });
      // And Same as the system puts English back.
      await general();
      expect((await picker.inputValue()) === code, `the picker shows "${await picker.inputValue()}"`);
      await picker.selectOption("system");
      await page.waitForFunction(() => document.documentElement.lang === "en", null, { timeout: 15_000 });
      await page.waitForSelector(".commit-row", { timeout: 15_000 });
      await page.locator(".menu-bar-item", { hasText: "Repository" }).waitFor({ timeout: 5000 });
    }
    await page.evaluate(() => localStorage.removeItem("forgegit.language"));
  });
}
