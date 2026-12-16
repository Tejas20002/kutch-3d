import { useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { MapControls, Sky, Stars, Environment } from '@react-three/drei'
import { EffectComposer, N8AO, Bloom, ToneMapping, SMAA, Vignette } from '@react-three/postprocessing'
import { ToneMappingMode } from 'postprocessing'
import * as THREE from 'three'
import { U, buildingMaterial, landMaterial, urbanMaterial, seaMaterial, lakeMaterial, grassMaterial, hillMaterial, hillFarMaterial, asphaltMaterial } from './materials.js'
import { MapLayers, RoadTiles, MapLines, ReliefTiles } from './District.jsx'
import Town from './Town.jsx'
import Markers, { Pin } from './Sights.jsx'
import { SunLight, CameraRig } from './Props.jsx'
import { istNow } from '../traffic.js'
import { Q } from '../quality.js'
import { setGround, setRelief, groundAt, flight } from './ground.js'

const PRESET_HOURS = { day: 11, sunset: 18.2, night: 22 }

function useHour(timeMode) {
  const [h, setH] = useState(() => istNow().hour)
  useEffect(() => {
    const id = setInterval(() => setH(istNow().hour), 60000)
    return () => clearInterval(id)
  }, [])
  return PRESET_HOURS[timeMode] ?? h
}

function sunFor(hour) {
  const a = ((hour - 6.5) / 12.2) * Math.PI // sunrise ~6:30, sunset ~18:40 IST in Kutch
  const el = Math.sin(a)
  const dir = new THREE.Vector3(Math.cos(a), Math.max(el, 0.02) * 1.1, 0.45).normalize()
  const night = THREE.MathUtils.clamp((0.08 - el) / 0.16, 0, 1)
  return { dir: dir.toArray(), el, night }
}

// A town is asked for when the camera looks at it from closer than LOAD_DIST.
const LOAD_DIST = 45000
// Countryside tiles (villages) are asked for from closer than TILE_LOAD, nearest first.
const TILE_LOAD = 9000
const MAX_TILES = Q.lite ? 5 : 14
// How far the camera may tilt towards the horizon: almost flat at street level, steeper
// from high up (the map ends 300 km beyond the district, and should not show its edge).
const TILT_NEAR = Math.PI / 2.15, TILT_FAR = 0.8
const FOG = { heavy: [900, 7000], moderate: [2500, 12000], peaceful: [3500, 16000] }

export default function Scene({ district: d, towns, mood, onWanted, onTownTraffic, onHover, activeSight, onSelectSight, onSelectTown, focus, searchPin, timeMode, override, showTraffic, showTransit, showLines }) {
  const hour = useHour(timeMode)
  const sun = useMemo(() => sunFor(hour), [hour])
  const { scene } = useThree()
  const sky = useRef()

  const mats = useMemo(
    () => ({
      building: buildingMaterial(),
      land: landMaterial(),
      urban: urbanMaterial(),
      sea: seaMaterial(),
      lake: lakeMaterial(),
      grass: grassMaterial(),
      hill: hillMaterial(),
      hillFar: hillFarMaterial(),
      minor: asphaltMaterial('#4c4e53', -2),
      foot: asphaltMaterial('#a39c90', -3),
      major: asphaltMaterial('#3f4146', -4),
      marks: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -2 }),
      solid: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 }),
      transit: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }),
      overlay: new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: -6, toneMapped: false }),
    }),
    [],
  )

  // where the ground is above the flat map: the district's hills, and the finer hills of the towns in 3D now
  useEffect(() => setRelief(d.relief), [d])
  useEffect(() => setGround(towns), [towns])

  // atmosphere: brown smog over a jammed town, crisp over open country, dark blue at night
  useEffect(() => {
    const dayCol = new THREE.Color(mood === 'heavy' ? '#cdbb9f' : mood === 'peaceful' ? '#c9dcea' : '#d3d9dc')
    const col = dayCol.lerp(new THREE.Color('#0c1222'), sun.night)
    if (sun.el > -0.05 && sun.el < 0.25) col.lerp(new THREE.Color('#e9a46d'), 0.35 * (1 - sun.night))
    scene.fog = new THREE.Fog(col, FOG[mood][0], FOG[mood][1])
    scene.background = col
  }, [mood, sun, scene])

  const want = useRef({ key: '', at: 0 })
  useFrame(({ camera, controls, clock, size }, dt) => {
    U.uNight.value += (sun.night - U.uNight.value) * Math.min(1, dt * 2)
    mats.lake.userData.time.value = clock.elapsedTime
    U.uPix.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / size.height
    if (sky.current) sky.current.position.copy(camera.position)
    if (!controls) return
    const tgt = controls.target
    const dist = camera.position.distanceTo(tgt)

    // haze starts further away as the camera rises, so the whole district is clear from high up
    if (scene.fog) {
      scene.fog.near = Math.max(FOG[mood][0], dist * 1.6)
      scene.fog.far = Math.max(FOG[mood][1], dist * 5)
    }
    // tilt limit by height, and keep the view over the district
    const t = THREE.MathUtils.clamp(Math.log(dist / 8000) / Math.log(250000 / 8000), 0, 1)
    controls.maxPolarAngle = TILT_NEAR + (TILT_FAR - TILT_NEAR) * t
    tgt.x = THREE.MathUtils.clamp(tgt.x, d.mid[0] - d.size[0] * 0.55, d.mid[0] + d.size[0] * 0.55)
    tgt.z = THREE.MathUtils.clamp(tgt.z, d.mid[1] - d.size[1] * 0.6, d.mid[1] + d.size[1] * 0.6)
    // On a hill the point the camera turns around climbs with the ground, and the camera with
    // it, so the view rides over the hill. The camera never dips under the surface either.
    if (!flight.on) {
      const dy = groundAt(tgt.x, tgt.z) - tgt.y
      if (Math.abs(dy) > 0.02) {
        const step = dy * Math.min(1, dt * 5)
        tgt.y += step
        camera.position.y += step
      }
      const floor = groundAt(camera.position.x, camera.position.z) + 12
      if (camera.position.y < floor) camera.position.y = floor
    }

    // which towns should be in 3D now (nearest first), and which one the camera is in
    if (clock.elapsedTime - want.current.at > 0.25) {
      want.current.at = clock.elapsedTime
      const list = []
      if (dist < LOAD_DIST)
        for (const tw of d.towns) {
          const edge = Math.hypot(tgt.x - tw.p[0], tgt.z - tw.p[1]) - tw.r
          if (edge < Math.max(2500, dist * 0.5)) list.push([edge, tw.slug])
        }
      list.sort((a, b) => a[0] - b[0])
      const active = list.length && list[0][0] < 600 ? list[0][1] : null
      // the squares of countryside around what the camera looks at
      const tiles = []
      if (d.tiles && dist < TILE_LOAD) {
        const S = d.tiles.size, reach = Math.max(2400, dist * 0.9), n = Math.ceil(reach / S)
        const cx = Math.floor(tgt.x / S), cz = Math.floor(tgt.z / S)
        for (let ix = cx - n; ix <= cx + n; ix++)
          for (let iz = cz - n; iz <= cz + n; iz++) {
            if (!d.tiles.has[ix + '_' + iz]) continue
            const far = Math.hypot((ix + 0.5) * S - tgt.x, (iz + 0.5) * S - tgt.z)
            if (far < reach + S * 0.5) tiles.push([far, 'tile:' + ix + '_' + iz])
          }
        tiles.sort((a, b) => a[0] - b[0])
        tiles.length = Math.min(tiles.length, MAX_TILES)
      }
      const key = list.map((l) => l[1]).join(',') + '|' + active + '|' + tiles.map((l) => l[1]).join(',')
      if (key !== want.current.key) {
        want.current.key = key
        onWanted({ list: list.map((l) => l[1]), active, tiles: tiles.map((l) => l[1]) })
      }
    }
  })

  const day = 1 - sun.night
  const golden = sun.el < 0.3 && sun.el > -0.05
  const target = useMemo(() => [d.mid[0], 0, d.mid[1]], [d])

  return (
    <>
      {/* the sky and stars travel with the camera, so they are always around it */}
      <group ref={sky}>
        {day > 0.05 && (
          <Sky
            sunPosition={sun.dir.map((v) => v * 1000)}
            turbidity={mood === 'heavy' ? 12 : 5}
            rayleigh={mood === 'heavy' ? 2.5 : 1.4}
            mieCoefficient={0.006}
            distance={2400000}
          />
        )}
        {sun.night > 0.3 && <Stars radius={900000} depth={200000} count={Q.stars} factor={11000} fade />}
      </group>
      <Environment frames={1} resolution={128} environmentIntensity={0.12 + day * 0.28} key={Math.round(hour * 4) + mood}>
        {day > 0.05 ? <Sky sunPosition={sun.dir.map((v) => v * 1000)} distance={400} /> : <color attach="background" args={['#18203a']} />}
      </Environment>

      <hemisphereLight args={[day > 0.5 ? '#dfe9f5' : '#5a6a9a', day > 0.5 ? '#b49a74' : '#151520', 0.24 + day * 0.21]} />
      <SunLight
        dir={sun.night > 0.5 ? [0.3, 0.9, -0.3] : sun.dir}
        intensity={sun.night > 0.5 ? 0.45 : 0.5 + Math.max(0, sun.el) * 1.5}
        color={sun.night > 0.5 ? '#9fb4ff' : golden ? '#ffb877' : '#fff3df'}
      />

      <MapLayers d={d} mats={mats} />
      {d.relief && <ReliefTiles relief={d.relief} material={mats.hill} farMaterial={mats.hillFar} />}
      <RoadTiles d={d} mats={mats} onHover={onHover} />
      <MapLines lines={d.lines} visible={showLines} />

      {towns.map((city) => (
        <Town
          key={city.slug}
          city={city}
          center={d.center}
          mats={mats}
          override={override}
          hour={hour}
          showTraffic={showTraffic}
          showTransit={showTransit}
          peaceful={mood === 'peaceful' && day > 0.5}
          onHover={onHover}
          onTraffic={onTownTraffic}
        />
      ))}

      <Markers district={d} active={activeSight} onSelectSight={onSelectSight} onSelectTown={onSelectTown} />
      {searchPin && <Pin pos={searchPin.p} label={searchPin.label} color="#2563eb" activeColor="#2563eb" active labelClass="search" />}
      <CameraRig focus={focus} />

      <MapControls makeDefault target={target} maxPolarAngle={TILT_NEAR} minDistance={25} maxDistance={1100000} screenSpacePanning={false} enableDamping dampingFactor={0.08} />

      {Q.post && (
      <EffectComposer multisampling={0} enableNormalPass={false}>
        {Q.ao && <N8AO halfRes aoRadius={10} distanceFalloff={0.6} intensity={2.2} quality="medium" />}
        <Bloom luminanceThreshold={0.95} luminanceSmoothing={0.2} intensity={0.25 + sun.night * 1.1} mipmapBlur />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
        <SMAA />
        <Vignette offset={0.3} darkness={0.45} />
      </EffectComposer>
      )}
    </>
  )
}
