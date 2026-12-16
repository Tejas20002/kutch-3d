import { useEffect, useMemo, useRef } from 'react'
import { Q } from '../quality.js'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { Y, hash01 } from './geometry.js'
import { vehicleMaterial } from './materials.js'

// ---------- vehicle models (low-poly, real-world metres) ----------
function box(w, h, l, x, y, z, color, glow = [0, 0, 0]) {
  const g = new THREE.BoxGeometry(w, h, l).toNonIndexed()
  g.translate(x, y, z)
  const n = g.attributes.position.count
  const c = new THREE.Color(color)
  g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [c.r, c.g, c.b]).flat(), 3))
  g.setAttribute('aGlow', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => glow).flat(), 3))
  return g
}
const HEAD = [1, 0.92, 0.75], TAIL = [1, 0.04, 0.02]
const WHEEL = '#111', GLASS = '#1b222b', BODY = '#ffffff'

const MODELS = {
  bike: () => [
    box(0.32, 0.45, 1.8, 0, 0.55, 0, '#202020'),
    box(0.12, 0.6, 0.6, 0, 0.3, 0.6, WHEEL),
    box(0.12, 0.6, 0.6, 0, 0.3, -0.6, WHEEL),
    box(0.5, 0.65, 0.42, 0, 1.15, -0.15, BODY), // rider shirt (tinted per instance)
    box(0.3, 0.3, 0.3, 0, 1.62, -0.1, '#3a2a20'), // head / helmet
    box(0.18, 0.12, 0.08, 0, 0.85, 0.92, '#fff', HEAD),
    box(0.16, 0.08, 0.06, 0, 0.75, -0.92, '#f00', TAIL),
  ],
  rickshaw: () => [
    box(1.3, 0.75, 2.6, 0, 0.62, 0, BODY),
    box(1.38, 0.95, 1.95, 0, 1.45, -0.25, '#151515'), // black canopy
    box(1.2, 0.5, 0.05, 0, 1.25, 0.75, GLASS),
    box(0.16, 0.55, 0.55, 0, 0.28, 1.05, WHEEL),
    box(0.16, 0.55, 0.55, -0.62, 0.28, -0.85, WHEEL),
    box(0.16, 0.55, 0.55, 0.62, 0.28, -0.85, WHEEL),
    box(0.22, 0.14, 0.06, 0, 0.95, 1.31, '#fff', HEAD),
    box(0.16, 0.1, 0.05, -0.5, 0.6, -1.31, '#f00', TAIL),
    box(0.16, 0.1, 0.05, 0.5, 0.6, -1.31, '#f00', TAIL),
  ],
  car: () => [
    box(1.78, 0.72, 4.25, 0, 0.62, 0, BODY),
    box(1.58, 0.6, 2.2, 0, 1.28, -0.25, GLASS),
    box(1.5, 0.06, 2.0, 0, 1.6, -0.25, BODY),
    ...[[-0.8, 1.35], [0.8, 1.35], [-0.8, -1.35], [0.8, -1.35]].map(([x, z]) => box(0.24, 0.62, 0.62, x, 0.31, z, WHEEL)),
    box(0.38, 0.14, 0.05, -0.6, 0.78, 2.13, '#fff', HEAD),
    box(0.38, 0.14, 0.05, 0.6, 0.78, 2.13, '#fff', HEAD),
    box(0.38, 0.14, 0.05, -0.62, 0.82, -2.13, '#f00', TAIL),
    box(0.38, 0.14, 0.05, 0.62, 0.82, -2.13, '#f00', TAIL),
  ],
  bus: () => [
    box(2.5, 2.4, 11, 0, 1.6, 0, BODY),
    box(2.53, 0.95, 10.2, 0, 2.2, -0.2, GLASS),
    box(2.4, 1.0, 0.05, 0, 2.2, 5.51, GLASS),
    ...[[-1.15, 3.6], [1.15, 3.6], [-1.15, -3.4], [1.15, -3.4]].map(([x, z]) => box(0.3, 1.0, 1.0, x, 0.5, z, WHEEL)),
    box(0.4, 0.2, 0.05, -0.9, 0.9, 5.52, '#fff', HEAD),
    box(0.4, 0.2, 0.05, 0.9, 0.9, 5.52, '#fff', HEAD),
    box(0.3, 0.3, 0.05, -1.0, 1.0, -5.52, '#f00', TAIL),
    box(0.3, 0.3, 0.05, 1.0, 1.0, -5.52, '#f00', TAIL),
  ],
}

