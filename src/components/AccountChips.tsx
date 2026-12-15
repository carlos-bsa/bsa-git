import { useState } from "react";
import { accountsOn, avatarName, BITBUCKET_ORG, CODEBERG, GITHUB_COM, OFFERED_FORGES, siteName, type Accounts, type Forge } from "../app/useAccounts";
import { Avatar } from "./Avatar";
import { ContextMenu } from "./ContextMenu";
import { UserIcon, WarningIcon } from "./Icons";
import { t } from "../i18n";

interface Props {
  accounts: Accounts;
  onSignIn: (forge: Forge, host?: string) => void;
}

interface Chip {
  forge: Forge;
  /** The site's server. */
  host: string;
  name: string;
  /** The name git keeps the account's sign-in under. */
  user: string | null;
  login: string | null;
  fullName: string | null;
  picture: string | null;
  checking: boolean;
  rejected: boolean;
  /** You're signed in to other accounts on the site too. */
  others: number;
}

/**
 * Who you're signed in as on the sites ForgeGIT offers (OFFERED_FORGES: GitHub and Bitbucket),
 * one chip for each account: a click on a signed-in one offers
 * signing in to another account there or signing out of it, on a signed-out one signing in.
 */
export function AccountChips({ accounts, onSignIn }: Props) {
  const [menu, setMenu] = useState<{ chip: Chip; x: number; y: number } | null>(null);
  const { github, gitlab, bitbucket, forgejo } = accounts;
  const sites = [
    { forge: "github" as const, host: GITHUB_COM, status: github.status, error: github.error },
    { forge: "gitlab" as const, host: gitlab.host, status: gitlab.status, error: gitlab.error },
    { forge: "bitbucket" as const, host: BITBUCKET_ORG, status: bitbucket.status, error: bitbucket.error },
    // Codeberg, to sign in to; the other servers once you have.
    ...forgejo.servers
      .filter((server) => server.host === CODEBERG || server.status?.account || server.status?.tokenRejected || accountsOn(accounts.signedIn, server.host).length > 0)
      .map((server) => ({ forge: "forgejo" as const, host: server.host, status: server.status, error: server.error })),
  ].filter((site) => OFFERED_FORGES.includes(site.forge));
  const chips: Chip[] = sites.flatMap((site) => {
    const name = siteName(site.forge, site.host);
    const here = accountsOn(accounts.signedIn, site.host).filter((account) => account.forge === site.forge);
    const signedOut: Chip = {
      forge: site.forge,
      host: site.host,
      name,
      user: null,
      login: null,
      fullName: null,
      picture: null,
      checking: !site.status && !site.error,
      rejected: Boolean(site.status?.tokenRejected),
      others: here.length,
    };
    const signedIn = here.map((account) => ({
      forge: site.forge,
      host: site.host,
      name,
      user: account.user,
      login: account.rejected ? null : account.login,
      fullName: account.name,
      picture: account.picture,
      checking: false,
      rejected: account.rejected,
      others: here.length - 1,
    }));
    // Not signed in there, or the default account's token was turned down.
    return here.length === 0 || (signedOut.rejected && !here.some((account) => account.isDefault)) ? [signedOut, ...signedIn] : signedIn;
  });
  return (
    <div className="account-chips">
      {chips.map((chip) =>
        chip.login ? (
          <button
            key={`${chip.forge}:${chip.host}:${chip.user}`}
            className="account-chip on"
            title={t("accountChips.signedInToChipnameAsLogin", { chipName: chip.name, login: chip.login, value: chip.fullName ? ` (${chip.fullName})` : "" })}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setMenu({ chip, x: rect.left, y: rect.bottom + 4 });
            }}
          >
            {chip.picture ? <img className="account-picture" src={chip.picture} alt="" /> : <Avatar name={avatarName(chip.login)} email="" size={20} />}
            <span>{chip.name}</span>
            <span className="account-login">@{chip.login}</span>
          </button>
        ) : (
          <button
            key={`${chip.forge}:${chip.host}:${chip.user ?? ""}`}
            className={`account-chip${chip.rejected ? " rejected" : ""}`}
            title={chip.rejected && chip.user ? t("accountChips.theTokenGitKeepsForUser", { user: chip.user, chipName: chip.name }) : undefined}
            onClick={() => onSignIn(chip.forge, chip.host)}
            disabled={chip.checking}
          >
            {chip.rejected ? <WarningIcon size={13} /> : <UserIcon size={13} />}
            <span>{chip.checking ? `${chip.name}…` : chip.rejected ? t("accountChips.signInToChipnameAgain", { chipName: chip.name }) : t("accountChips.signInToChipname", { chipName: chip.name })}</span>
          </button>
        ),
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: t("accountChips.signInToAnotherNameAccount", { name: menu.chip.name }), icon: <UserIcon />, onSelect: () => onSignIn(menu.chip.forge, menu.chip.host) },
            {
              label: menu.chip.others > 0 ? t("accountChips.signOutOfLogin", { login: menu.chip.login }) : t("accountChips.signOutOfName", { name: menu.chip.name }),
              danger: true,
              separated: true,
              detail:
                menu.chip.others > 0
                  ? t("accountChips.yourOtherNameAccountsStaySigned", { count: menu.chip.others, name: menu.chip.name })
                  : t("accountChips.gitForgetsTheTokenTooSo"),
              onSelect: () => accounts.signOut(menu.chip.forge, menu.chip.host, menu.chip.user ?? undefined),
            },
          ]}
        />
      )}
    </div>
  );
}
