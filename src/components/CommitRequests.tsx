import { useEffect, useState } from "react";
import { pullRequestDetails, type RequestDetails } from "../api";
import { forgeSite, requestStanding, type Standing } from "../lib/pullRequests";
import { openInBrowser } from "../lib/weblinks";
import { SectionButton, SiteChip } from "./DetailsSite";
import { DetailsSection } from "./DetailsSection";
import { PullRequestIcon } from "./Icons";
import { tone, type Mentioned } from "./MentionedIssues";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/** Pull requests' details already asked for, by repository and number: shown at once next time, then asked again. */
const known = new Map<string, RequestDetails>();

/**
 * The pull requests of a commit's details (or GitLab merge requests): those of its branches,
 * and those its message names, like a merge commit's. Built as its checks are: where it
 * stands, as its view says it ("Can't be merged yet: changes were asked for", "Merged into
 * main"), in its tone's colour, with Show, which shows it in the app; under that, its number
 * (a link to it on the site), its title and who opened it.
 */
export function CommitRequests({ repoPath, requests }: { repoPath: string; requests: Mentioned[] }) {
  if (requests.length === 0) return null;
  const gitlab = requests.every((mention) => mention.request?.forge === "gitlab");
  const first = requests.find((mention) => mention.request)?.request;
  // Folded: each one's number and where it stands, in its colour.
  const summary = requests.map((mention) => <RequestLine key={mention.key} repoPath={repoPath} mention={mention} />);
  return (
    <DetailsSection
      part="requests"
      title={gitlab ? t("commitRequests.mergeRequests", { count: requests.length }) : t("commitRequests.pullRequests", { count: requests.length })}
      summary={summary}
      head={first && <SiteChip site={forgeSite(first.forge, first.url)} />}
      className="commit-requests"
    >
      {requests.map((mention) => (
        <RequestItem key={mention.key} repoPath={repoPath} mention={mention} />
      ))}
    </DetailsSection>
  );
}

/** A pull request in a folded line: its number and where it stands, in its colour. */
function RequestLine({ repoPath, mention }: { repoPath: string; mention: Mentioned }) {
  const standing = useStanding(repoPath, mention);
  return (
    <span className={`details-fold-request commit-request ${standing.tone}`} title={`${mention.id} ${mention.title ?? ""}: ${standing.text}`}>
      <span className="site-item-icon">
        <PullRequestIcon size={12} />
      </span>
      <span className="mono">{mention.id}</span>
      <span className="details-fold-text">{standing.text}</span>
    </span>
  );
}

/**
 * Where a pull request stands, from its details (asked for when it's shown); until they come,
 * or without them, what its chip would say, like "Open" or "Merged".
 */
function useStanding(repoPath: string, mention: Mentioned): Standing {
  const number = mention.request?.number;
  const key = `${repoPath}#${mention.request?.remote ?? ""}#${number}`;
  const [details, setDetails] = useState<RequestDetails | undefined>(() => known.get(key));
  useEffect(() => {
    setDetails(known.get(key));
    if (number === undefined) return;
    let current = true;
    pullRequestDetails(repoPath, number)
      .then((found) => {
        known.set(key, found);
        if (current) setDetails(found);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repoPath, number, key]);
  const standing = details && requestStanding(details);
  if (standing) return standing;
  const status = mention.status ?? t("common.open");
  return { text: details ? t("commitRequests.openIntoBase", { base: details.base }) : status, tone: tone(status) === "merged" ? "merged" : "neutral" };
}

function RequestItem({ repoPath, mention }: { repoPath: string; mention: Mentioned }) {
  const standing = useStanding(repoPath, mention);
  const author = mention.request?.author;
  return (
    <div className={`site-item commit-request ${standing.tone}`}>
      <span className="site-item-icon">
        <PullRequestIcon size={14} />
      </span>
      <span className="site-item-text commit-request-standing" title={standing.text}>
        {standing.text}
      </span>
      {mention.onShow && <SectionButton onClick={mention.onShow} icon={<PullRequestIcon size={12} />} label={t("common.show")} title={t("commitRequests.showIdHereInForgeGit", { id: mention.id })} />}
      <span className="site-item-under commit-request-title">
        <Button kind="link" className="commit-request-key mono" onClick={() => mention.url && openInBrowser(mention.url)} disabled={!mention.url} data-url={mention.url ?? undefined} title={mention.url ? t("commitRequests.openIdOnTheSite", { id: mention.id }) : undefined}>
          {mention.id}
        </Button>
        <span className="commit-request-name">
          {mention.title}
          {author && ` · ${author}`}
        </span>
      </span>
    </div>
  );
}
