import { useState } from "react";
import {
  commentOnRequest,
  mergeRequest,
  reviewRequest,
  type MergeMethod,
  type RequestComment,
  type RequestConversation,
  type RequestDetails,
  type ReviewVerdict,
} from "../api";
import { relativeTime } from "../lib/format";
import { forgeSite, requestNoun, requestNumber } from "../lib/pullRequests";
import { noteMergedHere } from "../lib/requestNews";
import { Avatar } from "./Avatar";
import { Markdown } from "./Markdown";
import { Dialog } from "./Dialog";
import { MarkdownField } from "./MarkdownField";
import { Button } from "./ui/Button";
import { Field } from "./ui/Field";
import { Chip } from "./ui/Chip";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

const METHODS: Record<MergeMethod, { label: string; hint: string }> = {
  merge: { label: t("common.merge"), hint: t("requestReview.itsCommitsAsTheyAreJoined") },
  squash: { label: t("requestReview.squashAndMerge"), hint: t("requestReview.allItsCommitsAsOne") },
  rebase: { label: t("requestReview.rebaseAndMerge"), hint: t("requestReview.itsCommitsReplayedOnTopOne") },
  // Bitbucket's own.
  fastForward: { label: t("requestReview.fastForward"), hint: t("requestReview.itsCommitsAsTheyAreWithout") },
  squashFastForward: { label: t("requestReview.squashFastForward"), hint: t("requestReview.allItsCommitsAsOneWithout") },
  rebaseMerge: { label: t("requestReview.rebaseMerge"), hint: t("requestReview.itsCommitsReplayedOnTopThen") },
};

/** The methods that make no commit of their own, so take no summary. */
const noCommit = (method: MergeMethod) => method === "rebase" || method === "fastForward";

/** A review's verdict, as a tag beside its author's name. */
const VERDICTS: Record<NonNullable<RequestComment["review"]>, string> = {
  approved: t("requestReview.approved"),
  changesRequested: t("requestReview.askedForChanges"),
  commented: t("requestReview.reviewed"),
  requested: t("requestReview.askedToReview"),
};

/** Merge a request on its site: how, the commit's message, and whether to delete its branch. */
export function MergeRequestDialog({
  repoPath,
  details,
  methods,
  onCancel,
  onDone,
}: {
  repoPath: string;
  details: RequestDetails;
  methods: MergeMethod[];
  onCancel: () => void;
  onDone: (message: string) => void;
}) {
  const [method, setMethod] = useState<MergeMethod>(methods[0] ?? "merge");
  const noun = requestNoun(details.forge);
  const number = requestNumber(details);
  // GitLab and Forgejo summaries start as the site's own (left empty); GitHub's as the title and number.
  const [title, setTitle] = useState(details.forge === "github" ? `${details.title} (${number})` : "");
  const [message, setMessage] = useState("");
  const [deleteBranch, setDeleteBranch] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const warning =
    details.mergeable === "conflicts"
      ? t("requestReview.itConflictsWithBaseTheSite", { base: details.base })
      : details.mergeable === "blocked"
        ? t("requestReview.somethingTheSiteRequiresIsMissing")
        : details.mergeable === "behind"
          ? t("requestReview.itsBehindBaseTheSiteMay", { base: details.base })
          : null;
  const merge = async () => {
    setRunning(true);
    setError(null);
    try {
      const done = await mergeRequest(repoPath, details.number, { method, title: noCommit(method) ? "" : title, message: noCommit(method) ? "" : message, deleteBranch });
      // Merged here: not news later.
      noteMergedHere(repoPath, details.number);
      onDone(done);
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };
  return (
    <Dialog
      title={t("requestReview.mergeNounNumber", { noun, number })}
      error={error}
      busy={running}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" size="large" onClick={merge} disabled={running}>
            {running ? t("requestReview.merging") : METHODS[method].label}
          </Button>
        </>
      }
    >
      <p>
        {tx("requestReview.branchGoesIntoBaseOnForgesite", { branch: <strong>{details.branch}</strong>, base: <strong>{details.base}</strong>, forgeSite: forgeSite(details.forge, details.url) })}
      </p>
      {warning && <p className="dialog-note-line warning">{warning}</p>}
      {methods.length > 1 && (
        <div className="merge-methods" role="radiogroup" aria-label={t("requestReview.howToMergeIt")}>
          {methods.map((each) => (
            <label key={each} className={`merge-method${method === each ? " selected" : ""}`}>
              <input type="radio" name="merge-method" checked={method === each} onChange={() => setMethod(each)} />
              <span className="merge-method-label">{METHODS[each].label}</span>
              <span className="merge-method-hint">{METHODS[each].hint}</span>
            </label>
          ))}
        </div>
      )}
      {!noCommit(method) && (
        <>
          <Field label={method === "squash" || method === "squashFastForward" ? t("common.commitSummary") : t("requestReview.mergeCommitSummary")}>
            <input className="text-input" value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t("requestReview.theSitesUsualOne")} spellCheck />
          </Field>
          <Field label={t("common.description")}>
            <textarea className="text-input request-body short" rows={3} value={message} onChange={(event) => setMessage(event.target.value)} placeholder={t("requestReview.optional")} />
          </Field>
        </>
      )}
      <label className="checkbox">
        <input type="checkbox" checked={deleteBranch} onChange={(event) => setDeleteBranch(event.target.checked)} />
        {t("requestReview.deleteBranchOnTheSiteAfterwards", { branch: details.branch })}
      </label>
    </Dialog>
  );
}

