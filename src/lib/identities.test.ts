import { describe, expect, it } from "vitest";
import type { RepoIdentity } from "../api";
import {
  accountOn,
  blankIdentity,
  describeIdentity,
  describeSigning,
  identityOf,
  identityProblem,
  keyName,
  newIdentityId,
  setupOf,
  stillUsing,
  usedIn,
  type Identity,
} from "./identities";

const site = (forge: string, host: string) => (forge === "github" ? "GitHub" : forge === "forgejo" && host === "codeberg.org" ? "Codeberg" : host);

const WORK: Identity = {
  id: "work",
  label: "Work",
  name: "Maya Chen",
  email: "maya@acme-studio.example",
  signing: "ssh",
  signingKey: "/home/maya/.ssh/id_ed25519_acme.pub",
  sshKey: "/home/maya/.ssh/id_ed25519_acme.pub",
  accounts: [{ forge: "github", host: "github.com", user: "maya-acme", login: "maya-acme" }],
};

const PERSONAL: Identity = {
  id: "personal",
  label: "Personal",
  name: "Maya Chen",
  email: "maya.chen@example.com",
  signing: "gpg",
  signingKey: "3AA5C34371567BD2",
  sshKey: null,
  accounts: [
    { forge: "github", host: "github.com", user: "maya-chen", login: "maya-chen" },
    { forge: "forgejo", host: "codeberg.org", user: "maya", login: "maya" },
  ],
};

function repo(found: Partial<RepoIdentity>): RepoIdentity {
  return { localName: null, localEmail: null, globalName: null, globalEmail: null, name: null, email: null, sshKey: null, ...found };
}

describe("which identity a repository commits as", () => {
  const all = [WORK, PERSONAL];

  it("goes by the email git commits with", () => {
    expect(identityOf(all, repo({ name: "Maya Chen", email: "maya@acme-studio.example" }), "/r", {})).toBe(WORK);
    expect(identityOf(all, repo({ name: "Maya Chen", email: "maya.chen@example.com" }), "/r", {})).toBe(PERSONAL);
  });

  it("ignores case and spaces in the email", () => {
    expect(identityOf(all, repo({ email: " Maya@ACME-studio.example " }), "/r", {})).toBe(WORK);
  });

  it("falls back to this repository's own settings, then the usual ones", () => {
    expect(identityOf(all, repo({ localEmail: "maya@acme-studio.example" }), "/r", {})).toBe(WORK);
    expect(identityOf(all, repo({ globalEmail: "maya.chen@example.com" }), "/r", {})).toBe(PERSONAL);
  });

  it("is none for an email that's none of them, or no email at all", () => {
    expect(identityOf(all, repo({ email: "someone@else.example" }), "/r", {})).toBeNull();
    expect(identityOf(all, repo({}), "/r", {})).toBeNull();
    expect(identityOf(all, null, "/r", {})).toBeNull();
    expect(identityOf([], repo({ email: "maya@acme-studio.example" }), "/r", {})).toBeNull();
  });

  it("tells identities with the same email apart by name, then by the one last given here", () => {
    const client = { ...WORK, id: "client", label: "Client", name: "M. Chen" };
    const again = { ...WORK, id: "again", label: "Work again" };
    expect(identityOf([WORK, client], repo({ name: "M. Chen", email: WORK.email }), "/r", {})).toBe(client);
    // Neither name matches: the email still does.
    expect(identityOf([WORK, client], repo({ name: "Somebody", email: WORK.email }), "/r", {})).toBe(WORK);
    expect(identityOf([WORK, again], repo({ name: "Maya Chen", email: WORK.email }), "/r", {})).toBe(WORK);
    expect(identityOf([WORK, again], repo({ name: "Maya Chen", email: WORK.email }), "/r", { "/r": "again" })).toBe(again);
    // What another repository was given doesn't count.
    expect(identityOf([WORK, again], repo({ name: "Maya Chen", email: WORK.email }), "/r", { "/other": "again" })).toBe(WORK);
  });

  it("doesn't trust what was given here when the repository commits as another since", () => {
    expect(identityOf([WORK, PERSONAL], repo({ email: PERSONAL.email }), "/r", { "/r": "work" })).toBe(PERSONAL);
  });
});

describe("an identity's account", () => {
  it("is the one on the repository's site", () => {
    expect(accountOn(PERSONAL, "codeberg.org")?.login).toBe("maya");
    expect(accountOn(PERSONAL, "GitHub.com")?.login).toBe("maya-chen");
    expect(accountOn(WORK, "gitlab.com")).toBeNull();
    expect(accountOn(WORK, null)).toBeNull();
  });
});

