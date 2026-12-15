import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { CommitRow, FileChange, FileDiff } from "../api";
import { allOpen, FIRST_FILES, isOpen, lineCount, LONG_LINES, NO_FOLDS, stepTo, toggled, type Folds } from "../lib/commitChanges";
import { commitTargets, type DiffTarget } from "../lib/diffTargets";
import { loadDiff } from "../lib/fileDiffs";
import { changedPictures } from "../lib/embeddedPictures";
import { describeActor, useActorName } from "../lib/actorNames";
import { formatBytes, relativeTime, shortId } from "../lib/format";
import { useStoredState } from "../lib/settings";
import { languageFor } from "../lib/syntax";
import { Avatar } from "./Avatar";
import { DiffLines } from "./diff/DiffLines";
import { FileKindIcon } from "./FileKindIcon";
import { FILE_STATUS } from "./FileLine";
import { ChevronRightIcon, ExternalLinkIcon } from "./Icons";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { locale, t } from "../i18n";

interface Props {
  repoPath: string;
  commit: CommitRow;
  /** The files to show, in the order the Details tab lists them (narrowed by its filter). */
  files: FileChange[];
  /** How many files the commit changed, filter or not; undefined while they're read. */
  total: number | undefined;
  /** Reading the commit's files failed. */
  error?: string;
  /** The filter for a long list of files, when there is one. */
  filter?: ReactNode;
  /** Show a file's changes over the commit list, with everything that view has. */
  onOpenFile?: (file: FileChange) => void;
  /** Right-click on a file's name. */
  onFileMenu?: (file: FileChange, x: number, y: number) => void;
  /** Says what was copied from a file's changes, like "Copied 3 lines". */
  notify?: (text: string) => void;
}

/** The folds chosen for one commit: another one starts afresh. */
type FoldsOf = { id: string; folds: Folds; long: ReadonlySet<string>; drawn: number };

/**
 * The details panel's Changes tab: every file's changes in a commit (or stash), one after
 * another, each under its name, which stays at the top while its lines scroll by. A file
 * folds to its name and opens again with a click, or all of them at once. A file's changes
 * are read when it comes near the view, so a big commit shows quickly. [ and ] go to the
 * previous and next file.
 */
