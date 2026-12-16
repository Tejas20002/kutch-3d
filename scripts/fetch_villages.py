"""Buildings for the rest of the district: every village, hamlet, farm and factory outside the
towns of scripts/config.json.

The towns have their own files (fetch_buildings.py). Everything else is cut into square tiles
of 2 km, and the app loads the tiles around the camera when it is close to the ground.
So a village that is not in the config still shows its houses.

Download: the district is fetched from Overture Maps in cells of half a degree, each cached in
scripts/cache, so a run that stops can carry on where it was. The first run takes a long time.

Floors: villages are ground floor and G+1 (see fetch_heights.py for why Kutch is low-rise).
There is no satellite estimate here; the floors come from the size of the footprint.

Output, in local metres (see common.py):
  public/data/tiles/<ix>_<iz>.json   buildings as [height, kind, x0, z0, ...] and small streets,
                                     measured from the middle of the tile, plus places of worship
  public/data/tiles/index.json       which tiles exist, and how many buildings each has

Run after fetch_roads.py and fetch_buildings.py:
  .venv/bin/python scripts/fetch_villages.py             (download what is missing, then build the tiles)
  .venv/bin/python scripts/fetch_villages.py --download  (only download)
"""
import json
import math
import os
import shutil
import sys

from common import BBOX, CACHE, DATA, RELEASE, cached, connect, district, log, num, proj
from fetch_buildings import faith_of, FAITHS, ring_area
from fetch_roads import TOWN, pack, roads_of

TILE = 2000  # metres
CELL = 0.5  # degrees
SHED_AREA = 1500
FLOOR, PARAPET = 3.2, 0.9


def hash01(n):
    x = (n * 2654435761 + 0x9E3779B9) & 0xFFFFFFFF
    x ^= x >> 16
    x = (x * 0x85EBCA6B) & 0xFFFFFFFF
    x ^= x >> 13
    return x / 4294967296


def village_floors(area, r):
    """Floors of a building outside the towns, from its footprint: ground floor mostly, some G+1."""
    if area >= SHED_AREA:
        return 2 if r < 0.3 else 1
    if area < 40:
        return 1
    if area < 80:
        return 2 if r < 0.08 else 1
    if area < 150:
        return 2 if r < 0.2 else 1
    return 3 if r < 0.03 else 2 if r < 0.33 else 1


def cells(c):
    """Half-degree cells that touch the district: (west, south) corners."""
    out = []
    w0, s0 = math.floor(BBOX["west"] / CELL) * CELL, math.floor(BBOX["south"] / CELL) * CELL
    w = w0
    while w < BBOX["east"]:
        s = s0
        while s < BBOX["north"]:
            if c.sql(f"SELECT ST_Intersects(ST_MakeEnvelope({w}, {s}, {w + CELL}, {s + CELL}), g) FROM dist").fetchall()[0][0]:
                out.append((round(w, 2), round(s, 2)))
            s += CELL
        w += CELL
    return out


