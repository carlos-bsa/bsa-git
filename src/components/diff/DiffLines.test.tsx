import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { DiffLine, Hunk } from "../../api";
import { foldPictures, picturesIn } from "../../lib/embeddedPictures";
import { DiffLines, LineText } from "./DiffLines";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Each piece's `data-at`, with the text right after it (pieces without a syntax colour). */
function starts(html: string): { at: number; text: string }[] {
  return [...html.matchAll(/data-at="(\d+)"[^>]*>([^<]*)/g)].map((match) => ({ at: Number(match[1]), text: match[2] }));
}

const line = (kind: DiffLine["kind"], old: number | null, after: number | null, text: string): DiffLine => ({ kind, old, new: after, text });

const hunks: Hunk[] = [
  {
    section: "function open()",
    lines: [line("context", 9, 11, "  const a = 1;"), line("removed", 10, null, "  return a;"), line("added", null, 12, "  return a + 1;"), line("context", 11, 13, "}")],
  },
  { section: "", lines: [line("added", null, 40, "export {};")] },
];

describe("a line's pieces, for copying part of it", () => {
  it("say where each starts in the line's text", () => {
    const parts = [
      { text: "let speed = ", className: null, changed: false },
      { text: "12", className: null, changed: true },
      { text: ";", className: null, changed: false },
    ];
    const html = renderToStaticMarkup(<LineText parts={parts} />);
    expect(starts(html)).toEqual([
      { at: 0, text: "let speed = " },
      { at: 12, text: "12" },
      { at: 14, text: ";" },
    ]);
  });

  it("count a folded picture as the letters it stands for, and say where they end", () => {
    const text = `a: url(data:image/png;base64,${PNG}); b`;
    const pictures = picturesIn(text);
    const folded = foldPictures([{ text, className: null, changed: false }], pictures, () => "PNG picture");
    const html = renderToStaticMarkup(<LineText parts={folded} />);
    const picture = pictures[0];
    expect(html).toContain(`data-at="${picture.start}" data-end="${picture.end}"`);
    // The letters after the picture start where it ends, not after its label.
    const after = starts(html).find((piece) => piece.text === text.slice(picture.end));
    expect(after?.at).toBe(picture.end);
    expect(html).toContain(">PNG picture<");
  });
});

describe("a diff's lines, for selecting and copying", () => {
  it("marks each line's code with its hunk and line, apart from its numbers and sign", () => {
    const html = renderToStaticMarkup(<DiffLines hunks={hunks} />);
    for (const at of ["0:0", "0:1", "0:2", "0:3", "1:0"]) expect(html).toContain(`data-line="${at}"`);
    expect(html).toContain('data-hunk="0"');
    expect(html).toContain('data-hunk="1"');
    // The sign is in a cell of its own, outside the code.
    const code = [...html.matchAll(/class="diff-text"[^>]*data-line="0:1">(.*?)<\/span><\/span>/g)].map((match) => match[1]);
    expect(code.length).toBe(1);
    expect(code[0]).not.toContain("−");
  });

  it("side by side, says which side each half is on", () => {
    const html = renderToStaticMarkup(<DiffLines hunks={hunks} split />);
    expect(html).toContain('data-side="left"');
    expect(html).toContain('data-side="right"');
    // The removed line on the left, the added line that replaced it on the right.
    expect(html).toMatch(/data-side="left"[^]*?data-line="0:1"/);
    expect(html).toMatch(/data-side="right"[^]*?data-line="0:2"/);
  });
});
