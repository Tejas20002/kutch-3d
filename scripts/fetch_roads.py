"""Download the roads, railways, parks, bus stops and place names of Kutch from Overture Maps.

Overture's roads come from OpenStreetMap, in a different shape: a road is one long
"segment", and a bridge or a one-way rule is a note on part of it (from 40% to 51% of its
length, say). This script cuts the segments at those points, so each piece is a plain road
with OSM-style fields (type, name, oneway, bridge, layer).

Output, in local metres (see common.py):
  public/data/kutch.json                main roads of the whole district, railways, parks,
                                        bus stops, town and village names, the town list
  public/data/towns/<slug>.roads.json   the small streets of each town in scripts/config.json

Run:  .venv/bin/python scripts/fetch_roads.py     (after fetch_land.py; before fetch_buildings.py)
"""
import json
import math
import re

from common import BBOX, CENTER, CFG, RELEASE, box, cached, connect, district, log, num, proj, slug, write_json

MAIN = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified"}
TOWN = {"residential", "living_street", "service", "pedestrian"}
PATHS = {"track", "path", "steps", "footway"}  # only fetched on the hills in scripts/config.json
SKIP_SUB = {"driveway", "parking_aisle", "sidewalk", "crosswalk", "alley"}


def cum_len(pts):
    out = [0.0]
    for i in range(1, len(pts)):
        out.append(out[-1] + math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
    return out


def cut(pts, fracs):
    """Split a polyline at fractions of its length. Returns the pieces and each piece's middle fraction."""
    cum = cum_len(pts)
    total = cum[-1]
    if total <= 0:
        return [pts], [0.5]
    marks = sorted({f for f in fracs if 1.0 / total < f < 1 - 1.0 / total})  # no pieces under a metre
    pieces, mids, cur, start, i = [], [], [pts[0]], 0.0, 1
    for f in marks + [1.0]:
        d = f * total
        while i < len(pts) and cum[i] < d - 1e-6:
            cur.append(pts[i])
            i += 1
        if f < 1.0:
            a, b = pts[i - 1], pts[i]
            t = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) or 1)
            p = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            cur.append(p)
            pieces.append(cur)
            mids.append((start + f) / 2)
            cur, start = [p], f
        else:
            cur.extend(pts[i:])
            pieces.append(cur)
            mids.append((start + 1.0) / 2)
    return pieces, mids


def spans(rules, want=None):
    """[(from, to, value)] for the rules that apply (a rule without `between` covers the whole road)."""
    out = []
    for r in rules or []:
        v = r.get("values") or r.get("value")
        if want and want not in (v or []):
            continue
        a, b = r.get("between") or (0.0, 1.0)
        out.append((a, b, v))
    return out


def one_way(access):
    """+1 one-way along the line, -1 against it, 0 two-way."""
    for a in access or []:
        w = a.get("when") or {}
        if a.get("access_type") != "denied" or a.get("between") or w.get("mode") or w.get("using") or w.get("vehicle") or w.get("during") or w.get("recognized"):
            continue
        if w.get("heading") == "backward":
            return 1
        if w.get("heading") == "forward":
            return -1
    return 0


def ref_of(routes):
    """'NH 41', 'SH 42': the road number, from the route the road belongs to."""
    for r in routes or []:
        s = (r.get("ref") or (r.get("name") or "").split(":")[0]).strip()
        if not s or len(s) > 8 or "_" in s:
            continue
        if s[0].isdigit():  # national highways are stored as the bare number
            return "NH " + s
        return re.sub(r"^(NH|SH|MDR)\s*", r"\1 ", s)
    return None


