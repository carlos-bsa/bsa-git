import type { FileDiff } from "../../api";
import { describeSizes as sizes } from "../../lib/media";
import { ExternalLinkIcon } from "../Icons";
import { Button } from "../ui/Button";
import { t } from "../../i18n";

interface Props {
  diff: FileDiff;
  /** The tool button's text, like "Open in Meld" or "Choose a diff tool…". */
  tool: string;
  onOpen: () => void;
}

/** What can be said about a binary file ForgeGIT can't show: its sizes, and a way to compare it in your diff tool. */
export function DiffBinary({ diff, tool, onOpen }: Props) {
  return (
    <div className="diff-message">
      <strong>
        {diff.tooLarge ? t("diffBinary.tooLongToShowHere") : diff.lfs ? t("diffBinary.storedWithGitLfs") : t("diffBinary.notATextFile")}
      </strong>
      <span>{sizes(diff)}</span>
      <span className="muted">
        {diff.tooLarge
          ? t("diffBinary.yourDiffToolCanShowIt")
          : diff.lfs
            ? t("diffBinary.itsContentsArentTextSoThey")
            : t("diffBinary.forgeGitShowsTextPicturesSoundsVideos")}
      </span>
      <Button kind="outline" className="diff-message-action" onClick={onOpen}>
        <ExternalLinkIcon size={13} />
        <span className="button-label">{tool}</span>
      </Button>
    </div>
  );
}
