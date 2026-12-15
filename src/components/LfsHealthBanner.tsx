import type { LfsHealth } from "../api";
import { baseName } from "../lib/paths";
import { CloseIcon, WarningIcon } from "./Icons";
import { Button } from "./ui/Button";
import { locale, t } from "../i18n";

interface Props {
  health: LfsHealth;
  busy: boolean;
  onDownload: () => void;
  onSetUp: () => void;
  /** Open the Git LFS website, to install it. */
  onGetLfs: () => void;
  onDismiss: () => void;
}

/** What to say about `health`, and which button fixes it. */
export function describeLfsHealth(health: LfsHealth): { text: string; fix: "install" | "setUp" | "download" } {
  if (health.notInstalled)
    return {
      text: t("lfsHealthBanner.thisRepositoryStoresFilesWithGit"),
      fix: "install",
    };
  if (health.notSetUp)
    return { text: t("lfsHealthBanner.gitLfsIsInstalledButGit"), fix: "setUp" };
  const names = health.examples.map(baseName);
  const more = health.pointers - names.length;
  const list = more > 0 ? t("lfsHealthBanner.namesAndMoreMore", { names: names.join(", "), more: more.toLocaleString(locale()) }) : names.join(", ");
  return {
    text: t("lfsHealthBanner.countFilesStoredWithGitLfs", { count: health.pointers, value: list ? ` (${list})` : "" }),
    fix: "download",
  };
}

/** Says when Git LFS files are missing here, and offers to fix it. */
export function LfsHealthBanner({ health, busy, onDownload, onSetUp, onGetLfs, onDismiss }: Props) {
  const { text, fix } = describeLfsHealth(health);
  return (
    <div className="notice-banner" role="status" data-tour="lfs-bar">
      <WarningIcon size={14} />
      <span>{text}</span>
      {fix === "install" && (
        <button className="notice-action" onClick={onGetLfs}>
          <span className="button-label">{t("common.getGitLfs")}</span>
        </button>
      )}
      {fix === "setUp" && (
        <button className="notice-action" onClick={onSetUp} disabled={busy} title={t("lfsHealthBanner.runsGitLfsInstallOnceFor")}>
          <span className="button-label">{t("lfsHealthBanner.setUpGitLfs")}</span>
        </button>
      )}
      {fix === "download" && (
        <button className="notice-action" onClick={onDownload} disabled={busy} title={t("lfsHealthBanner.gitLfsPull")}>
          <span className="button-label">{t("lfsHealthBanner.downloadThem")}</span>
        </button>
      )}
      <Button kind="icon" onClick={onDismiss} aria-label={t("common.dismiss")} title={t("common.dismiss")}>
        <CloseIcon size={14} />
      </Button>
    </div>
  );
}