def roads_of(row, next_id):
    """One Overture segment -> one or more road dicts with points as (x, z) floats."""
    gj, cls, sub, name, name_en, flags, levels, access, routes, widths = row
    coords = json.loads(gj)["coordinates"]
    pts = [proj(lon, lat) for lon, lat in coords]
    bridges = spans(flags, "is_bridge")
    link = sub == "link" or bool(spans(flags, "is_link"))
    lv = spans(levels)
    ow = one_way(access)
    ref = ref_of(routes)
    width = next((w["value"] for w in widths or [] if w.get("value")), None)
    pieces, mids = cut(pts, [f for a, b, _ in bridges for f in (a, b)])
    out = []
    for piece, mid in zip(pieces, mids):
        if len(piece) < 2:
            continue
        if ow < 0:
            piece = piece[::-1]
        r = {"id": next_id(), "type": cls + ("_link" if link and cls in MAIN and cls != "unclassified" else ""), "name": name_en or name or ref, "lanes": 0, "oneway": ow != 0, "pts": piece}
        if ref:
            r["ref"] = ref
        if any(a <= mid <= b for a, b, _ in bridges):
            r["bridge"] = 1
            layer = next((v for a, b, v in lv if a <= mid <= b and v), None)
            if layer:
                r["layer"] = layer
        if width and width > 1:
            r["w"] = round(width, 1)
        out.append(r)
    return out


def pack(road, ox=0.0, oz=0.0):
    road["pts"] = [[num(x - ox), num(z - oz)] for x, z in road["pts"]]
    # drop repeated points after rounding
    road["pts"] = [p for i, p in enumerate(road["pts"]) if i == 0 or p != road["pts"][i - 1]]
    return road


