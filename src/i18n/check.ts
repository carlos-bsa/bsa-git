// Checking a language's file against English, for the tests (see locales.test.ts): what's
// missing, what's there that English doesn't have, and placeholders that don't match.

import { placeholders, pluralProblems, type Messages } from "./index";

const PLURAL_FORM = /^(.*)_(zero|one|two|few|many|other)$/;

/** A phrase of English's: whether it has plural forms, and the placeholders of each. */
interface Phrase {
  plural: boolean;
  /** Each form's placeholders, by form ("" for a phrase without plural forms). */
  forms: Map<string, Set<string>>;
  /** Placeholders any form has. */
  allowed: Set<string>;
}

/** English's phrases, by key (the part before `_one` for one with plural forms). */
export function phrasesOf(english: Messages): Map<string, Phrase> {
  const phrases = new Map<string, Phrase>();
  for (const [key, text] of Object.entries(english)) {
    const form = PLURAL_FORM.exec(key);
    const name = form ? form[1] : key;
    const found = new Set(placeholders(text));
    const phrase = phrases.get(name) ?? { plural: Boolean(form), forms: new Map<string, Set<string>>(), allowed: new Set<string>() };
    phrase.forms.set(form ? form[2] : "", found);
    for (const each of found) phrase.allowed.add(each);
    phrases.set(name, phrase);
  }
  return phrases;
}

/**
 * The placeholders a translation's form must keep: English's for the same form (its "other"
 * for forms English doesn't have); for "one", only those every English form has, as some
 * languages use it for 21 and 31 too. A plural phrase's form can leave out its number.
 */
function required(phrase: Phrase, form: string): Set<string> {
  const all = [...phrase.forms.values()];
  const wanted =
    form === "one" ? new Set([...all[0]].filter((name) => all.every((each) => each.has(name)))) : new Set(phrase.forms.get(form) ?? phrase.forms.get("other") ?? all[0]);
  if (phrase.plural) wanted.delete("count");
  return wanted;
}

/** The plural forms language `code` has, like ["one", "few", "many", "other"] for Russian (in that order). */
export function pluralForms(code: string): string[] {
  const forms: string[] = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
  return ORDER.filter((form) => forms.includes(form));
}

const ORDER = ["zero", "one", "two", "few", "many", "other"];

/** The keys a complete file for language `code` has: each phrase, and each plural form it uses. */
export function keysFor(code: string, english: Messages): string[] {
  const forms = pluralForms(code);
  return [...phrasesOf(english)].flatMap(([key, phrase]) => (phrase.plural ? forms.map((form) => `${key}_${form}`) : [key]));
}

/** What's wrong with `messages`, language `code`'s file, compared with English: one line each. */
export function checkLanguage(code: string, messages: Record<string, unknown>, english: Messages): string[] {
  const phrases = phrasesOf(english);
  const forms = pluralForms(code);
  const problems: string[] = [];
  for (const key of keysFor(code, english)) {
    if (!(key in messages) || messages[key] === "") problems.push(`missing: ${key}`);
  }
  for (const [key, text] of Object.entries(messages)) {
    const form = PLURAL_FORM.exec(key);
    const phrase = form && phrases.get(form[1])?.plural ? phrases.get(form[1]) : phrases.get(key);
    if (!phrase || (phrase.plural && !form)) {
      problems.push(`extra: ${key} (English has no such phrase)`);
      continue;
    }
    if (form && phrase.plural && !forms.includes(form[2])) {
      problems.push(`extra: ${key} (${code} has no "${form[2]}" form, only ${forms.join(", ")})`);
      continue;
    }
    if (typeof text !== "string") {
      problems.push(`${key}: not text`);
      continue;
    }
    const found = new Set(placeholders(text));
    for (const name of found) if (!phrase.allowed.has(name)) problems.push(`${key}: {${name}} isn't in the English`);
    for (const name of required(phrase, form && phrase.plural ? form[2] : "")) {
      if (!found.has(name)) problems.push(`${key}: {${name}} is missing`);
    }
    for (const problem of pluralProblems(text)) problems.push(`${key}: ${problem}`);
  }
  return problems;
}
