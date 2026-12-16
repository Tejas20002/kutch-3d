"""Download the land, sea, Rann, land cover and water of Kutch from Overture Maps.

Overture's "base" theme has the coastline as land polygons, OpenStreetMap wetlands (the Great
and Little Rann are mapped as salt marsh), lakes and rivers, and a land cover layer made from
ESA WorldCover satellite data (crop, grass, shrub, forest, mangrove, barren, urban).
The district outline comes from the "divisions" theme.

Output: public/data/kutch-land.json, in the same local-metre projection as fetch-osm.mjs.
Raw downloads are cached in scripts/cache, so a second run is quick.

Run:  python3 -m venv .venv && .venv/bin/pip install duckdb
      .venv/bin/python scripts/fetch_land.py   (or: npm run fetch-data, which runs all three scripts)
"""
import json

from common import BBOX, KM2, RELEASE, cached as _cached, connect, district as load_district, log, proj, write_json

# land and sea are drawn well beyond the district, so the map does not end at its edge
WIDE = dict(west=BBOX["west"] - 3, east=BBOX["east"] + 3, south=BBOX["south"] - 2.5, north=BBOX["north"] + 2.5)


def flat(ring, step):
    """[[lon, lat], ...] -> [x0, z0, x1, z1, ...] in metres rounded to `step`, without repeats."""
    out, last = [], None
    for lon, lat in ring:
        x, z = proj(lon, lat)
        p = (round(x / step) * step, round(z / step) * step)
        if p != last:
            out.extend(int(v) if step >= 1 else round(v, 1) for v in p)
            last = p
    if len(out) >= 4 and out[0] == out[-2] and out[1] == out[-1]:
        del out[-2:]
    return out


def polys(geojson, step, min_pts=3):
    """GeoJSON Polygon / MultiPolygon -> list of polygons, each [outer, hole, ...] of flat rings."""
    g = json.loads(geojson)
    if g["type"] == "Polygon":
        parts = [g["coordinates"]]
    elif g["type"] == "MultiPolygon":
        parts = g["coordinates"]
    elif g["type"] == "GeometryCollection":
        parts = [x["coordinates"] for x in g["geometries"] if x["type"] == "Polygon"]
        parts += [p for x in g["geometries"] if x["type"] == "MultiPolygon" for p in x["coordinates"]]
    else:
        return []
    out = []
    for rings in parts:
        fr = [flat(r, step) for r in rings]
        if not fr or len(fr[0]) < min_pts * 2:
            continue
        out.append([fr[0]] + [h for h in fr[1:] if len(h) >= min_pts * 2])
    return out


