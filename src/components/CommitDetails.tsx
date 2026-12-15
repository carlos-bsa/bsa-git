import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { commitDetails, type CommitDetails, type CommitRow, type CommitSignature, type FileChange, type Lock, type Person, type WebRemote } from "../api";
import { useCommitColour } from "../app/useGraphColours";
import { dateInZone, fullDate, shortId, utcOffset } from "../lib/format";
import { copyText } from "../lib/clipboard";
import { coAuthors } from "../lib/weblinks";
import { Avatar } from "./Avatar";
import { CheckIcon, CloseIcon, CopyIcon, KeyIcon } from "./Icons";
import { describeSignature } from "../lib/signatures";
import { CommitChecks, useCommitChecks } from "./CommitChecks";
import { CommitRequests } from "./CommitRequests";
import { MentionedIssues, useMentions } from "./MentionedIssues";
import { PullRequestsContext } from "../lib/pullRequests";
import { refPills } from "../lib/refs";
import { MessageText } from "./MessageText";
import { RefPills } from "./RefPills";
import { FileLine, FolderLine } from "./FileLine";
import { fileTreeRows } from "../lib/fileTree";
import { FilesLayoutSwitch, useFilesLayout } from "./FilesLayoutSwitch";
import { FileFilter, FileList } from "./FileList";
import { ActorNames, useActorNames } from "../lib/actorNames";
import { FILTER_FROM, filterFiles } from "../lib/fileFilter";
import { highlightedFirst } from "../lib/diffTargets";
import { reflowBody } from "../lib/message";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { MessageEditor } from "./MessageEditor";
import { CommitChanges } from "./CommitChanges";
import { DetailsSection } from "./DetailsSection";
import { detailsSummary, peopleSummary } from "../lib/detailsParts";
import { locale, t } from "../i18n";
import { tx } from "../i18n/rich";


interface Props {
  repoPath: string;
  commit: CommitRow;
  /** Details already loaded this session, by commit id. */
  cache: Map<string, CommitDetails>;
  hasCommit: (id: string) => boolean;
  onSelect: (id: string) => void;
  onClose: () => void;
  /** Buttons shown under the commit's details, like "Hard reset main to this commit…". */
  actions: DetailsAction[];
  /** The remote that issue numbers like #12 in the message link to. */
  remote: WebRemote | undefined;
  /** An abbreviated commit id → the id of a loaded commit with it, or null. */
  resolveCommit: (prefix: string) => string | null;
  /** Right-click on a changed file. */
  onFileMenu?: (file: FileChange, x: number, y: number) => void;
  /** Files to show first and stand out, like the one whose history is highlighted. */
  isHighlighted?: (path: string) => boolean;
  /** A file's Git LFS lock. */
  lockOf?: (path: string) => Lock | undefined;
  /** Show a file's changes. */
  onOpenFile?: (file: FileChange) => void;
  /** The file whose changes are shown. */
  isShown?: (path: string) => boolean;
  /** Say what was done (like re-running failed checks). */
  notify?: (text: string) => void;
  /** Show the commit's checks, each run as a graph of its jobs. */
  onShowChecks?: () => void;
  /** Its message is being edited, in place of it: how many commits after it are made again. */
  editing?: { later: number; branch: string };
  /** Something's running, so the new message waits. */
  busy?: boolean;
  onSaveMessage?: (message: string) => void;
  onStopEditing?: () => void;
  /** Its details, or every file's changes (remembered, from the switch at the top). */
  tab?: DetailsTab;
  onTab?: (tab: DetailsTab) => void;
}

/** What the panel shows of a commit: its details, or every file's changes one after another. */
export type DetailsTab = "details" | "changes";

export interface DetailsAction {
  label: string;
  icon?: ReactNode;
  danger?: boolean;
  onClick: () => void;
}

type Loaded = { id: string; details?: CommitDetails; error?: string };

