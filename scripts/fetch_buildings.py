"""Download building footprints for the towns, and shops and places for the whole district.

Overture merges OpenStreetMap with Microsoft and Google satellite-traced building footprints.
Kutch has far too many buildings to load at once, so only the towns listed in
scripts/config.json get them: every building whose first corner lies inside the town's circle.
The app loads a town's file when the camera comes near it.

Output, in local metres (see common.py):
  public/data/towns/<slug>.json   buildings as [height, kind, x0, z0, x1, z1, ...] measured from
                                  the town centre and rounded to 0.5 m, plus its places of worship
  public/data/search.json         shops, businesses and landmarks of the district, for the search box

Run:  .venv/bin/python scripts/fetch_buildings.py            (after fetch_roads.py)
      .venv/bin/python scripts/fetch_buildings.py bhuj mandvi  (only these towns)
Each town is downloaded once into scripts/cache; delete its file there to fetch it again.
"""
import json
import math
import os
import re
import sys

from common import BBOX, CFG, DATA, K, RELEASE, R, box, cached, connect, district, log, proj, write_json

# ---- places of worship
# Overture's place categories are often wrong here: Hindu and Jain temples tagged "christian
# place of worship", and schools named "Vidya Mandir" (temple of learning). So a place counts
# only if its category says worship (or it is an uncategorised place with a temple-like name),
# and the faith is read from the name first, then from the category.
WORSHIP_CAT = re.compile(r"place of worship|religious organization", re.I)
NOT_WORSHIP = re.compile(r"vidh?ya ?mandir|vidh?yalaya?|school|college|cine|hospital|trust office|society|hall\b|vruddh?ashram|vrudh?ashram", re.I)
SIKH = re.compile(r"gurdwara|gurudwara|guru ?dwara|guru nanak|singh sabha", re.I)
CHRISTIAN = re.compile(r"church|chapel|cathedral|catholic|\bst\.? |saint |christ|assembly of god|marthoma|orthodox|pentecost|methodist|baptist|\bcsi\b|\bcni\b", re.I)
MUSLIM = re.compile(r"masjid|mosque|dargah|darga\b|eid ?gah|idgah|jamat ?khana|imambara|\bpir\b|mazar", re.I)
HINDU = re.compile(
    r"mandir|temple|derasar|jinalay|jain|tirth|dham\b|mataji|\bmata\b|\bmaa\b|mahadev|hanuman|shiv|\bram\b|krishna|ganesh|ganpati|swaminarayan|"
    r"narayan|ashapura|momai|khodiyar|chamunda|amba|jalaram|\bsai\b|shani|vishnu|laxmi|lakshmi|\bkali\b|bhavani|meldi|ravechi|dada\b|bapa\b|"
    r"\bdev\b|devi\b|ashram|samadhi|haveli|\bmath\b|akhada",
    re.I,
)
FAITHS = ["temple", "mosque", "church", "gurdwara"]  # the model the app draws: index into this list


def faith_of(name, cat):
    """0 temple, 1 mosque, 2 church, 3 gurdwara, or None when the place should not be drawn."""
    generic = not WORSHIP_CAT.search(cat)
    if NOT_WORSHIP.search(name) or (generic and cat != "place"):
        return None
    for i, rx in ((3, SIKH), (2, CHRISTIAN), (1, MUSLIM), (0, HINDU)):
        if rx.search(name):
            return i
    if generic:
        return None  # an uncategorised place needs a temple-like name
    c = cat.lower()
    if "muslim" in c:
        return 1
    if "sikh" in c:
        return 3
    if "hindu" in c or "jain" in c or "buddhist" in c:
        return 0
    return None  # "christian" without a church-like name is usually a mislabelled temple: leave it out


def edge_dist(x, z, pts):
    """Distance from a point to a polygon outline (0 if inside)."""
    inside, best = False, 1e9
    xj, zj = pts[-1]
    for xi, zi in pts:
        if (zi > z) != (zj > z) and x < (xj - xi) * (z - zi) / (zj - zi) + xi:
            inside = not inside
        dx, dz = xi - xj, zi - zj
        t = max(0.0, min(1.0, ((x - xj) * dx + (z - zj) * dz) / ((dx * dx + dz * dz) or 1)))
        best = min(best, math.hypot(x - xj - t * dx, z - zj - t * dz))
        xj, zj = xi, zi
    return 0.0 if inside else best


