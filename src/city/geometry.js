import * as THREE from 'three'

export const ROAD_STYLE = {
  motorway: { w: 18, major: true },
  trunk: { w: 16, major: true },
  primary: { w: 14, major: true },
  secondary: { w: 11, major: true },
  tertiary: { w: 8.5, major: true },
  motorway_link: { w: 8, major: true },
  trunk_link: { w: 8, major: true },
  primary_link: { w: 8, major: true },
  secondary_link: { w: 7, major: true },
  tertiary_link: { w: 7, major: true },
  unclassified: { w: 6 },
  residential: { w: 5 },
  living_street: { w: 4 },
  service: { w: 3.5 },
}

export const Y = { park: 0.25, water: 0.3, river: 0.32, minor: 0.5, footpath: 0.62, major: 0.75, overlay: 0.79, marking: 0.83, median: 0.75 }

// deterministic hash -> [0,1)
export function hash01(n) {
  let x = (n | 0) ^ 0x9e3779b9
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b)
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35)
  x ^= x >>> 16
  return (x >>> 0) / 4294967296
}
export function hashStr(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h
}
function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
}

// Emits a triangle with winding chosen so its face normal matches `want`.
// Growable typed-array buffers (100k+ buildings would blow up plain JS arrays). Compact
// vertex format, 26 bytes a vertex instead of 52, so the city fits in a phone's memory:
// position float32, normal int8 (normalized), colour uint8 (normalized), facade data float16.
const TYPES = { pos: Float32Array, nrm: Int8Array, col: Uint8Array }
const half = THREE.DataUtils.toHalfFloat
class Buf {
  constructor(cap = 1 << 13) {
    this.pos = new Float32Array(cap)
    this.nrm = new Int8Array(cap)
    this.col = new Uint8Array(cap)
    this.ext = null // optional 4 half floats per vertex (building facade data)
    this.n = 0
    this.hasCol = false
  }
  grow(k) {
    if (this.n + k <= this.pos.length) return
    let cap = Math.ceil(this.pos.length * 1.5)
    while (cap < this.n + k) cap = Math.ceil(cap * 1.5)
    cap += 9 - (cap % 9) // whole triangles
    for (const key of ['pos', 'nrm', 'col']) {
      const a = new TYPES[key](cap)
      a.set(this[key])
      this[key] = a
    }
  }
  // Raise everything written since vertex `from` by yb (a building on a hill), and remember
  // that base height so the shader still counts the floors from the building's own ground.
  lift(from, yb) {
    const need = (this.pos.length / 3) | 0
    if (!this.base || this.base.length < need) {
      const a = new Uint16Array(need)
      if (this.base) a.set(this.base)
      this.base = a
    }
    const hb = half(yb)
    for (let v = from; v < this.n / 3; v++) (this.pos[v * 3 + 1] += yb), (this.base[v] = hb)
  }
  // the same facade data on all three corners of triangle t
  extTri(t, e) {
    const need = ((this.pos.length / 3) | 0) * 4
    if (this.ext.length < need) {
      const a = new Uint16Array(need)
      a.set(this.ext)
      this.ext = a
    }
    for (let v = t * 3; v < t * 3 + 3; v++) for (let j = 0; j < 4; j++) this.ext[v * 4 + j] = half(e[j])
  }
  // set facade data for the last triangle: f(x, z) -> [u, wallLen, H, style]
  extLast(f) {
    const need = ((this.pos.length / 3) | 0) * 4
    if (!this.ext || this.ext.length < need) {
      const a = new Uint16Array(need)
      if (this.ext) a.set(this.ext)
      this.ext = a
    }
    for (let v = this.n / 3 - 3; v < this.n / 3; v++) {
      const e = f(this.pos[v * 3], this.pos[v * 3 + 2])
      for (let j = 0; j < 4; j++) this.ext[v * 4 + j] = half(e[j])
    }
  }
}
export const buf = () => new Buf()

const u8 = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255)
export function tri(B, a, b, c, want, color) {
  const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
  const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
  if (nx * want[0] + ny * want[1] + nz * want[2] < 0) [b, c] = [c, b]
  B.grow(9)
  const P = B.pos, N = B.nrm, C = B.col, o = B.n
  P[o] = a[0]; P[o + 1] = a[1]; P[o + 2] = a[2]
  P[o + 3] = b[0]; P[o + 4] = b[1]; P[o + 5] = b[2]
  P[o + 6] = c[0]; P[o + 7] = c[1]; P[o + 8] = c[2]
  for (let i = 0; i < 9; i += 3) {
    N[o + i] = Math.round(want[0] * 127); N[o + i + 1] = Math.round(want[1] * 127); N[o + i + 2] = Math.round(want[2] * 127)
    if (color) (C[o + i] = u8(color.r)), (C[o + i + 1] = u8(color.g)), (C[o + i + 2] = u8(color.b))
  }
  if (color) B.hasCol = true
  B.n += 9
}
// Plain typed arrays so the result can be transferred out of a Web Worker
export function makeGeo(B) {
  let base = null
  if (B.base) {
    base = new Uint16Array(B.n / 3) // zero where nothing was lifted
    base.set(B.base.subarray(0, Math.min(B.base.length, B.n / 3)))
  }
  return { pos: B.pos.slice(0, B.n), nrm: B.nrm.slice(0, B.n), col: B.hasCol ? B.col.slice(0, B.n) : null, ext: B.ext ? B.ext.slice(0, (B.n / 3) * 4) : null, base }
}
export function toGeometry(o) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(o.pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(o.nrm, 3, true))
  if (o.col) g.setAttribute('color', new THREE.BufferAttribute(o.col, 3, true))
  if (o.ext) {
    const a = new THREE.Float16BufferAttribute(new Uint16Array(0), 4) // no copy: reuse the array
    a.array = o.ext
    a.count = o.ext.length / 4
    g.setAttribute('aB', a)
  }
  if (o.base) {
    const a = new THREE.Float16BufferAttribute(new Uint16Array(0), 1)
    a.array = o.base
    a.count = o.base.length
    g.setAttribute('aBaseY', a)
  }
  g.computeBoundingSphere()
  return g
}
// Map lines: each vertex is a point on the road's centre line plus the sideways direction;
// the shader pushes it out by a width in screen pixels (materials.js, lineMaterial).
export function toLineGeometry(o) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(o.pos, 3))
  g.setAttribute('aSide', new THREE.BufferAttribute(o.side, 2, true))
  g.computeBoundingSphere()
  return g
}
// Building tiles: once on the GPU, the JS copy is not needed. Colours stay (satellite roofs
// repaint them). Road meshes keep theirs for hover picking.
function toBuildingGeometry(o) {
  const g = toGeometry(o)
  for (const k of ['position', 'normal', 'aB', 'aBaseY'])
    g.getAttribute(k)?.onUpload(function () {
      this.array = new this.array.constructor(0)
    })
  return g
}
// ---------- a town: its roads, buildings and everything that stands on them
const GEO_KEYS = ['majorGeo', 'overlayGeo', 'footGeo', 'markGeo', 'medianGeo', 'deckGeo', 'transitGeo', 'minorGeo', 'parkGeo', 'terrainGeo']
const geoBuffers = (g) => [g.pos, g.nrm, g.col, g.ext, g.side, g.base].filter(Boolean).map((a) => a.buffer)
export function transferList(city) {
  const list = [city.trees.buffer, city.tanks.buffer, city.worship.buffer, city.triToRoad.buffer, city.tileInfo.buffer, city.tankTile.buffer, city.worshipTile.buffer, ...city.roofInfo.map((a) => a.buffer)]
  for (const g of [...GEO_KEYS.map((k) => city[k]), ...city.buildingTiles]) list.push(...geoBuffers(g))
  return list
}
export function hydrateTown(city) {
  for (const k of GEO_KEYS) city[k] = toGeometry(city[k])
  city.buildingTiles = city.buildingTiles.map((t) => toBuildingGeometry(t))
  return city
}
export function disposeTown(city) {
  for (const k of GEO_KEYS) city[k].dispose()
  for (const g of city.buildingTiles) g.dispose()
}

// ---------- the district: flat map layers, main roads in tiles, and map lines
const LAND_KEYS = ['landGeo', 'districtGeo', 'coverGeo', 'urbanGeo', 'wetGeo', 'waterGeo']
const TILE_KEYS = ['major', 'minor', 'marks', 'solid']
export function districtTransferList(d) {
  const list = [d.tileInfo.buffer]
  for (const k of LAND_KEYS) list.push(...geoBuffers(d[k]))
  for (const t of d.roadTiles) {
    list.push(t.triToRoad.buffer)
    for (const k of TILE_KEYS) list.push(...geoBuffers(t[k]))
  }
  for (const l of Object.values(d.lines)) list.push(...geoBuffers(l))
  return list
}
export function hydrateDistrict(d) {
  for (const k of LAND_KEYS) d[k] = toGeometry(d[k])
  for (const t of d.roadTiles) for (const k of TILE_KEYS) t[k] = toGeometry(t[k])
  for (const k of Object.keys(d.lines)) d.lines[k] = toLineGeometry(d.lines[k])
  if (d.relief) d.relief.tiles = new Map(d.relief.keys.map((k, i) => [k, d.relief.data[i]]))
  return d
}
function cleanRing(pts) {
  const r = pts.slice()
  if (r.length > 2 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop()
  return r
}
const UP = [0, 1, 0]

function addFlat(B, ring, y) {
  const r = cleanRing(ring)
  if (r.length < 3) return
  const tris = THREE.ShapeUtils.triangulateShape(r.map((p) => new THREE.Vector2(p[0], p[1])), [])
  for (const [i, j, k] of tris) tri(B, [r[i][0], y, r[i][1]], [r[j][0], y, r[j][1]], [r[k][0], y, r[k][1]], UP)
}

// Flat polygon with holes. `rings` are flat arrays [x0, z0, x1, z1, ...]: the outline first, then holes.
export const unflat = (a) => {
  const out = []
  for (let i = 0; i < a.length; i += 2) out.push([a[i], a[i + 1]])
  return out
}
export function addPoly(B, rings, y, color) {
  const outer = rings[0]
  if (!outer || outer.length < 6) return
  const v2 = (r) => {
    const out = []
    for (let i = 0; i < r.length; i += 2) out.push(new THREE.Vector2(r[i], r[i + 1]))
    return out
  }
  const holes = rings.slice(1).filter((h) => h.length >= 6)
  const all = [outer, ...holes]
  const at = (i) => {
    for (const r of all) {
      if (i < r.length / 2) return [r[i * 2], y, r[i * 2 + 1]]
      i -= r.length / 2
    }
  }
  let tris
  try {
    tris = THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2))
  } catch {
    return
  }
  for (const [i, j, k] of tris) tri(B, at(i), at(j), at(k), UP, color)
}

// Perpendicular (left) normals per vertex of a polyline
export function normals(pts) {
  const n = pts.length, out = []
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)]
    let dx = b[0] - a[0], dz = b[1] - a[1]
    const len = Math.hypot(dx, dz) || 1
    out.push([dz / len, -dx / len])
  }
  return out
}
export function offsetLine(pts, off) {
  const N = normals(pts)
  return pts.map((p, i) => [p[0] + N[i][0] * off, p[1] + N[i][1] * off])
}

