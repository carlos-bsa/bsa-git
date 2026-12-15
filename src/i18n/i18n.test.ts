import { afterEach, describe, expect, it } from "vitest";
import { createElement, isValidElement, type ReactElement } from "react";
import english from "./locales/en.json";
import { applyMessages, closest, ENGLISH, fill, language, list, locale, localeOr, phrase, pickLanguage, placeholders, pluralProblems, plurals, show, SYSTEM, t, type Messages } from "./index";
import { languageChoices } from "./choices";
import { tx } from "./rich";

// Phrases for a made-up Russian file: only some of English's, as a file being worked on.
const RUSSIAN: Messages = {
  "common.cancel": "Отмена",
  "count.file_one": "{count} файл",
  "count.file_few": "{count} файла",
  "count.file_many": "{count} файлов",
  "count.file_other": "{count} файла",
  // Only the forms for many, so the rest come from "other".
  "count.commit_many": "{count} коммитов",
  "count.commit_other": "{count} коммита",
  "welcome.openingName": "",
  "common.namesAndNames2": "{names} и {names2}",
  "operationBar.abortName": "Прервать {name}",
  "checkSummary.someOfAllFailed": "{some, plural, one {# из {all} не прошла} other {# из {all} не прошли}}",
};

afterEach(() => applyMessages(ENGLISH, english));

describe("t", () => {
  it("gives a phrase's English, with its placeholders filled in", () => {
    expect(t("common.cancel")).toBe("Cancel");
    expect(t("operationBar.abortName", { name: "rebase" })).toBe("Abort rebase");
  });

  it("leaves out nothing, and shows nothing for no value", () => {
    expect(t("operationBar.abortName")).toBe("Abort {name}");
    expect(t("operationBar.abortName", { name: null })).toBe("Abort ");
    expect(t("operationBar.abortName", { name: undefined })).toBe("Abort ");
    expect(t("operationBar.abortName", { name: false })).toBe("Abort ");
  });

  it("picks English's form for the number", () => {
    expect(t("count.file", { count: 1 })).toBe("1 file");
    expect(t("count.file", { count: 0 })).toBe("0 files");
    expect(t("count.file", { count: 2 })).toBe("2 files");
    expect(t("count.file", { count: 1200 })).toBe(`${(1200).toLocaleString()} files`);
  });

  it("uses a phrase's plural blocks, in English too", () => {
    expect(t("branchSync.someOfYourCommitsAreInIt", { count: 2, rest: 1 })).toBe("2 of your commits are in its version, and 1 isn't");
    expect(t("branchSync.someOfYourCommitsAreInIt", { count: 1, rest: 3 })).toBe("1 of your commits is in its version, and 3 aren't");
  });

  it("gives back a key English doesn't have", () => {
    expect(phrase("no.suchPhrase")).toBe("no.suchPhrase");
  });
});

