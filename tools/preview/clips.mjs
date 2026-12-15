// What's new in a version, as short moving pictures: each scene in clips/<version>.mjs is
// played in the browser preview, on the demo repositories, and recorded as an animated WebP
// in docs/release-notes/<version>/<name>.webp. What's New shows them, and so does the
// release page. `readme` instead of a version records the README's own, from clips/readme.mjs,
// into docs/images/clips/.
//
//   npm run preview:build && node tools/preview/clips.mjs v0.6.0 [--only <name>,…]
//
// A scene opens a window (`open`), says which part of it to show (`record`'s region, in the
// window's own pixels) and what happens in it. A pointer is drawn where the mouse is, so
// it's clear what's being pointed at. They loop: end where they started.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildDemos, demoEnv } from "./demo.mjs";
import { startLockServer } from "./lfs-locks.mjs";
import { startPreview } from "./server.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const version = args.find((arg) => /^v\d/.test(arg) || arg === "readme");
const onlyAt = args.indexOf("--only");
const only = onlyAt >= 0 ? new Set(args[onlyAt + 1].split(",")) : null;
if (!version) {
  console.error("Which version's? node tools/preview/clips.mjs v0.6.0|readme [--only <name>,…]");
  process.exit(1);
}
const scenes = (await import(pathToFileURL(join(here, "clips", `${version}.mjs`)).href)).default;
const out = version === "readme" ? join(here, "..", "..", "docs", "images", "clips") : join(here, "..", "..", "docs", "release-notes", version);
mkdirSync(out, { recursive: true });

/** Frames a second, and how wide the pictures are at most: twice the width What's New shows them at. */
const FPS = 15;
const WIDTH = 1200;
/**
 * How long `fadeBack` takes to fade the end of a recording back to its start: short, as each
 * frame of a fade between two different screens costs about as much as a whole picture.
 */
const FADE_MS = 200;

const { chromium } = createRequire(import.meta.url)("playwright");
const projects = join(tmpdir(), "forgegit-clips", "Projects");
rmSync(projects, { recursive: true, force: true });
mkdirSync(projects, { recursive: true });
const locks = await startLockServer({ port: 0 });
const demos = buildDemos(projects, { lockServer: locks.url });
const preview = await startPreview({ port: 0, quiet: true, env: demoEnv(demos) });
const browser = await chromium.launch();

/** The pointer, drawn where the mouse is (a recording has none of its own). */
const POINTER = () => {
  const draw = () => {
    const pointer = document.createElement("div");
    pointer.setAttribute("aria-hidden", "true");
    pointer.style.cssText = "position: fixed; left: 0; top: 0; z-index: 2147483647; pointer-events: none; display: none; filter: drop-shadow(0 1px 2px rgb(0 0 0 / 0.5));";
    pointer.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 22 22"><path d="M3 2 L3 18 L7.2 14 L10.2 20.4 L13 19.2 L10.1 12.9 L15.8 12.9 Z" fill="#fff" stroke="#111" stroke-width="1.2" stroke-linejoin="round"/></svg>';
    document.body.append(pointer);
    addEventListener(
      "mousemove",
      (event) => {
        pointer.style.display = "block";
        pointer.style.transform = `translate(${event.clientX - 3}px, ${event.clientY - 2}px)`;
      },
      true,
    );
  };
  if (document.body) draw();
  else addEventListener("DOMContentLoaded", draw);
};

/** A new window on the preview (`width` by `height`, as `version` if given), opening `repo` (or the start screen without one). */
async function open(repo, { theme = "dark", storage = {}, fakes = {}, width = 1280, height = 780, version } = {}) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
  page.on("pageerror", (error) => console.error("  page error:", String(error)));
  // The version the app says it is (the preview's own otherwise): set first, so the preview's stays out.
  if (version) {
    await page.addInitScript((version) => Object.defineProperty(window, "__PREVIEW_VERSION__", { get: () => version, set: () => {}, configurable: false }), version);
  }
  await page.addInitScript(
    ([pick, fakes, storage, theme]) => {
      window.__PREVIEW__ = { pick, pullRequests: [], ...fakes };
      localStorage.setItem("forgegit.fetch.auto", "false");
      localStorage.setItem("forgegit.whatsNew.seen", JSON.stringify("999.0.0"));
      localStorage.setItem("forgegit.tours.off", "true");
      // Nor the offer to write commit messages with AI (its own smoke step shows it).
      localStorage.setItem("forgegit.ai.offered", "true");
      localStorage.setItem("forgegit.appearance", JSON.stringify({ theme }));
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, JSON.stringify(value));
    },
    [repo ?? null, fakes, storage, theme],
  );
  await page.addInitScript(POINTER);
  await page.goto(preview.url);
  if (repo) {
    await page.getByText("Open repository").first().click();
    await page.locator(".commit-row, .simple-view").first().waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: "Not now" }).click({ timeout: 3000 }).catch(() => {});
  }
  // Out of the way until the scene moves it.
  page.pointerAt = { x: width - 1, y: height - 1 };
  await page.mouse.move(page.pointerAt.x, page.pointerAt.y);
  return page;
}