// y may be one number or an array with a height per polyline vertex (flyover ramps)
const yAt = (y, i) => (typeof y === 'number' ? y : y[i])
const addY = (y, base) => (typeof y === 'number' ? y + base : y.map((v) => v + base))

// Ribbon along a polyline; returns vertices written
export function addRibbon(B, pts, w, y, color) {
  const n = pts.length
  if (n < 2) return 0
  const N = normals(pts), h = w / 2
  const start = B.n
  for (let i = 0; i < n - 1; i++) {
    const y0 = yAt(y, i), y1 = yAt(y, i + 1)
    const L0 = [pts[i][0] + N[i][0] * h, y0, pts[i][1] + N[i][1] * h]
    const R0 = [pts[i][0] - N[i][0] * h, y0, pts[i][1] - N[i][1] * h]
    const L1 = [pts[i + 1][0] + N[i + 1][0] * h, y1, pts[i + 1][1] + N[i + 1][1] * h]
    const R1 = [pts[i + 1][0] - N[i + 1][0] * h, y1, pts[i + 1][1] - N[i + 1][1] * h]
    tri(B, L0, R0, R1, UP, color)
    tri(B, L0, R1, L1, UP, color)
  }
  return (B.n - start) / 3
}

// Raised box strip along a polyline (road median / divider)
export function addCurb(B, pts, w, y0, h, color) {
  addRibbon(B, pts, w, addY(y0, h), color)
  const L = offsetLine(pts, w / 2), R = offsetLine(pts, -w / 2)
  for (const side of [L, R]) {
    for (let i = 0; i < side.length - 1; i++) {
      const a = side[i], b = side[i + 1]
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1
      const out = side === L ? [dz / len, 0, -dx / len] : [-dz / len, 0, dx / len]
      const ya = yAt(y0, i), yb = yAt(y0, i + 1)
      tri(B, [a[0], ya, a[1]], [b[0], yb, b[1]], [b[0], yb + h, b[1]], out, color)
      tri(B, [a[0], ya, a[1]], [b[0], yb + h, b[1]], [a[0], ya + h, a[1]], out, color)
    }
  }
}

// Dashed line at lateral offset
function addDashes(B, pts, cum, off, dash, gap, width, y, color) {
  if (LITE) return // phones: no lane dashes (16 MB of tiny triangles)
  const total = cum[cum.length - 1]
  const N = normals(pts)
  let seg = 0
  const at = (s) => {
    while (seg < cum.length - 2 && cum[seg + 1] < s) seg++
    const a = pts[seg], b = pts[seg + 1], f = (s - cum[seg]) / (cum[seg + 1] - cum[seg] || 1)
    const nx = N[seg][0], nz = N[seg][1]
    hy = yAt(y, seg) + (yAt(y, seg + 1) - yAt(y, seg)) * f
    return [a[0] + (b[0] - a[0]) * f + nx * off, a[1] + (b[1] - a[1]) * f + nz * off]
  }
  let hy = 0
  seg = 0
  for (let s = 6; s + dash < total - 6; s += dash + gap) {
    const p = at(s), yp = hy, q = at(s + dash)
    addRibbon(B, [p, q], width, [yp, hy], color)
  }
}

const BUILDING_TONES = ['#e9e0cf', '#e3d6bd', '#f1ece2', '#d8ccb6', '#e6ddcd', '#d2c2a6', '#eee0c8', '#c9c0b2', '#d9c7a8', '#efe9df', '#c7b9a0', '#e2d2b8']
  .map((c) => new THREE.Color(c))
const PAINTED = ['#e8b9a0', '#cfe0d8', '#f0d9a0', '#c8d6e5', '#e9c7c7'].map((c) => new THREE.Color(c))
// godowns and sheds: metal sheet and plain cement colours
const SHEET = ['#b9bdc1', '#a8b3bc', '#c5c1b7', '#9fb0b8', '#b3ada2', '#aebfc4'].map((c) => new THREE.Color(c))
// museums, palaces and forts: stone colours
// a modern memorial museum: local yellow stone
const MEMORIAL = new THREE.Color('#cdb88f')
const HERITAGE = { museum: new THREE.Color('#e0cfa9'), palace: new THREE.Color('#d7b382'), fort: new THREE.Color('#bfa47c'), heritage: new THREE.Color('#d9c59c') }

function ringArea(r) {
  let a = 0
  for (let i = 0; i < r.length; i++) {
    const p = r[i], q = r[(i + 1) % r.length]
    a += p[0] * q[1] - q[0] * p[1]
  }
  return a / 2
}

const ROOF_GREY = new THREE.Color('#b9b4aa')
function isConvex(r) {
  let sign = 0
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length], c = r[(i + 2) % r.length]
    const cr = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
    if (cr !== 0) {
      if (sign && Math.sign(cr) !== sign) return false
      sign = Math.sign(cr)
    }
  }
  return true
}
const fan = (n) => Array.from({ length: n - 2 }, (_, i) => [0, i + 1, i + 2])

export const PARAPET = 0.9
// A building: outer walls up to h (the top of the parapet), a terrace roof PARAPET lower,
// the parapet's inner face, and a stair cabin ("mumty") on bigger roofs. Every vertex
// carries facade data [u along the wall, wall length, h, style + random] for the shader,
// which draws floors, windows, balconies, shops and weathering from it.
// Returns the main roof's vertex range so the app can recolour it from satellite imagery.
function addBuilding(B, ring, h, color, style, seed) {
  const r = cleanRing(ring)
  if (r.length < 3) return
  const ccw = ringArea(r) > 0
  const para = Math.min(PARAPET, h * 0.2)
  const hr = h - para
  const sv = style + seed * 0.999
  let longest = 0, ldir = [1, 0]
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const len = Math.hypot(dx, dz)
    if (len < 0.01) continue
    if (len > longest) (longest = len), (ldir = [dx / len, dz / len])
    const out = ccw ? [dz / len, 0, -dx / len] : [-dz / len, 0, dx / len]
    const inn = [-out[0], 0, -out[2]]
    const ext = (x, z) => [((x - a[0]) * dx + (z - a[1]) * dz) / len, len, h, sv]
    tri(B, [a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], h, b[1]], out, color)
    B.extLast(ext)
    tri(B, [a[0], 0, a[1]], [b[0], h, b[1]], [a[0], h, a[1]], out, color)
    B.extLast(ext)
    if (LITE) continue // phones: no inner parapet faces
    tri(B, [a[0], hr, a[1]], [b[0], hr, b[1]], [b[0], h, b[1]], inn, color)
    B.extLast(ext)
    tri(B, [a[0], hr, a[1]], [b[0], h, b[1]], [a[0], h, a[1]], inn, color)
    B.extLast(ext)
  }
  const roofExt = () => [0, 0, h, sv]
  const roof = color.clone().lerp(ROOF_GREY, 0.55)
  const start = B.n / 3
  const tris = r.length <= 5 && isConvex(r) ? fan(r.length) : THREE.ShapeUtils.triangulateShape(r.map((p) => new THREE.Vector2(p[0], p[1])), [])
  for (const [i, j, k] of tris) {
    tri(B, [r[i][0], hr, r[i][1]], [r[j][0], hr, r[j][1]], [r[k][0], hr, r[k][1]], UP, roof)
    B.extLast(roofExt)
  }
  const range = [start, B.n / 3 - start]

  // stair cabin over the staircase on terraces of 2+ storey buildings
  const area = Math.abs(ringArea(r))
  if (!LITE && style < 3 && area > 70 && h > 7 && seed < 0.6) {
    const cx = r.reduce((s, p) => s + p[0], 0) / r.length, cz = r.reduce((s, p) => s + p[1], 0) / r.length
    const [ux, uz] = ldir, vx = -uz, vz = ux
    const hw = 1.4, hd = 1.7, ch = 2.6
    const ox = cx + ux * (seed - 0.3) * 4, oz = cz + uz * (seed - 0.3) * 4
    const C = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]].map(([a, b]) => [ox + ux * a + vx * b, oz + uz * a + vz * b])
    if (C.every(([x, z]) => pointInRing(x, z, r))) {
      const cab = color.clone().lerp(ROOF_GREY, 0.3)
      const noWin = () => [0, 0, h + 50, sv] // wall length 0: plain wall, no windows
      for (let i = 0; i < 4; i++) {
        const a = C[i], b = C[(i + 1) % 4]
        const mx = (a[0] + b[0]) / 2 - ox, mz = (a[1] + b[1]) / 2 - oz
        const L = Math.hypot(mx, mz)
        const out = [mx / L, 0, mz / L]
        tri(B, [a[0], hr, a[1]], [b[0], hr, b[1]], [b[0], hr + ch, b[1]], out, cab)
        B.extLast(noWin)
        tri(B, [a[0], hr, a[1]], [b[0], hr + ch, b[1]], [a[0], hr + ch, a[1]], out, cab)
        B.extLast(noWin)
      }
      for (const [i, j, k] of [[0, 1, 2], [0, 2, 3]]) {
        tri(B, [C[i][0], hr + ch, C[i][1]], [C[j][0], hr + ch, C[j][1]], [C[k][0], hr + ch, C[k][1]], UP, roof)
        B.extLast(noWin)
      }
    }
  }
  return range
}

