import type { SubmoduleChange } from "../../api";
import { shortId } from "../../lib/format";
import { SubmoduleIcon } from "../Icons";
import { t } from "../../i18n";

/** What a submodule's change was: the commit it moved from and to, and the commits in between. */
function headline(change: SubmoduleChange): string {
  const { before, after, commits, rewound } = change;
  if (!before && after) return t("diffSubmodule.submoduleAdded");
  if (before && !after) return t("diffSubmodule.submoduleRemoved");
  if (before === after) return change.dirty ? t("diffSubmodule.onlyItsOwnFilesChanged") : t("diffSubmodule.noChange");
  if (commits.length === 0) return t("diffSubmodule.movedToAnotherCommit");
  const count = `${t("count.commit", { count: commits.length })}${change.more ? t("diffSubmodule.orMore") : ""}`;
  return rewound ? t("diffSubmodule.movedBackByCount", { count }) : t("diffSubmodule.movedForwardByCount", { count });
}

export function DiffSubmodule({ change }: { change: SubmoduleChange }) {
  const { before, after } = change;
  return (
    <div className="diff-submodule">
      <div className="diff-submodule-head">
        <SubmoduleIcon size={18} />
        <div>
          <strong>{headline(change)}</strong>
          <div className="diff-submodule-ids">
            {before && <code>{shortId(before)}</code>}
            {before && after && before !== after && <span aria-label={t("diffSubmodule.to")}> → </span>}
            {after && after !== before && <code>{shortId(after)}</code>}
          </div>
        </div>
      </div>
      {change.commits.length > 0 && (
        <ul className={`diff-submodule-commits${change.rewound ? " rewound" : ""}`}>
          {change.commits.map((commit) => (
            <li key={commit.id}>
              <code>{shortId(commit.id)}</code>
              <span>{commit.summary}</span>
            </li>
          ))}
          {change.more && <li className="muted">{t("diffSubmodule.andMore")}</li>}
        </ul>
      )}
      {before && after && before !== after && change.commits.length === 0 && (
        <p className="muted">{t("diffSubmodule.itsCommitsArentDownloadedHereUpdate")}</p>
      )}
      {change.rewound && <p className="muted">{t("diffSubmodule.theseCommitsWereInItsHistory")}</p>}
      {change.dirty && <p className="diff-submodule-dirty">{t("diffSubmodule.itAlsoHasUncommittedChangesOf")}</p>}
    </div>
  );
}
