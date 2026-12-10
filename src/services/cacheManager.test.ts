import 'fake-indexeddb/auto';
import { describe, it, expect, afterEach } from 'vitest';
import { deleteDB } from 'idb';
import { cacheArea, getCachedArea, getCachedAreaId, getCacheDb, closeCacheDb } from './cacheManager';
import type { Graph } from '../types/graph';
import type { AreaMeta } from '../types/area';

const graph = { nodes: [], edges: [] } as unknown as Graph;
const geo: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };
const meta = { name: 'Val Thorens - Orelle' } as unknown as AreaMeta;

afterEach(async () => {
  await closeCacheDb();
  await deleteDB('ski-route-planner');
});

describe('area cache', () => {
  it('saves and reads back the chosen area', async () => {
    await cacheArea('val-thorens', graph, geo, meta);
    expect(await getCachedAreaId()).toBe('val-thorens');
    expect((await getCachedArea('val-thorens'))?.meta).toEqual(meta);
  });

  it('keeps one area at a time', async () => {
    await cacheArea('cervinia', graph, geo, meta);
    await cacheArea('val-thorens', graph, geo, meta);
    expect(await getCachedAreaId()).toBe('val-thorens');
    expect(await getCachedArea('cervinia')).toBeUndefined();
  });

  it('still saves an area after the browser has closed the connection', async () => {
    await cacheArea('cervinia', graph, geo, meta);
    // The browser closes the connection under the app (the "connection is closing" error)
    (await getCacheDb()).close();
    await cacheArea('val-thorens', graph, geo, meta);
    expect(await getCachedAreaId()).toBe('val-thorens');
  });

  it('reads after the browser has closed the connection', async () => {
    await cacheArea('val-thorens', graph, geo, meta);
    (await getCacheDb()).close();
    expect((await getCachedArea('val-thorens'))?.meta).toEqual(meta);
  });
});

describe('area cache, failed save', () => {
  it('keeps the old area if the new one cannot be saved', async () => {
    await cacheArea('cervinia', graph, geo, meta);
    // Something the browser cannot store (as a failing save would be)
    const bad = { ...meta, broken: () => {} } as unknown as AreaMeta;
    await expect(cacheArea('val-thorens', graph, geo, bad)).rejects.toThrow();
    expect(await getCachedAreaId()).toBe('cervinia');
  });
});