export function CommitDetailsPanel(props: Props) {
  const { repoPath, commit, cache, hasCommit, onSelect, onClose, actions, remote, resolveCommit } = props;
  const commitColour = useCommitColour(commit);
  const { onFileMenu, isHighlighted, lockOf, onOpenFile, isShown } = props;
  const [loaded, setLoaded] = useState<Loaded>({ id: commit.id, details: cache.get(commit.id) });

  useEffect(() => {
    const cached = cache.get(commit.id);
    if (cached) {
      setLoaded({ id: commit.id, details: cached });
      return;
    }
    setLoaded({ id: commit.id });
    let cancelled = false;
    // A short delay, so holding down an arrow key doesn't load every commit on the way.
    const timer = setTimeout(() => {
      commitDetails(repoPath, commit.id).then(
        (details) => {
          cache.set(commit.id, details);
          if (!cancelled) setLoaded({ id: commit.id, details });
        },
        (error) => {
          if (!cancelled) setLoaded({ id: commit.id, error: String(error) });
        },
      );
    }, 60);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [repoPath, commit.id, cache]);

  const current = loaded.id === commit.id ? loaded : { id: commit.id };
  const details = current.details;
  // A long list of files can be narrowed down; a new commit starts unfiltered.
  const [filter, setFilter] = useState({ id: commit.id, query: "" });
  const query = filter.id === commit.id ? filter.query : "";
  const setQuery = (value: string) => setFilter({ id: commit.id, query: value });
  // Unreal actors among the files, named as they are in the editor.
  const actors = useActorNames(repoPath, commit.id, null, details?.files);
  // The open pull requests of the branches here, as their labels' badges show them.
  const pullRequests = useContext(PullRequestsContext);
  const openRequests = useMemo(() => {
    const found = refPills(commit.refs).flatMap((pill) => (pill.kind === "branch" ? (pullRequests?.find(pill.name, pill.local, pill.remotes) ?? []) : []));
    return [...new Map(found.map((pr) => [`${pr.remote}/${pr.number}`, pr])).values()];
  }, [commit.refs, pullRequests]);
  // The pull requests and issues it names, and its checks.
  const mentions = useMentions(`${details?.summary ?? commit.summary}\n${details?.body ?? ""}\n${commit.refs.map((ref) => ref.name).join("\n")}`, openRequests);
  const checks = useCommitChecks(repoPath, commit.id, props.notify);
  const files = useMemo(() => filterFiles(highlightedFirst(details?.files ?? [], isHighlighted), query, actors), [details, isHighlighted, query, actors]);
  // The files as a list, or as a tree of their folders (remembered); a new commit starts with every folder open.
  const [layout] = useFilesLayout();
  const [closedFolders, setClosedFolders] = useState({ id: commit.id, paths: new Set<string>() });
  const closed = closedFolders.id === commit.id ? closedFolders.paths : NONE_CLOSED;
  const toggleFolder = (path: string) => {
    const next = new Set(closed);
    if (next.has(path)) next.delete(path);
    else next.add(path);
    setClosedFolders({ id: commit.id, paths: next });
  };
  const rows = useMemo(() => (layout === "tree" ? fileTreeRows(files, closed) : null), [layout, files, closed]);
  const fileLine = (file: FileChange, depth?: number) => (
    <FileLine
      file={file}
      depth={depth}
      highlighted={isHighlighted?.(file.path) || (file.oldPath ? isHighlighted?.(file.oldPath) : false)}
      lock={lockOf?.(file.path)}
      onContextMenu={onFileMenu}
      onOpen={onOpenFile}
      shown={isShown?.(file.path)}
    />
  );
  const author: Person = details?.author ?? {
    name: commit.authorName,
    email: commit.authorEmail,
    time: commit.time,
    offset: 0,
  };
  // Every file's changes, unless its message is being edited.
  const changes = props.tab === "changes" && Boolean(props.onTab) && !props.editing;
  const committer = details?.committer;
  const showCommitter =
    committer &&
    (committer.name !== author.name || committer.email !== author.email || Math.abs(committer.time - author.time) > 60);

  const coAuthorsOf = details ? coAuthors(details.body) : [];
  const people = [
    <PersonLine key="author" role={t("commitDetails.authored")} person={author} exact={Boolean(details)} />,
    ...(showCommitter ? [<PersonLine key="committer" role={t("commitDetails.committed")} person={committer} exact />] : []),
    ...coAuthorsOf.map((person) => <PersonLine key={person.email} role={t("commitDetails.coAuthored")} person={{ ...person, time: 0, offset: 0 }} exact={false} />),
  ];

  // In parts, each with a small heading: the message, its checks, who made it, the
  // commit's own details, and what changed. The parts between the message and the files
  // fold to a line by their heading, for every commit (DetailsSection).
  return (
    <ActorNames.Provider value={actors}>
      <aside className="details" aria-label={t("commitDetails.commitDetails")}>
        <header className="details-header">
          {props.onTab && !props.editing ? (
            <div className="diff-switch details-tabs" role="group" aria-label={t("common.show")}>
              <button className={changes ? undefined : "selected"} aria-pressed={!changes} onClick={() => props.onTab?.("details")} title={t(commit.kind === "stash" ? "commitDetails.theStashsMessageWhoMade" : "commitDetails.theCommitsMessageWhoMade")}>
                <span className="button-label">{t("commitDetails.details")}</span>
              </button>
              <button className={changes ? "selected" : undefined} aria-pressed={changes} onClick={() => props.onTab?.("changes")} title={t("commitDetails.everyFilesChangesOneAfterAnother")}>
                <span className="button-label">
                  {tx("commitDetails.changesValue", { value: details && <> <span className="details-tab-count">{details.files.length.toLocaleString(locale())}</span></> })}
                </span>
              </button>
            </div>
          ) : (
            <span className="details-label">{commit.kind === "stash" ? t("commitDetails.stash") : t("common.commit")}</span>
          )}
          <span className="spacer" />
          <Button kind="icon" onClick={onClose} title={t("common.closeEsc")} aria-label={t("commitDetails.closeDetails")}>
            <CloseIcon />
          </Button>
        </header>

        {changes ? (
          <CommitChanges
            repoPath={repoPath}
            commit={commit}
            files={files}
            total={details?.files.length}
            error={current.error}
            filter={details && details.files.length > FILTER_FROM ? <FileFilter value={query} onChange={setQuery} shown={files.length} total={details.files.length} /> : undefined}
            onOpenFile={onOpenFile}
            onFileMenu={onFileMenu}
            notify={props.notify}
          />
        ) : (
          <div className="details-scroll">
            <section className="details-message">
              {commit.refs.length > 0 && (
                <div className="details-refs">
                  <RefPills refs={commit.refs} color={commitColour} />
                </div>
              )}
              {props.editing && details ? (
                <MessageEditor
                  key={commit.id}
                  label={t("commitDetails.editTheCommitsMessage")}
                  summary={details.summary}
                  body={details.body}
                  note={t("commitDetails.laternoteForgeGitKeepsABackupOf", { laterNote: laterNote(props.editing.later), branch: props.editing.branch })}
                  saveLabel={t("commitDetails.saveMessage")}
                  busy={props.busy ?? false}
                  onSave={(message) => props.onSaveMessage?.(message)}
                  onCancel={() => props.onStopEditing?.()}
                />
              ) : (
              <>
              <h2 className="details-summary">
                <MessageText text={details?.summary ?? commit.summary} remote={remote} resolveCommit={resolveCommit} onSelectCommit={onSelect} />
              </h2>
              {details?.body && (
                <div className="details-body">
                  {reflowBody(details.body).map((block, index) => {
                    const text = <MessageText text={block.text} remote={remote} resolveCommit={resolveCommit} onSelectCommit={onSelect} />;
                    if (block.kind === "code") return <pre key={index} className="body-code">{text}</pre>;
                    if (block.kind === "paragraph") return <p key={index} className="body-paragraph">{text}</p>;
                    return (
                      <div key={index} className="body-item" style={{ paddingLeft: block.depth * 16 }}>
                        <span className="body-marker">{block.marker}</span>
                        <span>{text}</span>
                      </div>
                    );
                  })}
                </div>
              )}
              <MentionedIssues mentions={mentions} />
              </>
              )}
            </section>

            {/* What the site says about it: its pull requests and its checks, as cards. */}
            <CommitRequests repoPath={repoPath} requests={mentions.filter((mention) => mention.request)} />
            <CommitChecks shown={checks} onShow={props.onShowChecks} />

            <DetailsSection part="people" title={people.length > 1 ? t("commitDetails.people") : t("common.author")} summary={<span className="details-fold-text">{peopleSummary(author, showCommitter ? committer : undefined, coAuthorsOf)}</span>}>
              <div className="people">{people}</div>
            </DetailsSection>

            <DetailsSection part="details" title={t("commitDetails.details")} summary={<span className="details-fold-text mono">{detailsSummary(commit.id, commit.parents, Boolean(details?.signature))}</span>}>
              <dl className="meta">
                <dt>SHA</dt>
                <dd>
                  <ShaButton sha={commit.id} />
                </dd>
                {details?.signature && (
                  <>
                    <dt>{t("commitDetails.signed")}</dt>
                    <dd>
                      <SignatureMark signature={details.signature} />
                    </dd>
                  </>
                )}
                <dt>{t("commitDetails.parents", { count: commit.parents.length })}</dt>
                <dd className="parents">
                  {commit.parents.length === 0 && <span className="muted">{t("commitDetails.noneFirstCommit")}</span>}
                  {commit.parents.map((parent) => (
                    <button
                      key={parent}
                      className="sha-link"
                      onClick={() => onSelect(parent)}
                      disabled={!hasCommit(parent)}
                      title={hasCommit(parent) ? t("commitDetails.goToParent") : t("commitDetails.notLoaded")}
                    >
                      <span className="button-label">{shortId(parent)}</span>
                    </button>
                  ))}
                </dd>
              </dl>
              {actions.length > 0 && (
                <div className="details-actions">
                  {actions.map((action) => (
                    <button
                      key={action.label}
                      className={action.danger ? "danger-outline-button" : "outline-button"}
                      onClick={action.onClick}
                      title={action.label}
                    >
                      {action.icon}
                      <span className="button-label">{action.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </DetailsSection>

            <section className="details-section files">
              <div className="details-section-head">
                <h3>{t("commitDetails.changedFiles")}</h3>
                {details && <span className="details-section-note">{details.files.length.toLocaleString(locale())}</span>}
                {commit.parents.length > 1 && <span className="details-section-note">{t("commitDetails.comparedToTheFirstParent")}</span>}
                {details && details.files.length > 1 && (
                  <FilesLayoutSwitch />
                )}
              </div>
              {current.error ? (
                <div className="details-error">{current.error}</div>
              ) : !details ? (
                <Loader size={48} title={t("common.readingTheCommit")} />
              ) : details.files.length === 0 ? (
                <div className="muted">{t("commitDetails.noFileChanges")}</div>
              ) : (
                <>
                  {details.files.length > FILTER_FROM && <FileFilter value={query} onChange={setQuery} shown={files.length} total={details.files.length} />}
                  {rows ? (
                    <FileList
                      items={rows}
                      keyOf={(row) => (row.kind === "folder" ? `folder:${row.path}` : `${row.file.status}:${row.file.oldPath ?? ""}:${row.file.path}`)}
                      render={(row) => (row.kind === "folder" ? <FolderLine row={row} onToggle={() => toggleFolder(row.path)} /> : fileLine(row.file, row.depth))}
                    />
                  ) : (
                    <FileList items={files} keyOf={(file) => `${file.status}:${file.oldPath ?? ""}:${file.path}`} render={(file) => fileLine(file)} />
                  )}
                  {files.length === 0 && <div className="muted">{t("common.noFilesMatchQuery", { query: query.trim() })}</div>}
                </>
              )}
            </section>
          </div>
        )}
      </aside>
    </ActorNames.Provider>
  );
}

const NONE_CLOSED: ReadonlySet<string> = new Set();

function PersonLine({ role, person, exact }: { role: string; person: Person; exact: boolean }) {
  return (
    <div className="person">
      <Avatar name={person.name} email={person.email} size={32} />
      <div className="person-text">
        <div className="person-name">
          <span className="person-full-name" title={person.name}>
            {person.name || t("commitDetails.unknown")}
          </span>
          <span className="person-email" title={person.email}>
            {person.email}
          </span>
        </div>
        <div className="person-when">
          {role}
          {person.time > 0 &&
            ` ${exact ? `${dateInZone(person.time, person.offset)} (${utcOffset(person.offset)})` : fullDate(person.time)}`}
        </div>
      </div>
    </div>
  );
}

/** Copies `text`, and says so for a moment afterwards. */
function useCopy(text: string): [boolean, () => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = () => void copyText(text).then(() => setCopied(true));
  return [copied, copy];
}

/** The full SHA: clicking it copies it. */
function ShaButton({ sha }: { sha: string }) {
  const [copied, copy] = useCopy(sha);
  return (
    <button className={`full-sha mono${copied ? " copied" : ""}`} onClick={copy} title={copied ? t("common.copied") : t("commitDetails.copyTheFullSha")}>
      <span>{sha}</span>
      {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
    </button>
  );
}

/** "Verified" (or why not) for a signed commit, with who signed it. */
function SignatureMark({ signature }: { signature: CommitSignature }) {
  const { label, tone, detail } = describeSignature(signature);
  // The signer's name, without the address the details already show.
  const signer = signature.signer?.replace(/\s*<[^>]*>$/, "");
  return (
    <span className="signature-line" title={detail}>
      <span className={`signature-mark ${tone}`}>
        {tone === "good" ? <CheckIcon size={11} /> : tone === "bad" ? <CloseIcon size={11} /> : <KeyIcon size={11} />}
        {label}
      </span>
      {signer && <span className="signature-signer">{signer}</span>}
    </span>
  );
}

/** What editing a commit's message does to the commits after it, if there are any. */
function laterNote(later: number): string {
  if (later === 0) return "";
  return t("commitDetails.theCountCommitsAfterItAre", { count: later });
}
