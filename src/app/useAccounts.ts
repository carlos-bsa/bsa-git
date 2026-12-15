import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  bitbucketStatus,
  forgejoStatus,
  gitHubStatus,
  gitLabStatus,
  signOutOfBitbucket,
  signOutOfForgejo,
  signOutOfGitHub,
  signOutOfGitLab,
  type BitbucketStatus,
  type ForgejoStatus,
  type GitHubStatus,
  type GitLabStatus,
  type KnownAccount,
} from "../api";
import { useStoredState } from "../lib/settings";
import type { ToastMessage } from "../components/Toast";
import type { Forge } from "../api";
import { t } from "../i18n";
export type { Forge };

/** The sites ForgeGIT offers to sign in to (Blacksmith Agency uses GitHub and Bitbucket). GitLab
 *  and Forgejo/Codeberg support is still in the code, but nothing offers them. */
export const OFFERED_FORGES: readonly Forge[] = ["github", "bitbucket"];

/** GitHub's server. */
export const GITHUB_COM = "github.com";

/** The GitLab server people sign in to unless they choose another. */
export const GITLAB_COM = "gitlab.com";

/** Codeberg's server: always among the Forgejo servers. */
export const CODEBERG = "codeberg.org";

/** Bitbucket's server: what your Bitbucket accounts are known by. */
export const BITBUCKET_ORG = "bitbucket.org";

/** The Settings section with Codeberg and the other Forgejo servers. */
export const FORGEJO_SECTION = "Codeberg and Forgejo";

/** The Settings section for signing in to a site. */
export const accountSection = (forge: Forge) => (forge === "github" ? "GitHub" : forge === "gitlab" ? "GitLab" : forge === "bitbucket" ? "Bitbucket" : FORGEJO_SECTION);

/** What to call a Forgejo server: Codeberg, or its name. */
export const forgejoName = (host: string) => (host === CODEBERG ? "Codeberg" : host);

/** What to call a site: "GitHub", "GitLab" (or its server), "Bitbucket", "Codeberg" (or the Forgejo server). */
export const siteName = (forge: Forge, host: string) =>
  forge === "github" ? "GitHub" : forge === "gitlab" ? (host === GITLAB_COM ? "GitLab" : host) : forge === "bitbucket" ? "Bitbucket" : forgejoName(host);

/** Who's signed in to one Forgejo server. */
export interface ForgejoServer {
  host: string;
  status: ForgejoStatus | null;
  error: string | null;
}

/**
 * One of your accounts on a site, as ForgeGIT remembers it: git's credential helper keeps
 * the sign-ins, but can't list them.
 */
export interface KnownSignIn extends KnownAccount {
  forge: Forge;
}

/** One of your accounts on a site, as the site says. */
export interface SignedInAccount extends KnownSignIn {
  name: string | null;
  picture: string | null;
  /** The site no longer accepts the token git keeps for it. */
  rejected: boolean;
  /** Git signs in to the site as it unless a repository chooses another account. */
  isDefault: boolean;
}

/**
 * What an account's initials (and their colour) come from when it has no picture: its login,
 * as words ("maya-acme" is MA), as two accounts of one person have the same name.
 */
export const avatarName = (login: string) => login.replace(/[-_.]+/g, " ");

/** Whether two accounts are the same one: on the same server, under the same name. */
export const sameAccount = (a: KnownAccount, b: KnownAccount) => a.host.toLowerCase() === b.host.toLowerCase() && a.user.toLowerCase() === b.user.toLowerCase();

/** Your accounts on one site, of `accounts`. */
export const accountsOn = <T extends KnownAccount>(accounts: T[], host: string) => accounts.filter((account) => account.host.toLowerCase() === host.toLowerCase());

