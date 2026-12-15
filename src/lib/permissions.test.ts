import { describe, expect, it } from "vitest";
// @ts-expect-error type error without @types/node package
import { readFileSync, readdirSync } from "node:fs";

// The desktop app only lets the window call what src-tauri/capabilities/default.json
// allows; anything else fails there ("not allowed by ACL"), though it works in the preview,
// which has no such list. So: every function the pages import from a Tauri plugin, and the
// permission that allows it (a plugin's "default" set, where it includes it, too).
const NEEDS: Record<string, Record<string, string[]>> = {
  "@tauri-apps/plugin-dialog": {
    open: ["dialog:allow-open", "dialog:default"],
    save: ["dialog:allow-save", "dialog:default"],
    message: ["dialog:allow-message", "dialog:default"],
    ask: ["dialog:allow-message", "dialog:default"],
    confirm: ["dialog:allow-message", "dialog:default"],
  },
  "@tauri-apps/plugin-opener": {
    openUrl: ["opener:allow-open-url", "opener:default"],
    revealItemInDir: ["opener:allow-reveal-item-in-dir", "opener:default"],
    openPath: ["opener:allow-open-path"],
  },
  "@tauri-apps/plugin-notification": {
    isPermissionGranted: ["notification:allow-is-permission-granted", "notification:default"],
    requestPermission: ["notification:allow-request-permission", "notification:default"],
    sendNotification: ["notification:allow-notify", "notification:default"],
  },
};

const src = new URL("../", import.meta.url);
const files = (readdirSync(src, { recursive: true }) as string[])
  .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => [name, readFileSync(new URL(name, src), "utf8") as string] as const);
const capabilities = JSON.parse(readFileSync(new URL("../../src-tauri/capabilities/default.json", import.meta.url), "utf8") as string) as {
  permissions: string[];
};

/** Each `{ name }` imported from a Tauri plugin: [file, plugin, name]. */
function pluginImports(): [string, string, string][] {
  const found: [string, string, string][] = [];
  for (const [file, text] of files) {
    for (const [, names, plugin] of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"(@tauri-apps\/plugin-[a-z-]+)"/g)) {
      for (const name of names.split(",").map((part) => part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, ""))) {
        if (name && /^[a-z]/.test(name)) found.push([file, plugin, name]);
      }
    }
  }
  return found;
}

describe("the desktop app's permissions", () => {
  it("finds what the pages import from Tauri's plugins", () => {
    const names = new Set(pluginImports().map(([, plugin, name]) => `${plugin} ${name}`));
    expect(names).toContain("@tauri-apps/plugin-dialog open");
    expect(names).toContain("@tauri-apps/plugin-dialog save");
  });

  it("allow every plugin function the pages call", () => {
    const missing = pluginImports().flatMap(([file, plugin, name]) => {
      const allowedBy = NEEDS[plugin]?.[name];
      if (!allowedBy) return [`${file}: ${name} from ${plugin} isn't in this test's list: add the permission it needs`];
      return allowedBy.some((permission) => capabilities.permissions.includes(permission))
        ? []
        : [`${file}: ${name} from ${plugin} needs ${allowedBy[0]} in src-tauri/capabilities/default.json`];
    });
    expect(missing).toEqual([]);
  });
});
