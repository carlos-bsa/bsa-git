// The words the interface shows, in the language chosen in Settings (or the system's).
//
// Every phrase has a key, and its English is in locales/en.json; each other language has
// a file of its own next to it, with the same keys. A phrase a language doesn't have yet
// shows in English. Placeholders are written {name}, and a phrase that depends on a number
// has a form for each of the language's plural categories: key_one, key_other, and in
// some languages key_few, key_many, key_two or key_zero (see locales/README.md).
//
// The language is read once, before the interface is drawn (see main.tsx), so phrases
// worked out when a module loads are in it too; choosing another one reloads the window.

import english from "./locales/en.json";
import { LANGUAGES, type Language } from "./languages";

/** A language's phrases, by key. */
export type Messages = Record<string, string>;

type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";
type EnglishKey = keyof typeof english;
type BaseKey<K> = K extends `${infer Base}_${PluralCategory}` ? Base : K;
/** A phrase's key: one in en.json, or, for a phrase with plural forms, the part before `_one`. */
export type MessageKey = BaseKey<EnglishKey>;

/** What can fill a placeholder: nothing shows for null, undefined, true and false. */
export type Value = string | number | boolean | null | undefined;
export type Params = Record<string, Value>;

/** The setting: a language's code, or "system" for the system's language. */
export const LANGUAGE_KEY = "forgegit.language";
export const SYSTEM = "system";
export const ENGLISH = "en";

const ENGLISH_MESSAGES: Messages = english;
const englishRules = new Intl.PluralRules(ENGLISH);

let current = ENGLISH;
let messages: Messages = ENGLISH_MESSAGES;
let rules = englishRules;
let formats: string | undefined;

