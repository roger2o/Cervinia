#!/usr/bin/env python3
"""
Build one ski-data file per ski area from OpenSkiMap's worldwide export.

The app used to ask public OpenStreetMap (Overpass) servers for each area's
pistes and lifts at the moment the user switched area. Those servers became
unreliable for browsers in late 2026, so the data is now prepared here, once a
month, and served as plain files from our own site.

For each area in data-pipeline/ski-areas-source.json this writes
public/data/areas/<id>.json holding every downhill piste and lift that touches
the area's bounding box (the same rule Overpass used), and adds the unique
<id> to the app's index, public/data/ski-areas.json. Areas with no pistes or
lifts at all are left out of that index, since selecting them could only fail;
they stay in the master list, so they reappear once someone maps them.

Data: OpenSkiMap.org, built from OpenStreetMap (ODbL). Attribution is shown on
the map.

Usage:
    python3 data-pipeline/build_area_files.py              # download, then build
    python3 data-pipeline/build_area_files.py --input DIR  # use runs/lifts .geojson already in DIR

Standard library only, streams the input line by line (the runs file is about
850 MB) so it runs in modest memory.
"""

import argparse
import hashlib
import json
import math
import re
import shutil
import sys
import tempfile
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE_INDEX = Path(__file__).resolve().parent / "ski-areas-source.json"  # master list, never rewritten
INDEX_PATH = ROOT / "public" / "data" / "ski-areas.json"                 # what the app searches
OUT_DIR = ROOT / "public" / "data" / "areas"
BUILD_RECORD = Path(__file__).resolve().parent / "last_build.json"
SOURCE_URL = "https://tiles.openskimap.org/geojson/{name}.geojson"
USER_AGENT = "SkiRoutePlanner-data-build/1.0 (monthly; +https://tdai-ski-planner.netlify.app)"

# Things that exist and can be used. 'abandoned', 'disused', 'proposed',
# 'planned' and 'construction' are left out: they are not skiable today.
USABLE_STATUS = {"operating", None}
GRID_DEG = 0.1  # spatial index cell size
COORD_DP = 6    # ~0.1 m, as precise as OpenStreetMap itself in practice

# Sanity floor: a full worldwide export has ~110k downhill runs and ~31k lifts
# (Dec 2026). A much smaller download means a broken export; refuse to publish it.
MIN_RUNS, MIN_LIFTS = 50_000, 15_000
# Refuse to publish if more than this share of areas lost all their data since last month
MAX_AREA_DROP = 0.05
# Well-mapped areas that must keep most of their pistes (Matterhorn had 364 in Dec 2026)
REFERENCE_AREAS = {"zermatt-breuil-cervinia-ef3d1886": 300}


def slug(name: str) -> str:
    return re.sub(r"(^-|-$)", "", re.sub(r"[^a-z0-9]+", "-", name.lower()))


def area_id(area: dict) -> str:
    """Stable, unique id: readable name part plus a short hash of name and box."""
    b = area["bbox"]
    key = f"{area['name']}|{b['south']},{b['west']},{b['north']},{b['east']}"
    h = hashlib.sha1(key.encode()).hexdigest()[:8]
    s = slug(area["name"])[:40].strip("-")
    return f"{s}-{h}" if s else h


def download(dest: Path) -> None:
    for name in ("runs", "lifts"):
        url = SOURCE_URL.format(name=name)
        print(f"Downloading {url} ...", flush=True)
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        with urllib.request.urlopen(req, timeout=600) as res, open(dest / f"{name}.geojson", "wb") as out:
            shutil.copyfileobj(res, out, 1 << 20)


def iter_features(path: Path):
    """The export has one feature per line; parse a line at a time."""
    with open(path, encoding="utf-8") as f:
        for line in f:
            line = line.strip().rstrip(",")
            if line.startswith('{"type":"Feature"'):
                yield json.loads(line)


