import { useEffect, useMemo, useRef, useState } from "react";
import { chosenIn, linesLabel, linesOf, NOTHING_CHOSEN, readAgain, type Chosen } from "../../lib/lineSelection";
import { languageFor } from "../../lib/syntax";
import type { Action, FileDiff, LineMode } from "../../api";
import type { CommitSteps, DiffTarget } from "../../lib/diffTargets";
import { getReady, loadDiff } from "../../lib/fileDiffs";
import { toolLabel, useDiffTools } from "../../lib/diffTools";
import { isTopView } from "../../lib/overlays";
import { useStoredState } from "../../lib/settings";
import { describeActor, useActorNames } from "../../lib/actorNames";
import { BlameIcon, ChevronDownIcon, ChevronLeftIcon, ChevronUpIcon, CloseIcon, ExternalLinkIcon, SplitIcon, WrapIcon } from "../Icons";
import { DiffBinary } from "./DiffBinary";
import { DiffMedia } from "./DiffMedia";
import { changedPictures } from "../../lib/embeddedPictures";
import { describeOwners, useCodeOwners } from "../../lib/codeOwners";
import { FileKindIcon } from "../FileKindIcon";
import { ConflictEditor } from "./ConflictEditor";
import { DiffLines, type LineNotes, type LinePicking } from "./DiffLines";
import { selectAllCode } from "./diffSelection";
import { ReviewThreads, type ReviewNotes } from "./ReviewThreads";
import { placeThreads, threadsOn, type ReviewThread } from "../../lib/reviewThreads";
import { DiffSubmodule } from "./DiffSubmodule";
import { Loader } from "../Loader";
import { Button } from "../ui/Button";
import { CommitBar } from "./CommitBar";
import { t } from "../../i18n";

