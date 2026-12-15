import { useState } from "react";
import type { Access } from "../api";
import type { RepoIdentityControl } from "../app/useIdentities";
import type { RepoAccountControl } from "../app/useRepoAccount";
import { accountOn, type Identity } from "../lib/identities";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { IdentityBadge } from "./IdentityBadge";
import { CheckIcon, PencilIcon, PlusIcon, UserIcon } from "./Icons";
import { t } from "../i18n";

interface Props {
  control: RepoIdentityControl;
  identities: Identity[];
  /** The account the repository signs in as on its site, and what each account may do there. */
  account: RepoAccountControl;
  /** Make a new identity, from what the repository commits as now. */
  onNew: () => void;
  /** Settings, at the identities. */
  onManage: () => void;
}

/** What an identity's account may do in the repository, as the end of a sentence. */
function accessWords(access: Access | undefined): string {
  switch (access) {
    case undefined:
      return "";
    case "push":
      return t("identityChip.whichCanPushHere");
    case "read":
      return t("identityChip.whichCanSeeThisRepositoryBut");
    case "none":
      return t("identityChip.whichHasNoAccessToThis");
    case "unknown":
      return "";
  }
}

/** "maya@acme-studio.example · GitHub account maya-acme, which can push here". */
export function identityDetail(identity: Identity, account: RepoAccountControl): string {
  const site = account.account;
  const own = accountOn(identity, site?.host);
  if (!site || !own) return identity.email;
  const access = account.access ? (account.access[own.user.toLowerCase()] ?? "unknown") : undefined;
  return t("identityChip.emailSiteAccountLoginAccesswords", { email: identity.email, site: site.site, login: own.login, accessWords: accessWords(access) });
}

/**
 * In the status bar, once you have identities: the one the repository commits as (or the
 * email it commits with, when that's none of them). A click lists them, to change it.
 */
export function IdentityChip({ control, identities, account, onNew, onManage }: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number; above: number } | null>(null);
  if (identities.length === 0 || !control.repo) return null;
  const { current, repo } = control;
  const email = repo.email ?? repo.localEmail ?? repo.globalEmail;
  const who = repo.name && email ? `${repo.name} <${email}>` : (email ?? t("identityChip.noNameOrEmail"));
  const requests = account.account?.forge === "gitlab" ? t("identityChip.mergeRequests") : t("identityChip.pullRequests");
  const title = current
    ? t("identityChip.thisRepositoryUsesYourCurrentlabelIdentity", { currentLabel: current.label, value: account.account ? t("identityChip.pushesAndRequests", { requests }) : t("identityChip.andPushes") })
    : t("identityChip.commitsHereAreMadeAsWho", { who });
  const items: MenuItem[] = [
    ...identities.map((identity) => {
      const on = identity.id === current?.id;
      return {
        label: identity.label,
        icon: on ? <CheckIcon /> : <IdentityBadge identity={identity} size={16} />,
        detail: identityDetail(identity, account),
        onSelect: () => {
          if (!on) void control.use(identity);
        },
      };
    }),
    { label: t("identityChip.newIdentity"), icon: <PlusIcon />, separated: true, onSelect: onNew },
    { label: t("identityChip.manageIdentities"), icon: <PencilIcon />, onSelect: onManage },
  ];
  return (
    <>
      <button
        className="status-item status-button status-identity"
        data-tour="identity"
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setMenu({ x: box.left, y: box.bottom + 2, above: box.top - 2 });
          if (identities.some((identity) => accountOn(identity, account.account?.host))) account.askAccess();
        }}
        title={title}
        aria-haspopup="menu"
      >
        {current ? <IdentityBadge identity={current} size={14} /> : <UserIcon size={13} />}
        <span className="button-label">{current?.label ?? email ?? t("identityChip.noEmail")}</span>
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} above={menu.above} onClose={() => setMenu(null)} items={items} />}
    </>
  );
}
