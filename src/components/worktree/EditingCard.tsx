import type { EditingCommit } from "../../api";
import { relativeTime, shortId } from "../../lib/format";
import { PencilIcon } from "../Icons";
import { t } from "../../i18n";

/**
 * The commit whose contents are being edited, at the top of the panel: which one it is, and
 * what saving it does.
 */
export function EditingCard({ editing }: { editing: EditingCommit }) {
  const summary = editing.message.split("\n")[0];
  const later = editing.later.length;
  return (
    <div className="editing-card" role="status">
      <PencilIcon size={16} />
      <div>
        <div className="editing-card-summary">{summary || t("editingCard.noMessage")}</div>
        <div className="editing-card-meta">
          <span className="mono">{shortId(editing.id)}</span> · {editing.authorName}, {relativeTime(editing.time)}
        </div>
        <p className="editing-card-note">
          {t("editingCard.itsChangesAreStagedAsThey", { value: later === 0
            ? t("editingCard.saveItWhenItsReady")
            : t("editingCard.whenYouSaveItTheCount", { count: later }) })}
        </p>
      </div>
    </div>
  );
}
