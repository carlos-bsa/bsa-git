import { useCallback, useEffect, useState } from "react";
import { speedSettings, type Action, type SpeedSettings, type SpeedUp } from "../api";
import type { SettingRow } from "./SettingsDialog";
import { localeOr, t } from "../i18n";

/** git's speed-ups for big repositories, in a repository's settings: each on or off. */
export function useSpeedRows(path: string, run: (action: Action) => Promise<boolean>): SettingRow[] {
  const [settings, setSettings] = useState<SpeedSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    speedSettings(path)
      .then(setSettings)
      .catch(() => setSettings(null));
  }, [path]);
  useEffect(load, [load]);
  if (!settings) return [{ kind: "loading", label: t("common.readingTheSettings") }];

  const apply = async (action: Action) => {
    setBusy(true);
    await run(action);
    setBusy(false);
    load();
  };
  const toggle = (which: SpeedUp, value: boolean) => apply({ kind: "setSpeedUp", which, on: value });
  const allOn = settings.fileWatcher !== false && settings.untrackedCache && settings.commitGraph && settings.maintenance;
  const files = settings.files.toLocaleString(localeOr("en-US"));
  const rows: SettingRow[] = [
    {
      kind: "custom",
      label: settings.big ? t("speedSettingsRows.filesFilesBigEnoughForGits", { files }) : t("speedSettingsRows.filesFilesQuickEnoughWithoutGits", { files }),
      hint: t("speedSettingsRows.gitLeavesThemOffByDefault"),
      content: allOn ? null : (
        <button className={settings.big ? "primary-small-button" : "outline-button"} onClick={() => apply({ kind: "speedUpAll" })} disabled={busy}>
          {settings.big ? t("speedSettingsRows.turnThemAllOn") : <span className="button-label">{t("speedSettingsRows.turnThemAllOn")}</span>}
        </button>
      ),
    },
  ];
  if (settings.fileWatcher !== null) {
    rows.push({
      kind: "toggle",
      label: t("speedSettingsRows.watchFilesForChanges"),
      hint: t("speedSettingsRows.gitsFileWatcherLookingForChanges"),
      value: settings.fileWatcher,
      set: (value) => toggle("fileWatcher", value),
      disabled: busy,
    });
  } else {
    rows.push({
      kind: "custom",
      label: t("speedSettingsRows.watchFilesForChanges"),
      hint: t("speedSettingsRows.gitsOwnFileWatcherIsOn", { value: settings.gitVersion || t("speedSettingsRows.anOlderGit") }),
      content: null,
    });
  }
  rows.push(
    {
      kind: "toggle",
      label: t("speedSettingsRows.rememberWhereNewFilesCanBe"),
      hint: t("speedSettingsRows.lookingForNewFilesSkipsFolders"),
      value: settings.untrackedCache,
      set: (value) => toggle("untrackedCache", value),
      disabled: busy,
    },
    {
      kind: "toggle",
      label: t("speedSettingsRows.commitGraph"),
      hint: t("speedSettingsRows.anIndexOfTheHistoryThe"),
      value: settings.commitGraph,
      set: (value) => toggle("commitGraph", value),
      disabled: busy,
    },
    {
      kind: "toggle",
      label: t("speedSettingsRows.tidyUpInTheBackground"),
      hint: t("speedSettingsRows.gitsMaintenanceEveryHourItFetches"),
      value: settings.maintenance,
      set: (value) => toggle("maintenance", value),
      disabled: busy,
    },
  );
  return rows;
}
