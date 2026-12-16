import { useEffect, useMemo, useRef, useState } from 'react'
import { fromLatLon } from './city/geometry.js'
import { SIGHTS } from './sights.js'

const TOMTOM_KEY = import.meta.env.VITE_TOMTOM_KEY

// Three sources, best first:
//  1. Local index (instant): sights, towns, villages, roads, the streets of the towns in 3D, and
//     about 8,700 shops and landmarks of the district (public/data/search.json, loaded the
//     first time the box is used)
//  2. TomTom Search (as you type, if a key is set): house-number addresses, societies, POIs
//  3. OpenStreetMap Nominatim (on Enter): anything else OSM knows
let placesPromise = null
const loadPlaces = () =>
  (placesPromise ??= fetch(import.meta.env.BASE_URL + 'data/search.json')
    .then((r) => (r.ok ? r.json() : { places: [] }))
    .then((j) => j.places.map((p) => ({ name: p.name, kind: p.cat, addr: p.addr, p: p.p, hay: (p.name + ' ' + p.addr + ' ' + p.cat).toLowerCase() })))
    .catch(() => []))

export default function Search({ district: city, towns, onPick }) {
  const [places, setPlaces] = useState([])
  const wake = () => loadPlaces().then(setPlaces)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [tomtom, setTomtom] = useState([])
  const [osm, setOsm] = useState(null) // null | 'loading' | array | {error}
  const [busy, setBusy] = useState(false)
  const [hi, setHi] = useState(0)
  const lastOsm = useRef('')

  const local = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (s.length < 2 || !city) return []
    const tokens = s.split(/[\s,]+/).filter(Boolean)
    const sights = SIGHTS.map((x) => ({ name: x.name, kind: 'Sight', lat: x.lat, lon: x.lon, hay: (x.name + ' ' + x.tag).toLowerCase() }))
    const scored = []
    for (const it of [...sights, ...city.searchIndex, ...towns.flatMap((t) => t.searchIndex), ...places]) {
      if (!tokens.every((t) => it.hay.includes(t))) continue
      const n = it.name.toLowerCase()
      const score = (n === s ? 0 : n.startsWith(s) ? 1 : n.includes(s) ? 2 : 3) + (it.kind === 'Sight' ? -0.5 : it.zoom ? -0.25 : 0)
      scored.push([score, it])
      if (scored.length > 400) break
    }
    return scored.sort((a, b) => a[0] - b[0]).slice(0, 6).map(([, it]) => it)
  }, [q, city, towns, places])

  // TomTom typeahead, debounced
  useEffect(() => {
    const s = q.trim()
    if (!TOMTOM_KEY || s.length < 3 || !city) return setTomtom([])
    const ctl = new AbortController()
    const id = setTimeout(async () => {
      setBusy(true)
      try {
        const { lat, lon } = city.center
        const url =
          `https://api.tomtom.com/search/2/search/${encodeURIComponent(s)}.json?key=${TOMTOM_KEY}` +
          `&lat=${lat}&lon=${lon}&radius=220000&limit=7&countrySet=IN&typeahead=true&language=en-GB`
        const res = await fetch(url, { signal: ctl.signal })
        const json = await res.json()
        setTomtom(
          (json.results || [])
            .filter((r) => r.position.lat >= city.bbox.south && r.position.lat <= city.bbox.north && r.position.lon >= city.bbox.west && r.position.lon <= city.bbox.east)
            .map((r) => ({
              name: r.poi?.name || r.address.freeformAddress,
              short: r.poi?.name || [r.address.streetNumber, r.address.streetName].filter(Boolean).join(', ') || r.address.freeformAddress.split(',')[0],
              addr: r.address.freeformAddress,
              kind: r.poi?.categories?.[0] || ({ 'Point Address': 'address', Street: 'street', Geography: 'area', 'Cross Street': 'junction' }[r.type] ?? r.type),
              lat: r.position.lat,
              lon: r.position.lon,
              src: 'TomTom',
            })),
        )
      } catch (e) {
        if (e.name !== 'AbortError') setTomtom([])
      } finally {
        setBusy(false)
      }
    }, 350)
    return () => (clearTimeout(id), ctl.abort())
  }, [q, city])

  function pick(it) {
    const p = it.p ?? fromLatLon(city.center, it.lat, it.lon)
    const b = city.bbox
    const inside = it.lat == null || (it.lat >= b.south && it.lat <= b.north && it.lon >= b.west && it.lon <= b.east)
    onPick({ p, label: it.short || it.name, inside, zoom: it.zoom })
    setOpen(false)
  }

  async function lookupOsm() {
    const s = q.trim()
    if (s.length < 3 || s === lastOsm.current) return
    lastOsm.current = s
    setOsm('loading')
    const b = city.bbox
    const query = /kutch|kachchh/i.test(s) ? s : `${s}, Kutch`
    const url =
      'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=in&accept-language=en' +
      `&viewbox=${b.west - 0.05},${b.north + 0.05},${b.east + 0.05},${b.south - 0.05}&bounded=1&q=${encodeURIComponent(query)}`
    try {
      const res = await fetch(url, { headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error('Address service busy, try again in a moment')
      const json = await res.json()
      setOsm(json.map((r) => ({ name: r.display_name, short: r.name || r.display_name.split(',')[0], addr: r.display_name, kind: (r.type || 'place').replace('_', ' '), lat: +r.lat, lon: +r.lon, src: 'OSM' })))
    } catch (e) {
      setOsm({ error: e.message })
    }
  }

  // de-duplicate by name across sources
  const items = useMemo(() => {
    const seen = new Set()
    return [...local, ...tomtom, ...(Array.isArray(osm) ? osm : [])].filter((it) => {
      const k = (it.short || it.name).toLowerCase()
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }, [local, tomtom, osm])

  return (
    <div className="search">
      <div className="search-box">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          value={q}
          placeholder="Search towns, villages, roads, shops…"
          onChange={(e) => (setQ(e.target.value), setOpen(true), setHi(0), setOsm(null), (lastOsm.current = ''))}
          onFocus={() => (setOpen(true), wake())}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (setHi((h) => Math.min(items.length - 1, h + 1)), e.preventDefault())
            else if (e.key === 'ArrowUp') (setHi((h) => Math.max(0, h - 1)), e.preventDefault())
            else if (e.key === 'Escape') setOpen(false)
            else if (e.key === 'Enter') {
              if (items[hi] && hi > 0) pick(items[hi])
              else if (items.length && osm) pick(items[hi])
              else lookupOsm()
            }
          }}
        />
        {busy && <span className="spin" />}
        {q && (
          <button className="clear" onClick={() => (setQ(''), setOsm(null), setTomtom([]), onPick(null))} aria-label="Clear search">
            ×
          </button>
        )}
      </div>
      {open && q.trim().length >= 2 && (
        <div className="search-results">
          {items.map((it, i) => (
            <div key={(it.src || '') + it.name + i} className={'sr' + (i === hi ? ' hi' : '')} onMouseEnter={() => setHi(i)} onClick={() => pick(it)}>
              <span className="sr-name">{it.short || it.name}</span>
              <span className="sr-sub">
                <span className="sr-kind">{it.kind}</span>
                {it.addr && it.addr !== (it.short || it.name) ? ' · ' + it.addr : ''}
              </span>
            </div>
          ))}
          {osm === 'loading' && <div className="sr-note">Searching OpenStreetMap…</div>}
          {osm?.error && <div className="sr-note">{osm.error}</div>}
          {!items.length && !busy && osm !== 'loading' && <div className="sr-note">No match yet. Press Enter to search OpenStreetMap too.</div>}
          {items.length > 0 && osm === null && <div className="sr-note">Not here? Press Enter to also search OpenStreetMap.</div>}
        </div>
      )}
    </div>
  )
}