// Gujarat town mix: lots of two-wheelers and autos.
const TYPES = [
  { key: 'bike', share: 0.38, len: 1.9, vmax: 12, colors: ['#c0392b', '#2c3e50', '#ecf0f1', '#2980b9', '#8e44ad', '#f39c12', '#27ae60', '#d35400', '#7f8c8d'] },
  { key: 'rickshaw', share: 0.22, len: 2.7, vmax: 9, colors: ['#f2cf1d', '#3f9b3a', '#e5c21a', '#4caf50'] },
  { key: 'car', share: 0.34, len: 4.3, vmax: 14, colors: ['#f4f4f4', '#f4f4f4', '#c7cbd1', '#9aa0a8', '#1f2a44', '#8c1c13', '#2b2b2b', '#5b7fa6', '#b88a2f'] },
  { key: 'bus', share: 0.06, len: 11, vmax: 11, colors: ['#c0392b', '#d35400', '#1f6fb2'] },
]
const MAX = Q.vehicles
const S0 = 1.6, T = 1.1, A = 1.6, Bd = 3.0 // IDM params
const CYCLE = 70, GREEN = 32, AMBER = 3

// One per loaded town. `live` is a ref: false while the town is too far away to be seen, so
// the simulation of that town pauses.
export default function Vehicles({ roads, traffic, live }) {
  const meshes = useRef([])
  const geos = useMemo(() => TYPES.map((t) => mergeGeometries(MODELS[t.key]())), [])
  const material = useMemo(() => vehicleMaterial(), [])
  const S = useMemo(
    () => ({
      n: 0,
      road: new Int32Array(MAX), dir: new Int8Array(MAX), lane: new Float32Array(MAX), s: new Float32Array(MAX),
      v: new Float32Array(MAX), type: new Uint8Array(MAX), slot: new Int32Array(MAX), sf: new Float32Array(MAX),
      groups: [], counts: [0, 0, 0, 0], key: null,
    }),
    [],
  )

  // Distribute vehicles per lane. Only re-seed when the congestion picture changes substantially.
  useEffect(() => () => ((S.key = null), (S.n = 0)), [S]) // re-seed after remount / hot reload

  useEffect(() => {
    if (!traffic || meshes.current.some((m) => !m) || meshes.current.length < TYPES.length) return
    const key = traffic.override + ':' + Math.round(traffic.overall * 20)
    if (S.key === key) return
    S.key = key
    const per = traffic.per
    const plan = []
    let total = 0
    roads.forEach((r, i) => {
      const c = per[i]
      const dens = 1.2 + 125 * Math.pow(c, 1.7) // vehicles per lane-km
      const dirs = r.oneway ? [1] : [1, -1]
      for (const dir of dirs)
        for (let lane = 0; lane < r.lanesPerDir; lane++) {
          const want = (dens * r.len) / 1000
          const n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0)
          if (n) plan.push({ i, dir, lane, n, c }), (total += n)
        }
    })
    const scale = total > MAX ? MAX / total : 1
    const color = new THREE.Color()
    let k = 0
    const counts = [0, 0, 0, 0]
    S.groups = []
    for (const p of plan) {
      const r = roads[p.i]
      const n = Math.round(p.n * scale)
      const members = []
      const queued = p.c > 0.45 && Math.random() < p.c
      let s = queued ? r.len - 3 - Math.random() * r.len * 0.15 : r.len * (0.9 + 0.1 * Math.random())
      let prevLen = 0
      for (let m = 0; m < n && k < MAX; m++) {
        let ti = pickType(Math.random())
        if (TYPES[ti].key === 'bus' && !/trunk|primary|secondary/.test(r.type)) ti = 2
        const ty = TYPES[ti]
        s -= (prevLen + ty.len) / 2 + (queued ? S0 + Math.random() * 1.5 : (r.len / Math.max(1, n)) * (0.5 + Math.random()))
        if (s < 0) break
        prevLen = ty.len
        S.road[k] = p.i
        S.dir[k] = p.dir
        S.s[k] = s
        S.type[k] = ti
        S.sf[k] = 0.85 + Math.random() * 0.3
        S.v[k] = queued ? 0 : ty.vmax * 0.6
        const half = r.oneway ? r.w : r.w / 2 - (r.hasMedian ? 0.6 : 0)
        const lw = half / r.lanesPerDir
        const jitter = ty.key === 'bike' ? (Math.random() - 0.5) * lw * 0.5 : (Math.random() - 0.5) * 0.3
        S.lane[k] = r.oneway ? -r.w / 2 + lw * (p.lane + 0.5) + jitter : (r.hasMedian ? 0.6 : 0) + lw * (p.lane + 0.5) + jitter
        S.slot[k] = counts[ti]++
        meshes.current[ti].setColorAt(S.slot[k], color.set(ty.colors[Math.floor(Math.random() * ty.colors.length)]))
        members.push(k)
        k++
      }
      if (members.length) S.groups.push({ road: p.i, dir: p.dir, m: members, phase: hash01(r.id * 2 + (p.dir > 0 ? 1 : 0)) * CYCLE, signal: hash01(r.id + 77) > 0.4 && r.len > 60 })
    }
    S.n = k
    S.counts = counts
    meshes.current.forEach((mesh, ti) => {
      mesh.count = counts[ti]
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    })
  }, [traffic, roads, S])

  const o = useMemo(() => new THREE.Object3D(), [])
  useFrame(({ clock }, dtRaw) => {
    if (!traffic || !S.n || meshes.current.length < TYPES.length || meshes.current.some((m) => !m)) return
    if (live && !live.current) return
    const dt = Math.min(dtRaw, 0.05)
    const t = clock.elapsedTime
    const per = traffic.per
    for (const g of S.groups) {
      const r = roads[g.road]
      const c = per[g.road]
      const m = g.m
      // keep members sorted front-to-back (insertion sort, nearly sorted already)
      for (let a = 1; a < m.length; a++) {
        const x = m[a]
        let b = a - 1
        while (b >= 0 && S.s[m[b]] < S.s[x]) (m[b + 1] = m[b]), b--
        m[b + 1] = x
      }
      const ph = (t + g.phase) % CYCLE
      const red = g.signal && ph > GREEN
      const amber = g.signal && ph > GREEN && ph < GREEN + AMBER
      const stopLine = r.len - 3
      for (let a = 0; a < m.length; a++) {
        const k = m[a]
        const ty = TYPES[S.type[k]]
        const v0 = Math.max(1.2, ty.vmax * S.sf[k] * (1 - 0.88 * c))
        let gap = Infinity, vl = 0
        if (a > 0) {
          const L = m[a - 1]
          gap = S.s[L] - S.s[k] - (TYPES[S.type[L]].len + ty.len) / 2
          vl = S.v[L]
        } else if (red) {
          const d = stopLine - S.s[k] - ty.len / 2
          if (d > -1 && !(amber && d < S.v[k] * 1.2)) (gap = d + S0), (vl = 0)
        }
        const v = S.v[k]
        const sStar = S0 + Math.max(0, v * T + (v * (v - vl)) / (2 * Math.sqrt(A * Bd)))
        const acc = A * (1 - Math.pow(v / v0, 4) - (gap === Infinity ? 0 : (sStar / Math.max(gap, 0.1)) ** 2))
        let nv = Math.max(0, v + Math.max(-9, acc) * dt)
        let ns = S.s[k] + nv * dt
        if (a > 0) {
          const L = m[a - 1]
          const lim = S.s[L] - (TYPES[S.type[L]].len + ty.len) / 2 - 0.6
          if (ns > lim) (ns = Math.max(S.s[k], lim)), (nv = Math.min(nv, S.v[L]))
        }
        S.v[k] = nv
        S.s[k] = ns
      }
      // front vehicle leaves the road -> re-enters at the start (as if from a side street) if there's room
      const f = m[0]
      if (S.s[f] > r.len) {
        const tail = m[m.length - 1]
        const room = m.length === 1 || S.s[tail] - TYPES[S.type[tail]].len / 2 > TYPES[S.type[f]].len + S0 * 2
        if (room) {
          S.s[f] = 0
          m.push(m.shift())
        } else (S.s[f] = r.len), (S.v[f] = 0)
      }
    }
    // write instance matrices
    for (let k = 0; k < S.n; k++) {
      const r = roads[S.road[k]]
      const d = S.dir[k] > 0 ? S.s[k] : r.len - S.s[k]
      const cum = r.cum
      let lo = 0, hi = cum.length - 1
      while (hi - lo > 1) {
        const mm = (lo + hi) >> 1
        if (cum[mm] <= d) lo = mm
        else hi = mm
      }
      const a = r.pts[lo], b = r.pts[hi]
      const seg = cum[hi] - cum[lo] || 1
      const f = Math.min(1, Math.max(0, (d - cum[lo]) / seg))
      let dx = (b[0] - a[0]) / seg, dz = (b[1] - a[1]) / seg
      if (S.dir[k] < 0) (dx = -dx), (dz = -dz)
      const lane = S.lane[k] // India drives on the left: offset to the left of travel direction
      // up and over flyovers: height and nose-up/down pitch from the road's height profile
      const hh = r.h ? r.h[lo] + (r.h[hi] - r.h[lo]) * f : 0
      const pitch = r.h ? -Math.atan(((r.h[hi] - r.h[lo]) / seg) * S.dir[k]) : 0
      o.position.set(a[0] + (b[0] - a[0]) * f + dz * lane, Y.major + 0.02 + hh, a[1] + (b[1] - a[1]) * f - dx * lane)
      o.rotation.set(pitch, Math.atan2(dx, dz), 0, 'YXZ')
      o.updateMatrix()
      meshes.current[S.type[k]].setMatrixAt(S.slot[k], o.matrix)
    }
    meshes.current.forEach((mesh) => (mesh.instanceMatrix.needsUpdate = true))
  })

  return geos.map((g, i) => (
    <instancedMesh key={i} ref={(el) => {
        if (el) meshes.current[i] = el
      }} args={[g, material, MAX]} frustumCulled={false} castShadow />
  ))
}

function pickType(r) {
  let a = 0
  for (let i = 0; i < TYPES.length; i++) if ((a += TYPES[i].share) > r) return i
  return 2
}