// Half-sphere dome of radius r sitting at height y
function addDome(B, cx, y, cz, r, color, ext) {
  const SEG = 10, RINGS = 4
  const at = (i, j) => {
    const a = (i / SEG) * Math.PI * 2, e = (j / RINGS) * Math.PI * 0.5
    return [cx + Math.cos(a) * Math.cos(e) * r, y + Math.sin(e) * r, cz + Math.sin(a) * Math.cos(e) * r]
  }
  for (let i = 0; i < SEG; i++)
    for (let j = 0; j < RINGS; j++) {
      const p = at(i, j), q = at(i + 1, j), u = at(i + 1, j + 1), v = at(i, j + 1)
      const n = [(p[0] + u[0]) / 2 - cx, (p[1] + u[1]) / 2 - y + r * 0.2, (p[2] + u[2]) / 2 - cz]
      tri(B, p, q, u, n, color)
      B.extLast(ext)
      if (j < RINGS - 1) {
        tri(B, p, u, v, n, color)
        B.extLast(ext)
      }
    }
}
// Clock tower, as on Prag Mahal in Bhuj: a square stone shaft with arched openings, a clock
// on each of the four sides near the top, and a pointed roof. It stands at (cx, cz), turned
// to the building (ux, uz), from the roof at y0 up to `top` metres above the ground.
function addClockTower(B, cx, cz, ux, uz, y0, top, color) {
  const vx = -uz, vz = ux
  const stone = color.clone().lerp(new THREE.Color('#f1e4c8'), 0.25)
  const trim = color.clone().lerp(new THREE.Color('#fff6e0'), 0.6)
  const dark = new THREE.Color('#2a2520'), dial = new THREE.Color('#f6f1e3'), tiles = new THREE.Color('#8a5a44')
  const first = B.n / 9
  const H = top - y0
  const s = 3.2 // half the width of the shaft
  const yBelt = y0 + H * 0.6, yStage = yBelt + 0.55, yEaves = y0 + H * 0.8, ySpire = yEaves + 0.5
  addBox(B, cx, cz, ux, uz, s, s, y0, yBelt, stone)
  addBox(B, cx, cz, ux, uz, s + 0.45, s + 0.45, yBelt, yStage, trim)
  addBox(B, cx, cz, ux, uz, s - 0.25, s - 0.25, yStage, yEaves, stone)
  addBox(B, cx, cz, ux, uz, s + 0.3, s + 0.3, yEaves, ySpire, trim)
  // pointed roof and finial
  const hw = s - 0.1
  const base = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [cx + (ux * a + vx * b) * hw, ySpire, cz + (uz * a + vz * b) * hw])
  for (let i = 0; i < 4; i++) {
    const p = base[i], q = base[(i + 1) % 4]
    tri(B, p, q, [cx, top, cz], [(p[0] + q[0]) / 2 - cx, hw, (p[2] + q[2]) / 2 - cz], tiles)
  }
  addBox(B, cx, cz, ux, uz, 0.12, 0.12, top - 0.4, top + 2.2, dark)

  for (const [nx, nz] of [[ux, uz], [-ux, -uz], [vx, vz], [-vx, -vz]]) {
    const n = [nx, 0, nz]
    // a point on this side: `a` metres along it, at height y, `d` metres out from the tower's axis
    const P = (a, y, d) => [cx + nx * d - nz * a, y, cz + nz * d + nx * a]
    const disc = (yc, d, R, col, from = 0, to = Math.PI * 2, seg = 24) => {
      for (let i = 0; i < seg; i++) {
        const t0 = from + ((to - from) * i) / seg, t1 = from + ((to - from) * (i + 1)) / seg
        tri(B, P(0, yc, d), P(Math.sin(t0) * R, yc + Math.cos(t0) * R, d), P(Math.sin(t1) * R, yc + Math.cos(t1) * R, d), n, col)
      }
    }
    // a bar from r0 to r1 metres from the centre of the dial, pointing at angle t (0 = up, clockwise)
    const bar = (yc, d, t, r0, r1, w, col) => {
      const sx = Math.sin(t), sy = Math.cos(t), px = sy * w, py = -sx * w
      const q = (r, k) => P(sx * r + px * k, yc + sy * r + py * k, d)
      tri(B, q(r0, -1), q(r0, 1), q(r1, 1), n, col)
      tri(B, q(r0, -1), q(r1, 1), q(r1, -1), n, col)
    }
    // the clock: dark rim, pale dial, twelve hour marks, hands at ten past ten
    const dC = s - 0.25, yc = (yStage + yEaves) / 2, R = Math.min(2.2, (yEaves - yStage) / 2 - 0.3)
    disc(yc, dC + 0.05, R + 0.22, dark)
    disc(yc, dC + 0.09, R, dial)
    for (let k = 0; k < 12; k++) bar(yc, dC + 0.12, (k / 12) * Math.PI * 2, R * 0.8, R * 0.94, k % 3 ? 0.04 : 0.08, dark)
    bar(yc, dC + 0.13, (-50 / 180) * Math.PI, -0.15, R * 0.5, 0.09, dark)
    bar(yc, dC + 0.14, (60 / 180) * Math.PI, -0.2, R * 0.78, 0.06, dark)
    // two tall arched openings up the shaft
    for (const [f0, f1] of [[0.1, 0.27], [0.34, 0.53]]) {
      const ya = y0 + H * f0, yb = y0 + H * f1, w = 0.8, d = s + 0.05
      tri(B, P(-w, ya, d), P(w, ya, d), P(w, yb, d), n, dark)
      tri(B, P(-w, ya, d), P(w, yb, d), P(-w, yb, d), n, dark)
      disc(yb, d, w, dark, -Math.PI / 2, Math.PI / 2, 10)
    }
  }
  // none of this has floors or windows
  for (let t = first; t < B.n / 9; t++) B.extTri(t, [0, -1, top + 50, 0])
}

// Roof of a museum or palace: a dome on a drum in the middle and small domed pavilions
// (chhatris) at the corners of the footprint's box. Pieces that would hang over the edge
// of an L-shaped footprint are left out. `tower` (metres above the ground) adds a clock
// tower near one corner, in place of that corner's chhatri.
function addHeritageRoof(B, ring, y, color, tower = 0) {
  const r = cleanRing(ring)
  let longest = 0, ux = 1, uz = 0
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length]
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len > longest) (longest = len), (ux = (b[0] - a[0]) / len), (uz = (b[1] - a[1]) / len)
  }
  const vx = -uz, vz = ux
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
  for (const [x, z] of r) {
    const u = x * ux + z * uz, v = x * vx + z * vz
    ;(u0 = Math.min(u0, u)), (u1 = Math.max(u1, u)), (v0 = Math.min(v0, v)), (v1 = Math.max(v1, v))
  }
  const at = (u, v) => [u * ux + v * vx, u * uz + v * vz]
  const plain = () => [0, -1, y + 50, 0] // no windows on these
  const stone = color.clone().lerp(new THREE.Color('#f3ead6'), 0.45)
  const small = Math.min(u1 - u0, v1 - v0)
  const [cx, cz] = at((u0 + u1) / 2, (v0 + v1) / 2)

  // the clock tower: the first corner where its whole base stands on the building
  let towerAt = -1
  if (tower > y + 8) {
    const T = 4.2, half = 3.7
    const fits = (x, z) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].every(([a, b]) => pointInRing(x + (ux * a + vx * b) * half, z + (uz * a + vz * b) * half, r))
    const spots = [[u0 + T, v0 + T], [u1 - T, v0 + T], [u1 - T, v1 - T], [u0 + T, v1 - T]].map(([u, v]) => at(u, v))
    towerAt = spots.findIndex(([x, z]) => fits(x, z))
    let spot = spots[towerAt]
    if (!spot) {
      // an irregular outline: step in from each corner of the outline towards the middle
      spot = r.map(([x, z]) => { const d = Math.hypot(cx - x, cz - z) || 1; return [x + ((cx - x) / d) * 6.5, z + ((cz - z) / d) * 6.5] }).find(([x, z]) => fits(x, z)) || [cx, cz]
    }
    addClockTower(B, spot[0], spot[1], ux, uz, y, tower, color)
    if (spot[0] === cx && spot[1] === cz) return // the tower took the middle: no dome
  }

  if (pointInRing(cx, cz, r)) {
    const R0 = Math.min(6.5, small * 0.22)
    addBox(B, cx, cz, ux, uz, R0 * 1.05, R0 * 1.05, y, y + R0 * 0.7, stone)
    addDome(B, cx, y + R0 * 0.7, cz, R0, stone, plain)
  }
  const inset = Math.min(2.4, small * 0.12), cr = Math.min(1.5, small * 0.07)
  if (cr > 0.6)
    [[u0 + inset, v0 + inset], [u1 - inset, v0 + inset], [u1 - inset, v1 - inset], [u0 + inset, v1 - inset]].forEach(([u, v], corner) => {
      const [x, z] = at(u, v)
      if (corner === towerAt || !pointInRing(x, z, r)) return
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) addBox(B, x + (ux * a + vx * b) * cr * 0.75, z + (uz * a + vz * b) * cr * 0.75, ux, uz, 0.14, 0.14, y, y + 2.1, stone)
      addBox(B, x, z, ux, uz, cr, cr, y + 2.1, y + 2.35, stone)
      addDome(B, x, y + 2.35, z, cr * 0.9, stone, plain)
    })
}

// Stone plinth filling a temple's footprint; returns where the temple model stands: the
// centre of the footprint's box along its longest side, a size that fits, and a rotation.
function addPlinth(B, ring, h, color) {
  const r = cleanRing(ring)
  const ccw = ringArea(r) > 0
  const plain = () => [0, -1, h + 50, 0] // wall length -1: no windows, no satellite roof
  let longest = 0, ux = 1, uz = 0
  for (let i = 0; i < r.length; i++) {
    const a = r[i], b = r[(i + 1) % r.length]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const len = Math.hypot(dx, dz)
    if (len < 0.01) continue
    if (len > longest) (longest = len), (ux = dx / len), (uz = dz / len)
    const out = ccw ? [dz / len, 0, -dx / len] : [-dz / len, 0, dx / len]
    tri(B, [a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], h, b[1]], out, color)
    B.extLast(plain)
    tri(B, [a[0], 0, a[1]], [b[0], h, b[1]], [a[0], h, a[1]], out, color)
    B.extLast(plain)
  }
  const tris = r.length <= 5 && isConvex(r) ? fan(r.length) : THREE.ShapeUtils.triangulateShape(r.map((p) => new THREE.Vector2(p[0], p[1])), [])
  for (const [i, j, k] of tris) {
    tri(B, [r[i][0], h, r[i][1]], [r[j][0], h, r[j][1]], [r[k][0], h, r[k][1]], UP, color)
    B.extLast(plain)
  }
  // oriented box: u along the longest side, v across
  const vx = -uz, vz = ux
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity
  for (const [x, z] of r) {
    const u = x * ux + z * uz, v = x * vx + z * vz
    ;(u0 = Math.min(u0, u)), (u1 = Math.max(u1, u)), (v0 = Math.min(v0, v)), (v1 = Math.max(v1, v))
  }
  const um = (u0 + u1) / 2, vm = (v0 + v1) / 2
  // models are about 1.2 wide and 1.4 long at size 1, long side along their z
  const size = Math.min(18, Math.max(3.5, Math.min((v1 - v0) / 1.25, (u1 - u0) / 1.45)))
  return { cx: um * ux + vm * vx, cz: um * uz + vm * vz, size, rot: Math.atan2(ux, uz) }
}

export function buildingHeight(b, i, area) {
  const lv = (n) => n * 3.2 + PARAPET
  // a height from the data (scripts/fetch_heights.py): snap to whole 3.2 m floors plus the parapet
  if (b.h) return lv(Math.max(1, Math.round((b.h - PARAPET) / 3.2)))
  // no height in the data. Kutch is low-rise: mostly ground floor and G+1, some G+2
  const r = hash01(i * 7 + 3)
  if (area >= 1500) return lv(r < 0.3 ? 2 : 1) // godowns and sheds
  const k = b.kind
  if (k === 'apartments' || k === 'commercial' || k === 'hospital' || k === 'office' || k === 'hotel') return lv(2 + Math.floor(r * 3))
  if (area < 60) return lv(r < 0.8 ? 1 : 2)
  if (area < 250) return lv(r < 0.5 ? 1 : r < 0.95 ? 2 : 3)
  return lv(r < 0.4 ? 1 : r < 0.82 ? 2 : 3)
}

function pointInRing(x, z, r) {
  let inside = false
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, zi] = r[i], [xj, zj] = r[j]
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

