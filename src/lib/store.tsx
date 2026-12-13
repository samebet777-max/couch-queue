import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';

import {
  emptyHousehold,
  mergeHouseholds,
  newId,
  orderedMembers,
  progressKey,
  showKey,
  type Household,
  type ListName,
  type Member,
  type SavedShow,
} from './household';
import { localDate } from './smart-lists';
import { recall, remember } from './remember';
import { fetchHousehold, hasSync, pushHousehold } from './sync';

const STORAGE_KEY = 'couchqueue:v1';
const POLL_MS = 30_000;

// TMDB ids for the shows David asked to start with.
export const STARTER_SHOWS: Pick<SavedShow, 'id' | 'name'>[] = [
  { id: 60574, name: 'Peaky Blinders' },
  { id: 987, name: 'General Hospital' },
  { id: 103516, name: 'Star Trek: Strange New Worlds' },
];

export type SyncState = 'local' | 'syncing' | 'synced' | 'offline';

type Saved = { household: Household | null; meId: string | null };

type Store = {
  ready: boolean;
  household: Household | null;
  me: Member | null;
  members: Member[];
  shows: SavedShow[];
  syncState: SyncState;
  createHousehold: (name: string) => void;
  joinHousehold: (code: string, name: string) => Promise<void>;
  rename: (name: string) => void;
  /** Finds a saved show or movie, if it's on the list. */
  find: (item: { id: number; kind?: 'tv' | 'movie' }) => SavedShow | undefined;
  addShow: (show: Pick<SavedShow, 'id' | 'kind' | 'name' | 'posterPath'>, list?: ListName) => void;
  // These take a showKey().
  moveShow: (key: string, list: ListName) => void;
  patchShows: (patches: Record<string, Partial<SavedShow>>) => void;
  markSeen: (key: string) => void;
  setUpNext: (key: string, upNext: SavedShow['upNext']) => void;
  setWatchers: (key: string, memberIds: string[]) => void;
  removeMember: (memberId: string) => void;
  removeShow: (key: string) => void;
  setSeasonsWatched: (showId: number, seasons: number) => void;
  seasonsWatched: (showId: number, memberId: string) => number;
  syncNow: () => Promise<void>;
};