describe("what's sent to use an identity", () => {
  it("is trimmed, with the accounts as git knows them", () => {
    expect(setupOf({ ...WORK, label: " Work ", name: " Maya Chen ", email: " maya@acme-studio.example " })).toEqual({
      label: "Work",
      name: "Maya Chen",
      email: "maya@acme-studio.example",
      signing: "ssh",
      signingKey: "/home/maya/.ssh/id_ed25519_acme.pub",
      sshKey: "/home/maya/.ssh/id_ed25519_acme.pub",
      accounts: [{ host: "github.com", user: "maya-acme", login: "maya-acme" }],
    });
  });

  it("drops a key that signing as usual or never doesn't use", () => {
    expect(setupOf({ ...PERSONAL, signing: "usual" }).signingKey).toBeNull();
    expect(setupOf({ ...PERSONAL, signing: "off" }).signingKey).toBeNull();
    expect(setupOf(PERSONAL).signingKey).toBe("3AA5C34371567BD2");
  });
});

describe("describing an identity", () => {
  it("says who commits, how they're signed, and where it pushes", () => {
    expect(describeIdentity(WORK, site)).toBe(
      "Commits as Maya Chen <maya@acme-studio.example>, signed with the SSH key id_ed25519_acme. Pushes to GitHub as maya-acme. Pushes over SSH with the key id_ed25519_acme.",
    );
    expect(describeIdentity(PERSONAL, site)).toBe(
      "Commits as Maya Chen <maya.chen@example.com>, signed with the GPG key 3AA5C34371567BD2. Pushes to GitHub as maya-chen and Codeberg as maya.",
    );
  });

  it("leaves out what the identity doesn't set", () => {
    expect(describeIdentity({ ...blankIdentity(), name: "Maya Chen", email: "maya@example.com" }, site)).toBe("Commits as Maya Chen <maya@example.com>.");
  });

  it("lists three sites with commas", () => {
    const three = { ...PERSONAL, signing: "usual" as const, accounts: [...PERSONAL.accounts, { forge: "gitlab" as const, host: "gitlab.example.com", user: "mchen", login: "mchen" }] };
    expect(describeIdentity(three, site)).toContain("Pushes to GitHub as maya-chen, Codeberg as maya and gitlab.example.com as mchen.");
  });

  it("says how commits are signed", () => {
    expect(describeSigning({ signing: "usual", signingKey: null })).toBeNull();
    expect(describeSigning({ signing: "off", signingKey: null })).toBe("not signed");
    expect(describeSigning({ signing: "gpg", signingKey: null })).toBe("signed with GPG");
    expect(describeSigning({ signing: "ssh", signingKey: "C:\\Users\\maya\\.ssh\\id_ed25519.pub" })).toBe("signed with the SSH key id_ed25519");
  });

  it("names keys by their file", () => {
    expect(keyName("/home/maya/.ssh/id_ed25519_acme.pub")).toBe("id_ed25519_acme");
    expect(keyName("C:\\Users\\maya\\.ssh\\work key")).toBe("work key");
    expect(keyName("id_rsa")).toBe("id_rsa");
  });
});

describe("checking an identity before it's saved", () => {
  const ok = { ...blankIdentity(), label: "Client", name: "Maya Chen", email: "maya@client.example" };

  it("takes one with a name for it, and a name and email for commits", () => {
    expect(identityProblem(ok, [WORK, PERSONAL])).toBeNull();
  });

  it("says what's missing or wrong", () => {
    expect(identityProblem({ ...ok, label: " " }, [])).toBe("Give the identity a name, like Work.");
    expect(identityProblem({ ...ok, label: "work" }, [WORK])).toBe("You already have an identity called work.");
    expect(identityProblem({ ...ok, name: "" }, [])).toBe("Enter the name to put on commits.");
    expect(identityProblem({ ...ok, name: "Maya <Chen>" }, [])).toMatch(/angle brackets/);
    expect(identityProblem({ ...ok, email: "" }, [])).toBe("Enter the email to put on commits.");
    expect(identityProblem({ ...ok, email: "maya at client" }, [])).toBe('"maya at client" doesn\'t look like an email address.');
    expect(identityProblem({ ...ok, signing: "ssh", signingKey: null }, [])).toBe("Choose the SSH key to sign commits with.");
  });

  it("lets an identity keep its own name when it's edited", () => {
    expect(identityProblem({ ...WORK, email: "maya@new-acme.example" }, [WORK, PERSONAL])).toBeNull();
  });
});

describe("the repositories an identity was given", () => {
  const used = { "/work/notebook": "work", "/work/billing": "work", "/home/garden": "personal" };

  it("are found by the identity", () => {
    expect(usedIn(used, "work")).toEqual(["/work/notebook", "/work/billing"]);
    expect(usedIn(used, "client")).toEqual([]);
  });

  it("are used again after a change only while they still commit as it", () => {
    const repos = {
      "/work/notebook": repo({ localEmail: WORK.email, email: WORK.email }),
      // Changed to another email in a terminal since.
      "/work/billing": repo({ localEmail: "someone@else.example", email: "someone@else.example" }),
      // Gone.
      "/work/old": null,
    };
    expect(stillUsing(WORK, ["/work/notebook", "/work/billing", "/work/old"], repos)).toEqual(["/work/notebook"]);
  });
});

describe("new identities", () => {
  it("get ids of their own", () => {
    expect(newIdentityId()).not.toBe(newIdentityId());
    expect(blankIdentity().signing).toBe("usual");
  });
});
