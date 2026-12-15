// Commit messages written with AI: the settings, and the words about what was written.
import type { AiProvider, AiSetup, MessageStyle, WrittenMessage } from "../api";
import { useStoredState } from "./settings";
import { locale, t } from "../i18n";

/** The Settings section with these settings, to open it at. */
export const AI_SECTION = "AI";

/** Ollama's address, the likeliest server on this computer (the backend's default too). */
export const LOCAL_ADDRESS = "http://localhost:11434/v1";

export const DEFAULT_SETUP: AiSetup = { provider: "anthropic", model: "", address: "" };

export const PROVIDERS: { value: AiProvider; label: string; detail: string }[] = [
  { value: "anthropic", label: t("ai.anthropicClaude"), detail: t("ai.yourAnthropicApiKey") },
  { value: "openai", label: "OpenAI", detail: t("ai.yourOpenaiApiKey") },
  { value: "gemini", label: t("ai.googleGemini"), detail: t("ai.yourGoogleAiStudioKey") },
  { value: "local", label: t("ai.onThisComputer"), detail: t("ai.ollamaLmStudioOrAnotherServer") },
];

export const STYLES: { value: MessageStyle; label: string; detail: string }[] = [
  { value: "repository", label: t("ai.likeThisRepositorysMessages"), detail: t("ai.inTheStyleOfItsLast") },
  { value: "conventional", label: t("ai.conventionalCommit"), detail: t("ai.featFixDocs") },
  { value: "summary", label: t("ai.summaryOnly"), detail: t("ai.oneLineNoDescription") },
];

/** Where each provider's keys are made, for the hint by the key. */
export const KEY_PAGES: Record<AiProvider, string | null> = {
  anthropic: "https://console.anthropic.com/settings/keys",
  openai: "https://platform.openai.com/api-keys",
  gemini: "https://aistudio.google.com/apikey",
  local: null,
};

/** The AI settings, the same everywhere they're used (Settings and the commit box). */
export function useAiSettings() {
  const [on, setOn] = useStoredState("ai.on", false);
  const [setup, setSetup] = useStoredState<AiSetup>("ai.setup", DEFAULT_SETUP);
  const [style, setStyle] = useStoredState<MessageStyle>("ai.style", "repository");
  // The offer in the commit box was answered (set up, or not now): it isn't made again.
  const [offered, setOffered] = useStoredState("ai.offered", false);
  return { on, setOn, setup, setSetup, style, setStyle, offered, setOffered };
}

/** Another provider: its models aren't the last one's, so the model goes back to the one picked. */
export function withProvider(setup: AiSetup, provider: AiProvider): AiSetup {
  return provider === setup.provider ? setup : { ...setup, provider, model: "" };
}

/** The line under the message: who wrote it, from what. */
export function writtenNote(written: WrittenMessage): string {
  const named = written.leftOut.length;
  if (written.files === 0) return t("ai.writtenByByFromTheNames", { by: written.by, stagedFiles: t("count.stagedFile", { count: named }) });
  const more = named > 0 ? t("ai.andNamedMoreByNameOnly", { named: named.toLocaleString(locale()) }) : "";
  return t("ai.writtenByByFromStagedfilesMore", { by: written.by, stagedFiles: t("count.stagedFile", { count: written.files }), more });
}

/** The same line's tooltip: what wasn't sent whole. */
export function writtenDetail(written: WrittenMessage): string {
  const parts: string[] = [];
  if (written.leftOut.length > 0) parts.push(t("ai.sentByNameOnlyNotWhats", { leftOut: written.leftOut.join(", ") }));
  if (written.shortened) parts.push(t("ai.longChangesWereCutShortBefore"));
  return parts.join(" ") || t("ai.onlyTheStagedChangesWereSent");
}
