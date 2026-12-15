import type { Lock } from "../api";
import { baseName } from "../lib/paths";
import { CloseIcon, UnlockIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";

interface Props {
  /** Your locks on files you've just pushed. */
  locks: Lock[];
  busy: boolean;
  onRelease: () => void;
  onKeep: () => void;
  /** Release them now, and from now on without asking. */
  onAlways: () => void;
}

/** After a push: offers to release your locks on the files you pushed, so your teammates can work on them. */
export function LockReleaseBanner({ locks, busy, onRelease, onKeep, onAlways }: Props) {
  const names = locks.map((lock) => baseName(lock.path));
  const what =
    locks.length === 1
      ? t("lockReleaseBanner.theLockOnNames", { names: names[0] })
      : t("lockReleaseBanner.theLocksOnLockcountFilesNames", { lockCount: locks.length, names: names.slice(0, 3).join(", "), value: locks.length > 3 ? ", …" : "" });
  return (
    <div className="notice-banner info" role="status">
      <UnlockIcon size={14} />
      <span>
        {t("lockReleaseBanner.youPushedYourChangesButStill", { count: locks.length, what })}
      </span>
      <Button kind="link" onClick={onAlways} disabled={busy} title={t("lockReleaseBanner.releaseThemNowAndAfterEvery")}>
        {t("lockReleaseBanner.always")}
      </Button>
      <button className="notice-action" onClick={onRelease} disabled={busy}>
        <span className="button-label">{t("lockReleaseBanner.releaseLocks", { count: locks.length })}</span>
      </button>
      <Button kind="icon" onClick={onKeep} aria-label={t("lockReleaseBanner.keepThem")} title={t("lockReleaseBanner.keepThem")}>
        <CloseIcon size={14} />
      </Button>
    </div>
  );
}
