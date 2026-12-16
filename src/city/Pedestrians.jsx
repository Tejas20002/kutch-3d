import { useEffect, useMemo, useRef } from 'react'
import { Q } from '../quality.js'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { Y } from './geometry.js'

// People walking on footpaths beside main roads and doing laps in parks (never on the carriageway).
// Crowd size follows the time of day: morning walkers, busy evenings, quiet nights.
const SKIN = ['#8d5524', '#a0673e', '#c68642', '#7a4a2a', '#b07a4f', '#94603a']
const CLOTHES = ['#f4f1ea', '#f4f1ea', '#9cc3e6', '#e38b2c', '#7d1f2b', '#2f7d4f', '#e9c93b', '#d6567f', '#243b6b', '#1c1c1c', '#c94c3c', '#6b4fa0']
const LOWER = ['#2b2b33', '#3b4252', '#5a4632', '#1f2a44', '#e9e4d8']
const BASE_Y = { footpath: Y.footpath + 0.02, park: Y.park }

const g = (h, mu, s) => Math.exp(-((h - mu) ** 2) / (2 * s * s))
export function crowdLevel(hour) {
  return Math.min(1, 0.06 + 0.5 * g(hour, 7, 1.1) + 0.35 * g(hour, 11.5, 2.4) + 0.9 * g(hour, 19.5, 1.9))
}