// Each other language's file, loaded only when it's the one in use.
const files = import.meta.glob<Messages>(["./locales/*.json", "!./locales/en.json"], { import: "default" });
const codeOf = (path: string) => path.replace(/^.*\//, "").replace(/\.json$/, "");
const loaders = new Map(Object.entries(files).map(([path, load]) => [codeOf(path), load]));

/** The languages there's a file for, English first. */
export function availableLanguages(): Language[] {
  return LANGUAGES.filter((language) => language.code === ENGLISH || loaders.has(language.code));
}

/** The language in use, like "en" or "zh-CN". */
export function language(): string {
  return current;
}

/**
 * The locale for dates and numbers: the system's when it's in the same language (so
 * English keeps the system's way of writing dates, British or American), else the language's.
 */
export function locale(): string | undefined {
  return formats;
}

/** The phrase `key`, with its placeholders filled in, in the language in use. */
export function t(key: MessageKey, params?: Params): string {
  const text = plurals(phrase(key, params?.count), (name) => numberIn(params?.[name]));
  return fill(text, (name) => (params && name in params ? show(name, params[name]) : null));
}

/** A placeholder's value as a number, for the plural forms written in a phrase. */
export function numberIn(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/** The text a phrase's key stands for, before its placeholders are filled in. */
export function phrase(key: string, count?: unknown): string {
  if (typeof count === "number" && `${key}_other` in ENGLISH_MESSAGES) {
    return (
      translated(`${key}_${rules.select(count)}`) ??
      translated(`${key}_other`) ??
      ENGLISH_MESSAGES[`${key}_${englishRules.select(count)}`] ??
      ENGLISH_MESSAGES[`${key}_other`]
    );
  }
  return translated(key) ?? ENGLISH_MESSAGES[key] ?? key;
}

/** The language's own text for `key`, if it has one: an empty one is one not made yet. */
function translated(key: string): string | undefined {
  if (messages === ENGLISH_MESSAGES) return undefined;
  const text = messages[key];
  return text === undefined || text === "" ? undefined : text;
}

const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** `text` with each {name} replaced by what `value` gives for it (left as it is for null). */
export function fill(text: string, value: (name: string) => string | null): string {
  return text.replace(PLACEHOLDER, (whole, name: string) => value(name) ?? whole);
}

/** The placeholders in `text`, like ["name", "count"], with those its plural forms depend on. */
export function placeholders(text: string): string[] {
  return [...[...text.matchAll(PLURAL_START)].map((match) => match[1]), ...[...text.matchAll(PLACEHOLDER)].map((match) => match[1])];
}

// A translation can choose words by a number anywhere in a phrase, as ICU messages do:
// "{files, plural, one {# файл} few {# файла} many {# файлов} other {# файла}}". Each form
// is picked by the language's plural rules (or "=0", "=1" for an exact number), and # is
// the number. English doesn't need them: its phrases have key_one and key_other instead.
const PLURAL_START = /\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*,\s*plural\s*,/g;
const FORM = /^\s*(=\d+|zero|one|two|few|many|other)\s*\{/;

/** `text` with each plural block replaced by its form for the number `numberOf` gives (its "other" without one). */
export function plurals(text: string, numberOf: (name: string) => number | undefined): string {
  if (!text.includes("plural")) return text;
  let out = "";
  let at = 0;
  for (const match of text.matchAll(PLURAL_START)) {
    const index = match.index ?? 0;
    if (index < at) continue;
    const block = pluralBlock(text, index + match[0].length);
    if (!block) continue;
    const count = numberOf(match[1]);
    const form = count === undefined ? block.forms.other : (block.forms[`=${count}`] ?? block.forms[rules.select(count)] ?? block.forms.other);
    out += text.slice(at, index) + (count === undefined ? form : form.split("#").join(count.toLocaleString(formats)));
    at = block.end;
  }
  return out + text.slice(at);
}

/** The forms of the plural block whose first form starts at `from`, and where the block ends; null if it's not written right. */
function pluralBlock(text: string, from: number): { forms: Record<string, string>; end: number } | null {
  const forms: Record<string, string> = {};
  let at = from;
  for (;;) {
    while (/\s/.test(text[at] ?? "")) at += 1;
    if (text[at] === "}") return "other" in forms ? { forms, end: at + 1 } : null;
    const form = FORM.exec(text.slice(at));
    if (!form) return null;
    at += form[0].length;
    const start = at;
    let depth = 1;
    while (at < text.length && depth > 0) {
      if (text[at] === "{") depth += 1;
      else if (text[at] === "}") depth -= 1;
      at += 1;
    }
    if (depth > 0) return null;
    forms[form[1]] = text.slice(start, at - 1);
  }
}

/** What's wrong with the plural blocks in `text`, if anything: for the tests of each language. */
export function pluralProblems(text: string): string[] {
  const problems: string[] = [];
  for (const match of text.matchAll(PLURAL_START)) {
    const block = pluralBlock(text, (match.index ?? 0) + match[0].length);
    if (!block) problems.push(`the plural block for {${match[1]}} isn't closed, or has no "other" form`);
  }
  return problems;
}

/** Items as a list in words: "a", "a and b", "a, b and c". */
export function list(items: readonly string[]): string {
  if (items.length < 2) return items[0] ?? "";
  return t("common.namesAndNames2", { names: items.slice(0, -1).join(t("common.listSeparator")), names2: items[items.length - 1] });
}

/**
 * The locale for dates and numbers that English shows a set way (like "Monday" and "3 Mar",
 * British-style, whatever the system's English is): `english` in English, else the language's.
 */
export function localeOr(english: string): string | undefined {
  return current === ENGLISH ? english : formats;
}

/** A value as it shows in a phrase: a count in the language's digits and separators. */
export function show(name: string, value: Value): string {
  if (value === null || value === undefined || typeof value === "boolean") return "";
  if (typeof value === "number") return name === "count" ? value.toLocaleString(formats) : String(value);
  return value;
}

/**
 * The language to use: the one chosen, when there's a file for it, else the first of the
 * system's languages there is one for (by language and script, so Traditional Chinese
 * isn't given Simplified), else English.
 */
export function pickLanguage(choice: string, system: readonly string[], available: readonly string[]): string {
  if (choice !== SYSTEM) {
    const chosen = available.find((code) => code.toLowerCase() === choice.toLowerCase());
    if (chosen) return chosen;
  }
  for (const tag of system) {
    const match = closest(tag, available);
    if (match) return match;
  }
  return ENGLISH;
}

/** The code in `available` closest to `tag`: the same one, else the same language and script. */
export function closest(tag: string, available: readonly string[]): string | null {
  const exact = available.find((code) => code.toLowerCase() === tag.toLowerCase());
  if (exact) return exact;
  const wanted = expand(tag);
  if (!wanted) return null;
  const same = available.filter((code) => {
    const other = expand(code);
    return other !== null && other.language === wanted.language && other.script === wanted.script;
  });
  return same.find((code) => expand(code)?.region === wanted.region) ?? same[0] ?? null;
}

/** A language tag's language, script and region, with the likely ones filled in ("zh-TW" is Traditional). */
function expand(tag: string): { language: string; script: string; region: string } | null {
  try {
    const full = new Intl.Locale(tag).maximize();
    return { language: full.language, script: full.script ?? "", region: full.region ?? "" };
  } catch {
    return null;
  }
}

/** The setting: a language's code, or "system". */
export function storedChoice(): string {
  try {
    const raw = localStorage.getItem(LANGUAGE_KEY);
    const value: unknown = raw === null ? SYSTEM : JSON.parse(raw);
    return typeof value === "string" ? value : SYSTEM;
  } catch {
    return SYSTEM;
  }
}

/** The system's languages, most wanted first. */
export function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language].filter(Boolean);
}

/** Load the language the setting asks for (or the system's), before the interface is drawn. */
export async function startLanguage(): Promise<void> {
  const code = pickLanguage(storedChoice(), systemLanguages(), availableLanguages().map((language) => language.code));
  try {
    await setLanguage(code);
  } catch {
    // A file that can't be read leaves the interface in English.
    applyMessages(ENGLISH, ENGLISH_MESSAGES);
  }
}

/** Use language `code` from now on (loading its file). */
export async function setLanguage(code: string): Promise<void> {
  const load = loaders.get(code);
  applyMessages(code, load ? await load() : ENGLISH_MESSAGES);
}

/** Use `code`'s phrases from now on: for tests, and once its file is loaded. */
export function applyMessages(code: string, phrases: Messages): void {
  current = code;
  messages = phrases;
  rules = new Intl.PluralRules(code);
  const system = systemLanguages()[0];
  formats = system && sameLanguage(system, code) ? system : code === ENGLISH ? undefined : code;
  if (typeof document !== "undefined") document.documentElement.lang = code;
}

function sameLanguage(a: string, b: string): boolean {
  return a.split("-")[0].toLowerCase() === b.split("-")[0].toLowerCase();
}

/** Remember `choice` (a code, or "system") and reload the window in it. */
export function chooseLanguage(choice: string): void {
  try {
    localStorage.setItem(LANGUAGE_KEY, JSON.stringify(choice));
  } catch {
    // Without storage, the choice can't be kept.
  }
  window.location.reload();
}
