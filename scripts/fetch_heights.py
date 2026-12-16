"""Give every building in the town files a number of floors.

Kutch is low-rise: mostly ground floor and G+1, some G+2, and few buildings of G+3 or more.
Two things are combined here.

1. A satellite estimate. 3D-GloBFP (Che et al. 2024, Earth Syst. Sci. Data 16, 5357-5374;
   CC BY 4.0) estimates a height for every building footprint in the world (as of 2020). It
   is free, with no account, and comes in tiles of 1.25 degrees; six tiles cover Kutch. Each
   Overture building takes the area-weighted height of the 3D-GloBFP footprints whose
   centres lie inside it, or else the nearest one within 6 m. About 92% of buildings match.

2. A rule for Kutch (kutch_floors below). Kutch is in seismic Zone V, the highest
   earthquake risk zone in India (the "red zone"), and building heights have been kept low
   since the 2001 earthquake. The satellite estimate is good at telling G from G+1 from
   G+2, but its tall values are mostly noise: it puts 3% of 30 m² village rooms and 13% of
   the tents at Dhordo at G+3 or more. So a tall estimate is believed only for a mid-size
   plot in a larger town, only when it is clearly tall, and only for the tallest few per
   town (QUOTA: 0.5% of buildings in the big towns, 0.15% in small towns, none in villages).
   Very large footprints are godowns, factory sheds and port warehouses: one or two storeys.

Buildings that already have a height (from OpenStreetMap), and the landmark buildings set by
fetch_buildings.py, keep theirs.

Run after fetch_buildings.py, which rewrites the town files:
  .venv/bin/pip install pyshp
  .venv/bin/python scripts/fetch_heights.py            (all towns)
  .venv/bin/python scripts/fetch_heights.py bhuj mandvi  (only these)
The tiles (about 240 MB) are downloaded once into scripts/cache/globfp.
"""
import json
import math
import os
import sys
import urllib.request
import zipfile

import shapefile

from common import DATA, HERE, K, R, log, proj

# Tiles by their south-west corner (lon, lat). To cover another area, list the files of the
# dataset's parts on figshare: https://api.figshare.com/v2/articles/28890593/files (grid IDs
# 1300-1699), 28891631 (1700-1799), 28903454 (1800-1899); the file name holds the corners.
TILES = {
    (67.5, 22.5): ("1673_67.5_22.5_68.75_23.75_IN", "https://ndownloader.figshare.com/files/54051722"),
    (68.75, 22.5): ("1674_68.75_22.5_70.0_23.75_IN", "https://ndownloader.figshare.com/files/54052112"),
    (70.0, 22.5): ("1801_70.0_22.5_71.25_23.75_IN", "https://ndownloader.figshare.com/files/54094415"),
    (67.5, 23.75): ("1671_67.5_23.75_68.75_25.0_IN_PK", "https://ndownloader.figshare.com/files/54052004"),
    (68.75, 23.75): ("1672_68.75_23.75_70.0_25.0_IN_PK", "https://ndownloader.figshare.com/files/54051770"),
    (70.0, 23.75): ("1799_70.0_23.75_71.25_25.0_IN_PK", "https://ndownloader.figshare.com/files/54054455"),
}
CACHE = os.path.join(HERE, "cache", "globfp")
CELL = 20  # metres, grid for looking up footprint centres
FLOOR, PARAPET = 3.2, 0.9  # as in src/city/geometry.js
SHED_AREA = 1500  # m²: footprints this large are sheds, godowns and warehouses


def hash01(n):
    """Repeatable pseudo-random number in [0, 1) for building n."""
    x = (n * 2654435761 + 0x9E3779B9) & 0xFFFFFFFF
    x ^= x >> 16
    x = (x * 0x85EBCA6B) & 0xFFFFFFFF
    x ^= x >> 13
    return x / 4294967296


# The share of a town's buildings that may be G+3 or more. Tall satellite estimates are common
# around ports and factories (tanks, silos, cranes), so the count is capped, tallest first.
QUOTA = {"big": 0.005, "town": 0.0015, "village": 0.0}


def tier_of(count):
    """Villages stay at G and G+1; G+3 and above only appears in the larger towns."""
    return "big" if count >= 15000 else "town" if count >= 4000 else "village"


def is_tank(pts, area):
    """Round footprints of 60 m² or more are storage tanks (the port at Kandla has hundreds)."""
    if area < 60 or len(pts) < 10:
        return False
    per = sum(math.hypot(x1 - x0, z1 - z0) for (x0, z0), (x1, z1) in zip(pts, pts[1:] + pts[:1]))
    return 4 * math.pi * area / (per * per) > 0.9