export interface Accounts {
  /** Each site's default account: the one git signs in as unless a repository chooses another. */
  github: { status: GitHubStatus | null; error: string | null };
  gitlab: { status: GitLabStatus | null; error: string | null; host: string; setHost: (host: string) => void };
  bitbucket: { status: BitbucketStatus | null; error: string | null };
  /** Codeberg, then the other Forgejo servers you signed in to. */
  forgejo: {
    servers: ForgejoServer[];
    /** Keep `host` among the servers (after signing in to it). */
    add: (host: string) => void;
    /** The server the sign-in is for: one of them, or "" for another. */
    signingIn: string;
    setSigningIn: (host: string) => void;
  };
  /** Every account you signed in to here, as remembered (no need to ask the sites). */
  known: KnownSignIn[];
  /** Every account you're signed in to, as the sites say, site by site: each site's default first. */
  signedIn: SignedInAccount[];
  /** Remember an account you just signed in to. */
  remember: (account: KnownSignIn) => void;
  /** Ask again who's signed in (after signing in, say). */
  recheck: () => void;
  /**
   * Sign out of an account (git forgets its token too), and say so: `user` on the site, else
   * its default account. A Forgejo server other than Codeberg is forgotten once no one's signed in there.
   */
  signOut: (forge: Forge, host?: string, user?: string) => void;
}

/** How a remembered account is known, for the ones checked. */
const keyOf = (account: KnownSignIn) => `${account.forge} ${account.host.toLowerCase()} ${account.user.toLowerCase()}`;

/** What a site says about one of the accounts beyond its default. */
interface Checked {
  account: SignedInAccount | null;
  /** The account is still signed in (or its token was turned down): git still keeps it. */
  kept: boolean;
}

/**
 * Who's signed in to GitHub, to your GitLab server, to Bitbucket and to your Forgejo servers,
 * going by the tokens git keeps: each site's default account, and the others you signed in to
 * here. Asked once `active` (the start screen, Settings or the clone dialog is showing), and
 * again after `recheck`. Null until known.
 */