describe("another language", () => {
  it("is used for the phrases it has, and English for the rest", () => {
    applyMessages("ru", RUSSIAN);
    expect(language()).toBe("ru");
    expect(t("common.cancel")).toBe("Отмена");
    expect(t("operationBar.abortName", { name: "rebase" })).toBe("Прервать rebase");
    expect(t("common.close")).toBe("Close");
  });

  it("counts an empty phrase as one not made yet", () => {
    applyMessages("ru", RUSSIAN);
    expect(t("welcome.openingName", { name: "app" })).toBe("Opening app");
  });

  it("picks the language's own form for the number", () => {
    applyMessages("ru", RUSSIAN);
    expect([1, 2, 5, 11, 21, 22, 25].map((count) => t("count.file", { count }))).toEqual(["1 файл", "2 файла", "5 файлов", "11 файлов", "21 файл", "22 файла", "25 файлов"]);
  });

  it("falls back to its own other form, then to English's", () => {
    applyMessages("ru", RUSSIAN);
    expect(t("count.commit", { count: 5 })).toBe("5 коммитов");
    expect(t("count.commit", { count: 3 })).toBe("3 коммита");
    expect(t("count.commit", { count: 1 })).toBe("1 коммита");
    expect(t("count.branch", { count: 1 })).toBe("1 branch");
    expect(t("count.branch", { count: 3 })).toBe("3 branches");
  });

  it("chooses words by any number in a phrase", () => {
    applyMessages("ru", RUSSIAN);
    expect(t("checkSummary.someOfAllFailed", { some: 1, all: "5 проверок" })).toBe("1 из 5 проверок не прошла");
    expect(t("checkSummary.someOfAllFailed", { some: 3, all: "5 проверок" })).toBe("3 из 5 проверок не прошли");
    expect(t("checkSummary.someOfAllFailed", { some: 21, all: "25 проверок" })).toBe("21 из 25 проверок не прошла");
  });

  it("has one form for every number in Chinese", () => {
    applyMessages("zh-CN", { "count.file_other": "{count} 个文件" });
    expect(t("count.file", { count: 1 })).toBe("1 个文件");
    expect(t("count.file", { count: 3 })).toBe("3 个文件");
  });

  it("puts the page in its language", () => {
    applyMessages("zh-CN", {});
    expect(language()).toBe("zh-CN");
    expect(localeOr("en-GB")).toBe(locale());
  });
});

describe("plural blocks", () => {
  const block = "{n, plural, =0 {no files} one {# file} other {# files}} here";
  const number = (value: number | undefined) => () => value;

  it("pick the form for the number, an exact one first", () => {
    expect(plurals(block, number(0))).toBe("no files here");
    expect(plurals(block, number(1))).toBe("1 file here");
    expect(plurals(block, number(4))).toBe("4 files here");
  });

  it("use the other form without a number", () => {
    expect(plurals(block, number(undefined))).toBe("# files here");
  });

  it("keep placeholders inside them for later", () => {
    expect(plurals("{n, plural, one {# file in {place}} other {# files in {place}}}", number(2))).toBe("2 files in {place}");
  });

  it("leave text without them alone, and a broken one as it is", () => {
    expect(plurals("{count} files", number(2))).toBe("{count} files");
    expect(plurals("{n, plural, one {# file}", number(2))).toBe("{n, plural, one {# file}");
  });

  it("are checked", () => {
    expect(pluralProblems(block)).toEqual([]);
    expect(pluralProblems("{n, plural, one {# file}}")).toEqual(['the plural block for {n} isn\'t closed, or has no "other" form']);
    expect(pluralProblems("{n, plural, one {# file} other {# files}")).toHaveLength(1);
  });

  it("count as placeholders", () => {
    expect(placeholders(block)).toEqual(["n"]);
    expect(placeholders("{name}: {count}")).toEqual(["name", "count"]);
  });
});

describe("fill and show", () => {
  it("fill each placeholder", () => {
    expect(fill("{a} and {b}, {a}", (name) => name.toUpperCase())).toBe("A and B, A");
    expect(fill("{a} and {b}", (name) => (name === "a" ? "x" : null))).toBe("x and {b}");
  });

  it("show a count in the language's digits, and other values as they are", () => {
    expect(show("count", 12345)).toBe((12345).toLocaleString());
    expect(show("year", 2026)).toBe("2026");
    expect(show("name", "maya")).toBe("maya");
    expect(show("name", null)).toBe("");
  });
});

describe("list", () => {
  it("says items in words", () => {
    expect(list([])).toBe("");
    expect(list(["main"])).toBe("main");
    expect(list(["main", "dev"])).toBe("main and dev");
    expect(list(["main", "dev", "docs"])).toBe("main, dev and docs");
  });

  it("in the language's words", () => {
    applyMessages("ru", { ...RUSSIAN, "common.listSeparator": ", " });
    expect(list(["main", "dev", "docs"])).toBe("main, dev и docs");
    applyMessages("zh-CN", { "common.namesAndNames2": "{names}和{names2}", "common.listSeparator": "、" });
    expect(list(["main", "dev", "docs"])).toBe("main、dev和docs");
  });
});

