import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { useEffect } from 'react'
import { lineMaterial } from './materials.js'
import { reliefGeometry, reliefOverview } from './geometry.js'
import { MOBILE, Q } from '../quality.js'

const _v = new THREE.Vector3()

// The flat map: sea, land, the district, land cover, the Rann and salt pans, lakes and rivers.
// The sea is a plane just under the ground; the rest is drawn on top in this order with no
// depth test (see landMaterial), so the layers never flicker against each other.
export function MapLayers({ d, mats }) {
  const sea = useMemo(() => new THREE.PlaneGeometry(8e6, 8e6).rotateX(-Math.PI / 2).translate(d.mid[0], -0.6, d.mid[1]), [d])
  return (
    <>
      <mesh geometry={sea} material={mats.sea} renderOrder={-200} />
      <mesh geometry={d.landGeo} material={mats.land} renderOrder={-190} />
      <mesh geometry={d.districtGeo} material={mats.land} renderOrder={-180} receiveShadow />
      <mesh geometry={d.coverGeo} material={mats.land} renderOrder={-170} receiveShadow />
      <mesh geometry={d.urbanGeo} material={mats.urban} renderOrder={-165} receiveShadow />
      <mesh geometry={d.wetGeo} material={mats.land} renderOrder={-160} receiveShadow />
      <mesh geometry={d.waterGeo} material={mats.lake} renderOrder={-150} receiveShadow />
    </>
  )
}

// The hills of the district (scripts/fetch_relief.py), for each 20 km square that has any:
//  - a light flat layer for the far view, always there (400 m grid, shaded like a relief map)
//  - the real 3D mesh (100 m grid), made when the camera comes within RELIEF_SHOW of the
//    square, one a frame, and thrown away again beyond RELIEF_DROP, so only the hills around
//    the view take memory. While it shows, the far layer of that square is hidden.
const RELIEF_SHOW = Q.lite ? 32000 : 60000
const RELIEF_DROP = RELIEF_SHOW + 35000
export function ReliefTiles({ relief, material, farMaterial }) {
  const group = useRef()
  const meshes = useRef(new Map())
  const far = useRef(new Map())
  useEffect(() => {
    const g = group.current, all = far.current
    for (const key of relief.tiles.keys()) {
      const [tx, tz] = key.split('_').map(Number)
      const m = new THREE.Mesh(reliefOverview(relief, key), farMaterial)
      m.position.set(tx * relief.size, 0, tz * relief.size)
      m.renderOrder = -155 // after the land cover and the Rann, before lakes and everything with depth
      m.receiveShadow = false
      g.add(m)
      all.set(key, m)
    }
    return () => {
      for (const m of all.values()) (g.remove(m), m.geometry.dispose())
      all.clear()
    }
  }, [relief, farMaterial])
  const tick = useRef(0)
  useFrame(({ camera, clock }) => {
    if (!group.current || clock.elapsedTime - tick.current < 0.1) return
    tick.current = clock.elapsedTime
    const S = relief.size
    let made = false
    for (const key of relief.tiles.keys()) {
      const [tx, tz] = key.split('_').map(Number)
      const dist = camera.position.distanceTo(_v.set((tx + 0.5) * S, 0, (tz + 0.5) * S)) - S * 0.71
      const mesh = meshes.current.get(key)
      const flat = far.current.get(key)
      if (flat) flat.visible = !(mesh && dist < RELIEF_SHOW)
      if (mesh) {
        mesh.visible = dist < RELIEF_SHOW
        if (dist > RELIEF_DROP) {
          group.current.remove(mesh)
          mesh.geometry.dispose()
          meshes.current.delete(key)
        }
      } else if (dist < RELIEF_SHOW && !made) {
        const m = new THREE.Mesh(reliefGeometry(relief, key), material)
        m.position.set(tx * S, 0, tz * S)
        m.receiveShadow = true
        group.current.add(m)
        meshes.current.set(key, m)
        made = true
      }
    }
  })
  useEffect(() => {
    const all = meshes.current
    return () => {
      for (const m of all.values()) m.geometry.dispose()
      all.clear()
    }
  }, [relief])
  return <group ref={group} />
}

// Main roads outside the towns, at their real width, in 20 km tiles. A tile further than
// ROAD_DIST from the camera is hidden: its roads would be thinner than a pixel, and the map
// lines below show the network instead.
const ROAD_DIST = 38000
export function RoadTiles({ d, mats, onHover }) {
  const refs = useRef([])
  const last = useRef(-1)
  useFrame(({ camera }) => {
    const info = d.tileInfo
    for (let i = 0; i < d.roadTiles.length; i++) {
      const g = refs.current[i]
      if (g) g.visible = camera.position.distanceTo(_v.set(info[i * 3], 0, info[i * 3 + 1])) - info[i * 3 + 2] < ROAD_DIST
    }
  })
  return d.roadTiles.map((t, i) => (
    <group key={i} ref={(el) => (refs.current[i] = el)}>
      <mesh geometry={t.minor} material={mats.minor} receiveShadow />
      <mesh
        geometry={t.major}
        material={mats.major}
        receiveShadow
        onPointerMove={MOBILE ? undefined : (e) => {
          const idx = t.triToRoad[e.faceIndex]
          if (idx === undefined || idx === last.current) return
          last.current = idx
          const r = d.majorRoads[idx]
          if (r) onHover({ name: r.name || 'Unnamed ' + r.type.replace('_', ' ') + ' road', ref: r.ref, type: r.type, lanes: r.lanes })
        }}
        onPointerOut={() => ((last.current = -1), onHover(null))}
      />
      <mesh geometry={t.marks} material={mats.marks} receiveShadow />
      <mesh geometry={t.solid} material={mats.solid} castShadow receiveShadow />
    </group>
  ))
}

// Map lines: the whole road network, the railways and the district border as lines a few
// pixels wide. `near`: metres per pixel between which a line fades in (closer than that the
// real roads show). `far`: where it fades out again, so small roads do not crowd the far view.
const LINES = [
  ['border', { color: '#a4472f', halfPx: 1.1, near: [1.5, 6], glow: 0.9, opacity: 0.85 }],
  ['rail', { color: '#5b5750', halfPx: 0.7, near: [3, 8], far: [170, 420], glow: 0.5 }],
  ['minor', { color: '#f6f1e4', halfPx: 0.6, near: [3, 8], far: [55, 130], glow: 0.9, opacity: 0.9 }],
  ['tertiary', { color: '#fbf7ec', halfPx: 0.85, near: [3, 8], far: [110, 260], glow: 1.1 }],
  ['secondary', { color: '#fff1b8', halfPx: 1.15, near: [2.5, 7], glow: 1.5 }],
  ['primary', { color: '#f6c453', halfPx: 1.5, near: [2.5, 7], glow: 1.9 }],
  ['trunk', { color: '#ec9336', halfPx: 1.9, near: [2.5, 7], glow: 2.2 }],
]
export function MapLines({ lines, visible = true }) {
  const mats = useMemo(() => LINES.map(([, style]) => lineMaterial(style)), [])
  return LINES.map(([key], i) => <mesh key={key} geometry={lines[key]} material={mats[i]} renderOrder={10 + i} visible={visible || key === 'border'} frustumCulled={false} />)
}
