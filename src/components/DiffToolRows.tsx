import { useState } from "react";
import { setDiffTool, type DiffToolSettings } from "../api";
import { diffToolsChanged, toolLabel, useDiffTools } from "../lib/diffTools";
import type { SettingRow } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Options {
  /** Only looked up while Settings is open. */
  open: boolean;
  repoPath: string | null;
  notify: (text: string) => void;
}

/** The commands' placeholders, for the "Custom command" field. */
const PLACEHOLDERS = { diff: t("diffToolRows.mytoolLocalRemote"), merge: t("diffToolRows.mytoolBaseLocalRemoteMerged") };

/**
 * Settings' "Diff and merge" rows: which tool opens a file's changes, and which one
 * resolves conflicts. They're git's own settings, so git uses them too.
 */
export function useDiffToolRows({ open, repoPath, notify }: Options): SettingRow[] {
  const settings = useDiffTools(repoPath, true, open);
  const [custom, setCustom] = useState<{ diff: string | null; merge: string | null }>({ diff: null, merge: null });
  if (!open) return [];
  if (!settings) return [{ kind: "custom", label: t("diffToolRows.lookingForTools"), content: null }];

  const save = (kind: "diff" | "merge", tool: string | null, command: string | null = null) =>
    setDiffTool(repoPath, kind === "merge", tool, command)
      .then((message) => {
        notify(message);
        setCustom((current) => ({ ...current, [kind]: null }));
        diffToolsChanged();
      })
      .catch((e) => notify(String(e)));

  const rows: SettingRow[] = [];
  for (const kind of ["diff", "merge"] as const) {
    rows.push(...toolRows(kind, settings, custom[kind], (draft) => setCustom((current) => ({ ...current, [kind]: draft })), save));
  }
  return rows;
}

function toolRows(
  kind: "diff" | "merge",
  settings: DiffToolSettings,
  draft: string | null,
  setDraft: (draft: string | null) => void,
  save: (kind: "diff" | "merge", tool: string | null, command?: string | null) => void,
): SettingRow[] {
  const current = kind === "diff" ? settings.diff : settings.merge;
  const command = kind === "diff" ? settings.diffCommand : settings.mergeCommand;
  const tools = settings.available.filter((tool) => tool[kind]);
  const options = [
    { value: "", label: t("diffToolRows.notChosen") },
    ...tools.map((tool) => ({ value: tool.name, label: tool.label })),
    ...(current && current !== "custom" && !tools.some((tool) => tool.name === current) ? [{ value: current, label: toolLabel(current) }] : []),
    { value: "custom", label: t("diffToolRows.aCommandOfMyOwn") },
  ];
  const editing = draft !== null || current === "custom";
  const rows: SettingRow[] = [
    {
      kind: "select",
      label: kind === "diff" ? t("diffToolRows.diffTool") : t("diffToolRows.mergeTool"),
      hint:
        kind === "diff"
          ? t("diffToolRows.opensAFilesChangesSideBy")
          : t("diffToolRows.resolvesAConflictedFileFromOpen"),
      value: draft !== null ? "custom" : (current ?? ""),
      options,
      set: (value) => {
        if (value === "custom") setDraft(command ?? "");
        else save(kind, value || null);
      },
    },
  ];
  if (editing) {
    const text = draft ?? command ?? "";
    rows.push({
      kind: "custom",
      label: t("diffToolRows.command"),
      hint: kind === "diff" ? t("diffToolRows.localAndRemoteAreTheTwo") : t("diffToolRows.mergedIsTheFileToResolve"),
      content: (
        <span className="settings-inline">
          <input
            className="text-input settings-input"
            value={text}
            placeholder={PLACEHOLDERS[kind]}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && text.trim() && save(kind, "custom", text)}
            spellCheck={false}
            aria-label={t("diffToolRows.commandForTheKindTool", { kind })}
          />
          <Button kind="outline" onClick={() => save(kind, "custom", text)} disabled={!text.trim() || (draft === null && current === "custom")}>
            <span className="button-label">{t("common.save")}</span>
          </Button>
        </span>
      ),
    });
  }
  return rows;
}
