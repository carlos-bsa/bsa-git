/** A language the interface can be shown in. */
export interface Language {
  /** Its code, which is also its file's name in locales/: "en", "zh-CN", "ru". */
  code: string;
  /** Its name in itself, as its speakers write it: "English", "简体中文", "Русский". */
  name: string;
  /** Its name in English, shown beside it: "Chinese (Simplified)". */
  english: string;
}

/**
 * Every language there's a file for in locales/. Add a language here when its file is
 * added (the tests check the two match). English is the source, and always there.
 */
export const LANGUAGES: Language[] = [
  { code: "en", name: "English", english: "English" },
  { code: "fr", name: "Français", english: "French" },
  { code: "ru", name: "Русский", english: "Russian" },
  { code: "zh-CN", name: "简体中文", english: "Chinese (Simplified)" },
];
