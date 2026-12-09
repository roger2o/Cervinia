import { useState, useEffect } from 'react';
import type { AdjacencyList, Graph } from '../types/graph';
import type { AreaMeta } from '../types/area';
import { buildAdjacencyList } from '../engine/graphLoader';
import { getCachedArea } from '../services/cacheManager';
import { findSkiArea } from '../engine/skiDataLoader';
import { downloadArea } from '../engine/areaDownload';

interface GraphState {
  graph: Graph | null;
  adjacency: AdjacencyList | null;
  geo: GeoJSON.FeatureCollection | null;
  meta: AreaMeta | null;
  loading: boolean;
  /** What the download is doing, when the area is fetched rather than read from the phone. */
  progress: string | null;
  error: string | null;
}

const EMPTY_STATE: GraphState = {
  graph: null,
  adjacency: null,
  geo: null,
  meta: null,
  loading: false,
  progress: null,
  error: null,
};

export function useGraph(areaId: string | null): GraphState {
  const [state, setState] = useState<GraphState>(EMPTY_STATE);

  useEffect(() => {
    if (!areaId) {
      setState(EMPTY_STATE);
      return;
    }

    let cancelled = false;

    async function load() {
      setState((s) => ({ ...s, loading: true, progress: null, error: null }));

      try {
        let cached = await getCachedArea(areaId!);
        // Not on this phone yet (e.g. a route link someone shared): download it, as the area search would
        if (!cached && !cancelled) {
          let area;
          try {
            area = await findSkiArea(areaId!);
          } catch {
            throw new Error("Couldn't download this ski area. Check your connection and try again.");
          }
          if (area && !cancelled) {
            cached = await downloadArea(
              area,
              (_stage, message) => { if (!cancelled) setState((s) => ({ ...s, progress: message })); },
              () => cancelled,
            );
          }
        }
        if (cached && !cancelled) {
          const adj = buildAdjacencyList(cached.graph);
          setState({
            graph: cached.graph,
            adjacency: adj,
            geo: cached.geo,
            meta: cached.meta,
            loading: false,
            progress: null,
            error: null,
          });
          return;
        }

        if (!cancelled) {
          setState((s) => ({
            ...s,
            loading: false,
            progress: null,
            error: 'No data for this area. Search and select a ski area to load it.',
          }));
        }
      } catch (err) {
        if (!cancelled) {
          setState((s) => ({
            ...s,
            loading: false,
            progress: null,
            error: err instanceof Error ? err.message : 'Unknown error',
          }));
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [areaId]);

  return state;
}
