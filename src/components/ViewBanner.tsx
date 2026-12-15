import type { Focus } from "../app/constants";
import { baseName } from "../lib/paths";
import { ChevronDownIcon, ChevronUpIcon, EyeIcon, FileHistoryIcon } from "./Icons";
import { Button } from "./ui/Button";
import { Switch } from "./ui/Switch";
import { locale, t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  focus: Focus | null;
  /** Only the checked-out branch's own (first-parent) history is shown. */
  firstParent: boolean;
  /** The branches shown on their own, as full ref names. */
  solo: string[];
  /** The checked-out branch, or "HEAD". */
  branchLabel: string;
  /** Highlighting the user's own commits. */
  mine: boolean;
  /** How many loaded commits are highlighted. */
  focusedCount: number;
  /** For a file's history: the rows of the loaded commits that changed it. */
  pathMatches: number[];
  /** For a file's history: the switch to list only its commits, and whether they're what's listed. */
  onlyCommits: boolean;
  showingOnly: boolean;
  /** More of them can be loaded, while they're listed on their own. */
  moreToLoad: boolean;
  onOnlyCommits: (on: boolean) => void;
  selectedIndex: number | undefined;
  onStep: (direction: -1 | 1) => void;
  /** Leave the highlight, or show every branch again. */
  onShowEverything: () => void;
}

/** Says what part of the history is highlighted or shown, with a way back to all of it. */
export function ViewBanner(props: Props) {
  const { focus, firstParent, solo, branchLabel, mine, focusedCount, pathMatches, selectedIndex, onStep, onShowEverything } = props;
  return (
    <div className="view-banner" role="status">
      {focus?.kind === "path" ? <FileHistoryIcon size={14} /> : <EyeIcon size={14} />}
      {focus?.kind === "path" ? (
        props.showingOnly ? (
          <span>
            {tx("viewBanner.showingTheCommitsValueThatChanged", { commits: t("count.commit", { count: pathMatches.length }), value: props.moreToLoad ? "+" : "", bold: <strong title={focus.path}>
              {baseName(focus.path)}
              {focus.folder ? "/" : ""}
            </strong> })}
          </span>
        ) : (
          <span>
            {tx("viewBanner.highlightingTheCommitsValueThatChanged", { commits: t("count.commit", { count: focus.ids.length }), value: focus.truncated ? "+" : "", bold: <strong title={focus.path}>
              {baseName(focus.path)}
              {focus.folder ? "/" : ""}
            </strong>, value2: focus.ids.length > pathMatches.length && t("viewBanner.countNotLoaded", { count: (focus.ids.length - pathMatches.length).toLocaleString(locale()) }) })}
          </span>
        )
      ) : focus?.kind === "history" ? (
        <span>
          {tx("viewBanner.highlightingFocusnameSHistory", { focusName: <strong>{focus.name}</strong> })}
        </span>
      ) : focus?.kind === "author" ? (
        <span>
          {mine
            ? tx("viewBanner.highlightingYourCommits", { your: <strong>{t("viewBanner.your")}</strong>, focusedCount })
            : tx("viewBanner.highlightingNamesCommits", { name: <strong>{focus.name || focus.email}</strong>, focusedCount })}
        </span>
      ) : firstParent ? (
        <span>
          {tx("viewBanner.showingOnlyBranchlabelSOwnHistory", { branchLabel: <strong>{branchLabel}</strong> })}
        </span>
      ) : (
        <span>
          {tx("viewBanner.showingOnlyBoldAndBranchlabel", { bold: <strong>
            {solo
              .map((name) => name.replace(/^refs\/(heads|remotes|tags)\//, ""))
              .slice(0, 4)
              .join(", ")}
            {solo.length > 4 ? t("viewBanner.andCountMore", { count: solo.length - 4 }) : ""}
          </strong>, branchLabel })}
        </span>
      )}
      {focus?.kind === "path" && pathMatches.length > 0 && (
        <span className="banner-steps">
          <Button kind="icon" onClick={() => onStep(-1)} title={t("viewBanner.newerChange")} aria-label={t("viewBanner.newerChange")}>
            <ChevronUpIcon size={13} />
          </Button>
          <span className="banner-step-count">
            {selectedIndex !== undefined && pathMatches.includes(selectedIndex)
              ? t("viewBanner.countOfPathmatchcount", { count: pathMatches.indexOf(selectedIndex) + 1, pathMatchCount: pathMatches.length })
              : t("count.change", { count: pathMatches.length })}
          </span>
          <Button kind="icon" onClick={() => onStep(1)} title={t("viewBanner.olderChange")} aria-label={t("viewBanner.olderChange")}>
            <ChevronDownIcon size={13} />
          </Button>
        </span>
      )}
      {focus?.kind === "path" && (
        <label className="banner-switch">
          <Switch label={t("viewBanner.onlyTheseCommits")} on={props.onlyCommits} onChange={props.onOnlyCommits} />
          <span>{t("viewBanner.onlyTheseCommits")}</span>
        </label>
      )}
      <Button kind="link" onClick={onShowEverything}>
        {focus?.kind === "path" ? t("common.closeEsc") : focus ? t("viewBanner.showEverythingEsc") : t("viewBanner.showAllBranches")}
      </Button>
    </div>
  );
}
