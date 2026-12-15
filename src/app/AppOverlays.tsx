import { useContext, useEffect, useState } from "react";
import { WhatsNewDialog } from "../components/WhatsNew";
import { ToursDialog } from "../components/ToursDialog";
import { startTour } from "./useTours";
import { forMenu, onStart, type Release } from "../lib/whatsNew";
import { loadRecent } from "../lib/recent";
import { useStoredState } from "../lib/settings";
import { askAgainForMissingAvatars } from "../lib/avatars";
import { getVersion } from "@tauri-apps/api/app";
import type { Updates } from "../lib/updates";
import { CloneDialog } from "../components/CloneDialog";
import { CommandPalette, type Command } from "../components/CommandPalette";
import { ContextMenu } from "../components/ContextMenu";
import { DiagnosticsDialog } from "../components/DiagnosticsDialog";
import { LicencesDialog } from "../components/LicencesDialog";
import { GitHubSignInDialog } from "../components/GitHubSignInDialog";
import { GitLabSignInDialog } from "../components/GitLabSignInDialog";
import { ForgejoSignInDialog } from "../components/ForgejoSignInDialog";
import { BitbucketSignInDialog } from "../components/BitbucketSignInDialog";
import { FolderIcon } from "../components/Icons";
import { SettingsDialog } from "../components/SettingsDialog";
import { ShortcutsDialog } from "../components/ShortcutsDialog";
import { Toast, type ToastMessage } from "../components/Toast";
import { UpdateDialog } from "../components/UpdateDialog";
import { AboutDialog } from "../components/AboutDialog";
import { useAppRows } from "../components/AppRows";
import { settingsTransferRows } from "../components/SettingsTransferRow";
import { useDiffToolRows } from "../components/DiffToolRows";
import { useAiRows } from "../components/AiSettingsRows";
import { settingsSections } from "./settingsSections";
import { IdentityDialog } from "../components/IdentityDialog";
import { blankIdentity, type Identity } from "../lib/identities";
import type { Identities } from "./useIdentities";
import { accountsOn, BITBUCKET_ORG, forgejoName, GITHUB_COM, GITLAB_COM, openSignIn, type Accounts, type Forge } from "./useAccounts";
import type { ContextMenuState } from "./useMenus";
import type { Overlays } from "./useOverlays";
import type { Preferences } from "./usePreferences";
import { ThemeContext } from "./useAppearance";
import { t } from "../i18n";

interface Props {
  overlays: Overlays;
  /** Fetch the latest of every open repository now, as the schedule does. */
  onFetchLatestNow: () => Promise<void>;
  menu: ContextMenuState;
  /** What the command palette offers, worked out when it opens. */
  commands: () => Command[];
  preferences: Preferences;
  updates: Updates;
  repoPath: string | null;
  /** The Settings section to open at, if not the first. */
  settingsSection?: string;
  /** The clone dialog is open. */
  cloning: boolean;
  onCloneCancel: () => void;
  onCloned: (path: string) => void;
  /** Signed in to GitHub, GitLab, Bitbucket or a Forgejo server (pull requests can be asked for again). */
  onSignedIn: () => void;
  /** Who's signed in to GitHub, GitLab, Bitbucket and the Forgejo servers. */
  accounts: Accounts;
  /** Your identities, and the one being made or changed. */
  identities: Identities;
  identityEdit: IdentityEdit | null;
  onEditIdentity: (edit: IdentityEdit | null) => void;
  /** A new identity started from the open repository was saved: use it there. */
  onUseIdentity: (identity: Identity) => void;
  toast: ToastMessage | null;
  notify: (toast: ToastMessage) => void;
  hideToast: () => void;
  /** A folder is being dragged over the window. */
  dropping: boolean;
}

/** An identity being made or changed, in its window. */
export interface IdentityEdit {
  identity: Identity;
  isNew: boolean;
  /** The open repository it was started from: a new one is used there once saved. */
  repoName?: string | null;
}