/**
 * Moves the pointer to the middle of `target` (a locator, or { x, y }), at a steady pace:
 * `pace` pixels a step, more for a long way across the window.
 */
async function point(page, target, { dx = 0, dy = 0, pace = 14 } = {}) {
  const box = "x" in target && !("boundingBox" in target) ? { ...target, width: 0, height: 0 } : await target.boundingBox();
  const to = { x: box.x + box.width / 2 + dx, y: box.y + box.height / 2 + dy };
  const from = page.pointerAt;
  const steps = Math.max(8, Math.round(Math.hypot(to.x - from.x, to.y - from.y) / pace));
  await page.mouse.move(to.x, to.y, { steps });
  page.pointerAt = to;
}

/**
 * The backdrop a framed recording sits on, as the website shows the app: the page's colour,
 * a glow in one of the lanes' colours, and the window with rounded corners and a shadow. Three
 * pictures, `width` by `height`: the backdrop with the window's shadow, the window's shape
 * (white where the recording shows), and its edge, a faint line drawn over the recording.
 */
async function backdrop(folder, { width, height, glow = "#1fb5ff" }, window) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
  const radius = Math.round(width / 90);
  const box = `left:${window.x}px;top:${window.y}px;width:${window.width}px;height:${window.height}px;border-radius:${radius}px`;
  const pictures = {
    back: `<body style="margin:0;background:#101216;overflow:hidden">
      <div style="position:absolute;inset:0;background:radial-gradient(70% 80% at 50% 60%, color-mix(in srgb, ${glow} 42%, transparent), transparent 72%), radial-gradient(45% 55% at 92% 4%, color-mix(in srgb, ${glow} 22%, transparent), transparent 70%), radial-gradient(40% 50% at 6% 98%, color-mix(in srgb, ${glow} 16%, transparent), transparent 70%)"></div>
      <div style="position:absolute;${box};background:#14161b;box-shadow:0 ${Math.round(width / 40)}px ${Math.round(width / 16)}px rgba(0,0,0,.6), 0 ${Math.round(width / 120)}px ${Math.round(width / 50)}px rgba(0,0,0,.4)"></div></body>`,
    shape: `<body style="margin:0;background:#000"><div style="position:absolute;${box};background:#fff"></div></body>`,
    edge: `<body style="margin:0;background:transparent"><div style="position:absolute;${box};box-shadow:inset 0 0 0 1px rgba(255,255,255,.09)"></div></body>`,
  };
  const files = {};
  for (const [name, html] of Object.entries(pictures)) {
    await page.setContent(`<!DOCTYPE html>${html}`);
    files[name] = join(folder, `${name}.png`);
    await page.screenshot({ path: files[name], omitBackground: name === "edge" });
  }
  await page.close();
  return files;
}

/**
 * Records `region` of `page` (in the window's pixels) while `actions` run, as `name`.webp:
 * screenshots, one after another as fast as they come (sharp, at twice the size), placed on
 * a steady clock, and scaled to `width` pixels across at most. With `fadeBack`, for something
 * that can't be undone on screen (like a push), the last screenshot fades into the first, so
 * the recording loops without a jump. With `frame` ({ width, height, glow }), the recording
 * is shown as a window on a backdrop of that size (see `backdrop`), as the website shows it.
 */
