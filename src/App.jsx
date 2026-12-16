import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Canvas } from '@react-three/fiber'
import { hydrateDistrict, hydrateTown, disposeTown, fromLatLon } from './city/geometry.js'
import Scene from './city/Scene.jsx'
import Overlay from './Overlay.jsx'
import { SIGHTS, sightPos } from './sights.js'
import { Q, markStable } from './quality.js'

// How many towns stay in 3D at once. A big town (Bhuj, Gandhidham) takes about 140 MB of
// graphics memory, so the ones the camera has left are dropped when room is needed.
const MAX_TOWNS = Q.lite ? 1 : 4
const MAX_BYTES = Q.lite ? 120e6 : 420e6
// Villages outside the towns come as 2 km squares of countryside; this many stay in 3D.
const MAX_TILES = Q.lite ? 6 : 18

// The whole district in view: `zoom` 780 on a wide screen, more on a tall phone.
const HOME_ZOOM = () => Math.max(780, 1250 / (window.innerWidth / window.innerHeight))
const homePos = (zoom) => [0, 230 * zoom * 1.9, 360 * zoom * 0.55]

// ?at=lat,lon,zoom in the address opens the map at that place (zoom 1 = street level)
function startView() {
  const m = /[?&]at=(-?[\d.]+),(-?[\d.]+)(?:,([\d.]+))?/.exec(location.search)
  return m ? { lat: +m[1], lon: +m[2], zoom: +m[3] || 6 } : null
}

