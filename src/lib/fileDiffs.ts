import { fileDiff, type FileDiff } from "../api";
import { diffs } from "./diffCache";
import type { DiffTarget } from "./diffTargets";

/** Your own changes, which change as you work: read each time, never kept. */
export const isLive = (target: DiffTarget) => target.source.kind === "staged" || target.source.kind === "unstaged";

/**
 * A file's changes, kept for going back to them, or got ready before they're shown (in
 * lib/diffCache.ts). A picture stored with Git LFS that couldn't be read (not downloaded, and
 * no way to download it now) is read again next time.
 */
export function loadDiff(repoPath: string, target: DiffTarget, ignoreWhitespace: boolean): Promise<FileDiff> {
  const load = () => fileDiff(repoPath, target.source, target.file.path, target.file.oldPath ?? undefined, ignoreWhitespace);
  if (isLive(target)) return load();
  const key = JSON.stringify([repoPath, target.source, target.file.path, target.file.oldPath, ignoreWhitespace]);
  const status = target.file.status;
  const whole = (diff: FileDiff) =>
    !diff.lfs || !diff.media || ((status === "added" || diff.media.before !== null) && (status === "deleted" || diff.media.after !== null));
  return diffs.get(key, load, whole);
}

/** Get a file's changes ready, and its pictures decoded, so showing them is quick. */
export function getReady(repoPath: string, target: DiffTarget, ignoreWhitespace: boolean) {
  if (isLive(target)) return;
  loadDiff(repoPath, target, ignoreWhitespace).then(
    (diff) => {
      if (diff.media?.kind !== "image") return;
      for (const url of [diff.media.before, diff.media.after]) {
        if (!url) continue;
        const picture = new Image();
        picture.src = url;
        picture.decode().catch(() => {});
      }
    },
    () => {},
  );
}
