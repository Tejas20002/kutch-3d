// The whole district, built once in the worker:
//  - flat map layers: land, the district itself, land cover, the Rann, lakes and rivers
//  - the main roads outside the towns as real-width ribbons, in 20 km tiles
//  - "map lines": every main road, railway and the district border again as thin lines whose
//    width is set in screen pixels, so the network stays readable from 300 km up
//  - the road pieces, parks and bus stops that fall inside each town, kept for the town builds
import * as THREE from 'three'
import { ROAD_STYLE, Y, buf, makeGeo, addRibbon, addCurb, addPoly, addDeck, addBox, normals, offsetLine, makeRoadGrid, computeElevation, cumOf, unflat, densify } from './geometry.js'

// Colours of the flat layers (sRGB). The land cover classes come from satellite data.
const C = (hex) => new THREE.Color(hex)
const LAND_OUTSIDE = C('#a9a595') // land beyond Kutch: muted, so the district stands out
const LAND_DISTRICT = C('#d6c8a3')
const COVER = { barren: C('#d9cca7'), grass: C('#c6c18d'), crop: C('#b5c187'), shrub: C('#aba979'), wetland: C('#b6c0aa'), forest: C('#7f9a60'), mangrove: C('#517b4c') }
const COVER_ORDER = ['barren', 'grass', 'crop', 'shrub', 'wetland', 'forest', 'mangrove']
const URBAN = C('#c4b5a3')
const WET = { tidal: C('#c8c1ad'), marsh: C('#bac3aa'), rann: C('#f6f3ea'), mangrove: C('#517b4c') }
const SEASONAL = C('#d9e4e3') // shallow water that dries to salt
const SALT_PAN = C('#e3e9e8')
const PARK = C('#8fae68')
const RIVER_W = { river: 22, canal: 9, stream: 5 }

const ROAD_TILE = 20000

// Douglas-Peucker: indices of the points to keep
function simplifyIdx(pts, tol) {
  const n = pts.length
  if (n < 3) return pts.map((_, i) => i)
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack = [[0, n - 1]]
  const t2 = tol * tol
  while (stack.length) {
    const [a, b] = stack.pop()
    const ax = pts[a][0], az = pts[a][1], dx = pts[b][0] - ax, dz = pts[b][1] - az, l2 = dx * dx + dz * dz || 1
    let md = 0, mi = -1
    for (let i = a + 1; i < b; i++) {
      const t = Math.max(0, Math.min(1, ((pts[i][0] - ax) * dx + (pts[i][1] - az) * dz) / l2))
      const ex = pts[i][0] - ax - t * dx, ez = pts[i][1] - az - t * dz
      const d = ex * ex + ez * ez
      if (d > md) (md = d), (mi = i)
    }
    if (md > t2) (keep[mi] = 1), stack.push([a, mi], [mi, b])
  }
  const out = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i)
  return out
}

// Growable buffer for map lines: a centre point and a sideways unit vector per vertex
class LineBuf {
  constructor() {
    this.pos = new Float32Array(3 * 4096)
    this.side = new Int8Array(2 * 4096)
    this.n = 0 // vertices
  }
  push(x, y, z, sx, sz) {
    if (this.n * 3 + 3 > this.pos.length) {
      const p = new Float32Array(this.pos.length * 2), s = new Int8Array(this.side.length * 2)
      p.set(this.pos), s.set(this.side)
      ;(this.pos = p), (this.side = s)
    }
    this.pos[this.n * 3] = x; this.pos[this.n * 3 + 1] = y; this.pos[this.n * 3 + 2] = z
    this.side[this.n * 2] = Math.round(sx * 127); this.side[this.n * 2 + 1] = Math.round(sz * 127)
    this.n++
  }
  add(pts, y, hs) {
    if (pts.length < 2) return
    const N = normals(pts)
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], na = N[i], nb = N[i + 1]
      const ya = y + (hs ? hs[i] : 0), yb = y + (hs ? hs[i + 1] : 0)
      this.push(a[0], ya, a[1], na[0], na[1]); this.push(a[0], ya, a[1], -na[0], -na[1]); this.push(b[0], yb, b[1], -nb[0], -nb[1])
      this.push(a[0], ya, a[1], na[0], na[1]); this.push(b[0], yb, b[1], -nb[0], -nb[1]); this.push(b[0], yb, b[1], nb[0], nb[1])
    }
  }
  done() {
    return { pos: this.pos.slice(0, this.n * 3), side: this.side.slice(0, this.n * 2) }
  }
}

