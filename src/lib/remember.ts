// A small backup of "which list, and which person", kept outside the main saved copy.
// Some iPhones forget a home-screen web app's saved data between launches; when that
// happens the app uses this backup to reopen the same list instead of asking for the code.

import { Platform } from 'react-native';

export type Remembered = { code: string; meId: string };

const COOKIE = 'couchqueue_me';
const DB = 'couchqueue';
const STORE = 'kv';
const KEY = 'me';
const TEN_YEARS = 60 * 60 * 24 * 365 * 10;

const isWeb = Platform.OS === 'web' && typeof document !== 'undefined';

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function parse(raw: unknown): Remembered | null {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return v && typeof v.code === 'string' && typeof v.meId === 'string' ? { code: v.code, meId: v.meId } : null;
  } catch {
    return null;
  }
}

export async function remember(me: Remembered | null) {
  if (!isWeb) return;
  const value = me ? JSON.stringify(me) : '';
  try {
    document.cookie = me
      ? `${COOKIE}=${encodeURIComponent(value)}; max-age=${TEN_YEARS}; path=/; samesite=lax; secure`
      : `${COOKIE}=; max-age=0; path=/`;
  } catch {}
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE, 'readwrite');
    if (me) tx.objectStore(STORE).put(value, KEY);
    else tx.objectStore(STORE).delete(KEY);
    await new Promise((r) => ((tx.oncomplete = r), (tx.onerror = r), (tx.onabort = r)));
  } catch {}
  db.close();
}

export async function recall(): Promise<Remembered | null> {
  if (!isWeb) return null;
  try {
    const match = document.cookie.split('; ').find((c) => c.startsWith(`${COOKIE}=`));
    const fromCookie = match && parse(decodeURIComponent(match.slice(COOKIE.length + 1)));
    if (fromCookie) return fromCookie;
  } catch {}
  const db = await openDb();
  if (!db) return null;
  try {
    const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
    const raw = await new Promise((r) => ((req.onsuccess = () => r(req.result)), (req.onerror = () => r(null))));
    return parse(raw);
  } catch {
    return null;
  } finally {
    db.close();
  }
}
