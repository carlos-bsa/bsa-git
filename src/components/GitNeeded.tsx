import { installCommandLineTools } from "../api";
import type { GitInstallState } from "../app/useGitInstall";
import { isMac, isWindows } from "../lib/platform";
import { openInBrowser } from "../lib/weblinks";
import { RefreshIcon, WarningIcon } from "./Icons";
import { Button } from "./ui/Button";
import { t } from "../i18n";

const GIT_FOR_WINDOWS = "https://git-scm.com/download/win";
const GIT_DOWNLOADS = "https://git-scm.com/downloads";

/** This computer, as people call it. */
const computer = isMac ? t("gitNeeded.thisMac") : t("gitNeeded.thisPc");

/** The button that gets git on this system, if there's one to press. */
function GetGit({ install }: { install: GitInstallState }) {
  if (isMac && install.install?.needsCommandLineTools)
    return (
      <Button kind="primary" onClick={() => installCommandLineTools().catch(() => openInBrowser(GIT_DOWNLOADS))}>
        {t("gitNeeded.installTheCommandLineTools")}
      </Button>
    );
  if (isWindows)
    return (
      <Button kind="primary" onClick={() => openInBrowser(GIT_FOR_WINDOWS)} data-url={GIT_FOR_WINDOWS}>
        {t("gitNeeded.getGitForWindows")}
      </Button>
    );
  if (isMac)
    return (
      <Button kind="primary" onClick={() => openInBrowser(GIT_DOWNLOADS)} data-url={GIT_DOWNLOADS}>
        {t("gitNeeded.getGit")}
      </Button>
    );
  return null;
}

function CheckAgain({ install, className = "secondary-button", then }: { install: GitInstallState; className?: string; then?: () => void }) {
  return (
    <button
      className={className}
      onClick={() =>
        void install
          .lookAgain()
          .then(() => then?.())
          .catch(() => {})
      }
      disabled={install.checking}
    >
      <RefreshIcon size={13} className={install.checking ? "spin" : undefined} />
      <span className="button-label">{install.checking ? t("common.checking") : t("gitNeeded.checkAgain")}</span>
    </button>
  );
}

/** How to get git here, in a sentence. */
function howTo(install: GitInstallState): string {
  if (isMac && install.install?.needsCommandLineTools)
    return t("gitNeeded.applesCommandLineToolsBringIt");
  if (isMac) return t("gitNeeded.installItFromGitScmCom");
  if (isWindows) return t("gitNeeded.installGitForWindowsTheStandard");
  return t("gitNeeded.installItWithYourPackageManager");
}

/** On the start screen: ForgeGIT can't do much without git, so this comes first. */
export function GitNeededCard({ install }: { install: GitInstallState }) {
  return (
    <section className="git-needed" role="alert">
      <div className="git-needed-head">
        <WarningIcon size={16} />
        <strong>{t("gitNeeded.forgeGitNeedsGit")}</strong>
      </div>
      <p>
        {t("gitNeeded.itRunsYourOwnGitFor", { computer, howTo: howTo(install), value: isWindows && t("gitNeeded.repositoriesInWslUseTheGit") })}
      </p>
      <div className="git-needed-buttons">
        <GetGit install={install} />
        <CheckAgain install={install} />
      </div>
    </section>
  );
}

/** Over a repository: what's missing, and the same ways to fix it. */
export function GitNeededBanner({ install }: { install: GitInstallState }) {
  return (
    <div className="notice-banner git-needed-banner" role="alert">
      <WarningIcon size={14} />
      <span>{t("gitNeeded.gitIsntInstalledOnComputerSo", { computer, howTo: howTo(install) })}</span>
      <GetGit install={install} />
      <CheckAgain install={install} className="notice-action" />
    </div>
  );
}

/** Over a repository inside WSL when neither its distribution nor Windows has git. `checked`
 * reads the repository again, to see the distribution's git once it's there. */
export function WslGitNeededBanner({ install, distro, checked }: { install: GitInstallState; distro: string; checked: () => void }) {
  return (
    <div className="notice-banner git-needed-banner" role="alert">
      <WarningIcon size={14} />
      <span>
        {t("gitNeeded.gitIsntInstalledInDistroWsl", { distro })}
      </span>
      <CheckAgain install={install} className="notice-action" then={checked} />
    </div>
  );
}

/** git is there, but older than everything needs. */
export function GitOldNote({ install }: { install: GitInstallState }) {
  return (
    <p className="git-old">
      {t("gitNeeded.gitVersionWorksButCheckingA", { version: install.install?.version })}{" "}
      <Button kind="link" onClick={() => openInBrowser(isWindows ? GIT_FOR_WINDOWS : GIT_DOWNLOADS)} data-url={isWindows ? GIT_FOR_WINDOWS : GIT_DOWNLOADS}>
        {t("gitNeeded.getANewerGit")}
      </Button>
    </p>
  );
}
