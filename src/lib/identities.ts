// Your identities, like Work and Personal: the name and email on commits, how they're signed,
// the SSH key pushes use and your account on each site. One is chosen for each repository,
// in its own git settings, so git in a terminal follows it too.
import type { Forge, IdentitySetup, KnownAccount, RepoIdentity, SigningMode } from "../api";
import { t } from "../i18n";

/** One of your accounts, on its site. */
export type IdentityAccount = KnownAccount & { forge: Forge };

/** What to call a site, like "GitHub" or "Codeberg". */
export type SiteName = (forge: Forge, host: string) => string;

/** What Settings keeps for one identity. */
export interface Identity {
  /** Stays the same when it's renamed. */
  id: string;
  /** What you call it, like "Work". */
  label: string;
  /** The name and email on commits. */
  name: string;
  email: string;
  /** As git is set up everywhere ("usual"), never ("off"), or with a GPG or SSH key. */
  signing: SigningMode;
  /** A GPG key's id (none: GPG's key for the email), or an SSH public key's file. */
  signingKey: string | null;
  /** The public key's file (.pub) of the SSH key to push with; null: as ssh is set up. */
  sshKey: string | null;
  /** Your account on each site, at most one a site. */
  accounts: IdentityAccount[];
}

/** Where the identities are kept (with ForgeGIT's other settings). */
export const IDENTITIES = "identities";

/** Which identity each repository was last given here, by its folder (this computer's only). */
export const USED_IDENTITIES = "identities.used";

/** An identity that's still to be filled in. */
export function blankIdentity(): Identity {
  return { id: newIdentityId(), label: "", name: "", email: "", signing: "usual", signingKey: null, sshKey: null, accounts: [] };
}

export function newIdentityId(): string {
  return `identity-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** What the backend takes to use `identity` in a repository. */
export function setupOf(identity: Identity): IdentitySetup {
  return {
    label: identity.label.trim(),
    name: identity.name.trim(),
    email: identity.email.trim(),
    signing: identity.signing,
    signingKey: identity.signing === "gpg" || identity.signing === "ssh" ? identity.signingKey : null,
    sshKey: identity.sshKey,
    accounts: identity.accounts.map(({ host, user, login }) => ({ host, user, login })),
  };
}

const same = (a: string | null | undefined, b: string | null | undefined) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

/**
 * The identity a repository commits as: the one with the email (and name) git commits with
 * there. When several share them, the one last given to the repository here, else the first.
 */
export function identityOf(identities: Identity[], repo: RepoIdentity | null, path: string | null, used: Record<string, string>): Identity | null {
  if (!repo) return null;
  const email = repo.email ?? repo.localEmail ?? repo.globalEmail;
  const name = repo.name ?? repo.localName ?? repo.globalName;
  if (!email) return null;
  const withEmail = identities.filter((identity) => same(identity.email, email));
  if (withEmail.length === 0) return null;
  const named = withEmail.filter((identity) => same(identity.name, name));
  const candidates = named.length > 0 ? named : withEmail;
  const last = path ? used[path] : undefined;
  return candidates.find((identity) => identity.id === last) ?? candidates[0];
}

/** The identity's account on a site (by its server, like "github.com"), if it has one. */
export function accountOn(identity: Identity, host: string | null | undefined): IdentityAccount | null {
  if (!host) return null;
  return identity.accounts.find((account) => account.host.toLowerCase() === host.toLowerCase()) ?? null;
}

/** A key's name, from its file: "id_ed25519_acme" for ~/.ssh/id_ed25519_acme.pub. */
export function keyName(file: string): string {
  const base = file.slice(Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\")) + 1);
  return base.endsWith(".pub") ? base.slice(0, -4) : base;
}

/** How the identity signs, in a few words: "signed with the SSH key id_ed25519_acme". */
export function describeSigning(identity: Pick<Identity, "signing" | "signingKey">): string | null {
  switch (identity.signing) {
    case "usual":
      return null;
    case "off":
      return t("identities.notSigned");
    case "gpg":
      return identity.signingKey ? t("identities.signedWithTheGpgKeySigningkey", { signingKey: identity.signingKey }) : t("identities.signedWithGpg");
    case "ssh":
      return identity.signingKey ? t("identities.signedWithTheSshKeyKeyname", { keyName: keyName(identity.signingKey) }) : t("identities.signedWithSsh");
  }
}

/** "GitHub as maya-acme and Codeberg as maya". */
function describeAccounts(accounts: IdentityAccount[], siteName: SiteName): string {
  const each = accounts.map((account) => t("identities.siteAsLogin", { site: siteName(account.forge, account.host), login: account.login }));
  return each.length <= 1 ? (each[0] ?? "") : t("identities.eachAndEach2", { each: each.slice(0, -1).join(", "), each2: each[each.length - 1] });
}

/**
 * The identity in a sentence or two, for Settings: "Commits as Maya Chen <maya@acme.example>,
 * signed with the SSH key id_ed25519_acme. Pushes to GitHub as maya-acme."
 */
export function describeIdentity(identity: Identity, siteName: SiteName): string {
  const signing = describeSigning(identity);
  const parts = [t("identities.commitsAsIdentitynameEmailValue", { identityName: identity.name, email: identity.email, value: signing ? `, ${signing}` : "" })];
  if (identity.accounts.length > 0) parts.push(t("identities.pushesToAccounts", { accounts: describeAccounts(identity.accounts, siteName) }));
  if (identity.sshKey) parts.push(t("identities.pushesOverSshWithTheKey", { keyName: keyName(identity.sshKey) }));
  return parts.join(" ");
}

/** What's wrong with an identity before it's saved, if anything. */
export function identityProblem(identity: Identity, others: Identity[]): string | null {
  const label = identity.label.trim();
  if (!label) return t("identities.giveTheIdentityANameLike");
  if (others.some((other) => other.id !== identity.id && same(other.label, label))) return t("identities.youAlreadyHaveAnIdentityCalled", { label });
  if (!identity.name.trim()) return t("identities.enterTheNameToPutOn");
  if (/[<>\n\r]/.test(identity.name)) return t("identities.theNameOnCommitsCantContain");
  const email = identity.email.trim();
  if (!email) return t("identities.enterTheEmailToPutOn");
  if (!email.includes("@") || /[\s<>]/.test(email)) return t("identities.emailDoesntLookLikeAnEmail", { email });
  if (identity.signing === "ssh" && !identity.signingKey) return t("identities.chooseTheSshKeyToSign");
  return null;
}

/** The repositories (by folder) last given the identity `id` here. */
export function usedIn(used: Record<string, string>, id: string): string[] {
  return Object.entries(used)
    .filter(([, identity]) => identity === id)
    .map(([path]) => path);
}

/**
 * After an identity changed from `before`, the repositories to use it in again: those it
 * was given, which still commit as it was (not changed to another since, in a terminal say).
 */
export function stillUsing(before: Identity, paths: string[], repos: Record<string, RepoIdentity | null>): string[] {
  return paths.filter((path) => {
    const repo = repos[path];
    return repo !== null && repo !== undefined && same(repo.localEmail ?? repo.email, before.email);
  });
}
