import type { ColumnOptions, LabelPlace } from "../components/CommitList";
import { appearanceRows } from "../components/AppearanceRows";
import { AiIcon, BranchIcon, ClockIcon, ColumnsIcon, ContrastIcon, DiffIcon, FetchIcon, ForkIcon, GearIcon, GitHubIcon, GlobeIcon, HistoryIcon, KeyIcon, LockIcon, SidebarIcon, TransferIcon, UserIcon } from "../components/Icons";
import { describeForkRun, type ForkSyncEvery } from "../lib/forks";
import { SshKeys } from "../components/SshKeys";
import { ClaudeMcpSetup } from "../components/ClaudeMcpSetup";
import { SIDEBAR_SECTIONS } from "../components/sidebar/WorkLists";
import { describeRun, nextRun, type ScheduleDays } from "../lib/schedule";
import type { SettingRow, SettingsSection } from "../components/SettingsDialog";
import type { BitbucketStatus, GitHubStatus, GitLabStatus } from "../api";
import { accountsOn, avatarName, BITBUCKET_ORG, CODEBERG, FORGEJO_SECTION, forgejoName, GITHUB_COM, GITLAB_COM, OFFERED_FORGES, siteName, type Forge, type ForgejoServer, type SignedInAccount } from "./useAccounts";
import { Avatar } from "../components/Avatar";
import type { Theme } from "../lib/appearance";
import { FETCH_MINUTES, HISTORY_MINUTES, SCHEDULE_TIMES, ZOOM_LEVELS } from "./constants";
import type { NewCommitNotices, Preferences, ReleaseLocks, SubmoduleUpdates } from "./usePreferences";
import { Button } from "../components/ui/Button";
import { AI_SECTION } from "../lib/ai";
import { describeIdentity, type Identity } from "../lib/identities";
import { IdentityBadge } from "../components/IdentityBadge";
import { availableLanguages, list, locale, SYSTEM, t } from "../i18n";
import { chosenLanguage, languageChoices, switchLanguage } from "../i18n/choices";

/** The Settings section with the diff and merge tools, to open it at. */
export const DIFF_SECTION = "Diff and merge";

/** The Settings section with your identities, to open it at. */
export const IDENTITIES_SECTION = "Identities";

interface Options {
  preferences: Preferences;
  /** Fetch the latest of every open repository now, as the schedule does. */
  onFetchLatestNow: () => void;
  /** Who's signed in to GitHub, GitLab, Bitbucket and the Forgejo servers. */
  accounts: {
    github: GitHubStatus | null;
    githubError: string | null;
    gitlab: GitLabStatus | null;
    gitlabError: string | null;
    bitbucket: BitbucketStatus | null;
    bitbucketError: string | null;
    forgejo: ForgejoServer[];
    /** Every account you're signed in to, site by site (each site's default first). */
    signedIn: SignedInAccount[];
    /** For a Forgejo server, `host`'s sign-in ("" for another server). */
    onSignIn: (forge: Forge, host?: string) => void;
    /** Sign out of `user` on the site (its default account when not given). */
    onSignOut: (forge: Forge, host?: string, user?: string) => void;
  };
  /** Your identities, like Work and Personal. */
  identities: {
    list: Identity[];
    /** Change one, or (null) make a new one. */
    onEdit: (identity: Identity | null) => void;
  };
  /** Which diff and merge tools git opens. */
  diffTools: SettingRow[];
  /** Writing commit messages with AI. */
  ai: SettingRow[];
  /** The editor and terminal "Open in …" uses. */
  apps: SettingRow[];
  /** Exporting the settings, and importing them back. */
  transfer: SettingRow[];
  /** The theme in use (for "Same as the system", the system's). */
  theme: Theme;
}

