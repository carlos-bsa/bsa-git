import { useState } from "react";
import { exportSettingsToRepository, importSettingsFromRepository } from "../api";
import { useStoredState } from "../lib/settings";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { t } from "../i18n";

/** The repository the settings were last exported to or imported from. */
const REPOSITORY_KEY = "settings.repository";

interface Props {
  mode: "export" | "import";
  /** The settings to export, as JSON text. */
  contents: () => string;
  /** Imported settings, as JSON text, to apply. */
  onImported: (text: string) => void;
  onDone: (message: string) => void;
  onCancel: () => void;
}

/**
 * Export the settings to a git repository of your own, or import them from one: just its
 * link, any computer. Your git does the work, with its own sign-in.
 */
export function SettingsRepositoryDialog({ mode, contents, onImported, onDone, onCancel }: Props) {
  const [saved, setSaved] = useStoredState(REPOSITORY_KEY, "");
  const [url, setUrl] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const exporting = mode === "export";

  const go = async () => {
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    try {
      if (exporting) {
        const message = await exportSettingsToRepository(url.trim(), contents());
        setSaved(url.trim());
        onDone(message);
      } else {
        const text = await importSettingsFromRepository(url.trim());
        setSaved(url.trim());
        onImported(text);
      }
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={exporting ? t("settingsRepositoryDialog.exportYourSettingsToARepository") : t("settingsRepositoryDialog.importSettingsFromARepository")}
      className="settings-repository-window"
      busy={busy}
      error={error}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={() => void go()} disabled={busy || !url.trim()}>
            {busy ? (exporting ? t("settingsRepositoryDialog.exporting") : t("settingsRepositoryDialog.importing")) : exporting ? t("settingsRepositoryDialog.export") : t("settingsRepositoryDialog.import")}
          </Button>
        </>
      }
    >
      <p className="settings-repository-lead">
        {exporting
          ? t("settingsRepositoryDialog.forgeGitCommitsYourSettingsToThe")
          : t("settingsRepositoryDialog.forgeGitReadsForgeGitSettingsJson")}
      </p>
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void go();
        }}
      >
        <Field label={t("common.repository")}>
          <input
            className="text-input"
            value={url}
            onChange={(event) => {
              setUrl(event.target.value);
              setError(null);
            }}
            placeholder="https://github.com/you/forgegit-settings.git"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            autoFocus
            disabled={busy}
          />
        </Field>
      </form>
      {exporting && (
        <p className="hint">
          {t("settingsRepositoryDialog.keepTheRepositoryPrivateYourSettings")}
        </p>
      )}
    </Dialog>
  );
}
