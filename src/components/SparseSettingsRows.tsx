import { useCallback, useEffect, useState } from "react";
import { sparseSettings, type Action, type SparseSettings } from "../api";
import type { SettingRow } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/** Whether `folder` is inside one of `chosen` (so choosing it too changes nothing). */
function inside(folder: string, chosen: ReadonlySet<string>): boolean {
  return [...chosen].some((other) => other !== folder && folder.startsWith(`${other}/`));
}

/** The folders to check out: without those inside another one chosen. */
export function foldersToCheckOut(chosen: ReadonlySet<string>): string[] {
  return [...chosen].filter((folder) => !inside(folder, chosen)).sort();
}

/**
 * Which folders are checked out, in a repository's settings: all of them, or only some
 * (a sparse checkout), changed after cloning.
 */
export function useSparseRows(path: string, run: (action: Action) => Promise<boolean>): SettingRow[] {
  const [settings, setSettings] = useState<SparseSettings | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    sparseSettings(path)
      .then((found) => {
        setSettings(found);
        setChosen(new Set(found.folders));
      })
      .catch(() => setSettings(null));
  }, [path]);
  useEffect(load, [load]);
  if (!settings) return [{ kind: "loading", label: t("common.readingTheSettings") }];

  const apply = async (folders: string[]) => {
    setBusy(true);
    await run({ kind: "setSparseFolders", folders });
    setBusy(false);
    load();
  };
  const wanted = foldersToCheckOut(chosen);
  const unchanged = settings.sparse && wanted.join("\n") === [...settings.folders].sort().join("\n");
  const toggle = (folder: string) =>
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return next;
    });

  const rows: SettingRow[] = [
    {
      kind: "custom",
      label: settings.sparse ? t("sparseSettingsRows.onlySomeFoldersAreCheckedOut") : t("sparseSettingsRows.everyFolderIsCheckedOut"),
      hint: settings.sparse
        ? t("sparseSettingsRows.valueAndTheFilesAtThe", { value: settings.folders.join(", ") || t("common.none"), value2: settings.partial ? t("sparseSettingsRows.filesInTheOtherFoldersArent") : "" })
        : t("sparseSettingsRows.toWorkOnPartOfA"),
      content: settings.sparse ? (
        <Button kind="outline" onClick={() => apply([])} disabled={busy}>
          <span className="button-label">{t("sparseSettingsRows.checkOutEverything")}</span>
        </Button>
      ) : null,
    },
  ];
  if (settings.sparse && !settings.cone) {
    rows.push({
      kind: "custom",
      label: t("sparseSettingsRows.checkedOutByPatterns"),
      hint: t("sparseSettingsRows.thisRepositorysSparseCheckoutUsesPatterns"),
      content: null,
    });
    return rows;
  }
  if (settings.available.length === 0) return rows;
  rows.push({
    kind: "custom",
    label: t("sparseSettingsRows.foldersToCheckOut"),
    hint: settings.partial || settings.sparse ? t("sparseSettingsRows.foldersYouAddAreDownloadedAnd") : t("sparseSettingsRows.foldersYouTakeAwayLeaveYour"),
    content: (
      <div className="sparse-folders" role="group" aria-label={t("sparseSettingsRows.foldersToCheckOut")}>
        {settings.available.map((folder) => {
          const covered = inside(folder.path, chosen);
          return (
            <label key={folder.path} className={`checkbox sparse-folder${folder.nested ? " nested" : ""}`}>
              <input type="checkbox" checked={covered || chosen.has(folder.path)} disabled={covered || busy} onChange={() => toggle(folder.path)} />
              <span className="mono">{folder.nested ? folder.path.slice(folder.path.indexOf("/") + 1) : folder.path}</span>
            </label>
          );
        })}
      </div>
    ),
  });
  rows.push({
    kind: "custom",
    label: "",
    hint: wanted.length > 0 ? t("sparseSettingsRows.foldersAndTheFilesAtThe", { folders: t("count.folder", { count: wanted.length }) }) : undefined,
    content: (
      <Button kind="primary" onClick={() => apply(wanted)} disabled={busy || wanted.length === 0 || unchanged}>
        {busy ? t("sparseSettingsRows.checkingOut") : t("sparseSettingsRows.checkOutOnlyThese")}
      </Button>
    ),
  });
  return rows;
}