/** Everything in the Settings window: the app's own settings (each repository has its own window). */
export function settingsSections({ preferences, onFetchLatestNow, accounts, identities, diffTools, ai, apps, transfer, theme }: Options): SettingsSection[] {
  const { reopenTabs, setReopenTabs, autoFetch, setAutoFetch, fetchMinutes, setFetchMinutes, updateOthers, setUpdateOthers } = preferences;
  const { newCommitNotices, setNewCommitNotices, requestNotices, setRequestNotices, largeFileMB, setLargeFileMB, autoLock, setAutoLock, dense, setDense } = preferences;
  const { releaseLocks, setReleaseLocks, submoduleUpdates, setSubmoduleUpdates } = preferences;
  const { daySeparators, setDaySeparators, previews, setPreviews, profilePictures, setProfilePictures, prNumbers, setPrNumbers } = preferences;
  const { columnOptions, setColumnOptions, zoom, setZoom, hiddenSections, setHiddenSections } = preferences;
  const { historyMinutes, setHistoryMinutes, historyMaxMB, setHistoryMaxMB, historyDays, setHistoryDays } = preferences;
  const { scheduleDays, setScheduleDays, scheduleTime, setScheduleTime, scheduleRun } = preferences;
  const { forksShown, setForksShown, forksEvery, setForksEvery, forksRun } = preferences;
  const githubWho = whoOn(accounts.signedIn, "github", GITHUB_COM);
  const gitlabHost = accounts.gitlab?.host ?? GITLAB_COM;
  const gitlabWho = whoOn(accounts.signedIn, "gitlab", gitlabHost);
  const bitbucketWho = whoOn(accounts.signedIn, "bitbucket", BITBUCKET_ORG);
  const site = (forge: Forge, host: string, signIn: SettingRow, rejected: boolean) => siteRows(accounts.signedIn, forge, host, signIn, rejected, accounts.onSignIn, accounts.onSignOut);
  const next = nextRun(scheduleDays, scheduleTime, new Date());
  const looks = appearanceRows(preferences.appearance, preferences.setAppearance, theme);
  const zoomRow: SettingRow = {
    kind: "select",
    label: t("settingsSections.zoom"),
    value: String(zoom),
    options: ZOOM_LEVELS.map((level) => ({ value: String(level), label: `${Math.round(level * 100)}%` })),
    set: (value) => setZoom(Number(value)),
  };
  const sections: SettingsSection[] = [
    {
      id: "General",
      title: t("settingsSections.general"),
      icon: <GearIcon size={15} />,
      rows: [
        // Only once there's a language besides English to choose.
        ...(availableLanguages().length > 1 ? [languageRow()] : []),
        {
          kind: "toggle",
          label: t("settingsSections.simpleMode"),
          hint: t("settingsSections.getLatestYourChangesWithTheir"),
          value: preferences.simpleMode,
          set: preferences.setSimpleMode,
        },
        {
          kind: "toggle",
          label: t("settingsSections.offerTours"),
          hint: t("settingsSections.aShortGuidedTourWhenYou"),
          value: !preferences.toursOff,
          set: (offered) => preferences.setToursOff(!offered),
        },
        {
          kind: "toggle",
          label: t("settingsSections.introduceWhyIsAFileIgnored"),
          hint: t("settingsSections.whatItDoesBeforeYouChoose"),
          value: !preferences.skipIgnoreIntro,
          set: (shown) => preferences.setSkipIgnoreIntro(!shown),
        },
        {
          kind: "toggle",
          label: t("settingsSections.reopenTabsOnLaunch"),
          hint: t("settingsSections.theRepositoriesYouHadOpenWhen"),
          value: reopenTabs,
          set: setReopenTabs,
        },
        ...apps,
        {
          kind: "select",
          label: t("settingsSections.submodulesAfterACheckoutOrPull"),
          hint: t("settingsSections.whenTheCommitRecordedForA"),
          value: submoduleUpdates,
          options: [
            { value: "ask", label: t("settingsSections.offerToUpdateThem") },
            { value: "always", label: t("settingsSections.updateThem") },
            { value: "never", label: t("settingsSections.leaveThemAsTheyAre") },
          ],
          set: (value) => setSubmoduleUpdates(value as SubmoduleUpdates),
        },
      ],
    },
    {
      id: "Appearance",
      title: t("settingsSections.appearance"),
      icon: <ContrastIcon size={15} />,
      rows: [...looks.look, zoomRow, looks.reset],
    },
    {
      id: "Graph",
      title: t("common.graph"),
      icon: <BranchIcon size={15} />,
      parent: "Appearance",
      rows: looks.graph,
    },
    {
      id: "Commit list",
      title: t("settingsSections.commitList"),
      icon: <ColumnsIcon size={15} />,
      parent: "Appearance",
      rows: [
        { kind: "toggle", label: t("settingsSections.compactRows"), value: dense, set: setDense },
        { kind: "toggle", label: t("common.daySeparators"), value: daySeparators, set: setDaySeparators },
        {
          kind: "toggle",
          label: t("settingsSections.pullRequestNumbers"),
          hint: t("settingsSections.onBranchLabelsBesideTheIcon"),
          value: prNumbers,
          set: setPrNumbers,
        },
        { kind: "toggle", label: t("settingsSections.previewsOnHover"), hint: t("settingsSections.aCommitsDetailsWhenYouRest"), value: previews, set: setPreviews },
        {
          kind: "toggle",
          label: t("settingsSections.profilePictures"),
          hint: t("settingsSections.lookedUpByEmailAddressOn"),
          value: profilePictures,
          set: setProfilePictures,
        },
        {
          kind: "toggle",
          label: t("settingsSections.checksOnCommits"),
          hint: t("settingsSections.aDotOnEachCommitFor"),
          value: columnOptions.checks !== false,
          set: (on) => setColumnOptions({ ...columnOptions, checks: on }),
        },
        {
          kind: "select",
          label: t("settingsSections.branchLabels"),
          hint: t("settingsSections.besideTheMessageTheyTakeNo"),
          value: columnOptions.labels ?? "column",
          options: [
            { value: "column", label: t("settingsSections.inAColumn") },
            { value: "message", label: t("settingsSections.besideTheMessage") },
          ],
          set: (value) => setColumnOptions({ ...columnOptions, labels: value as LabelPlace }),
        },
        {
          kind: "custom",
          label: t("settingsSections.columns"),
          content: (
            <span className="settings-checks">
              {(["author", "date", "sha"] as const).map((column) => (
                <label key={column} className="checkbox">
                  <input
                    type="checkbox"
                    checked={columnOptions[column]}
                    onChange={() => setColumnOptions({ ...columnOptions, [column]: !columnOptions[column] })}
                  />
                  {column === "sha" ? "SHA" : column[0].toUpperCase() + column.slice(1)}
                </label>
              ))}
            </span>
          ),
        },
        {
          kind: "select",
          label: t("settingsSections.dates"),
          value: columnOptions.dateFormat,
          options: [
            { value: "relative", label: t("settingsSections.relative3HoursAgo") },
            { value: "exact", label: t("settingsSections.exactDatesAndTimes") },
          ],
          set: (value) => setColumnOptions({ ...columnOptions, dateFormat: value as ColumnOptions["dateFormat"] }),
          disabled: !columnOptions.date,
        },
        {
          kind: "select",
          label: t("settingsSections.whichDate"),
          value: columnOptions.dateKind,
          options: [
            { value: "authored", label: t("settingsSections.whenItWasWritten") },
            { value: "committed", label: t("settingsSections.whenItWasCommitted") },
          ],
          set: (value) => setColumnOptions({ ...columnOptions, dateKind: value as ColumnOptions["dateKind"] }),
          disabled: !columnOptions.date,
        },
      ],
    },
    {
      id: "Sidebar",
      title: t("settingsSections.sidebar"),
      icon: <SidebarIcon size={15} />,
      parent: "Appearance",
      // The same switches as the menu by the sidebar's filter.
      rows: SIDEBAR_SECTIONS.map(
        (entry): SettingRow => ({
          kind: "toggle",
          label: entry.title,
          hint: entry.hint || undefined,
          value: !hiddenSections.includes(entry.id),
          set: (shown) => setHiddenSections(shown ? hiddenSections.filter((id) => id !== entry.id) : [...hiddenSections, entry.id]),
        }),
      ),
    },
    {
      id: "Accounts",
      title: t("settingsSections.accounts"),
      icon: <UserIcon size={15} />,
      intro: t("settingsSections.signingInShowsPullRequestsOf"),
      rows: [
        {
          kind: "page",
          label: t("settingsSections.identities"),
          hint:
            identities.list.length === 0
              ? t("settingsSections.whoYouCommitAndPushAs")
              : `${t("count.identity", { count: identities.list.length })}: ${identities.list.map((identity) => identity.label).join(", ")}.`,
          to: IDENTITIES_SECTION,
        },
        { kind: "page", label: "GitHub", hint: accountSummary(githubWho, accounts.github !== null, accounts.githubError, Boolean(accounts.github?.tokenRejected)), to: "GitHub" },
        { kind: "page", label: "GitLab", hint: accountSummary(gitlabWho, accounts.gitlab !== null, accounts.gitlabError, Boolean(accounts.gitlab?.tokenRejected)), to: "GitLab" },
        { kind: "page", label: "Bitbucket", hint: accountSummary(bitbucketWho, accounts.bitbucket !== null, accounts.bitbucketError, Boolean(accounts.bitbucket?.tokenRejected)), to: "Bitbucket" },
        { kind: "page", label: t("settingsSections.codebergAndForgejo"), hint: forgejoSummary(accounts.forgejo, accounts.signedIn), to: FORGEJO_SECTION },
        { kind: "page", label: t("settingsSections.forks"), hint: t("settingsSections.yourForksOnGithubGitlabAnd"), to: "Forks" },
      ],
    },
    {
      id: IDENTITIES_SECTION,
      title: t("settingsSections.identities"),
      icon: <UserIcon size={15} />,
      parent: "Accounts",
      intro:
        t("settingsSections.anIdentityIsTheNameAnd"),
      rows: [
        ...identities.list.map(
          (identity): SettingRow => ({
            kind: "custom",
            id: `identity:${identity.id}`,
            label: identity.label,
            hint: describeIdentity(identity, siteName),
            icon: <IdentityBadge identity={identity} size={22} />,
            content: (
              <Button kind="outline" onClick={() => identities.onEdit(identity)} aria-label={t("settingsSections.editTheIdentityIdentitylabel", { identityLabel: identity.label })}>
                <span className="button-label">{t("common.edit")}</span>
              </Button>
            ),
          }),
        ),
        {
          kind: "custom",
          label: t("settingsSections.newIdentity"),
          hint:
            identities.list.length === 0
              ? t("settingsSections.forExampleOneForWorkAnd")
              : t("settingsSections.forExampleOneForEachClient"),
          content: (
            <Button kind="outline" onClick={() => identities.onEdit(null)} aria-label={t("settingsSections.addAnIdentity")}>
              <span className="button-label">{t("settingsSections.add")}</span>
            </Button>
          ),
        },
      ],
    },
    {
      id: "GitHub",
      title: "GitHub",
      icon: <GitHubIcon size={15} />,
      parent: "Accounts",
      intro: t("settingsSections.signInToEachGithubAccount"),
      rows: site(
        "github",
        GITHUB_COM,
        accountRow({
          forge: "github",
          name: "GitHub",
          error: accounts.githubError,
          known: accounts.github !== null,
          rejected: Boolean(accounts.github?.tokenRejected),
          signedOut: t("settingsSections.signInToSeePullRequests"),
          onSignIn: accounts.onSignIn,
        }),
        Boolean(accounts.github?.tokenRejected),
      ),
    },
    {
      id: "GitLab",
      title: "GitLab",
      icon: <GlobeIcon size={15} />,
      parent: "Accounts",
      intro: t("settingsSections.signInToEachGitlabAccount"),
      rows: site(
        "gitlab",
        gitlabHost,
        accountRow({
          forge: "gitlab",
          name: accounts.gitlab && accounts.gitlab.host !== GITLAB_COM ? `GitLab (${accounts.gitlab.host})` : "GitLab",
          error: accounts.gitlabError,
          known: accounts.gitlab !== null,
          rejected: Boolean(accounts.gitlab?.tokenRejected),
          signedOut: t("settingsSections.signInToGitlabComOr"),
          onSignIn: accounts.onSignIn,
        }),
        Boolean(accounts.gitlab?.tokenRejected),
      ),
    },
    {
      id: "Bitbucket",
      title: "Bitbucket",
      icon: <GlobeIcon size={15} />,
      parent: "Accounts",
      intro: t("settingsSections.signInToEachBitbucketAccount"),
      rows: site(
        "bitbucket",
        BITBUCKET_ORG,
        accountRow({
          forge: "bitbucket",
          name: "Bitbucket",
          error: accounts.bitbucketError,
          known: accounts.bitbucket !== null,
          rejected: Boolean(accounts.bitbucket?.tokenRejected),
          signedOut:
            t("settingsSections.signInWithYourAtlassianAccounts"),
          onSignIn: accounts.onSignIn,
        }),
        Boolean(accounts.bitbucket?.tokenRejected),
      ),
    },
    {
      id: FORGEJO_SECTION,
      title: t("settingsSections.codebergAndForgejo"),
      icon: <GlobeIcon size={15} />,
      parent: "Accounts",
      intro: t("settingsSections.codebergAndAnyOtherServerRunning"),
      rows: [
        ...accounts.forgejo.flatMap((server) => site("forgejo", server.host, forgejoRow(server, accounts.onSignIn), Boolean(server.status?.tokenRejected))),
        {
          kind: "custom",
          label: t("settingsSections.anotherServer"),
          hint: t("settingsSections.yourCompanysOrYourOwnLike"),
          content: (
            <Button kind="outline" onClick={() => accounts.onSignIn("forgejo", "")}>
              <span className="button-label">{t("settingsSections.add")}</span>
            </Button>
          ),
        },
      ],
    },
    {
      id: "Forks",
      title: t("settingsSections.forks"),
      icon: <ForkIcon size={15} />,
      parent: "Accounts",
      rows: [
        {
          kind: "toggle",
          label: t("common.yourForks"),
          hint: t("settingsSections.aForksButtonInTheToolbar"),
          value: forksShown,
          set: setForksShown,
        },
        {
          kind: "select",
          label: t("settingsSections.syncTheForksWithAutoOn"),
          hint: t("settingsSections.whileForgeGitIsOpenAndWhen"),
          value: forksEvery,
          options: [
            { value: "hour", label: t("settingsSections.everyHour") },
            { value: "day", label: t("settingsSections.everyDay") },
            { value: "off", label: t("settingsSections.onlyWhenIPressSync") },
          ],
          set: (value) => setForksEvery(value as ForkSyncEvery),
          disabled: !forksShown,
        },
        ...(forksRun && forksShown
          ? [
              {
                kind: "custom" as const,
                label: t("settingsSections.lastTime"),
                hint: `${new Date(forksRun.time).toLocaleString(locale(), { weekday: "long", hour: "2-digit", minute: "2-digit" })}: ${describeForkRun(forksRun) ?? t("settingsSections.allUpToDate")}`,
                content: null,
              },
            ]
          : []),
      ],
    },
    {
      id: "SSH keys",
      title: t("settingsSections.sshKeys"),
      icon: <KeyIcon size={15} />,
      rows: [{ kind: "block", label: t("settingsSections.yourSshKeys"), content: <SshKeys /> }],
    },
    {
      id: "Fetching",
      title: t("settingsSections.fetching"),
      icon: <FetchIcon size={15} />,
      rows: [
        {
          kind: "toggle",
          label: t("settingsSections.fetchInTheBackground"),
          hint: t("settingsSections.keepsThePullAndPushCounts"),
          value: autoFetch,
          set: setAutoFetch,
        },
        {
          kind: "select",
          label: t("settingsSections.howOften"),
          value: String(fetchMinutes),
          options: FETCH_MINUTES.map((minutes) => ({ value: String(minutes), label: t("settingsSections.everyCountMinutes", { count: minutes }) })),
          set: (value) => setFetchMinutes(Number(value)),
          disabled: !autoFetch,
        },
        {
          kind: "toggle",
          label: t("settingsSections.updateOtherBranchesAutomatically"),
          hint: t("settingsSections.afterAFetchYourOtherBranches"),
          value: updateOthers,
          set: setUpdateOthers,
        },
        {
          kind: "select",
          label: t("common.newCommits"),
          hint: t("settingsSections.whenABackgroundFetchFindsNew"),
          value: newCommitNotices,
          options: [
            { value: "off", label: t("settingsSections.dontTellMe") },
            { value: "app", label: t("settingsSections.showAMessageInForgeGit") },
            { value: "system", label: t("settingsSections.alsoNotifyMeWhenForgeGitIs") },
          ],
          set: (value) => setNewCommitNotices(value as NewCommitNotices),
          disabled: !autoFetch,
        },
        {
          kind: "select",
          label: t("settingsSections.yourPullRequests"),
          hint: t("settingsSections.reviewsAndCommentsOnThePull"),
          value: requestNotices,
          options: [
            { value: "off", label: t("settingsSections.dontTellMe") },
            { value: "app", label: t("settingsSections.showAMessageInForgeGit") },
            { value: "system", label: t("settingsSections.alsoNotifyMeWhenForgeGitIs") },
          ],
          set: (value) => setRequestNotices(value as NewCommitNotices),
        },
      ],
    },
    {
      id: "Fetch latest",
      title: t("settingsSections.fetchLatest"),
      icon: <ClockIcon size={15} />,
      parent: "Fetching",
      rows: [
        {
          kind: "select",
          label: t("settingsSections.fetchTheLatestOfEveryOpen"),
          hint: t("settingsSections.fetchesEachOpenTabsRepositoryAnd"),
          value: scheduleDays,
          options: [
            { value: "off", label: t("settingsSections.onlyWhenIFetch") },
            { value: "weekdays", label: t("settingsSections.onWeekdays") },
            { value: "daily", label: t("settingsSections.everyDay") },
          ],
          set: (value) => setScheduleDays(value as ScheduleDays),
        },
        {
          kind: "select",
          label: t("settingsSections.at"),
          hint: next ? t("settingsSections.nextNext", { next: next.toLocaleString(locale(), { weekday: "long", hour: "2-digit", minute: "2-digit" }) }) : undefined,
          value: scheduleTime,
          options: (SCHEDULE_TIMES.includes(scheduleTime) ? SCHEDULE_TIMES : [scheduleTime, ...SCHEDULE_TIMES]).map((time) => ({ value: time, label: time })),
          set: setScheduleTime,
          disabled: scheduleDays === "off",
        },
        {
          kind: "custom",
          label: t("settingsSections.lastTime"),
          hint: scheduleRun
            ? `${new Date(scheduleRun.time).toLocaleString(locale(), { weekday: "long", hour: "2-digit", minute: "2-digit" })}: ${describeRun(scheduleRun)}.${scheduleRun.results
                .filter((result) => !result.ok)
                .map((result) => ` ${result.name}: ${result.message}`)
                .join("")}`
            : t("settingsSections.notYet"),
          content: (
            <Button kind="outline" onClick={onFetchLatestNow}>
              <FetchIcon size={14} />
              <span className="button-label">{t("settingsSections.fetchLatestNow")}</span>
            </Button>
          ),
        },
      ],
    },
    {
      id: "Local history",
      title: t("common.localHistory"),
      icon: <HistoryIcon size={15} />,
      rows: [
        {
          kind: "select",
          label: t("settingsSections.keepSnapshotsOfYourChanges"),
          hint: t("settingsSections.everyFewMinutesTheFilesYouve"),
          value: String(historyMinutes),
          options: [
            { value: "0", label: t("settingsSections.never") },
            ...HISTORY_MINUTES.map((minutes) => ({ value: String(minutes), label: t("settingsSections.everyMinutesMinutes", { minutes }) })),
          ],
          set: (value) => setHistoryMinutes(Number(value)),
        },
        {
          kind: "select",
          label: t("settingsSections.leaveOutFilesBiggerThan"),
          hint: t("settingsSections.aCopyOfEveryVersionOf"),
          value: String(historyMaxMB),
          options: [10, 50, 200, 1000].map((mb) => ({ value: String(mb), label: mb >= 1000 ? t("settingsSections.valueGb", { value: mb / 1000 }) : t("settingsSections.mbMb", { mb }) })),
          set: (value) => setHistoryMaxMB(Number(value)),
          disabled: historyMinutes <= 0,
        },
        {
          kind: "select",
          label: t("settingsSections.keepThemFor"),
          value: String(historyDays),
          options: [1, 3, 7, 14, 30].map((days) => ({ value: String(days), label: t("settingsSections.countDays", { count: days }) })),
          set: (value) => setHistoryDays(Number(value)),
          disabled: historyMinutes <= 0,
        },
      ],
    },
    {
      id: "Large files and Git LFS",
      title: t("settingsSections.largeFilesAndGitLfs"),
      icon: <LockIcon size={15} />,
      rows: [
        {
          kind: "select",
          label: t("settingsSections.warnAboutBigFilesOutsideGit"),
          hint: t("settingsSections.committedIntoGitItselfTheyStay"),
          value: String(largeFileMB),
          options: [1, 5, 10, 25, 50, 100].map((mb) => ({ value: String(mb), label: t("settingsSections.biggerThanMbMb", { mb }) })),
          set: (value) => setLargeFileMB(Number(value)),
        },
        {
          kind: "toggle",
          label: t("settingsSections.lockFilesWhenIChangeThem"),
          hint: t("settingsSections.lockableFilesLikeUassetAsSoon"),
          value: autoLock,
          set: setAutoLock,
        },
        {
          kind: "select",
          label: t("settingsSections.afterPushing"),
          hint: t("settingsSections.yourLocksOnTheFilesYou"),
          value: releaseLocks,
          options: [
            { value: "ask", label: t("settingsSections.askToReleaseMyLocks") },
            { value: "always", label: t("settingsSections.releaseMyLocks") },
            { value: "never", label: t("settingsSections.keepMyLocks") },
          ],
          set: (value) => setReleaseLocks(value as ReleaseLocks),
        },
      ],
    },
    {
      id: DIFF_SECTION,
      title: t("settingsSections.diffAndMerge"),
      icon: <DiffIcon size={15} />,
      rows: diffTools,
    },
    {
      id: AI_SECTION,
      title: t("settingsSections.ai"),
      icon: <AiIcon size={15} />,
      rows: ai,
    },
    {
      id: "Claude",
      title: t("claudeMcp.title"),
      icon: <AiIcon size={15} />,
      intro: t("claudeMcp.intro"),
      rows: [{ kind: "block", label: t("claudeMcp.title"), content: <ClaudeMcpSetup /> }],
    },

    {
      id: "Export and import",
      title: t("settingsSections.exportAndImport"),
      icon: <TransferIcon size={15} />,
      separated: true,
      rows: transfer,
    },
  ];
  // Only the sites ForgeGIT offers (OFFERED_FORGES): no GitLab or Codeberg pages, nor their
  // rows on the Accounts page.
  const hidden = new Set<string>([...(OFFERED_FORGES.includes("gitlab") ? [] : ["GitLab"]), ...(OFFERED_FORGES.includes("forgejo") ? [] : [FORGEJO_SECTION])]);
  return sections
    .filter((section) => !hidden.has(section.id))
    .map((section) => (section.id === "Accounts" ? { ...section, rows: section.rows.filter((row) => !(row.kind === "page" && hidden.has(row.to))) } : section));
}

