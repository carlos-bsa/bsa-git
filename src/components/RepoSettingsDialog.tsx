import { useCallback, useEffect, useState } from "react";
import { repoIdentity, signingSettings, type Action, type RepoIdentity, type SigningMode, type SigningSettings, type Tracker } from "../api";
import { ActivityIcon, CheckIcon, CloudIcon, FolderIcon, GlobeIcon, KeyIcon, LockIcon, MergeIcon, UserIcon } from "./Icons";
import { useRemoteRows } from "./RemoteSettingsRows";
import { useLfsSettingsRows } from "./LfsSettingsRows";
import { useSparseRows } from "./SparseSettingsRows";
import { useSpeedRows } from "./SpeedSettingsRows";
import { useIssueRows } from "./IssueSettingsRows";
import { useTemplateRows } from "./TemplateSettingsRows";
import { useUnityRows } from "./UnitySettingsRows";
import { NameList, SettingsDialog, type SettingRow, type SettingsSection } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { IdentityBadge } from "./IdentityBadge";
import { describeIdentity, type Identity } from "../lib/identities";
import { siteName } from "../app/useAccounts";
import type { RepoIdentityControl } from "../app/useIdentities";
import { t } from "../i18n";

interface Props {
  /** The repository's folder name, and its folder. */
  name: string;
  path: string;
  /** The remote's own issues, when it has them (GitHub, GitLab, Forgejo). */
  automaticTracker: Tracker | null;
  protectedBranches: string[];
  setProtectedBranches: (names: string[]) => void;
  /** Runs a git action; resolves to true when it worked. */
  run: (action: Action) => Promise<boolean>;
  /** Your identities, and the one the repository commits as. */
  identity?: { control: RepoIdentityControl; list: Identity[]; onNew: () => void };
  /** Open the Git LFS clean-up (this window closes for it). */
  onCleanUpLfs: () => void;
  onClose: () => void;
  /** The section to open at, like "Remotes". */
  section?: string;
}

/** "Maya Chen <maya@example.com>", or what's missing. */
function describe(name: string | null, email: string | null): string {
  if (name && email) return `${name} <${email}>`;
  if (name || email) return `${name ?? t("repoSettingsDialog.noName")} <${email ?? t("repoSettingsDialog.noEmail")}>`;
  return t("repoSettingsDialog.notSet");
}

/**
 * One repository's own settings, from its tab's menu or the Repository menu: who commits
 * are made as here, its protected branches, and its Git LFS files.
 */
