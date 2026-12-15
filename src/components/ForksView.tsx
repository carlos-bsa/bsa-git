import { useCallback, useEffect, useRef, useState } from "react";
import { forkStatus, syncFork, yourForks, type Fork, type Forks, type ForkStatus, type ForkSync } from "../api";
import type { ForkServers } from "../app/useForkSync";
import { barWidth, forkKey, forkSites, listNames, syncable, onForkSyncNews, outcomeText, parentKey, shortCount, synced, type ForkSyncEvery } from "../lib/forks";
import { relativeTime } from "../lib/format";
import { Avatar } from "./Avatar";
import { SiteChip } from "./DetailsSite";
import { CheckIcon, ChevronRightIcon, CloseIcon, ForkIcon, RefreshIcon, WarningIcon } from "./Icons";
import { Loader } from "./Loader";
import { Button } from "./ui/Button";
import { Switch } from "./ui/Switch";
import { localeOr, t } from "../i18n";
import { tx } from "../i18n/rich";

/** How many forks are compared with their originals at once. */
const AT_ONCE = 4;
/** The longest bar, in pixels, for the fork with the most commits. */
const BAR = 40;

/** A fork's comparison with its original: being read, read, or why it couldn't be. */
type Compared = { status: ForkStatus | null; error: string | null };
/** A fork's sync: running, or how it went. */
type Synced = { running: true } | { running: false; sync: ForkSync | null; error: string | null };

interface Props {
  /** The forks that sync by themselves, as "server/owner/name", and changing them. */
  auto: string[];
  setAuto: (auto: string[]) => void;
  /** The servers they're looked for on, besides GitHub. */
  servers: ForkServers;
  /** How often those sync, from Settings. */
  every: ForkSyncEvery;
  /** Sign in to GitHub. */
  onSignIn: () => void;
  openUrl: (url: string) => void;
  onClose: () => void;
}

const seconds = (iso: string | null | undefined) => (iso ? Date.parse(iso) / 1000 : NaN);
/** A count in words, with its thousands apart: 2,195. */
const many = (count: number) => count.toLocaleString(localeOr("en-US"));
/** Whether a sync brought the original's commits in. */
const synced_ = (sync: ForkSync) => synced(sync.outcome);

/**
 * Your forks on GitHub, GitLab, Forgejo servers like Codeberg, and Bitbucket, in place of the
 * history, in one list: how far each is behind the repository it was forked from, the
 * original's new commits, and Sync, for one or all of them. When they're on more than one
 * site, each says which, and buttons above them show one site's alone. GitHub and Forgejo
 * sync a fork on their side; GitLab's and Bitbucket's are synced with git. A fork's Auto
 * switch has it synced by itself.
 */
