import type { ReactNode } from "react";
import { FOLDED_KEY, foldedParts, toggledPart, type DetailsPart } from "../lib/detailsParts";
import { useStoredState } from "../lib/settings";
import { ChevronRightIcon } from "./Icons";
import { t } from "../i18n";

/** Which parts of a commit's details are folded, the same for every commit, and folding or opening one. */
export function useFoldedParts(): { isFolded: (part: DetailsPart) => boolean; toggle: (part: DetailsPart) => void } {
  const [stored, setStored] = useStoredState<unknown>(FOLDED_KEY, []);
  const folded = foldedParts(stored);
  return {
    isFolded: (part) => folded.includes(part),
    toggle: (part) => setStored((current: unknown) => toggledPart(foldedParts(current), part)),
  };
}

interface Props {
  part: DetailsPart;
  title: string;
  /** What's in it, in one line, for when it's folded. */
  summary: ReactNode;
  /** Beside the heading while it's open, like which site it's from. */
  head?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * A part of a commit's details, under a small heading that folds it: folded, it's the heading
 * and one line saying what's in it, so the files come up the panel. It stays folded for every
 * commit until it's opened again.
 */
export function DetailsSection({ part, title, summary, head, className, children }: Props) {
  const { isFolded, toggle } = useFoldedParts();
  const folded = isFolded(part);
  return (
    <section className={`details-section${className ? ` ${className}` : ""}${folded ? " folded" : ""}`} data-part={part}>
      <div className="details-section-head">
        <h3>
          <button className="details-fold" aria-expanded={!folded} onClick={() => toggle(part)} title={folded ? t("detailsSection.showAllOfIt") : t("detailsSection.foldItToOneLineFor")}>
            <ChevronRightIcon size={11} />
            <span className="button-label">{title}</span>
          </button>
        </h3>
        {folded ? <span className="details-fold-summary">{summary}</span> : head}
      </div>
      {!folded && children}
    </section>
  );
}
