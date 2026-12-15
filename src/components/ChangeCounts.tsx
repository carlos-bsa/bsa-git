import type { ChangeCounts as Counts } from "../lib/changes";
import { t } from "../i18n";

/** Small coloured counts of added, modified, deleted and conflicted files. */
export function ChangeCounts({ counts }: { counts: Counts }) {
  const chips = [
    { key: "conflicted", value: counts.conflicted, sign: "!", label: t("changeCounts.conflicted") },
    { key: "added", value: counts.added, sign: "+", label: t("changeCounts.addedOrUntracked") },
    { key: "modified", value: counts.modified, sign: "~", label: t("changeCounts.modified") },
    { key: "deleted", value: counts.deleted, sign: "−", label: t("changeCounts.deleted") },
  ].filter((chip) => chip.value > 0);

  return (
    <span className="change-counts">
      {chips.map((chip) => (
        <span key={chip.key} className={`change-count ${chip.key}`} title={`${chip.value} ${chip.label}`}>
          <span className="chip-text">
            {chip.sign}
            {chip.value}
          </span>
        </span>
      ))}
    </span>
  );
}
