import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { Shelf } from "../api";
import english from "../i18n/locales/en.json";
import { applyMessages, ENGLISH, type Messages } from "../i18n";
import { ShelfMeta } from "./ShelvesDialog";

const files = import.meta.glob<Messages>("../i18n/locales/*.json", { eager: true, import: "default" });
const languages = Object.entries(files).map(([path, messages]) => [path.replace(/^.*\//, "").replace(/\.json$/, ""), messages] as const);

function shelf(branch: string | null): Shelf {
  return {
    reference: "refs/forgegit/shelves/rosa/1",
    id: "1",
    description: "Half-done menu",
    author: "Rosa Diaz",
    email: "rosa@example.com",
    time: Math.floor(Date.now() / 1000) - 7200,
    branch,
    base: null,
    mine: false,
    files: [{ path: "src/menu.ts", change: "modified" }],
  };
}

function meta(branch: string | null): string {
  return renderToStaticMarkup(<ShelfMeta shelf={shelf(branch)} expanded={false} onToggle={() => {}} />);
}

afterEach(() => applyMessages(ENGLISH, english));

describe("a shelf's line under its description", () => {
  it("sets the branch it was shelved on apart with a dot and spaces, like the rest", () => {
    const html = meta("main");
    expect(html).toContain(' · on <span class="mono">main</span> · <button');
    expect(html.startsWith('<span class="shelf-meta">Rosa Diaz · ')).toBe(true);
  });

  it("goes straight to the files when there's no branch", () => {
    const html = meta(null);
    expect(html).not.toContain(" on ");
    expect(html.match(/ · /g)).toHaveLength(2);
  });

  for (const [code, messages] of languages) {
    it(`puts the separator before the branch in ${code} the same way as the others`, () => {
      applyMessages(code, messages);
      const html = meta("main");
      expect(html.match(/·/g), html).toHaveLength(3);
      expect(html.match(/ · /g), html).toHaveLength(3);
    });
  }
});