describe("choosing a language", () => {
  const available = ["en", "zh-CN", "ru", "pt-BR"];

  it("uses the one chosen, when there's a file for it", () => {
    expect(pickLanguage("ru", ["en-US"], available)).toBe("ru");
    expect(pickLanguage("RU", ["en-US"], available)).toBe("ru");
  });

  it("else the first of the system's languages there's one for", () => {
    expect(pickLanguage(SYSTEM, ["de-DE", "ru-RU", "en-US"], available)).toBe("ru");
    expect(pickLanguage("fr", ["zh-CN"], available)).toBe("zh-CN");
    expect(pickLanguage(SYSTEM, ["de-DE"], available)).toBe("en");
    expect(pickLanguage(SYSTEM, [], available)).toBe("en");
  });

  it("matches by language and script, not region", () => {
    expect(closest("zh-Hans-SG", available)).toBe("zh-CN");
    expect(closest("zh", available)).toBe("zh-CN");
    expect(closest("pt-PT", available)).toBe("pt-BR");
    expect(closest("en-GB", available)).toBe("en");
    // Traditional Chinese isn't given Simplified.
    expect(closest("zh-TW", available)).toBeNull();
    expect(closest("zh-Hant", available)).toBeNull();
  });

  it("prefers the same region when there's a choice", () => {
    expect(closest("pt-PT", ["pt-BR", "pt-PT"])).toBe("pt-PT");
    expect(closest("pt", ["pt-PT", "pt-BR"])).toBe("pt-BR");
  });

  it("isn't thrown by a tag that isn't one", () => {
    expect(closest("not a language", available)).toBeNull();
    expect(pickLanguage(SYSTEM, ["???"], available)).toBe("en");
  });
});

describe("the pickers' choices", () => {
  const languages = [
    { code: "en", name: "English", english: "English" },
    { code: "zh-CN", name: "简体中文", english: "Chinese (Simplified)" },
    { code: "ru", name: "Русский", english: "Russian" },
  ];

  it("start with the system's language, then each language in its own words", () => {
    expect(languageChoices(languages, ["ru-RU"])).toEqual([
      { value: SYSTEM, label: "Same as the system", detail: "Русский" },
      { value: "en", label: "English", detail: "" },
      { value: "zh-CN", label: "简体中文", detail: "Chinese (Simplified)" },
      { value: "ru", label: "Русский", detail: "Russian" },
    ]);
  });

  it("say English for a system language there's no file for", () => {
    expect(languageChoices(languages, ["de-DE"])[0].detail).toBe("English");
  });
});

describe("tx", () => {
  it("puts elements where the phrase has them, each with a key", () => {
    const link = createElement("a", { href: "#" }, "Install Git Credential Manager");
    const parts = tx("common.gitHasNoCredentialHelperInstall", { install: link });
    expect(parts).toHaveLength(3);
    expect(parts[0]).toBe("Git has no credential helper, so there's nowhere safe to keep a token. ");
    expect(isValidElement(parts[1])).toBe(true);
    expect((parts[1] as ReactElement).key).toMatch(/^part-/);
    expect(parts[2]).toBe(" first.");
  });

  it("fills text placeholders first, braces and all", () => {
    const bold = createElement("strong", null, "main");
    const parts = tx("viewBanner.highlightingNamesCommits", { name: bold, focusedCount: 12 });
    expect(parts[0]).toBe("Highlighting ");
    expect(isValidElement(parts[1])).toBe(true);
    expect(parts[2]).toBe("'s commits (12 loaded).");
    expect(tx("operationBar.abortName", { name: "{odd}" })).toEqual(["Abort {odd}"]);
  });

  it("follows the language's order", () => {
    applyMessages("ru", { ...RUSSIAN, "viewBanner.highlightingNamesCommits": "Выделены коммиты {name} (загружено {focusedCount})." });
    const parts = tx("viewBanner.highlightingNamesCommits", { name: createElement("strong", null, "Роза"), focusedCount: 3 });
    expect(parts[0]).toBe("Выделены коммиты ");
    expect(parts[2]).toBe(" (загружено 3).");
  });
});