export function ForksView({ auto, setAuto, servers, every, onSignIn, openUrl, onClose }: Props) {
  const [list, setList] = useState<{ forks: Forks | null; error: string | null } | null>(null);
  const [compared, setCompared] = useState<Record<string, Compared>>({});
  const [syncs, setSyncs] = useState<Record<string, Synced>>({});
  const [open, setOpen] = useState<string | null>(null);
  // The site whose forks alone are shown, or null for all of them.
  const [site, setSite] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  // Sync all running: its button stays pressed until the last fork is done.
  const [syncingAll, setSyncingAll] = useState(false);
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );

  const compare = useCallback(async (fork: Fork) => {
    const key = forkKey(fork);
    try {
      const status = await forkStatus(fork);
      if (alive.current) setCompared((all) => ({ ...all, [key]: { status, error: null } }));
    } catch (error) {
      if (alive.current) setCompared((all) => ({ ...all, [key]: { status: null, error: String(error) } }));
    }
  }, []);

  // Your forks, then each one's comparison, a few at a time.
  useEffect(() => {
    let current = true;
    setList(null);
    setCompared({});
    setSyncs({});
    yourForks(servers.gitlab, servers.forgejo)
      .then(async (forks) => {
        if (!current) return;
        setList({ forks, error: null });
        const queue = forks.servers.flatMap((server) => server.forks);
        const worker = async () => {
          for (let fork = queue.shift(); fork && current; fork = queue.shift()) await compare(fork);
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
      })
      .catch((error) => current && setList({ forks: null, error: String(error) }));
    return () => {
      current = false;
    };
  }, [round, compare, servers]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || document.querySelector('[role="menu"], [role="dialog"], [aria-modal="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const sync = useCallback(
    async (fork: Fork) => {
      const key = forkKey(fork);
      setSyncs((all) => ({ ...all, [key]: { running: true } }));
      try {
        const result = await syncFork(fork);
        // Still syncing until it's compared again, so its old counts never show as behind.
        if (alive.current && synced(result.outcome)) await compare(fork);
        if (alive.current) setSyncs((all) => ({ ...all, [key]: { running: false, sync: result, error: null } }));
      } catch (error) {
        if (alive.current) setSyncs((all) => ({ ...all, [key]: { running: false, sync: null, error: String(error) } }));
      }
    },
    [compare],
  );

  // The automatic sync, while the screen is open: its forks show as if their Sync was pressed.
  useEffect(
    () =>
      onForkSyncNews((news) => {
        if (!alive.current) return;
        const key = forkKey(news.fork);
        if (news.kind === "compared") setCompared((all) => ({ ...all, [key]: { status: news.status, error: null } }));
        else if (news.kind === "syncing") setSyncs((all) => ({ ...all, [key]: { running: true } }));
        else {
          const done = () => alive.current && setSyncs((all) => ({ ...all, [key]: { running: false, sync: news.sync, error: news.error } }));
          if (news.sync && synced(news.sync.outcome)) void compare(news.fork).then(done);
          else done();
        }
      }),
    [compare],
  );

  const all = list?.forks?.servers.flatMap((server) => server.forks) ?? [];
  const sites = forkSites(all);
  // A site picked before its forks were looked at again, and has none now: all of them.
  const showing = site && sites.includes(site) ? site : null;
  const forks = showing ? all.filter((fork) => fork.site === showing) : all;
  const signedIn = list?.forks?.servers.some((server) => server.signedIn) ?? false;
  // The servers that couldn't say, beside the others' forks.
  const problems = (list?.forks?.servers ?? []).filter((server) => server.error);
  // Behind their originals; and of those, the ones worth syncing: not while one is, nor again
  // after it didn't sync (until the forks are looked at again).
  const behind = forks.filter((fork) => (compared[forkKey(fork)]?.status?.new ?? 0) > 0);
  const toSync = behind.filter((fork) => {
    const sync = syncs[forkKey(fork)];
    if (!syncable(fork, compared[forkKey(fork)]?.status ?? { new: 0, own: 0 })) return false;
    const failed = sync && !sync.running && (sync.error !== null || (sync.sync !== null && !synced(sync.sync.outcome)));
    return !sync?.running && !failed;
  });
  const most = Math.max(1, ...forks.map((fork) => Math.max(compared[forkKey(fork)]?.status?.new ?? 0, compared[forkKey(fork)]?.status?.own ?? 0)));
  const syncingAny = Object.values(syncs).some((entry) => entry.running);
  const syncAll = async () => {
    setSyncingAll(true);
    try {
      for (const fork of toSync) {
        if (!alive.current) return;
        await sync(fork);
      }
    } finally {
      if (alive.current) setSyncingAll(false);
    }
  };
  const setAutoFor = (fork: Fork, on: boolean) => {
    const key = forkKey(fork);
    setAuto(on ? [...auto.filter((name) => name !== key), key] : auto.filter((name) => name !== key));
  };
  const reading = forks.some((fork) => !compared[forkKey(fork)]);

  let body;
  if (!list) {
    body = <Loader size={88} title={t("forksView.lookingForYourForks")} />;
  } else if (list.error) {
    body = (
      <div className="diff-message">
        <strong>{t("forksView.couldntListYourForks")}</strong>
        <span>{list.error}</span>
      </div>
    );
  } else if (!signedIn) {
    body = (
      <div className="diff-message">
        <strong>{t("forksView.signInToSeeYourForks")}</strong>
        <span>{t("forksView.forgeGitAsksGithubGitlabCodebergAnd")}</span>
        <Button kind="primary" onClick={onSignIn}>
          {t("forksView.signInToGithub")}
        </Button>
      </div>
    );
  } else if (all.length === 0 && problems.length === 0) {
    body = <div className="diff-message muted">{t("forksView.youHaveNoForksOnThe")}</div>;
  } else {
    const often = every === "off" ? t("forksView.autoIsOffInSettingsForks") : t("forksView.theOnesWithAutoOnSync", { every });
    const on = listNames(showing ? [showing] : sites);
    body = (
      <>
        <div className="forks-top">
          <p className="forks-summary">
            {forks.length === 1 ? t("forksView.n1ForkOfYoursOnOn", { on }) : t("forksView.forkcountForksOfYoursOnOn", { forkCount: forks.length, on })}
            {reading ? t("forksView.comparingThemWithTheirOriginals") : ` · ${behind.length === 0 ? t("forksView.allUpToDate") : t("forksView.countBehindTheirOriginals", { count: behind.length })}`}
            {` · ${often}.`}
          </p>
          <Button kind="primary" disabled={toSync.length === 0 || syncingAny || syncingAll} aria-busy={syncingAll} onClick={() => void syncAll()}>
            <RefreshIcon size={14} className={syncingAll ? "spin" : undefined} />
            <span className="button-label">{syncingAll ? t("forksView.syncing") : toSync.length > 1 ? t("forksView.syncTosynccountBehind", { toSyncCount: toSync.length }) : t("common.sync")}</span>
          </Button>
        </div>
        {sites.length > 1 && (
          <div className="forks-sites-row">
            <div className="forks-sites diff-switch" role="group" aria-label={t("forksView.showTheForksOn")}>
            {[null, ...sites].map((each) => (
              <button key={each ?? ""} className={showing === each ? "selected" : undefined} aria-pressed={showing === each} onClick={() => setSite(each)}>
                <span className="button-label">
                  {each ?? t("forksView.all")} <span className="forks-site-count">{each ? all.filter((fork) => fork.site === each).length : all.length}</span>
                </span>
              </button>
            ))}
            </div>
          </div>
        )}
        {problems.map((server) => (
          <p className="forks-problem forks-server-problem" key={server.server}>
            <WarningIcon size={12} /> {t("forksView.couldntListYourForksOnSite", { site: server.site, error: server.error })}
          </p>
        ))}
        <div className="forks-table">
          <div className="forks-row forks-head" aria-hidden="true">
            <span>{t("forksView.fork")}</span>
            <span className="forks-head-bars">{t("forksView.itsOwnNew")}</span>
            <span className="forks-updated">{t("forksView.updated")}</span>
            <span>{t("forksView.auto")}</span>
            <span />
          </div>
          <div className="forks-list" role="list" aria-label={t("common.yourForks")}>
            {forks.map((fork) => (
              <ForkRow
                key={forkKey(fork)}
                fork={fork}
                compared={compared[forkKey(fork)]}
                synced={syncs[forkKey(fork)]}
                most={most}
                open={open === forkKey(fork)}
                auto={auto.includes(forkKey(fork))}
                onToggle={() => setOpen((shown) => (shown === forkKey(fork) ? null : forkKey(fork)))}
                onAuto={(on) => setAutoFor(fork, on)}
                onSync={() => void sync(fork)}
                openUrl={openUrl}
                siteShown={sites.length > 1}
              />
            ))}
          </div>
        </div>
      </>
    );
  }

  return (
    <section className="diff-view forks-view" aria-label={t("common.yourForks")}>
      <header className="diff-header">
        <div className="diff-title">
          <ForkIcon size={14} />
          <span className="team-title">{t("common.yourForks")}</span>
        </div>
        <Button kind="icon" onClick={() => setRound((n) => n + 1)} disabled={!list || syncingAny || syncingAll} title={t("forksView.lookAgain")} aria-label={t("forksView.lookAtYourForksAgain")}>
          <RefreshIcon />
        </Button>
        <Button kind="icon" onClick={onClose} title={t("common.closeEsc")} aria-label={t("forksView.closeYourForks")}>
          <CloseIcon />
        </Button>
      </header>
      <div className="diff-body forks-body">{body}</div>
    </section>
  );
}

interface RowProps {
  fork: Fork;
  compared: Compared | undefined;
  synced: Synced | undefined;
  /** The most commits any fork has new or of its own, for the bars' lengths. */
  most: number;
  open: boolean;
  auto: boolean;
  onToggle: () => void;
  onAuto: (on: boolean) => void;
  onSync: () => void;
  openUrl: (url: string) => void;
  /** Whether your forks are on more than one site, so each says which. */
  siteShown: boolean;
}

/** One fork: its name and original, its branch, its own and new commits, and Sync; opened, the new commits. */
function ForkRow({ fork, compared, synced, most, open, auto, onToggle, onAuto, onSync, openUrl, siteShown }: RowProps) {
  const status = compared?.status ?? null;
  const name = `${fork.owner}/${fork.name}${siteShown ? t("forksView.onSite", { site: fork.site }) : ""}`;
  const byGit = fork.syncBy === "git";
  const result = synced && !synced.running ? synced : null;
  const clashed = result?.sync?.outcome === "conflict";

  let action;
  if (synced?.running)
    action = (
      <span className="forks-note forks-state">
        <RefreshIcon size={12} className="spin" />
        {t("forksView.syncing")}
      </span>
    );
  else if (result?.error || (result?.sync && !synced_(result.sync) && result.sync.outcome !== "upToDate"))
    action = (
      <button
        className="forks-state bad"
        onClick={onToggle}
        aria-expanded={open}
        aria-label={t("forksView.valueWhatToDoAboutName", { value: clashed ? t("forksView.clashes") : t("forksView.couldntSync"), name })}
        title={open ? undefined : t("forksView.seeWhatToDo")}
      >
        <WarningIcon size={12} />
        <span className="button-label">{clashed ? t("forksView.clashes") : t("forksView.couldntSync")}</span>
      </button>
    );
  else if (result?.sync && synced_(result.sync))
    action = (
      <span className="forks-note forks-state good">
        <CheckIcon size={12} />
        {t("forksView.synced")}
      </span>
    );
  else if (status && status.new > 0 && !syncable(fork, status))
    // Behind, with commits of its own that its site can't merge by itself.
    action = (
      <Button kind="secondary" onClick={onToggle} aria-expanded={open} aria-label={t("forksView.mergeNeededWhatToDoAbout", { name })} title={t("forksView.itHasCommitsOfItsOwn")}>
        {t("forksView.mergeNeeded")}
      </Button>
    );
  else if (status && status.new > 0)
    action = (
      <Button
        kind="secondary"
        onClick={onSync}
        aria-label={t("forksView.syncName", { name })}
        title={byGit ? t("forksView.forgeGitFetchesParentkeyAndPushesIts", { parentKey: parentKey(fork), branch: fork.parent.branch, branch2: fork.branch }) : t("forksView.siteBringsTheNewCommitsIn", { site: fork.site })}
      >
        {t("common.sync")}
      </Button>
    );
  else if (status) action = <span className="forks-note">{t("forksView.upToDate")}</span>;
  else action = <span className="forks-note">{compared?.error ? "" : "…"}</span>;

  return (
    <div className={`forks-item${open ? " open" : ""}`} role="listitem" aria-label={name}>
      <div className="forks-row">
        <button className="forks-name" aria-expanded={open} onClick={onToggle} title={open ? t("forksView.hideTheNewCommits") : t("forksView.seeTheNewCommits")}>
          <ChevronRightIcon size={12} className="forks-chevron" />
          <span className="forks-names">
            <span className="forks-repo">
              <span className="forks-repo-name">{fork.name}</span>
              {siteShown && <SiteChip site={fork.site} />}
            </span>
            <span className="forks-from" title={t("forksView.branchFromParentkey", { branch: fork.branch, parentKey: parentKey(fork) })}>
              {tx("forksView.branchFromParentkey", { branch: <code className="forks-branch">{fork.branch}</code>, parentKey: <b>{parentKey(fork)}</b> })}
            </span>
          </span>
        </button>
        {status ? (
          <span className="forks-bars" role="img" aria-label={t("forksView.ownOfItsOwnNewNew", { own: status.own, new: status.new })} title={t("forksView.ownOfItsOwnNewNew", { own: status.own, new: status.new })}>
            <span className="forks-half own">
              {status.own > 0 && (
                <>
                  <span className="forks-count">{shortCount(status.own)}</span>
                  <span className="forks-bar own" style={{ width: barWidth(status.own, most, BAR) }} />
                </>
              )}
            </span>
            <span className="forks-mid" />
            <span className="forks-half">
              {status.new > 0 && (
                <>
                  <span className="forks-bar new" style={{ width: barWidth(status.new, most, BAR) }} />
                  <span className="forks-count">{shortCount(status.new)}</span>
                </>
              )}
            </span>
          </span>
        ) : (
          <span className="forks-note">{compared?.error ? t("forksView.couldntCompare") : t("common.comparing")}</span>
        )}
        <span className="forks-note forks-updated">{fork.pushed ? relativeTime(seconds(fork.pushed)) : ""}</span>
        <Switch on={auto} onChange={onAuto} label={t("forksView.syncNameByItself", { name })} />
        <span className="forks-action">{action}</span>
      </div>
      {open && (
        <div className="forks-detail">
          {compared?.error && <p className="forks-problem">{compared.error}</p>}
          {result?.error && <p className="forks-problem">{result.error}</p>}
          {result?.sync && synced_(result.sync) && <p className="forks-done">{outcomeText(result.sync)}.</p>}
          {result?.sync && (result.sync.outcome === "conflict" || result.sync.outcome === "refused") && (
            <p className="forks-problem">
              {clashed
                ? t("forksView.siteCouldntSyncItByItself", { site: fork.site, site2: fork.site })
                : result.sync.message}{" "}
              <Button kind="link" onClick={() => openUrl(fork.url)}>
                {t("forksView.openItOnSite", { site: fork.site })}
              </Button>
            </p>
          )}
          {status && (
            <>
              <h4 className="forks-detail-title">
                {status.new === 0
                  ? t("forksView.itHasAllOfParentkeyS", { parentKey: parentKey(fork), branch: fork.parent.branch })
                  : t("forksView.valueFromParentkeyValue2", { value: status.new === 1 ? t("forksView.n1NewCommit") : t("forksView.manyNewCommits", { many: many(status.new) }), parentKey: parentKey(fork), value2: status.own === 0
                        ? t("forksView.itHasNoneOfItsOwn")
                        : clashed
                          ? t("forksView.itHasManyOfItsOwn", { many: many(status.own) })
                          : !syncable(fork, status)
                            ? t("forksView.itHasManyOfItsOwn2", { many: many(status.own), site: fork.site, parentKey: parentKey(fork) })
                            : t("forksView.itHasManyOfItsOwn3", { many: many(status.own) }) })}
              </h4>
              {status.commits.map((commit) => (
                <div className="forks-commit" key={commit.id}>
                  <Avatar name={commit.author} email={commit.email} size={20} />
                  <span className="forks-commit-summary">{commit.summary}</span>
                  <span className="forks-note">{commit.date ? relativeTime(seconds(commit.date)) : ""}</span>
                </div>
              ))}
              {status.new > status.commits.length && (
                <p className="forks-more">
                  {status.commits.length > 0 && <>{t("forksView.andManyMore", { many: many(status.new - status.commits.length) })} </>}
                  <Button kind="link" onClick={() => openUrl(fork.compareUrl)}>
                    {t("forksView.seeThemOnSite", { site: fork.site })}
                  </Button>
                </p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
