import { isUnityYaml, type Action, type DiffSource, type FileChange, type Lock, type Overlap } from "../../api";
import { FileLine } from "../FileLine";
import { PlusIcon } from "../Icons";
import { Button } from "../ui/Button";
import { t } from "../../i18n";
import { tx } from "../../i18n/rich";

interface Props {
  conflicted: FileChange[];
  /** What the two sides are called, like "main" and "feat/x". */
  mine: string;
  theirs: string;
  busy: boolean;
  lockOf: (path: string) => Lock | undefined;
  onFileMenu: (file: FileChange, x: number, y: number, source: DiffSource) => void;
  onOpen: (file: FileChange, source: DiffSource) => void;
  isShown: (path: string, source: DiffSource) => boolean;
  run: (action: Action, options?: { quiet?: boolean }) => void;
  elsewhereOf?: (path: string) => Overlap | undefined;
  /** Unity's Smart Merge (UnityYAMLMerge), in a Unity project where it's found. */
  smartMerge?: string | null;
}

/** Conflicted files, each resolved by keeping one side's whole version (best for files that can't be merged), or fixed by hand and staged. */
const SOURCE: DiffSource = { kind: "unstaged" };

export function ConflictList({ conflicted, mine, theirs, busy, lockOf, onFileMenu, onOpen, isShown, run, elsewhereOf, smartMerge }: Props) {
  const resolve = (paths: string[], keep: "mine" | "theirs") => run({ kind: "resolveConflicts", paths, keep });
  return (
    <section className="files conflicts">
      <h3>
        {tx("conflictList.conflictsFiles", { files: <span className="hint">{t("count.file", { count: conflicted.length })}</span> })}
        <span className="spacer" />
        <Button kind="link" onClick={() => resolve(conflicted.map((file) => file.path), "mine")} disabled={busy} title={t("conflictList.keepMineSVersionOfEvery", { mine })}>
          {t("conflictList.allMine")}
        </Button>
        <Button kind="link" onClick={() => resolve(conflicted.map((file) => file.path), "theirs")} disabled={busy} title={t("conflictList.takeTheirsSVersionOfEvery", { theirs })}>
          {t("conflictList.allTheirs")}
        </Button>
      </h3>
      <div className="conflict-help">
        {t("conflictList.pickAWholeVersionOfEach", { value: smartMerge && conflicted.some((file) => isUnityYaml(file.path)) && t("conflictList.scenesAndPrefabsCanBeMerged") })}
      </div>
      <ul className="file-list">
        {conflicted.map((file) => (
          <FileLine
            key={file.path}
            file={file}
            lock={lockOf(file.path)}
            elsewhere={elsewhereOf?.(file.path)}
            onContextMenu={(file, x, y) => onFileMenu(file, x, y, SOURCE)}
            onOpen={(file) => onOpen(file, SOURCE)}
            shown={isShown(file.path, SOURCE)}
            choices={[
              ...(smartMerge && isUnityYaml(file.path)
                ? [
                    {
                      label: t("conflictList.smartMerge"),
                      title: t("conflictList.mergeBothVersionsWithUnitysSmart"),
                      onClick: () => run({ kind: "unitySmartMerge", file: file.path, tool: smartMerge }),
                      disabled: busy,
                    },
                  ]
                : []),
              { label: t("conflictList.mine"), title: t("conflictList.keepMineSVersion", { mine }), onClick: () => resolve([file.path], "mine"), disabled: busy },
              { label: t("conflictList.theirs"), title: t("conflictList.takeTheirsSVersion", { theirs }), onClick: () => resolve([file.path], "theirs"), disabled: busy },
            ]}
            action={{
              label: t("conflictList.stageMarkAsResolved"),
              icon: <PlusIcon size={13} />,
              onClick: () => run({ kind: "stage", paths: [file.path] }, { quiet: true }),
              disabled: busy,
            }}
          />
        ))}
      </ul>
    </section>
  );
}
