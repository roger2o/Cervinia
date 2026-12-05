import { describe, it, expect, vi, afterEach } from 'vitest';
import { fetchArea, searchSkiAreas } from './skiDataLoader';

afterEach(() => vi.unstubAllGlobals());

const bbox = { south: 45.93, west: 7.62, north: 45.95, east: 7.65 };
const file = {
  v: 1,
  pistes: [
    [101, 'Ventina', '7', 'intermediate', [[45.94, 7.63], [45.935, 7.64]]],
    [101, '', '', 'easy', [[45.93, 7.62], [45.931, 7.621]]], // same OSM way twice
    [102, 'Too short', '', 'easy', [[45.94, 7.63]]],
    [103, 'Corrupt', '', 'easy', null],
  ],
  lifts: [[201, 'Plateau Rosa', 'PR', 'cable_car', [[45.93, 7.62], [45.95, 7.65]]]],
};
const respond = (body: string, status = 200) => vi.fn(async (_url: string) => new Response(body, { status }));

describe('fetchArea', () => {
  it('loads the area file from our own site and converts it for the graph builder', async () => {
    const fetchMock = respond(JSON.stringify(file));
    vi.stubGlobal('fetch', fetchMock);
    const data = await fetchArea('zermatt-breuil-cervinia-ef3d1886', bbox);

    expect(fetchMock.mock.calls[0][0]).toBe('/data/areas/zermatt-breuil-cervinia-ef3d1886.json');
    expect(data.pistes.map((p) => p.id)).toEqual(['piste_101', 'piste_101_2']);
    expect(data.pistes[0]).toMatchObject({
      name: 'Ventina',
      difficulty: 'intermediate',
      nodes: [{ lat: 45.94, lon: 7.63 }, { lat: 45.935, lon: 7.64 }],
      tags: { name: 'Ventina', ref: '7', 'piste:difficulty': 'intermediate' },
    });
    expect(data.lifts[0]).toMatchObject({ id: 'lift_201', liftType: 'cable_car', name: 'Plateau Rosa', tags: { ref: 'PR' } });
  });

  it('says no data is available when the file is missing (the site answers with the app page)', async () => {
    vi.stubGlobal('fetch', respond('<!doctype html><html></html>'));
    await expect(fetchArea('nowhere', bbox)).rejects.toThrow('No ski data is available for this area.');
  });

  it('asks the user to check their connection when the download fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(fetchArea('x', bbox)).rejects.toThrow(/Check your connection/);
  });

  it('reports a server error with its code', async () => {
    vi.stubGlobal('fetch', respond('', 503));
    await expect(fetchArea('x', bbox)).rejects.toThrow("Couldn't download this ski area (error 503). Try again later.");
  });
});

describe('searchSkiAreas', () => {
  it('returns matching areas with their unique ids', async () => {
    const index = [
      { id: 'zermatt-breuil-cervinia-ef3d1886', name: 'Zermatt - Breuil-Cervinia', bbox, center: [45.96, 7.72] },
      { id: 'verbier-1234abcd', name: 'Verbier', bbox, center: [46.1, 7.2] },
    ];
    vi.stubGlobal('fetch', respond(JSON.stringify(index)));
    const results = await searchSkiAreas('cervinia');
    expect(results.map((r) => r.id)).toEqual(['zermatt-breuil-cervinia-ef3d1886']);
  });
});