export function CommitChanges({ repoPath, commit, files, total, error, filter, onOpenFile, onFileMenu, notify }: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<FoldsOf>({ id: commit.id, folds: NO_FOLDS, long: new Set(), drawn: FIRST_FILES });
  const current = state.id === commit.id ? state : { id: commit.id, folds: NO_FOLDS, long: new Set<string>(), drawn: FIRST_FILES };
  const update = (change: Partial<FoldsOf>) => setState({ ...current, ...change });
  const count = total ?? 0;
  const targets = useMemo(() => commitTargets(commit.id, files, commit.kind === "stash"), [commit.id, commit.kind, files]);
  const shown = targets.slice(0, current.drawn);
  const everyOpen = allOpen(current.folds, targets.map((target) => target.file.path), count);

  // A new commit starts at its top.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [commit.id]);

  // [ and ] go to the previous and next file, unless a view over the commit list (a file's
  // changes, say) has the keys, or something is being typed.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "[" && event.key !== "]") return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const typing = (event.target as HTMLElement | null)?.closest?.("textarea, select, input, [contenteditable]");
      const above = document.querySelector('[role="menu"], [role="dialog"], [aria-modal="true"], .diff-view');
      const element = scroller.current;
      if (typing || above || !element) return;
      const top = element.getBoundingClientRect().top;
      const sections = [...element.querySelectorAll<HTMLElement>(".changes-file")];
      const index = stepTo(sections.map((section) => section.getBoundingClientRect().top - top), event.key === "]" ? 1 : -1);
      if (index === null) return;
      event.preventDefault();
      element.scrollTo({ top: element.scrollTop + sections[index].getBoundingClientRect().top - top });
      sections[index].querySelector<HTMLElement>(".changes-fold")?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const fileCount = t("count.file", { count });
  return (
    <div className="commit-changes" ref={scroller}>
      <div className="changes-commit">
        <div className="changes-summary" title={commit.summary}>
          {commit.summary}
        </div>
        <div className="changes-who">
          <Avatar name={commit.authorName} email={commit.authorEmail} size={18} />
          <span className="changes-author">{commit.authorName}</span>
          <span className="changes-when">{relativeTime(commit.time)}</span>
          <span className="changes-sha mono">{shortId(commit.id)}</span>
        </div>
      </div>
      <div className="changes-toolbar">
        <span className="changes-count">{total === undefined ? t("commitChanges.readingTheFiles") : fileCount}</span>
        <span className="spacer" />
        {targets.length > 0 && (
          <Button
            kind="outline"
            onClick={() => update({ folds: { all: !everyOpen, chosen: new Map() } })}
            title={everyOpen ? t("commitChanges.foldEveryFileToItsName") : t("commitChanges.openEveryFilesChanges")}
          >
            <span className="button-label">{everyOpen ? t("commitChanges.collapseAll") : t("commitChanges.expandAll")}</span>
          </Button>
        )}
      </div>
      {filter && <div className="changes-filter">{filter}</div>}
      {error ? (
        <div className="changes-message">{error}</div>
      ) : total === undefined ? (
        <Loader size={48} title={t("common.readingTheCommit")} />
      ) : total === 0 ? (
        <div className="changes-message muted">{t("commitChanges.noFileChanges")}</div>
      ) : (
        <>
          {shown.map((target) => (
            <FileChanges
              key={`${target.file.status}:${target.file.oldPath ?? ""}:${target.file.path}`}
              repoPath={repoPath}
              target={target}
              root={scroller}
              open={isOpen(current.folds, target.file.path, count)}
              onToggle={() => update({ folds: toggled(current.folds, target.file.path, count) })}
              showLong={current.long.has(target.file.path)}
              onShowLong={() => update({ long: new Set([...current.long, target.file.path]) })}
              onOpen={onOpenFile && (() => onOpenFile(target.file))}
              onMenu={onFileMenu && ((x, y) => onFileMenu(target.file, x, y))}
              notify={notify}
            />
          ))}
          {targets.length > shown.length && (
            <div className="changes-more">
              <Button kind="secondary" onClick={() => update({ drawn: current.drawn + FIRST_FILES })}>
                {t("commitChanges.showMinMoreOfTheCount", { min: Math.min(FIRST_FILES, targets.length - shown.length).toLocaleString(locale()), count: (targets.length - shown.length).toLocaleString(locale()) })}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** How far ahead of the view a file's changes are read: a screen or so. */
const AHEAD = "800px 0px";

function FileChanges(props: {
  repoPath: string;
  target: DiffTarget;
  /** What scrolls: a file's changes are read as they come near what's shown of it. */
  root: RefObject<HTMLDivElement | null>;
  open: boolean;
  onToggle: () => void;
  /** Its changes are long, and were asked for anyway. */
  showLong: boolean;
  onShowLong: () => void;
  onOpen?: () => void;
  onMenu?: (x: number, y: number) => void;
  notify?: (text: string) => void;
}) {
  const { repoPath, target, root, open } = props;
  const { file } = target;
  const section = useRef<HTMLElement>(null);
  const [ignoreWhitespace] = useStoredState("diff.ignoreWhitespace", false);
  // Read once it has come near the view, open.
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = section.current;
    if (!open || near || !element) return;
    const observer = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setNear(true), { root: root.current, rootMargin: AHEAD });
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, near, root]);
  const key = JSON.stringify([target.source, file.path, file.oldPath, ignoreWhitespace]);
  const [loaded, setLoaded] = useState<{ key: string; diff: FileDiff | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!near) return;
    let current = true;
    loadDiff(repoPath, target, ignoreWhitespace)
      .then((diff) => current && setLoaded({ key, diff, error: null }))
      .catch((e) => current && setLoaded({ key, diff: null, error: String(e) }));
    return () => {
      current = false;
    };
    // The key says everything about what's read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, key, repoPath]);
  const diff = loaded?.key === key ? loaded.diff : null;
  const error = loaded?.key === key ? loaded.error : null;

  const status = FILE_STATUS[file.status];
  const actor = useActorName(file.path);
  const actorName = actor && (actor.label ?? actor.class);
  const slash = file.path.lastIndexOf("/");
  const name = actorName ?? file.path.slice(slash + 1);
  const dir = actor && actorName ? [actor.label && actor.class, actor.level].filter(Boolean).join(" · ") : slash >= 0 ? file.path.slice(0, slash) : "";
  const title = `${file.oldPath ? `${status.label}: ${file.oldPath} → ${file.path}` : `${status.label}: ${file.path}`}${actor && actorName ? `\n${describeActor(actor)}` : ""}`;
  const lines = !diff || diff.binary || diff.tooLarge || diff.submodule || diff.media ? null : diff;
  const pictures = useMemo(() => (lines ? { changes: changedPictures(lines.hunks), path: file.path } : undefined), [lines, file.path]);
  return (
    <section ref={section} className={`changes-file${open ? " open" : ""}`} aria-label={t("commitChanges.changesToFilepath", { filePath: file.path })}>
      <div
        className="changes-file-head"
        onContextMenu={
          props.onMenu &&
          ((event) => {
            event.preventDefault();
            props.onMenu?.(event.clientX, event.clientY);
          })
        }
      >
        <button className="changes-fold" aria-expanded={open} onClick={props.onToggle} title={`${title}\n${open ? t("commitChanges.clickToFoldIt") : t("commitChanges.clickToShowItsChanges")}`}>
          <ChevronRightIcon size={13} />
          <span className="file-status" style={{ color: `var(--${status.role})`, background: `rgb(var(--${status.role}-rgb) / 0.14)` }}>
            <span className="chip-text">{status.letter}</span>
          </span>
          <FileKindIcon path={file.path} size={13} />
          <span className={`changes-name${actorName ? " actor" : ""}`}>{name}</span>
          {dir && (
            <span className="changes-dir">
              <bdi>{dir}</bdi>
            </span>
          )}
        </button>
        {lines && (
          <span className="diff-stats">
            <span className="added">+{lines.additions}</span> <span className="removed">−{lines.deletions}</span>
          </span>
        )}
        {props.onOpen && (
          <Button kind="icon" onClick={props.onOpen} title={t("commitChanges.openOverTheCommitListWith")} aria-label={t("commitChanges.openNameOverTheCommitList", { name })}>
            <ExternalLinkIcon size={13} />
          </Button>
        )}
      </div>
      {open && (
        <div className="changes-body">
          {error ? (
            <div className="changes-note">{t("commitChanges.couldntReadTheChangesError", { error })}</div>
          ) : !diff ? (
            <div className="changes-note muted">{t("commitChanges.readingTheChanges")}</div>
          ) : diff.submodule ? (
            <WholeFile onOpen={props.onOpen}>{t("commitChanges.theSubmoduleMovedToAnotherCommit")}</WholeFile>
          ) : diff.media ? (
            <WholeFile onOpen={props.onOpen}>{MEDIA[diff.media.kind]}</WholeFile>
          ) : diff.binary || diff.tooLarge ? (
            <WholeFile onOpen={props.onOpen}>{sizes(diff)}</WholeFile>
          ) : diff.hunks.length === 0 ? (
            <div className="changes-note muted">{ignoreWhitespace ? t("commitChanges.onlyWhitespaceChanged") : t("commitChanges.noChangesToShowOnlyThe")}</div>
          ) : lineCount(diff) > LONG_LINES && !props.showLong ? (
            <div className="changes-note">
              <span>{t("commitChanges.linecountLinesOfChanges", { lineCount: lineCount(diff).toLocaleString(locale()) })}</span>
              <Button kind="link" onClick={props.onShowLong}>
                {t("commitChanges.showThem")}
              </Button>
            </div>
          ) : (
            <DiffLines hunks={diff.hunks} language={languageFor(file.path)} wrap pictures={pictures} notify={props.notify} />
          )}
        </div>
      )}
    </section>
  );
}

const MEDIA: Record<NonNullable<FileDiff["media"]>["kind"], string> = {
  image: t("commitChanges.aPictureShownBeforeAndAfter"),
  audio: t("commitChanges.aSoundPlayedBeforeAndAfter"),
  video: t("commitChanges.aVideoPlayedBeforeAndAfter"),
  model: t("commitChanges.a3dModelShownBeforeAnd"),
};

/** A file that isn't shown line by line: its sizes before and after. */
function sizes(diff: FileDiff): string {
  const what = diff.tooLarge ? t("commitChanges.tooLongToShowLineBy") : t("commitChanges.notText");
  if (diff.sizeBefore === null && diff.sizeAfter === null) return `${what}.`;
  if (diff.sizeBefore === null) return `${what}: ${formatBytes(diff.sizeAfter ?? 0)}.`;
  if (diff.sizeAfter === null) return t("commitChanges.whatItWasSize", { what, size: formatBytes(diff.sizeBefore) });
  return `${what}: ${formatBytes(diff.sizeBefore)} → ${formatBytes(diff.sizeAfter)}.`;
}

/** What a file is, when it's shown whole over the commit list, and a button to show it there. */
function WholeFile({ children, onOpen }: { children: ReactNode; onOpen?: () => void }) {
  return (
    <div className="changes-note">
      <span>{children}</span>
      {onOpen && (
        <Button kind="link" onClick={onOpen}>
          {t("commitChanges.openIt")}
        </Button>
      )}
    </div>
  );
}
