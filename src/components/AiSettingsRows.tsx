import { useEffect, useState } from "react";
import { aiForgetKey, aiKey, aiModels, aiSaveKey, asAppError, type AiKey, type AiModels, type AiProvider, type MessageStyle } from "../api";
import { KEY_PAGES, LOCAL_ADDRESS, PROVIDERS, STYLES, useAiSettings, withProvider } from "../lib/ai";
import type { SettingRow } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

const COMPANY: Record<AiProvider, string> = { anthropic: "Anthropic", openai: "OpenAI", gemini: t("aiSettingsRows.google"), local: t("aiSettingsRows.theServer") };

/**
 * Settings → AI: writing commit messages with AI, with your own key. Off until it's turned
 * on; then which provider (or a server on this computer), the key, kept by git's credential
 * helper, the model (from the provider's own list), and how messages are written.
 */
export function useAiRows(open: boolean): SettingRow[] {
  const { on, setOn, setup, setSetup, style, setStyle } = useAiSettings();
  const local = setup.provider === "local";
  // Which key and models: the provider's, or for a server on this computer, its address's.
  const where = `${setup.provider}|${local ? setup.address : ""}`;
  const [key, setKey] = useState<AiKey | null>(null);
  const [typed, setTyped] = useState("");
  const [saving, setSaving] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [models, setModels] = useState<AiModels | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [address, setAddress] = useState(setup.address);
  useEffect(() => setAddress(setup.address), [setup.address]);

  useEffect(() => {
    setKey(null);
    setKeyError(null);
    setTyped("");
    if (!open || !on) return;
    let current = true;
    aiKey(setup)
      .then((found) => current && setKey(found))
      .catch(() => current && setKey({ kept: false, ends: null }));
    return () => {
      current = false;
    };
    // `where` stands for the provider and the server's address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, on, where]);

  // The list comes from the provider, so it needs the key (a server on this computer may not).
  const ready = key !== null && (key.kept || local);
  useEffect(() => {
    setModels(null);
    setModelsError(null);
    if (!open || !on || !ready) return;
    let current = true;
    aiModels(setup)
      .then((found) => current && setModels(found))
      .catch((reason) => current && setModelsError(asAppError(reason).message));
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, on, ready, where, key?.ends]);

  const rows: SettingRow[] = [
    {
      kind: "toggle",
      label: t("aiSettingsRows.writeCommitMessagesWithAi"),
      hint: t("aiSettingsRows.aSparkleInTheCommitSummary"),
      value: on,
      set: setOn,
    },
  ];
  if (!on) return rows;

  const save = async () => {
    setSaving(true);
    setKeyError(null);
    try {
      setKey(await aiSaveKey(setup, typed));
      setTyped("");
    } catch (reason) {
      setKeyError(asAppError(reason).message);
    }
    setSaving(false);
  };
  const page = KEY_PAGES[setup.provider];
  const picked = models?.models.find((model) => model.id === models.picked);
  const chosenListed = !setup.model || models?.models.some((model) => model.id === setup.model);

  rows.push({
    kind: "select",
    label: t("aiSettingsRows.provider"),
    hint: t("aiSettingsRows.claudeOpenaiOrGeminiWithYour"),
    value: setup.provider,
    options: PROVIDERS.map((provider) => ({ value: provider.value, label: provider.label })),
    set: (value) => setSetup(withProvider(setup, value as AiProvider)),
  });
  if (local) {
    rows.push({
      kind: "custom",
      label: t("aiSettingsRows.serversAddress"),
      hint: t("aiSettingsRows.ollamasIsHttpLocalhost11434V1"),
      content: (
        <input
          className="text-input settings-input"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          onBlur={() => address.trim() !== setup.address && setSetup({ ...setup, address: address.trim(), model: "" })}
          onKeyDown={(event) => event.key === "Enter" && (event.target as HTMLInputElement).blur()}
          placeholder={LOCAL_ADDRESS}
          spellCheck={false}
          autoCapitalize="off"
          aria-label={t("aiSettingsRows.serversAddress")}
        />
      ),
    });
  }
  rows.push(
    key?.kept
      ? {
          kind: "custom",
          label: t("aiSettingsRows.apiKey"),
          hint: t("aiSettingsRows.theOneEndingInValueKept", { value: key.ends ?? "…" }),
          content: (
            <Button
              kind="outline"
              onClick={async () => {
                await aiForgetKey(setup).catch(() => {});
                setKey({ kept: false, ends: null });
              }}
            >
              {t("aiSettingsRows.forgetIt")}
            </Button>
          ),
        }
      : {
          kind: "custom",
          label: local ? t("aiSettingsRows.apiKeyIfItNeedsOne") : t("aiSettingsRows.apiKey"),
          hint:
            key === null
              ? t("common.checking")
              : t("aiSettingsRows.valueItsCheckedWithCompanyThen", { value: page ? t("aiSettingsRows.madeAtReplace", { replace: page.replace("https://", "") }) : "", COMPANY: COMPANY[setup.provider] }),
          content: (
            <form
              className="ai-key-form"
              onSubmit={(event) => {
                event.preventDefault();
                void save();
              }}
            >
              <input
                className="text-input settings-input"
                type="password"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder={setup.provider === "anthropic" ? t("aiSettingsRows.skAnt") : setup.provider === "openai" ? "sk-…" : setup.provider === "gemini" ? t("aiSettingsRows.aiza") : t("aiSettingsRows.optional")}
                disabled={key === null}
                aria-label={t("aiSettingsRows.apiKey")}
              />
              <Button type="submit" kind="primary" disabled={saving || !typed.trim()}>
                {saving ? t("common.checking") : t("common.save")}
              </Button>
              {keyError && <p className="review-error">{keyError}</p>}
            </form>
          ),
        },
  );
  rows.push({
    kind: "select",
    label: t("aiSettingsRows.model"),
    hint: modelsError
      ? t("aiSettingsRows.couldntListTheModelsModelserror", { modelsError })
      : !ready
        ? t("aiSettingsRows.addTheKeyFirstTheList")
        : models === null
          ? t("aiSettingsRows.askingForTheList")
          : t("aiSettingsRows.automaticIsTheNewestOfThe"),
    value: setup.model,
    options: [
      { value: "", label: picked ? t("aiSettingsRows.automaticPickedname", { pickedName: picked.name }) : t("aiSettingsRows.automatic") },
      ...(chosenListed ? [] : [{ value: setup.model, label: setup.model }]),
      ...(models?.models ?? []).map((model) => ({ value: model.id, label: model.name })),
    ],
    set: (value) => setSetup({ ...setup, model: value }),
    disabled: models === null,
  });
  rows.push(
    {
      kind: "select",
      label: t("aiSettingsRows.style"),
      hint: t("aiSettingsRows.howMessagesAreWrittenTheMenu"),
      value: style,
      options: STYLES.map((choice) => ({ value: choice.value, label: choice.label })),
      set: (value) => setStyle(value as MessageStyle),
    },
    {
      kind: "custom",
      label: t("aiSettingsRows.whatsSent"),
      hint: t("aiSettingsRows.onlyYourStagedChangesOnlyWhen"),
      content: null,
    },
  );
  return rows;
}