def ring_area(pts):
    return abs(sum(x0 * z1 - x1 * z0 for (x0, z0), (x1, z1) in zip(pts, pts[1:] + pts[:1]))) / 2


def town_box(t):
    """The latitude / longitude box around a town's circle."""
    dlat = math.degrees(t["r"] / R)
    dlon = math.degrees(t["r"] / (R * K))
    return dict(south=t["lat"] - dlat, north=t["lat"] + dlat, west=t["lon"] - dlon, east=t["lon"] + dlon)


def half(v):
    v = round(v * 2) / 2
    return int(v) if v == int(v) else v


def main():
    info = json.load(open(os.path.join(DATA, "kutch.json")))
    towns = info["towns"]
    only = set(sys.argv[1:])
    c = connect()
    district(c)

    # ---- shops and places of the whole district
    cached(c, "places", "theme=places/type=place",
           f"{box(BBOX)} AND confidence > 0.35 AND names.primary IS NOT NULL AND coalesce(operating_status, 'open') <> 'permanently_closed'",
           "geometry, names.primary AS name, coalesce(taxonomy.primary, basic_category) AS cat, addresses[1].freeform AS addr, addresses[1].postcode AS pin, confidence")
    places = []
    for name, cat, addr, pin, lon, lat in c.sql("""
        SELECT name, cat, addr, pin, ST_X(geometry), ST_Y(geometry) FROM places, dist d WHERE ST_Within(geometry, d.g)""").fetchall():
        x, z = proj(lon, lat)
        places.append({"name": name.strip(), "cat": (cat or "place").replace("_", " "), "addr": (addr or "").strip(), "pin": pin or "", "p": [round(x), round(z)]})
    f, mb = write_json("search.json", {"release": RELEASE, "places": places})
    log(f"places {len(places):,} -> {f} ({mb:.1f} MB)")

    # ---- buildings, town by town
    total = 0
    for i, t in enumerate(towns):
        if only and t["slug"] not in only:
            continue
        view = cached(c, f"buildings-{t['slug']}-{t['r']}", "theme=buildings/type=building", f"{box(town_box(t))} AND coalesce(is_underground, false) = false",
                      "geometry, height, num_floors, class")
        cx, cz = t["p"]
        earlier = towns[:i]
        out = []
        for g, height, floors, cls in c.sql(f"SELECT ST_AsGeoJSON(geometry), height, num_floors, class FROM {view}").fetchall():
            geom = json.loads(g)
            polys = [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"] if geom["type"] == "MultiPolygon" else []
            for poly in polys:
                ring = [proj(lon, lat) for lon, lat in poly[0]]
                if len(ring) < 4:
                    continue
                x0, z0 = ring[0]
                if math.hypot(x0 - cx, z0 - cz) > t["r"]:
                    continue
                # where two circles overlap, the building belongs to the town listed first
                if any(math.hypot(x0 - e["p"][0], z0 - e["p"][1]) <= e["r"] for e in earlier):
                    continue
                h = height or (floors * 3.2 + 0.6 if floors else 0)
                out.append([round(h or 0, 1), cls or "", *[half(v) for x, z in ring for v in (x - cx, z - cz)]])
        worship = []
        for p in places:
            if math.hypot(p["p"][0] - cx, p["p"][1] - cz) >= t["r"]:
                continue
            fa = faith_of(p["name"], p["cat"])
            if fa is not None:
                worship.append({"name": p["name"], "cat": FAITHS[fa], "t": fa, "p": [p["p"][0] - cx, p["p"][1] - cz]})

        # landmark buildings from scripts/config.json: the biggest footprint at the spot becomes
        # a museum, palace or temple, so the app can draw it differently from the houses around it
        marks = []
        for lm in CFG.get("landmarks", []):
            lx, lz = proj(lm["lon"], lm["lat"])
            lx, lz = lx - cx, lz - cz
            if math.hypot(lx, lz) >= t["r"]:
                continue
            # candidates: footprints of 200 m² or more within 40 m of the spot. One that holds the
            # spot wins; otherwise a temple takes the nearest, a museum or palace the largest
            cands = []
            for bi, b in enumerate(out):
                if abs(b[2] - lx) > 250 or abs(b[3] - lz) > 250:
                    continue
                pts = [(b[k], b[k + 1]) for k in range(2, len(b), 2)]
                a = ring_area(pts)
                d = edge_dist(lx, lz, pts) if a >= 200 else 1e9
                if d <= 40:
                    cands.append((d, a, bi))
            if not cands:
                log(f"    no building found for {lm['name']}")
                continue
            holding = [c for c in cands if c[0] == 0]
            if holding:
                _, best_area, best = max(holding, key=lambda c: c[1])
            elif lm["kind"] in FAITHS:
                _, best_area, best = min(cands)
            else:
                _, best_area, best = max(cands, key=lambda c: c[1])
            out[best][1] = lm["kind"]
            if lm.get("floors"):
                out[best][0] = round(lm["floors"] * 3.2 + 0.9, 1)
            mark = {"name": lm["name"], "kind": lm["kind"], "i": best, "area": round(best_area)}
            if lm.get("tower"):
                mark["tower"] = lm["tower"]  # a clock tower this many metres tall (Prag Mahal: 45 m)
            marks.append(mark)
            # a landmark temple needs no second, smaller temple from the places list on top of it
            worship = [w for w in worship if math.hypot(w["p"][0] - lx, w["p"][1] - lz) > 45]
            # "blocks": the other large footprints within that many metres are parts of the same landmark
            # "ponds": irregular mid-size footprints within that many metres, on the landmark's side of the
            #          hill, are the walled reservoirs of a memorial park (Smritivan has 50 check dams)
            if lm.get("blocks") or lm.get("ponds"):
                hill = min(CFG.get("hills", []), key=lambda h: math.hypot(*(a - b for a, b in zip(proj(h["lon"], h["lat"]), proj(lm["lon"], lm["lat"])))), default=None)
                ridge_z = proj(hill["lon"], hill["lat"])[1] - cz if hill else None
                # only inside the park the landmark stands in, if the map has one (Smritivan is a mapped park)
                park = next((ring for ring in info["parks"] if edge_dist(lx + cx, lz + cz, [tuple(q) for q in ring]) == 0), None)
                park = [(q[0] - cx, q[1] - cz) for q in park] if park else None
                for bi, b in enumerate(out):
                    if bi == best or b[1]:
                        continue
                    pts = [(b[k], b[k + 1]) for k in range(2, len(b), 2)]
                    bx, bz = sum(q[0] for q in pts) / len(pts), sum(q[1] for q in pts) / len(pts)
                    if park and edge_dist(bx, bz, park) > 0:
                        continue
                    dist, a = math.hypot(bx - lx, bz - lz), ring_area(pts)
                    if lm.get("blocks") and dist <= lm["blocks"] and a >= 300:
                        b[1], b[0] = lm["kind"], round(lm.get("floors", 2) * 3.2 + 0.9, 1)
                        marks.append({"name": lm["name"], "kind": lm["kind"], "i": bi, "area": round(a), "part": True})
                    elif lm.get("ponds") and dist <= lm["ponds"] and 200 <= a <= 1000 and len(pts) >= 9 and (ridge_z is None or (bz > ridge_z) == (lz > ridge_z)):
                        b[1], b[0] = "reservoir", 4.1
                        marks.append({"name": lm["name"] + " reservoir", "kind": "reservoir", "i": bi, "area": round(a), "part": True})

        f, mb = write_json(f"towns/{t['slug']}.json", {"name": t["name"], "release": RELEASE, "buildings": out, "worship": worship, "landmarks": marks})
        total += len(out)
        parts = sum(1 for m in marks if m.get("part"))
        log(f"  {t['name']:<18} {len(out):>7,} buildings, {len(worship)} places of worship, landmarks: " + (", ".join(f"{m['name']} ({m['area']} m²)" for m in marks if not m.get("part")) or "none") + (f" + {parts} blocks and ponds" if parts else ""))
    log(f"buildings {total:,} in {len(only) or len(towns)} towns")


if __name__ == "__main__":
    main()
