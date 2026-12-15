import { useState } from "react";
import type { CommitRow } from "../api";
import { shortId } from "../lib/format";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";
import { tx } from "../i18n/rich";

/** A commit before the checked-out one that may have worked, named by its tag when it has one. */
export interface GoodChoice {
  commit: CommitRow;
  tag: string | null;
}

interface Props {
  /** The commit that worked (chosen from a commit's menu), or the ones to choose from. */
  good: CommitRow | GoodChoice[];
  /** The checked-out one, which doesn't. */
  bad: { id: string; label: string; summary: string };
  /** How many commits lie between the good one and the bad one. */
  between: (good: CommitRow) => number;
  onCancel: () => void;
  onStart: (good: CommitRow) => void;
}

/** Start bisecting: find the first bad commit between one that worked and the checked-out one. */
export function BisectDialog({ good, bad, between, onCancel, onStart }: Props) {
  const choices = Array.isArray(good) ? good : null;
  // From the menu bar: the newest tag before the checked-out commit, else the oldest commit offered.
  const [chosen, setChosen] = useState(() => (choices ? (choices.find((choice) => choice.tag) ?? choices[choices.length - 1])?.commit.id : undefined));
  const worked = choices ? choices.find((choice) => choice.commit.id === chosen)?.commit : (good as CommitRow);
  const count = worked ? between(worked) : 0;
  const tests = Math.max(1, Math.ceil(Math.log2(count + 1)));
  return (
    <Dialog
      title={t("bisectDialog.findTheCommitThatBrokeIt")}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          <Button kind="primary" onClick={() => worked && onStart(worked)} disabled={!worked} autoFocus>
            {t("bisectDialog.startBisecting")}
          </Button>
        </>
      }
    >
      <dl className="bisect-ends">
        <dt className="good">{choices ? <label htmlFor="bisect-good">{t("bisectDialog.worked")}</label> : t("bisectDialog.worked")}</dt>
        <dd>
          {choices ? (
            <select id="bisect-good" className="text-input bisect-good" value={chosen} onChange={(event) => setChosen(event.target.value)}>
              {choices.some((choice) => choice.tag) && (
                <optgroup label={t("common.tags")}>
                  {choices
                    .filter((choice) => choice.tag)
                    .map(({ commit, tag }) => (
                      <option key={commit.id} value={commit.id}>
                        {tag} · {commit.summary}
                      </option>
                    ))}
                </optgroup>
              )}
              <optgroup label={t("common.commits")}>
                {choices
                  .filter((choice) => !choice.tag)
                  .map(({ commit }) => (
                    <option key={commit.id} value={commit.id}>
                      {shortId(commit.id)} · {commit.summary}
                    </option>
                  ))}
              </optgroup>
            </select>
          ) : (
            <>
              <span className="mono">{shortId(worked!.id)}</span> {worked!.summary}
            </>
          )}
        </dd>
        <dt className="bad">{t("bisectDialog.broken")}</dt>
        <dd>
          <span className="mono">{bad.label}</span> {bad.summary}
        </dd>
      </dl>
      <p className="dialog-note-line">
        {tx("bisectDialog.forgeGitChecksOutTheCommitHalfway", { count: tests, bold: <strong>{t("bisectDialog.good")}</strong>, bold2: <strong>{t("bisectDialog.bad")}</strong>, number: count, bold3: <strong>{t("bisectDialog.stop")}</strong> })}
      </p>
    </Dialog>
  );
}