// Spatial grid of building footprints to keep trees off rooftops
// Uniform grid of road centre-line segments with their half widths, for "is this point on a carriageway?"
export function makeRoadGrid(cell = 40) {
  const map = new Map()
  const segs = []
  return {
    add(pts, half) {
      for (let i = 1; i < pts.length; i++) {
        const [ax, az] = pts[i - 1], [bx, bz] = pts[i]
        const id = segs.length
        segs.push([ax, az, bx, bz, half])
        const x0 = Math.floor((Math.min(ax, bx) - half) / cell), x1 = Math.floor((Math.max(ax, bx) + half) / cell)
        const z0 = Math.floor((Math.min(az, bz) - half) / cell), z1 = Math.floor((Math.max(az, bz) + half) / cell)
        for (let cx = x0; cx <= x1; cx++)
          for (let cz = z0; cz <= z1; cz++) {
            const k = cx * 100003 + cz
            let l = map.get(k)
            if (!l) map.set(k, (l = []))
            l.push(id)
          }
      }
    },
    onRoad(x, z, margin) {
      const l = map.get(Math.floor(x / cell) * 100003 + Math.floor(z / cell))
      if (!l) return false
      for (const id of l) {
        const [ax, az, bx, bz, half] = segs[id]
        const dx = bx - ax, dz = bz - az
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)))
        const ex = ax + dx * t - x, ez = az + dz * t - z
        const r = half + margin
        if (ex * ex + ez * ez < r * r) return true
      }
      return false
    },
  }
}

export function resample(pts, step) {
  const out = [pts[0]]
  let carry = 0
  for (let i = 1; i < pts.length; i++) {
    const [ax, az] = pts[i - 1], [bx, bz] = pts[i]
    const l = Math.hypot(bx - ax, bz - az)
    let d = step - carry
    while (d <= l) {
      out.push([ax + ((bx - ax) * d) / l, az + ((bz - az) * d) / l])
      d += step
    }
    carry = l - (d - step)
  }
  return out
}

// ---------- flyovers
// A bridge counts as a flyover when it crosses a road or railway, or its name says so.
// River bridges stay at ground level. Decks are DECK_H metres up (x layer) and ramp down
// over the connecting approach roads.
const DECK_H = 7
const RAMP = 170
const FLY_NAME = /flyover|over ?bridge|\bROB\b/i
const smooth = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

function segCross(a, b, c, d) {
  const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0
}
function makeLineIndex(lines, cell = 100) {
  const map = new Map()
  lines.forEach((pts, li) => {
    for (let i = 1; i < pts.length; i++) {
      const [ax, az] = pts[i - 1], [bx, bz] = pts[i]
      for (let cx = Math.floor(Math.min(ax, bx) / cell); cx <= Math.floor(Math.max(ax, bx) / cell); cx++)
        for (let cz = Math.floor(Math.min(az, bz) / cell); cz <= Math.floor(Math.max(az, bz) / cell); cz++) {
          const k = cx * 100003 + cz
          let l = map.get(k)
          if (!l) map.set(k, (l = []))
          l.push(li, i)
        }
    }
  })
  return (pts) => {
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i]
      for (let cx = Math.floor(Math.min(a[0], b[0]) / cell); cx <= Math.floor(Math.max(a[0], b[0]) / cell); cx++)
        for (let cz = Math.floor(Math.min(a[1], b[1]) / cell); cz <= Math.floor(Math.max(a[1], b[1]) / cell); cz++) {
          const l = map.get(cx * 100003 + cz)
          if (!l) continue
          for (let j = 0; j < l.length; j += 2) {
            const q = lines[l[j]]
            if (segCross(a, b, q[l[j + 1] - 1], q[l[j + 1]])) return true
          }
        }
    }
    return false
  }
}

// Height above ground for every vertex of every road that is on or leads up to a flyover.
// Returns Map(roadIndex -> Float32Array).
export function computeElevation(data) {
  const roads = data.roads
  const lenOf = (pts) => pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0)
  const ground = roads.filter((r) => !r.bridge && r.type !== 'service').map((r) => r.pts)
  const crossesRoad = makeLineIndex(ground)
  const crossesRail = makeLineIndex((data.rails || []).filter((r) => !r.bridge).map((r) => r.pts))
  const crossesWater = makeLineIndex([...(data.rivers || []), ...(data.water || [])])
  const fly = new Set()
  roads.forEach((r, i) => {
    if (!r.bridge || (r.layer ?? 1) < 1) return
    const len = lenOf(r.pts)
    if (FLY_NAME.test(r.name || '') || crossesRoad(r.pts) || crossesRail(r.pts) || (len > 250 && !crossesWater(r.pts))) fly.add(i)
  })
  const H = new Map()
  const hOf = (i) => {
    let h = H.get(i)
    if (!h) H.set(i, (h = new Float32Array(roads[i].pts.length)))
    return h
  }
  const key = (p) => p[0] + ',' + p[1]
  const nodes = new Map() // vertex -> [[road, vertex], ...]
  roads.forEach((r, ri) =>
    r.pts.forEach((p, vi) => {
      const k = key(p)
      let l = nodes.get(k)
      if (!l) nodes.set(k, (l = []))
      l.push([ri, vi])
    }),
  )
  // follow a chain of approach roads away from a deck end, up to RAMP metres
  const chainFrom = (ri, vi) => {
    const chain = []
    let len = 0, cur = ri, at = vi
    for (let guard = 0; guard < 8 && len < RAMP; guard++) {
      const pts = roads[cur].pts
      const fwd = at === 0
      if (!fwd && at !== pts.length - 1) break // joins in the middle of a road: not an approach
      chain.push([cur, fwd])
      len += lenOf(pts)
      const far = pts[fwd ? pts.length - 1 : 0]
      const next = (nodes.get(key(far)) || []).filter(([r2]) => r2 !== cur && !fly.has(r2))
      if (next.length !== 1 || chain.some(([c]) => c === next[0][0])) break // junction or dead end
      ;[cur, at] = next[0]
    }
    return { chain, len }
  }
  for (const fi of fly) {
    const r = roads[fi]
    const deck = DECK_H * Math.max(1, r.layer ?? 1)
    const hf = hOf(fi)
    hf.fill(deck)
    for (const end of [0, r.pts.length - 1]) {
      const links = (nodes.get(key(r.pts[end])) || []).filter(([r2]) => r2 !== fi)
      if (links.some(([r2]) => fly.has(r2))) continue // the deck continues
      const approaches = links.map(([r2, v2]) => chainFrom(r2, v2)).filter((c) => c.chain.length)
      if (!approaches.length) {
        // no approach road: ramp down inside the deck itself
        const pts = r.pts, n = pts.length
        let d = 0
        const L = Math.min(RAMP, lenOf(pts) / 2)
        for (let k = 0; k < n; k++) {
          const i = end === 0 ? k : n - 1 - k
          if (k) d += Math.hypot(pts[i][0] - pts[end === 0 ? i - 1 : i + 1][0], pts[i][1] - pts[end === 0 ? i - 1 : i + 1][1])
          hf[i] = Math.min(hf[i], deck * smooth(d / L))
        }
        continue
      }
      for (const { chain, len } of approaches) {
        const L = Math.min(RAMP, len)
        let d = 0
        for (const [ci, fwd] of chain) {
          const pts = roads[ci].pts, n = pts.length, h = hOf(ci)
          for (let k = 0; k < n; k++) {
            const i = fwd ? k : n - 1 - k
            if (k) d += Math.hypot(pts[i][0] - pts[fwd ? i - 1 : i + 1][0], pts[i][1] - pts[fwd ? i - 1 : i + 1][1])
            h[i] = Math.max(h[i], deck * (1 - smooth(d / L)))
          }
        }
      }
    }
  }
  for (const [i, h] of H) if (!h.some((v) => v > 0.05)) H.delete(i)
  return { H, fly }
}

// Concrete deck: side walls with parapets (solid down to the ground on low ramps), the
// slab underside, and pillars with pier caps where the deck is high.
const C_SLAB = new THREE.Color('#cfc9bd'), C_PARAPET = new THREE.Color('#e2ddd2'), C_PILLAR = new THREE.Color('#bcb5a8')
export function addDeck(B, pts, w, h, yTop, onGround) {
  const n = pts.length
  const N = normals(pts)
  const half = w / 2 + 0.3
  const lift = (i) => h[i] > 0.6
  for (let i = 0; i < n - 1; i++) {
    if (!lift(i) && !lift(i + 1)) continue
    const t0 = yTop + h[i], t1 = yTop + h[i + 1]
    const b0 = h[i] < 3.5 ? 0 : t0 - 1.4, b1 = h[i + 1] < 3.5 ? 0 : t1 - 1.4
    for (const side of [1, -1]) {
      const o = half * side
      const a = [pts[i][0] + N[i][0] * o, pts[i][1] + N[i][1] * o]
      const b = [pts[i + 1][0] + N[i + 1][0] * o, pts[i + 1][1] + N[i + 1][1] * o]
      const out = [N[i][0] * side, 0, N[i][1] * side]
      const inn = [-out[0], 0, -out[2]]
      // outer face: slab edge + parapet
      tri(B, [a[0], b0, a[1]], [b[0], b1, b[1]], [b[0], t1 + 0.9, b[1]], out, C_SLAB)
      tri(B, [a[0], b0, a[1]], [b[0], t1 + 0.9, b[1]], [a[0], t0 + 0.9, a[1]], out, C_SLAB)
      // parapet inner face and top
      const ai = [a[0] - N[i][0] * 0.25 * side, a[1] - N[i][1] * 0.25 * side]
      const bi = [b[0] - N[i + 1][0] * 0.25 * side, b[1] - N[i + 1][1] * 0.25 * side]
      tri(B, [ai[0], t0, ai[1]], [bi[0], t1, bi[1]], [bi[0], t1 + 0.9, bi[1]], inn, C_PARAPET)
      tri(B, [ai[0], t0, ai[1]], [bi[0], t1 + 0.9, bi[1]], [ai[0], t0 + 0.9, ai[1]], inn, C_PARAPET)
      tri(B, [a[0], t0 + 0.9, a[1]], [b[0], t1 + 0.9, b[1]], [bi[0], t1 + 0.9, bi[1]], UP, C_PARAPET)
      tri(B, [a[0], t0 + 0.9, a[1]], [bi[0], t1 + 0.9, bi[1]], [ai[0], t0 + 0.9, ai[1]], UP, C_PARAPET)
    }
  }
  // underside of the slab where it is off the ground
  const under = h.map((v) => (v < 3.5 ? -1 : yTop + v - 1.4))
  for (let i = 0; i < n - 1; i++) {
    if (under[i] < 0 || under[i + 1] < 0) continue
    const L0 = [pts[i][0] + N[i][0] * half, under[i], pts[i][1] + N[i][1] * half], R0 = [pts[i][0] - N[i][0] * half, under[i], pts[i][1] - N[i][1] * half]
    const L1 = [pts[i + 1][0] + N[i + 1][0] * half, under[i + 1], pts[i + 1][1] + N[i + 1][1] * half], R1 = [pts[i + 1][0] - N[i + 1][0] * half, under[i + 1], pts[i + 1][1] - N[i + 1][1] * half]
    tri(B, L0, R0, R1, [0, -1, 0], C_SLAB)
    tri(B, L0, R1, L1, [0, -1, 0], C_SLAB)
  }
  // pillars every ~32 m, skipped where they would stand on a road below
  let next = 16, d = 0
  for (let i = 0; i < n - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1]
    const seg = Math.hypot(bx - ax, bz - az)
    while (next <= d + seg) {
      const f = (next - d) / (seg || 1)
      const x = ax + (bx - ax) * f, z = az + (bz - az) * f, hh = h[i] + (h[i + 1] - h[i]) * f
      next += 32
      if (hh < 4 || onGround(x, z)) continue
      const ux = (bx - ax) / (seg || 1), uz = (bz - az) / (seg || 1)
      const top = yTop + hh - 1.4
      addBox(B, x, z, ux, uz, 1.0, Math.min(1.1, w * 0.18), 0, top - 0.8, C_PILLAR) // column
      addBox(B, x, z, ux, uz, 1.3, w * 0.42, top - 0.8, top, C_PILLAR) // pier cap across the deck
    }
    d += seg
  }
}
// Oriented box: half length `hl` along (ux, uz), half width `hw` across, from y0 to y1
export function addBox(B, x, z, ux, uz, hl, hw, y0, y1, color) {
  const vx = -uz, vz = ux
  const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [x + ux * hl * a + vx * hw * b, z + uz * hl * a + vz * hw * b])
  for (let i = 0; i < 4; i++) {
    const p = c[i], q = c[(i + 1) % 4]
    const mx = (p[0] + q[0]) / 2 - x, mz = (p[1] + q[1]) / 2 - z
    const out = [mx, 0, mz]
    tri(B, [p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], y1, q[1]], out, color)
    tri(B, [p[0], y0, p[1]], [q[0], y1, q[1]], [p[0], y1, p[1]], out, color)
  }
  tri(B, [c[0][0], y1, c[0][1]], [c[1][0], y1, c[1][1]], [c[2][0], y1, c[2][1]], UP, color)
  tri(B, [c[0][0], y1, c[0][1]], [c[2][0], y1, c[2][1]], [c[3][0], y1, c[3][1]], UP, color)
  // in a building tile every vertex carries facade data: mark these as plain (no windows)
  if (B.ext) for (let t = 0; t < 10; t++) B.extTri(B.n / 9 - 10 + t, [0, -1, y1 + 50, 0])
}

