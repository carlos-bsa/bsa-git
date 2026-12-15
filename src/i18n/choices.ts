import { availableLanguages, chooseLanguage, pickLanguage, storedChoice, SYSTEM, systemLanguages, t } from "./index";
import type { Language } from "./languages";

/** One choice in the language pickers: a language's code (or "system"), its name, and what's beside it. */
export interface LanguageChoice {
  value: string;
  /** The language's name in itself ("Русский"), or "Same as the system". */
  label: string;
  /** Its name in English ("Russian"), when that's different, or, for the system's, the language that is. */
  detail: string;
}

/** What the pickers offer: the system's language first, then each language there is. */
export function languageChoices(languages: Language[] = availableLanguages(), system: readonly string[] = systemLanguages()): LanguageChoice[] {
  const systemPick = pickLanguage(SYSTEM, system, languages.map((each) => each.code));
  const nameOf = (code: string) => languages.find((each) => each.code === code)?.name ?? code;
  return [
    { value: SYSTEM, label: t("language.sameAsTheSystem"), detail: nameOf(systemPick) },
    ...languages.map((each) => ({ value: each.code, label: each.name, detail: each.english === each.name ? "" : each.english })),
  ];
}

/** The setting as it's stored: a language's code, or "system". */
export function chosenLanguage(): string {
  const choice = storedChoice();
  return choice === SYSTEM || availableLanguages().some((each) => each.code === choice) ? choice : SYSTEM;
}

/** Choose a language (or "system"): the window reloads in it. Choosing the one in use does nothing. */
export function switchLanguage(choice: string): void {
  if (choice !== chosenLanguage()) chooseLanguage(choice);
}