/** One site on the Accounts page: who's signed in there, in a few words. */
function accountSummary(who: string | null, known: boolean, error: string | null, rejected: boolean): string {
  if (who) return t("settingsSections.signedInAsWho", { who });
  if (error) return t("settingsSections.couldntCheck");
  if (!known) return t("common.checking");
  return rejected ? t("settingsSections.signInAgainTheTokenGit") : t("settingsSections.notSignedIn");
}

/** "a, b and c". */
const listed = (names: string[]) => list(names);

/** Who you're signed in as on a site, like "maya-chen and maya-acme"; null for no one. */
function whoOn(signedIn: SignedInAccount[], forge: Forge, host: string): string | null {
  const here = accountsOn(signedIn, host).filter((account) => account.forge === forge && !account.rejected);
  if (here.length === 1) return `${here[0].login}${here[0].name ? ` (${here[0].name})` : ""}`;
  return here.length > 1 ? listed(here.map((account) => account.login)) : null;
}

/** The Forgejo servers on the Accounts page: the ones signed in to. */
function forgejoSummary(servers: ForgejoServer[], accounts: SignedInAccount[]): string {
  const signedIn = servers.filter((server) => whoOn(accounts, "forgejo", server.host)).map((server) => forgejoName(server.host));
  if (signedIn.length > 0) return t("settingsSections.signedInOnListed", { listed: listed(signedIn) });
  if (servers.some((server) => !server.status && !server.error)) return t("common.checking");
  return t("settingsSections.notSignedIn");
}