const StoreContext = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [saved, setSaved] = useState<Saved>({ household: null, meId: null });
  const [ready, setReady] = useState(false);
  const [syncState, setSyncState] = useState<SyncState>(hasSync ? 'syncing' : 'local');
  const latest = useRef(saved);
  useEffect(() => {
    latest.current = saved;
  }, [saved]);
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        const local = raw ? (JSON.parse(raw) as Saved) : null;
        if (local?.household) {
          setSaved(local);
          return;
        }
        // The phone forgot its saved copy: reopen the remembered list from the server.
        const backup = hasSync ? await recall() : null;
        if (!backup) return;
        const remote = await fetchHousehold(backup.code);
        if (remote?.members?.[backup.meId]) setSaved({ household: remote, meId: backup.meId });
      } catch {
        // Fall through to the welcome screen.
      } finally {
        setReady(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (!ready) return;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(saved)).catch(() => {});
    // Never cleared here: a launch that fails to reopen the list (say, offline) must not lose the backup.
    if (saved.household && saved.meId) remember({ code: saved.household.code, meId: saved.meId });
  }, [saved, ready]);

  const applyRemote = useCallback((remote: Household | null) => {
    if (!remote) return;
    setSaved((s) => (s.household ? { ...s, household: mergeHouseholds(s.household, remote) } : s));
  }, []);

  const syncNow = useCallback(async () => {
    const household = latest.current.household;
    if (!hasSync || !household) return;
    setSyncState('syncing');
    try {
      applyRemote(await pushHousehold(household));
      setSyncState('synced');
    } catch {
      setSyncState('offline');
    }
  }, [applyRemote]);

  // Every local change is pushed shortly after it happens.
  const update = useCallback(
    (fn: (h: Household, meId: string | null) => Household) => {
      setSaved((s) => (s.household ? { ...s, household: fn(s.household, s.meId) } : s));
      if (pushTimer.current) clearTimeout(pushTimer.current);
      pushTimer.current = setTimeout(syncNow, 800);
    },
    [syncNow],
  );

  // Pick up the other phone's changes while open and whenever the app comes back.
  useEffect(() => {
    if (!ready || !hasSync || !saved.household) return;
    syncNow();
    const interval = setInterval(syncNow, POLL_MS);
    const sub = AppState.addEventListener('change', (state) => state === 'active' && syncNow());
    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, [ready, saved.household?.code, syncNow]); // eslint-disable-line react-hooks/exhaustive-deps

  const createHousehold = useCallback(
    (name: string) => {
      const now = Date.now();
      const me: Member = { id: newId(), name: name.trim(), joinedAt: now, updatedAt: now };
      const household = emptyHousehold();
      household.members[me.id] = me;
      STARTER_SHOWS.forEach((show, i) => {
        household.shows[show.id] = {
          ...show,
          posterPath: null,
          list: 'watching',
          addedBy: me.id,
          addedAt: now + i,
          updatedAt: now + i,
        };
      });
      // The first push happens in the polling effect once this lands.
      setSaved({ household, meId: me.id });
    },
    [],
  );

  const joinHousehold = useCallback(async (code: string, name: string) => {
    if (!hasSync) throw new Error('Sharing is not set up in this copy of the app yet.');
    const remote = await fetchHousehold(code.trim().toUpperCase());
    if (!remote) throw new Error('No list uses that code. Check it and try again.');
    const now = Date.now();
    // Rejoining under the same name picks up where that person left off instead of adding a second copy.
    const existing = orderedMembers(remote).find((m) => m.name.toLowerCase() === name.trim().toLowerCase());
    const me: Member = existing ?? { id: newId(), name: name.trim(), joinedAt: now, updatedAt: now };
    const household = { ...remote, members: { ...remote.members, [me.id]: me } };
    setSaved({ household, meId: me.id });
    setSyncState('synced');
    applyRemoteAfterPush(household);

    async function applyRemoteAfterPush(h: Household) {
      try {
        const merged = await pushHousehold(h);
        setSaved((s) => (s.household ? { ...s, household: mergeHouseholds(s.household, merged) } : s));
      } catch {
        setSyncState('offline');
      }
    }
  }, []);

  const value = useMemo<Store>(() => {
    const household = saved.household;
    const me = (household && saved.meId && household.members[saved.meId]) || null;
    const shows = household
      ? Object.values(household.shows)
          .filter((s) => !s.removed)
          .sort((a, b) => b.addedAt - a.addedAt)
      : [];

    return {
      ready,
      household,
      me,
      members: household ? orderedMembers(household) : [],
      shows,
      syncState,
      createHousehold,
      joinHousehold,
      syncNow,
      rename: (name) =>
        update((h, meId) =>
          meId ? { ...h, members: { ...h.members, [meId]: { ...h.members[meId], name, updatedAt: Date.now() } } } : h,
        ),
      find: (item) => {
        const s = household?.shows[showKey(item)];
        return s && !s.removed ? s : undefined;
      },
      addShow: (show, list = 'watching') =>
        update((h, meId) => {
          const key = showKey(show);
          const existing = h.shows[key];
          const now = Date.now();
          return {
            ...h,
            shows: {
              ...h.shows,
              [key]: {
                ...show,
                list: existing && !existing.removed ? existing.list : list,
                addedBy: existing?.addedBy ?? meId ?? '',
                addedAt: existing && !existing.removed ? existing.addedAt : now,
                updatedAt: now,
                removed: false,
                waitingSince:
                  existing && !existing.removed ? existing.waitingSince : list === 'waiting' || list === 'want' ? localDate() : undefined,
                newEpisodes: existing && !existing.removed ? existing.newEpisodes : undefined,
                // A new show is for whoever added it; they can add the other person on its page.
                watchers: existing && !existing.removed ? existing.watchers : meId ? [meId] : undefined,
              },
            },
          };
        }),
      moveShow: (key, list) =>
        update((h) =>
          h.shows[key]
            ? {
                ...h,
                shows: {
                  ...h.shows,
                  [key]: {
                    ...h.shows[key],
                    list,
                    waitingSince: list === 'waiting' || list === 'want' ? localDate() : undefined,
                    newEpisodes: undefined,
                    updatedAt: Date.now(),
                  },
                },
              }
            : h,
        ),
      patchShows: (patches) =>
        update((h) => {
          const now = Date.now();
          const shows = { ...h.shows };
          for (const [key, patch] of Object.entries(patches)) {
            if (shows[key] && !shows[key].removed) shows[key] = { ...shows[key], ...patch, updatedAt: now };
          }
          return { ...h, shows };
        }),
      markSeen: (key) =>
        update((h) =>
          h.shows[key]?.newEpisodes
            ? { ...h, shows: { ...h.shows, [key]: { ...h.shows[key], newEpisodes: undefined, updatedAt: Date.now() } } }
            : h,
        ),
      setUpNext: (key, upNext) =>
        update((h) =>
          h.shows[key] ? { ...h, shows: { ...h.shows, [key]: { ...h.shows[key], upNext, updatedAt: Date.now() } } } : h,
        ),
      setWatchers: (key, memberIds) =>
        update((h) =>
          h.shows[key]
            ? { ...h, shows: { ...h.shows, [key]: { ...h.shows[key], watchers: memberIds, updatedAt: Date.now() } } }
            : h,
        ),
      removeMember: (memberId) =>
        update((h, meId) => {
          if (!h.members[memberId] || memberId === meId) return h;
          const now = Date.now();
          const shows = { ...h.shows };
          for (const [key, show] of Object.entries(shows)) {
            if (!show.watchers?.includes(memberId)) continue;
            const watchers = show.watchers.filter((w) => w !== memberId);
            // A show only that person watched now belongs to whoever removed them.
            shows[key] = { ...show, watchers: watchers.length ? watchers : meId ? [meId] : [], updatedAt: now };
          }
          // Keep their season progress where the remover has none (usually the same person who rejoined).
          const progress = { ...h.progress };
          for (const [key, value] of Object.entries(h.progress)) {
            const [showId, owner] = key.split(':');
            const mine = meId ? progressKey(Number(showId), meId) : null;
            if (owner === memberId && mine && !progress[mine]) progress[mine] = { ...value, updatedAt: now };
          }
          return {
            ...h,
            shows,
            progress,
            members: { ...h.members, [memberId]: { ...h.members[memberId], removed: true, updatedAt: now } },
          };
        }),
      removeShow: (key) =>
        update((h) =>
          h.shows[key]
            ? { ...h, shows: { ...h.shows, [key]: { ...h.shows[key], removed: true, updatedAt: Date.now() } } }
            : h,
        ),
      setSeasonsWatched: (showId, seasons) =>
        update((h, meId) =>
          meId
            ? {
                ...h,
                progress: {
                  ...h.progress,
                  [progressKey(showId, meId)]: { seasonsWatched: seasons, updatedAt: Date.now() },
                },
              }
            : h,
        ),
      seasonsWatched: (showId, memberId) => household?.progress[progressKey(showId, memberId)]?.seasonsWatched ?? 0,
    };
  }, [saved, ready, syncState, createHousehold, joinHousehold, syncNow, update]);

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error('useStore must be used inside StoreProvider');
  return store;
}