def kutch_floors(h, area, tier, r):
    """Floors for one building. h: satellite height in metres (0 = none), area: footprint m², r: 0..1."""
    if area >= SHED_AREA:
        return 2 if (h >= 7 or (not h and r < 0.3)) else 1
    if not h:
        # no estimate: an ordinary building for its plot size
        if area < 60:
            return 1 if r < 0.8 else 2
        if area < 250:
            return 1 if r < 0.5 else 2 if r < 0.95 or tier == "village" else 3
        return 1 if r < 0.4 else 2 if r < 0.82 or tier == "village" else 3
    if area < 20:
        return 1  # a single room
    est = max(1, round((h - PARAPET) / FLOOR))
    if tier == "village":
        # huts, rooms and tents are ground floor only; a small house needs a clear estimate for G+1
        if area < 40:
            return 1
        if area < 80:
            return 2 if h >= 7 else 1
        cap = 2 if area < 150 else 3
    else:
        cap = 2 if area < 35 else 3
    if est <= cap:
        return est
    # a taller estimate: believed for mid-size plots in the towns, when it is clearly tall.
    # One floor is taken off, because the estimates run high. The answer is negative here:
    # "a candidate for this many floors". main() keeps only the tallest few per town (QUOTA).
    if tier == "big" and area >= 150 and h >= 16:
        return -max(4, min(est - 1, 7 if (h >= 27 and area >= 300) else 5))
    if tier == "town" and area >= 200 and h >= 18:
        return -4
    if est == cap + 1 and area >= 60:
        return cap  # just over: the tallest ordinary house
    return 2 if r < 0.55 else 1  # noise: an ordinary house


def ring_area_centroid(pts):
    a = cx = cz = 0.0
    for (x0, z0), (x1, z1) in zip(pts, pts[1:] + pts[:1]):
        c = x0 * z1 - x1 * z0
        a += c
        cx += (x0 + x1) * c
        cz += (z0 + z1) * c
    if abs(a) < 1e-9:
        return 0.0, sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts)
    return abs(a) / 2, cx / (3 * a), cz / (3 * a)


def point_in(x, z, pts):
    inside = False
    xj, zj = pts[-1]
    for xi, zi in pts:
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        xj, zj = xi, zi
    return inside


def town_box(t, pad=150):
    dlat = math.degrees((t["r"] + pad) / R)
    dlon = math.degrees((t["r"] + pad) / (R * K))
    return [t["lon"] - dlon, t["lat"] - dlat, t["lon"] + dlon, t["lat"] + dlat]


def tiles_for(box):
    """The tiles a lon/lat box touches."""
    out = set()
    for lon in (box[0], box[2]):
        for lat in (box[1], box[3]):
            key = (math.floor(lon / 1.25) * 1.25, math.floor(lat / 1.25) * 1.25)
            if key in TILES:
                out.add(key)
    return out


def open_tile(key):
    name, url = TILES[key]
    folder = os.path.join(CACHE, name)
    shp = None
    if os.path.isdir(folder):
        shp = next((os.path.join(d, f) for d, _, fs in os.walk(folder) for f in fs if f.endswith(".shp")), None)
    if not shp:
        os.makedirs(CACHE, exist_ok=True)
        z = os.path.join(CACHE, name + ".zip")
        if not os.path.exists(z):
            log(f"Downloading 3D-GloBFP tile {name}…")
            req = urllib.request.Request(url, headers={"User-Agent": "kutch-3d-map/1.0"})
            with urllib.request.urlopen(req) as res, open(z + ".part", "wb") as out:
                while chunk := res.read(1 << 20):
                    out.write(chunk)
            os.replace(z + ".part", z)
            log(f"  {os.path.getsize(z) / 1e6:.0f} MB")
        zipfile.ZipFile(z).extractall(folder)
        shp = next(os.path.join(d, f) for d, _, fs in os.walk(folder) for f in fs if f.endswith(".shp"))
    base = shp[:-4]
    return shapefile.Reader(shp=open(base + ".shp", "rb"), shx=open(base + ".shx", "rb"), dbf=open(base + ".dbf", "rb"))


def footprints(t, readers):
    """3D-GloBFP footprints around a town as (x, z, area, height), in metres from the town centre."""
    box = town_box(t)
    cx0, cz0 = t["p"]
    out = []
    for key in tiles_for(box):
        r = readers.get(key) or readers.setdefault(key, open_tile(key))
        hi = [f[0] for f in r.fields[1:]].index("Height")
        for sr in r.iterShapeRecords(bbox=box):
            h = sr.record[hi]
            if not h or h <= 0:
                continue
            pts = [proj(lon, lat) for lon, lat in sr.shape.points]
            area, cx, cz = ring_area_centroid(pts)
            out.append((cx - cx0, cz - cz0, area, float(h)))
    return out


