import { useState } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { readSettingsFile, saveSettingsFile } from "../api";
import { loadRecent } from "../lib/recent";
import { applySettings, collectSettings } from "../lib/settingsTransfer";
import type { SettingRow } from "./SettingsDialog";
import { SettingsRepositoryDialog } from "./SettingsRepositoryDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/** Every setting, as the JSON text that's exported. */
const exportedText = () => JSON.stringify(collectSettings(localStorage), null, 2);

/** Apply imported settings (JSON text) and start again with them. */
function applyImported(text: string, notify: (text: string) => void) {
  const result = applySettings(JSON.parse(text), localStorage, loadRecent().map((repo) => repo.path));
  notify(t("settingsTransferRow.importedSettingsValueStartingAgainWith", { settings: t("count.setting", { count: result.settings }), value: result.repositories ? t("settingsTransferRow.forRepositoriesHereToo", { repositories: t("count.repository", { count: result.repositories }) }) : "" }));
  // Everything reads its settings when it starts.
  window.setTimeout(() => window.location.reload(), 1200);
}

/** A button opening the window for exporting to, or importing from, a git repository. */
function RepositoryButton({ mode, notify }: { mode: "export" | "import"; notify: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button kind="outline" onClick={() => setOpen(true)}>
        <span className="button-label">{mode === "export" ? t("settingsTransferRow.exportToARepository") : t("settingsTransferRow.importFromARepository")}</span>
      </Button>
      {open && (
        <SettingsRepositoryDialog
          mode={mode}
          contents={exportedText}
          onImported={(text) => {
            setOpen(false);
            try {
              applyImported(text, notify);
            } catch (e) {
              notify(e instanceof Error ? e.message : String(e));
            }
          }}
          onDone={(message) => {
            setOpen(false);
            notify(message);
          }}
          onCancel={() => setOpen(false)}
        />
      )}
    </>
  );
}

/** Settings: exporting every setting to a file or a git repository, and importing them back (on another computer, say). */
export function settingsTransferRows(notify: (text: string) => void): SettingRow[] {
  const exportSettings = async () => {
    const file = await save({ title: t("settingsTransferRow.exportForgeGitsSettings"), defaultPath: "forgegit-settings.json", filters: [{ name: t("settingsTransferRow.settings"), extensions: ["json"] }] });
    if (!file) return;
    const text = exportedText();
    try {
      await saveSettingsFile(file, text);
      notify(t("settingsTransferRow.exportedSettings", { settings: t("count.setting", { count: Object.keys(JSON.parse(text).settings).length }) }));
    } catch (e) {
      notify(String(e));
    }
  };
  const importSettings = async () => {
    const file = await open({ title: t("settingsTransferRow.importForgeGitsSettings"), multiple: false, directory: false, filters: [{ name: t("settingsTransferRow.settings"), extensions: ["json"] }] });
    if (typeof file !== "string") return;
    try {
      applyImported(await readSettingsFile(file), notify);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };
  return [
    {
      kind: "custom",
      label: t("settingsTransferRow.exportYourSettings"),
      hint: t("settingsTransferRow.appearanceColumnsNoticesAndEachRepositorys"),
      content: (
        <div className="settings-buttons">
          <Button kind="outline" onClick={() => void exportSettings()}>
            <span className="button-label">{t("settingsTransferRow.exportToAFile")}</span>
          </Button>
          <RepositoryButton mode="export" notify={notify} />
        </div>
      ),
    },
    {
      kind: "custom",
      label: t("settingsTransferRow.importSettings"),
      hint: t("settingsTransferRow.exportedHereOrOnAnotherComputer"),
      content: (
        <div className="settings-buttons">
          <Button kind="outline" onClick={() => void importSettings()}>
            <span className="button-label">{t("settingsTransferRow.importFromAFile")}</span>
          </Button>
          <RepositoryButton mode="import" notify={notify} />
        </div>
      ),
    },
  ];
}
