import type { Bisect, CommitRow } from "../api";
import { shortId } from "../lib/format";
import { SearchIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  bisect: Bisect;
  /** The commit being tested: the one checked out. */
  testing: { id: string; commit: CommitRow | undefined } | null;
  /** The first bad commit, once found (when it's loaded). */
  found: CommitRow | undefined;
  busy: boolean;
  onMark: (verdict: "good" | "bad" | "skip") => void;
  onStop: () => void;
  onShow: (id: string) => void;
}

/** "Is this commit good or bad?" while bisecting, and the first bad commit once it's found. */
export function BisectBar({ bisect, testing, found, busy, onMark, onStop, onShow }: Props) {
  const back = bisect.start ? (/^[0-9a-f]{40}$/.test(bisect.start) ? shortId(bisect.start) : bisect.start) : null;
  const stop = (
    <Button kind="secondary" onClick={onStop} disabled={busy} title={back ? t("bisectBar.stopAndGoBackToBack", { back }) : t("bisectBar.stopBisecting")}>
      {bisect.found ? t("common.done") : t("bisectBar.stop")}
    </Button>
  );
  if (bisect.found) {
    return (
      <div className="operation-bar bisect-bar found" role="status">
        <SearchIcon size={14} />
        <span className="operation-text">
          <span className="operation-title">{t("bisectBar.foundIt")}</span>{" "}
          {tx(found ? "bisectBar.commitSummaryIsTheFirstBad" : "bisectBar.commitIsTheFirstBad", {
            commit: (
              <Button kind="link" className="mono" onClick={() => onShow(bisect.found!)}>
                {shortId(bisect.found)}
              </Button>
            ),
            summary: found?.summary ?? "",
          })}
        </span>
        <span className="operation-buttons">
          <Button kind="primary" onClick={() => onShow(bisect.found!)}>
            {t("bisectBar.showIt")}
          </Button>
          {stop}
        </span>
      </div>
    );
  }
  const ready = bisect.bad !== null && bisect.good.length > 0;
  return (
    <div className="operation-bar bisect-bar" role="status">
      <SearchIcon size={14} />
      <span className="operation-text">
        {ready && testing ? (
          <>
            {tx(testing.commit ? "bisectBar.testCommitSummaryThenSay" : "bisectBar.testCommitThenSay", {
              title: <span className="operation-title">{t("bisectBar.bisecting")}</span>,
              commit: (
                <Button kind="link" className="mono" onClick={() => onShow(testing.id)}>
                  {shortId(testing.id)}
                </Button>
              ),
              summary: testing.commit?.summary ?? "",
            })}
            {bisect.left !== null && (
              <span className="bisect-left">
                {" "}
                {t("bisectBar.commitsCouldBeTheOneValue", { commits: t("count.commit", { count: bisect.left }), value: bisect.steps !== null ? t("bisectBar.aboutTestsToGo", { tests: t("count.test", { count: bisect.steps + 1 }) }) : "" })}
              </span>
            )}
          </>
        ) : (
          <>
            {tx("bisectBar.partMarkACommitThatWorks", { part: <span className="operation-title">{t("bisectBar.bisecting")}</span> })}
          </>
        )}
      </span>
      <span className="operation-buttons">
        {ready && (
          <>
            <button className="bisect-button good" onClick={() => onMark("good")} disabled={busy} title={t("bisectBar.itWorksTheProblemCameLater")}>
              {t("bisectBar.good")}
            </button>
            <button className="bisect-button bad" onClick={() => onMark("bad")} disabled={busy} title={t("bisectBar.itsBrokenTheProblemIsHere")}>
              {t("bisectBar.bad")}
            </button>
            <Button kind="secondary" onClick={() => onMark("skip")} disabled={busy} title={t("bisectBar.cantTellItDoesntBuildSay")}>
              {t("bisectBar.skip")}
            </Button>
          </>
        )}
        {stop}
      </span>
    </div>
  );
}
