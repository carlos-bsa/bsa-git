import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CommitDetails, CommitRow } from "../api";
import { useCommitColour } from "../app/useGraphColours";
import { fullDate, shortId } from "../lib/format";
import { Avatar } from "./Avatar";
import { RefPills } from "./RefPills";
import { Loader } from "./Loader";
import { t } from "../i18n";

interface Props {
  commit: CommitRow;
  /** Where the pointer is, in window coordinates. */
  x: number;
  y: number;
  /** What the thing under the pointer says (a branch's label, the checks' dot), on top. */
  hint?: string | null;
  loadDetails: (id: string) => Promise<CommitDetails>;
}

/** A card with a commit's full message and changed-file counts, shown on hover. */
export function CommitPreview({ commit, x, y, hint, loadDetails }: Props) {
  const commitColour = useCommitColour(commit);
  const [details, setDetails] = useState<CommitDetails | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x + 16, top: y + 16 });

  useEffect(() => {
    let cancelled = false;
    loadDetails(commit.id).then(
      (loaded) => !cancelled && setDetails(loaded),
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [commit.id, loadDetails]);

  // Keep the card inside the window.
  useLayoutEffect(() => {
    const element = card.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    const left = Math.min(x + 16, window.innerWidth - width - 8);
    const top = y + 16 + height > window.innerHeight - 8 ? y - height - 12 : y + 16;
    setPosition({ left: Math.max(8, left), top: Math.max(8, top) });
  }, [x, y, details, hint]);

  const counts = details && {
    added: details.files.filter((f) => f.status === "added" || f.status === "copied" || f.status === "untracked").length,
    deleted: details.files.filter((f) => f.status === "deleted").length,
    modified: details.files.filter((f) => f.status === "modified" || f.status === "renamed").length,
  };
  const body = details?.body.split("\n").slice(0, 8).join("\n");

  return (
    <div ref={card} className="commit-preview" style={position} role="tooltip">
      {hint && (
        <div className="preview-hint">
          {hint.split("\n").map((line, index) => (
            <div key={index}>{line}</div>
          ))}
        </div>
      )}
      <div className="preview-summary">{details?.summary ?? commit.summary}</div>
      {body && <div className="preview-body">{body}</div>}
      {commit.refs.length > 0 && (
        <div className="preview-refs">
          <RefPills refs={commit.refs} color={commitColour} />
        </div>
      )}
      <div className="preview-meta">
        <Avatar name={commit.authorName} email={commit.authorEmail} size={18} />
        <span>{commit.authorName}</span>
        <span className="muted">&lt;{commit.authorEmail}&gt;</span>
        <code>{shortId(commit.id)}</code>
      </div>
      <div className="preview-dates">
        {commit.commitTime !== commit.time ? t("commitPreview.authoredTimeCommittedTime2", { time: fullDate(commit.time), time2: fullDate(commit.commitTime) }) : fullDate(commit.time)}
      </div>
      <div className="preview-files">
        {!details ? (
          <Loader inline size={22} title={t("commitPreview.loading")} />
        ) : details.files.length === 0 ? (
          <span className="muted">{t("commitPreview.noFileChanges")}</span>
        ) : (
          <>
            <span>{t("count.file", { count: details.files.length })}</span>
            {counts!.added > 0 && <span className="change-count added"><span className="chip-text">+{counts!.added}</span></span>}
            {counts!.modified > 0 && <span className="change-count modified"><span className="chip-text">~{counts!.modified}</span></span>}
            {counts!.deleted > 0 && <span className="change-count deleted"><span className="chip-text">−{counts!.deleted}</span></span>}
          </>
        )}
      </div>
    </div>
  );
}
