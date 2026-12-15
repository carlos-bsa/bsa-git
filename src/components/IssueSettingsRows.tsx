import { useEffect, useState } from "react";
import { trackerSignIn, trackerSignOut, trackerStatus, type Tracker, type TrackerKind, type TrackerStatus } from "../api";
import type { TrackerSetting } from "../lib/issues";
import { useRepoSetting } from "../lib/repoPrefs";
import type { SettingRow } from "./SettingsDialog";
import { Button } from "./ui/Button";
import { t } from "../i18n";

const NAMES: Record<TrackerKind, string> = { github: t("issueSettingsRows.githubIssues"), gitlab: t("issueSettingsRows.gitlabIssues"), forgejo: t("issueSettingsRows.codebergOrForgejoIssues"), jira: "Jira", linear: "Linear" };

/**
 * The repository's issue tracker, in its settings: its remote's own issues, Jira or Linear
 * (with the address, project keys and signing in), or none.
 */
export function useIssueRows(path: string, automatic: Tracker | null): SettingRow[] {
  const [setting, setSetting] = useRepoSetting<TrackerSetting>("issueTracker", path, null);
  const chosen: Tracker | null = setting === "off" ? null : (setting ?? automatic);
  const [draft, setDraft] = useState({ site: "", keys: "" });
  const [signIn, setSignIn] = useState({ user: "", token: "" });
  const [status, setStatus] = useState<TrackerStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const own = chosen && (chosen.kind === "jira" || chosen.kind === "linear") ? chosen : null;
  const ownKey = own ? `${own.kind}|${own.site}` : "";
  useEffect(() => {
    setDraft({ site: own?.site ?? "", keys: own?.keys.join(", ") ?? "" });
    setStatus(null);
    setError(null);
    if (!own || !own.site.trim()) return;
    let current = true;
    trackerStatus(path, own)
      .then((found) => current && setStatus(found))
      .catch(() => current && setStatus({ signedIn: false, user: null }));
    return () => {
      current = false;
    };
    // `ownKey` stands for the tracker's kind and address.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, ownKey]);

  const choice = setting === "off" ? "off" : setting ? setting.kind : "auto";
  const choose = (value: string) => {
    if (value === "auto") setSetting(null);
    else if (value === "off") setSetting("off");
    else setSetting({ kind: value as TrackerKind, site: "", keys: [] });
  };
  const rows: SettingRow[] = [
    {
      kind: "select",
      label: t("issueSettingsRows.issueTracker"),
      hint: t("issueSettingsRows.issueKeysInCommitMessagesAnd"),
      value: choice,
      options: [
        { value: "auto", label: automatic ? t("issueSettingsRows.namesTheRemotesOwn", { NAMES: NAMES[automatic.kind] }) : t("issueSettingsRows.noneTheRemoteHasNoIssues") },
        { value: "github", label: t("issueSettingsRows.githubIssues") },
        // GitLab and Codeberg issues aren't offered (ForgeGIT is set up for GitHub and
        // Bitbucket), but stay listed for a project that already uses one.
        ...(choice === "gitlab" ? [{ value: "gitlab", label: t("issueSettingsRows.gitlabIssues") }] : []),
        ...(choice === "forgejo" ? [{ value: "forgejo", label: NAMES.forgejo }] : []),
        { value: "jira", label: "Jira" },
        { value: "linear", label: "Linear" },
        { value: "off", label: t("common.none") },
      ],
      set: choose,
    },
  ];
  if (chosen && !own) {
    rows.push({
      kind: "custom",
      label: chosen.kind === "github" ? t("issueSettingsRows.signedInWithYourGithubAccount") : chosen.kind === "gitlab" ? t("issueSettingsRows.signedInWithGitsTokenFor") : t("issueSettingsRows.signedInWithGitsTokenFor2"),
      hint:
        chosen.kind === "github"
          ? t("issueSettingsRows.settingsAccountsWithoutItIssuesIn")
          : chosen.kind === "gitlab"
            ? t("issueSettingsRows.theTokenGitKeepsForYour")
            : t("issueSettingsRows.theTokenGitKeepsForThe"),
      content: null,
    });
    return rows;
  }
  if (!own) return rows;

  const jira = own.kind === "jira";
  const save = () =>
    setSetting({
      kind: own.kind,
      site: draft.site.trim(),
      keys: draft.keys
        .split(/[\s,]+/)
        .map((key) => key.trim().toUpperCase())
        .filter(Boolean),
    });
  const changed = draft.site.trim() !== own.site || draft.keys.split(/[\s,]+/).filter(Boolean).join(",").toUpperCase() !== own.keys.join(",");
  rows.push(
    {
      kind: "custom",
      label: jira ? t("issueSettingsRows.jirasAddress") : t("issueSettingsRows.linearWorkspace"),
      hint: jira ? t("issueSettingsRows.likeHttpsStudioAtlassianNetOr") : t("issueSettingsRows.theNameInYourLinearAddresses"),
      content: (
        <input
          className="text-input settings-input"
          value={draft.site}
          onChange={(event) => setDraft({ ...draft, site: event.target.value })}
          placeholder={jira ? "https://studio.atlassian.net" : t("issueSettingsRows.studio")}
          spellCheck={false}
          autoCapitalize="off"
          aria-label={jira ? t("issueSettingsRows.jirasAddress") : t("issueSettingsRows.linearWorkspace")}
        />
      ),
    },
    {
      kind: "custom",
      label: jira ? t("issueSettingsRows.projects") : t("issueSettingsRows.teams"),
      hint: t("issueSettingsRows.theirKeysLikeValueOnlyThese", { value: jira ? "FEAST" : "ENG" }),
      content: (
        <input
          className="text-input settings-input"
          value={draft.keys}
          onChange={(event) => setDraft({ ...draft, keys: event.target.value })}
          placeholder={jira ? t("issueSettingsRows.feastArt") : t("issueSettingsRows.eng")}
          spellCheck={false}
          aria-label={jira ? t("issueSettingsRows.projectKeys") : t("issueSettingsRows.teamKeys")}
        />
      ),
    },
    {
      kind: "custom",
      label: "",
      content: (
        <Button kind="primary" onClick={save} disabled={!changed || !draft.site.trim()}>
          {t("common.save")}
        </Button>
      ),
    },
  );
  if (!own.site.trim()) return rows;
  if (status?.signedIn) {
    rows.push({
      kind: "custom",
      label: t("issueSettingsRows.signedInToNamesAsValue", { NAMES: NAMES[own.kind], value: status.user ?? t("common.you") }),
      hint: t("issueSettingsRows.theKeyIsKeptByGits"),
      content: (
        <Button
          kind="outline"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await trackerSignOut(own).catch(() => {});
            setStatus({ signedIn: false, user: null });
            setBusy(false);
          }}
        >
          <span className="button-label">{t("issueSettingsRows.signOut")}</span>
        </Button>
      ),
    });
    return rows;
  }
  rows.push({
    kind: "custom",
    label: t("issueSettingsRows.signInToNames", { NAMES: NAMES[own.kind] }),
    hint: jira
      ? t("issueSettingsRows.jiraCloudYourEmailAndAn")
      : t("issueSettingsRows.aPersonalApiKeyLinearsSettings"),
    content: (
      <form
        className="remote-form"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setError(null);
          try {
            setStatus(await trackerSignIn(own, signIn.user, signIn.token));
            setSignIn({ user: "", token: "" });
          } catch (e) {
            setError(String(e));
          }
          setBusy(false);
        }}
      >
        {jira && (
          <input
            className="text-input settings-input"
            value={signIn.user}
            onChange={(event) => setSignIn({ ...signIn, user: event.target.value })}
            placeholder={t("issueSettingsRows.youStudioCom")}
            autoCapitalize="off"
            spellCheck={false}
            aria-label={t("issueSettingsRows.jiraEmail")}
          />
        )}
        <input
          className="text-input settings-input"
          type="password"
          value={signIn.token}
          onChange={(event) => setSignIn({ ...signIn, token: event.target.value })}
          placeholder={jira ? t("issueSettingsRows.apiToken") : t("issueSettingsRows.linApi")}
          aria-label={jira ? t("issueSettingsRows.jiraApiToken") : t("issueSettingsRows.linearApiKey")}
        />
        {error && <p className="review-error">{error}</p>}
        <div className="remote-form-buttons">
          <Button type="submit" kind="primary" disabled={busy || !signIn.token.trim()}>
            {busy ? t("common.checking") : t("common.signIn")}
          </Button>
        </div>
      </form>
    ),
  });
  return rows;
}