export function RepoSettingsDialog({ name, path, automaticTracker, protectedBranches, setProtectedBranches, run, identity: identities, onCleanUpLfs, onClose, section }: Props) {
  const [identity, setIdentity] = useState<RepoIdentity | null>(null);
  // Bumped when one of your identities was used here: the signing settings are read again.
  const [round, setRound] = useState(0);
  const [draft, setDraft] = useState({ name: "", email: "" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    repoIdentity(path)
      .then((found) => {
        setIdentity(found);
        setDraft({ name: found.localName ?? "", email: found.localEmail ?? "" });
      })
      .catch(() => setIdentity({ localName: null, localEmail: null, globalName: null, globalEmail: null, name: null, email: null, sshKey: null }));
  }, [path]);
  useEffect(load, [load]);

  const lfsRows = useLfsSettingsRows({ path, run, onCleanUp: onCleanUpLfs });
  const signingRows = useSigningRows(path, run, round);
  const remoteRows = useRemoteRows(path, run);
  const unityRows = useUnityRows(path, run);
  const sparseRows = useSparseRows(path, run);
  const speedRows = useSpeedRows(path, run);
  const issueRows = useIssueRows(path, automaticTracker);
  const templateRows = useTemplateRows(path, run);
  const own = Boolean(identity?.localName || identity?.localEmail);
  const usual = identity ? describe(identity.globalName, identity.globalEmail) : "…";
  const changed = identity !== null && (draft.name.trim() !== (identity.localName ?? "") || draft.email.trim() !== (identity.localEmail ?? ""));
  const save = async (name: string, email: string) => {
    setSaving(true);
    await run({ kind: "setIdentity", name, email });
    setSaving(false);
    load();
    // The status bar's identity follows.
    identities?.control.reload();
  };

  const identityRows: SettingRow[] =
    identities && identities.list.length > 0
      ? [
          identityRow(identities, () => {
            load();
            setRound((count) => count + 1);
          }),
        ]
      : [];
  // Who commits here, and going back to the usual one: the identity's row says who, when there's one.
  const whoRows: SettingRow[] = identities?.control.current
    ? []
    : [
        {
          kind: "custom",
          label: own ? t("repoSettingsDialog.hereYouCommitAsDescribe", { describe: describe(identity!.localName, identity!.localEmail) }) : t("repoSettingsDialog.hereYouCommitAsYourselfUsual", { usual }),
          hint: own
            ? t("repoSettingsDialog.onlyInThisRepositoryEverywhereElse", { usual })
            : t("repoSettingsDialog.yourUsualNameAndEmailFrom"),
          content: own ? (
            <Button kind="outline" onClick={() => save("", "")} disabled={saving}>
              <span className="button-label">{t("repoSettingsDialog.useMyUsualOne")}</span>
            </Button>
          ) : null,
        },
      ];

  const sections: SettingsSection[] = [
    {
      id: "Commits",
      title: t("common.commits"),
      icon: <UserIcon size={15} />,
      rows: [
        ...identityRows,
        ...whoRows,
        {
          kind: "custom",
          label: t("common.name"),
          content: (
            <input
              className="text-input settings-input"
              value={draft.name}
              placeholder={identity?.globalName ?? t("repoSettingsDialog.yourName")}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              // Until what's set here is read, as reading it fills these in over what was typed.
              disabled={identity === null}
              spellCheck={false}
              aria-label={t("repoSettingsDialog.nameForCommitsInThisRepository")}
            />
          ),
        },
        {
          kind: "custom",
          label: t("repoSettingsDialog.email"),
          content: (
            <input
              className="text-input settings-input"
              value={draft.email}
              placeholder={identity?.globalEmail ?? t("common.youExampleCom")}
              onChange={(event) => setDraft({ ...draft, email: event.target.value })}
              disabled={identity === null}
              spellCheck={false}
              autoCapitalize="off"
              aria-label={t("repoSettingsDialog.emailForCommitsInThisRepository")}
            />
          ),
        },
        {
          kind: "custom",
          label: "",
          content: (
            <Button
              kind="primary"
              onClick={() => save(draft.name, draft.email)}
              disabled={saving || !changed || !draft.name.trim() || !draft.email.trim()}
            >
              {own ? t("common.save") : t("repoSettingsDialog.useForThisRepository")}
            </Button>
          ),
        },
        ...templateRows,
      ],
    },
    {
      id: "Signing",
      title: t("repoSettingsDialog.signing"),
      icon: <KeyIcon size={15} />,
      rows: signingRows,
    },
    {
      id: "Remotes",
      title: t("repoSettingsDialog.remotes"),
      icon: <GlobeIcon size={15} />,
      rows: remoteRows,
    },
    {
      id: "Issues",
      title: t("common.issues"),
      icon: <CheckIcon size={15} />,
      rows: issueRows,
    },
    {
      id: "Branches",
      title: t("common.branches"),
      icon: <LockIcon size={15} />,
      rows: [
        {
          kind: "custom",
          label: t("repoSettingsDialog.protectedBranches"),
          hint: t("repoSettingsDialog.cantBeDeletedRebasingHardResetting"),
          content: <NameList names={protectedBranches} onChange={setProtectedBranches} placeholder={t("repoSettingsDialog.addABranch")} />,
        },
      ],
    },
    {
      id: "Folders",
      title: t("repoSettingsDialog.folders"),
      icon: <FolderIcon size={15} />,
      rows: sparseRows,
    },
    {
      id: "Speed",
      title: t("repoSettingsDialog.speed"),
      icon: <ActivityIcon size={15} />,
      rows: speedRows,
    },
    {
      id: "Git LFS",
      title: "Git LFS",
      icon: <CloudIcon size={15} />,
      rows: lfsRows,
    },
    ...(unityRows ? [{ id: "Unity", title: "Unity", icon: <MergeIcon size={15} />, rows: unityRows }] : []),
  ];
  return <SettingsDialog title={t("repoSettingsDialog.settingsForName", { name })} sections={sections} initial={section} onClose={onClose} />;
}