// Cut every road where it enters or leaves a town circle. Returns pieces with `town` set to
// the town's index, or -1 outside all towns. Heights (flyover ramps) are cut along with them.
function splitByTowns(roads, towns) {
  const townAt = (x, z) => {
    for (let i = 0; i < towns.length; i++) {
      const t = towns[i]
      if ((x - t.p[0]) ** 2 + (z - t.p[1]) ** 2 < t.r * t.r) return i
    }
    return -1
  }
  // where the segment a->b crosses the circle of town t (0..1 along the segment)
  const crossing = (a, b, t) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], fx = a[0] - t.p[0], fz = a[1] - t.p[1]
    const A = dx * dx + dz * dz, B = 2 * (fx * dx + fz * dz), Cc = fx * fx + fz * fz - t.r * t.r
    const disc = B * B - 4 * A * Cc
    if (A === 0 || disc < 0) return 0.5
    const s = Math.sqrt(disc), t1 = (-B - s) / (2 * A), t2 = (-B + s) / (2 * A)
    return t1 > 0 && t1 < 1 ? t1 : t2 > 0 && t2 < 1 ? t2 : 0.5
  }
  const out = []
  for (const r of roads) {
    const pts = r.pts, h = r.h
    let town = townAt(pts[0][0], pts[0][1])
    let cur = { pts: [pts[0]], h: h ? [h[0]] : null }
    const flush = () => {
      if (cur.pts.length > 1) out.push({ ...r, pts: cur.pts, h: cur.h && cur.h.some((v) => v > 0.05) ? Float32Array.from(cur.h) : null, town })
    }
    for (let i = 1; i < pts.length; i++) {
      const next = townAt(pts[i][0], pts[i][1])
      if (next !== town) {
        const circle = towns[town >= 0 ? town : next]
        const f = crossing(pts[i - 1], pts[i], circle)
        const q = [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f]
        const qh = h ? h[i - 1] + (h[i] - h[i - 1]) * f : 0
        cur.pts.push(q)
        if (cur.h) cur.h.push(qh)
        flush()
        cur = { pts: [q], h: h ? [qh] : null }
        town = next
      }
      cur.pts.push(pts[i])
      if (cur.h) cur.h.push(h[i])
    }
    flush()
  }
  return out
}

