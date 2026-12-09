import { fetchArea, type SkiAreaResult } from './skiDataLoader';
import { buildGraph } from './graphBuilder';
import { cacheArea } from '../services/cacheManager';
import type { Graph } from '../types/graph';
import type { AreaMeta } from '../types/area';

export interface DownloadedArea {
  graph: Graph;
  geo: GeoJSON.FeatureCollection;
  meta: AreaMeta;
}

/**
 * Download a ski area's file, build its routing graph and keep it for offline use.
 * Used by the area search and by shared route links. Throws with a message fit
 * to show the skier when the area can't be used.
 */
export async function downloadArea(
  area: SkiAreaResult,
  onProgress?: (stage: 'fetching' | 'building' | 'caching', message: string) => void,
  isStale?: () => boolean,
): Promise<DownloadedArea> {
  onProgress?.('fetching', 'Fetching pistes and lifts...');
  const rawData = await fetchArea(area.id, area.bbox, (p) => onProgress?.('fetching', p.message));

  if (rawData.pistes.length === 0 && rawData.lifts.length === 0) {
    throw new Error('No ski data found in this area');
  }

  onProgress?.('building', 'Building routing graph...');
  const result = await buildGraph(rawData, area.name, [], 300, (p) => onProgress?.('building', p.message));

  // Some areas have only a lift or two and no pistes, so there is nothing to plan routes on
  if (result.graph.edges.length === 0) {
    throw new Error('This area has no mapped pistes to plan routes on.');
  }

  // The phone keeps one area at a time, so a download the skier has moved on from
  // must not replace the area they chose since.
  if (isStale?.()) return result;
  onProgress?.('caching', 'Caching for offline use...');
  await cacheArea(area.id, result.graph, result.geo, result.meta);
  return result;
}
