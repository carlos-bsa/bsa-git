// The smoke test: Your changes: staging files, folders and lines, discarding, and fixing up a commit.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export default async function ({ page, demos, folder, step, accessible, expect, dismissToast, row, openNotebook }) {
  // The editor kit as the history steps leave it, updated: the demo has it a version behind,
  // as after a pull, which no discard puts right.
  execFileSync("git", ["-C", demos.notebook, "submodule", "update", "--quiet"]);
  await openNotebook();

  await step("shows your changes, and follows a file you stage", async () => {
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    await page.locator(".details .file", { hasText: "README.md" }).click();
    const view = page.locator(".diff-view");
    await view.locator(".diff-row.added", { hasText: "Onboarding" }).first().waitFor({ timeout: 10_000 });
    await view.locator(".diff-source", { hasText: "Not staged" }).waitFor({ timeout: 5000 });
    await accessible("your changes");
    // Step to another file and back with [ and ].
    const [at, of] = (await view.locator(".diff-count").innerText()).split(" of ").map(Number);
    await page.keyboard.press(at < of ? "]" : "[");
    await view.locator(".diff-name", { hasText: "README.md" }).waitFor({ state: "detached", timeout: 5000 });
    await page.keyboard.press(at < of ? "[" : "]");
    await view.locator(".diff-name", { hasText: "README.md" }).waitFor({ timeout: 5000 });
    await page.locator(".details .file", { hasText: "README.md" }).hover();
    await page.getByRole("button", { name: "Stage README.md", exact: true }).click();
    await view.locator(".diff-source", { hasText: "Staged" }).waitFor({ timeout: 10_000 });
    // The row moved to Staged, under the pointer or not: the pointer moves away and onto it
    // until its button shows, as WebKit only looks at what's under the pointer when it moves.
    const unstage = page.getByRole("button", { name: "Unstage README.md", exact: true });
    for (let tries = 0; tries < 5 && !(await unstage.isVisible()); tries++) {
      await page.mouse.move(0, 0);
      await page.locator(".details .file.shown", { hasText: "README.md" }).hover();
      await page.waitForTimeout(200);
    }
    await unstage.click();
    await view.locator(".diff-source", { hasText: "Not staged" }).waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("shows your changes in a tree, and stages and unstages a folder", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" });
    const staged = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean).sort().join(", ");
    const before = staged();
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    const panel = page.locator("aside.details[aria-label='Uncommitted changes']");
    await panel.getByRole("button", { name: "Tree", exact: true }).click();
    // The new file's folders, with nothing else in them, are one row in Unstaged.
    const unstaged = panel.locator("section.files").nth(1);
    const folder = unstaged.locator(".file-folder", { has: page.locator(".file-folder-toggle[title='src/ui/onboarding']") });
    await folder.waitFor({ timeout: 5000 });
    await accessible("your changes as a tree");
    await folder.hover();
    await panel.getByRole("button", { name: "Stage folder src/ui/onboarding", exact: true }).click();
    await folder.waitFor({ state: "detached", timeout: 10_000 });
    expect(staged() === "src/ui/onboarding/tour.tsx, src/ui/onboarding/welcome.tsx", `staged ${staged()}`);
    // Both files are in the folder in Staged now, and its button unstages them both.
    const stagedFolder = panel.locator("section.files").first().locator(".file-folder", { has: page.locator(".file-folder-toggle[title='src/ui/onboarding']") });
    await stagedFolder.hover();
    await panel.getByRole("button", { name: "Unstage folder src/ui/onboarding", exact: true }).click();
    await stagedFolder.waitFor({ state: "detached", timeout: 10_000 });
    expect(staged() === "", `still staged: ${staged()}`);
    // Back as it was, and to the list, which the steps after expect (the choice is remembered).
    git("add", "src/ui/onboarding/welcome.tsx");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await panel.getByRole("button", { name: "List", exact: true }).click();
    await panel.locator(".file-folder").first().waitFor({ state: "detached", timeout: 5000 });
    expect(staged() === before, `staged ${staged()}, not ${before}`);
  });

  await step("lists each file in a new folder, to stage one of them", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" });
    const staged = () => git("diff", "--cached", "--name-only").trim().split("\n").filter(Boolean).sort().join(", ");
    const before = staged();
    const panel = page.locator("aside.details[aria-label='Uncommitted changes']");
    const unstaged = panel.locator("section.files").nth(1);
    const cover = unstaged.locator(".file", { hasText: "cover.txt" });
    // A folder git tracks nothing in yet, with a folder of its own: each file is listed.
    const sketches = join(demos.notebook, "sketches");
    mkdirSync(join(sketches, "old"), { recursive: true });
    writeFileSync(join(sketches, "cover.txt"), "The cover, roughly.\n");
    writeFileSync(join(sketches, "old", "draft.txt"), "An older draft.\n");
    try {
      await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
      // The files are read again when the window gets the focus, at most every 2 seconds.
      for (let tries = 0; tries < 20 && !(await cover.isVisible()); tries++) {
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
        await page.waitForTimeout(500);
      }
      await cover.waitFor({ timeout: 5000 });
      await unstaged.locator(".file", { hasText: "draft.txt" }).waitFor({ timeout: 5000 });
      expect((await unstaged.locator(".file", { hasText: /^sketches\/$/ }).count()) === 0, "the new folder is still one row");
      // Its changes show, like any new file's.
      await cover.click();
      await page.locator(".diff-view .diff-row.added", { hasText: "The cover, roughly." }).first().waitFor({ timeout: 10_000 });
      await page.keyboard.press("Escape");
      await cover.hover();
      await panel.getByRole("button", { name: "Stage sketches/cover.txt", exact: true }).click();
      await cover.waitFor({ state: "detached", timeout: 10_000 });
      expect(staged() === [before, "sketches/cover.txt"].filter(Boolean).join(", ").split(", ").sort().join(", "), `staged ${staged()}`);
      expect((await unstaged.locator(".file", { hasText: "draft.txt" }).count()) === 1, "the other file isn't left in Unstaged");
    } finally {
      // As it was, for the steps after.
      git("reset", "--quiet", "--", "sketches");
      rmSync(sketches, { recursive: true, force: true });
    }
    const draft = panel.locator(".file", { hasText: "draft.txt" });
    for (let tries = 0; tries < 20 && (await draft.count()) > 0; tries++) {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForTimeout(500);
    }
    await draft.waitFor({ state: "detached", timeout: 5000 });
  });

  await step("stages two chosen lines, then discards a hunk and puts it back", async () => {
    const store = join(demos.notebook, "src", "store.ts");
    const before = readFileSync(store, "utf8");
    writeFileSync(store, `${before.replace("const VERSION = 2;", "const VERSION = 3;")}\n// Old notes are compacted once a week.\n`);
    // Read the files again (F5): the window getting the focus would too, unless it was just
    // reloaded, as the step before has.
    await page.keyboard.press("F5");
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    await page.locator(".details .file", { hasText: "store.ts" }).first().click();
    const view = page.locator(".diff-view");
    await view.locator(".diff-row.added", { hasText: "VERSION = 3" }).waitFor({ timeout: 10_000 });
    await view.locator(".diff-row.removed", { hasText: "VERSION = 2" }).locator(".diff-number").first().click();
    await view.locator(".diff-row.added", { hasText: "VERSION = 3" }).locator(".diff-number").nth(1).click({ modifiers: ["Shift"] });
    await view.locator(".line-bar").getByRole("button", { name: "Stage 2 lines" }).click();
    await page.locator(".toast", { hasText: "Staged 2 lines of src/store.ts" }).waitFor({ timeout: 10_000 });
    const staged = execFileSync("git", ["-C", demos.notebook, "show", ":src/store.ts"], { encoding: "utf8" });
    expect(staged.includes("const VERSION = 3;") && !staged.includes("compacted"), "staged more than the two lines");
    await dismissToast();
    // Throw away the new comment at the end, and put it back.
    const hunk = view.locator(".diff-hunk", { hasText: "compacted" });
    await hunk.getByRole("button", { name: "Discard" }).click();
    await page.locator(".toast", { hasText: "Discarded" }).waitFor({ timeout: 10_000 });
    expect(!readFileSync(store, "utf8").includes("compacted"), "the lines weren't discarded");
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await page.locator(".toast", { hasText: "Put the discarded lines back" }).waitFor({ timeout: 10_000 });
    expect(readFileSync(store, "utf8").includes("compacted"), "the lines didn't come back");
    await dismissToast();
    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
    // Back as it was, for the steps after this one.
    execFileSync("git", ["-C", demos.notebook, "reset", "-q", "--", "src/store.ts"]);
    writeFileSync(store, before);
  });

  await step("keeps chosen lines while your changes are read again, and lets go of ones that changed", async () => {
    const store = join(demos.notebook, "src", "store.ts");
    const before = readFileSync(store, "utf8");
    const changed = before.replace("const VERSION = 2;", "const VERSION = 3;");
    writeFileSync(store, `${changed}\n// Old notes are compacted once a week.\n`);
    await page.keyboard.press("F5");
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    await page.locator(".details .file", { hasText: "store.ts" }).first().click();
    const view = page.locator(".diff-view");
    const bar = view.locator(".line-bar");
    const version = view.locator(".diff-row.added", { hasText: "VERSION = 3" });
    const comment = view.locator(".diff-row.added", { hasText: "Old notes are compacted" });
    await version.waitFor({ timeout: 10_000 });
    /** Whether a line is chosen, and the bar's count, after the changes have been read again. */
    const chosen = async (row) => (await row.getAttribute("aria-selected")) === "true";
    const barSays = async () => ((await bar.count()) ? (await bar.locator("span").first().innerText()).trim() : "nothing chosen");
    /** `how` makes the app read the file's changes again: wait for that, and for them to show. */
    const readAgain = async (how) => {
      const read = page.waitForResponse((response) => response.url().endsWith("/__preview/invoke") && Boolean(response.request().postData()?.includes('"command":"file_diff"')), {
        timeout: 10_000,
      });
      await how();
      await read;
      await page.waitForTimeout(300);
    };
    // Coming back to the window reads them again, at most every 2 seconds. On Windows, a click
    // in the window can count as coming back to it (#442).
    const focus = () =>
      readAgain(async () => {
        await page.waitForTimeout(2100);
        await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      });
    // A file saved in an editor: the app is told the repository changed.
    const saved = () => readAgain(() => page.evaluate((path) => window.__PREVIEW__.emit("repo-changed", path), demos.notebook));

    await version.locator(".diff-number").nth(1).click();
    expect(await chosen(version), "the line wasn't chosen");
    expect((await barSays()) === "1 line chosen", `the bar says ${await barSays()}`);
    await focus();
    expect(await chosen(version), "coming back to the window let go of the chosen line");
    expect((await barSays()) === "1 line chosen", `after coming back to the window, the bar says ${await barSays()}`);
    await saved();
    expect(await chosen(version), "a file saved elsewhere let go of the chosen line");
    expect((await barSays()) === "1 line chosen", `after a file was saved, the bar says ${await barSays()}`);
    // Side by side too, and back in one column.
    const sideBySide = view.getByRole("button", { name: "Side by side", exact: true });
    await sideBySide.click();
    const half = view.locator(".diff-half.added.chosen", { hasText: "VERSION = 3" });
    await half.waitFor({ timeout: 5000 });
    await focus();
    expect((await half.count()) === 1, "side by side, coming back to the window let go of the chosen line");
    await sideBySide.click();
    await version.waitFor({ timeout: 5000 });
    expect(await chosen(version) && (await barSays()) === "1 line chosen", "back in one column, the line wasn't chosen");

    // Another file's changes start with none chosen, and so do these, coming back to them.
    const [at, of] = (await view.locator(".diff-count").innerText()).split(" of ").map(Number);
    await page.keyboard.press(at < of ? "]" : "[");
    await view.locator(".diff-name", { hasText: "store.ts" }).waitFor({ state: "detached", timeout: 5000 });
    expect((await bar.count()) === 0, "lines are chosen in another file's changes");
    await page.keyboard.press(at < of ? "[" : "]");
    await version.waitFor({ timeout: 5000 });
    expect((await bar.count()) === 0 && !(await chosen(version)), "the line was still chosen, back in its file");

    // A chosen line edited elsewhere is let go; one in a part that didn't change stays chosen.
    await version.locator(".diff-number").nth(1).click();
    await comment.locator(".diff-number").nth(1).click();
    expect((await barSays()) === "2 lines chosen", `with two lines chosen, the bar says ${await barSays()}`);
    await focus();
    expect((await barSays()) === "2 lines chosen", `after coming back with two chosen, the bar says ${await barSays()}`);
    writeFileSync(store, `${changed}\n// Old notes are compacted once a day.\n`);
    await saved();
    const edited = view.locator(".diff-row.added", { hasText: "compacted once a day" });
    await edited.waitFor({ timeout: 5000 });
    expect(await chosen(version), "the line that didn't change was let go too");
    expect(!(await chosen(edited)), "the edited line is still chosen");
    expect((await barSays()) === "1 line chosen", `after the edit, the bar says ${await barSays()}`);

    // Only the line still chosen is staged, and then none are chosen.
    await bar.getByRole("button", { name: "Stage 1 line" }).click();
    await page.locator(".toast", { hasText: "Staged 1 line of src/store.ts" }).waitFor({ timeout: 10_000 });
    const staged = execFileSync("git", ["-C", demos.notebook, "show", ":src/store.ts"], { encoding: "utf8" });
    expect(staged.includes("const VERSION = 3;") && !staged.includes("compacted"), "staged more or less than the chosen line");
    await bar.waitFor({ state: "detached", timeout: 5000 });
    await dismissToast();

    await page.keyboard.press("Escape");
    await view.waitFor({ state: "detached", timeout: 5000 });
    // Back as it was, for the steps after this one.
    execFileSync("git", ["-C", demos.notebook, "reset", "-q", "--", "src/store.ts"]);
    writeFileSync(store, before);
  });

  await step("discards all changes, new files too, showing it's working, and puts them back", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" });
    const status = () => git("status", "--porcelain", "--untracked-files=all");
    const sketches = join(demos.notebook, "sketches");
    mkdirSync(sketches, { recursive: true });
    writeFileSync(join(sketches, "idea.md"), "A note that isn't committed yet.\n");
    const before = status();
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    // The new folder's file is listed. The files are read again when the window gets the
    // focus, at most every 2 seconds.
    const listed = page.locator(".details .file", { hasText: "idea.md" }).first();
    for (let tries = 0; tries < 20 && !(await listed.isVisible()); tries++) {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForTimeout(500);
    }
    await listed.waitFor({ timeout: 5000 });
    await page.getByRole("button", { name: "Discard all changes" }).click();
    const dialog = page.locator(".dialog", { hasText: "Discard all uncommitted changes?" });
    // The new folder's file, counted as a file (a folder of more than 1,000 would be counted
    // as a folder, "with everything in it"), and the demo's own new file.
    await dialog.locator("li", { hasText: "2 new files will be deleted" }).waitFor({ timeout: 5000 });
    // git says nothing while it puts thousands of files away. Held back here for a moment, as
    // a big discard is, it shows it's working, with how many files go, and no Cancel: stopped
    // halfway, some of the files would be gone and some not.
    const slowly = async (route) => {
      if (route.request().postData()?.includes('"discardAll"')) await new Promise((done) => setTimeout(done, 1500));
      // Already let through if the step stopped holding requests back while this one waited.
      await route.continue().catch(() => {});
    };
    await page.route("**/__preview/invoke", slowly);
    try {
      await dialog.getByRole("button", { name: "Discard changes" }).click();
      const strip = page.locator(".progress-strip");
      await strip.waitFor({ timeout: 5000 });
      const said = (await strip.innerText()).replace(/\s+/g, " ");
      expect(/Discarding \d+ files…/.test(said), `the progress said "${said}"`);
      expect((await strip.getByRole("button", { name: "Cancel" }).count()) === 0, "a discard can be cancelled halfway");
      await page.locator(".toast", { hasText: "Discarded all uncommitted changes" }).waitFor({ timeout: 10_000 });
    } finally {
      await page.unroute("**/__preview/invoke", slowly);
    }
    expect(!existsSync(sketches), "the new file wasn't deleted");
    expect(status() === "", "changes were left");
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    await page.locator(".toast", { hasText: "Put the discarded changes back" }).waitFor({ timeout: 10_000 });
    expect(status() === before, "the changes didn't all come back as they were");
    rmSync(sketches, { recursive: true, force: true });
    await dismissToast();
  });

  await step("fixes up an earlier commit with the staged changes, and undoes it", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const head = git("rev-parse", "HEAD");
    const staged = git("diff", "--cached", "--name-only");
    expect(staged !== "", "nothing staged in the demo");
    await row("Fix the note counter in the sidebar").click({ button: "right" });
    await page.locator(".menu-item", { hasText: "Fix up this commit with the staged changes" }).click();
    // main is protected: rewriting it is confirmed first.
    const dialog = page.getByRole("alertdialog");
    await dialog.getByRole("textbox").fill("main", { timeout: 5000 });
    await dialog.getByRole("button", { name: "Fix it up" }).click();
    await page.locator(".toast", { hasText: "with your staged changes" }).waitFor({ timeout: 15_000 });
    expect(git("log", "-3", "--format=%s") === "Prepare the 0.3 release notes\nUse the editor kit's faster rendering\nFix the note counter in the sidebar", "the commits changed");
    expect(git("diff", "--cached", "--name-only") === "", "the staged changes weren't folded in");
    expect(git("show", "--name-only", "--format=", "HEAD~2").split("\n").includes(staged.split("\n")[0]), "the fix went into the wrong commit");
    await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
    for (let tries = 0; git("rev-parse", "HEAD") !== head && tries < 50; tries++) await page.waitForTimeout(100);
    expect(git("rev-parse", "HEAD") === head, "undo didn't put the branch back");
    expect(git("diff", "--cached", "--name-only") === staged, "undo didn't stage the changes again");
    await dismissToast();
  });

  await step("commits to a new branch from the Commit button's menu, as main is protected", async () => {
    const git = (...args) => execFileSync("git", ["-C", demos.notebook, ...args], { encoding: "utf8" }).trim();
    const main = git("rev-parse", "main");
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    const button = page.locator(".commit-box .commit-button");
    // The button says where the commit goes, and main being protected suggests a new branch.
    await button.locator(".commit-branch", { hasText: "main" }).waitFor({ timeout: 10_000 });
    // Its words and the branch read as one sentence, with the spaces between them.
    const words = (await button.innerText()).trim();
    expect(/^Commit (\d+ files? )?to main$/.test(words), `the button says "${words}"`);
    await page.locator(".commit-protected", { hasText: "main is protected" }).waitFor({ timeout: 5000 });
    await page.getByPlaceholder("Commit summary").fill("Welcome tour for new notebooks");
    await page.getByRole("button", { name: "Where to commit" }).click();
    await page.locator(".menu-item", { hasText: "Commit to a new branch…" }).click();
    // Named from the summary, and the button follows the name.
    const name = page.getByRole("textbox", { name: "New branch's name" });
    expect((await name.inputValue()) === "welcome-tour-for-new-notebooks", `named ${await name.inputValue()}`);
    await button.locator(".commit-branch", { hasText: "welcome-tour-for-new-notebooks" }).waitFor({ timeout: 5000 });
    expect((await page.locator(".commit-protected").count()) === 0, "the protected note stayed with a new branch chosen");
    // A name too long for the button loses its folders first.
    await name.fill("feature/onboarding/welcome-tour-for-new-notebooks");
    await button.locator(".commit-branch-folder", { hasText: "…/" }).waitFor({ timeout: 5000 });
    expect((await button.getAttribute("title")).includes("feature/onboarding/welcome-tour-for-new-notebooks"), "the whole name isn't in the tooltip");
    await name.fill("welcome-tour");
    await accessible("committing to a new branch");
    await button.click();
    await row("Welcome tour for new notebooks").waitFor({ timeout: 15_000 });
    expect(git("branch", "--show-current") === "welcome-tour", `on ${git("branch", "--show-current")}`);
    expect(git("log", "-1", "--format=%s") === "Welcome tour for new notebooks", "the commit isn't on the new branch");
    expect(git("rev-parse", "main") === main, "main moved");
    await button.locator(".commit-branch", { hasText: "welcome-tour" }).waitFor({ timeout: 5000 });
    await dismissToast();
  });
}
