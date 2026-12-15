import { useState } from "react";
import type { MoveCheck, RememberedChoice } from "../api";
import { Dialog } from "./Dialog";
import { Button } from "./ui/Button";
import { list, t } from "../i18n";
import { tx } from "../i18n/rich";

interface Props {
  remote: string;
  /** Its address now, and what the new one has (see moveCheck). */
  from: string;
  check: MoveCheck;
  busy: boolean;
  onCancel: () => void;
  onMove: (then: RememberedChoice) => void;
}

/** "a", "a and b", or "a, b and c". */
const listed = (names: string[]) => list(names);

/** The names, or, many, the first few and how many more. */
const some = (names: string[]) => (names.length <= 4 ? listed(names) : t("moveRemoteDialog.namesAndCountMore", { names: names.slice(0, 3).join(", "), count: names.length - 3 }));

/** The branches here that go too, and the tags: "main, feature/export and the tags". */
const withTags = (names: string[]) =>
  listed([...(names.length <= 4 ? names : [...names.slice(0, 3), t("moveRemoteDialog.countMoreBranches", { count: names.length - 3 })]), t("moveRemoteDialog.theTags")]);

/**
 * A remote's address is changing, and the new address doesn't have some of the branches
 * remembered from the old one, with no branch here: the next fetch would forget them, even
 * those whose commits are all on other branches (a main inside develop is still main). Copy
 * them to the new address (the repository moves over whole), keep them as branches here, or
 * let them go.
 */
export function MoveRemoteDialog({ remote, from, check, busy, onCancel, onMove }: Props) {
  const names = check.missing.map((branch) => branch.name);
  const one = names.length === 1;
  // Those with work found nowhere else here: letting them go loses it.
  const own = check.missing.filter((branch) => branch.commits > 0).map((branch) => branch.name);
  const lost = own.length === 0 ? null : own.length === names.length ? (one ? t("moveRemoteDialog.itsWorkIsntAnywhereElse") : t("moveRemoteDialog.theirWorkIsntAnywhereElse")) : t("moveRemoteDialog.theWorkOnSomeIsntAnywhere", { some: some(own) });
  const [then, setThen] = useState<RememberedChoice>(check.reached ? "copy" : "keep");
  const copied = names.length + check.local.length;
  const go: Record<RememberedChoice, string> = {
    copy: t("moveRemoteDialog.moveAndCopyBranches", { branches: t("count.branch", { count: copied }) }),
    keep: t("moveRemoteDialog.moveAndKeepBranches", { branches: t("count.branch", { count: names.length }) }),
    forget: one ? t("moveRemoteDialog.moveAndLetItGo") : t("moveRemoteDialog.moveAndLetThemGo"),
  };
  const choice = (value: RememberedChoice, label: string, hint: string) => (
    <label className={`merge-method${then === value ? " selected" : ""}`}>
      <input type="radio" name="move-remote" checked={then === value} onChange={() => setThen(value)} />
      <span className="merge-method-label">{label}</span>
      <span className="merge-method-hint">{hint}</span>
    </label>
  );
  return (
    <Dialog
      title={t("moveRemoteDialog.moveRemoteToANewAddress", { remote })}
      wide
      busy={busy}
      onCancel={onCancel}
      buttons={
        <>
          <Button kind="secondary" onClick={onCancel} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button kind={then === "forget" && lost ? "danger" : "primary"} onClick={() => onMove(then)} disabled={busy}>
            {go[then]}
          </Button>
        </>
      }
    >
      <div className="move-from">
        <span>{t("moveRemoteDialog.from")}</span>
        <span className="mono move-old">{from}</span>
        <span>{t("moveRemoteDialog.to")}</span>
        <span className="mono">{check.address}</span>
      </div>
      {!check.reached && (
        <p className="hint warning">
          {t("moveRemoteDialog.theNewAddressCouldntBeReached", { split: (check.problem ?? "").split("\n")[0] })}
        </p>
      )}
      <p>
        {tx(check.reached ? "moveRemoteDialog.theNewAddressDoesntHaveNames" : "moveRemoteDialog.thatsNames", { names: <strong>{some(names)}</strong> })}{" "}
        {own.length === 0
          ? one
            ? t("moveRemoteDialog.itsOnlyRememberedItsCommits")
            : t("moveRemoteDialog.theyreOnlyRememberedTheirCommits")
          : one
            ? t("moveRemoteDialog.itsOnlyRemembered")
            : t("moveRemoteDialog.theyreOnlyRemembered")}
        {own.length > 0 && own.length < names.length && <> {t("moveRemoteDialog.namesHaveWorkFoundNowhereElse", { count: own.length, names: some(own) })}</>}
      </p>
      <div className="merge-methods" role="radiogroup" aria-label={t("moveRemoteDialog.whatToDoWithTheBranches", { remote })}>
        {choice(
          "copy",
          one ? t("moveRemoteDialog.copyItToTheNewAddress") : t("moveRemoteDialog.copyThemToTheNewAddress"),
          t(one ? "moveRemoteDialog.pushesItWithTagsTo" : "moveRemoteDialog.pushesThemWithTagsTo", { withTags: withTags(check.local), address: check.address }),
        )}
        {choice("keep", one ? t("moveRemoteDialog.keepItHereAsABranch") : t("moveRemoteDialog.keepThemHereAsBranches"), t(one ? "moveRemoteDialog.makesNamesABranchHere" : "moveRemoteDialog.makesNamesBranchesHere", { names: some(names) }))}
        {choice(
          "forget",
          one ? t("moveRemoteDialog.letItGo") : t("moveRemoteDialog.letThemGo"),
          t(one ? "moveRemoteDialog.nothingIsCopiedItsForgotten" : "moveRemoteDialog.nothingIsCopiedTheyreForgotten", { after: lost ?? (one ? t("moveRemoteDialog.itsCommitsStayOnYourOther") : t("moveRemoteDialog.theirCommitsStayOnYourOther")) }),
        )}
      </div>
      <p className="hint">{t("moveRemoteDialog.whenTheNewAddressHasThem")}</p>
    </Dialog>
  );
}