async function record(page, name, region, actions, { fadeBack = false, width = WIDTH, frame = null } = {}) {
  const shots = [];
  let running = true;
  const shooting = (async () => {
    while (running) {
      const before = Date.now();
      // JPEG, nearly lossless: three times as fast as PNG for a big part of the window. While
      // the window reloads (after choosing a language) there's nothing to take: the screenshot
      // before stays up until there is again.
      const data = await page.screenshot({ clip: region, type: "jpeg", quality: 95, timeout: 2000 }).catch(() => null);
      if (data) shots.push({ data, time: (before + Date.now()) / 2 });
    }
  })();
  const start = Date.now();
  try {
    await actions();
  } finally {
    running = false;
    await shooting;
  }
  const end = Date.now();

  const folder = mkdtempSync(join(tmpdir(), "forgegit-clip-"));
  try {
    // At each tick, the newest screenshot by then.
    let at = 0;
    const count = Math.max(1, Math.round(((end - start) / 1000) * FPS));
    for (let tick = 0; tick < count; tick++) {
      const time = start + (tick * 1000) / FPS;
      while (at + 1 < shots.length && shots[at + 1].time <= time) at++;
      writeFileSync(join(folder, `${String(tick).padStart(5, "0")}.jpg`), shots[at].data);
    }
    // With fadeBack, the first screenshot again, for the end to fade into.
    const first = join(folder, "first.jpg");
    if (fadeBack) writeFileSync(first, shots[0].data);
    const file = join(out, `${name}.webp`);
    // In a frame, the recording fits inside the backdrop with a margin all round.
    let size = { width: Math.min(width, region.width * 2), height: -2 };
    let window = null;
    if (frame) {
      const margin = Math.round(frame.width * 0.07);
      const fit = Math.min((frame.width - 2 * margin) / region.width, (frame.height - 2 * margin) / region.height);
      size = { width: 2 * Math.round((region.width * fit) / 2), height: 2 * Math.round((region.height * fit) / 2) };
      window = { x: Math.round((frame.width - size.width) / 2), y: Math.round((frame.height - size.height) / 2), ...size };
    }
    const scale = `scale=${size.width}:${size.height}:flags=lanczos`;
    // The fade is ffmpeg's own, over the recording's last FADE_MS, so what stays the same on
    // the screen stays exactly the same in every frame of it, and costs nothing. The first
    // screenshot runs on two frames past it, for the recording to end on it whole.
    const fade = FADE_MS / 1000;
    const inputs = ["-framerate", String(FPS), "-i", join(folder, "%05d.jpg")];
    let graph = fadeBack
      ? `[0:v]settb=AVTB,fps=${FPS}[a];[1:v]settb=AVTB,fps=${FPS}[b];[a][b]xfade=transition=fade:duration=${fade}:offset=${(count / FPS - fade).toFixed(3)},${scale}[v]`
      : `[0:v]${scale}[v]`;
    if (fadeBack) inputs.push("-loop", "1", "-framerate", String(FPS), "-t", String(fade + 2 / FPS), "-i", first);
    if (frame) {
      const pictures = await backdrop(folder, frame, window);
      const n = fadeBack ? 2 : 1;
      // As long as the recording, or its last frame would last for ever.
      const length = String(count / FPS + (fadeBack ? 2 / FPS : 0));
      for (const picture of [pictures.back, pictures.shape, pictures.edge]) inputs.push("-loop", "1", "-framerate", String(FPS), "-t", length, "-i", picture);
      graph += `;[${n + 1}:v]crop=${window.width}:${window.height}:${window.x}:${window.y},format=gray[shape]` +
        `;[v]format=rgba[c];[c][shape]alphamerge[w]` +
        `;[${n}:v][w]overlay=${window.x}:${window.y}:shortest=1[f];[f][${n + 2}:v]overlay=0:0:shortest=1,format=yuv420p[v]`;
    }
    execFileSync("ffmpeg", [
      "-y", "-loglevel", "error",
      ...inputs,
      "-filter_complex", graph, "-map", "[v]",
      "-c:v", "libwebp_anim", "-quality", "80", "-compression_level", "6", "-loop", "0",
      file,
    ]);
    const rate = shots.length / ((end - start) / 1000);
    console.log(`  ${name}.webp: ${((end - start) / 1000).toFixed(1)} s, ${rate.toFixed(0)} screenshots a second, ${Math.round(statSync(file).size / 1024)} KB`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const pause = (page, ms) => page.waitForTimeout(ms);

try {
  for (const [name, play] of Object.entries(scenes)) {
    if (only && !only.has(name)) continue;
    console.log(name);
    await play({ open, point, pause, demos, record: (page, region, actions, options) => record(page, name, region, actions, options) });
  }
} finally {
  await browser.close();
  await preview.close?.();
  locks.close?.();
}
process.exit(0);
