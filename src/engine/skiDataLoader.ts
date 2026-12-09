/**
 * Load a ski area's pistes and lifts, and search the list of ski areas.
 *
 * The data is prepared once a month from OpenSkiMap's worldwide export by
 * data-pipeline/build_area_files.py and served as plain files from our own
 * site (public/data/areas/<id>.json). The app used to ask public OpenStreetMap
 * servers directly, but those stopped serving browsers reliably in late 2026.
 */

export interface BBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface RawNode {
  lat: number;
  lon: number;
}

export interface RawPiste {
  id: string;
  osmId: number;
  type: 'piste';
  name: string;
  difficulty: string;
  nodes: RawNode[];
  tags: Record<string, string>;
}

export interface RawLift {
  id: string;
  osmId: number;
  type: 'lift';
  liftType: string;
  name: string;
  nodes: RawNode[];
  tags: Record<string, string>;
}

export interface RawData {
  area: string;
  bbox: BBox;
  fetchedAt: string;
  pistes: RawPiste[];
  lifts: RawLift[];
}

export interface FetchProgress {
  stage: 'searching' | 'pistes' | 'lifts' | 'done';
  message: string;
}

/** One piste or lift in an area file: [OSM id, name, ref, difficulty or lift type, [[lat, lon], ...]] */
type FileFeature = [number, string, string, string, [number, number][]];

interface AreaFile {
  v: number;
  pistes: FileFeature[];
  lifts: FileFeature[];
}

const AREA_DATA_URL = '/data/areas';

function isAreaFile(x: unknown): x is AreaFile {
  const f = x as AreaFile;
  return !!f && f.v === 1 && Array.isArray(f.pistes) && Array.isArray(f.lifts);
}

/** Ids must be unique; one OpenStreetMap way can appear in two features, and a few have no OSM id. */
function uniqueId(prefix: string, osmId: number, used: Set<string>): string {
  const base = `${prefix}_${osmId}`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
  used.add(id);
  return id;
}

/** Skip anything malformed rather than fail the whole area */
const isUsable = (f: unknown): f is FileFeature =>
  Array.isArray(f) && f.length === 5 && Array.isArray(f[4]) && f[4].length >= 2 &&
  f[4].every((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));

const toNodes = (pts: [number, number][]): RawNode[] => pts.map(([lat, lon]) => ({ lat, lon }));

export async function fetchArea(
  areaId: string,
  bbox: BBox,
  onProgress?: (p: FetchProgress) => void,
): Promise<RawData> {
  onProgress?.({ stage: 'pistes', message: 'Downloading pistes and lifts...' });

  let res: Response;
  try {
    res = await fetch(`${AREA_DATA_URL}/${encodeURIComponent(areaId)}.json`, { signal: AbortSignal.timeout(30000) });
  } catch {
    throw new Error("Couldn't download this ski area. Check your connection and try again.");
  }
  // A missing file comes back as the app's own page (status 200), so check the content too
  let file: unknown = null;
  if (res.ok) {
    try {
      file = await res.json();
    } catch {
      file = null;
    }
  }
  if (!isAreaFile(file)) {
    throw new Error(
      res.ok || res.status === 404
        ? 'No ski data is available for this area.'
        : `Couldn't download this ski area (error ${res.status}). Try again later.`,
    );
  }

  const used = new Set<string>();
  const pistes: RawPiste[] = file.pistes
    .filter(isUsable)
    .map(([osmId, name, ref, difficulty, pts]) => ({
      id: uniqueId('piste', osmId, used),
      osmId,
      type: 'piste' as const,
      name,
      difficulty,
      nodes: toNodes(pts),
      tags: { ...(name && { name }), ...(ref && { ref }), 'piste:difficulty': difficulty },
    }));
  const lifts: RawLift[] = file.lifts
    .filter(isUsable)
    .map(([osmId, name, ref, liftType, pts]) => ({
      id: uniqueId('lift', osmId, used),
      osmId,
      type: 'lift' as const,
      liftType,
      name,
      nodes: toNodes(pts),
      tags: { ...(name && { name }), ...(ref && { ref }), aerialway: liftType },
    }));

  onProgress?.({ stage: 'lifts', message: `Found ${pistes.length} pistes and ${lifts.length} lifts` });

  return { area: areaId, bbox, fetchedAt: new Date().toISOString(), pistes, lifts };
}

/** Search for ski areas matching a name query. Returns candidate areas with bbox. */
export interface SkiAreaResult {
  id: string;
  name: string;
  bbox: BBox;
  center: [number, number];
}

let skiAreaIndex: SkiAreaResult[] | null = null;

async function loadSkiAreaIndex(): Promise<SkiAreaResult[]> {
  if (skiAreaIndex) return skiAreaIndex;
  const res = await fetch('/data/ski-areas.json');
  if (!res.ok) throw new Error('Failed to load ski area index');
  skiAreaIndex = await res.json();
  return skiAreaIndex!;
}

/** Look up one ski area in the index by its id, e.g. from a shared route link. */
export async function findSkiArea(areaId: string): Promise<SkiAreaResult | null> {
  const index = await loadSkiAreaIndex();
  return index.find((a) => a.id === areaId) ?? null;
}

export async function searchSkiAreas(
  query: string,
  onProgress?: (p: FetchProgress) => void,
): Promise<SkiAreaResult[]> {
  onProgress?.({ stage: 'searching', message: `Searching for "${query}"...` });

  const index = await loadSkiAreaIndex();
  const lower = query.toLowerCase();

  const matches = index.filter((a) => a.name.toLowerCase().includes(lower)).slice(0, 20);

  onProgress?.({ stage: 'done', message: `Found ${matches.length} ski areas` });
  return matches;
}
