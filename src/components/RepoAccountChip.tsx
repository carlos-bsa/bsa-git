import { useState } from "react";
import { avatarName, type SignedInAccount } from "../app/useAccounts";
import { describeAccess, type RepoAccountControl } from "../app/useRepoAccount";
import { Avatar } from "./Avatar";
import { ContextMenu } from "./ContextMenu";
import { CheckIcon, UserIcon } from "./Icons";
import { t } from "../i18n";

interface Props {
  control: RepoAccountControl;
  /** Your accounts as the sites say, for their pictures and names (when known). */
  signedIn: SignedInAccount[];
  onSignInAnother: () => void;
}

/**
 * In the status bar: the account the repository signs in as on its site, when you're signed in
 * to more than one there. A click lists them, with what each may do in the repository, to
 * switch.
 */
export function RepoAccountChip({ control, signedIn, onSignInAnother }: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number; above: number } | null>(null);
  const { account, choices, access } = control;
  if (!control.shown || !account?.user) return null;
  const user = account.user.toLowerCase();
  const find = (name: string) => signedIn.find((one) => one.host.toLowerCase() === account.host.toLowerCase() && one.user.toLowerCase() === name.toLowerCase());
  const current = choices.find((one) => one.user.toLowerCase() === user);
  const login = current?.login ?? account.user;
  const picture = (name: string, shownAs: string, size: number) => {
    const known = find(name);
    return known?.picture ? <img className="status-account-picture" src={known.picture} alt="" width={size} height={size} /> : <Avatar name={avatarName(shownAs)} email="" size={size} />;
  };
  const chosenBy = account.chosenBy === "address" ? t("repoAccountChip.itsRemotesAddressNamesIt") : account.chosenBy === "repository" ? t("repoAccountChip.itsSettingsChooseIt") : t("repoAccountChip.itsTheOneGitUsesUnless");
  return (
    <>
      <button
        className="status-item status-button status-account"
        data-tour="account"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ x: box.left, y: box.bottom + 2, above: box.top - 2 });
          control.askAccess();
        }}
        title={t(account.forge === "gitlab" ? "repoAccountChip.pushesAndMergeRequestsHereUse" : "repoAccountChip.pushesAndPullRequestsHereUse", { site: account.site, login, chosenBy })}
        aria-haspopup="menu"
      >
        {picture(account.user, login, 14)}
        <span className="button-label">{login}</span>
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          above={menu.above}
          onClose={() => setMenu(null)}
          items={[
            ...choices.map((choice) => {
              const on = choice.user.toLowerCase() === user;
              return {
                label: choice.login,
                icon: on ? <CheckIcon /> : picture(choice.user, choice.login, 16),
                detail: access ? describeAccess(access[choice.user.toLowerCase()], account.name, account.site) : t("common.checking"),
                onSelect: () => {
                  if (!on) control.switchTo(choice);
                },
              };
            }),
            // Set in the repository to an account you aren't signed in to here.
            ...(current ? [] : [{ label: account.user, icon: <CheckIcon />, detail: t("repoAccountChip.notSignedInHereChosenby", { chosenBy }), onSelect: () => {}, disabled: true }]),
            { label: t("repoAccountChip.signInToAnotherSiteAccount", { site: account.site }), icon: <UserIcon />, separated: true, onSelect: onSignInAnother },
          ]}
        />
      )}
    </>
  );
}
