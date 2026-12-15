import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { branchVersions, pullRequestDetails, requestConversation, type MergeCheck, type PullRequest, type RequestCheck, type RequestConversation, type RequestDetails, type RequestReview } from "../api";
import { copyText } from "../lib/clipboard";
import { relativeTime } from "../lib/format";
import { riverWords } from "../lib/checkSummary";
import { checkMerge, describeMergeCheck } from "../lib/mergeChecks";
import { anyRunning, describeMergeable, describeReviews, forgeSite, requestNoun, requestNumber, requestStanding } from "../lib/pullRequests";
import { isTopView } from "../lib/overlays";
import { useNow } from "../lib/useNow";
import { Avatar } from "./Avatar";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  HistoryIcon,
  MergeIcon,
  PencilIcon,
  PullRequestIcon,
  RebaseIcon,
  RefreshIcon,
  UserIcon,
  WarningIcon,
  WorkflowIcon,
} from "./Icons";
import { Loader } from "./Loader";
import { CheckTimeline } from "./CheckTimeline";
import { CheckTributaries } from "./CheckTributaries";
import { Markdown } from "./Markdown";
import { AskForReview, useRequestChange } from "./RequestControls";
import { ConversationList, MergeRequestDialog, ReviewBox } from "./RequestReview";
import { TasksInDescription, useRequestTasks } from "./RequestTasks";
import { SectionButton, SiteChip } from "./DetailsSite";
import { Button } from "./ui/Button";
import { Chip } from "./ui/Chip";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** While checks are running, they're asked about again this often. */
const POLL = 20_000;

interface Props {
  repoPath: string;
  /** The request as the badges know it: shown while its details load. */
  request: PullRequest;
  onClose: () => void;
  openUrl: (url: string) => void;
  /** Highlight its branch's history in the list. */
  onShowBranch: (branch: string) => void;
  /** Whether a commit is loaded in the list. */
  hasCommit: (id: string) => boolean;
  /** Its details, as its site says, each time they're read: its files are listed beside it. */
  onDetails?: (details: RequestDetails | null) => void;
  /** Its conversation, each time it's read, and what to do after a reply elsewhere (say so, and read it again). */
  onConversation?: (conversation: RequestConversation | null, onReplied: (message: string) => void) => void;
  /** Say what was done, like "Approved #12". */
  notify: (text: string) => void;
  /** Show what changed when its branch was force-pushed (`branch` and `base`: their names on the remote). */
  onShowRewrite: (branch: string, base: string) => void;
  /** Show a commit's checks, each run as a graph of its jobs: here, its latest commit's. */
  onShowChecks?: (id: string, summary: string) => void;
}

const STATES: Record<RequestDetails["state"], string> = { open: t("common.open"), draft: t("pullRequestView.draft"), merged: t("pullRequestView.merged"), closed: t("pullRequestView.closed") };

const REVIEWS: Record<RequestReview["state"], string> = {
  approved: "approved",
  changesRequested: t("pullRequestView.askedForChanges"),
  commented: "commented",
  requested: t("pullRequestView.askedToReview"),
};

/** How the status card looks: good to merge, something wrong, waiting, or done. */
type Tone = "good" | "bad" | "waiting" | "merged" | "closed" | "neutral";

const TONE_ICONS: Record<Tone, ReactNode> = {
  good: <CheckIcon size={16} />,
  bad: <WarningIcon size={16} />,
  waiting: <ClockIcon size={16} />,
  merged: <MergeIcon size={16} />,
  closed: <CloseIcon size={14} />,
  neutral: <PullRequestIcon size={15} />,
};

/** Failed first, then running, passed, and skipped last. */
const CHECK_ORDER: Record<string, number> = { failure: 0, pending: 1, success: 2, cancelled: 3, skipped: 4 };
const checkState = (check: RequestCheck) => check.state ?? "skipped";

/**
 * A pull request (or GitLab merge request), over the commit list: where it stands (with
 * Merge, and its checks), what can be done with it, its description and the
 * conversation. Checks still running are followed.
 */
