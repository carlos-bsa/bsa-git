export const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The label of the main shortcut modifier key on this platform. */
export const modKey = isMac ? "⌘" : "Ctrl+";

/** On Windows, ForgeGIT draws its own title bar buttons in the tab bar. */
export const isWindows = /Windows/.test(navigator.userAgent);

/**
 * How many canvas pixels to draw for each CSS pixel: the screen's pixel density, doubled below
 * 200%. A graphics card (WebView2's on Windows) smooths the edges of thin curves in only a few
 * steps, which shows at 100%; drawn twice as fine and scaled down by the browser, they're smooth.
 */
export function canvasScale(): number {
  const ratio = window.devicePixelRatio || 1;
  return ratio < 2 ? ratio * 2 : ratio;
}

/**
 * Keeps `--device-pixel` on the page at one screen pixel, in CSS pixels (1px at 100%, ⅔px at
 * 150%), for nudges that must be a part of a screen pixel whatever the display's scale: it
 * follows the window to a screen with another scale, and zooming in and out.
 */
export function watchDevicePixel() {
  let ratio = 0;
  const update = () => {
    if ((window.devicePixelRatio || 1) === ratio) return;
    ratio = window.devicePixelRatio || 1;
    document.documentElement.style.setProperty("--device-pixel", `${1 / ratio}px`);
    // A new scale is announced by the media query for this one no longer matching.
    window.matchMedia(`(resolution: ${ratio}dppx)`).addEventListener("change", update, { once: true });
  };
  update();
  // Zooming resizes the page as well (and so does moving to another screen, on most systems).
  window.addEventListener("resize", update);
}