// One per loaded town. The crowd is sized to the town: about one walker per 45 m of footpath
// at the busiest hour, up to the device's limit. `live` (a ref) pauses a town that is out of sight.
export default function Pedestrians({ walkways, hour, traffic, live }) {
  const MAX = useMemo(() => Math.max(40, Math.min(Q.people, Math.round(walkways.reduce((a, w) => a + w.len, 0) / 45))), [walkways])
  const torso = useRef(), head = useRef(), legs = useRef()
  const geos = useMemo(
    () => ({
      torso: new THREE.BoxGeometry(0.44, 0.62, 0.26).translate(0, 1.17, 0),
      head: new THREE.SphereGeometry(0.13, 10, 8).translate(0, 1.64, 0),
      leg: new THREE.BoxGeometry(0.15, 0.86, 0.17).translate(0, -0.43, 0),
    }),
    [],
  )
  const S = useMemo(
    () => ({
      n: 0, key: null,
      way: new Int32Array(MAX), s: new Float32Array(MAX), dir: new Int8Array(MAX), side: new Float32Array(MAX),
      v: new Float32Array(MAX), ph: new Float32Array(MAX), y: new Float32Array(MAX),
    }),
    [MAX],
  )
  const groups = useMemo(() => {
    const by = { footpath: [], park: [] }
    walkways.forEach((w, i) => by[w.kind].push(i))
    const cum = (list) => {
      let a = 0
      return { list, cw: list.map((i) => (a += walkways[i].len)), total: a }
    }
    return { footpath: cum(by.footpath), park: cum(by.park) }
  }, [walkways])

  useEffect(() => () => ((S.key = null), (S.n = 0)), [S])

  useEffect(() => {
    if (!torso.current || !head.current || !legs.current) return
    const level = crowdLevel(hour) * (0.75 + 0.5 * (traffic?.overall ?? 0.3))
    const key = Math.round(level * 30) + ':' + walkways.length // re-spawn when the full city arrives
    if (S.key === key) return
    S.key = key
    const total = Math.round(MAX * (0.03 + 0.97 * level))
    // morning & evening walkers crowd the parks; midday is mostly footpaths and streets
    const parkShare = 0.15 + 0.35 * (g(hour, 7, 1.2) + g(hour, 19, 1.6)) / 1.0
    const shares = [['park', Math.min(0.45, parkShare)], ['footpath', 0.75]]
    const sum = shares.reduce((a, [, v]) => a + v, 0)
    const c = new THREE.Color()
    let k = 0
    for (const [kind, share] of shares) {
      const G = groups[kind]
      if (!G.total) continue
      const n = Math.round((total * share) / sum)
      for (let m = 0; m < n && k < MAX; m++, k++) {
        const x = Math.random() * G.total
        let lo = 0, hi = G.cw.length - 1
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (G.cw[mid] < x) lo = mid + 1
          else hi = mid
        }
        const wi = G.list[lo], w = walkways[wi]
        S.way[k] = wi
        S.s[k] = Math.random() * w.len
        S.dir[k] = Math.random() < 0.5 ? 1 : -1
        // footpath lines already run along the middle of a clear footpath; spread people across its width
        S.side[k] = (Math.random() - 0.5) * (kind === 'park' ? 3 : 1)
        S.v[k] = (kind === 'park' ? 1.3 : 1.15) + Math.random() * 0.45
        S.ph[k] = Math.random() * 6.28
        S.y[k] = BASE_Y[kind]
        torso.current.setColorAt(k, c.set(CLOTHES[(Math.random() * CLOTHES.length) | 0]))
        head.current.setColorAt(k, c.set(SKIN[(Math.random() * SKIN.length) | 0]))
        c.set(LOWER[(Math.random() * LOWER.length) | 0])
        legs.current.setColorAt(k * 2, c)
        legs.current.setColorAt(k * 2 + 1, c)
      }
    }
    S.n = k
    torso.current.count = head.current.count = k
    legs.current.count = k * 2
    for (const m of [torso.current, head.current, legs.current]) if (m.instanceColor) m.instanceColor.needsUpdate = true
  }, [hour, traffic, groups, walkways, S, MAX])

  useFrame((_, dtRaw) => {
    if (!S.n || !torso.current || (live && !live.current)) return
    const dt = Math.min(dtRaw, 0.05)
    const T = torso.current.instanceMatrix.array, H = head.current.instanceMatrix.array, L = legs.current.instanceMatrix.array
    for (let k = 0; k < S.n; k++) {
      const w = walkways[S.way[k]]
      let s = S.s[k] + S.dir[k] * S.v[k] * dt
      if (w.loop) s = (s + w.len) % w.len
      else if (s < 0 || s > w.len) (S.dir[k] = -S.dir[k]), (s = Math.max(0, Math.min(w.len, s)))
      S.s[k] = s
      S.ph[k] += S.v[k] * dt * 4.2
      const cum = w.cum
      let lo = 0, hi = cum.length - 1
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (cum[mid] <= s) lo = mid
        else hi = mid
      }
      const a = w.pts[lo], b = w.pts[hi]
      const seg = cum[hi] - cum[lo] || 1
      const f = (s - cum[lo]) / seg
      let dx = (b[0] - a[0]) / seg, dz = (b[1] - a[1]) / seg
      const off = S.side[k]
      const x = a[0] + (b[0] - a[0]) * f + dz * off
      const z = a[1] + (b[1] - a[1]) * f - dx * off
      if (S.dir[k] < 0) (dx = -dx), (dz = -dz)
      const th = Math.atan2(dx, dz), c = Math.cos(th), sn = Math.sin(th)
      const sw = Math.sin(S.ph[k])
      const y = S.y[k] + Math.abs(sw) * 0.04
      // body + head: yaw only
      for (const M of [T, H]) {
        const o = k * 16
        M[o] = c; M[o + 1] = 0; M[o + 2] = -sn; M[o + 3] = 0
        M[o + 4] = 0; M[o + 5] = 1; M[o + 6] = 0; M[o + 7] = 0
        M[o + 8] = sn; M[o + 9] = 0; M[o + 10] = c; M[o + 11] = 0
        M[o + 12] = x; M[o + 13] = y; M[o + 14] = z; M[o + 15] = 1
      }
      // legs swing about the hip: R = Ry(th) * Rx(phi)
      for (let leg = 0; leg < 2; leg++) {
        const phi = (leg ? -1 : 1) * sw * 0.5
        const cp = Math.cos(phi), sp = Math.sin(phi)
        const lat = leg ? 0.11 : -0.11
        const o = (k * 2 + leg) * 16
        L[o] = c; L[o + 1] = 0; L[o + 2] = -sn; L[o + 3] = 0
        L[o + 4] = sn * sp; L[o + 5] = cp; L[o + 6] = c * sp; L[o + 7] = 0
        L[o + 8] = sn * cp; L[o + 9] = -sp; L[o + 10] = c * cp; L[o + 11] = 0
        L[o + 12] = x + c * lat; L[o + 13] = y + 0.87; L[o + 14] = z - sn * lat; L[o + 15] = 1
      }
    }
    torso.current.instanceMatrix.needsUpdate = true
    head.current.instanceMatrix.needsUpdate = true
    legs.current.instanceMatrix.needsUpdate = true
  })

  return (
    <>
      <instancedMesh ref={torso} args={[geos.torso, undefined, MAX]} frustumCulled={false} castShadow>
        <meshStandardMaterial roughness={0.85} />
      </instancedMesh>
      <instancedMesh ref={head} args={[geos.head, undefined, MAX]} frustumCulled={false} castShadow>
        <meshStandardMaterial roughness={0.7} />
      </instancedMesh>
      <instancedMesh ref={legs} args={[geos.leg, undefined, MAX * 2]} frustumCulled={false} castShadow>
        <meshStandardMaterial roughness={0.9} />
      </instancedMesh>
    </>
  )
}