/** An account's picture, or its initials. */
const picture = (account: SignedInAccount) => (account.picture ? <img src={account.picture} alt="" /> : <Avatar name={avatarName(account.login)} email="" size={22} />);

/**
 * A site's rows: one for each account you're signed in to there and one to add another, or
 * (signed in to none, or the default's token turned down) `signIn`'s.
 */
function siteRows(
  all: SignedInAccount[],
  forge: Forge,
  host: string,
  signIn: SettingRow,
  /** The token git keeps for the site's default account is turned down. */
  rejected: boolean,
  onSignIn: (forge: Forge, host?: string) => void,
  onSignOut: (forge: Forge, host?: string, user?: string) => void,
): SettingRow[] {
  const accounts = accountsOn(all, host).filter((account) => account.forge === forge);
  if (accounts.length === 0) return [signIn];
  const several = accounts.length > 1;
  const another = (
    <Button kind="outline" onClick={() => onSignIn(forge, host)}>
      <span className="button-label">{forge === "forgejo" ? t("settingsSections.anotherAccount") : t("settingsSections.add")}</span>
    </Button>
  );
  const rows: SettingRow[] = accounts.map((account, index) => {
    const role = !several ? "" : account.isDefault ? t("settingsSections.gitUsesItUnless") : t("settingsSections.repositoriesUseItWhen");
    const signOut = (
      <Button kind="outline" onClick={() => onSignOut(forge, host, account.user)} aria-label={t("settingsSections.signOutOfLogin", { login: account.login })}>
        <span className="button-label">{t("settingsSections.signOut")}</span>
      </Button>
    );
    return {
      kind: "custom",
      id: `${forge}:${host}:${account.user}`,
      label: signIn.label,
      icon: picture(account),
      hint: account.rejected
        ? t("settingsSections.theTokenGitKeepsForLogin", { login: account.login })
        : t("settingsSections.valueAsLoginValue2RoleValue3", { value: index === 0 ? t("settingsSections.signedIn") : t("settingsSections.alsoSignedIn"), login: account.login, value2: account.name ? ` (${account.name})` : "", role, value3: forge === "forgejo" ? "" : t("settingsSections.signingOutMakesGitForgetIts") }),
      content: account.rejected ? (
        <span className="settings-buttons">
          <Button kind="outline" onClick={() => onSignIn(forge, host)}>
            <span className="button-label">{t("settingsSections.signInAgain")}</span>
          </Button>
          {signOut}
        </span>
      ) : forge === "forgejo" && index === 0 ? (
        // A server's first row signs in to another account there.
        <span className="settings-buttons">
          {another}
          {signOut}
        </span>
      ) : (
        signOut
      ),
    };
  });
  // The default account's token was turned down: say so first.
  if (rejected && !accounts.some((account) => account.isDefault)) rows.unshift(signIn);
  if (forge !== "forgejo")
    rows.push({
      kind: "custom",
      id: `${forge}:${host}:another`,
      label: t("settingsSections.anotherAccount2"),
      hint: t("settingsSections.yourWorkAccountSaySigningIn", { value: several ? t("settingsSections.theOthers") : accounts[0].login }),
      content: another,
    });
  return rows;
}

