import { useState } from "react";
import { changeRequest, type Forge, type RequestChange, type RequestDetails } from "../api";
import { Button } from "./ui/Button";
import { t } from "../i18n";

/**
 * Changing an open request besides reviewing and merging: ready for review or back to a
 * draft, asking more people to review it, and merging by itself once its checks pass.
 * `change` says whether it worked.
 */
export function useRequestChange(repoPath: string, details: RequestDetails | null, onDone: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const change = async (what: RequestChange): Promise<boolean> => {
    if (!details) return false;
    setBusy(true);
    setError(null);
    try {
      onDone(await changeRequest(repoPath, details.number, what));
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, change };
}

/** The names typed to ask for a review: apart by spaces or commas, or on Bitbucket, whose names have spaces in them, by commas. */
export function reviewerNames(forge: Forge, names: string): string[] {
  return names
    .split(forge === "bitbucket" ? /[,\n]+/ : /[\s,]+/)
    .map((name) => name.trim())
    .filter(Boolean);
}

const ASK_PLACEHOLDER: Partial<Record<Forge, string>> = {
  gitlab: t("requestControls.usernamesLikeMayaTheo"),
  bitbucket: t("requestControls.namesOrNicknamesLikeMayaChen"),
};

/** Who to ask for a review: usernames (or teams, on GitHub). */
export function AskForReview({
  forge,
  busy,
  onAsk,
  onCancel,
}: {
  forge: Forge;
  busy: boolean;
  onAsk: (reviewers: string[]) => void;
  onCancel: () => void;
}) {
  const [names, setNames] = useState("");
  const reviewers = reviewerNames(forge, names);
  return (
    <form
      className="request-ask"
      onSubmit={(event) => {
        event.preventDefault();
        if (reviewers.length > 0) onAsk(reviewers);
      }}
    >
      <input
        className="text-input"
        value={names}
        onChange={(event) => setNames(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
        placeholder={ASK_PLACEHOLDER[forge] ?? t("requestControls.usernamesOrTeamsLikeMayaStudio")}
        aria-label={t("requestControls.whoToAsk")}
        autoFocus
        spellCheck={false}
        autoCapitalize="off"
      />
      <Button type="button" kind="link" onClick={onCancel} disabled={busy}>
        {t("common.cancel")}
      </Button>
      <Button type="submit" kind="primary" disabled={busy || reviewers.length === 0}>
        <span className="button-label">{t("requestControls.ask")}</span>
      </Button>
    </form>
  );
}