interface Props {
  repoPath: string;
  /** The files to step through, and the one shown. */
  targets: DiffTarget[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
  /** For opening the diff or merge tool, and staging lines. Resolves once it's done. */
  run: (action: Action) => void | Promise<unknown>;
  /** Changes when the repository reloads: your changes are read again. */
  version: unknown;
  /** No diff (or merge) tool is set up: choose one, in Settings. */
  onChooseTool: () => void;
  /** What the two sides of a conflict are called, like "main" and "feature/sync". */
  sides: { mine: string; theirs: string };
  /** Show who changed each line of the file instead. */
  onBlame: (target: DiffTarget) => void;
  /** What these changes were opened from and go back to, like a pull request: shown before them, and Esc goes back too. */
  back?: { label: string; onBack: () => void };
  /** A pull request's review comments, when these are its changes: shown at their lines. */
  review?: ReviewNotes;
  /** A commit's files: which commit, and the way to the newer and older ones. */
  commits?: CommitSteps | null;
  /** Other files to get ready, besides the previous and next ones: the same file in the next commit. */
  nearby?: DiffTarget[];
  /** Says what was copied from the changes, like "Copied 3 lines". */
  notify?: (text: string) => void;
}

/** The narrowest the changes can be to show side by side. */
const SPLIT_MIN_WIDTH = 640;

/**
 * A file's changes over the commit list: text line by line, images side by side, other
 * files by their size. Esc closes, [ and ] go to the previous and next file, and for a
 * commit's file, Alt+↑ and Alt+↓ to the same file in the newer and older commit.
 */
export function DiffView({ repoPath, targets, index, onIndex, onClose, run, version, onChooseTool, sides, onBlame, back, review, commits, nearby, notify }: Props) {
  const view = useRef<HTMLElement>(null);
  const target = targets[index];
  const [ignoreWhitespace, setIgnoreWhitespace] = useStoredState("diff.ignoreWhitespace", false);
  const [split, setSplit] = useStoredState("diff.sideBySide", false);
  // Long lines wrapped to the width of the changes, rather than scrolled to.
  const [wrap, setWrap] = useStoredState("diff.wrap", false);
  // Side by side needs room for two columns of code: narrower, the changes show in one.
  const body = useRef<HTMLDivElement>(null);
  const [roomy, setRoomy] = useState(true);
  useEffect(() => {
    const element = body.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setRoomy(element.clientWidth >= SPLIT_MIN_WIDTH));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const [loaded, setLoaded] = useState<{ key: string; diff: FileDiff | null; error: string | null } | null>(null);
  /** Your own changes, which change as you work (rather than a commit's, or between two). */
  const live = target.source.kind === "staged" || target.source.kind === "unstaged";
  // An Unreal actor saved in its own file: named as it is in the editor.
  const source = target.source;
  const actorAt = source.kind === "commit" ? source.id : source.kind === "range" ? source.to : null;
  const actorFiles = useMemo(() => [target.file], [target.file]);
  const actor = useActorNames(repoPath, actorAt, source.kind === "range" ? source.from : null, actorFiles).get(target.file.path);
  const key = JSON.stringify([target.source, target.file.path, target.file.oldPath, ignoreWhitespace]);
  // Lines chosen to stage, unstage or discard (lib/lineSelection.ts), with the changes they
  // were chosen in.
  const [chosen, setChosen] = useState<Chosen>(NOTHING_CHOSEN);
  const selectedCount = useRef(0);

  useEffect(() => {
    let current = true;
    // Lines chosen in another file's changes are let go.
    setChosen((was) => (was.key === key ? was : NOTHING_CHOSEN));
    loadDiff(repoPath, target, ignoreWhitespace)
      .then((diff) => {
        if (!current) return;
        setLoaded({ key, diff, error: null });
        // Read again (coming back to the window, a file saved elsewhere, lines staged), the
        // chosen lines that are still there, just as they were, stay chosen.
        setChosen((was) => readAgain(was, key, diff.hunks));
      })
      .catch((e) => current && setLoaded({ key, diff: null, error: String(e) }));
    return () => {
      current = false;
    };
    // Your own changes are read again whenever the repository reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, repoPath, live ? version : null]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Typing in a text field (the whitespace checkbox doesn't count).
      const typing = (event.target as HTMLElement | null)?.closest?.('textarea, select, [contenteditable], input:not([type="checkbox"])');
      // Menus and dialogs over this one close first.
      const above = document.querySelector('[role="menu"], [role="dialog"], [aria-modal="true"]');
      // A view opened over these changes (a pull request) has the keys.
      if (typing || above || !isTopView(view.current)) return;
      // Ctrl+A (⌘A) here: all of the code, rather than every bit of text in the window.
      const mine = view.current?.contains(document.activeElement) || document.activeElement === document.body;
      const lines = view.current?.querySelector<HTMLElement>(".diff-lines");
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "a" && mine && lines) {
        selectAllCode(lines);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.metaKey || event.ctrlKey) return;
      // Alt+↑ and Alt+↓: the same file in the newer or older commit.
      const commitStep = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
      if (event.altKey) {
        if (!commits || !commitStep || event.shiftKey) return;
        commits.onStep(commitStep);
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      const step = event.key === "[" ? -1 : event.key === "]" ? 1 : 0;
      // Esc lets go of chosen lines first.
      if (event.key === "Escape" && selectedCount.current > 0) setChosen(NOTHING_CHOSEN);
      else if (event.key === "Escape") onClose();
      else if (step && targets[index + step]) onIndex(index + step);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    // Before the app's own shortcuts, so Esc closes this first.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, targets, onIndex, onClose, commits]);

  const diff = loaded?.key === key ? loaded.diff : null;
  const error = loaded?.key === key ? loaded.error : null;
  const selected = chosenIn(chosen, key, diff?.hunks ?? null);
  selectedCount.current = selected.size;
  const setSelected = (lines: Set<string>) => setChosen({ key, hunks: diff?.hunks ?? null, lines });

  // Once these are shown, the files likely next are got ready: the next and previous ones,
  // and the same file in the next commit.
  const shown = loaded?.key === key;
  useEffect(() => {
    if (!shown) return;
    for (const next of [targets[index + 1], targets[index - 1], ...(nearby ?? [])]) if (next) getReady(repoPath, next, ignoreWhitespace);
  }, [shown, targets, index, nearby, repoPath, ignoreWhitespace]);

  const [applying, setApplying] = useState(false);
  const side = target.source.kind === "staged" || target.source.kind === "unstaged" ? target.source.kind : null;
  /** Why lines can't be chosen here, if they can't. */
  const notPickable = !side
    ? null
    : target.file.status === "untracked"
      ? t("diffView.stageTheNewFileFirstThen")
      : target.file.status === "conflicted"
        ? t("diffView.resolveTheConflictFirst")
        : target.file.oldPath
          ? t("diffView.renamedFilesAreStagedWhole")
          : diff?.lfs
            ? t("diffView.filesStoredWithGitLfsAre")
            : ignoreWhitespace
              ? t("diffView.turnOffIgnoreWhitespaceToChoose")
              : null;
  const apply = async (mode: LineMode, keys: Iterable<string>) => {
    setApplying(true);
    try {
      await run({ kind: "applyLines", file: target.file.path, mode, ...linesOf(keys) });
    } finally {
      setApplying(false);
    }
  };
  const picking: LinePicking | undefined =
    side && !notPickable ? { side, selected, onSelect: setSelected, onApply: (mode, keys) => void apply(mode, keys), busy: applying } : undefined;
  const path = target.file.path;
  const slash = path.lastIndexOf("/");
  const conflicted = target.file.status === "conflicted";
  // SVGs and 3D models stored as text (OBJ, glTF) can show either way: as what they are,
  // or line by line.
  const [modelsAsText, setModelsAsText] = useStoredState("diff.modelsAsText", false);
  const [picturesAsText, setPicturesAsText] = useStoredState("diff.picturesAsText", false);
  const picture = diff?.media?.kind === "image";
  const [asText, setAsText] = picture ? [picturesAsText, setPicturesAsText] : [modelsAsText, setModelsAsText];
  const both = Boolean(diff?.media && diff.hunks.length > 0);
  const showMedia = Boolean(diff?.media && !(both && asText));
  const tools = useDiffTools(repoPath);
  const owners = useCodeOwners(repoPath, path);
  const tool = tools ? (conflicted ? tools.merge : tools.diff) : null;
  /** Open the file in the diff (or merge) tool, or choose one first. */
  const openInTool = () =>
    tools && !tool ? onChooseTool() : run(conflicted ? { kind: "openInMergeTool", path } : { kind: "openInDiffTool", source: target.source, path });
  const toolButton = tools && !tool ? t(conflicted ? "diffView.chooseAMergeTool" : "diffView.chooseADiffTool") : t("diffView.openInToollabel", { toolLabel: toolLabel(tool, conflicted ? "merge" : "diff") });
  // Pictures written into the text (data: URLs, notebook outputs): folded into labels, and
  // the ones that changed shown under their lines.
  const pictures = useMemo(() => (diff && !diff.media ? { changes: changedPictures(diff.hunks), path } : undefined), [diff, path]);
  // A pull request's review threads on this file: under their lines, or above the changes
  // when they're on lines that have changed since, or aren't shown.
  const threads = useMemo(() => (review ? threadsOn(review.comments, target.file.path) : []), [review, target.file.path]);
  const showsLines = Boolean(diff && !(conflicted && live) && !error && !diff.submodule && !showMedia && !diff.binary && !diff.tooLarge && diff.hunks.length > 0);
  const placed = useMemo(() => (diff && threads.length > 0 ? placeThreads(threads, showsLines ? diff.hunks : []) : null), [diff, threads, showsLines]);
  const notes: LineNotes | undefined = useMemo(
    () => (review && placed && placed.at.size > 0 ? { at: placed.at, render: (here: ReviewThread[]) => <ReviewThreads threads={here} notes={review} atLine /> } : undefined),
    [review, placed],
  );
  const elsewhere = placed?.elsewhere ?? [];
  /** Shown as something other than lines: whitespace and diff tools don't apply. */
  const whole = Boolean(diff && (diff.binary || diff.tooLarge || diff.submodule || showMedia));
  return (
    <section ref={view} className="diff-view" aria-label={t("diffView.changesToPath", { path })}>
      <header className="diff-header">
        {back && (
          <button className="diff-back" onClick={back.onBack} title={t("diffView.backToBacklabelEsc", { backLabel: back.label })}>
            <ChevronLeftIcon size={14} />
            <span className="button-label">{back.label}</span>
          </button>
        )}
        <div className="diff-steps">
          <Button kind="icon" onClick={() => onIndex(index - 1)} disabled={index === 0} title={t("diffView.previousFile")} aria-label={t("diffView.previousFile2")}>
            <ChevronUpIcon size={14} />
          </Button>
          <Button
            kind="icon"
            onClick={() => onIndex(index + 1)}
            disabled={index === targets.length - 1}
            title={t("diffView.nextFile")}
            aria-label={t("diffView.nextFile2")}
          >
            <ChevronDownIcon size={14} />
          </Button>
          <span className="diff-count">
            {t("diffView.countOfTargetcount", { count: index + 1, targetCount: targets.length })}
          </span>
        </div>
        <div className="diff-title" title={`${target.file.oldPath ? `${target.file.oldPath} → ${path}` : path}${actor ? `\n${describeActor(actor)}` : ""}`}>
          <FileKindIcon path={path} size={14} className="file-kind diff-kind" />
          <span className="diff-name">{actor?.label ?? actor?.class ?? path.slice(slash + 1)}</span>
          {diff && !whole && !conflicted && (
            <span className="diff-stats">
              <span className="added">+{diff.additions}</span> <span className="removed">−{diff.deletions}</span>
            </span>
          )}
          {actor?.level ? <span className="diff-dir">{actor.level}</span> : slash > 0 && <span className="diff-dir">{path.slice(0, slash)}</span>}
          <span className="diff-source"><span className="chip-text">{target.label}</span></span>
          {owners.length > 0 && (
            <span className="diff-source diff-owners" title={t("diffView.itsOwnersByCodeownersOwners", { owners: owners.join(", ") })}>
              <span className="chip-text">{t("diffView.ownedByOwners", { owners: describeOwners(owners) })}</span>
            </span>
          )}
          {diff?.lfs && !diff.binary && !diff.tooLarge && (
            <span className="diff-source" title={t("diffView.storedWithGitLfsTheseAre")}>
              <span className="chip-text">Git LFS</span>
            </span>
          )}
        </div>
        {both && (
          <div className="diff-switch" role="group" aria-label={t("diffView.showAs")}>
            <button className={showMedia ? "selected" : undefined} onClick={() => setAsText(false)} aria-pressed={showMedia}>
              <span className="button-label">{picture ? t("diffView.picture") : "3D"}</span>
            </button>
            <button className={!showMedia ? "selected" : undefined} onClick={() => setAsText(true)} aria-pressed={!showMedia}>
              <span className="button-label">{t("diffView.text")}</span>
            </button>
          </div>
        )}
        {!whole && !conflicted && (
          <label className="checkbox diff-option">
            <input type="checkbox" checked={ignoreWhitespace} onChange={(event) => setIgnoreWhitespace(event.target.checked)} />
            {t("diffView.ignoreWhitespace")}
          </label>
        )}

        {(conflicted || (target.file.status !== "untracked" && !diff?.submodule)) && (
          <Button
            kind="outline" className="tool-button"
            onClick={openInTool}
            title={`${toolButton}: ${
              tools && !tool
                ? t("diffView.noToolIsSetUpIn")
                : conflicted
                  ? t("diffView.resolveItInTheMergeTool")
                  : t("diffView.compareItInTheDiffTool")
            }`}
            aria-label={toolButton}
          >
            <ExternalLinkIcon size={13} />
            <span className="button-label">{toolButton}</span>
          </Button>
        )}
        {!whole && !conflicted && (
          // Side by side, each half is too narrow to scroll sideways: its lines always wrap.
          <Button
            kind="icon" className={wrap || (split && roomy) ? "active" : undefined}
            onClick={() => setWrap(!wrap)}
            disabled={split && roomy}
            aria-pressed={wrap || (split && roomy)}
            title={split && roomy ? t("diffView.sideBySideLongLinesAlways") : wrap ? t("diffView.scrollSidewaysToLongLinesInstead") : t("diffView.wrapLongLinesToFitInstead")}
            aria-label={t("diffView.wrapLines")}
          >
            <WrapIcon size={15} />
          </Button>
        )}
        {!whole && !conflicted && (
          <Button
            kind="icon" className={split ? "active" : undefined}
            onClick={() => setSplit(!split)}
            aria-pressed={split}
            title={
              split && !roomy
                ? t("diffView.sideBySideShownInOne")
                : split
                  ? t("diffView.showTheChangesInOneColumn")
                  : t("diffView.showBeforeAndAfterSideBy")
            }
            aria-label={t("diffView.sideBySide")}
          >
            <SplitIcon size={15} />
          </Button>
        )}
        {!whole && !conflicted && target.file.status !== "deleted" && target.file.status !== "untracked" && (
          <Button kind="icon" onClick={() => onBlame(target)} title={t("diffView.whoChangedEachLine")} aria-label={t("diffView.whoChangedEachLine")}>
            <BlameIcon size={15} />
          </Button>
        )}
        <Button kind="icon" onClick={onClose} title={t("common.closeEsc")} aria-label={t("diffView.closeTheChanges")}>
          <CloseIcon />
        </Button>
      </header>
      {commits && <CommitBar steps={commits} />}
      {/* It scrolls: from the keyboard too, once it has focus. */}
      <div className="diff-body" ref={body} tabIndex={0}>
        {review && elsewhere.length > 0 && <ReviewElsewhere threads={elsewhere} review={review} />}
        {conflicted && live ? (
          <ConflictEditor repoPath={repoPath} path={path} mine={sides.mine} theirs={sides.theirs} version={version} run={run} />
        ) : error ? (
          <div className="diff-message">
            <strong>{t("diffView.couldntReadTheChanges")}</strong>
            <span>{error}</span>
          </div>
        ) : !diff ? (
          <Loader size={88} title={t("diffView.readingTheChanges")} />
        ) : diff.submodule ? (
          <DiffSubmodule change={diff.submodule} />
        ) : diff.media && showMedia ? (
          <DiffMedia diff={diff} media={diff.media} />
        ) : diff.binary || diff.tooLarge ? (
          <DiffBinary diff={diff} tool={toolButton} onOpen={openInTool} />
        ) : diff.hunks.length === 0 ? (
          <div className="diff-message muted">{ignoreWhitespace ? t("diffView.onlyWhitespaceChanged") : t("diffView.noChangesToShowOnlyThe")}</div>
        ) : (
          <DiffLines hunks={diff.hunks} picking={picking} language={languageFor(path)} split={split && roomy} wrap={wrap} pictures={pictures} notes={notes} notify={notify} />
        )}
      </div>
        {picking && selected.size > 0 && (
          <div className="line-bar" role="toolbar" aria-label={t("diffView.chosenLines")}>
            <span>{t("diffView.lineslabelChosen", { linesLabel: linesLabel(selected.size) })}</span>
            {picking.side === "unstaged" ? (
              <>
                <Button kind="outline" disabled={applying} onClick={() => void apply("discard", selected)} title={t("diffView.undoThemInTheFileYou")}>
                  <span className="button-label">{t("diffView.discard")}</span>
                </Button>
                <Button kind="primary" disabled={applying} onClick={() => void apply("stage", selected)}>
                  {t("diffView.stageLineslabel", { linesLabel: linesLabel(selected.size) })}
                </Button>
              </>
            ) : (
              <Button kind="primary" disabled={applying} onClick={() => void apply("unstage", selected)}>
                {t("diffView.unstageLineslabel", { linesLabel: linesLabel(selected.size) })}
              </Button>
            )}
            <Button kind="icon" onClick={() => setChosen(NOTHING_CHOSEN)} title={t("diffView.letGoOfThemEsc")} aria-label={t("diffView.letGoOfTheChosenLines")}>
              <CloseIcon size={13} />
            </Button>
          </div>
        )}
    </section>
  );
}

/**
 * A pull request's review threads on lines that aren't shown here, above the changes: on
 * lines that have changed since they were written, or outside these changes. Each says
 * which line it was on, with the lines it's about.
 */
function ReviewElsewhere({ threads, review }: { threads: ReviewThread[]; review: ReviewNotes }) {
  const outdated = threads.filter((thread) => thread.outdated);
  const others = threads.filter((thread) => !thread.outdated);
  return (
    <section className="review-elsewhere" aria-label={t("diffView.commentsOnLinesNotShown")}>
      {outdated.length > 0 && (
        <>
          <h3>{t("diffView.onAnOlderVersionOfThis")}</h3>
          <ReviewThreads threads={outdated} notes={review} atLine={false} />
        </>
      )}
      {others.length > 0 && (
        <>
          <h3>{t("diffView.onLinesNotShownHere")}</h3>
          <ReviewThreads threads={others} notes={review} atLine={false} />
        </>
      )}
    </section>
  );
}