/** A Forgejo server's row, when you aren't signed in there: why not, and a button to sign in. */
function forgejoRow(server: ForgejoServer, onSignIn: (forge: Forge, host?: string) => void): SettingRow {
  const { host, status, error } = server;
  return {
    kind: "custom",
    label: forgejoName(host),
    hint: error
      ? t("settingsSections.couldntCheckError", { error })
      : !status
        ? t("common.checking")
        : status.tokenRejected
          ? t("settingsSections.theTokenGitKeepsForIt")
          : host === CODEBERG
            ? t("settingsSections.notSignedIn")
            : t("settingsSections.notSignedInAnyMore"),
    content: (
      <Button kind="outline" onClick={() => onSignIn("forgejo", host)} disabled={!status && !error}>
        <span className="button-label">{status?.tokenRejected ? t("settingsSections.signInAgain") : t("settingsSections.signIn")}</span>
      </Button>
    ),
  };
}

/** A site's row, when you aren't signed in there: why not, and a button to sign in. */
function accountRow({
  forge,
  name,
  error,
  known,
  rejected,
  signedOut,
  onSignIn,
}: {
  forge: Forge;
  name: string;
  error: string | null;
  known: boolean;
  rejected: boolean;
  signedOut: string;
  onSignIn: (forge: Forge) => void;
}): SettingRow {
  return {
    kind: "custom",
    label: name,
    hint: error ? t("settingsSections.couldntCheckError", { error }) : !known ? t("common.checking") : rejected ? t("settingsSections.theTokenGitKeepsForName", { name }) : signedOut,
    content: (
      <Button kind="outline" onClick={() => onSignIn(forge)} disabled={!known && !error}>
        <span className="button-label">{rejected ? t("settingsSections.signInAgain") : t("settingsSections.signIn")}</span>
      </Button>
    ),
  };
}

/** The language of the interface: the system's, or one chosen (the window reloads in it). */
function languageRow(): SettingRow {
  return {
    kind: "select",
    label: t("language.language"),
    hint: t("language.hint"),
    value: chosenLanguage(),
    options: languageChoices().map((choice) => ({
      value: choice.value,
      label: choice.value === SYSTEM ? t("language.sameAsTheSystemLanguage", { language: choice.detail }) : choice.detail ? `${choice.label} · ${choice.detail}` : choice.label,
    })),
    set: switchLanguage,
  };
}
