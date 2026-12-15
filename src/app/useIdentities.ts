import { useCallback, useEffect, useRef, useState } from "react";
import { repoIdentity, runAction, type RepoIdentity } from "../api";
import type { ToastMessage } from "../components/Toast";
import { IDENTITIES, USED_IDENTITIES, identityOf, setupOf, stillUsing, usedIn, type Identity } from "../lib/identities";
import { useStoredState } from "../lib/settings";
import { t } from "../i18n";

/** Your identities, kept with ForgeGIT's settings. */
export interface Identities {
  list: Identity[];
  /** Which identity each repository was last given here, by its folder. */
  used: Record<string, string>;
  /** Bumped when repositories were given an identity again, after it changed. */
  round: number;
  /**
   * Add `identity`, or put it in place of the one with its id. Repositories that use the one
   * it replaces are changed to match: resolves to how many were.
   */
  save: (identity: Identity) => Promise<number>;
  /** Forget an identity. Repositories keep the settings it gave them. */
  remove: (id: string) => void;
  /** The repository at `path` was given the identity `id`. */
  markUsed: (path: string, id: string) => void;
}

/** What makes a difference to a repository: all of it but the identity's own name. */
const settingsOf = (identity: Identity) => JSON.stringify({ ...setupOf(identity), label: "" });

export function useIdentities(): Identities {
  const [list, setList] = useStoredState<Identity[]>(IDENTITIES, []);
  const [used, setUsed] = useStoredState<Record<string, string>>(USED_IDENTITIES, {});
  const [round, setRound] = useState(0);
  const now = useRef({ list, used });
  now.current = { list, used };

  const save = useCallback(
    async (identity: Identity) => {
      const before = now.current.list.find((one) => one.id === identity.id);
      setList((all) => (all.some((one) => one.id === identity.id) ? all.map((one) => (one.id === identity.id ? identity : one)) : [...all, identity]));
      if (!before || settingsOf(before) === settingsOf(identity)) return 0;
      const paths = usedIn(now.current.used, identity.id);
      if (paths.length === 0) return 0;
      const repos = Object.fromEntries(await Promise.all(paths.map(async (path) => [path, await repoIdentity(path).catch(() => null)] as const)));
      const again = stillUsing(before, paths, repos);
      let changed = 0;
      for (const path of again) {
        try {
          await runAction(path, { kind: "useIdentity", identity: setupOf(identity) });
          changed++;
        } catch {
          // A repository that can't take it now (a key that's gone, say) keeps what it had.
        }
      }
      // Those that commit as someone else now aren't its any more.
      const gone = paths.filter((path) => !again.includes(path));
      if (gone.length > 0) setUsed((all) => Object.fromEntries(Object.entries(all).filter(([path]) => !gone.includes(path))));
      if (changed > 0) setRound((count) => count + 1);
      return changed;
    },
    [setList, setUsed],
  );
  const remove = useCallback(
    (id: string) => {
      setList((all) => all.filter((one) => one.id !== id));
      setUsed((all) => Object.fromEntries(Object.entries(all).filter(([, given]) => given !== id)));
    },
    [setList, setUsed],
  );
  const markUsed = useCallback((path: string, id: string) => setUsed((all) => (all[path] === id ? all : { ...all, [path]: id })), [setUsed]);
  return { list, used, round, save, remove, markUsed };
}

/** Who the open repository commits as, and changing it to one of your identities. */
export interface RepoIdentityControl {
  /** What git commits with there; null until it's read. */
  repo: RepoIdentity | null;
  /** The identity that is, if it's one of yours. */
  current: Identity | null;
  /** Commit, sign and push as `identity` there; resolves to true when it worked. */
  use: (identity: Identity) => Promise<boolean>;
  /** Read it again (after its settings changed elsewhere). */
  reload: () => void;
}

/**
 * The identity the repository at `path` commits as, read again when the window comes back
 * (its settings may have changed in a terminal). `onChanged` runs after it's given another,
 * whose account may differ.
 */
export function useRepoIdentity(path: string | null, identities: Identities, notify: (toast: ToastMessage) => void, onChanged: () => void): RepoIdentityControl {
  const [found, setFound] = useState<{ path: string; repo: RepoIdentity } | null>(null);
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const { markUsed, round, list } = identities;
  const reload = useCallback(() => {
    if (!path) return;
    repoIdentity(path)
      .then((repo) => setFound({ path, repo }))
      .catch(() => setFound(null));
  }, [path]);
  // Read for each repository, and again after identities changed (and with them, perhaps, the repository).
  useEffect(reload, [reload, round, list]);
  useEffect(() => {
    window.addEventListener("focus", reload);
    return () => window.removeEventListener("focus", reload);
  }, [reload]);
  const use = useCallback(
    async (identity: Identity) => {
      if (!path) return false;
      try {
        const said = await runAction(path, { kind: "useIdentity", identity: setupOf(identity) });
        markUsed(path, identity.id);
        notify({ text: said });
        reload();
        changed.current();
        return true;
      } catch (e) {
        notify({ text: t("useIdentities.couldntUseIdentitylabelHereE", { identityLabel: identity.label, e: String(e) }) });
        return false;
      }
    },
    [path, markUsed, notify, reload],
  );
  const repo = found?.path === path ? found.repo : null;
  return { repo, current: identityOf(list, repo, path, identities.used), use, reload };
}
