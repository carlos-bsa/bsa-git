import { describe, expect, it } from "vitest";
import ts from "typescript";

// The interface's source, as text.
const sources = import.meta.glob<string>(["../**/*.tsx", "!../**/*.test.tsx", "!../catalogue/**"], { eager: true, query: "?raw", import: "default" });

/** Words that stay as they are in every language: names, and git's own. */
const NAMES = new Set(["ForgeGIT", "SHA", "Git LFS", "git reflog"]);

/** Attributes people read or hear. */
const READ = new Set(["title", "aria-label", "aria-description", "placeholder", "alt", "label"]);

/** Text an attribute can show as it is: an address or an example of one, or a key's start. */
const EXAMPLE = /^(https?:\/\/|[a-z]+-…$|[a-z_]+_…$)/;

/** Words written straight into the interface, instead of through t(): "file:line text". */
function hardCoded(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const at = (node: ts.Node) => `${path.replace(/^\.\.\//, "src/")}:${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}`;
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node)) {
      // (Not counting entities, like &lt; for "<".)
      const words = node.text.trim();
      if (/\p{L}{2}/u.test(words.replace(/&\w+;/g, "")) && !NAMES.has(words)) found.push(`${at(node)} ${words}`);
    }
    if (ts.isJsxAttribute(node) && READ.has(node.name.getText(file)) && node.initializer && ts.isStringLiteral(node.initializer)) {
      const words = node.initializer.text;
      if (/\p{L}{2}/u.test(words) && !NAMES.has(words) && !EXAMPLE.test(words)) found.push(`${at(node)} ${node.name.getText(file)}="${words}"`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("the interface's words", () => {
  it("are read", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
  });

  it("all come from the phrases, not written into the code", () => {
    expect(Object.entries(sources).flatMap(([path, text]) => hardCoded(path, text))).toEqual([]);
  });

  it("are found when they're written into the code", () => {
    const example = `export const A = () => <p title="Close it">Hello there <b>{name}</b> <span aria-label="https://x.org">ForgeGIT</span></p>;`;
    expect(hardCoded("../example.tsx", example)).toEqual(['src/example.tsx:1 title="Close it"', "src/example.tsx:1 Hello there"]);
  });
});