export default function App() {
  const [error, setError] = useState(null)
  const [override, setOverride] = useState('live')
  const [timeMode, setTimeMode] = useState(() => /[?&]sky=(day|sunset|night)/.exec(location.search)?.[1] ?? 'now')
  const [showTraffic, setShowTraffic] = useState(true)
  const [showTransit, setShowTransit] = useState(true)
  const [showLines, setShowLines] = useState(true)
  const [hover, setHover] = useState(null)
  const [activeSight, setActiveSight] = useState(null)
  const [focus, setFocus] = useState(null)
  const [searchPin, setSearchPin] = useState(null)

  const [district, setDistrict] = useState(null)
  const [progress, setProgress] = useState('Building Kutch…')
  const [towns, setTowns] = useState([]) // towns in 3D now
  const [pending, setPending] = useState(null) // slug of the town being built
  const [wanted, setWanted] = useState({ list: [], active: null, tiles: [] })
  const [trafficBy, setTrafficBy] = useState({})
  const worker = useRef(null)
  const failed = useRef(new Set())
  const usedAt = useRef(new Map())

  useEffect(() => {
    const w = new Worker(new URL('./city/worker.js', import.meta.url), { type: 'module' })
    worker.current = w
    w.onmessage = ({ data }) => {
      if (data.progress) setProgress(data.progress)
      else if (data.error) {
        if (data.slug) (failed.current.add(data.slug), setPending(null))
        else setError(data.error)
      } else if (data.district) {
        if (import.meta.env.DEV) console.info(`District built in ${data.district.buildMs} ms (worker)`)
        setDistrict(hydrateDistrict(data.district))
      } else if (data.town) {
        if (import.meta.env.DEV && !data.town.light) console.info(`${data.town.name} built in ${data.town.buildMs} ms (worker), ${data.town.buildingCount} buildings`)
        const bytes = [data.town.majorGeo, data.town.minorGeo, data.town.markGeo, data.town.footGeo, ...data.town.buildingTiles].reduce((a, g) => a + g.pos.byteLength * 2.2, 0)
        const city = Object.assign(hydrateTown(data.town), { bytes })
        setTowns((prev) => [...prev.filter((t) => t.slug !== city.slug), city])
        setPending(null)
      }
    }
    w.postMessage({ cmd: 'district', base: new URL(import.meta.env.BASE_URL, location.href).href, lite: Q.lite, radius: Q.radius })
    return () => w.terminate()
  }, [])

  // Load the nearest town the camera wants that is not in 3D yet, one at a time. If there is
  // no room, the town used longest ago that the camera no longer wants is dropped first.
  useEffect(() => {
    const now = performance.now()
    const want = [...wanted.list, ...wanted.tiles]
    for (const s of want) usedAt.current.set(s, now)
    if (!district || pending) return
    const loaded = new Set(towns.map((t) => t.slug))
    // towns first, then the squares of countryside (villages) around the camera
    const next = want.find((s) => !loaded.has(s) && !failed.current.has(s))
    if (!next) return
    const isTile = next.startsWith('tile:')
    const group = towns.filter((t) => !!t.light === isTile)
    const full = isTile ? group.length >= MAX_TILES : group.length >= MAX_TOWNS || group.reduce((a, t) => a + t.bytes, 0) > MAX_BYTES
    if (full) {
      const idle = group.filter((t) => !want.includes(t.slug)).sort((a, b) => (usedAt.current.get(a.slug) ?? 0) - (usedAt.current.get(b.slug) ?? 0))[0]
      if (!idle) return // everything in 3D is in view: wait
      setTowns((prev) => prev.filter((t) => t !== idle))
      setTimeout(() => disposeTown(idle), 500) // after React has taken its meshes out of the scene
      return
    }
    setPending(next)
    worker.current.postMessage({ cmd: isTile ? 'tile' : 'town', slug: next })
  }, [wanted, towns, pending, district])

  // the map has run for 15 s without the browser killing the page: clear the crash flag
  useEffect(() => {
    if (!district) return
    const id = setTimeout(markStable, 15000)
    return () => clearTimeout(id)
  }, [district])

  // The GPU dropped the page (out of graphics memory): say so instead of a blank screen
  const [lost, setLost] = useState(false)
  const onCreated = useCallback(({ gl }) => {
    gl.domElement.addEventListener('webglcontextlost', (e) => {
      e.preventDefault()
      setLost(true)
    })
  }, [])

  const onTownTraffic = useCallback((slug, traffic) => setTrafficBy((prev) => (prev[slug] === traffic ? prev : { ...prev, [slug]: traffic })), [])
  const activeTown = towns.find((t) => t.slug === wanted.active) ?? null
  const traffic = activeTown ? trafficBy[activeTown.slug] ?? null : null
  const mood = traffic?.mood ?? 'peaceful'

  const selectSight = useCallback(
    (i) => {
      setActiveSight(i)
      if (i != null && district) setFocus({ p: sightPos(district.center, SIGHTS[i]), zoom: SIGHTS[i].zoom ?? 1.3, key: Date.now() })
    },
    [district],
  )
  const selectTown = useCallback((t) => {
    setActiveSight(null)
    setFocus({ p: t.p, zoom: Math.min(14, Math.max(3.5, t.r / 450)), key: Date.now() })
  }, [])
  const goHome = useCallback(() => {
    setActiveSight(null)
    if (district) setFocus({ p: district.mid, zoom: HOME_ZOOM(), key: Date.now() })
  }, [district])
  const pickSearch = useCallback((res) => {
    setSearchPin(res)
    if (res) {
      setActiveSight(null)
      setFocus({ p: res.p, zoom: res.zoom ?? 0.8, key: Date.now() })
    }
  }, [])

  // open at ?at=lat,lon,zoom once the district is there
  useEffect(() => {
    const v = district && startView()
    if (v) setFocus({ p: fromLatLon(district.center, v.lat, v.lon), zoom: v.zoom, key: Date.now() })
  }, [district])

  const camera = useMemo(() => ({ position: homePos(HOME_ZOOM()), fov: 42, near: 2000, far: 6e6 }), [])
  const pendingName = pending && district ? district.towns.find((t) => t.slug === pending)?.name ?? null : null

  return (
    <>
      {district ? (
        <Canvas shadows={Q.shadows} gl={{ antialias: false, powerPreference: 'high-performance', stencil: false }} camera={camera} dpr={Q.dpr} onCreated={onCreated}>
          <Suspense fallback={null}>
            <Scene
              district={district}
              towns={towns}
              mood={mood}
              onWanted={setWanted}
              onTownTraffic={onTownTraffic}
              onHover={setHover}
              activeSight={activeSight}
              onSelectSight={selectSight}
              onSelectTown={selectTown}
              focus={focus}
              searchPin={searchPin}
              timeMode={timeMode}
              override={override}
              showTraffic={showTraffic}
              showTransit={showTransit}
              showLines={showLines}
            />
          </Suspense>
        </Canvas>
      ) : (
        <div className="loading">{error || progress}</div>
      )}
      {pendingName && <div className="loading-pill">Loading {pendingName} in 3D…</div>}
      {lost && (
        <div className="lost">
          <p>Your device ran out of graphics memory.</p>
          <button
            onClick={() => {
              try {
                sessionStorage.setItem('rk-safe', '1') // reload in the lightest mode
              } catch {
                /* ignore */
              }
              location.reload()
            }}
          >
            Reload a lighter map
          </button>
        </div>
      )}
      <Overlay
        district={district}
        towns={towns}
        activeTown={activeTown}
        traffic={traffic}
        override={override}
        setOverride={setOverride}
        timeMode={timeMode}
        setTimeMode={setTimeMode}
        showTraffic={showTraffic}
        setShowTraffic={setShowTraffic}
        showTransit={showTransit}
        setShowTransit={setShowTransit}
        showLines={showLines}
        setShowLines={setShowLines}
        hover={hover}
        activeSight={activeSight}
        onSelectSight={selectSight}
        onSelectTown={selectTown}
        onHome={goHome}
        searchPin={searchPin}
        onSearch={pickSearch}
      />
    </>
  )
}