def main():
    c = connect()

    def box(b):
        return f"bbox.xmin < {b['east']} AND bbox.xmax > {b['west']} AND bbox.ymin < {b['north']} AND bbox.ymax > {b['south']}"

    def cached(name, path, where, cols):
        return _cached(c, name, path, where, cols)

    load_district(c)  # temp table dist: the district with its territorial waters; cut by the coastline below
    cached("land", "theme=base/type=land", box(WIDE),
           "geometry, subtype, class, names.primary AS name, source_tags")
    cached("water", "theme=base/type=water", box(BBOX),
           "geometry, subtype, class, names.primary AS name, is_intermittent, is_salt")
    cached("cover", "theme=base/type=land_cover", f"{box(BBOX)} AND cartography.min_zoom = 8",
           "geometry, subtype")

    poly = "ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')"
    # ---- land: every land tile joined into whole coastlines, then the part inside the district
    log("Land and coastline…")
    c.sql(f"CREATE TEMP TABLE land_u AS SELECT ST_Union_Agg(geometry) g FROM land WHERE class IN ('land', 'island') AND {poly}")
    c.sql("CREATE TEMP TABLE dist_land AS SELECT ST_Intersection(l.g, d.g) g FROM land_u l, dist d")
    # fine coast near the district, coarser far away
    near = f"ST_MakeEnvelope({BBOX['west'] - 0.3}, {BBOX['south'] - 0.3}, {BBOX['east'] + 0.3}, {BBOX['north'] + 0.3})"
    wide = f"ST_MakeEnvelope({WIDE['west']}, {WIDE['south']}, {WIDE['east']}, {WIDE['north']})"
    land = []
    for (g,) in c.sql(f"""
        SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Intersection(g, {near}), 0.0002)) FROM land_u
        UNION ALL
        SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Difference(ST_Intersection(g, {wide}), {near}), 0.003)) FROM land_u""").fetchall():
        land += polys(g, 5)
    district = []
    for (g,) in c.sql("SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(g, 0.0002)) FROM dist_land").fetchall():
        district += polys(g, 5)
    district = [p for p in district if len(p[0]) >= 8]
    area = c.sql(f"SELECT ST_Area(g) * {KM2} FROM dist_land").fetchall()[0][0]

    # ---- the Rann, tidal flats and mangroves (OpenStreetMap wetlands)
    log("Rann and wetlands…")
    wet = {"rann": [], "tidal": [], "mangrove": [], "marsh": []}
    names = []
    for g, name, kind, km2 in c.sql(f"""
        SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Intersection(geometry, {wide}), 0.0004)), name,
               coalesce(source_tags['wetland'], ''), ST_Area(geometry) * {KM2}
        FROM land WHERE subtype = 'wetland' AND {poly} AND ST_Area(geometry) * {KM2} > 0.5
        ORDER BY ST_Area(geometry) DESC""").fetchall():
        key = "rann" if kind in ("saltmarsh", "salt_flat", "saltern") or "Rann" in (name or "") else "tidal" if kind == "tidalflat" else "mangrove" if kind == "mangrove" else "marsh"
        wet[key] += polys(g, 10)
        if name:
            names.append(f"{name} ({km2:,.0f} km²)")

    # ---- land cover (ESA WorldCover via Overture): bigger patches inside the district, simplified
    log("Land cover…")
    MIN_KM2 = {"urban": 0.15, "mangrove": 0.2, "forest": 0.5, "crop": 1.0, "wetland": 1.0, "shrub": 1.0, "grass": 1.5, "barren": 1.5}
    cover = {}
    for sub, lim in MIN_KM2.items():
        rows = c.sql(f"""
            SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(geometry, 0.0012))
            FROM cover, dist d
            WHERE subtype = '{sub}' AND {poly} AND ST_Area(geometry) * {KM2} > {lim} AND ST_Within(ST_Centroid(geometry), d.g)""").fetchall()
        cover[sub] = [p for (g,) in rows for p in polys(g, 10)]

    # ---- lakes, reservoirs, ponds, river beds and salt pans
    log("Water…")
    water, seasonal, salt = [], [], []
    for g, cls, dry, km2 in c.sql(f"""
        SELECT ST_AsGeoJSON(geometry), class, coalesce(is_intermittent, false), ST_Area(geometry) * {KM2} FROM water, dist d
        WHERE {poly} AND subtype NOT IN ('ocean', 'physical') AND class <> 'swimming_pool' AND ST_Intersects(geometry, d.g)""").fetchall():
        # salt pans, and big water mapped inside the Rann (it floods in the monsoon and dries to salt)
        target = salt if cls == "salt_pond" else seasonal if dry or (cls == "pond" and km2 > 50) else water
        target.extend(polys(g, 0.5))
    rivers = []
    for g, sub, cls, name in c.sql("""
        SELECT ST_AsGeoJSON(geometry), subtype, class, name FROM water, dist d
        WHERE ST_GeometryType(geometry) = 'LINESTRING' AND class IN ('river', 'stream', 'canal') AND ST_Intersects(geometry, d.g)""").fetchall():
        pts = flat(json.loads(g)["coordinates"], 0.5)
        if len(pts) >= 4:
            rivers.append({"k": cls, "n": name, "pts": pts})

    out = {
        "release": RELEASE,
        "areaKm2": round(area),
        "land": land,
        "district": district,
        "wet": wet,
        "cover": cover,
        "water": water,
        "seasonal": seasonal,
        "salt": salt,
        "rivers": rivers,
    }
    f, mb = write_json("kutch-land.json", out)

    def npts(ps):
        return sum(len(r) // 2 for p in ps for r in p)

    log(f"district {area:,.0f} km²: {len(district)} polygons, {npts(district):,} points; land {len(land)} polygons, {npts(land):,} points")
    log("wetlands: " + ", ".join(f"{k} {len(v)} ({npts(v):,} pts)" for k, v in wet.items()))
    log("named: " + "; ".join(names[:8]))
    log("cover: " + ", ".join(f"{k} {len(v)} ({npts(v):,} pts)" for k, v in cover.items()))
    log(f"water {len(water)} ({npts(water):,} pts), seasonal {len(seasonal)}, salt pans {len(salt)}, rivers and canals {len(rivers)}")
    log(f"wrote {f}: {mb:.1f} MB")


if __name__ == "__main__":
    main()
