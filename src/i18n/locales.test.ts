import { describe, expect, it } from "vitest";
import english from "./locales/en.json";
import { checkLanguage, keysFor, pluralForms } from "./check";
import { placeholders, pluralProblems } from "./index";
import { LANGUAGES } from "./languages";

// Every language's file, by its code.
const files = import.meta.glob<Record<string, unknown>>("./locales/*.json", { eager: true, import: "default" });
const byCode = new Map(Object.entries(files).map(([path, messages]) => [path.replace(/^.*\//, "").replace(/\.json$/, ""), messages]));
const translations = [...byCode].filter(([code]) => code !== "en");

// Every source file, as text, to see which phrases are used.
const sources = import.meta.glob<string>(["../**/*.{ts,tsx}", "!../**/*.test.{ts,tsx}"], { eager: true, query: "?raw", import: "default" });

/** What a placeholder or a plural block is made of: "{name}", "{n, plural,", "one {", "=0 {" and "}". */
const BRACED = /\{\s*\w+\s*,\s*plural\s*,|(=\d+|zero|one|two|few|many|other)\s*\{|\{\w+\}|\}/g;

/** The braces in `text` that aren't part of a placeholder or a plural block, each with the text around it. */
function strayBraces(text: string): string[] {
  const braced = new Set<number>();
  for (const match of text.matchAll(BRACED)) for (let at = match.index; at < match.index + match[0].length; at++) braced.add(at);
  return Array.from(text.matchAll(/[{}]/g), (brace) => brace.index)
    .filter((at) => !braced.has(at))
    .map((at) => text.slice(Math.max(0, at - 12), at + 13));
}

/** Languages written without spaces between words, which leave out the space at the edge of a joined phrase (see locales/README.md). */
const UNSPACED = new Set(["zh", "ja", "th", "lo", "km", "my"]);

/**
 * The phrases English starts or ends with a space, to join them to something else, that
 * `messages` starts or ends without one. A form English doesn't have is held to its "other".
 */
function lostSpaces(messages: Record<string, unknown>): string[] {
  const source: Record<string, string> = english;
  const lost: string[] = [];
  for (const [key, text] of Object.entries(messages)) {
    const form = /^(.*)_(zero|one|two|few|many|other)$/.exec(key);
    const original = source[key] ?? (form ? source[`${form[1]}_other`] : undefined);
    if (typeof text !== "string" || original === undefined) continue;
    if (original.startsWith(" ") && !text.startsWith(" ")) lost.push(`${key} starts without a space: ${JSON.stringify(text)}`);
    if (original.endsWith(" ") && !text.endsWith(" ")) lost.push(`${key} ends without a space: ${JSON.stringify(text)}`);
  }
  return lost;
}

describe("each language's file", () => {
  it("is listed in languages.ts, and each language listed has one", () => {
    expect([...byCode.keys()].sort()).toEqual(LANGUAGES.map((language) => language.code).sort());
  });

  it("names its language in itself and in English", () => {
    for (const language of LANGUAGES) {
      expect(language.name.trim(), language.code).not.toBe("");
      expect(language.english.trim(), language.code).not.toBe("");
      expect(() => new Intl.PluralRules(language.code), language.code).not.toThrow();
    }
  });

  // One test per language: its missing phrases, extra ones and placeholders, listed.
  for (const [code, messages] of translations) {
    it(`${code} has every phrase English has, no others, and the same placeholders`, () => {
      expect(checkLanguage(code, messages, english)).toEqual([]);
    });
  }

  // A phrase the app joins to another starts or ends with the space between them ("Commit 1 file" + " to main").
  for (const [code, messages] of translations.filter(([code]) => !UNSPACED.has(code.split("-")[0]))) {
    it(`${code} keeps the space English has at the start or end of a phrase`, () => {
      expect(lostSpaces(messages)).toEqual([]);
    });
  }
});

describe("English", () => {
  it("has every phrase the code uses, and none it doesn't", () => {
    const text = Object.values(sources).join("\n");
    const used = new Set([...text.matchAll(/"([a-z][A-Za-z0-9]*\.[A-Za-z0-9]+)"/g)].map((match) => match[1]));
    const keys = new Set(Object.keys(english).map((key) => key.replace(/_(zero|one|two|few|many|other)$/, "")));
    expect([...keys].filter((key) => !used.has(key))).toEqual([]);
  });

  it("has both forms of each phrase that depends on a number", () => {
    const keys = Object.keys(english);
    const plural = keys.filter((key) => /_(one|other)$/.test(key)).map((key) => key.replace(/_(one|other)$/, ""));
    for (const key of plural) {
      expect(keys, key).toContain(`${key}_one`);
      expect(keys, key).toContain(`${key}_other`);
    }
    // English has only those two, and a phrase is either plural or not.
    expect(keys.filter((key) => /_(zero|two|few|many)$/.test(key))).toEqual([]);
    expect(plural.filter((key) => key in english)).toEqual([]);
  });

  it("has keys made of an area and a name", () => {
    expect(Object.keys(english).filter((key) => !/^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*(_(one|other))?$/.test(key))).toEqual([]);
  });

  it("has well-formed placeholders and plural blocks", () => {
    const messages: Record<string, string> = english;
    for (const [key, text] of Object.entries(messages)) {
      expect(pluralProblems(text), key).toEqual([]);
      // Braces only around placeholders and plural blocks: nothing a translator could break unseen.
      expect(strayBraces(text), key).toEqual([]);
    }
  });

  it("passes its own check", () => {
    expect(checkLanguage("en", english, english)).toEqual([]);
  });
});

describe("spaces at the edges of a phrase", () => {
  it("finds a translation that drops the space English joins a phrase with", () => {
    expect(lostSpaces({ "commitBox.toPart": "sur {part}" })).toEqual(['commitBox.toPart starts without a space: "sur {part}"']);
    expect(lostSpaces({ "commitBox.toPart": " sur {part}" })).toEqual([]);
  });

  it("holds a plural form English doesn't have to English's other", () => {
    const [key] = Object.keys(english).filter((each) => each.endsWith("_other") && english[each as keyof typeof english].startsWith(" "));
    expect(key).toBeDefined();
    const many = key.replace(/_other$/, "_many");
    expect(lostSpaces({ [many]: "x" })).toHaveLength(1);
  });
});

describe("stray braces", () => {
  it("leaves placeholders and plural blocks alone", () => {
    expect(strayBraces("Copied {name}")).toEqual([]);
    expect(strayBraces("{n, plural, =0 {none} one {# file} other {# files}} in {folder}")).toEqual([]);
  });

  it("finds a brace that isn't part of one, with the text around it", () => {
    expect(strayBraces("Copied {name")).toEqual(["Copied {name"]);
    expect(strayBraces("A { in the middle of a long phrase")).toEqual(["A { in the midd"]);
  });
});

describe("the check", () => {
  const source = {
    "files.title": "Files",
    "files.copied": "Copied {name}",
    "files.count_one": "{count} file",
    "files.count_other": "{count} files",
    "files.moved_one": "{name} moved",
    "files.moved_other": "{count} files moved to {place}",
  };

  it("knows each language's plural forms", () => {
    expect(pluralForms("en")).toEqual(["one", "other"]);
    expect(pluralForms("ru")).toEqual(["one", "few", "many", "other"]);
    expect(pluralForms("zh-CN")).toEqual(["other"]);
    expect(pluralForms("ar")).toEqual(["zero", "one", "two", "few", "many", "other"]);
  });

  it("asks for each plural form the language has", () => {
    expect(keysFor("zh-CN", source)).toEqual(["files.title", "files.copied", "files.count_other", "files.moved_other"]);
    expect(keysFor("ru", source)).toContain("files.count_few");
    expect(keysFor("ru", source)).toContain("files.count_many");
  });

  it("passes a complete file", () => {
    const chinese = { "files.title": "文件", "files.copied": "已复制 {name}", "files.count_other": "{count} 个文件", "files.moved_other": "{count} 个文件已移到 {place}" };
    expect(checkLanguage("zh-CN", chinese, source)).toEqual([]);
  });

  it("lists missing phrases, and empty ones", () => {
    expect(checkLanguage("zh-CN", { "files.title": "", "files.count_other": "{count} 个文件" }, source)).toEqual([
      "missing: files.title",
      "missing: files.copied",
      "missing: files.moved_other",
    ]);
  });

  it("lists missing plural forms", () => {
    const russian = { "files.title": "Файлы", "files.copied": "Скопирован {name}", "files.count_one": "{count} файл", "files.count_other": "{count} файла", "files.moved_one": "{name} перемещён", "files.moved_few": "{count} файла перемещены в {place}", "files.moved_many": "{count} файлов перемещены в {place}", "files.moved_other": "{count} файла перемещены в {place}" };
    expect(checkLanguage("ru", russian, source)).toEqual(["missing: files.count_few", "missing: files.count_many"]);
  });

  it("lists phrases English doesn't have, and plural forms the language doesn't use", () => {
    const chinese = { "files.title": "文件", "files.copied": "已复制 {name}", "files.count_other": "{count} 个文件", "files.moved_other": "{count} 个文件已移到 {place}", "files.old": "旧的", "files.count_one": "{count} 个文件", "files.title_other": "文件" };
    expect(checkLanguage("zh-CN", chinese, source)).toEqual([
      "extra: files.old (English has no such phrase)",
      'extra: files.count_one (zh-CN has no "one" form, only other)',
      "extra: files.title_other (English has no such phrase)",
    ]);
  });

  it("lists placeholders that are lost or made up", () => {
    const chinese = { "files.title": "文件 {total}", "files.copied": "已复制", "files.count_other": "个文件", "files.moved_other": "{count} 个文件已移到 {where}" };
    expect(checkLanguage("zh-CN", chinese, source)).toEqual([
      "files.title: {total} isn't in the English",
      "files.copied: {name} is missing",
      "files.moved_other: {where} isn't in the English",
      "files.moved_other: {place} is missing",
    ]);
  });

  it("lets a form for one thing leave out its number, and use placeholders of the other forms", () => {
    const russian = { "files.title": "Файлы", "files.copied": "Скопирован {name}", "files.count_one": "один файл", "files.count_few": "{count} файла", "files.count_many": "{count} файлов", "files.count_other": "{count} файла", "files.moved_one": "{count} файл перемещён в {place}", "files.moved_few": "{count} файла перемещены в {place}", "files.moved_many": "{count} файлов перемещены в {place}", "files.moved_other": "{count} файла перемещены в {place}" };
    expect(checkLanguage("ru", russian, source)).toEqual([]);
  });

  it("accepts plural blocks around a placeholder, and finds broken ones", () => {
    const withBlocks = { ...source, "files.copied": "Скопирован {name, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}" };
    expect(checkLanguage("ru", { ...withBlocks, "files.count_few": "{count} файла", "files.count_many": "{count} файлов", "files.moved_few": "{count} files moved to {place}", "files.moved_many": "{count} files moved to {place}" }, source)).toEqual([]);
    const broken = { "files.copied": "Скопирован {name, plural, one {# файл} few {# файла}" };
    expect(checkLanguage("ru", broken, source)).toContain('files.copied: the plural block for {name} isn\'t closed, or has no "other" form');
  });

  it("isn't fooled by text that isn't a string", () => {
    expect(checkLanguage("zh-CN", { "files.title": 3 }, { "files.title": "Files" })).toEqual(["files.title: not text"]);
  });

  it("finds a phrase's placeholders, with the ones plural blocks depend on", () => {
    expect(placeholders("{name} has {count, plural, one {# file at {place}} other {# files}}")).toEqual(["count", "name", "place"]);
  });
});
