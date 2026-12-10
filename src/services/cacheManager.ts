import { openDB, type IDBPDatabase } from 'idb';
import type { Graph } from '../types/graph';
import type { AreaMeta } from '../types/area';
import type { HistoryEntry } from '../types/history';
import type { StatusData } from '../types/status';

const DB_NAME = 'ski-route-planner';
const DB_VERSION = 2;

interface SkiRouteDB {
  areas: {
    key: string;
    value: {
      id: string;
      graph: Graph;
      geo: GeoJSON.FeatureCollection;
      meta: AreaMeta;
      cachedAt: string;
    };
  };
  settings: {
    key: string;
    value: unknown;
  };
  history: {
    key: string;
    value: HistoryEntry;
  };
  status: {
    key: string;
    value: StatusData;
  };
}

let dbPromise: Promise<IDBPDatabase<SkiRouteDB>> | null = null;

function getDb(): Promise<IDBPDatabase<SkiRouteDB>> {
  if (!dbPromise) {
    const p: Promise<IDBPDatabase<SkiRouteDB>> = openDB<SkiRouteDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('areas')) {
          db.createObjectStore('areas', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings');
        }
        if (!db.objectStoreNames.contains('history')) {
          db.createObjectStore('history', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('status')) {
          db.createObjectStore('status', { keyPath: 'areaId' });
        }
      },
      // A later upgrade (a newer copy of the app) must never be stuck behind this connection.
      blocking() {
        if (dbPromise === p) dbPromise = null;
        void p.then((db) => db.close()).catch(() => {});
      },
      // The browser closed the connection itself (storage error, storage cleared, low space):
      // forget it so the next call opens a fresh one instead of failing until the app restarts.
      terminated() {
        if (dbPromise === p) dbPromise = null;
      },
    });
    dbPromise = p;
    p.catch(() => { if (dbPromise === p) dbPromise = null; }); // allow a retry later
  }
  return dbPromise;
}

function isClosedConnectionError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'InvalidStateError';
}

/**
 * Run a storage operation; if the connection turns out to be closed or closing,
 * drop it and try once more on a fresh connection.
 */
async function withDb<T>(op: (db: IDBPDatabase<SkiRouteDB>) => Promise<T>): Promise<T> {
  const p = getDb();
  try {
    return await op(await p);
  } catch (e) {
    if (!isClosedConnectionError(e)) throw e;
    if (dbPromise === p) dbPromise = null;
    void p.then((db) => db.close()).catch(() => {});
    return op(await getDb());
  }
}

/** The shared connection (exported for tests). */
export { getDb as getCacheDb };

/** Close the cached connection (used by tests). */
export async function closeCacheDb(): Promise<void> {
  if (dbPromise) {
    const p = dbPromise;
    dbPromise = null;
    try { (await p).close(); } catch { /* ignore */ }
  }
}

export async function cacheArea(
  areaId: string,
  graph: Graph,
  geo: GeoJSON.FeatureCollection,
  meta: AreaMeta,
): Promise<void> {
  // One-area-at-a-time: clear previous areas
  await withDb(async (db) => {
    const tx = db.transaction('areas', 'readwrite');
    const requests: Promise<unknown>[] = [];
    try {
      requests.push(tx.store.clear());
      requests.push(tx.store.put({
        id: areaId,
        graph,
        geo,
        meta,
        cachedAt: new Date().toISOString(),
      }));
      await Promise.all([...requests, tx.done]);
    } catch (e) {
      // A failed save must not leave the old area cleared: undo the whole transaction.
      for (const r of requests) r.catch(() => {});
      tx.done.catch(() => {});
      try { tx.abort(); } catch { /* already finished or aborted */ }
      throw e;
    }
  });
}

export async function getCachedArea(areaId: string) {
  return withDb((db) => db.get('areas', areaId));
}

export async function getCachedAreaId(): Promise<string | null> {
  const keys = await withDb((db) => db.getAllKeys('areas'));
  return keys.length > 0 ? String(keys[0]) : null;
}

export async function clearCache(): Promise<void> {
  await withDb(async (db) => {
    const tx = db.transaction('areas', 'readwrite');
    await Promise.all([tx.store.clear(), tx.done]);
  });
}

// History functions
export async function getHistory(): Promise<HistoryEntry[]> {
  const entries = await withDb((db) => db.getAll('history'));
  return entries.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

export async function deleteHistoryEntry(id: string): Promise<void> {
  await withDb((db) => db.delete('history', id));
}

// Status functions
export async function cacheStatus(status: StatusData): Promise<void> {
  await withDb((db) => db.put('status', status));
}

export async function getCachedStatus(areaId: string): Promise<StatusData | undefined> {
  return withDb((db) => db.get('status', areaId));
}