// Split a polyline into runs where the road is at ground level (for footpaths and trees)
function groundRuns(pts, h) {
  if (!h) return [pts]
  const runs = []
  let run = []
  for (let i = 0; i < pts.length; i++) {
    if (h[i] < 0.3) run.push(pts[i])
    else {
      if (run.length > 1) runs.push(run)
      run = []
    }
  }
  if (run.length > 1) runs.push(run)
  return runs
}
export const cumOf = (pts) => pts.reduce((a, p, i) => (a.push(i ? a[i - 1] + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), a), [])

// ---------- public transport
// Trace a bus route along the major-road graph through waypoints (Dijkstra), preferring
// roads whose name matches `prefer` and avoiding raised flyover decks.
function traceRoute(roads, waypoints, prefer) {
  const key = (p) => p[0] + ',' + p[1]
  const id = new Map(), P = [], Hh = [], adj = []
  const vid = (p, h) => {
    const k = key(p)
    let i = id.get(k)
    if (i === undefined) id.set(k, (i = P.length)), P.push(p), Hh.push(h), adj.push([])
    return i
  }
  for (const r of roads) {
    const mult = (prefer.test(r.name || '') ? 0.5 : 1) * (r.h && Math.max(...r.h) > 2 ? 6 : 1)
    for (let i = 1; i < r.pts.length; i++) {
      const a = vid(r.pts[i - 1], r.h ? r.h[i - 1] : 0), b = vid(r.pts[i], r.h ? r.h[i] : 0)
      const w = Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]) * mult
      adj[a].push(b, w)
      adj[b].push(a, w)
    }
  }
  const nearest = ([x, z]) => {
    let best = -1, bd = Infinity
    for (let i = 0; i < P.length; i++) {
      if (Hh[i] > 0.3) continue
      const d = (P[i][0] - x) ** 2 + (P[i][1] - z) ** 2
      if (d < bd) (bd = d), (best = i)
    }
    return best
  }
  const path = (from, to) => {
    const dist = new Float64Array(P.length).fill(Infinity), prev = new Int32Array(P.length).fill(-1)
    const heap = [[0, from]]
    dist[from] = 0
    const push = (e) => {
      heap.push(e)
      let i = heap.length - 1
      while (i > 0) {
        const p = (i - 1) >> 1
        if (heap[p][0] <= heap[i][0]) break
        ;[heap[p], heap[i]] = [heap[i], heap[p]]
        i = p
      }
    }
    const pop = () => {
      const top = heap[0], last = heap.pop()
      if (heap.length) {
        heap[0] = last
        let i = 0
        for (;;) {
          const l = 2 * i + 1, r = l + 1
          let m = i
          if (l < heap.length && heap[l][0] < heap[m][0]) m = l
          if (r < heap.length && heap[r][0] < heap[m][0]) m = r
          if (m === i) break
          ;[heap[m], heap[i]] = [heap[i], heap[m]]
          i = m
        }
      }
      return top
    }
    while (heap.length) {
      const [d, u] = pop()
      if (u === to) break
      if (d > dist[u]) continue
      const e = adj[u]
      for (let j = 0; j < e.length; j += 2) {
        const nd = d + e[j + 1]
        if (nd < dist[e[j]]) (dist[e[j]] = nd), (prev[e[j]] = u), push([nd, e[j]])
      }
    }
    const out = []
    for (let u = to; u !== -1; u = prev[u]) out.push(u)
    return out.reverse()
  }
  const ids = waypoints.map(nearest)
  const seq = [ids[0]]
  for (let i = 1; i < ids.length; i++) seq.push(...path(ids[i - 1], ids[i]).slice(1))
  return { pts: seq.map((i) => P[i]), h: seq.map((i) => Hh[i]), stopVertex: ids }
}

function makeBlocker(buildings, cell = 40) {
  const grid = new Map()
  buildings.forEach((b, i) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const [x, z] of b.pts) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (z0 = Math.min(z0, z)), (z1 = Math.max(z1, z))
    for (let gx = Math.floor(x0 / cell); gx <= Math.floor(x1 / cell); gx++)
      for (let gz = Math.floor(z0 / cell); gz <= Math.floor(z1 / cell); gz++) {
        const k = gx * 100003 + gz
        if (!grid.has(k)) grid.set(k, [])
        grid.get(k).push(i)
      }
  })
  const blocked = (x, z, pad = 2) => {
    const list = grid.get(Math.floor(x / cell) * 100003 + Math.floor(z / cell))
    if (!list) return false
    for (const i of list) {
      const r = buildings[i].pts
      if (pointInRing(x, z, r) || pointInRing(x + pad, z, r) || pointInRing(x - pad, z, r) || pointInRing(x, z + pad, r) || pointInRing(x, z - pad, r)) return true
    }
    return false
  }
  // index of the building whose outline is nearest to (x, z) within `d` metres, or -1
  blocked.near = (x, z, d) => {
    let best = -1, bd = d
    const seen = new Set()
    for (let gx = Math.floor((x - d) / cell); gx <= Math.floor((x + d) / cell); gx++)
      for (let gz = Math.floor((z - d) / cell); gz <= Math.floor((z + d) / cell); gz++)
        for (const i of grid.get(gx * 100003 + gz) || []) {
          if (seen.has(i)) continue
          seen.add(i)
          const r = buildings[i].pts
          for (let k = 0, j = r.length - 1; k < r.length; j = k++) {
            const dx = r[k][0] - r[j][0], dz = r[k][1] - r[j][1]
            const t = Math.max(0, Math.min(1, ((x - r[j][0]) * dx + (z - r[j][1]) * dz) / (dx * dx + dz * dz || 1)))
            const e = Math.hypot(x - r[j][0] - t * dx, z - r[j][1] - t * dz)
            if (e < bd) (bd = e), (best = i)
          }
        }
    return best
  }
  // index of the building containing (x, z), or -1
  blocked.find = (x, z) => {
    const list = grid.get(Math.floor(x / cell) * 100003 + Math.floor(z / cell))
    if (list) for (const i of list) if (pointInRing(x, z, buildings[i].pts)) return i
    return -1
  }
  return blocked
}

// ---------- hills
// A hill is a square grid of heights above the flat map (scripts/fetch_terrain.py), in the
// town's coordinates. The ground height at a point is read off the same two triangles per
// cell that the hill is drawn with, so roads and buildings sit exactly on the surface.
export function makeGround(terrains) {
  if (!terrains.length) return () => 0
  return (x, z) => {
    let best = 0
    for (const t of terrains) {
      const fx = (x - t.x0) / t.step, fz = (z - t.z0) / t.step
      if (fx < 0 || fz < 0 || fx >= t.n - 1 || fz >= t.n - 1) continue
      const i = Math.floor(fx), j = Math.floor(fz), a = fx - i, b = fz - j
      const h00 = t.h[j * t.n + i], h10 = t.h[j * t.n + i + 1], h01 = t.h[(j + 1) * t.n + i], h11 = t.h[(j + 1) * t.n + i + 1]
      const h = a + b <= 1 ? h00 + (h10 - h00) * a + (h01 - h00) * b : h11 + (h01 - h11) * (1 - a) + (h10 - h11) * (1 - b)
      if (h > best) best = h
    }
    return best
  }
}
// The colour of a hill's surface from its height and slope: soil at the foot, scrub on the
// lower slopes, bare brown rock where it is steep and near the top. At the very foot it runs
// into the colour of the flat land, so a hill has no outline.
const HILL = { LAND: new THREE.Color('#d2c5a2'), SOIL: new THREE.Color('#c4ae84'), SCRUB: new THREE.Color('#a39b68'), ROCK: new THREE.Color('#7f6a50'), CREST: new THREE.Color('#9a8062') }
function hillColor(c, h, slope) {
  const steep = Math.min(1, slope / 0.32)
  return c.copy(HILL.SOIL).lerp(HILL.SCRUB, Math.min(1, h / 12)).lerp(HILL.CREST, Math.min(1, Math.max(0, (h - 35) / 70))).lerp(HILL.ROCK, steep).lerp(HILL.LAND, 1 - Math.min(1, h / 9))
}

