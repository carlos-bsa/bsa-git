import { open } from "@tauri-apps/plugin-dialog";
import { useCallback, useEffect, useState } from "react";
import { unitySetup, type Action, type UnitySetup } from "../api";
import type { SettingRow } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/** "Unity 2022.3.10f1", from the editor's folder in a UnityYAMLMerge path, or the path. */
export function toolLabel(tool: string): string {
  const version = tool.split(/[\\/]/).find((part) => /^\d{4}\.\d+\.\d+[abfp]\d+$/.test(part) || /^\d{4,}\.\d+\.\d+/.test(part));
  return version ? `Unity ${version}` : tool;
}

/** The repository's Unity project (null when it has none) and Smart Merge's setup, loaded. */
export function useUnitySetup(path: string): [UnitySetup | null, () => void] {
  const [setup, setSetup] = useState<UnitySetup | null>(null);
  const load = useCallback(() => {
    unitySetup(path)
      .then((found) => setSetup(found.project ? found : null))
      .catch(() => setSetup(null));
  }, [path]);
  useEffect(load, [load]);
  return [setup, load];
}

/**
 * Unity's Smart Merge, in a Unity project's settings: whether scenes and prefabs merge
 * with it, which UnityYAMLMerge does it, and setting it up or turning it off. Null when
 * the repository has no Unity project.
 */
export function useUnityRows(path: string, run: (action: Action) => Promise<boolean>): SettingRow[] | null {
  const [setup, reload] = useUnitySetup(path);
  const [chosen, setChosen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!setup) return null;

  const tools = [chosen, setup.configuredTool, ...setup.tools].filter((each, index, all): each is string => Boolean(each) && all.indexOf(each) === index);
  const tool = chosen ?? setup.configuredTool ?? setup.tools[0] ?? null;
  const apply = async (action: Action) => {
    setBusy(true);
    await run(action);
    setBusy(false);
    reload();
  };
  const choose = async () => {
    const picked = await open({ multiple: false, directory: false, title: t("unitySettingsRows.chooseUnitysSmartMergeUnityyamlmerge") });
    if (typeof picked !== "string") return;
    // On macOS it's inside the editor's app.
    setChosen(picked.endsWith(".app") ? `${picked}/Contents/Tools/UnityYAMLMerge` : picked);
  };
  const where = t("unitySettingsRows.itComesWithTheUnityEditor");

  const rows: SettingRow[] = [
    {
      kind: "custom",
      label: setup.configured ? t("unitySettingsRows.scenesAndPrefabsMergeWithUnitys") : t("unitySettingsRows.scenesAndPrefabsMergeLineBy"),
      hint: setup.configured
        ? t("unitySettingsRows.valueConflictsInThemMostlyResolve", { value: setup.configuredTool ? t("unitySettingsRows.withToollabel", { toolLabel: toolLabel(setup.configuredTool) }) : "" })
        : t("unitySettingsRows.unitysSmartMergeMergesThemBy", { value: setup.editorVersion ? t("unitySettingsRows.thisProjectUsesUnityEditorversion", { editorVersion: setup.editorVersion }) : "" }),
      content: setup.configured ? (
        <Button kind="outline" onClick={() => apply({ kind: "removeUnityMerge" })} disabled={busy}>
          <span className="button-label">{t("unitySettingsRows.turnOff")}</span>
        </Button>
      ) : null,
    },
  ];
  rows.push({
    kind: "custom",
    label: t("unitySettingsRows.smartMergeProgram"),
    hint: tools.length === 0 ? t("unitySettingsRows.noneFoundWhereUnityHubInstalls", { where }) : t("unitySettingsRows.unityyamlmergeFromAnInstalledUnityEditor"),
    content: (
      <div className="unity-tool">
        {tools.length > 0 && (
          <select className="settings-select" value={tool ?? ""} onChange={(event) => setChosen(event.target.value)} aria-label={t("unitySettingsRows.smartMergeProgram")}>
            {tools.map((each) => (
              <option key={each} value={each} title={each}>
                {toolLabel(each)}
              </option>
            ))}
          </select>
        )}
        <Button kind="outline" onClick={() => void choose()} disabled={busy}>
          <span className="button-label">{t("common.choose")}</span>
        </Button>
      </div>
    ),
  });
  if (!setup.configured || (chosen && chosen !== setup.configuredTool)) {
    rows.push({
      kind: "custom",
      label: "",
      hint: t("unitySettingsRows.onlyForThisRepositoryOnThis"),
      content: (
        <Button
          kind="primary"
          disabled={busy || !tool}
          onClick={async () => {
            await apply({ kind: "setUpUnityMerge", tool: tool! });
            setChosen(null);
          }}
        >
          {setup.configured ? t("unitySettingsRows.useThisOne") : t("unitySettingsRows.setUpSmartMerge")}
        </Button>
      ),
    });
  }
  return rows;
}
