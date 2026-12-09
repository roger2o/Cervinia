import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

const getCachedArea = vi.fn();
const findSkiArea = vi.fn();
const downloadArea = vi.fn();
vi.mock('../services/cacheManager', () => ({ getCachedArea: (id: string) => getCachedArea(id) }));
vi.mock('../engine/skiDataLoader', () => ({ findSkiArea: (id: string) => findSkiArea(id) }));
vi.mock('../engine/areaDownload', () => ({
  downloadArea: (...args: unknown[]) => downloadArea(...args),
}));

import { useGraph } from './useGraph';

const area = { id: 'a1', name: 'Test Area', bbox: { south: 0, west: 0, north: 1, east: 1 }, center: [0.5, 0.5] };
const data = {
  graph: { nodes: [], edges: [] },
  geo: { type: 'FeatureCollection', features: [] },
  meta: { id: 'a1', name: 'Test Area' },
};

describe('useGraph', () => {
  beforeEach(() => {
    getCachedArea.mockReset();
    findSkiArea.mockReset();
    downloadArea.mockReset();
  });

  it('uses the area kept on the phone without downloading', async () => {
    getCachedArea.mockResolvedValue(data);
    const { result } = renderHook(() => useGraph('a1'));
    await waitFor(() => expect(result.current.meta).toEqual(data.meta));
    expect(downloadArea).not.toHaveBeenCalled();
  });

  it('downloads an area that is not on the phone yet, as a shared link needs', async () => {
    getCachedArea.mockResolvedValue(undefined);
    findSkiArea.mockResolvedValue(area);
    downloadArea.mockResolvedValue(data);
    const { result } = renderHook(() => useGraph('a1'));
    await waitFor(() => expect(result.current.meta).toEqual(data.meta));
    expect(downloadArea).toHaveBeenCalledWith(area, expect.any(Function), expect.any(Function));
    expect(result.current.error).toBeNull();
  });

  it('marks the download stale when the skier switches area before it finishes', async () => {
    getCachedArea.mockResolvedValue(undefined);
    findSkiArea.mockResolvedValue(area);
    let finish!: (v: unknown) => void;
    downloadArea.mockReturnValue(new Promise((r) => { finish = r; }));
    const { rerender } = renderHook(({ id }) => useGraph(id), { initialProps: { id: 'a1' as string | null } });
    await waitFor(() => expect(downloadArea).toHaveBeenCalled());
    const isStale = downloadArea.mock.calls[0][2] as () => boolean;
    expect(isStale()).toBe(false);
    rerender({ id: null });
    expect(isStale()).toBe(true);
    finish(data);
  });

  it('still explains what to do when the area is unknown', async () => {
    getCachedArea.mockResolvedValue(undefined);
    findSkiArea.mockResolvedValue(null);
    const { result } = renderHook(() => useGraph('nope'));
    await waitFor(() => expect(result.current.error).toMatch(/No data for this area/));
  });

  it('says to check the connection when the list of ski areas cannot be reached', async () => {
    getCachedArea.mockResolvedValue(undefined);
    findSkiArea.mockRejectedValue(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useGraph('a1'));
    await waitFor(() => expect(result.current.error).toMatch(/Check your connection/));
  });

  it('shows the download error when there is no connection', async () => {
    getCachedArea.mockResolvedValue(undefined);
    findSkiArea.mockResolvedValue(area);
    downloadArea.mockRejectedValue(new Error("Couldn't download this ski area. Check your connection and try again."));
    const { result } = renderHook(() => useGraph('a1'));
    await waitFor(() => expect(result.current.error).toMatch(/Check your connection/));
  });
});
