"""Hills for the whole district: how far the ground stands above the plain around it.

Kutch is mostly flat, and the map draws it flat. But there are many hills: Dhinodhar, the
Katrol range south of Bhuj, Habo, Jhura, the Kalo Dungar range, the hills of Khadir and Wagad.
This script works out, every 100 m across the district, the height of the ground above the
"plain" near it. Where that is zero (most of the district) nothing changes. Where it is not,
the app raises the ground, and the roads, houses and trees stand on it.

How the height above the plain is found, from the elevation above sea level:
  1. the plain: the ground with everything narrower than 6 km taken off (lowest value within
     3 km, then the highest of those within 3 km: a morphological "opening"). A slope or a
     wide plateau stays in the plain, so a town on sloping ground is not lifted or tilted;
     a hill or ridge a few kilometres wide is what remains.
  2. the hill: elevation minus plain. Under 8 m is dropped (noise from roofs and trees, and
     gently rolling land), with a soft step up to 20 m.
  3. no hills in the sea, on lakes, or outside the district.

Elevation: Terrain Tiles on AWS Open Data (Mapzen "terrarium" tiles; in India they come from
NASA SRTM, about 30 m between samples). Free, with no account.

Output: public/data/relief/<ix>_<iz>.bin.gz, one gzipped file for each square of 20 km that has
hills: 201 x 201 heights in decimetres (16-bit, little-endian, row by row from the north),
and public/data/relief/index.json. The two fine hills of scripts/fetch_terrain.py sit on top.

Run after fetch_land.py:   .venv/bin/python scripts/fetch_relief.py     (needs numpy, pillow)
"""
import gzip
import json
import math
import os
import shutil
import urllib.request

import numpy as np
from PIL import Image, ImageDraw

from common import BBOX, CENTER, DATA, HERE, K, R, log, proj

ZOOM = 11  # 70 m per pixel here
STEP = 100  # metres between grid points
TILE = 20000  # metres: the same squares as the road tiles of the app
CACHE = os.path.join(HERE, "cache", "terrain")
PLAIN_R = 30  # grid points: hills and ridges up to 6 km wide stand above the plain
SMOOTH_R = 4  # grid points: the plain is smoothed a little


