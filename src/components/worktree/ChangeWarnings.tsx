import type { Action, FileChange, FileChecks, Lock } from "../../api";
import { describeNameProblem } from "../../lib/fileNames";
import { metaPhrase } from "../../lib/unityMeta";
import { formatBytes } from "../../lib/format";
import { baseName } from "../../lib/paths";
import { LockIcon, WarningIcon } from "../Icons";
import { Button } from "../ui/Button";
import { t } from "../../i18n";
import { tx } from "../../i18n/rich";

/** "*.umap" for "Content/Maps/Level.umap"; the path itself for a file without an extension. */
export function lfsPattern(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `*${name.slice(dot)}` : path;
}

interface Props {
  staged: FileChange[];
  unstaged: FileChange[];
  lockOf: (path: string) => Lock | undefined;
  /** Big files outside Git LFS and lockable files among the changes. */
  checks: FileChecks | null;
  /** The repository's server supports locking. */
  canLock: boolean;
  busy: boolean;
  run: (action: Action) => void;
}

/**
 * What to know before committing: changed files someone else has locked (pushing them
 * will be refused), big files that would go into git itself (with buttons to track them
 * with Git LFS), and lockable files nobody has locked yet.
 */
export function ChangeWarnings({ staged, unstaged, lockOf, checks, canLock, busy, run }: Props) {
  const lockedByOthers = [...staged, ...unstaged].filter((file) => {
    const lock = lockOf(file.path);
    return lock && !lock.mine;
  });
  const lockHolders = [...new Set(lockedByOthers.map((file) => lockOf(file.path)!.owner || t("common.someoneElse")))];
  // Grouped by the LFS pattern that would catch them.
  const large = checks?.large ?? [];
  const stagedPaths = new Set(staged.map((file) => file.path));
  const patterns = [...new Set(large.map((file) => lfsPattern(file.path)))];
  const unlocked = canLock ? (checks?.lockable ?? []).filter((path) => !lockOf(path)) : [];
  const names = checks?.names ?? [];
  const metas = checks?.metas ?? [];
  return (
    <>
    {metas.length > 0 && (
      <div className="file-warning large" role="status">
        <WarningIcon size={14} />
        <div>
          <div>
            {t("changeWarnings.countUnityMetaFilesAreMissing", { count: metas.length })}
          </div>
          <ul className="file-warning-list">
            {metas.slice(0, 6).map((problem) => (
              <li key={problem.path} title={problem.path}>
                {tx(metaPhrase(problem.problem), { name: <strong>{baseName(problem.path)}</strong> })}
              </li>
            ))}
            {metas.length > 6 && <li>{t("changeWarnings.andMores", { mores: t("count.more", { count: metas.length - 6 }) })}</li>}
          </ul>
        </div>
      </div>
    )}
    {names.length > 0 && (
      <div className="file-warning large" role="status">
        <WarningIcon size={14} />
        <div>
          <div>
            {t("changeWarnings.countNewFilesNamesWontWork", { count: names.length })}
          </div>
          <ul className="file-warning-list">
            {names.slice(0, 6).map((problem) => (
              <li key={problem.path} title={problem.path}>
                <strong>{baseName(problem.path)}</strong>: {describeNameProblem(problem)}
              </li>
            ))}
            {names.length > 6 && <li>{t("common.andMorefiles", { moreFiles: t("count.moreFile", { count: names.length - 6 }) })}</li>}
          </ul>
        </div>
      </div>
    )}
    {lockedByOthers.length > 0 && (
      <div className="lock-warning" role="status">
        <LockIcon size={13} />
        <span>
          {tx("changeWarnings.valueYouWontBeAbleTo", { count: lockedByOthers.length, value: lockedByOthers.length === 1 ? (
            <>
              {tx("changeWarnings.popIsLockedByLockholders", { pop: <strong>{lockedByOthers[0].path.split("/").pop()}</strong>, lockHolders: lockHolders[0] })}
            </>
          ) : (
            <>
              {t("changeWarnings.changedfilesAreLockedByLockholders", { changedFiles: t("count.changedFile", { count: lockedByOthers.length }), lockHolders: lockHolders.join(", ") })}
            </>
          ) })}
        </span>
      </div>
    )}
    {large.length > 0 && (
      <div className="file-warning large" role="status">
        <WarningIcon size={14} />
        <div>
          <div>
            {tx("changeWarnings.valueCommittedLikeThisEveryoneWho", { count: large.length, value: large.length === 1 ? (
              <>
                {tx("changeWarnings.basenameSizeIsntStoredWithGit", { baseName: <strong>{baseName(large[0].path)}</strong>, size: formatBytes(large[0].size) })}
              </>
            ) : (
              <>
                {t("changeWarnings.largecountBigFilesSizeArentStored", { largeCount: large.length, size: formatBytes(large.reduce((sum, file) => sum + file.size, 0)) })}
              </>
            ) })}
          </div>
          <div className="file-warning-actions">
            {patterns.map((pattern) => (
              <Button
                key={pattern}
                kind="outline" size="small"
                disabled={busy}
                onClick={() =>
                  run({
                    kind: "trackWithLfs",
                    patterns: [pattern],
                    paths: large.filter((file) => lfsPattern(file.path) === pattern && stagedPaths.has(file.path)).map((file) => file.path),
                  })
                }
              >
                {t("changeWarnings.trackPatternWithLfs", { pattern })}
              </Button>
            ))}
          </div>
        </div>
      </div>
    )}
    {unlocked.length > 0 && (
      <div className="file-warning lockable" role="status">
        <LockIcon size={14} />
        <div>
          <div>
            {tx("changeWarnings.valueCanBeLockedAndNobody", { count: unlocked.length, value: unlocked.length === 1 ? <strong>{baseName(unlocked[0])}</strong> : t("changeWarnings.unlockedcountFilesYouChanged", { unlockedCount: unlocked.length }) })}
          </div>
          <div className="file-warning-actions">
            <Button kind="outline" size="small" disabled={busy} onClick={() => run({ kind: "lockFiles", paths: unlocked })}>
              {t("changeWarnings.lockCountFiles", { count: unlocked.length })}
            </Button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
