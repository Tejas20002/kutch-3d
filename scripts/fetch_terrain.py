"""Real ground heights for the hills listed under "hills" in scripts/config.json.

The map is flat, which is right for most of Kutch. A hill in a town is the exception:
Bhujia Dungar in Bhuj rises about 110 m, with the Bhujia Fort wall on its ridge and the
Smritivan Earthquake Memorial on its southern slope. For each hill this script builds a
grid of heights, which the app uses to raise the ground, the buildings, the paths and the
trees there.

Elevation: Terrain Tiles on AWS Open Data (Mapzen "terrarium" tiles; in India they are built
from NASA SRTM, about 30 m between samples). Free, with no account.

What is stored is the height above the land around the hill, not above the sea:
  - the "base" is the ground level on a circle around the hill, blended across the inside
  - heights under 2 m are dropped (noise from roofs and trees), and the edge fades to zero
  - if the config gives the hill's real height ("top"), the hill is stretched to it, because
    the coarse data flattens narrow ridges

Output: public/data/terrain/<hill>.json, measured from the centre of the hill's town.
Run after fetch_roads.py:   .venv/bin/python scripts/fetch_terrain.py     (needs pillow)
"""
import json
import math
import os
import urllib.request

from PIL import Image

from common import CENTER, CFG, DATA, HERE, K, R, log, proj, slug, write_json

ZOOM = 14  # 8.8 m per pixel here; the source data is coarser
STEP = 20  # metres between grid points (a hill can set its own "step" in the config)
CACHE = os.path.join(HERE, "cache", "terrain")


def unproj(x, z):
    return CENTER["lon"] + math.degrees(x / (R * K)), CENTER["lat"] - math.degrees(z / R)


def tile_xy(lon, lat):
    n = 2 ** ZOOM
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


_tiles = {}


def pixel(tx, ty, px, py):
    """Elevation in metres at pixel (px, py) of a tile; pixels past the edge come from the next tile."""
    tx, px = tx + px // 256, px % 256
    ty, py = ty + py // 256, py % 256
    if (tx, ty) not in _tiles:
        f = os.path.join(CACHE, f"{ZOOM}_{tx}_{ty}.png")
        if not os.path.exists(f):
            os.makedirs(CACHE, exist_ok=True)
            req = urllib.request.Request(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{ZOOM}/{tx}/{ty}.png", headers={"User-Agent": "kutch-3d-map/1.0"})
            with urllib.request.urlopen(req, timeout=60) as res, open(f, "wb") as out:
                out.write(res.read())
        _tiles[(tx, ty)] = Image.open(f).convert("RGB").load()
    r, g, b = _tiles[(tx, ty)][px, py]
    return r * 256 + g + b / 256 - 32768


def elevation(x, z):
    """Elevation above sea level at a point given in district metres (bilinear between pixels)."""
    fx, fy = tile_xy(*unproj(x, z))
    fx, fy = fx * 256 - 0.5, fy * 256 - 0.5
    ix, iy = math.floor(fx), math.floor(fy)
    ax, ay = fx - ix, fy - iy
    tx, ty, px, py = ix // 256, iy // 256, ix % 256, iy % 256
    e = [pixel(tx, ty, px + dx, py + dy) for dy in (0, 1) for dx in (0, 1)]
    return (e[0] * (1 - ax) + e[1] * ax) * (1 - ay) + (e[2] * (1 - ax) + e[3] * ax) * ay


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def main():
    info = json.load(open(os.path.join(DATA, "kutch.json")))
    for hill in CFG.get("hills", []):
        hs = slug(hill["name"])
        town = next((t for t in info["towns"] if hs in t.get("hills", [])), None)
        if not town:
            log(f"{hill['name']}: not inside a town circle (run fetch_roads.py first)")
            continue
        hx, hz = proj(hill["lon"], hill["lat"])
        r = hill["r"]
        if math.hypot(hx - town["p"][0], hz - town["p"][1]) + r > town["r"]:
            log(f"{hill['name']}: its circle reaches outside the circle of {town['name']}; roads there would be buried. Make the town circle bigger.")
        STEP = hill.get("step", 20)
        n = int(2 * r / STEP) + 1
        gx = [hx - r + i * STEP for i in range(n)]
        gz = [hz - r + j * STEP for j in range(n)]

        # the land around the hill: elevations on the circle, blended across the inside
        ring = [(hx + math.cos(a) * r, hz + math.sin(a) * r) for a in (k * math.pi / 36 for k in range(72))]
        ring_e = [elevation(x, z) for x, z in ring]
        ring_e = [sum(ring_e[(k + d) % 72] for d in (-2, -1, 0, 1, 2)) / 5 for k in range(72)]
        # "base": "low" in the config: for a hill in a range, where the circle crosses other high
        # ground. The base is then the plain (the lowest tenth of the circle), and the edge of the
        # circle fades out over a wider band.
        low = hill.get("base") == "low"
        if low:
            plain = sorted(ring_e)[7] + 8
            ring_e = [min(e, plain) for e in ring_e]
        fade = 0.3 if low else 0.14

        def base(x, z):
            wsum = esum = 0.0
            for (rx, rz), e in zip(ring, ring_e):
                w = 1.0 / ((x - rx) ** 2 + (z - rz) ** 2 + 400.0)
                wsum += w
                esum += w * e
            return esum / wsum

        H = [[0.0] * n for _ in range(n)]
        for j, z in enumerate(gz):
            for i, x in enumerate(gx):
                d = math.hypot(x - hx, z - hz)
                if d >= r:
                    continue
                h = elevation(x, z) - base(x, z)
                H[j][i] = max(0.0, h) * smooth((h - 2) / 7) * (1 - smooth((d - (1 - fade) * r) / (fade * r)))

        # one light blur over the grid
        B = [[sum(H[min(n - 1, max(0, j + dj))][min(n - 1, max(0, i + di))] for dj in (-1, 0, 1) for di in (-1, 0, 1)) / 9 for i in range(n)] for j in range(n)]
        top = max((B[j][i], i, j) for j in range(n) for i in range(n))
        # "top" in the config: the real height of the hill above the town. The elevation data is
        # coarse and flattens a narrow ridge (Bhujia Dungar comes out at 106 m; it is about 150 m),
        # so the whole hill is stretched to reach it.
        if hill.get("top") and top[0] > 1:
            k = hill["top"] / top[0]
            B = [[v * k for v in row] for row in B]
            top = (top[0] * k, top[1], top[2])
        ox, oz = town["p"]
        out = {
            "name": hill["name"],
            "viewpoint": hill.get("viewpoint"),
            "source": "Terrain Tiles on AWS (Mapzen; SRTM)",
            "x0": round(gx[0] - ox, 1),
            "z0": round(gz[0] - oz, 1),
            "step": STEP,
            "n": n,
            "peak": [round(gx[top[1]] - ox, 1), round(gz[top[2]] - oz, 1), round(top[0], 1)],
            "h": [round(v * 10) for row in B for v in row],  # decimetres, row by row from the north
        }
        f, mb = write_json(f"terrain/{hs}.json", out)
        lon, lat = unproj(gx[top[1]], gz[top[2]])
        raised = sum(1 for row in B for v in row if v > 1)
        log(f"{hill['name']} ({town['name']}): {n}x{n} grid, top {top[0]:.0f} m above the town at {lat:.5f}, {lon:.5f}; {raised * STEP * STEP / 1e6:.2f} km² raised; {mb * 1000:.0f} kB")


if __name__ == "__main__":
    main()