/** Everything that opens over the app, whether a repository is open or not. */
export function AppOverlays(props: Props) {
  const { overlays, menu, preferences, updates, notify } = props;
  const { theme } = useContext(ThemeContext);
  const { open, hide, show } = overlays;
  const { accounts } = props;
  const { github, gitlab, bitbucket, forgejo } = accounts;
  const signIn = openSignIn(accounts, show);
  // Signed in there already, with a token that works: a sign-in adds another account.
  const signedInOn = (forge: Forge, host: string) => accountsOn(accounts.signedIn, host).some((account) => account.forge === forge && !account.rejected);
  const appRows = useAppRows();
  const diffTools = useDiffToolRows({ open: open.settings, repoPath: props.repoPath, notify: (text) => notify({ text }) });
  const aiRows = useAiRows(Boolean(open.settings));
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  // After an update, what's new (once); for someone new, the tour.
  const [seen, setSeen] = useStoredState<string | null>("whatsNew.seen", null);
  const [news, setNews] = useState<Release[]>([]);
  useEffect(() => {
    if (!version || version === seen || !/^\d/.test(version)) return;
    const start = onStart(version, seen, loadRecent().length > 0);
    setSeen(version);
    // Someone new: Getting started, once their first repository is open.
    if (start.show === "tour") preferences.setToursFirst(true);
    if (start.show === "news") {
      setNews(start.releases);
      show("whatsNew");
    }
    // Only when the version is known.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  // From Help: what this version brought (or the newest notes there are).
  const shownNews = news.length > 0 ? news : forMenu(version);

  return (
    <>
      {props.cloning && (
        <CloneDialog
          onCancel={props.onCloneCancel}
          onDone={props.onCloned}
          accounts={accounts}
          onSignIn={signIn}
        />
      )}
      {open.palette && <CommandPalette commands={props.commands()} onClose={() => hide("palette")} />}
      {open.shortcuts && <ShortcutsDialog onClose={() => hide("shortcuts")} />}
      {open.whatsNew && shownNews.length > 0 && (
        <WhatsNewDialog
          releases={shownNews}
          onClose={() => {
            hide("whatsNew");
            setNews([]);
          }}
        />
      )}
      {open.tours && (
        <ToursDialog
          done={preferences.toursDone}
          offered={!preferences.toursOff}
          setOffered={(offered) => preferences.setToursOff(!offered)}
          canStart={Boolean(props.repoPath)}
          onStart={(id) => {
            hide("tours");
            startTour(id);
          }}
          onClose={() => hide("tours")}
        />
      )}
      {open.settings && (
        <SettingsDialog
          initial={props.settingsSection}
          sections={settingsSections({
            diffTools,
            ai: aiRows,
            apps: appRows,
            transfer: settingsTransferRows((text) => notify({ text })),
            theme,
            preferences,
            onFetchLatestNow: () => {
              hide("settings");
              void props.onFetchLatestNow();
            },
            identities: {
              list: props.identities.list,
              onEdit: (identity) => props.onEditIdentity(identity ? { identity, isNew: false } : { identity: blankIdentity(), isNew: true }),
            },
            accounts: {
              github: github.status,
              githubError: github.error,
              gitlab: gitlab.status,
              gitlabError: gitlab.error,
              bitbucket: bitbucket.status,
              bitbucketError: bitbucket.error,
              forgejo: forgejo.servers,
              signedIn: accounts.signedIn,
              onSignIn: signIn,
              onSignOut: accounts.signOut,
            },
          })}
          onClose={() => hide("settings")}
        />
      )}
      {props.identityEdit && (
        <IdentityDialog
          // A fresh window for each identity.
          key={props.identityEdit.identity.id}
          identity={props.identityEdit.identity}
          isNew={props.identityEdit.isNew}
          others={props.identities.list}
          signedIn={accounts.signedIn}
          repoName={props.identityEdit.repoName}
          onCancel={() => props.onEditIdentity(null)}
          onRemove={
            props.identityEdit.isNew
              ? undefined
              : () => {
                  const { identity } = props.identityEdit!;
                  props.identities.remove(identity.id);
                  props.onEditIdentity(null);
                  notify({ text: t("appOverlays.removedTheIdentityIdentitylabelRepositories", { identityLabel: identity.label }) });
                }
          }
          onSave={(identity) => {
            const { isNew, repoName } = props.identityEdit!;
            props.onEditIdentity(null);
            void props.identities.save(identity).then((changed) => {
              if (isNew && repoName) props.onUseIdentity(identity);
              else if (changed > 0) notify({ text: t("appOverlays.savedIdentitylabelCountRepositories", { count: changed, identityLabel: identity.label }) });
              else notify({ text: isNew ? t("appOverlays.addedTheIdentityIdentitylabel", { identityLabel: identity.label }) : t("appOverlays.savedTheIdentityIdentitylabel", { identityLabel: identity.label }) });
            });
          }}
        />
      )}
      {open.signIn && (
        <GitHubSignInDialog
          status={github.status}
          another={signedInOn("github", GITHUB_COM)}
          onCancel={() => hide("signIn")}
          onDone={(account) => {
            hide("signIn");
            notify({ text: t("appOverlays.signedInToGithubAsLogin", { login: account.login }) });
            accounts.remember({ forge: "github", host: GITHUB_COM, user: account.login, login: account.login });
            accounts.recheck();
            void askAgainForMissingAvatars();
            props.onSignedIn();
          }}
        />
      )}
      {open.gitlabSignIn && (
        <GitLabSignInDialog
          host={gitlab.host}
          status={gitlab.status}
          another={signedInOn("gitlab", gitlab.host)}
          onCancel={() => hide("gitlabSignIn")}
          onDone={(account, host) => {
            hide("gitlabSignIn");
            notify({ text: t("appOverlays.signedInToValueAsUsername", { value: host === GITLAB_COM ? "GitLab" : host, username: account.username }) });
            accounts.remember({ forge: "gitlab", host, user: account.username, login: account.username });
            gitlab.setHost(host);
            accounts.recheck();
            void askAgainForMissingAvatars();
            props.onSignedIn();
          }}
        />
      )}
      {open.forgejoSignIn && (
        <ForgejoSignInDialog
          host={forgejo.signingIn}
          status={forgejo.servers.find((server) => server.host === forgejo.signingIn)?.status ?? null}
          another={forgejo.signingIn !== "" && signedInOn("forgejo", forgejo.signingIn)}
          onCancel={() => hide("forgejoSignIn")}
          onDone={(account, host) => {
            hide("forgejoSignIn");
            notify({ text: t("appOverlays.signedInToForgejonameAsUsername", { forgejoName: forgejoName(host), username: account.username }) });
            accounts.remember({ forge: "forgejo", host, user: account.username, login: account.username });
            forgejo.add(host);
            accounts.recheck();
            void askAgainForMissingAvatars();
            props.onSignedIn();
          }}
        />
      )}
      {open.bitbucketSignIn && (
        <BitbucketSignInDialog
          status={bitbucket.status}
          another={signedInOn("bitbucket", BITBUCKET_ORG)}
          onCancel={() => hide("bitbucketSignIn")}
          onDone={(account) => {
            hide("bitbucketSignIn");
            notify({ text: t("appOverlays.signedInToBitbucketAsValue", { value: account.username || account.email }) });
            accounts.remember({ forge: "bitbucket", host: BITBUCKET_ORG, user: account.email, login: account.username || account.email });
            accounts.recheck();
            void askAgainForMissingAvatars();
            props.onSignedIn();
          }}
        />
      )}
      {open.diagnostics && (
        <DiagnosticsDialog
          repoPath={props.repoPath}
          extra={{ Zoom: `${Math.round(preferences.zoom * 100)}%`, Webview: navigator.userAgent }}
          onCopied={() => {
            hide("diagnostics");
            notify({ text: t("appOverlays.copiedTheDiagnostics") });
          }}
          onClose={() => hide("diagnostics")}
        />
      )}
      {open.about && (
        <AboutDialog
          version={version}
          updates={updates}
          auto={preferences.autoUpdate}
          setAuto={preferences.setAutoUpdate}
          beta={preferences.betaUpdates}
          setBeta={preferences.setBetaUpdates}
          onInstall={() => show("update")}
          onWhatsNew={() => {
            hide("about");
            show("whatsNew");
          }}
          onLicences={() => {
            hide("about");
            show("licences");
          }}
          onClose={() => hide("about")}
        />
      )}
      {open.licences && <LicencesDialog onClose={() => hide("licences")} />}
      {open.update && updates.available && <UpdateDialog updates={updates} onClose={() => hide("update")} />}
      {menu.menu && (
        <ContextMenu x={menu.menu.x} y={menu.menu.y} anchor={menu.menu.anchor} items={menu.menu.items} onSideways={menu.menu.onSideways} onClose={menu.close} />
      )}
      {props.dropping && (
        <div className="drop-overlay">
          <FolderIcon size={28} />
          <span>{t("appOverlays.dropAFolderToOpenIt")}</span>
        </div>
      )}
      {props.toast && <Toast toast={props.toast} onDone={props.hideToast} />}
    </>
  );
}
