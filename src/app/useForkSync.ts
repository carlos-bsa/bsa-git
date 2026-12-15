import { useCallback, useEffect, useMemo, useRef } from "react";
import { CODEBERG, GITLAB_COM } from "./useAccounts";
import { forkStatus, syncFork, yourForks } from "../api";
import type { ToastMessage } from "../components/Toast";
import { describeForkRun, forkKey, forkName, forkSites, syncable, syncDue, tellForkSyncNews, type ForkRun, type ForkRunResult, type ForkSyncEvery } from "../lib/forks";
import { useStoredState } from "../lib/settings";
import { notifySystem } from "../lib/notify";
import { FIRST_AUTO_FETCH_DELAY } from "./constants";
import { t } from "../i18n";

/** The servers your forks are looked for on, besides GitHub: your GitLab server, and your Forgejo ones (Codeberg first). */
export interface ForkServers {
  gitlab: string;
  forgejo: string[];
}

/** The servers Settings → Accounts signs in to, for your forks. */
export function useForkServers(): ForkServers {
  const [gitlab] = useStoredState<string>("accounts.gitlab.host", GITLAB_COM);
  const [others] = useStoredState<string[]>("accounts.forgejo.servers", []);
  const key = others.join(" ");
  const forgejo = useMemo(() => [CODEBERG, ...(key ? key.split(" ") : []).filter((other) => other !== CODEBERG)], [key]);
  return useMemo(() => ({ gitlab, forgejo }), [gitlab, forgejo]);
}

/** How often it looks whether the forks are due to be synced. */
const LOOK_EVERY = 5 * 60_000;

interface Options {
  /** Whether Settings shows your forks at all. */
  shown: boolean;
  /** The forks with Auto on, as "server/owner/name". */
  auto: string[];
  servers: ForkServers;
  every: ForkSyncEvery;
  /** How the last time went, and saying so. */
  run: ForkRun | null;
  setRun: (run: ForkRun) => void;
  notify: (toast: ToastMessage) => void;
  /** Open the Forks screen, from what's said about them (none without a repository open). */
  onShow: (() => void) | null;
}

/**
 * Your forks with Auto on, synced by themselves while ForgeGIT is open: a minute after it
 * starts, then every hour or day, as Settings says. Each one behind its original is synced
 * (on its server when it can, else with git); then it says what happened, when anything did. A
 * fork whose own changes clash with its original's is left as it is. An open Forks screen
 * hears about each fork as it goes, and shows it as if its Sync had been pressed.
 */
export function useForkSync(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const running = useRef(false);

  const runNow = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    const results: ForkRunResult[] = [];
    try {
      const wanted = new Set(latest.current.auto);
      const { gitlab, forgejo } = latest.current.servers;
      const { servers } = await yourForks(gitlab, forgejo);
      const forks = servers.flatMap((server) => server.forks);
      const sites = forkSites(forks).length;
      for (const fork of forks.filter((each) => wanted.has(forkKey(each)))) {
        const name = forkName(fork, sites);
        let syncing = false;
        try {
          const status = await forkStatus(fork);
          tellForkSyncNews({ kind: "compared", fork, status });
          if (status.new === 0) {
            results.push({ name, outcome: "upToDate", message: "" });
            continue;
          }
          if (!syncable(fork, status)) {
            results.push({ name, outcome: "refused", message: t("useForkSync.itHasCommitsOfItsOwn", { site: fork.site }) });
            continue;
          }
          syncing = true;
          tellForkSyncNews({ kind: "syncing", fork });
          const sync = await syncFork(fork);
          tellForkSyncNews({ kind: "done", fork, sync, error: null });
          results.push({ name, outcome: sync.outcome, message: sync.message });
        } catch (error) {
          if (syncing) tellForkSyncNews({ kind: "done", fork, sync: null, error: String(error) });
          results.push({ name, outcome: "failed", message: String(error) });
        }
      }
    } catch {
      // Couldn't list them (offline, say): it tries again when it next looks.
      return;
    } finally {
      running.current = false;
    }
    const run = { time: Date.now(), results };
    latest.current.setRun(run);
    const said = describeForkRun(run);
    if (!said) return;
    const show = latest.current.onShow;
    latest.current.notify({ text: said, action: show ? { label: t("common.yourForks"), onClick: show } : undefined });
    if (!document.hasFocus()) void notifySystem("ForgeGIT", said);
  }, []);

  const { shown, every } = options;
  const anyAuto = options.auto.length > 0;
  useEffect(() => {
    if (!shown || every === "off" || !anyAuto) return;
    const check = () => {
      if (syncDue(latest.current.every, latest.current.run?.time ?? null, Date.now())) void runNow();
    };
    // Not at once: the open repository loads first.
    const first = window.setTimeout(check, FIRST_AUTO_FETCH_DELAY);
    const timer = window.setInterval(check, LOOK_EVERY);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [shown, every, anyAuto, runNow]);
}