// `ground(x, z)`: the height of the hills above the flat map (scripts/fetch_relief.py), or null.
export function buildDistrict(data, { lite = false, ground = null } = {}) {
  const land = data.land
  // A line laid over the hills: points every `step` metres with the ground height at each,
  // or null where the line stays on flat ground. `clear` lifts it a little off the surface,
  // which bends between the points.
  const drape = (pts, step, clear = 0.5) => {
    if (!ground) return null
    const dense = densify(pts, step)
    const g = dense.map((q) => ground(q[0], q[1]))
    return g.some((v) => v > 0.15) ? { pts: dense, g: g.map((v) => v + clear) } : null
  }
  const towns = data.towns
  const townAtPoint = (x, z) => towns.findIndex((t) => (x - t.p[0]) ** 2 + (z - t.p[1]) ** 2 < t.r * t.r)

  // ---------- flat map layers. They are drawn in this order without a depth test, so they
  // can all lie on the ground and never flicker against each other, at any zoom.
  const landB = buf(), districtB = buf(), coverB = buf(), urbanB = buf(), wetB = buf(), waterB = buf()
  for (const p of land.land) addPoly(landB, p, 0, LAND_OUTSIDE)
  for (const p of land.district) addPoly(districtB, p, 0, LAND_DISTRICT)
  for (const k of COVER_ORDER) for (const p of land.cover[k] || []) addPoly(coverB, p, 0, COVER[k])
  for (const p of land.cover.urban || []) addPoly(urbanB, p, 0, URBAN)
  for (const k of ['tidal', 'marsh', 'rann', 'mangrove']) for (const p of land.wet[k] || []) addPoly(wetB, p, 0, WET[k])
  for (const p of land.seasonal || []) addPoly(wetB, p, 0, SEASONAL)
  for (const p of land.salt || []) addPoly(wetB, p, 0, SALT_PAN)
  for (const p of land.water) addPoly(waterB, p, 0)
  const rivers = land.rivers.map((r) => ({ ...r, pts: unflat(r.pts) }))
  for (const r of rivers) addRibbon(waterB, r.pts, RIVER_W[r.k] || 6, 0)

  // parks: inside a town they belong to the town build, elsewhere they join the cover layer
  const townParks = towns.map(() => [])
  for (const ring of data.parks) {
    const t = townAtPoint(ring[0][0], ring[0][1])
    if (t >= 0) townParks[t].push(ring.map((q) => [q[0] - towns[t].p[0], q[1] - towns[t].p[1]]))
    else addPoly(coverB, [ring.flat()], 0, PARK)
  }

  // ---------- roads. Flyover heights first, over the whole network (ramps follow the roads
  // that lead up to a bridge), then cut at the town circles.
  const { H } = computeElevation({ roads: data.roads, rails: data.rails, rivers: rivers.map((r) => r.pts), water: land.water.map((p) => unflat(p[0])) })
  data.roads.forEach((r, i) => (r.h = H.get(i) || null))
  const pieces = splitByTowns(data.roads, towns)

  const townRoads = towns.map(() => [])
  const tiles = new Map()
  const tileOf = (x, z) => {
    const k = Math.floor(x / ROAD_TILE) + ',' + Math.floor(z / ROAD_TILE)
    let t = tiles.get(k)
    if (!t) tiles.set(k, (t = { major: buf(), minor: buf(), marks: buf(), solid: buf(), spans: [], x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }))
    return t
  }
  const grow = (T, pts) => {
    for (const [x, z] of pts) (T.x0 = Math.min(T.x0, x)), (T.x1 = Math.max(T.x1, x)), (T.z0 = Math.min(T.z0, z)), (T.z1 = Math.max(T.z1, z))
  }
  const asphalt = C('#45474c'), white = C('#e9e7e1'), divider = C('#c9c4ba')
  const groundGrid = makeRoadGrid(60)
  const majorRoads = []
  const decks = []
  let roadKm = 0
  for (const r of pieces) {
    const st = ROAD_STYLE[r.type] || { w: 4 }
    const w = r.w || st.w
    const len = cumOf(r.pts).pop()
    if (r.town >= 0) {
      const t = towns[r.town]
      townRoads[r.town].push({ ...r, pts: r.pts.map((q) => [q[0] - t.p[0], q[1] - t.p[1]]) })
      if (!r.h) groundGrid.add(r.pts, w / 2)
      continue
    }
    if (len < 1) continue
    roadKm += len / 1000
    const T = tileOf(r.pts[0][0], r.pts[0][1])
    grow(T, r.pts)
    const h = r.h
    // over the hills the road follows the ground (a flyover keeps its own heights)
    const d = h ? null : drape(r.pts, 25)
    if (d) r.pts = d.pts
    const lift = (y) => (h ? Array.from(h, (v) => v + y) : d ? d.g.map((v) => v + y) : y)
    if (h) decks.push([T, r.pts, w, h, st.major ? Y.major : Y.minor])
    else groundGrid.add(r.pts, w / 2)
    if (st.major) {
      const start = T.major.n / 9
      addRibbon(T.major, r.pts, w, lift(Y.major), asphalt)
      T.spans.push([start, T.major.n / 9, majorRoads.length])
      const hasMedian = !r.oneway && !r.type.endsWith('_link') && w >= 11
      if (!lite) {
        addRibbon(T.marks, offsetLine(r.pts, w / 2 - 0.5), 0.2, lift(Y.marking), white)
        addRibbon(T.marks, offsetLine(r.pts, -(w / 2 - 0.5)), 0.2, lift(Y.marking), white)
      }
      if (hasMedian) addCurb(T.solid, r.pts, 1.2, lift(Y.median), 0.35, divider)
      majorRoads.push({ name: r.name, ref: r.ref || null, type: r.type, lanes: r.oneway ? Math.max(1, Math.round(w / 3.5)) : Math.max(1, Math.floor(w / 2 / 3.4)) })
    } else addRibbon(T.minor, r.pts, w, lift(Y.minor), C('#4b4d52'))
  }
  for (const [T, pts, w, h, y] of decks) addDeck(T.solid, pts, w, h, y, (x, z) => groundGrid.onRoad(x, z, 1.2))

  // railways: ballast bed with two steel rails
  const ballast = C('#8b8378'), steel = C('#6d6f73')
  for (const rail of data.rails) {
    if (rail.pts.length < 2) continue
    const T = tileOf(rail.pts[0][0], rail.pts[0][1])
    grow(T, rail.pts)
    const d = drape(rail.pts, 25, 0.3)
    const pts = d ? d.pts : rail.pts
    addRibbon(T.marks, pts, 3.4, d ? d.g.map((v) => v + 0.4) : 0.4, ballast)
    if (!lite) for (const o of [0.72, -0.72]) addRibbon(T.marks, offsetLine(pts, o), 0.12, d ? d.g.map((v) => v + 0.46) : 0.46, steel)
  }

  // bus stops: in a town they go to the town build, elsewhere a small shelter by the road
  const townStops = towns.map(() => [])
  const stopRoof = C('#e67e22'), post = C('#5d6d7e')
  for (const s of data.transit?.stops || []) {
    const [x, z] = s.p
    const t = townAtPoint(x, z)
    if (t >= 0) {
      townStops[t].push({ ...s, p: [x - towns[t].p[0], z - towns[t].p[1]] })
      continue
    }
    const T = tileOf(x, z)
    grow(T, [[x - 3, z - 3], [x + 3, z + 3]])
    const gy = ground ? ground(x, z) : 0
    addBox(T.solid, x, z, 1, 0, 2.2, 0.9, gy + 2.5, gy + 2.65, stopRoof)
    for (const a of [-1.9, 1.9]) addBox(T.solid, x + a, z - 0.6, 1, 0, 0.06, 0.06, gy, gy + 2.5, post)
  }

  // ---------- map lines (whole roads, also inside towns), simplified: they only show from far away
  const LINE_TOL = { trunk: 5, motorway: 5, primary: 6, secondary: 8, tertiary: 10, unclassified: 12 }
  const lines = { trunk: new LineBuf(), primary: new LineBuf(), secondary: new LineBuf(), tertiary: new LineBuf(), minor: new LineBuf(), rail: new LineBuf(), border: new LineBuf() }
  for (const r of data.roads) {
    if (r.type.endsWith('_link')) continue
    const key = r.type === 'motorway' ? 'trunk' : r.type === 'unclassified' ? 'minor' : r.type
    if (!lines[key]) continue
    const idx = simplifyIdx(r.pts, LINE_TOL[r.type] || 10)
    const pts = idx.map((i) => r.pts[i])
    const d = r.h ? null : drape(pts, 60, 0)
    if (d) lines[key].add(d.pts, 1.4, d.g)
    else lines[key].add(pts, 1.4, r.h ? idx.map((i) => r.h[i]) : null)
  }
  for (const rail of data.rails) {
    const pts = simplifyIdx(rail.pts, 8).map((i) => rail.pts[i])
    const d = drape(pts, 60, 0)
    lines.rail.add(d ? d.pts : pts, 1.2, d ? d.g : null)
  }
  for (const p of land.district) {
    const ring = unflat(p[0])
    if (ring.length < 4) continue
    ring.push(ring[0])
    lines.border.add(ring, 1.0)
  }

  // ---------- search index: named roads (longest piece per name), towns, villages, stations
  const roadIdx = new Map()
  for (const r of data.roads) {
    for (const name of new Set([r.name, r.ref].filter(Boolean))) {
      const L = r.pts.length
      const prev = roadIdx.get(name)
      if (!prev || prev.n < L) roadIdx.set(name, { n: L, p: r.pts[Math.floor(L / 2)] })
    }
  }
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)
  const searchIndex = [
    ...towns.map((t) => ({ name: t.name, kind: 'Town · 3D buildings', p: t.p, zoom: 6 })),
    ...data.places.filter((p) => p.name).map((p) => ({ name: p.name, kind: cap(p.kind), addr: p.local || '', p: p.p, zoom: /city|town/.test(p.kind) ? 6 : 3 })),
    ...[...roadIdx.entries()].map(([name, v]) => ({ name, kind: 'Road', p: v.p, zoom: 2 })),
    ...(data.transit?.stops || []).filter((p) => p.name).map((p) => ({ name: p.name, kind: p.kind === 'station' ? 'Bus station' : 'Bus stop', p: p.p })),
  ]
  for (const it of searchIndex) it.hay = (it.name + ' ' + (it.addr || '') + ' ' + (it.kind || '')).toLowerCase()

  const tileList = [...tiles.values()]
  const b = data.bbox
  const R = 6378137
  const sizeX = (((b.east - b.west) * Math.PI) / 180) * R * Math.cos((data.center.lat * Math.PI) / 180)
  const sizeZ = (((b.north - b.south) * Math.PI) / 180) * R
  // the bbox centre in local metres (the projection centre need not be the middle of the box)
  const midX = ((((b.east + b.west) / 2 - data.center.lon) * Math.PI) / 180) * R * Math.cos((data.center.lat * Math.PI) / 180)
  const midZ = (-(((b.north + b.south) / 2 - data.center.lat) * Math.PI) / 180) * R

  return {
    district: {
      name: data.name,
      center: data.center,
      bbox: data.bbox,
      size: [sizeX, sizeZ],
      mid: [midX, midZ],
      release: data.release,
      areaKm2: land.areaKm2,
      towns,
      // town and city names from the map data that are not in the 3D town list (labels only)
      labels: data.places.filter((p) => /^(city|town)$/.test(p.kind) && !towns.some((t) => Math.hypot(t.p[0] - p.p[0], t.p[1] - p.p[1]) < 2500)),
      // village names, shown only near the camera once it is low enough to see the houses
      villages: data.places.filter((p) => /^(village|hamlet)$/.test(p.kind) && p.name && !towns.some((t) => Math.hypot(t.p[0] - p.p[0], t.p[1] - p.p[1]) < 900)).map((p) => ({ name: p.name, p: p.p })),
      landGeo: makeGeo(landB),
      districtGeo: makeGeo(districtB),
      coverGeo: makeGeo(coverB),
      urbanGeo: makeGeo(urbanB),
      wetGeo: makeGeo(wetB),
      waterGeo: makeGeo(waterB),
      roadTiles: tileList.map((t) => {
        const triToRoad = new Int32Array(t.major.n / 9)
        for (const [a, e, idx] of t.spans) triToRoad.fill(idx, a, e)
        return { major: makeGeo(t.major), minor: makeGeo(t.minor), marks: makeGeo(t.marks), solid: makeGeo(t.solid), triToRoad }
      }),
      // per road tile: centre x, centre z, radius
      tileInfo: new Float32Array(tileList.flatMap((t) => [(t.x0 + t.x1) / 2, (t.z0 + t.z1) / 2, Math.hypot(t.x1 - t.x0, t.z1 - t.z0) / 2])),
      majorRoads,
      lines: Object.fromEntries(Object.entries(lines).map(([k, l]) => [k, l.done()])),
      searchIndex,
      stats: { roadKm: Math.round(roadKm), villages: data.places.filter((p) => /village|hamlet/.test(p.kind)).length },
    },
    // kept in the worker for the town builds
    townParts: towns.map((t, i) => ({ roads: townRoads[i], parks: townParks[i], stops: townStops[i] })),
  }
}