// ---------- relief: the hills of the whole district (scripts/fetch_relief.py)
// `relief.tiles` maps "ix_iz" to the heights of one 20 km square, in decimetres, on a grid of
// `n` x `n` points `step` metres apart. Returns the height of the ground in metres at (x, z)
// in district metres, read off the same triangles the hills are drawn with.
export function makeRelief(relief) {
  if (!relief) return null
  const { size, step, n, tiles } = relief
  let lx = NaN, lz = NaN, last = null
  return (x, z) => {
    const tx = Math.floor(x / size), tz = Math.floor(z / size)
    if (tx !== lx || tz !== lz) (lx = tx), (lz = tz), (last = tiles.get(tx + '_' + tz) || null)
    if (!last) return 0
    const fx = (x - tx * size) / step, fz = (z - tz * size) / step
    const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fz)), a = fx - i, b = fz - j
    const h00 = last[j * n + i], h10 = last[j * n + i + 1], h01 = last[(j + 1) * n + i], h11 = last[(j + 1) * n + i + 1]
    return (a + b <= 1 ? h00 + (h10 - h00) * a + (h01 - h00) * b : h11 + (h01 - h11) * (1 - a) + (h10 - h11) * (1 - b)) / 10
  }
}
// The mesh of one 20 km square of hills, in metres from the square's north-west corner.
// Only the cells that rise above the flat map get triangles.
export function reliefGeometry(relief, key) {
  const { step, n } = relief
  const t = relief.tiles.get(key)
  const H = (i, j) => t[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))] / 10
  const pos = new Float32Array(n * n * 3), nrm = new Int8Array(n * n * 3), col = new Uint8Array(n * n * 3)
  const c = new THREE.Color()
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const o = (j * n + i) * 3, h = H(i, j)
      const dx = (H(i + 1, j) - H(i - 1, j)) / (2 * step), dz = (H(i, j + 1) - H(i, j - 1)) / (2 * step)
      const l = Math.hypot(dx, 1, dz)
      hillColor(c, h, Math.hypot(dx, dz))
      pos[o] = i * step; pos[o + 1] = h; pos[o + 2] = j * step
      nrm[o] = Math.round((-dx / l) * 127); nrm[o + 1] = Math.round((1 / l) * 127); nrm[o + 2] = Math.round((-dz / l) * 127)
      col[o] = Math.round(c.r * 255); col[o + 1] = Math.round(c.g * 255); col[o + 2] = Math.round(c.b * 255)
    }
  const idx = []
  for (let j = 0; j < n - 1; j++)
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, d = a + n, e = d + 1
      if (Math.max(t[a], t[b], t[d], t[e]) < 3) continue // flat: leave the map as it is
      idx.push(a, d, b, b, d, e)
    }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3, true))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1))
  g.computeBoundingSphere()
  return g
}
// The same square for the far view of the whole district: one point in every `stride` (400 m
// apart). Each point takes the highest ground around it, so a narrow hill is not lost, and
// the slopes are made `steep` times stronger for the lighting, so the sun's shading on the
// hills shows from 400 km up. It is drawn as a flat map layer (materials.js hillFarMaterial).
export function reliefOverview(relief, key, stride = 4, steep = 3.5) {
  const { step, n } = relief
  const t = relief.tiles.get(key)
  const m = (n - 1) / stride + 1, S = step * stride, half = stride >> 1
  const hs = new Float32Array(m * m)
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      let top = 0
      for (let b = Math.max(0, j * stride - half); b <= Math.min(n - 1, j * stride + half); b++)
        for (let a = Math.max(0, i * stride - half); a <= Math.min(n - 1, i * stride + half); a++) if (t[b * n + a] > top) top = t[b * n + a]
      hs[j * m + i] = top / 10
    }
  const H = (i, j) => hs[Math.min(m - 1, Math.max(0, j)) * m + Math.min(m - 1, Math.max(0, i))]
  const pos = new Float32Array(m * m * 3), nrm = new Int8Array(m * m * 3), col = new Uint8Array(m * m * 3)
  const c = new THREE.Color()
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const o = (j * m + i) * 3, h = H(i, j)
      const dx = (H(i + 1, j) - H(i - 1, j)) / (2 * S), dz = (H(i, j + 1) - H(i, j - 1)) / (2 * S)
      const l = Math.hypot(dx * steep, 1, dz * steep)
      hillColor(c, h, Math.hypot(dx, dz) * 2)
      pos[o] = i * S; pos[o + 1] = h; pos[o + 2] = j * S
      nrm[o] = Math.round(((-dx * steep) / l) * 127); nrm[o + 1] = Math.round((1 / l) * 127); nrm[o + 2] = Math.round(((-dz * steep) / l) * 127)
      col[o] = Math.round(c.r * 255); col[o + 1] = Math.round(c.g * 255); col[o + 2] = Math.round(c.b * 255)
    }
  const idx = []
  for (let j = 0; j < m - 1; j++)
    for (let i = 0; i < m - 1; i++) {
      const a = j * m + i, b = a + 1, d = a + m, e = d + 1
      if (Math.max(hs[a], hs[b], hs[d], hs[e]) < 0.3) continue
      idx.push(a, d, b, b, d, e)
    }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true))
  g.setAttribute('color', new THREE.BufferAttribute(col, 3, true))
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1))
  g.computeBoundingSphere()
  return g
}
// A polyline with extra points so that no two are more than `step` metres apart. The corners stay.
export function densify(pts, step) {
  const out = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const k = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step)
    for (let m = 1; m < k; m++) out.push([a[0] + ((b[0] - a[0]) * m) / k, a[1] + ((b[1] - a[1]) * m) / k])
    out.push(b)
  }
  return out
}

// The hill's surface: soil and dry grass on gentle ground, bare rock where it is steep.
function terrainGeo(terrains) {
  const pos = [], nrm = [], col = []
  const c = new THREE.Color()
  for (const t of terrains) {
    const H = (i, j) => t.h[Math.min(t.n - 1, Math.max(0, j)) * t.n + Math.min(t.n - 1, Math.max(0, i))]
    const vert = (i, j) => {
      const h = H(i, j)
      // slope from the neighbours gives the normal and the colour
      const dx = (H(i + 1, j) - H(i - 1, j)) / (2 * t.step), dz = (H(i, j + 1) - H(i, j - 1)) / (2 * t.step)
      const l = Math.hypot(dx, 1, dz)
      hillColor(c, h, Math.hypot(dx, dz))
      pos.push(t.x0 + i * t.step, h, t.z0 + j * t.step)
      nrm.push(Math.round((-dx / l) * 127), Math.round((1 / l) * 127), Math.round((-dz / l) * 127))
      col.push(Math.round(c.r * 255), Math.round(c.g * 255), Math.round(c.b * 255))
    }
    for (let j = 0; j < t.n - 1; j++)
      for (let i = 0; i < t.n - 1; i++) {
        if (Math.max(H(i, j), H(i + 1, j), H(i, j + 1), H(i + 1, j + 1)) < 0.3) continue // flat: leave the map as it is
        vert(i, j), vert(i, j + 1), vert(i + 1, j)
        vert(i + 1, j), vert(i, j + 1), vert(i + 1, j + 1)
      }
  }
  return { pos: new Float32Array(pos), nrm: new Int8Array(nrm), col: new Uint8Array(col), ext: null }
}

