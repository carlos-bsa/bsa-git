// The README's moving pictures (see clips.mjs): `npm run preview:clips -- readme` records them
// into docs/images/clips/. Each is a close-up of one feature, already open when the recording
// starts, shown as a window on a backdrop as the website shows the app. The pointer moves
// quickly and eases in, so the recordings spend their time on what happens, not on getting
// there. The demos are shared by the scenes, in this order: the ones that change a repository
// put it back, or come after the last scene that uses it.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { demoForks, STUDIO_PULL_REQUEST_CONVERSATIONS, STUDIO_PULL_REQUEST_DETAILS, STUDIO_PULL_REQUESTS } from "../demo.mjs";

/** The website's lane colours, one for each recording's glow. */
const LANE = { blue: "#1fb5ff", pink: "#ff4f9a", amber: "#ffad1f", green: "#2fd38a", purple: "#8f6bff" };

/** The README's big recordings, one across the page, and the smaller ones, two to a row. */
const BIG = { width: 1400, height: 860 };
const SMALL = { width: 960, height: 600 };
const big = (glow, more = {}) => ({ frame: { ...BIG, glow }, width: BIG.width, ...more });
const small = (glow, more = {}) => ({ frame: { ...SMALL, glow }, width: SMALL.width, ...more });

/** A window a little smaller than usual, so a close-up of it shows everything bigger. */
const WINDOW = { width: 1120, height: 700, storage: { "forgegit.sidebar.open": false } };

/** Where the pointer waits: off what's recorded, in the window's bottom right corner. */
const CORNER = { x: WINDOW.width - 1, y: WINDOW.height - 1 };

/** The middle of `target` (a locator, or { x, y }). */
async function middle(target) {
  if ("x" in target && !("boundingBox" in target)) return { ...target };
  const box = await target.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Moves the pointer to `target` in about `ms`, easing in and out, as someone who knows where they're going would. */
async function glide(page, target, { ms = 320, dx = 0, dy = 0 } = {}) {
  const end = await middle(target);
  end.x += dx;
  end.y += dy;
  const from = page.pointerAt;
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const eased = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    await page.mouse.move(from.x + (end.x - from.x) * eased, from.y + (end.y - from.y) * eased);
    await page.waitForTimeout(ms / steps);
  }
  page.pointerAt = end;
}

/** Glides to `target` and clicks it, then waits `ms` for what it does to show. */
async function tap(page, target, ms = 0, options = {}) {
  await glide(page, target, options);
  await page.waitForTimeout(80);
  await page.mouse.click(page.pointerAt.x, page.pointerAt.y, { button: options.button ?? "left" });
  if (ms) await page.waitForTimeout(ms);
}

/** Drags from where the pointer is to `target`, in about `ms`. */
async function drag(page, target, ms = 500) {
  await page.mouse.down();
  await page.waitForTimeout(80);
  await glide(page, target, { ms });
  await page.waitForTimeout(150);
  await page.mouse.up();
}

/** Types `text` briskly. */
const type = (page, text) => page.keyboard.type(text, { delay: 35 });

/** Parks the pointer in the corner, out of the recording. */
async function park(page) {
  page.pointerAt = { ...CORNER };
  await page.mouse.move(CORNER.x, CORNER.y);
}

/** The part of the window `locator` covers, `pad` pixels bigger all round, kept inside the window. */
async function around(page, locator, pad = 0, { maxHeight = Infinity } = {}) {
  const box = await locator.boundingBox();
  const x = Math.max(0, Math.floor(box.x - pad));
  const y = Math.max(0, Math.floor(box.y - pad));
  const width = Math.min(WINDOW.width - x, Math.ceil(box.width + 2 * pad));
  const height = Math.min(WINDOW.height - y, Math.ceil(Math.min(box.height + 2 * pad, maxHeight)));
  return { x, y, width, height };
}

