import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { chooseRepoAccount, repoAccount, repoAccountAccess, setRepoAccount, type Access, type RepoAccount } from "../api";
import type { ToastMessage } from "../components/Toast";
import { accountsOn, type KnownSignIn } from "./useAccounts";
import { t } from "../i18n";

/** The account a repository signs in as on its site, and switching it. */
export interface RepoAccountControl {
  /** Null until known, and for a repository on no site ForgeGIT knows. */
  account: RepoAccount | null;
  /** Your accounts on its site, as remembered. */
  choices: KnownSignIn[];
  /** Worth showing: you're signed in to more than one account there, or it uses one you aren't signed in to here. */
  shown: boolean;
  /** What each of `choices` may do there (by the name git keeps its sign-in under, in lower case), once asked. */
  access: Record<string, Access> | null;
  /** Ask the site what each account may do there (for the menu). */
  askAccess: () => void;
  /** Sign in to the repository as `account` from now on. */
  switchTo: (account: KnownSignIn) => void;
  /** Read it again, after something else changed it (using an identity there, say). */
  refresh: () => void;
}

/**
 * The account the repository at `path` signs in as. When it chooses none and you're signed in
 * to more than one on its site (of `known`), the one that can push to it is chosen and kept in
 * its settings. `onChanged` runs when the account changes, to ask the site again as it.
 */
export function useRepoAccount(path: string | null, known: KnownSignIn[], notify: (toast: ToastMessage) => void, onChanged: () => void): RepoAccountControl {
  const [account, setAccount] = useState<RepoAccount | null>(null);
  const [access, setAccess] = useState<{ path: string; found: Record<string, Access> } | null>(null);
  const [round, setRound] = useState(0);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  // The accounts as one key, so the same list again doesn't ask again.
  const knownKey = known.map((one) => `${one.forge} ${one.host} ${one.user}`).join("|");
  const knownNow = useRef(known);
  knownNow.current = known;
  const accounts = useCallback(() => knownNow.current.map(({ host, user, login }) => ({ host, user, login })), []);
  // The repository what's shown is for: another one's is cleared at once.
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (shownFor.current !== path) {
      shownFor.current = path;
      setAccount(null);
      setAccess(null);
    }
    if (!path) return;
    let live = true;
    chooseRepoAccount(path, accounts())
      .then((chosen) => {
        if (!live) return;
        setAccount(chosen?.account ?? null);
        if (chosen && chosen.access.length > 0) setAccess({ path, found: Object.fromEntries(chosen.access.map((one) => [one.user.toLowerCase(), one.access])) });
        // Asked before as the default account: ask again as this one.
        if (chosen?.chosen) changed.current();
      })
      .catch(() => {
        // Choosing needs the site; without it, the account is still worth showing.
        repoAccount(path)
          .then((found) => live && setAccount(found))
          .catch(() => {});
      });
    return () => {
      live = false;
    };
  }, [path, knownKey, accounts, round]);
  const choices = useMemo(() => (account ? accountsOn(known, account.host).filter((one) => one.forge === account.forge) : []), [account, known]);
  const user = account?.user ?? null;
  const signedInHere = user !== null && choices.some((one) => one.user.toLowerCase() === user.toLowerCase());
  const shown = Boolean(account && user && (choices.length > 1 || (account.chosenBy !== "default" && !signedInHere)));
  const askAccess = useCallback(() => {
    if (!path) return;
    repoAccountAccess(path, accounts())
      .then((found) => setAccess({ path, found: Object.fromEntries(found.map((one) => [one.user.toLowerCase(), one.access])) }))
      .catch(() => {});
  }, [path, accounts]);
  const switchTo = useCallback(
    (to: KnownSignIn) => {
      if (!path) return;
      setRepoAccount(path, { host: to.host, user: to.user, login: to.login })
        .then((now) => {
          setAccount(now);
          notify({ text: t("useRepoAccount.nownameNowUsesYourSiteAccount", { nowName: now.name, site: now.site, login: to.login }) });
          changed.current();
        })
        .catch((e) => notify({ text: t("useRepoAccount.couldntSwitchAccountsE", { e: String(e) }) }));
    },
    [path, notify],
  );
  const refresh = useCallback(() => setRound((count) => count + 1), []);
  return { account, choices, shown, access: access?.path === path ? access.found : null, askAccess, switchTo, refresh };
}

/** What an account may do in the repository, in a few words. */
export function describeAccess(access: Access | undefined, name: string, site: string): string {
  switch (access) {
    case undefined:
      return t("common.checking");
    case "push":
      return t("useRepoAccount.canPushToName", { name });
    case "read":
      return t("useRepoAccount.canSeeNameButNotPush", { name });
    case "none":
      return t("useRepoAccount.cantSeeThisRepository");
    case "unknown":
      return t("useRepoAccount.siteDidntSay", { site });
  }
}