/** Approve, ask for changes, or comment, as a review. */
export function ReviewBox({
  repoPath,
  details,
  conversation,
  onDone,
  onCancel,
}: {
  repoPath: string;
  details: RequestDetails;
  conversation: RequestConversation;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const [body, setBody] = useState("");
  const [running, setRunning] = useState<ReviewVerdict | null>(null);
  const [error, setError] = useState<string | null>(null);
  const yours = conversation.you !== null && conversation.you.toLowerCase() === details.author.toLowerCase();
  const send = async (verdict: ReviewVerdict) => {
    setRunning(verdict);
    setError(null);
    try {
      onDone(await reviewRequest(repoPath, details.number, verdict, body));
    } catch (e) {
      setError(String(e));
      setRunning(null);
    }
  };
  return (
    <div className="review-box">
      <MarkdownField
        className="request-body"
        rows={4}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        placeholder={yours ? t("requestReview.aNoteOnYourOwnChanges") : t("requestReview.whatYouThinkOfItOptional")}
        autoFocus
        aria-label={t("requestReview.yourReview")}
      />
      {error && <p className="review-error">{error}</p>}
      <div className="review-buttons">
        <Button kind="link" onClick={onCancel} disabled={running !== null}>
          {t("common.cancel")}
        </Button>
        <span className="spacer" />
        <Button kind="outline" onClick={() => send("comment")} disabled={running !== null || !body.trim()}>
          <span className="button-label">{running === "comment" ? t("requestReview.sending") : t("requestReview.comment")}</span>
        </Button>
        {!yours && conversation.canRequestChanges && (
          <Button kind="outline" className="review-changes" onClick={() => send("requestChanges")} disabled={running !== null || !body.trim()} title={t("requestReview.sayWhatShouldChangeFirst")}>
            <span className="button-label">{running === "requestChanges" ? t("requestReview.sending") : t("requestReview.askForChanges")}</span>
          </Button>
        )}
        {!yours && (
          <Button kind="primary" onClick={() => send("approve")} disabled={running !== null}>
            {running === "approve" ? t("requestReview.approving") : t("requestReview.approve")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** A request's comments, reviews and comments on lines, with replies and a box to comment. */
export function ConversationList({
  repoPath,
  details,
  conversation,
  openUrl,
  onDone,
}: {
  repoPath: string;
  details: RequestDetails;
  conversation: RequestConversation;
  openUrl: (url: string) => void;
  onDone: (message: string) => void;
}) {
  const [replying, setReplying] = useState<string | null>(null);
  return (
    <>
      {conversation.comments.length === 0 ? (
        <p className="muted request-empty">{t("requestReview.noCommentsYet")}</p>
      ) : (
        <ol className="request-conversation">
          {conversation.comments.map((comment, index) => {
            const next = conversation.comments[index + 1];
            // The reply box goes after a thread's last comment.
            const lastInThread = comment.thread !== null && (!next || next.thread !== comment.thread || !next.reply);
            return (
              <li key={comment.id} className={`request-comment${comment.reply ? " reply" : ""}${comment.review ? t("requestReview.reviewReview", { review: comment.review }) : ""}`}>
                <CommentBody comment={comment} openUrl={openUrl} />
                {lastInThread &&
                  conversation.you &&
                  (replying === comment.thread ? (
                    <CommentBox
                      repoPath={repoPath}
                      number={details.number}
                      thread={comment.thread}
                      placeholder={t("requestReview.yourReply")}
                      onDone={(message) => {
                        setReplying(null);
                        onDone(message);
                      }}
                      onCancel={() => setReplying(null)}
                    />
                  ) : (
                    <Button kind="link" className="request-reply" onClick={() => setReplying(comment.thread)}>
                      {t("requestReview.reply")}
                    </Button>
                  ))}
              </li>
            );
          })}
        </ol>
      )}
      {conversation.you && (
        <CommentBox repoPath={repoPath} number={details.number} thread={null} placeholder={t("requestReview.addAComment")} onDone={onDone} />
      )}
    </>
  );
}

/**
 * A comment: who wrote it and when, a review's verdict, and what it says. A comment on a
 * line says which, with the lines it's about, unless it's shown `atLine`, under that line.
 */
export function CommentBody({ comment, openUrl, atLine = false }: { comment: RequestComment; openUrl: (url: string) => void; atLine?: boolean }) {
  const when = Date.parse(comment.created) / 1000;
  return (
    <div className="request-comment-body">
      <div className="request-comment-head">
        <span className="request-comment-avatar">
          <Avatar name={comment.author} email="" size={comment.reply ? 22 : 28} />
        </span>
        <strong className="chip-text">{comment.author}</strong>
        {comment.review && (
          <Chip className={`request-review ${comment.review}`}>{VERDICTS[comment.review]}</Chip>
        )}
        {comment.path && !comment.reply && !atLine && (
          <span className="request-comment-where mono" title={comment.path}>
            <span className="chip-text">
              {comment.path.split("/").pop()}
              {comment.line !== null && `:${comment.line}`}
            </span>
          </span>
        )}
        {Number.isFinite(when) && <span className="request-comment-when chip-text">{relativeTime(when)}</span>}
      </div>
      {comment.hunk && !comment.reply && !atLine && (
        <pre className="request-hunk">
          {comment.hunk.split("\n").map((line, index) => (
            <span key={index} className={line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined}>
              {line}
              {"\n"}
            </span>
          ))}
        </pre>
      )}
      {comment.body.trim() && <Markdown className="request-comment-text" text={comment.body.trim()} openUrl={openUrl} />}
    </div>
  );
}

/** Writing a comment, or a reply in a thread, and sending it. */
export function CommentBox({
  repoPath,
  number,
  thread,
  placeholder,
  onDone,
  onCancel,
}: {
  repoPath: string;
  number: number;
  thread: string | null;
  placeholder: string;
  onDone: (message: string) => void;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async () => {
    setRunning(true);
    setError(null);
    try {
      const message = await commentOnRequest(repoPath, number, body, thread);
      setBody("");
      setRunning(false);
      onDone(message);
    } catch (e) {
      setError(String(e));
      setRunning(false);
    }
  };
  return (
    <div className="comment-box">
      <MarkdownField
        className="request-body"
        rows={thread ? 2 : 3}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && body.trim()) {
            event.preventDefault();
            void send();
          }
        }}
        placeholder={placeholder}
        autoFocus={thread !== null}
        aria-label={thread ? t("requestReview.yourReply") : t("requestReview.yourComment")}
      />
      {error && <p className="review-error">{error}</p>}
      <div className="review-buttons">
        {onCancel && (
          <Button kind="link" onClick={onCancel} disabled={running}>
            {t("common.cancel")}
          </Button>
        )}
        <span className="spacer" />
        <Button kind="primary" onClick={send} disabled={running || !body.trim()}>
          {running ? t("requestReview.sending") : thread ? t("requestReview.reply") : t("requestReview.comment")}
        </Button>
      </div>
    </div>
  );
}