/** The identity this repository uses, to change it: the first of the Commits settings. */
function identityRow(identities: NonNullable<Props["identity"]>, onUsed: () => void): SettingRow {
  const { control, list } = identities;
  const current = control.current;
  return {
    kind: "custom",
    id: "identity",
    label: current ? t("repoSettingsDialog.thisRepositoryUsesYourCurrentlabelIdentity", { currentLabel: current.label }) : t("repoSettingsDialog.thisRepositoryDoesntUseOneOf"),
    hint: current
      ? t("repoSettingsDialog.identityToUseADifferentName", { identity: describeIdentity(current, siteName) })
      : t("repoSettingsDialog.chooseOneToCommitSignAnd"),
    icon: current ? <IdentityBadge identity={current} size={22} /> : undefined,
    content: (
      <select
        className="settings-select"
        value={current?.id ?? ""}
        onChange={(event) => {
          const chosen = list.find((one) => one.id === event.target.value);
          if (chosen) void control.use(chosen).then((worked) => worked && onUsed());
          else if (event.target.value === "new") identities.onNew();
        }}
        aria-label={t("repoSettingsDialog.identityForThisRepository")}
      >
        {!current && <option value="">{t("repoSettingsDialog.chooseAnIdentity")}</option>}
        {list.map((one) => (
          <option key={one.id} value={one.id}>
            {one.label}
          </option>
        ))}
        <option value="new">{t("repoSettingsDialog.newIdentity")}</option>
      </select>
    ),
  };
}

const FORMATS: Record<string, string> = { openpgp: "GPG", ssh: "SSH", x509: "X.509" };

/** How commits are signed with git's usual settings, in words. */
function describeUsual(settings: SigningSettings): string {
  if (!settings.signs) return t("repoSettingsDialog.notSigned");
  return t("repoSettingsDialog.signedWithValueValue2", { value: FORMATS[settings.format] ?? settings.format, value2: settings.key ? ` (${baseKeyName(settings.key)})` : "" });
}

function baseKeyName(key: string): string {
  return key.slice(Math.max(key.lastIndexOf("/"), key.lastIndexOf("\\")) + 1);
}