def line_parts(geom: dict) -> list[list]:
    """Each line of the feature as [[lat, lon], ...]. Lines as-is; area pistes
    (polygons) by their outline, as Overpass gave them; multi-part features split."""
    t, c = geom["type"], geom["coordinates"]
    if t == "LineString":
        parts = [c]
    elif t == "Polygon":
        parts = [c[0]]
    elif t == "MultiLineString":
        parts = c
    elif t == "MultiPolygon":
        parts = [poly[0] for poly in c]
    else:
        parts = []
    out = []
    for part in parts:
        pts = [[round(p[1], COORD_DP), round(p[0], COORD_DP)] for p in part]
        if len(pts) >= 2:
            out.append(pts)
    return out


def osm_id(props: dict) -> int:
    for s in props.get("sources") or []:
        if s.get("type") == "openstreetmap" and str(s.get("id", "")).startswith("way/"):
            return int(s["id"].split("/")[1])
    return 0


def load_features(src: Path):
    pistes, lifts = [], []
    for f in iter_features(src / "runs.geojson"):
        p = f["properties"]
        if "downhill" not in (p.get("uses") or []) or p.get("status") not in USABLE_STATUS:
            continue
        for pts in line_parts(f["geometry"]):
            pistes.append([osm_id(p), p.get("name") or "", p.get("ref") or "", p.get("difficulty") or "unknown", pts])
    for f in iter_features(src / "lifts.geojson"):
        p = f["properties"]
        if p.get("status") not in USABLE_STATUS:
            continue
        for pts in line_parts(f["geometry"]):
            lifts.append([osm_id(p), p.get("name") or "", p.get("ref") or "", p.get("liftType") or "", pts])
    return pistes, lifts


def bbox_of(pts):
    lats = [p[0] for p in pts]
    lons = [p[1] for p in pts]
    return min(lats), min(lons), max(lats), max(lons)


def build_grid(features):
    grid: dict[tuple[int, int], list[int]] = {}
    boxes = []
    for i, f in enumerate(features):
        s, w, n, e = bbox_of(f[4])
        boxes.append((s, w, n, e))
        for gy in range(math.floor(s / GRID_DEG), math.floor(n / GRID_DEG) + 1):
            for gx in range(math.floor(w / GRID_DEG), math.floor(e / GRID_DEG) + 1):
                grid.setdefault((gy, gx), []).append(i)
    return grid, boxes


def segment_hits_box(a, b, s, w, n, e) -> bool:
    """Does the segment a-b ([lat, lon]) cross the box? (Liang-Barsky clip)"""
    t0, t1 = 0.0, 1.0
    dy, dx = b[0] - a[0], b[1] - a[1]
    for p, q in ((-dx, a[1] - w), (dx, e - a[1]), (-dy, a[0] - s), (dy, n - a[0])):
        if p == 0:
            if q < 0:
                return False
        else:
            t = q / p
            if p < 0:
                t0 = max(t0, t)
            else:
                t1 = min(t1, t)
            if t0 > t1:
                return False
    return True


def touches(pts, s, w, n, e) -> bool:
    """Overpass's rule: a way is in the box if any node is inside or any segment crosses it."""
    if any(s <= p[0] <= n and w <= p[1] <= e for p in pts):
        return True
    return any(segment_hits_box(pts[i], pts[i + 1], s, w, n, e) for i in range(len(pts) - 1))