/** Opens a menu in the window's own menu bar and chooses `item` (in its `submenu`, if given). */
async function menu(page, name, item, submenu) {
  await page.locator(".menu-bar-item", { hasText: name }).dispatchEvent("mousedown", { button: 0 });
  if (submenu) await page.locator(".menu-item", { hasText: submenu }).hover();
  await page.locator(".menu-item", { hasText: item }).last().click();
}

/** Closes the details panel, for the room. */
const closeDetails = (page) => page.getByRole("button", { name: "Close details" }).click({ timeout: 2000 }).catch(() => {});

/** A row of the commit list, by its summary. */
const row = (page, summary) => page.locator(".commit-row", { hasText: summary }).first();

/** Someone on the team, as git's environment, so whoever records never shows. */
const as = (name, email) => ({ ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email });
const MAYA = as("Maya Chen", "maya@example.com");
const ROSA = as("Rosa Bell", "rosa@example.com");
const PRIYA = as("Priya Nair", "priya@example.com");

/** git in a demo repository. */
const git = (repo, args, env = MAYA) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env }).trim();

/** A teammate's commit pushed to `to` on the repository's remote, from a clone of it. */
function teammate(repo, env, message, files, to = "main") {
  const clone = join(repo, "..", `clone-${Date.now()}`);
  execFileSync("git", ["clone", "-q", git(repo, ["remote", "get-url", "origin"]), clone], { env });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(clone, file)), { recursive: true });
    writeFileSync(join(clone, file), text);
  }
  git(clone, ["add", "-A"], env);
  git(clone, ["commit", "-q", "-m", message], env);
  git(clone, ["push", "-q", "--no-verify", "origin", `HEAD:${to}`], env);
}

/** The studio's pull requests, as GitHub has them (or Codeberg, with `forge`). */
function requests(forge) {
  const codeberg = (url) => url?.replace("https://github.com/example/feast/pull/", "https://codeberg.org/example/feast/pulls/").replace("https://github.com/", "https://codeberg.org/");
  const move = (request) => {
    if (!forge) return request;
    const checks = Array.isArray(request.checks) ? request.checks.map((check) => ({ ...check, url: codeberg(check.url) })) : request.checks;
    return { ...request, forge, url: codeberg(request.url), checks };
  };
  return {
    pullRequests: STUDIO_PULL_REQUESTS.map(move),
    pullRequestDetails: Object.fromEntries(Object.entries(STUDIO_PULL_REQUEST_DETAILS).map(([number, request]) => [number, move(request)])),
    conversations: structuredClone(STUDIO_PULL_REQUEST_CONVERSATIONS),
  };
}