def main():
    c = connect()
    district(c)
    cached(c, "segments", "theme=transportation/type=segment", f"{box(BBOX)} AND subtype IN ('road', 'rail')",
           "geometry, subtype, class, subclass, names.primary AS name, names.common['en'] AS name_en, road_flags, rail_flags, level_rules, access_restrictions, routes, width_rules")
    cached(c, "localities", "theme=divisions/type=division", f"{box(BBOX)} AND subtype = 'locality'",
           "geometry, class, names.primary AS name, names.common['en'] AS name_en, population")
    cached(c, "land_use", "theme=base/type=land_use", f"{box(BBOX)} AND class IN ('park', 'garden', 'pitch', 'stadium', 'recreation_ground', 'grass', 'playground')",
           "geometry, class, names.primary AS name")
    cached(c, "infrastructure", "theme=base/type=infrastructure", f"{box(BBOX)} AND class IN ('bus_stop', 'bus_station', 'railway_station', 'airport', 'international_airport', 'regional_airport', 'military_airport')",
           "geometry, class, names.primary AS name, names.common['en'] AS name_en")
    cached(c, "peaks", "theme=base/type=land", f"{box(BBOX)} AND class = 'peak' AND names.primary IS NOT NULL",
           "geometry, names.primary AS name, names.common['en'] AS name_en, elevation")
    cached(c, "walls", "theme=base/type=infrastructure", f"{box(BBOX)} AND class = 'city_wall'", "geometry, names.primary AS name")

    # ---- place names; the towns that get 3D buildings take their centre from the place of that name
    places, named = [], []
    for name, name_en, cls, pop, lon, lat in c.sql("""
        SELECT name, name_en, class, population, ST_X(geometry), ST_Y(geometry) FROM localities, dist d
        WHERE ST_GeometryType(geometry) = 'POINT' AND ST_Within(geometry, d.g)""").fetchall():
        x, z = proj(lon, lat)
        p = {"name": name_en or name, "kind": cls or "village", "p": [round(x), round(z)]}
        if name_en and name and name != name_en:
            p["local"] = name
        if pop:
            p["pop"] = pop
        places.append(p)
        named.append(((name_en or "").lower(), (name or "").lower(), lon, lat, x, z, cls))
    towns = []
    for tw in CFG["towns"]:
        wx, wz = proj(tw["lon"], tw["lat"])
        key = tw["name"].lower()
        # "fixed": true in the config keeps the config position (a centre between two places, say)
        hits = [] if tw.get("fixed") else sorted((math.hypot(x - wx, z - wz), lon, lat, cls) for en, loc, lon, lat, x, z, cls in named if key in (en, loc) and math.hypot(x - wx, z - wz) < 12000)
        lon, lat = (hits[0][1], hits[0][2]) if hits else (tw["lon"], tw["lat"])
        x, z = proj(lon, lat)
        towns.append({"name": tw["name"], "slug": slug(tw["name"]), "lat": round(lat, 6), "lon": round(lon, 6), "p": [round(x), round(z)], "r": tw["r"]})
        log(f"  {tw['name']:<16} " + (f"{hits[0][3]} in the data, {hits[0][0]:.0f} m from the config position" if hits else "fixed in the config" if tw.get("fixed") else "not in the data by that name: using the config position"))

    # hills with real terrain (scripts/fetch_terrain.py): each belongs to the town whose circle holds it
    hills = []
    for h in CFG.get("hills", []):
        hx, hz = proj(h["lon"], h["lat"])
        owner = next((t for t in towns if math.hypot(hx - t["p"][0], hz - t["p"][1]) < t["r"]), None)
        if not owner:
            log(f"  hill {h['name']} is outside every town circle: skipped")
            continue
        hills.append({"slug": slug(h["name"]), "p": (hx, hz), "r": h["r"], "town": owner})
        owner.setdefault("hills", []).append(slug(h["name"]))

    def on_hill(pts, t):
        return any(h["town"] is t and math.hypot(q[0] - h["p"][0], q[1] - h["p"][1]) < h["r"] for h in hills for q in (pts[0], pts[len(pts) // 2], pts[-1]))

    def town_of(pts):
        """The first town (in config order) whose circle holds the start, middle or end of a line."""
        for t in towns:
            for q in (pts[0], pts[len(pts) // 2], pts[-1]):
                if math.hypot(q[0] - t["p"][0], q[1] - t["p"][1]) < t["r"]:
                    return t
        return None

    # ---- roads
    log("Roads…")
    counter = [0]

    def next_id():
        counter[0] += 1
        return counter[0]

    roads, streets = [], {t["slug"]: [] for t in towns}
    classes = ", ".join(f"'{k}'" for k in sorted(MAIN | TOWN | PATHS))
    for row in c.sql(f"""
        SELECT ST_AsGeoJSON(geometry), class, subclass, name, name_en, road_flags, level_rules, access_restrictions, routes, width_rules
        FROM segments, dist d
        WHERE subtype = 'road' AND class IN ({classes}) AND ST_GeometryType(geometry) = 'LINESTRING' AND ST_Intersects(geometry, d.g)""").fetchall():
        cls, sub = row[1], row[2]
        if sub in SKIP_SUB:
            continue
        if cls in MAIN:
            roads.extend(pack(r) for r in roads_of(row, next_id))
            continue
        pts = [proj(lon, lat) for lon, lat in json.loads(row[0])["coordinates"]]
        t = town_of(pts)
        if not t or (cls in PATHS and not on_hill(pts, t)):
            continue
        for r in roads_of(row, next_id):
            if r["type"] == "pedestrian":
                r["type"] = "living_street"
            if cls in PATHS:
                r["type"] = "path"  # tracks, steps and footpaths up a hill
            streets[t["slug"]].append(pack(r, t["p"][0], t["p"][1]))
    roads = [r for r in roads if len(r["pts"]) > 1]

    # ---- railways
    rails = []
    for gj, flags in c.sql("""
        SELECT ST_AsGeoJSON(geometry), rail_flags FROM segments, dist d
        WHERE subtype = 'rail' AND coalesce(class, '') NOT IN ('tram', 'subway', 'monorail', 'funicular', 'light_rail')
          AND ST_GeometryType(geometry) = 'LINESTRING' AND ST_Intersects(geometry, d.g)""").fetchall():
        pts = [proj(lon, lat) for lon, lat in json.loads(gj)["coordinates"]]
        br = spans(flags, "is_bridge")
        pieces, mids = cut(pts, [f for a, b, _ in br for f in (a, b)])
        for piece, mid in zip(pieces, mids):
            rails.append({"pts": [[num(x), num(z)] for x, z in piece], "bridge": 1 if any(a <= mid <= b for a, b, _ in br) else 0})

    # ---- parks and playgrounds
    parks = []
    for (gj,) in c.sql("""
        SELECT ST_AsGeoJSON(geometry) FROM land_use, dist d
        WHERE ST_GeometryType(geometry) = 'POLYGON' AND ST_Intersects(geometry, d.g)""").fetchall():
        ring = json.loads(gj)["coordinates"][0]
        parks.append([[num(x), num(z)] for x, z in (proj(lon, lat) for lon, lat in ring)])

    # ---- bus stops, stations, airports, hills
    stops = []
    for name, name_en, cls, lon, lat in c.sql("""
        SELECT name, name_en, class, ST_X(ST_Centroid(geometry)), ST_Y(ST_Centroid(geometry)) FROM infrastructure, dist d
        WHERE ST_Within(ST_Centroid(geometry), d.g)""").fetchall():
        x, z = proj(lon, lat)
        nm = name_en or name
        if cls in ("bus_stop", "bus_station"):
            stops.append({"name": nm, "kind": "station" if cls == "bus_station" else "bus", "p": [num(x), num(z)]})
        elif nm:
            places.append({"name": nm, "kind": "railway station" if cls == "railway_station" else "airport", "p": [round(x), round(z)]})
    for name, name_en, ele, lon, lat in c.sql("""
        SELECT name, name_en, elevation, ST_X(geometry), ST_Y(geometry) FROM peaks, dist d
        WHERE ST_GeometryType(geometry) = 'POINT' AND ST_Within(geometry, d.g)""").fetchall():
        x, z = proj(lon, lat)
        p = {"name": name_en or name, "kind": "hill", "p": [round(x), round(z)]}
        if ele:
            p["ele"] = ele
        places.append(p)

    # ---- old fort and town walls (OpenStreetMap barrier=city_wall), for the towns
    walls = {t["slug"]: [] for t in towns}
    for (gj,) in c.sql("SELECT ST_AsGeoJSON(geometry) FROM walls, dist d WHERE ST_GeometryType(geometry) = 'LINESTRING' AND ST_Intersects(geometry, d.g)").fetchall():
        pts = [proj(lon, lat) for lon, lat in json.loads(gj)["coordinates"]]
        t = town_of(pts)
        if t:
            walls[t["slug"]].append([[num(x - t["p"][0]), num(z - t["p"][1])] for x, z in pts])

    for t in towns:
        t["streets"] = len(streets[t["slug"]])
        write_json(f"towns/{t['slug']}.roads.json", {"name": t["name"], "roads": streets[t["slug"]], "walls": walls[t["slug"]]})
    out = {"name": CFG["name"], "center": CENTER, "bbox": BBOX, "release": RELEASE, "towns": towns, "roads": roads, "rails": rails, "parks": parks, "places": places, "transit": {"stops": stops}}
    f, mb = write_json("kutch.json", out)

    def n(prefix):
        return sum(1 for r in roads if r["type"].startswith(prefix))

    km = sum(math.hypot(r["pts"][i][0] - r["pts"][i - 1][0], r["pts"][i][1] - r["pts"][i - 1][1]) for r in roads for i in range(1, len(r["pts"]))) / 1000
    log(f"roads {len(roads):,} ({km:,.0f} km): motorway {n('motorway')}, trunk {n('trunk')}, primary {n('primary')}, secondary {n('secondary')}, tertiary {n('tertiary')}, unclassified {n('unclassified')}; "
        f"{sum(1 for r in roads if r.get('bridge'))} bridges, {sum(1 for r in roads if r['oneway'])} one-way")
    log(f"rails {len(rails)}, parks {len(parks)}, places {len(places)}, bus stops {len(stops)}")
    log("town streets: " + ", ".join(f"{t['name']} {t['streets']}" for t in towns))
    log("fort and town walls: " + (", ".join(f"{t['name']} {len(walls[t['slug']])}" for t in towns if walls[t["slug"]]) or "none"))
    log(f"wrote {f}: {mb:.1f} MB")


if __name__ == "__main__":
    main()
