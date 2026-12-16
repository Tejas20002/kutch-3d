import { useEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { congestionColor } from './geometry.js'
import Vehicles from './Vehicles.jsx'
import Birds from './Birds.jsx'
import Pedestrians from './Pedestrians.jsx'
import Worship from './Worship.jsx'
import { Trees } from './Props.jsx'
import { useReveal, Buildings, RoofTanks } from './Reveal.jsx'
import { useTraffic } from '../traffic.js'
import { MOBILE } from '../quality.js'

// How far the camera can be from a town's edge before its 3D meshes are hidden. From further
// away a building is smaller than a pixel: the grey built-up patch and the label stand in.
const SHOW_DIST = 32000
const TILE_DIST = 13000 // the same for a 2 km square of countryside
const _p = new THREE.Vector3()

// One town in full 3D: roads, buildings, trees, temples, traffic and walkers, built in
// the town's own coordinates (metres from the town centre) and placed at `city.origin`.
// Keeping the numbers small near the camera is what keeps far-away towns free of jitter.
export default function Town({ city, center, mats, override, hour, showTraffic, showTransit, peaceful, onHover, onTraffic }) {
  const group = useRef()
  const overlayRef = useRef()
  const live = useRef(true)
  const lastHover = useRef(-1)
  const reveal = useReveal(city)
  const geo = useMemo(
    () => ({ key: city.slug, center, origin: city.origin, scale: THREE.MathUtils.clamp(city.buildingCount / 150000, 0.15, 0.55) }),
    [city, center],
  )
  // a countryside tile (city.light) has houses and streets but no traffic, walkers or birds
  const traffic = useTraffic(city.light ? null : city, override, geo)

  useEffect(() => {
    if (city.light) return
    onTraffic(city.slug, traffic)
    return () => onTraffic(city.slug, null)
  }, [traffic, city.slug, city.light, onTraffic])

  // paint congestion on the traffic overlay (Google-style traffic layer)
  useEffect(() => {
    if (!traffic || !overlayRef.current) return
    const attr = overlayRef.current.geometry.getAttribute('color')
    if (!attr) return
    const c = new THREE.Color()
    city.majorRoads.forEach((r, i) => {
      congestionColor(traffic.per[i], c)
      for (let v = r.vStart; v < r.vStart + r.vCount; v++) attr.setXYZ(v, c.r, c.g, c.b)
    })
    attr.needsUpdate = true
  }, [traffic, city])

  useFrame(({ camera }) => {
    const d = camera.position.distanceTo(_p.set(city.origin[0], 0, city.origin[1])) - city.r
    live.current = d < (city.light ? TILE_DIST : SHOW_DIST)
    if (group.current) group.current.visible = live.current
  })

  const origin = city.origin
  return (
    <group ref={group} position={[origin[0], 0, origin[1]]}>
      <mesh geometry={city.parkGeo} material={mats.grass} receiveShadow />
      {/* the raised ground of a hill (Bhujia Dungar in Bhuj); empty in most towns */}
      {city.hills.length > 0 && <mesh geometry={city.terrainGeo} material={mats.hill} castShadow receiveShadow />}
      <mesh geometry={city.minorGeo} material={mats.minor} receiveShadow />
      <mesh geometry={city.footGeo} material={mats.foot} receiveShadow />
      <mesh
        geometry={city.majorGeo}
        material={mats.major}
        receiveShadow
        onPointerMove={MOBILE ? undefined : (e) => {
          const idx = city.triToRoad[e.faceIndex]
          if (idx === undefined || idx === lastHover.current) return
          lastHover.current = idx
          const r = city.majorRoads[idx]
          if (r) onHover({ name: r.name || 'Unnamed ' + r.type.replace('_', ' ') + ' road', type: r.type, c: traffic?.per[idx] ?? 0, lanes: r.lanesPerDir, town: city.name })
        }}
        onPointerOut={() => ((lastHover.current = -1), onHover(null))}
      />
      <mesh geometry={city.markGeo} material={mats.marks} receiveShadow />
      <mesh geometry={city.medianGeo} material={mats.solid} castShadow receiveShadow />
      {/* bus stop shelters and bus stations */}
      <mesh geometry={city.transitGeo} material={mats.transit} visible={showTransit} castShadow receiveShadow />
      {/* flyover decks, parapets and pillars */}
      <mesh geometry={city.deckGeo} material={mats.solid} castShadow receiveShadow />
      <mesh ref={overlayRef} geometry={city.overlayGeo} material={mats.overlay} visible={showTraffic} renderOrder={2} />
      <Buildings tiles={city.buildingTiles} material={mats.building} reveal={reveal} origin={origin} />
      <Trees data={city.trees} origin={origin} />
      <RoofTanks data={city.tanks} tile={city.tankTile} reveal={reveal} origin={origin} />
      <Worship data={city.worship} tile={city.worshipTile} reveal={reveal} />
      {!city.light && (
        <>
          <Vehicles roads={city.majorRoads} traffic={traffic} live={live} />
          <Pedestrians walkways={city.walkways} hour={hour} traffic={traffic} live={live} />
          <Birds visible={peaceful} />
        </>
      )}
    </group>
  )
}