def main():
    info = json.load(open(os.path.join(DATA, "kutch.json")))
    only = set(sys.argv[1:])
    readers = {}
    totals = [0, 0, 0, 0, 0]
    all_n = all_matched = 0
    log(f"{'town':<18} {'buildings':>9} {'estimate':>9}     G    G+1    G+2    G+3   G+4+")
    for t in info["towns"]:
        if only and t["slug"] not in only:
            continue
        f = os.path.join(DATA, "towns", t["slug"] + ".json")
        data = json.load(open(f))
        fp = footprints(t, readers)
        grid = {}
        for i, (x, z, _, _) in enumerate(fp):
            grid.setdefault((int(x // CELL), int(z // CELL)), []).append(i)
        tier = tier_of(len(data["buildings"]))
        prev = data.get("heights", {})
        if "heights" not in data:  # first run: remember which heights came with the footprints
            own = {i for i, b in enumerate(data["buildings"]) if b[0]}
        else:
            own = set(prev.get("fromOverture", []))
        for i in prev.get("sheds", []) + prev.get("tanks", []):  # undo last run's "warehouse" and "tank" tags
            if data["buildings"][i][1] in ("warehouse", "tank"):
                data["buildings"][i][1] = ""
        fixed = own | {m["i"] for m in data.get("landmarks", [])}
        matched = 0
        floors = [0, 0, 0, 0, 0]
        sheds, tanks, tall = [], [], []
        for bi, b in enumerate(data["buildings"]):
            pts = [(b[i], b[i + 1]) for i in range(2, len(b), 2)]
            if len(pts) > 1 and pts[0] == pts[-1]:
                pts = pts[:-1]
            if bi not in fixed:
                xs, zs = [p[0] for p in pts], [p[1] for p in pts]
                x0, x1, z0, z1 = min(xs), max(xs), min(zs), max(zs)
                cands = [i for gx in range(int(x0 // CELL) - 1, int(x1 // CELL) + 2) for gz in range(int(z0 // CELL) - 1, int(z1 // CELL) + 2) for i in grid.get((gx, gz), ())]
                hits = [i for i in cands if x0 <= fp[i][0] <= x1 and z0 <= fp[i][1] <= z1 and point_in(fp[i][0], fp[i][1], pts)]
                h = 0.0
                if hits:
                    w = sum(max(fp[i][2], 1.0) for i in hits)
                    h = sum(fp[i][3] * max(fp[i][2], 1.0) for i in hits) / w
                else:
                    _, cx, cz = ring_area_centroid(pts)
                    best, bd = None, 6.0
                    for i in cands:
                        d = math.hypot(fp[i][0] - cx, fp[i][1] - cz)
                        if d < bd:
                            best, bd = i, d
                    if best is not None:
                        h = fp[best][3]
                matched += 1 if h else 0
                area = ring_area_centroid(pts)[0]
                if not b[1] and is_tank(pts, area):
                    # a tank keeps its estimated height (up to 16 m), but it is not a building with floors
                    b[1] = "tank"
                    b[0] = round(min(5, max(1, round((h - PARAPET) / FLOOR)) if h else 2) * FLOOR + PARAPET, 1)
                    tanks.append(bi)
                    continue
                n = kutch_floors(h, area, tier, hash01(bi))
                if n < 0:  # candidate for G+3 or more: G+2 for now
                    tall.append((h, bi, -n))
                    n = 3
                b[0] = round(n * FLOOR + PARAPET, 1)
                # a plain box of that size is a godown or factory shed; a large building with
                # a complex outline is more likely a school, market or hospital, and stays ordinary
                if area >= SHED_AREA and not b[1] and len(pts) <= 6:
                    b[1] = "warehouse"
                    sheds.append(bi)
        # the tallest candidates, up to the town's quota, get their G+3 or more
        tall.sort(reverse=True)
        chosen = tall[: round(QUOTA[tier] * len(data["buildings"]))]
        for k, (h, bi, n) in enumerate(chosen):
            # most of them are G+3; the tallest tenth may go higher
            rank = k / len(chosen)
            n = n if rank < 0.1 else min(n, 5) if rank < 0.4 else 4
            data["buildings"][bi][0] = round(n * FLOOR + PARAPET, 1)
        for bi, b in enumerate(data["buildings"]):
            if b[1] == "tank" and bi in set(tanks):
                continue
            n = max(1, round((b[0] - PARAPET) / FLOOR))
            floors[min(4, n - 1)] += 1
        total = len(data["buildings"]) - len(tanks)
        data["heights"] = {"source": "3D-GloBFP", "year": 2020, "license": "CC BY 4.0", "matched": matched, "fromOverture": sorted(own), "sheds": sheds, "tanks": tanks}
        with open(f, "w") as fh:
            json.dump(data, fh, separators=(",", ":"), ensure_ascii=False)
        pct = lambda v: f"{100 * v / max(1, total):5.1f}%"  # noqa: E731
        log(f"{t['name']:<18} {total:>9,} {100 * matched / max(1, total):>8.1f}%  " + " ".join(pct(v) for v in floors) + f"   {floors[3] + floors[4]:>5,} at G+3 or more, {len(sheds)} sheds, {len(tanks)} tanks")
        for i, v in enumerate(floors):
            totals[i] += v
        all_n += total
        all_matched += matched
    if all_n:
        log(f"{'ALL':<18} {all_n:>9,} {100 * all_matched / all_n:>8.1f}%  " + " ".join(f"{100 * v / all_n:5.1f}%" for v in totals))
        log(f"G+3 or taller: {totals[3] + totals[4]:,} of {all_n:,} buildings ({100 * (totals[3] + totals[4]) / all_n:.2f}%)")


if __name__ == "__main__":
    main()