def main():
    c = connect()
    district(c)
    todo = cells(c)
    log(f"{len(todo)} cells of {CELL} degrees touch the district")
    views = []
    for k, (w, s) in enumerate(todo):
        # a building belongs to the cell that holds the south-west corner of its box
        where = f"bbox.xmin >= {w} AND bbox.xmin < {w + CELL} AND bbox.ymin >= {s} AND bbox.ymin < {s + CELL} AND coalesce(is_underground, false) = false"
        log(f"cell {k + 1}/{len(todo)}: {w}, {s}")
        view = cached(c, f"buildings-cell-{w}-{s}", "theme=buildings/type=building", where, "geometry, height, num_floors, class")
        if c.sql(f"SELECT count(*) FROM {view}").fetchall()[0][0]:  # a cell of open sea or Rann has none
            views.append(view)
    if "--download" in sys.argv:
        return

    info = json.load(open(os.path.join(DATA, "kutch.json")))
    towns = [(t["p"][0], t["p"][1], t["r"]) for t in info["towns"]]
    in_town = lambda x, z: any((x - tx) ** 2 + (z - tz) ** 2 <= r * r for tx, tz, r in towns)  # noqa: E731
    tiles = {}

    def tile_of(x, z):
        key = (math.floor(x / TILE), math.floor(z / TILE))
        return key, tiles.setdefault(key, {"buildings": [], "roads": [], "worship": []})

    def half(v):
        v = round(v * 2) / 2
        return int(v) if v == int(v) else v

    # ---- buildings
    n = sheds = 0
    floors = [0, 0, 0]
    for view in views:
        for g, height, nfl, cls in c.sql(f"SELECT ST_AsGeoJSON(geometry), height, num_floors, class FROM {view}, dist d WHERE ST_Within(ST_Centroid(geometry), d.g)").fetchall():
            geom = json.loads(g)
            polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"] if geom["type"] == "MultiPolygon" else []
            for poly in polys:
                ring = [proj(lon, lat) for lon, lat in poly[0]]
                if len(ring) < 4 or in_town(*ring[0]):
                    continue
                (ix, iz), T = tile_of(*ring[0])
                cx, cz = (ix + 0.5) * TILE, (iz + 0.5) * TILE
                area = ring_area(ring[:-1])
                if area < 8:
                    continue
                n += 1
                h = height or (nfl * FLOOR + 0.6 if nfl else 0)
                fl = max(1, round((h - PARAPET) / FLOOR)) if h else village_floors(area, hash01(n))
                kind = cls or ""
                if area >= SHED_AREA and not kind and len(ring) <= 7:
                    kind = "warehouse"
                    sheds += 1
                floors[min(2, fl - 1)] += 1
                T["buildings"].append([round(fl * FLOOR + PARAPET, 1), kind, *[half(v) for x, z in ring for v in (x - cx, z - cz)]])
        log(f"  {view}: {n:,} buildings so far")

    # ---- small streets outside the towns (from the road download of fetch_roads.py)
    seg = os.path.join(CACHE, "segments.parquet")
    c.sql(f"CREATE OR REPLACE VIEW segments AS SELECT * FROM read_parquet('{seg}')")
    counter = [10_000_000]

    def next_id():
        counter[0] += 1
        return counter[0]

    classes = ", ".join(f"'{k}'" for k in sorted(TOWN))
    streets = 0
    for row in c.sql(f"""
        SELECT ST_AsGeoJSON(geometry), class, subclass, name, name_en, road_flags, level_rules, access_restrictions, routes, width_rules
        FROM segments, dist d
        WHERE subtype = 'road' AND class IN ({classes}) AND coalesce(subclass, '') NOT IN ('driveway', 'parking_aisle', 'sidewalk', 'crosswalk', 'alley')
          AND ST_GeometryType(geometry) = 'LINESTRING' AND ST_Intersects(geometry, d.g)""").fetchall():
        pts = [proj(lon, lat) for lon, lat in json.loads(row[0])["coordinates"]]
        mid = pts[len(pts) // 2]
        # the towns have these streets already (fetch_roads.py gives a town every street that starts, passes or ends in it)
        if any(in_town(*q) for q in (pts[0], mid, pts[-1])):
            continue
        (ix, iz), T = tile_of(*mid)
        for r in roads_of(row, next_id):
            if r["type"] == "pedestrian":
                r["type"] = "living_street"
            T["roads"].append(pack(r, (ix + 0.5) * TILE, (iz + 0.5) * TILE))
            streets += 1

    # ---- places of worship (from the places list of fetch_buildings.py)
    temples = 0
    for p in json.load(open(os.path.join(DATA, "search.json")))["places"]:
        x, z = p["p"]
        fa = faith_of(p["name"], p["cat"])
        if fa is None or in_town(x, z):
            continue
        (ix, iz), T = tile_of(x, z)
        T["worship"].append({"name": p["name"], "cat": FAITHS[fa], "t": fa, "p": [num(x - (ix + 0.5) * TILE), num(z - (iz + 0.5) * TILE)]})
        temples += 1

    out = os.path.join(DATA, "tiles")
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    index = {}
    for (ix, iz), T in tiles.items():
        if not T["buildings"]:
            continue  # streets alone are not worth a tile
        index[f"{ix}_{iz}"] = len(T["buildings"])
        with open(os.path.join(out, f"{ix}_{iz}.json"), "w") as fh:
            json.dump(T, fh, separators=(",", ":"), ensure_ascii=False)
    with open(os.path.join(out, "index.json"), "w") as fh:
        json.dump({"release": RELEASE, "size": TILE, "buildings": n, "tiles": index}, fh, separators=(",", ":"))
    mb = sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out)) / 1e6
    tot = sum(floors) or 1
    log(f"{n:,} buildings outside the towns in {len(index):,} tiles of {TILE // 1000} km ({mb:.0f} MB); {streets:,} streets, {temples} places of worship, {sheds} sheds")
    log(f"floors: G {100 * floors[0] / tot:.1f}%, G+1 {100 * floors[1] / tot:.1f}%, G+2 {100 * floors[2] / tot:.1f}%; biggest tile {max(index.values()):,} buildings")


if __name__ == "__main__":
    main()