def tile_image(tx, ty):
    f = os.path.join(CACHE, f"{ZOOM}_{tx}_{ty}.png")
    if not os.path.exists(f):
        os.makedirs(CACHE, exist_ok=True)
        req = urllib.request.Request(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{ZOOM}/{tx}/{ty}.png", headers={"User-Agent": "kutch-3d-map/1.0"})
        with urllib.request.urlopen(req, timeout=60) as res, open(f, "wb") as out:
            out.write(res.read())
    a = np.asarray(Image.open(f).convert("RGB"), dtype=np.float32)
    return a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768


def window(a, r, pick):
    """Lowest (pick=np.minimum) or highest (np.maximum) value within r cells: a square window."""
    for axis in (0, 1):
        out = a.copy()
        for s in range(1, r + 1):
            lo = np.roll(a, s, axis)
            hi = np.roll(a, -s, axis)
            # do not wrap round the edges
            if axis == 0:
                lo[:s, :] = a[:s, :]
                hi[-s:, :] = a[-s:, :]
            else:
                lo[:, :s] = a[:, :s]
                hi[:, -s:] = a[:, -s:]
            pick(out, lo, out=out)
            pick(out, hi, out=out)
        a = out
    return a


def box_blur(a, r):
    """Mean over a square of (2r+1) cells, with the edges repeated."""
    p = np.pad(a, r, mode="edge").astype(np.float64)
    c = p.cumsum(0).cumsum(1)
    c = np.pad(c, ((1, 0), (1, 0)))
    n = 2 * r + 1
    return ((c[n:, n:] - c[:-n, n:] - c[n:, :-n] + c[:-n, :-n]) / (n * n)).astype(np.float32)


def main():
    # the grid: whole 20 km squares that cover the district box, in district metres
    x_w, z_n = proj(BBOX["west"], BBOX["north"])
    x_e, z_s = proj(BBOX["east"], BBOX["south"])
    ix0, ix1 = math.floor(x_w / TILE), math.floor(x_e / TILE)
    iz0, iz1 = math.floor(z_n / TILE), math.floor(z_s / TILE)
    X0, Z0 = ix0 * TILE, iz0 * TILE
    nx, nz = (ix1 - ix0 + 1) * (TILE // STEP) + 1, (iz1 - iz0 + 1) * (TILE // STEP) + 1
    xs = X0 + np.arange(nx) * STEP
    zs = Z0 + np.arange(nz) * STEP

    # elevation above sea level at every grid point, from a mosaic of the tiles
    lon = CENTER["lon"] + np.degrees(xs / (R * K))
    lat = CENTER["lat"] - np.degrees(zs / R)
    n = 2 ** ZOOM
    fx = (lon + 180) / 360 * n
    fy = (1 - np.arcsinh(np.tan(np.radians(lat))) / np.pi) / 2 * n
    tx0, tx1, ty0, ty1 = int(fx.min()), int(fx.max()), int(fy.min()), int(fy.max())
    log(f"elevation tiles: {(tx1 - tx0 + 1) * (ty1 - ty0 + 1)} at zoom {ZOOM}…")
    mosaic = np.zeros(((ty1 - ty0 + 1) * 256 + 1, (tx1 - tx0 + 1) * 256 + 1), dtype=np.float32)
    for ty in range(ty0, ty1 + 1):
        for tx in range(tx0, tx1 + 1):
            mosaic[(ty - ty0) * 256 : (ty - ty0 + 1) * 256, (tx - tx0) * 256 : (tx - tx0 + 1) * 256] = tile_image(tx, ty)
    mosaic[-1, :], mosaic[:, -1] = mosaic[-2, :], mosaic[:, -2]
    px = np.clip((fx - tx0) * 256 - 0.5, 0, mosaic.shape[1] - 2)
    py = np.clip((fy - ty0) * 256 - 0.5, 0, mosaic.shape[0] - 2)
    ix, iy = px.astype(int), py.astype(int)
    ax, ay = (px - ix)[None, :], (py - iy)[:, None]
    E = (mosaic[np.ix_(iy, ix)] * (1 - ax) + mosaic[np.ix_(iy, ix + 1)] * ax) * (1 - ay) + (mosaic[np.ix_(iy + 1, ix)] * (1 - ax) + mosaic[np.ix_(iy + 1, ix + 1)] * ax) * ay
    E = np.maximum(E, 0).astype(np.float32)  # the tiles hold sea depths too

    # where hills may be: inside the district, not on lakes
    land = json.load(open(os.path.join(DATA, "kutch-land.json")))

    def mask_of(polys, grow=0):
        img = Image.new("L", (nx, nz), 0)
        d = ImageDraw.Draw(img)
        for p in polys:
            ring = p[0]
            pts = [((ring[k] - X0) / STEP, (ring[k + 1] - Z0) / STEP) for k in range(0, len(ring), 2)]
            if len(pts) >= 3:
                d.polygon(pts, fill=255, outline=255 if grow else None, width=grow or 1)
        return np.asarray(img, dtype=np.float32) / 255

    inside = mask_of(land["district"])
    water = mask_of(land["water"] + land.get("seasonal", []) + land.get("salt", []), grow=2)

    # single wrong pixels (cranes, chimneys, gaps in the data): nothing may stand more than
    # 60 m above all four of its neighbours 200 m away
    around = np.maximum.reduce([np.roll(E, 2, 0), np.roll(E, -2, 0), np.roll(E, 2, 1), np.roll(E, -2, 1)])
    E = np.minimum(E, around + 60)

    log("the plain under the hills…")
    plain = np.minimum(box_blur(window(window(E, PLAIN_R, np.minimum), PLAIN_R, np.maximum), SMOOTH_R), E)
    hill = E - plain
    t = np.clip((hill - 8) / 12, 0, 1)
    hill = hill * (t * t * (3 - 2 * t))
    hill = box_blur(hill * inside * (1 - water), 1)
    hill[hill < 1.5] = 0  # a rise this small is not worth bending roads over

    out = os.path.join(DATA, "relief")
    shutil.rmtree(out, ignore_errors=True)
    os.makedirs(out)
    per = TILE // STEP
    tiles = {}
    for tz in range(iz0, iz1 + 1):
        for tx in range(ix0, ix1 + 1):
            j, i = (tz - iz0) * per, (tx - ix0) * per
            block = hill[j : j + per + 1, i : i + per + 1]
            if block.max() < 3:
                continue
            # gzip: a square is mostly zeros, and web hosts do not compress .bin files themselves
            with gzip.open(os.path.join(out, f"{tx}_{tz}.bin.gz"), "wb", compresslevel=9) as fh:
                fh.write(np.round(block * 10).astype("<i2").tobytes())
            tiles[f"{tx}_{tz}"] = int(round(float(block.max())))
    with open(os.path.join(out, "index.json"), "w") as fh:
        json.dump({"source": "Terrain Tiles on AWS (Mapzen; SRTM)", "size": TILE, "step": STEP, "n": per + 1, "tiles": tiles}, fh, separators=(",", ":"))

    raised = float((hill > 1).sum()) * STEP * STEP / 1e6
    mb = sum(os.path.getsize(os.path.join(out, f)) for f in os.listdir(out)) / 1e6
    log(f"hills over {raised:,.0f} km² of the district ({100 * raised / (inside.sum() * STEP * STEP / 1e6):.0f}%), highest {hill.max():.0f} m above its plain; {len(tiles)} squares of {TILE // 1000} km, {mb:.1f} MB")
    for name, la, lo in [("Dhinodhar", 23.4544, 69.3422), ("Kalo Dungar", 23.9358, 69.8236), ("Bhujia Dungar", 23.2446, 69.6865), ("Bhuj town centre", 23.2472, 69.6683), ("Gandhidham", 23.0719, 70.1317), ("White Rann", 23.8412, 69.5225)]:
        x, z = proj(lo, la)
        i, j = int(round((x - X0) / STEP)), int(round((z - Z0) / STEP))
        log(f"  {name:<18} {E[j, i]:5.0f} m above the sea, plain {plain[j, i]:5.0f} m, hill {hill[max(0, j - 3) : j + 4, max(0, i - 3) : i + 4].max():5.0f} m")
    # a picture to check by eye (not used by the app)
    v = np.clip(hill / 250, 0, 1) ** 0.6
    Image.fromarray((255 - v * 215).astype(np.uint8)).resize((nx // 3, nz // 3)).save(os.path.join(CACHE, "relief-preview.png"))


if __name__ == "__main__":
    main()