/** Signing commits in this repository: as git usually does, never, or with a GPG or SSH key. */
function useSigningRows(path: string, run: (action: Action) => Promise<boolean>, round: number): SettingRow[] {
  const [settings, setSettings] = useState<SigningSettings | null>(null);
  const [draft, setDraft] = useState<{ mode: SigningMode; key: string }>({ mode: "usual", key: "" });
  const [saving, setSaving] = useState(false);
  const load = useCallback(() => {
    signingSettings(path)
      .then((found) => {
        setSettings(found);
        setDraft({ mode: found.mode, key: found.mode === "gpg" || found.mode === "ssh" ? (found.key ?? "") : "" });
      })
      .catch(() => setSettings(null));
  }, [path]);
  // Read again after an identity was used here (`round`).
  useEffect(load, [load, round]);
  if (!settings) return [{ kind: "loading", label: t("common.readingTheSettings") }];

  const keys = settings.keys.filter((key) => key.format === draft.mode);
  const changed = draft.mode !== settings.mode || ((draft.mode === "gpg" || draft.mode === "ssh") && draft.key.trim() !== (settings.key ?? ""));
  const save = async () => {
    setSaving(true);
    await run({ kind: "setSigning", mode: draft.mode, key: draft.key.trim() || null });
    setSaving(false);
    load();
  };
  const usual = describeUsual(settings);
  const now =
    settings.mode === "usual"
      ? t("repoSettingsDialog.commitsHereAreUsualAsGit", { usual })
      : settings.mode === "off"
        ? t("repoSettingsDialog.commitsHereArentSigned")
        : t("repoSettingsDialog.commitsHereAreSignedWithValue", { value: settings.mode === "gpg" ? "GPG" : "SSH", value2: settings.key ? ` (${baseKeyName(settings.key)})` : "" });
  const rows: SettingRow[] = [
    {
      kind: "custom",
      label: now,
      hint: t("repoSettingsDialog.signedCommitsShowAsVerifiedOn"),
      content: null,
    },
    {
      kind: "custom",
      label: t("repoSettingsDialog.signCommits"),
      content: (
        <select
          className="settings-select"
          value={draft.mode}
          onChange={(event) => {
            const mode = event.target.value as SigningMode;
            const first = settings.keys.find((key) => key.format === mode);
            setDraft({ mode, key: mode === "ssh" ? (first?.id ?? "") : "" });
          }}
          aria-label={t("repoSettingsDialog.howToSignCommitsInThis")}
        >
          <option value="usual">{t("repoSettingsDialog.asUsualUsual", { usual })}</option>
          <option value="off">{t("repoSettingsDialog.dontSignThemHere")}</option>
          <option value="gpg">{t("repoSettingsDialog.withAGpgKey")}</option>
          <option value="ssh">{t("repoSettingsDialog.withAnSshKey")}</option>
        </select>
      ),
    },
  ];
  if (draft.mode === "gpg" || draft.mode === "ssh") {
    const listed = keys.some((key) => key.id === draft.key);
    rows.push({
      kind: "custom",
      label: t("repoSettingsDialog.key"),
      hint:
        draft.mode === "gpg"
          ? keys.length === 0
            ? t("repoSettingsDialog.noGpgKeysFoundMakeOne")
            : t("repoSettingsDialog.withoutOneChosenGpgUsesThe")
          : keys.length === 0
            ? t("repoSettingsDialog.noSshKeysFoundInSsh")
            : t("repoSettingsDialog.thePublicKeyPubOfThe"),
      content: (
        <div className="signing-key">
          {keys.length > 0 && (
            <select
              className="settings-select"
              value={listed ? draft.key : draft.key ? "other" : ""}
              onChange={(event) => setDraft({ ...draft, key: event.target.value === "other" ? " " : event.target.value })}
              aria-label={t("repoSettingsDialog.keyToSignWith")}
            >
              {draft.mode === "gpg" && <option value="">{t("repoSettingsDialog.theKeyForMyEmail")}</option>}
              {keys.map((key) => (
                <option key={key.id} value={key.id}>
                  {key.label}
                </option>
              ))}
              <option value="other">{t("repoSettingsDialog.another")}</option>
            </select>
          )}
          {(keys.length === 0 || (!listed && draft.key !== "")) && (
            <input
              className="text-input settings-input"
              value={draft.key.trimStart()}
              placeholder={draft.mode === "gpg" ? t("repoSettingsDialog.keyIdLike3aa5c34371567bd2") : t("repoSettingsDialog.sshIdEd25519Pub")}
              onChange={(event) => setDraft({ ...draft, key: event.target.value })}
              spellCheck={false}
              autoCapitalize="off"
              aria-label={t("repoSettingsDialog.keyToSignWith")}
              autoFocus={keys.length > 0}
            />
          )}
        </div>
      ),
    });
  }
  rows.push({
    kind: "custom",
    label: "",
    content: (
      <Button kind="primary" onClick={() => void save()} disabled={saving || !changed || (draft.mode === "ssh" && !draft.key.trim())}>
        {t("repoSettingsDialog.useForThisRepository")}
      </Button>
    ),
  });
  return rows;
}