export function PullRequestView({ repoPath, request, onClose, openUrl, onShowBranch, hasCommit, onDetails, onConversation, notify, onShowRewrite, onShowChecks }: Props) {
  const view = useRef<HTMLElement>(null);
  const [details, setDetails] = useState<RequestDetails | null>(null);
  useEffect(() => {
    onDetails?.(details);
    // Said when they change, not when the callback does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details]);
  const [conversation, setConversation] = useState<RequestConversation | null>(null);
  const [conversationError, setConversationError] = useState<string | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [asking, setAsking] = useState(false);
  const [merging, setMerging] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // The site, as its details say once they're read.
  const forge = details?.forge ?? request.forge;
  const noun = requestNoun(forge);
  const site = forgeSite(forge, details?.url ?? request.url);
  // Forgejo's drafts and reviewers are changed on the site, for now; only GitHub and GitLab
  // merge one by itself once its checks pass.
  const controls = forge === "github" || forge === "gitlab" || forge === "bitbucket";
  const autoMerge = forge === "github" || forge === "gitlab";

  const load = useCallback(() => {
    let current = true;
    setLoading(true);
    pullRequestDetails(repoPath, request.number)
      .then((found) => {
        if (!current) return;
        setDetails(found);
        setError(null);
      })
      .catch((e) => current && setError(String(e)))
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [repoPath, request.number]);

  const loadConversation = useCallback(() => {
    let current = true;
    requestConversation(repoPath, request.number)
      .then((found) => {
        if (!current) return;
        setConversation(found);
        setConversationError(null);
      })
      .catch((e) => current && setConversationError(String(e)));
    return () => {
      current = false;
    };
  }, [repoPath, request.number]);

  useEffect(() => {
    setDetails(null);
    setError(null);
    return load();
  }, [load]);

  useEffect(() => {
    setConversation(null);
    setConversationError(null);
    setReviewing(false);
    setAsking(false);
    return loadConversation();
  }, [loadConversation]);

  /** After a comment or a reply: say so, and show the conversation as it is now. A review,
   *  a request for reviewers or a merge someone has started stays open. */
  const refresh = (message: string) => {
    notify(message);
    load();
    loadConversation();
  };
  /** After reviewing, merging or changing it: that's finished, so close it too. */
  const done = (message: string) => {
    setReviewing(false);
    setAsking(false);
    setMerging(false);
    refresh(message);
  };
  const { busy, error: changeError, change } = useRequestChange(repoPath, details, done);
  useEffect(() => {
    onConversation?.(conversation, refresh);
    // Said when it changes, not when the callbacks do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversation]);

  // Follow checks that are still running.
  const running = details?.checks.some((check) => check.state === "pending") || details?.mergeable === "checking";
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(load, POLL);
    return () => window.clearInterval(timer);
  }, [running, load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector('[role="menu"], [role="dialog"], [aria-modal="true"]')) return;
      // One of its files' changes over it closes first, back to it.
      if (!isTopView(view.current)) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const merge = details && describeMergeable(details);
  // Its commits are loaded, so the app can compare them.
  const fetched = Boolean(details?.baseSha && details.headSha && hasCommit(details.baseSha) && hasCommit(details.headSha));
  // Which files conflict (the site only says that some do), or, when the site doesn't say,
  // whether it would merge: worked out here, from its commits.
  const [local, setLocal] = useState<MergeCheck | null>(null);
  const open = details?.state === "open" || details?.state === "draft";
  const wanted = fetched && open && details && (details.mergeable === "conflicts" || !merge) ? `${details.headSha}:${details.baseSha}` : null;
  useEffect(() => {
    setLocal(null);
    if (!wanted || !details?.headSha || !details.baseSha) return;
    let current = true;
    checkMerge(repoPath, details.headSha, details.baseSha, wanted)
      .then((found) => current && setLocal(found))
      .catch(() => {});
    return () => {
      current = false;
    };
    // `wanted` stands for the two commits.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoPath, wanted]);
  const localSaid = local && !merge ? describeMergeCheck(local, "merge") : null;
  // Where it stands, as the status card says it (and a commit's details too).
  const standing = details && requestStanding(details);
  // Its branch was force-pushed since this copy of the repository first saw it: offer what changed.
  const [forcePushed, setForcePushed] = useState(false);
  const remoteBranch = `${request.remote}/${request.branch}`;
  useEffect(() => {
    let current = true;
    setForcePushed(false);
    branchVersions(repoPath, remoteBranch)
      .then((versions) => current && setForcePushed(versions.some((version, index) => version.rewritten && index + 1 < versions.length)))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repoPath, remoteBranch, details?.headSha]);
  const canAct = Boolean(conversation?.you) && open;
  const created = details ? Date.parse(details.created) / 1000 : NaN;
  // Its tasks (Bitbucket's), ticked off here.
  const tasks = useRequestTasks(repoPath, request.number, conversation?.tasks);

  /** A menu under the button that opened it. */
  const showMenu = (button: HTMLElement, items: MenuItem[]) => {
    const box = button.getBoundingClientRect();
    setMenu({ x: box.left, y: box.bottom + 4, items });
  };

  return (
    <section ref={view} className="diff-view request-view" aria-label={`${noun} ${requestNumber(request)}`}>
      <header className="diff-header">
        <div className="diff-title" title={details?.title ?? request.title}>
          <PullRequestIcon size={14} />
          <span className="request-number">{requestNumber(request)}</span>
          <span className="request-title">{details?.title ?? request.title}</span>
        </div>
        <Button
          kind="icon"
          onClick={() => {
            load();
            loadConversation();
          }}
          disabled={loading}
          title={t("common.refresh")}
          aria-label={t("pullRequestView.refreshTheNoun", { noun })}
        >
          <RefreshIcon size={14} />
        </Button>
        <Button kind="outline" onClick={() => openUrl(details?.url ?? request.url)} title={t("pullRequestView.openItOnSite", { site })} data-url={details?.url ?? request.url}>
          <ExternalLinkIcon size={13} />
          <span className="button-label">{t("common.openOnSite", { site })}</span>
        </Button>
        <Button kind="icon" onClick={onClose} title={t("common.closeEsc")} aria-label={t("pullRequestView.closeTheNoun", { noun })}>
          <CloseIcon />
        </Button>
      </header>
      <div className="diff-body request-body-scroll">
        {error && !details ? (
          <div className="diff-message">
            <strong>{t("pullRequestView.couldntReadNounRequestnumber", { noun, requestNumber: requestNumber(request) })}</strong>
            <span>{error}</span>
          </div>
        ) : !details ? (
          <Loader title={t("pullRequestView.loadingNounRequestnumber", { noun, requestNumber: requestNumber(request) })} detail={request.title} size={96} />
        ) : (
          <div className="request-content">
            <div className="request-meta">
              <Chip
                className={`request-state ${details.state}`}
                icon={details.state === "merged" ? <MergeIcon size={13} /> : details.state === "closed" ? <CloseIcon size={12} /> : <PullRequestIcon size={13} />}
              >
                {STATES[details.state]}
              </Chip>
              <span className="request-who chip-text">
                {tx("pullRequestView.authorWantsToMerge", { author: <strong>{details.author}</strong> })}
              </span>
              <BranchChip
                name={details.branch}
                onMenu={(x, y) =>
                  setMenu({
                    x,
                    y,
                    items: [
                      { label: t("pullRequestView.copyName"), icon: <CopyIcon />, onSelect: () => void copyText(details.branch) },
                      { label: t("pullRequestView.highlightBranchSHistory", { branch: details.branch }), icon: <HistoryIcon />, onSelect: () => onShowBranch(details.branch) },
                    ],
                  })
                }
              />
              <span className="request-into" role="img" aria-label={t("pullRequestView.into")}>
                <ChevronRightIcon size={14} />
              </span>
              <BranchChip
                name={details.base}
                onMenu={(x, y) => setMenu({ x, y, items: [{ label: t("pullRequestView.copyName"), icon: <CopyIcon />, onSelect: () => void copyText(details.base) }] })}
              />
              {Number.isFinite(created) && <span className="request-when chip-text">{t("pullRequestView.openedTime", { time: relativeTime(created) })}</span>}
            </div>
            <div className="request-facts">
              {details.additions !== null && details.deletions !== null && (
                <span className="request-lines">
                  <span className="added chip-text">+{details.additions}</span>
                  <span className="removed chip-text">−{details.deletions}</span>
                </span>
              )}
              {details.files !== null && <span className="chip-text">{t("count.file", { count: details.files })}</span>}
              <span className="chip-text">{t("count.comment", { count: details.comments })}</span>
              {details.reviews.length > 0 && (
                <span className="request-avatars" aria-label={describeReviews(details.reviews) ?? t("pullRequestView.reviewers")}>
                  {details.reviews.map((review) => (
                    <span key={review.author} className={`request-avatar ${review.state}`} title={`${review.author} ${REVIEWS[review.state]}`}>
                      <Avatar name={review.author} email="" size={22} />
                    </span>
                  ))}
                </span>
              )}
            </div>

            <StatusCard
              details={details}
              onShowChecks={onShowChecks && details.headSha ? () => onShowChecks(details.headSha!, details.title) : undefined}
              title={standing?.text ?? (localSaid ? t("pullRequestView.intoBaseCountCheckedHere", { base: details.base, count: localSaid.text[0].toLowerCase() + localSaid.text.slice(1) }) : t("common.open"))}
              tone={standing?.tone ?? (localSaid ? (localSaid.tone === "bad" ? "bad" : localSaid.tone === "good" ? "good" : "waiting") : "neutral")}
              openUrl={openUrl}
              action={
                canAct && conversation ? (
                  details.state === "draft" ? (
                    controls ? (
                      <Button kind="primary" className="request-primary" disabled={busy} onClick={() => void change({ kind: "draft", draft: false })}>
                        <span className="button-label">{t("pullRequestView.readyForReview")}</span>
                      </Button>
                    ) : null
                  ) : conversation.mergeMethods.length > 0 && !autoMerge ? (
                    <Button kind="primary" className="request-primary" onClick={() => setMerging(true)}>
                      <MergeIcon size={14} />
                      <span className="button-label">{t("pullRequestView.merge")}</span>
                    </Button>
                  ) : conversation.mergeMethods.length > 0 ? (
                    <span className="request-split">
                      <Button kind="primary" className="request-primary" onClick={() => setMerging(true)}>
                        <MergeIcon size={14} />
                        <span className="button-label">{t("pullRequestView.merge")}</span>
                      </Button>
                      <Button
                        kind="primary" className="request-primary request-caret"
                        disabled={busy}
                        title={t("pullRequestView.moreWaysToMerge")}
                        aria-label={t("pullRequestView.moreWaysToMerge")}
                        onClick={(event) =>
                          showMenu(event.currentTarget, [
                            {
                              label: details.forge === "gitlab" ? t("pullRequestView.mergeWhenThePipelineSucceeds") : t("pullRequestView.mergeWhenChecksPass"),
                              checked: details.autoMerge,
                              detail: details.autoMerge ? t("pullRequestView.itMergesByItselfChooseAgain") : t("pullRequestView.itMergesByItselfOnceThey"),
                              onSelect: () => void change({ kind: "autoMerge", on: !details.autoMerge, method: conversation.mergeMethods[0] }),
                            },
                          ])
                        }
                      >
                        <ChevronDownIcon size={14} />
                      </Button>
                    </span>
                  ) : null
                ) : null
              }
              note={
                conversation && !conversation.you && open
                  ? details.forge === "gitlab"
                    ? t("pullRequestView.toCommentReviewOrMergeHere")
                    : t("pullRequestView.toCommentReviewOrMergeHere2", { site })
                  : null
              }
            >
              {local?.outcome === "conflicts" && local.conflicts.length > 0 && (
                <div className="request-conflicts">
                  <span className="muted">{t("pullRequestView.theCountFilesThatConflictAs", { count: local.conflictCount })}</span>
                  <ul className="mono">
                    {local.conflicts.slice(0, 12).map((file) => (
                      <li key={file}>{file}</li>
                    ))}
                    {local.conflictCount > 12 && <li className="muted">{t("common.andMorefiles", { moreFiles: t("count.moreFile", { count: local.conflictCount - 12 }) })}</li>}
                  </ul>
                </div>
              )}
            </StatusCard>

            <div className="request-toolbar">
              {forcePushed && (
                <Button kind="outline" onClick={() => onShowRewrite(details.branch, details.base)} title={t("pullRequestView.branchWasForcePushedSeeWhat", { branch: details.branch })}>
                  <RebaseIcon size={14} />
                  <span className="button-label">{t("pullRequestView.sinceTheForcePush")}</span>
                </Button>
              )}
              {canAct && (
                <Button kind="outline" className={reviewing ? "active" : undefined} onClick={() => setReviewing(!reviewing)} aria-expanded={reviewing}>
                  <EyeIcon size={14} />
                  <span className="button-label">{t("pullRequestView.review")}</span>
                </Button>
              )}
              {canAct && controls && (
                <Button kind="outline" className={asking ? "active" : undefined} disabled={busy} onClick={() => setAsking(!asking)} aria-expanded={asking}>
                  <UserIcon size={14} />
                  <span className="button-label">{t("pullRequestView.askForReview")}</span>
                </Button>
              )}
              <Button
                kind="outline" className="quiet"
                title={t("pullRequestView.more")}
                onClick={(event) =>
                  showMenu(event.currentTarget, [
                    ...(canAct && controls && details.state === "open"
                      ? [{ label: t("pullRequestView.backToDraft"), icon: <PencilIcon size={14} />, onSelect: () => void change({ kind: "draft", draft: true }) }]
                      : []),
                    {
                      label: t("pullRequestView.copyLink"),
                      icon: <CopyIcon size={14} />,
                      onSelect: () =>
                        void copyText(details.url)
                          .then(() => notify(t("pullRequestView.copiedTheLinkToRequestnumber", { requestNumber: requestNumber(request) })))
                          .catch((e) => notify(String(e))),
                    },
                  ])
                }
              >
                <span className="button-label">{t("pullRequestView.more")}</span>
                <ChevronDownIcon size={13} />
              </Button>
            </div>
            {asking && <AskForReview forge={details.forge} busy={busy} onAsk={(reviewers) => void change({ kind: "reviewers", reviewers })} onCancel={() => setAsking(false)} />}
            {changeError && <p className="review-error">{changeError}</p>}
            {reviewing && conversation && <ReviewBox repoPath={repoPath} details={details} conversation={conversation} onDone={done} onCancel={() => setReviewing(false)} />}

            <section className="request-card request-description-card" aria-label={t("common.description")}>
              {details.body.trim() ? <Markdown text={details.body.trim()} openUrl={openUrl} /> : <p className="muted request-empty">{t("pullRequestView.noDescription")}</p>}
              <TasksInDescription state={tasks} canTick={canAct} />
            </section>

            <section className="request-section" aria-label={t("pullRequestView.conversation")}>
              <h3 className="team-heading">{t("pullRequestView.conversation")}</h3>
              {conversation ? (
                <ConversationList repoPath={repoPath} details={details} conversation={conversation} openUrl={openUrl} onDone={refresh} />
              ) : conversationError ? (
                <p className="muted request-empty">{t("pullRequestView.couldntReadTheCommentsConversationerror", { conversationError })}</p>
              ) : (
                <Loader size={48} title={t("pullRequestView.readingTheConversation")} />
              )}
            </section>
            {error && <p className="request-stale">{t("pullRequestView.couldntRefreshItError", { error })}</p>}
          </div>
        )}
      </div>
      {merging && details && conversation && (
        <MergeRequestDialog repoPath={repoPath} details={details} methods={conversation.mergeMethods} onCancel={() => setMerging(false)} onDone={done} />
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </section>
  );
}

/**
 * Where a request stands, in a card: whether it can be merged (and Merge), what its
 * reviewers said, and its checks, as a bar and a list.
 */
function StatusCard({
  details,
  title,
  tone,
  action,
  note,
  openUrl,
  onShowChecks,
  children,
}: {
  details: RequestDetails;
  /** Its latest commit's checks, each run as a graph. */
  onShowChecks?: () => void;
  title: string;
  tone: Tone;
  action: ReactNode;
  note: string | null;
  openUrl: (url: string) => void;
  children?: ReactNode;
}) {
  const gitlab = details.forge === "gitlab";
  // The check in the spotlight: hovering its wave or its row lights up both.
  const [lit, setLit] = useState<string | null>(null);
  const settled = details.state === "merged" || details.state === "closed";
  const said = settled ? null : describeReviews(details.reviews);
  const checks = [...details.checks].sort((a, b) => CHECK_ORDER[checkState(a)] - CHECK_ORDER[checkState(b)]);
  const ran = checks.filter((check) => check.state !== null);
  const words = riverWords(checks, gitlab);
  // Running checks count up to the second; otherwise the clock's ends ("5 minutes ago") still move.
  const now = useNow(anyRunning(checks) ? 1000 : 30_000);
  return (
    <section className={`request-status ${tone}`} aria-label={t("pullRequestView.whereItStands")}>
      <div className="request-status-top">
        <span className="request-status-icon" aria-hidden>
          {TONE_ICONS[tone]}
        </span>
        <div className="request-status-text">
          <div className="request-merge">{title}</div>
          {said && <div className="request-status-said">{said}</div>}
          {note && <div className="request-sign-in">{note}</div>}
        </div>
        {action}
      </div>
      {children}
      {checks.length > 0 && (
        <>
          <div className="request-checks-head">
            <span className="request-checks-title">{gitlab ? t("pullRequestView.pipeline") : t("common.checks")}</span>
            <SiteChip site={forgeSite(details.forge, details.url)} />
            {onShowChecks && <SectionButton onClick={onShowChecks} icon={<WorkflowIcon size={12} />} label={t("common.open")} title={t("pullRequestView.openTheChecksEachRunAs")} />}
          </div>
          {/* How they went, said beside the river; with none that ran, there's no river to be beside. */}
          {ran.length > 0 ? (
            <CheckTributaries key={details.number} checks={ran} now={now} openUrl={openUrl} lit={lit} onLight={setLit} words={words} />
          ) : (
            <p className="request-checks-none">{words.title}</p>
          )}
          <CheckTimeline checks={checks} now={now} openUrl={openUrl} lit={lit} onLight={setLit} />
        </>
      )}
    </section>
  );
}

/** How long a check has been running, ticking, or how long it took. */
function CheckTime({ check, time }: { check: RequestCheck; time: string }) {
  const running = check.state === "pending";
  return (
    <span className="request-check-time" title={running ? t("pullRequestView.runningForTime", { time }) : t("pullRequestView.tookTime", { time })}>
      {time}
    </span>
  );
}

/** A check in a commit's details: its state, its name, how long it took, and its page. */
export function CheckRow({ check, time, openUrl }: { check: RequestCheck; time: string | null; openUrl: (url: string) => void }) {
  const state = checkState(check);
  const words = { success: t("common.passed"), failure: t("common.failed"), pending: t("common.running"), cancelled: t("common.cancelled"), skipped: t("pullRequestView.skipped") }[state];
  return (
    <li className={`request-check ${state}`}>
      <span className="request-check-dot" aria-label={words} title={words} />
      <span className="request-check-name">{check.name}</span>
      {check.detail && <span className="request-check-detail">{check.detail}</span>}
      {time && <CheckTime check={check} time={time} />}
      {check.url && (
        <Button kind="link" className="request-check-link" onClick={() => openUrl(check.url!)} data-url={check.url}>
          {t("pullRequestView.details")}
        </Button>
      )}
    </li>
  );
}

/** A branch the request is from or into: clicking it copies its name (right-click for more). */
function BranchChip({ name, onMenu }: { name: string; onMenu: (x: number, y: number) => void }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1200);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      className={`request-ref copies${copied ? " copied" : ""}`}
      onClick={() => void copyText(name).then(() => setCopied(true))}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu(event.clientX, event.clientY);
      }}
      title={copied ? t("common.copied") : t("pullRequestView.copyNameRightClickForMore", { name })}
    >
      <span className="chip-text">{name}</span>
      {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
    </button>
  );
}