export function useAccounts(active: boolean, notify: (toast: ToastMessage) => void): Accounts {
  const [host, setHost] = useStoredState<string>("accounts.gitlab.host", GITLAB_COM);
  const [others, setOthers] = useStoredState<string[]>("accounts.forgejo.servers", []);
  const [known, setKnown] = useStoredState<KnownSignIn[]>("accounts.signedIn", []);
  const hosts = useMemo(() => [CODEBERG, ...others.filter((other) => other !== CODEBERG)], [others]);
  const [github, setGitHub] = useState<Accounts["github"]>({ status: null, error: null });
  const [gitlab, setGitLab] = useState<{ status: GitLabStatus | null; error: string | null }>({ status: null, error: null });
  const [bitbucket, setBitbucket] = useState<Accounts["bitbucket"]>({ status: null, error: null });
  const [forgejo, setForgejo] = useState<Record<string, Omit<ForgejoServer, "host">>>({});
  const [checked, setChecked] = useState<Record<string, Checked>>({});
  const [signingIn, setSigningIn] = useState(CODEBERG);
  const [checks, setChecks] = useState(0);
  // The accounts to check once each site says which is its default.
  const knownNow = useRef(known);
  knownNow.current = known;
  useEffect(() => {
    if (!active) return;
    let live = true;
    // The other accounts you signed in to on a site, once its default (`user`) is known.
    const checkOthers = <S>(forge: Forge, server: string, user: string | null, status: (user: string) => Promise<S>, read: (status: S) => { account: SignedInAccount | null; rejected: boolean }) => {
      const site = knownNow.current.filter((account) => account.forge === forge && account.host.toLowerCase() === server.toLowerCase());
      for (const account of site) {
        if (user && account.user.toLowerCase() === user.toLowerCase()) continue;
        status(account.user)
          .then((answer) => {
            if (!live) return;
            const { account: found, rejected } = read(answer);
            const kept = Boolean(found) || rejected;
            setChecked((all) => ({ ...all, [keyOf(account)]: { account: found ?? (rejected ? { ...account, name: null, picture: null, rejected, isDefault: false } : null), kept } }));
            // Git no longer keeps it (signed out in a terminal, say).
            if (!kept) setKnown((all) => all.filter((other) => !(other.forge === forge && sameAccount(other, account))));
          })
          .catch(() => {});
      }
    };
    gitHubStatus()
      .then((status) => {
        if (!live) return;
        setGitHub({ status, error: null });
        checkOthers("github", GITHUB_COM, status.account?.login ?? null, gitHubStatus, (other) => ({
          account: other.account && { forge: "github", host: GITHUB_COM, user: other.account.login, login: other.account.login, name: other.account.name, picture: other.account.picture, rejected: false, isDefault: false },
          rejected: other.tokenRejected,
        }));
      })
      .catch((e) => live && setGitHub({ status: null, error: String(e) }));
    gitLabStatus(host)
      .then((status) => {
        if (!live) return;
        setGitLab({ status, error: null });
        checkOthers("gitlab", host, status.account?.username ?? null, (user) => gitLabStatus(host, user), (other) => ({
          account: other.account && { forge: "gitlab", host, user: other.account.username, login: other.account.username, name: other.account.name, picture: other.account.picture, rejected: false, isDefault: false },
          rejected: other.tokenRejected,
        }));
      })
      .catch((e) => live && setGitLab({ status: null, error: String(e) }));
    bitbucketStatus()
      .then((status) => {
        if (!live) return;
        setBitbucket({ status, error: null });
        checkOthers("bitbucket", BITBUCKET_ORG, status.account?.email ?? null, bitbucketStatus, (other) => ({
          account: other.account && { forge: "bitbucket", host: BITBUCKET_ORG, user: other.account.email, login: other.account.username, name: other.account.name, picture: other.account.picture, rejected: false, isDefault: false },
          rejected: other.tokenRejected,
        }));
      })
      .catch((e) => live && setBitbucket({ status: null, error: String(e) }));
    for (const server of hosts) {
      forgejoStatus(server)
        .then((status) => {
          if (!live) return;
          setForgejo((all) => ({ ...all, [server]: { status, error: null } }));
          checkOthers("forgejo", server, status.account?.username ?? null, (user) => forgejoStatus(server, user), (other) => ({
            account: other.account && { forge: "forgejo", host: server, user: other.account.username, login: other.account.username, name: other.account.name, picture: other.account.picture, rejected: false, isDefault: false },
            rejected: other.tokenRejected,
          }));
        })
        .catch((e) => live && setForgejo((all) => ({ ...all, [server]: { status: null, error: String(e) } })));
    }
    return () => {
      live = false;
    };
  }, [active, checks, host, hosts, setKnown]);
  const recheck = useCallback(() => setChecks((count) => count + 1), []);
  const add = useCallback(
    (server: string) => {
      if (server !== CODEBERG && !others.includes(server)) setOthers([...others, server]);
    },
    [others, setOthers],
  );
  const remember = useCallback(
    (account: KnownSignIn) =>
      setKnown((all) => {
        const at = all.findIndex((other) => other.forge === account.forge && sameAccount(other, account));
        if (at < 0) return [...all, account];
        if (all[at].login === account.login) return all;
        return all.map((other, index) => (index === at ? account : other));
      }),
    [setKnown],
  );
  // Each site's default account, as its status says.
  const defaults = useMemo(() => {
    const found: SignedInAccount[] = [];
    const base = { rejected: false, isDefault: true };
    const gh = github.status?.account;
    if (gh) found.push({ ...base, forge: "github", host: GITHUB_COM, user: gh.login, login: gh.login, name: gh.name, picture: gh.picture });
    const gl = gitlab.status?.account;
    if (gl && gitlab.status) found.push({ ...base, forge: "gitlab", host: gitlab.status.host, user: gl.username, login: gl.username, name: gl.name, picture: gl.picture });
    const bb = bitbucket.status?.account;
    if (bb) found.push({ ...base, forge: "bitbucket", host: BITBUCKET_ORG, user: bb.email, login: bb.username, name: bb.name, picture: bb.picture });
    for (const server of hosts) {
      const fj = forgejo[server]?.status?.account;
      if (fj) found.push({ ...base, forge: "forgejo", host: server, user: fj.username, login: fj.username, name: fj.name, picture: fj.picture });
    }
    return found;
  }, [github.status, gitlab.status, bitbucket.status, forgejo, hosts]);
  // A default account signed in to before there was a list (or in a terminal) joins it.
  useEffect(() => {
    for (const account of defaults) {
      if (!knownNow.current.some((other) => other.forge === account.forge && sameAccount(other, account))) {
        remember({ forge: account.forge, host: account.host, user: account.user, login: account.login });
      }
    }
  }, [defaults, remember]);
  const signedIn = useMemo(() => {
    const sites = [
      { forge: "github" as const, host: GITHUB_COM },
      { forge: "gitlab" as const, host },
      { forge: "bitbucket" as const, host: BITBUCKET_ORG },
      ...hosts.map((server) => ({ forge: "forgejo" as const, host: server })),
    ];
    return sites.flatMap((site) => {
      const first = defaults.filter((account) => account.forge === site.forge && account.host.toLowerCase() === site.host.toLowerCase());
      const rest = known
        .filter((account) => account.forge === site.forge && account.host.toLowerCase() === site.host.toLowerCase() && !first.some((other) => sameAccount(other, account)))
        .flatMap((account) => {
          const found = checked[keyOf(account)]?.account;
          return found ? [{ ...found, user: account.user }] : [];
        });
      return [...first, ...rest];
    });
  }, [defaults, known, checked, host, hosts]);
  const signOut = useCallback(
    (forge: Forge, server?: string, user?: string) => {
      const site = forge === "github" ? GITHUB_COM : forge === "gitlab" ? host : forge === "bitbucket" ? BITBUCKET_ORG : (server ?? CODEBERG);
      const account = user
        ? signedIn.find((one) => one.forge === forge && sameAccount(one, { host: site, user, login: user }))
        : signedIn.find((one) => one.forge === forge && one.isDefault && one.host.toLowerCase() === site.toLowerCase());
      const login = account?.login ?? user;
      if (!login) return;
      const name = siteName(forge, site);
      const who = account?.user ?? login;
      const done =
        forge === "github" ? signOutOfGitHub(who) : forge === "gitlab" ? signOutOfGitLab(site, who) : forge === "bitbucket" ? signOutOfBitbucket(who, account?.login ?? null) : signOutOfForgejo(site, who);
      const left = accountsOn(signedIn, site).filter((one) => one.forge === forge && !sameAccount(one, { host: site, user: who, login }));
      done
        .then(() => {
          notify({ text: left.length > 0 ? t("useAccounts.signedOutOfNameAsLogin", { name, login }) : t("useAccounts.signedOutOfName", { name }) });
          setKnown((all) => all.filter((other) => !(other.forge === forge && sameAccount(other, { host: site, user: who, login }))));
          if (forge === "forgejo" && site !== CODEBERG && left.length === 0) setOthers(others.filter((other) => other !== site));
        })
        .catch((e) => notify({ text: t("useAccounts.couldntSignOutE", { e: String(e) }) }))
        .finally(recheck);
    },
    [host, notify, others, recheck, setKnown, setOthers, signedIn],
  );
  const servers = useMemo(() => hosts.map((server) => ({ host: server, status: forgejo[server]?.status ?? null, error: forgejo[server]?.error ?? null })), [hosts, forgejo]);
  return {
    github,
    gitlab: { ...gitlab, host, setHost },
    bitbucket,
    forgejo: { servers, add, signingIn, setSigningIn },
    known,
    signedIn,
    remember,
    recheck,
    signOut,
  };
}

/**
 * Opens the sign-in for a site: for a Forgejo server, `host`'s (Codeberg when not given, ""
 * for one to type).
 */
export function openSignIn(accounts: Accounts, show: (overlay: "signIn" | "gitlabSignIn" | "forgejoSignIn" | "bitbucketSignIn") => void) {
  return (forge: Forge, host?: string) => {
    if (forge === "forgejo") accounts.forgejo.setSigningIn(host ?? CODEBERG);
    show(forge === "github" ? "signIn" : forge === "gitlab" ? "gitlabSignIn" : forge === "bitbucket" ? "bitbucketSignIn" : "forgejoSignIn");
  };
}