def select(features, grid, boxes, bb):
    s, w, n, e = bb["south"], bb["west"], bb["north"], bb["east"]
    seen, out = set(), []
    for gy in range(math.floor(s / GRID_DEG), math.floor(n / GRID_DEG) + 1):
        for gx in range(math.floor(w / GRID_DEG), math.floor(e / GRID_DEG) + 1):
            for i in grid.get((gy, gx), ()):
                if i in seen:
                    continue
                seen.add(i)
                fs, fw, fn, fe = boxes[i]
                if fs > n or fn < s or fw > e or fe < w:
                    continue
                if touches(features[i][4], s, w, n, e):
                    out.append(features[i])
    out.sort(key=lambda f: (f[0], f[1], f[4][0], len(f[4])))  # fixed order: unchanged areas give identical files
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--input", type=Path, help="folder holding runs.geojson and lifts.geojson (skips download)")
    args = ap.parse_args()

    tmp = None
    src = args.input
    if src is None:
        tmp = tempfile.TemporaryDirectory()
        src = Path(tmp.name)
        download(src)

    print("Reading pistes and lifts ...", flush=True)
    pistes, lifts = load_features(src)
    print(f"  {len(pistes)} downhill pistes, {len(lifts)} lifts in use worldwide")
    if len(pistes) < MIN_RUNS or len(lifts) < MIN_LIFTS:
        sys.exit(f"Export looks incomplete (expected at least {MIN_RUNS} pistes and {MIN_LIFTS} lifts); nothing written.")

    p_grid, p_boxes = build_grid(pistes)
    l_grid, l_boxes = build_grid(lifts)

    index = json.loads(SOURCE_INDEX.read_text(encoding="utf-8"))
    built = datetime.now(timezone.utc).date().isoformat()

    # Write to a fresh folder, then swap in, so a failed run never leaves a half-built set
    staging = OUT_DIR.with_name("areas.new")
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)

    kept, dropped, ids = [], [], set()
    for area in index:
        aid = area_id(area)
        if aid in ids:  # same name and same box listed twice: keep one
            continue
        a_pistes = select(pistes, p_grid, p_boxes, area["bbox"])
        a_lifts = select(lifts, l_grid, l_boxes, area["bbox"])
        if not a_pistes and not a_lifts:
            dropped.append(area["name"])
            continue
        ids.add(aid)
        # No build date in the area file: an unchanged area must give a byte-identical
        # file, so the monthly commit only carries areas that really changed
        data = {"v": 1, "pistes": a_pistes, "lifts": a_lifts}
        (staging / f"{aid}.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        kept.append({"id": aid, "name": area["name"], "bbox": area["bbox"], "center": area["center"]})

    # Build record stays out of the public folder (it is not an area). Piste and lift
    # counts are worldwide; summed over area files they are higher, as areas overlap.
    BUILD_RECORD.write_text(json.dumps({
        "built": built,
        "source": "OpenSkiMap.org (OpenStreetMap contributors, ODbL)",
        "areas": len(kept),
        "pistes": len(pistes),
        "lifts": len(lifts),
    }, indent=2) + "\n", encoding="utf-8")

    # Guard against an export that is complete worldwide but broken in places:
    # refuse to publish if many areas lost all their data, or a reference area shrank.
    if INDEX_PATH.exists():
        previous = json.loads(INDEX_PATH.read_text(encoding="utf-8"))
        if len(kept) < len(previous) * (1 - MAX_AREA_DROP):
            shutil.rmtree(staging)
            sys.exit(f"Only {len(kept)} areas have data, down from {len(previous)}; nothing written.")
    for ref_id, min_pistes in REFERENCE_AREAS.items():
        ref = staging / f"{ref_id}.json"
        n = len(json.loads(ref.read_text(encoding="utf-8"))["pistes"]) if ref.exists() else 0
        if n < min_pistes:
            shutil.rmtree(staging)
            sys.exit(f"Reference area {ref_id} has {n} pistes, expected at least {min_pistes}; nothing written.")

    INDEX_PATH.write_text(json.dumps(kept, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    if OUT_DIR.exists():
        shutil.rmtree(OUT_DIR)
    staging.rename(OUT_DIR)

    total = sum(f.stat().st_size for f in OUT_DIR.iterdir())
    print(f"Wrote {len(kept)} area files ({total / 1e6:.1f} MB) to {OUT_DIR.relative_to(ROOT)}")
    print(f"Dropped {len(dropped)} areas with no pistes or lifts" + (f", e.g. {', '.join(dropped[:5])}" if dropped else ""))
    if tmp:
        tmp.cleanup()


if __name__ == "__main__":
    main()
