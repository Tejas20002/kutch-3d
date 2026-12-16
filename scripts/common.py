"""Shared by the fetch scripts: the area in scripts/config.json, the map projection, and
downloads from Overture Maps (cached in scripts/cache, so a second run is quick)."""
import json
import math
import os
import re
import sys
import time

import duckdb

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
DATA = os.path.join(ROOT, "public", "data")
CFG = json.load(open(os.path.join(HERE, "config.json")))
RELEASE = os.environ.get("OVERTURE_RELEASE", CFG.get("release", "2026-11-18.0"))
CACHE = os.path.join(HERE, "cache", "overture-" + RELEASE)
BBOX, CENTER = CFG["bbox"], CFG["center"]
BASE = f"s3://overturemaps-us-west-2/release/{RELEASE}"

# A flat projection: metres east (x) and metres south (z) of
# one centre point. Over a whole district it stretches shapes by under 1% at the edges.
R = 6378137
K = math.cos(math.radians(CENTER["lat"]))
KM2 = 111.32 * 111.32 * K  # km² in one square degree here


def proj(lon, lat):
    return math.radians(lon - CENTER["lon"]) * R * K, -math.radians(lat - CENTER["lat"]) * R


def log(*a):
    print(*a, file=sys.stderr, flush=True)


def slug(name):
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def box(b):
    return f"bbox.xmin < {b['east']} AND bbox.xmax > {b['west']} AND bbox.ymin < {b['north']} AND bbox.ymax > {b['south']}"


def connect():
    os.makedirs(CACHE, exist_ok=True)
    c = duckdb.connect()
    c.sql("INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial; SET s3_region='us-west-2'; SET enable_object_cache=true;")
    return c


def cached(c, name, path, where, cols):
    """Download the matching rows once into scripts/cache; make them a view called `name`."""
    f = os.path.join(CACHE, name + ".parquet")
    if not os.path.exists(f):
        t = time.time()
        log(f"Downloading {name}…")
        c.sql(f"COPY (SELECT {cols} FROM read_parquet('{BASE}/{path}/*') WHERE {where}) TO '{f}.part' (FORMAT parquet)")
        os.replace(f + ".part", f)
        log(f"  {os.path.getsize(f) / 1e6:.1f} MB in {time.time() - t:.0f}s")
    view = re.sub(r"\W", "_", name)
    c.sql(f"CREATE OR REPLACE VIEW {view} AS SELECT * FROM read_parquet('{f}')")
    return view


def district(c):
    """Temp table `dist` with one polygon `g`: the district including its coastal waters."""
    cached(c, "district", "theme=divisions/type=division_area",
           f"{box(BBOX)} AND country = 'IN' AND subtype = 'county' AND names.primary IN ('Kutch', 'Kachchh')",
           "geometry, class, is_land, names.primary AS name")
    c.sql("CREATE OR REPLACE TEMP TABLE dist AS SELECT ST_Union_Agg(geometry) g FROM district WHERE class = 'maritime' OR NOT is_land")
    if c.sql("SELECT g IS NULL FROM dist").fetchall()[0][0]:
        c.sql("CREATE OR REPLACE TEMP TABLE dist AS SELECT ST_Union_Agg(geometry) g FROM district")


def write_json(rel, obj):
    f = os.path.join(DATA, rel)
    os.makedirs(os.path.dirname(f), exist_ok=True)
    with open(f, "w") as fh:
        json.dump(obj, fh, separators=(",", ":"), ensure_ascii=False)
    return f, os.path.getsize(f) / 1e6


def num(v, step=0.1):
    """Round to `step` metres; whole numbers are written without a decimal point."""
    v = round(v / step) * step
    return int(v) if v == int(v) else round(v, 1)