// Phone build: lighter buildings, buildings only within LITE_RADIUS of the centre, fewer
// trees and no lane dashes. Set per build from data.lite.
let LITE = false
const LITE_RADIUS = 4500
export function buildCity(data) {
  LITE = !!data.lite
  const rand = rng(1234)
  const asphalt = new THREE.Color('#45474c')

  // ---------- roads
  const minor = buf(), major = buf(), foot = buf(), marks = buf(), median = buf(), overlay = buf()
  const majorRoads = []
  const white = new THREE.Color('#e9e7e1'), yellow = new THREE.Color('#e0b53a')
  const paver = new THREE.Color('#a8a196'), divider = new THREE.Color('#c9c4ba')
  const trees = []
  const walkways = []
  const footCandidates = []
  const roadGrid = makeRoadGrid()
  const groundGrid = makeRoadGrid() // roads at ground level (pillars must not stand on them)
  const elevGrid = makeRoadGrid() // raised roads (no trees underneath)
  const blocked = makeBlocker(data.buildings)
  // hills: the height of the ground above the flat map (0 everywhere in most towns)
  // Two sources: the district's hills (`ground0`, 100 m grid) and the town's own finer hills
  // (`terrains`: Bhujia Dungar, Kalo Dungar). The higher of the two is the ground.
  const terrains = data.terrains || []
  const fine = makeGround(terrains)
  const ground0 = data.ground0 || null
  const ground = ground0 ? (x, z) => Math.max(fine(x, z), ground0(x, z)) : fine
  const hilly = terrains.length > 0 || !!ground0
  // does a line touch raised ground? (its corners and the middle of each piece)
  const onHill = hilly
    ? (pts) => {
        for (let i = 0; i < pts.length; i++) {
          if (ground(pts[i][0], pts[i][1]) > 0.15) return true
          if (i && ground((pts[i][0] + pts[i - 1][0]) / 2, (pts[i][1] + pts[i - 1][1]) / 2) > 0.15) return true
        }
        return false
      }
    : () => false
  // heights of flyovers and their ramps come with the roads: the district works them out
  // over the whole road network before it is cut at the town circles (district.js)
  const elev = new Map()
  data.roads.forEach((r, i) => r.h && elev.set(i, r.h))
  const deck = buf()
  const decks = []

  for (const [ri, r0] of data.roads.entries()) {
    let r = r0
    const h = elev.get(ri) // per-vertex height above ground, only for flyovers and their ramps
    // on a hill the road follows the ground: add points every 12 m and read the height at each
    let g = null
    if (!h && onHill(r.pts)) {
      const pts = densify(r.pts, 12)
      // a little clear of the surface, which bends between these points
      const gg = pts.map((q) => ground(q[0], q[1]) + 0.35)
      if (gg.some((v) => v > 0.5)) (r = { ...r, pts }), (g = gg)
    }
    if (r.type === 'path') {
      // tracks, steps and footpaths up a hill: a narrow paved strip
      addRibbon(foot, r.pts, 2.4, g ? g.map((v) => v + Y.footpath) : Y.footpath, paver)
      continue
    }
    const st = ROAD_STYLE[r.type] || { w: 4 }
    // measured width (scripts/measure_road_widths.py) or the usual width for the road type
    const w = r.w || st.w + (r.lanes > 2 ? (r.lanes - 2) * 1.5 : 0)
    const cum = [0]
    for (let i = 1; i < r.pts.length; i++) cum.push(cum[i - 1] + Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]))
    const len = cum[cum.length - 1]
    if (len < 1) continue
    roadGrid.add(r.pts, w / 2)
    if (h) elevGrid.add(r.pts, w / 2 + 2.5), decks.push([r.pts, w, h, st.major ? Y.major : Y.minor])
    else groundGrid.add(r.pts, w / 2)
    const lift = (y) => (h ? Array.from(h, (v) => v + y) : g ? g.map((v) => v + y) : y)
    const runs = groundRuns(r.pts, h)

    if (st.major) {
      const link = r.type.endsWith('_link')
      const twoWay = !r.oneway
      const hasMedian = twoWay && !link && w >= 11
      const lanesPerDir = r.oneway ? Math.max(1, Math.round(w / 3.5)) : Math.max(1, Math.floor((w / 2 - (hasMedian ? 0.6 : 0)) / 3.4))
      // no footpath up on a flyover; on a hill it follows the ground with the road
      if (g) addRibbon(foot, r.pts, w + 6, lift(Y.footpath), paver)
      else for (const run of runs) addRibbon(foot, run, w + 6, Y.footpath, paver)
      addRibbon(major, r.pts, w, lift(Y.major), asphalt)
      const vStart = overlay.n / 3
      const vCount = addRibbon(overlay, r.pts, w * 0.92, lift(Y.overlay), new THREE.Color('#888'))
      // markings
      addRibbon(marks, offsetLine(r.pts, w / 2 - 0.5), 0.2, lift(Y.marking), white)
      addRibbon(marks, offsetLine(r.pts, -(w / 2 - 0.5)), 0.2, lift(Y.marking), white)
      if (hasMedian) addCurb(median, r.pts, 1.2, lift(Y.median), 0.35, divider)
      else if (twoWay) addDashes(marks, r.pts, cum, 0, 3, 5, 0.18, lift(Y.marking), yellow)
      const half = r.oneway ? w : w / 2 - (hasMedian ? 0.6 : 0)
      const lw = half / lanesPerDir
      for (let k = 1; k < lanesPerDir; k++) {
        const o = (hasMedian ? 0.6 : 0) + k * lw
        if (r.oneway) addDashes(marks, r.pts, cum, -w / 2 + k * lw, 3, 6, 0.15, lift(Y.marking), white)
        else {
          addDashes(marks, r.pts, cum, o, 3, 6, 0.15, lift(Y.marking), white)
          addDashes(marks, r.pts, cum, -o, 3, 6, 0.15, lift(Y.marking), white)
        }
      }
      for (const run of runs) {
        const rc = cumOf(run)
        if (!link && rc[rc.length - 1] > 40) footCandidates.push({ pts: run, off: w / 2 + 1.5, sides: r.oneway ? [1] : [1, -1] })
        // avenue trees (neem / gulmohar) along the footpath
        // a one-way half of a divided road only has a footpath on its left (outer) side
        if (!link) plantAlong(run, rc, w / 2 + 3, 20, 0.75, r.oneway ? [1] : [1, -1])
      }
      // `h` is what the traffic drives on: the flyover's height, or the ground's on a hill
      majorRoads.push({ id: r.id, name: r.name, type: r.type, oneway: r.oneway, w, pts: r.pts, cum, len, vStart, vCount, lanesPerDir, hasMedian, h: h || (g ? Float32Array.from(g) : null) })
    } else {
      addRibbon(minor, r.pts, w, lift(Y.minor), r.type === 'service' ? new THREE.Color('#55565a') : new THREE.Color('#4b4d52'))
      if (r.type === 'residential' || r.type === 'unclassified') for (const run of runs) plantAlong(run, cumOf(run), w / 2 + 2, 28, 0.3)
    }
  }

  // flyover decks, pillars kept off the roads below
  for (const [pts, w, h, y] of decks) addDeck(deck, pts, w, h, y, (x, z) => groundGrid.onRoad(x, z, 1.2))
  // nothing grows under a flyover deck
  for (let i = trees.length - 5; i >= 0; i -= 5) if (elevGrid.onRoad(trees[i], trees[i + 1], 0)) trees.splice(i, 5)

  // old fort and town walls (OpenStreetMap barrier=city_wall): a thick stone wall in 3 m
  // pieces, each on its own ground, with alternate pieces taller (battlements) and a square
  // bastion at the ends and corners. On Bhujia Dungar it runs along the ridge.
  const wallStone = new THREE.Color('#b5a182'), bastionStone = new THREE.Color('#a9967a')
  for (const line of data.walls || []) {
    if (line.length < 2) continue
    const pts = resample(line, 3)
    pts.push(line[line.length - 1])
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      const len = Math.hypot(b[0] - a[0], b[1] - a[1])
      if (len < 0.2) continue
      const ga = ground(a[0], a[1]), gb = ground(b[0], b[1])
      addBox(deck, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (b[0] - a[0]) / len, (b[1] - a[1]) / len, len / 2 + 0.05, 1.1, Math.min(ga, gb) - 0.4, Math.max(ga, gb) + (i % 2 ? 4.4 : 5.3), wallStone)
    }
    let last = null
    line.forEach((q, i) => {
      const prev = line[i - 1], next = line[i + 1]
      const turn = prev && next ? Math.abs(Math.atan2((q[0] - prev[0]) * (next[1] - q[1]) - (q[1] - prev[1]) * (next[0] - q[0]), (q[0] - prev[0]) * (next[0] - q[0]) + (q[1] - prev[1]) * (next[1] - q[1]))) : 9
      if (turn < 0.4 || (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 70)) return
      last = q
      const gq = ground(q[0], q[1])
      addBox(deck, q[0], q[1], 1, 0, 2.7, 2.7, gq - 0.4, gq + 7.4, bastionStone)
    })
  }
  // the viewpoint on top of a hill (Sun Point on Bhujia Dungar): a stone platform with a mast
  for (const t of terrains) {
    if (!t.viewpoint) continue
    const [x, z, top] = t.peak
    addBox(deck, x, z, 1, 0, 8, 8, top - 1.5, top + 0.7, wallStone)
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) addBox(deck, x + a * 7.6, z + b * 7.6, 1, 0, 0.25, 0.25, top + 0.7, top + 1.8, bastionStone)
    addBox(deck, x, z, 1, 0, 0.12, 0.12, top + 0.7, top + 9, new THREE.Color('#e8e4da'))
  }

  // railway lines: ballast bed with two steel rails (below road level, so level crossings show the road)
  const ballast = new THREE.Color('#8b8378'), steel = new THREE.Color('#6d6f73')
  for (const rail of data.rails || []) {
    if (rail.pts.length < 2) continue
    addRibbon(marks, rail.pts, 3.4, 0.4, ballast)
    for (const o of [0.72, -0.72]) addRibbon(marks, offsetLine(rail.pts, o), 0.12, 0.46, steel)
  }

  // ---------- bus stops
  const transit = buf()
  // city bus stops: small shelters; bus stations: big canopies
  const stopRoof = new THREE.Color('#e67e22'), post = new THREE.Color('#5d6d7e')
  for (const st of data.transit?.stops || []) {
    const [x, z] = st.p
    const gy = ground(x, z)
    if (st.kind === 'station') {
      addBox(transit, x, z, 1, 0, 14, 7, gy + 5.5, gy + 5.9, stopRoof)
      for (const [a, c] of [[-12, -5], [12, -5], [-12, 5], [12, 5]]) addBox(transit, x + a, z + c, 1, 0, 0.25, 0.25, gy, gy + 5.5, post)
    } else {
      addBox(transit, x, z, 1, 0, 2.2, 0.9, gy + 2.5, gy + 2.65, stopRoof)
      for (const a of [-1.9, 1.9]) addBox(transit, x + a, z - 0.6, 1, 0, 0.06, 0.06, gy, gy + 2.5, post)
    }
  }

  // People only walk where the footpath is really footpath: sample each side every 2.5 m and keep
  // stretches that no carriageway (this road, a crossing street, a parallel road) or building covers.
  for (const f of footCandidates) {
    for (const side of f.sides) {
      const line = resample(offsetLine(f.pts, f.off * side), 2.5)
      let run = []
      const flush = () => {
        if (run.length >= 8) {
          const cum = [0]
          for (let i = 1; i < run.length; i++) cum.push(cum[i - 1] + Math.hypot(run[i][0] - run[i - 1][0], run[i][1] - run[i - 1][1]))
          walkways.push({ pts: run, cum, len: cum[cum.length - 1], off: 0, kind: 'footpath' })
        }
        run = []
      }
      for (const p of line) {
        if (roadGrid.onRoad(p[0], p[1], 0.7) || blocked(p[0], p[1]) || ground(p[0], p[1]) > 0.4) flush()
        else run.push(p)
      }
      flush()
    }
  }

  function plantAlong(pts, cum, off, step, prob, sides = [1, -1]) {
    const total = cum[cum.length - 1]
    if (total < 30) return
    let seg = 0
    for (let s = 12; s < total - 12; s += step) {
      while (seg < cum.length - 2 && cum[seg + 1] < s) seg++
      const a = pts[seg], b = pts[seg + 1]
      const f = (s - cum[seg]) / (cum[seg + 1] - cum[seg] || 1)
      let dx = b[0] - a[0], dz = b[1] - a[1]
      const l = Math.hypot(dx, dz) || 1
      dx /= l; dz /= l
      for (const side of sides) {
        if (rand() > prob) continue
        const x = a[0] + (b[0] - a[0]) * f + dz * off * side
        const z = a[1] + (b[1] - a[1]) * f - dx * off * side
        if (!blocked(x, z)) trees.push(x, z, 0.8 + rand() * 0.6, rand(), ground(x, z))
      }
    }
  }

  // park trees + walking loops just inside each park edge
  for (const ring of data.parks) {
    const r = cleanRing(ring)
    if (r.length < 3) continue
    {
      const ccw = ringArea(r) > 0
      const loop = offsetLine([...r, r[0]], ccw ? 4 : -4)
      const cum = [0]
      for (let i = 1; i < loop.length; i++) cum.push(cum[i - 1] + Math.hypot(loop[i][0] - loop[i - 1][0], loop[i][1] - loop[i - 1][1]))
      if (cum[cum.length - 1] > 200 && !loop.some((q) => ground(q[0], q[1]) > 0.5)) walkways.push({ pts: loop, cum, len: cum[cum.length - 1], off: 0, kind: 'park', loop: true })
    }
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const [x, z] of r) (x0 = Math.min(x0, x)), (x1 = Math.max(x1, x)), (z0 = Math.min(z0, z)), (z1 = Math.max(z1, z))
    const area = Math.abs(ringArea(r))
    const n = Math.min(600, Math.floor(area / 260))
    for (let k = 0; k < n * 2 && k < 1500; k++) {
      const x = x0 + rand() * (x1 - x0), z = z0 + rand() * (z1 - z0)
      if (pointInRing(x, z, r) && !blocked(x, z)) trees.push(x, z, 0.9 + rand() * 0.8, rand(), ground(x, z))
    }
  }
  const MAX_TREES = 30000
  const treeArr = new Float32Array(trees.slice(0, MAX_TREES * 5)) // x, z, size, random, ground height

  const triToRoad = new Int32Array(overlay.n / 9)
  majorRoads.forEach((r, idx) => {
    for (let t = r.vStart / 3; t < (r.vStart + r.vCount) / 3; t++) triToRoad[t] = idx
  })

  // ---------- buildings in 600 m tiles: the GPU skips off-screen ones and the app reveals them
  // nearest-first (lazy loading). Rooftop water tanks and temples remember their tile.
  const TILE = 600
  const bTiles = new Map() // key -> { idx, B, x0, x1, z0, z1 }
  const tileOf = (x, z) => {
    const k = Math.floor(x / TILE) + ',' + Math.floor(z / TILE)
    let t = bTiles.get(k)
    if (!t) bTiles.set(k, (t = { idx: bTiles.size, B: buf(), roofs: [], x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity }))
    return t
  }
  const bTile = new Int32Array(data.buildings.length).fill(-1)
  const tanks = []
  const tankTile = []
  const bH = new Float32Array(data.buildings.length)
  const bA = new Float32Array(data.buildings.length)
  // ---------- places of worship. A low building at a temple / mosque / church point IS that
  // place: it is replaced by the model, standing on the ground on a plinth that fills the
  // footprint. Points inside tall or very large buildings (trust offices, prayer halls in
  // apartment blocks) get nothing on the roof. Points with no building get a small shrine.
  const FAITH = [
    [/hindu|jain|buddhist|temple|mandir|derasar|swaminarayan|ashram/i, 0],
    [/muslim|mosque|masjid|dargah/i, 1],
    [/christian|catholic|church/i, 2],
    [/sikh|gurdwara/i, 3],
  ]
  const faithOf = (txt) => {
    for (const [re, t] of FAITH) if (re.test(txt)) return t
    return -1
  }
  const worshipSrc = [
    ...(data.places || []).filter((p) => p.kind === 'place_of_worship').map((p) => ({ p: p.p, t: Math.max(0, faithOf(p.name || '')), osm: true })),
    ...(data.businesses || []).map((p) => ({ p: p.p, t: p.t ?? faithOf(p.cat + ' ' + p.name) })),
  ].filter((w) => w.t >= 0)
  const templeOf = new Map() // building index -> faith
  const shrines = []
  // landmark temples named in scripts/config.json: the building itself is tagged
  const KIND_FAITH = { temple: 0, mosque: 1, church: 2, gurdwara: 3 }
  data.buildings.forEach((b, i) => b.kind in KIND_FAITH && templeOf.set(i, KIND_FAITH[b.kind]))
  {
    const taken = []
    for (const w of worshipSrc) {
      const [x, z] = w.p
      if (taken.some(([tx, tz]) => Math.hypot(tx - x, tz - z) < 25)) continue
      taken.push([x, z])
      // the point is often a few metres off the footprint: take the building it almost touches
      let bi = blocked.find(x, z)
      if (bi < 0) bi = blocked.near(x, z, 10)
      if (bi >= 0) {
        if (templeOf.has(bi)) continue
        const b = data.buildings[bi]
        const area = Math.abs(ringArea(cleanRing(b.pts)))
        const h = buildingHeight(b, bi, area)
        if (area < 12 || h > 14 || area > (w.osm ? 6000 : 1200)) continue
        templeOf.set(bi, w.t)
      } else if (!roadGrid.onRoad(x, z, 1.5)) shrines.push([x, z, w.t])
    }
  }
  const worship = []
  const worshipTile = []
  const templeStone = new THREE.Color('#ddd2bd')

  const pondStone = new THREE.Color('#b9a888'), pondWater = new THREE.Color('#3c879c')
  data.buildings.forEach((b, i) => {
    const area0 = Math.abs(ringArea(cleanRing(b.pts)))
    if (area0 < 8) return
    // on a hill a building stands on its lowest corner; `rise` is how much the ground climbs under it
    let yb = 0, rise = 0
    if (hilly) {
      const gs = b.pts.map((q) => ground(q[0], q[1]))
      yb = Math.min(...gs)
      rise = Math.max(...gs) - yb
    }
    if (templeOf.has(i) || b.kind === 'reservoir') {
      const T = tileOf(b.pts[0][0], b.pts[0][1])
      bTile[i] = T.idx
      for (const [x, z] of b.pts) (T.x0 = Math.min(T.x0, x)), (T.x1 = Math.max(T.x1, x)), (T.z0 = Math.min(T.z0, z)), (T.z1 = Math.max(T.z1, z))
      const v0 = T.B.n / 3
      if (b.kind === 'reservoir') {
        // a walled pond (the check dams of a memorial park): a level stone tank, tall on its
        // downhill side like a dam, with the water just below the rim
        const top = rise + 0.9
        addPlinth(T.B, b.pts, top, pondStone)
        const r = cleanRing(b.pts)
        const cx = r.reduce((a, q) => a + q[0], 0) / r.length, cz = r.reduce((a, q) => a + q[1], 0) / r.length
        const inner = r.map((q) => [cx + (q[0] - cx) * 0.86, cz + (q[1] - cz) * 0.86])
        const first = T.B.n / 9
        addFlat(T.B, inner, top + 0.04)
        for (let t = first; t < T.B.n / 9; t++) {
          T.B.extTri(t, [0, -1, top + 50, 0])
          for (let v = t * 3; v < t * 3 + 3; v++) (T.B.col[v * 3] = u8(pondWater.r)), (T.B.col[v * 3 + 1] = u8(pondWater.g)), (T.B.col[v * 3 + 2] = u8(pondWater.b))
        }
      } else {
        const f = addPlinth(T.B, b.pts, rise + 0.8, templeStone)
        worship.push(f.cx, yb + rise + 0.8, f.cz, f.size, templeOf.get(i), f.rot)
        worshipTile.push(T.idx)
      }
      if (yb > 0.05) T.B.lift(v0, yb)
      return
    }
    const h = buildingHeight(b, i, area0)
    bA[i] = area0
    // facade style: 0 apartments (windows, balconies), 1 commercial (ribbon glazing), 2 old house,
    // 3 godown or shed (sheet walls, roller doors), 4 museum or palace (stone, arched windows)
    const k = b.kind
    let style = 0
    if (k === 'warehouse' || k === 'industrial' || k === 'shed' || k === 'tank') style = 3
    else if (k === 'memorial') style = 5
    else if (k in HERITAGE) style = 4
    else if (k === 'commercial' || k === 'office' || k === 'retail' || k === 'hospital') style = 1
    else if (h < 8.5) style = 2
    else if (h > 25 && hash01(i * 29 + 5) < 0.3) style = 1
    const tone =
      style === 5 ? MEMORIAL
      : style === 4 ? HERITAGE[k]
      : style === 3 ? SHEET[Math.floor(hash01(i) * SHEET.length)]
      : hash01(i * 3 + 1) < 0.12 ? PAINTED[Math.floor(hash01(i * 5) * PAINTED.length)]
      : BUILDING_TONES[Math.floor(hash01(i) * BUILDING_TONES.length)]
    const T = tileOf(b.pts[0][0], b.pts[0][1])
    bTile[i] = T.idx
    for (const [x, z] of b.pts) (T.x0 = Math.min(T.x0, x)), (T.x1 = Math.max(T.x1, x)), (T.z0 = Math.min(T.z0, z)), (T.z1 = Math.max(T.z1, z))
    const v0 = T.B.n / 3
    const roofRange = addBuilding(T.B, b.pts, h, tone, style, hash01(i * 31 + 7))
    const hr = h - Math.min(PARAPET, h * 0.2)
    if (style === 4 && area0 > 150) addHeritageRoof(T.B, b.pts, hr, tone, b.tower || 0)
    if (yb > 0.05) T.B.lift(v0, yb)
    bH[i] = hr + yb
    if (roofRange && roofRange[1]) {
      // centre and a sampling radius for reading the roof colour off satellite imagery
      const rr = cleanRing(b.pts)
      const cx = rr.reduce((a, p) => a + p[0], 0) / rr.length, cz = rr.reduce((a, p) => a + p[1], 0) / rr.length
      T.roofs.push(cx, cz, Math.sqrt(area0) * 0.22, roofRange[0], roofRange[1])
    }
    const r = cleanRing(b.pts)
    const area = Math.abs(ringArea(r))
    if (style < 3 && area > 45 && hash01(i * 11) < 0.45) {
      const c = r.reduce((a, p) => [a[0] + p[0] / r.length, a[1] + p[1] / r.length], [0, 0])
      if (!pointInRing(c[0], c[1], r)) return
      const n = area > 300 ? 1 + Math.floor(hash01(i * 17) * 2) : 1
      for (let k = 0; k < n; k++) {
        const ox = (hash01(i * 19 + k) - 0.5) * Math.min(6, Math.sqrt(area) * 0.4)
        const oz = (hash01(i * 23 + k) - 0.5) * Math.min(6, Math.sqrt(area) * 0.4)
        if (pointInRing(c[0] + ox, c[1] + oz, r)) tanks.push(c[0] + ox, hr + yb, c[1] + oz), tankTile.push(T.idx)
      }
    }
  })

  for (const [x, z, t] of shrines) worship.push(x, ground(x, z), z, 5, t, hash01(Math.round(x * 7 + z)) * 6.28), worshipTile.push(-1)

  // ---------- parks (lakes and rivers are drawn by the district layer)
  const park = buf()
  data.parks.forEach((ring) => addFlat(park, ring, Y.park))

  // ---------- search index: the town's named streets
  const roadIdx = new Map()
  for (const r of data.roads) {
    if (!r.name) continue
    const L = r.pts.length
    const prev = roadIdx.get(r.name)
    if (!prev || prev.n < L) roadIdx.set(r.name, { n: L, p: r.pts[Math.floor(L / 2)] })
  }
  const searchIndex = [...roadIdx.entries()].map(([name, v]) => ({ name, kind: 'Road', p: v.p }))

  return {
    majorRoads,
    triToRoad,
    majorGeo: makeGeo(major),
    overlayGeo: makeGeo(overlay),
    footGeo: makeGeo(foot),
    markGeo: makeGeo(marks),
    medianGeo: makeGeo(median),
    deckGeo: makeGeo(deck),
    transitGeo: makeGeo(transit),
    minorGeo: makeGeo(minor),
    buildingTiles: [...bTiles.values()].map((t) => makeGeo(t.B)),
    // per tile: centre x, centre z, radius
    tileInfo: new Float32Array([...bTiles.values()].flatMap((t) => [(t.x0 + t.x1) / 2, (t.z0 + t.z1) / 2, Math.hypot(t.x1 - t.x0, t.z1 - t.z0) / 2])),
    tankTile: new Int32Array(tankTile),
    // per building tile: [cx, cz, radius, roofStart, roofCount] per building
    roofInfo: [...bTiles.values()].map((t) => new Float32Array(t.roofs)),
    worshipTile: new Int32Array(worshipTile),
    parkGeo: makeGeo(park),
    terrainGeo: terrainGeo(terrains),
    trees: treeArr,
    tanks: new Float32Array(tanks),
    worship: new Float32Array(worship),
    walkways,
    searchIndex,
    buildingCount: data.buildings.length,
    release: data.release,
  }
}

// local metres <-> lat/lon
export function toLatLon(center, x, z) {
  const R = 6378137
  const k = Math.cos((center.lat * Math.PI) / 180)
  return { lat: center.lat - (z / R) * (180 / Math.PI), lon: center.lon + (x / (R * k)) * (180 / Math.PI) }
}
export function fromLatLon(center, lat, lon) {
  const R = 6378137
  const k = Math.cos((center.lat * Math.PI) / 180)
  return [((lon - center.lon) * Math.PI) / 180 * R * k, -((lat - center.lat) * Math.PI) / 180 * R]
}

const C_FREE = new THREE.Color('#2ecc71')
const C_SLOW = new THREE.Color('#f5a524')
const C_JAM = new THREE.Color('#e5383b')
const C_STOP = new THREE.Color('#8a0f14')
export function congestionColor(c, out = new THREE.Color()) {
  if (c < 0.35) return out.copy(C_FREE).lerp(C_SLOW, c / 0.35)
  if (c < 0.65) return out.copy(C_SLOW).lerp(C_JAM, (c - 0.35) / 0.3)
  return out.copy(C_JAM).lerp(C_STOP, Math.min(1, (c - 0.65) / 0.35))
}