export default {
  /**
   * The graph: feature/export's label dragged onto main's, merged from the menu that opens,
   * and the merge undone from its message.
   */
  async graph({ open, demos, record }) {
    // Without the demo's uncommitted changes, which the merge would ask to stash first.
    git(demos.notebook, ["stash", "push", "-q", "--include-untracked", "--message", "Sidebar tweaks for later"]);
    const page = await open(demos.notebook, WINDOW);
    await page.emulateMedia({ reducedMotion: "reduce" });
    // feature/export's commit chosen first, so the details don't change when its label is picked up.
    await row(page, "Export a whole notebook as a zip").click();
    await page.waitForTimeout(600);
    const toolbar = await page.locator(".toolbar").boundingBox();
    const top = Math.round(toolbar.y + toolbar.height);
    // Down to the status bar, which isn't what this is about.
    const status = await page.locator(".status-bar").boundingBox();
    const region = { x: 0, y: top, width: WINDOW.width, height: Math.floor(status.y) - top };
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(500);
        await glide(page, page.locator('.commit-row .ref-pill[data-drop-branch="feature/export"]').first(), { ms: 420 });
        await drag(page, page.locator('.commit-row .ref-pill[data-drop-branch="main"]').first(), 650);
        await page.waitForTimeout(500);
        await tap(page, page.locator(".menu-item", { hasText: /^Merge feature\/export into main/ }).first());
        // Off the rows on the way, where a commit's preview would pop up.
        await glide(page, { x: WINDOW.width - 40, y: page.pointerAt.y }, { ms: 250 });
        await page.locator(".toast", { hasText: "Merged" }).waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1300);
        await tap(page, page.locator(".toast").getByRole("button", { name: "Undo" }));
        await page.locator(".toast", { hasText: "Reset main" }).waitFor({ timeout: 15_000 });
        await page.waitForTimeout(1300);
        await glide(page, CORNER, { ms: 300 });
      },
      big(LANE.blue, { fadeBack: true }),
    );
    await page.close();
    git(demos.notebook, ["stash", "pop", "-q"]);
  },

  /** A Photoshop texture's changes: swiped across, faded over, and its changed pixels lit up. */
  async art({ open, demos, record }) {
    const page = await open(demos.studio, WINDOW);
    await row(page, "Sign: paint a mug of ale next to the mark").click();
    await page.locator(".details .file", { hasText: "TavernSign.psd" }).click();
    const modes = page.locator(".diff-image-modes");
    await modes.waitFor({ timeout: 15_000 });
    await modes.getByRole("button", { name: "Swipe" }).click();
    await page.waitForTimeout(800);
    const region = await around(page, page.locator(".diff-view"));
    const picture = await page.locator(".diff-view img").last().boundingBox();
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(400);
        const y = picture.y + picture.height / 2;
        await glide(page, { x: picture.x + picture.width * 0.5, y }, { ms: 380 });
        await drag(page, { x: picture.x + picture.width * 0.15, y }, 450);
        await drag(page, { x: picture.x + picture.width * 0.85, y }, 700);
        await page.waitForTimeout(300);
        await tap(page, modes.getByRole("button", { name: "Onion skin" }), 400);
        const slider = page.locator(".diff-view input[type=range]").first();
        if (await slider.count()) {
          const range = await slider.boundingBox();
          const sy = range.y + range.height / 2;
          await glide(page, { x: range.x + range.width / 2, y: sy });
          await drag(page, { x: range.x + 4, y: sy }, 350);
          await drag(page, { x: range.x + range.width - 4, y: sy }, 550);
        }
        await tap(page, modes.getByRole("button", { name: "Changed pixels" }), 1600);
        await tap(page, modes.getByRole("button", { name: "Swipe" }), 300);
        await glide(page, CORNER, { ms: 300 });
      },
      big(LANE.pink),
    );
    await page.close();
  },

  /** A 3D model before and after, turned in both views at once. */
  async models({ open, demos, record }) {
    const page = await open(demos.studio, WINDOW);
    await row(page, "A slower door with a longer creak").click();
    await page.locator(".details .file", { hasText: "Stool.glb" }).click();
    await page.locator(".diff-model-facts").waitFor({ timeout: 20_000 });
    await page.waitForTimeout(1200);
    const region = await around(page, page.locator(".diff-model"));
    const canvas = await page.locator(".diff-model-canvas").first().boundingBox();
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(300);
        const mid = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
        await glide(page, mid, { ms: 350 });
        await drag(page, { x: mid.x + canvas.width * 0.4, y: mid.y - 25 }, 900);
        await drag(page, { x: mid.x - canvas.width * 0.15, y: mid.y + 15 }, 900);
        await page.waitForTimeout(500);
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.purple, { fadeBack: true }),
    );
    await page.close();
  },

  /** A pull request's checks: each one in the spotlight, its wave lit, as its row is pointed at. */
  async checks({ open, demos, record }) {
    const page = await open(demos.studio, { ...WINDOW, fakes: requests() });
    await closeDetails(page);
    await page.locator(".sidebar-item", { hasText: "Make the door creak" }).first().click({ timeout: 3000 }).catch(async () => {
      await page.locator(".pr-badge", { hasText: "#14" }).first().click();
    });
    const card = page.locator(".request-status");
    await card.locator(".tributaries").waitFor({ timeout: 10_000 });
    await card.evaluate((status) => status.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(2500);
    const region = await around(page, card, 8, { maxHeight: 470 });
    await park(page);
    const rows = card.locator(".request-check");
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(300);
        for (const n of [1, 0, 3, 4]) {
          if ((await rows.count()) <= n) continue;
          await glide(page, rows.nth(n), { ms: 260, dx: -60 });
          await page.waitForTimeout(800);
        }
        await glide(page, CORNER, { ms: 300 });
        await page.waitForTimeout(400);
      },
      small(LANE.pink),
    );
    await page.close();
  },

  /** A pull request on Codeberg: its reviews and checks, and merged with Codeberg's own merge. */
  async requests({ open, demos, record }) {
    const page = await open(demos.studio, { ...WINDOW, fakes: requests("forgejo") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await closeDetails(page);
    await page.locator(".commit-list .pr-badge", { hasText: "#12" }).first().click();
    const view = page.locator(".request-view");
    await view.locator(".request-checks-head .site-chip", { hasText: "Codeberg" }).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(800);
    const toolbar = await page.locator(".toolbar").boundingBox();
    const top = Math.round(toolbar.y + toolbar.height);
    const region = { x: 0, y: top, width: WINDOW.width, height: WINDOW.height - top };
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(500);
        await glide(page, view.locator(".request-checks-head .site-chip"), { ms: 380 });
        await page.waitForTimeout(700);
        await tap(page, view.locator(".request-status button", { hasText: "Merge…" }), 700);
        const dialog = page.locator(".dialog", { hasText: "Merge pull request #12?" });
        await tap(page, dialog.locator("button.primary-button"));
        await page.locator(".toast", { hasText: "Merged #12" }).waitFor({ timeout: 5000 });
        await page.waitForTimeout(1500);
        await glide(page, CORNER, { ms: 300 });
      },
      big(LANE.purple, { fadeBack: true }),
    );
    await page.close();
  },

  /** Team activity, over the last week and then the last month. */
  async team({ open, demos, record }) {
    const page = await open(demos.studio, WINDOW);
    await closeDetails(page);
    await menu(page, "View", "Team Activity");
    const view = page.locator(".team-view");
    await view.locator(".team-person-card").first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(1200);
    const region = await around(page, view, 0, { maxHeight: 560 });
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(500);
        await tap(page, view.getByRole("button", { name: "30 days" }).first(), 1800);
        await tap(page, view.getByRole("button", { name: "7 days" }).first(), 1300);
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.blue),
    );
    await page.close();
  },

  /** What makes the studio big: its biggest files in all of the history, each named where it's pointed at. */
  async "what-makes-it-big"({ open, demos, record }) {
    const page = await open(demos.studio, WINDOW);
    await menu(page, "Repository", "What Makes It Big", "Tools");
    const map = page.locator(".big-window .big");
    await map.waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1000);
    const region = await around(page, page.locator(".big-window"), 0);
    const box = await map.boundingBox();
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(300);
        for (const [x, y] of [[0.3, 0.35], [0.55, 0.3], [0.62, 0.7], [0.88, 0.4]]) {
          await glide(page, { x: box.x + box.width * x, y: box.y + box.height * y }, { ms: 280 });
          await page.waitForTimeout(800);
        }
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.amber),
    );
    await page.close();
  },

  /** Local history: the snapshots of the studio's uncommitted work, an hour apart. */
  async "local-history"({ open, demos, record }) {
    const folder = demos.studio;
    const page = await open(folder, WINDOW);
    const keep = async (minutesAgo) => {
      const taken = await page.evaluate((path) => window.__TAURI_INTERNALS__.invoke("take_snapshot", { path, maxBytes: 50_000_000, keepDays: 7 }), folder);
      const time = Date.now() - minutesAgo * 60_000;
      git(folder, ["update-ref", `refs/forgegit/snapshots/${time}`, taken.id]);
      git(folder, ["update-ref", "-d", taken.reference]);
    };
    const ini = join(folder, "Config", "DefaultGame.ini");
    const before = readFileSync(ini, "utf8");
    writeFileSync(ini, "[/Script/Feast]\nFireplace=Stone\n");
    await keep(70);
    writeFileSync(ini, "[/Script/Feast]\nFireplace=Brick\n");
    await keep(40);
    writeFileSync(ini, before);
    await keep(10);
    await menu(page, "Repository", "Local History");
    const dialog = page.locator(".local-history-dialog");
    await dialog.locator(".history-time").nth(2).waitFor({ timeout: 10_000 });
    await page.waitForTimeout(600);
    const region = await around(page, dialog, 10);
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(400);
        for (const n of [1, 2, 0]) await tap(page, dialog.locator(".history-time").nth(n), 1000);
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.purple),
    );
    await page.close();
  },

  /** Shelves: your changes shelved with a note, beside a teammate's shelf, opened to its files. */
  async shelves({ open, demos, record }) {
    const folder = demos.studio;
    const clone = join(folder, "..", `clone-shelf-${Date.now()}`);
    execFileSync("git", ["clone", "-q", git(folder, ["remote", "get-url", "origin"]), clone], { env: ROSA });
    writeFileSync(join(clone, "Config", "DefaultGame.ini"), "[/Script/Feast]\nSignStyle=Dark\n");
    git(clone, ["commit", "-q", "-am", "Tavern sign, darker wood: for Maya to look at\n\nShelved-From: art/tavern-sign"], ROSA);
    git(clone, ["push", "-q", "--no-verify", "origin", `HEAD:refs/forgegit/shelves/rosa-bell-${Date.now()}`], ROSA);
    const page = await open(folder, WINDOW);
    await menu(page, "Repository", "Shelves");
    const dialog = page.locator(".shelves-dialog");
    await dialog.locator(".shelf", { hasText: "Tavern sign" }).waitFor({ timeout: 20_000 });
    await page.waitForTimeout(600);
    const region = await around(page, dialog, 10);
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(300);
        await tap(page, dialog.getByLabel("What the shelf is for"), 100);
        await type(page, "Barber's new outfit, for the art review");
        await page.waitForTimeout(400);
        await tap(page, dialog.locator(".shelf", { hasText: "Tavern sign" }).locator(".shelf-files-toggle"), 1600);
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.green, { fadeBack: true }),
    );
    await page.close();
  },

  /** Your forks on GitHub: one opened to its original's new commits, and synced. */
  async forks({ open, demos, record }) {
    const page = await open(demos.notebook, {
      ...WINDOW,
      fakes: { github: { account: { login: "maya-chen", name: "Maya Chen" }, forks: demoForks() } },
      storage: { ...WINDOW.storage, "forgegit.forks.shown": true, "forgegit.forks.auto": ["maya-chen/tavern-assets"], "forgegit.forks.run": { time: Date.now(), results: [] } },
    });
    const button = page.locator(".toolbar").getByRole("button", { name: "Your forks", exact: true });
    await button.waitFor({ timeout: 15_000 });
    await button.click();
    const view = page.locator(".forks-view");
    const fonts = view.getByRole("listitem", { name: "maya-chen/pixel-fonts" });
    await fonts.locator(".forks-bars").waitFor({ timeout: 10_000 });
    await page.waitForTimeout(900);
    const region = await around(page, view, 0, { maxHeight: 520 });
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(400);
        await tap(page, fonts.locator(".forks-name"), 1300, { ms: 380 });
        await tap(page, view.getByRole("button", { name: "Sync maya-chen/pixel-fonts" }));
        await fonts.locator(".forks-note.good").waitFor({ timeout: 10_000 });
        await page.waitForTimeout(1400);
        await glide(page, CORNER, { ms: 300 });
      },
      big(LANE.green, { fadeBack: true }),
    );
    await page.close();
  },

  /** A merge conflict in store.ts, resolved here with both sides, mine first. */
  async conflicts({ open, demos, record }) {
    const folder = demos.notebook;
    const store = join(folder, "src", "store.ts");
    const before = readFileSync(store, "utf8");
    git(folder, ["stash", "push", "-q", "--include-untracked"]);
    git(folder, ["switch", "-q", "-c", "feature/storage-v4"], PRIYA);
    writeFileSync(store, before.replace("const VERSION = 2;", "const VERSION = 4;").replace("const PAGE_SIZE = 200;", "const PAGE_SIZE = 250;"));
    git(folder, ["commit", "-q", "-am", "Move notes to storage version 4"], PRIYA);
    git(folder, ["switch", "-q", "main"]);
    writeFileSync(store, before.replace("const VERSION = 2;", "const VERSION = 3;").replace("const PAGE_SIZE = 200;", "const PAGE_SIZE = 500;"));
    git(folder, ["commit", "-q", "-am", "Load more notes at once"]);
    try {
      git(folder, ["merge", "feature/storage-v4"]);
    } catch {
      // It stops with the conflict, as it should.
    }
    const page = await open(folder, WINDOW);
    await page.locator(".commit-row", { has: page.locator(".summary.wip") }).click();
    await page.locator(".details .conflicts .file", { hasText: "store.ts" }).click();
    const card = page.locator(".conflict-card").first();
    await card.waitFor({ timeout: 10_000 });
    await page.waitForTimeout(600);
    const region = await around(page, page.locator(".diff-view"), 0, { maxHeight: 420 });
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(400);
        await glide(page, card.getByRole("button", { name: "Mine", exact: true }), { ms: 380 });
        await page.waitForTimeout(350);
        await glide(page, card.getByRole("button", { name: "Theirs", exact: true }), { ms: 220 });
        await page.waitForTimeout(350);
        await tap(page, card.getByRole("button", { name: "Mine, then theirs" }), 1700, { ms: 220 });
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.amber, { fadeBack: true }),
    );
    await page.close();
  },

  /**
   * Simple mode: a teammate's work waiting, Get latest, and your changes submitted with a
   * message. Submit pushes, so the recording fades back to how it started.
   */
  async simple({ open, demos, record }) {
    const folder = demos.studio;
    teammate(folder, ROSA, "Hang a lantern by the door", { "Content/Props/Lantern.txt": "Brass, by the door\n" });
    const page = await open(folder, { ...WINDOW, storage: { "forgegit.view.simple": true } });
    await page.getByRole("button", { name: "Check now" }).click();
    await page.locator(".simple-status", { hasText: "update" }).waitFor({ timeout: 20_000 });
    await page.locator(".toast").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
    await page.waitForTimeout(500);
    const region = await around(page, page.locator(".simple-columns"), 12);
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(400);
        await tap(page, page.locator(".simple-get"), 0, { ms: 420 });
        await page.locator(".simple-status", { hasText: "Up to date" }).waitFor({ timeout: 20_000 }).catch(() => {});
        await page.waitForTimeout(700);
        await tap(page, page.getByLabel("What you changed"), 100);
        await type(page, "New barber outfit and the intro cut");
        await page.waitForTimeout(300);
        await tap(page, page.locator(".simple-submit button").last());
        await page.locator(".toast", { hasText: "Pushed" }).waitFor({ timeout: 30_000 });
        await page.waitForTimeout(1300);
        await glide(page, CORNER, { ms: 300 });
      },
      big(LANE.amber, { fadeBack: true }),
    );
    await page.close();
  },
  /** The project setup check on the studio: what it found, with a fix for each, pointed at in turn. */
  async "project-setup"({ open, demos, record }) {
    const page = await open(demos.studio, WINDOW);
    await menu(page, "Repository", "Check Project Setup", "Tools");
    const items = page.locator(".setup-item");
    await items.first().waitFor({ timeout: 15_000 });
    await page.waitForTimeout(600);
    const dialog = page.locator(".dialog", { has: items.first() });
    const region = await around(page, dialog, 10);
    await park(page);
    await record(
      page,
      region,
      async () => {
        await page.waitForTimeout(400);
        for (let n = 0; n < Math.min(3, await items.count()); n++) {
          await glide(page, items.nth(n).getByRole("button").first(), { ms: 300 });
          await page.waitForTimeout(900);
        }
        await glide(page, dialog.getByRole("button", { name: /^Fix all/ }), { ms: 300 });
        await page.waitForTimeout(900);
        await glide(page, CORNER, { ms: 300 });
      },
      small(LANE.pink),
    );
    await page.close();
  },

};
