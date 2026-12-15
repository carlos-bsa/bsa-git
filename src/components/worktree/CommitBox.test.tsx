import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import english from "../../i18n/locales/en.json";
import { applyMessages, ENGLISH, t, type Messages } from "../../i18n";
import { CommitLabel } from "./CommitBox";

const files = import.meta.glob<Messages>("../../i18n/locales/*.json", { eager: true, import: "default" });
const languages = Object.entries(files).map(([path, messages]) => [path.replace(/^.*\//, "").replace(/\.json$/, ""), messages] as const);

/** Languages written without spaces between words. */
const UNSPACED = new Set(["zh", "ja", "th", "lo", "km", "my"]);

/** The Commit button's words as CommitBox puts them, for `count` staged files. */
function start(count: number): string {
  return t("commitBox.commitValue", { value: t("count.file", { count }) }).trim();
}

function label(words: string, branch: string | null): string {
  return renderToStaticMarkup(<CommitLabel start={words} branch={branch} />);
}

afterEach(() => applyMessages(ENGLISH, english));

describe("the Commit button", () => {
  it("has a space between the files and the branch they go to", () => {
    expect(label(start(1), "main")).toBe('<span class="button-label">Commit 1 file to <span class="commit-branch">main</span></span>');
    expect(label(start(3), "feature/welcome-tour")).toBe('<span class="button-label">Commit 3 files to <span class="commit-branch">feature/welcome-tour</span></span>');
  });

  it("names no branch when there isn't one", () => {
    expect(label(start(1), null)).toBe('<span class="button-label">Commit 1 file</span>');
  });

  for (const [code, messages] of languages) {
    const spaced = !UNSPACED.has(code.split("-")[0]);
    it(`has ${spaced ? "one space" : "no space"} between the files and the branch in ${code}`, () => {
      applyMessages(code, messages);
      const words = start(1);
      const html = label(words, "main");
      const opening = `<span class="button-label">${words}`;
      expect(html.startsWith(opening), html).toBe(true);
      const after = html.slice(opening.length);
      expect(after, html).toMatch(spaced ? /^ \S/ : /^\S/);
      expect(html).toContain('<span class="commit-branch">main</span>');
    });
  }
});
