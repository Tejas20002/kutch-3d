// Builds the map off the main thread, so the page stays responsive.
//   { cmd: 'district' }        the whole district: land, coast, Rann, lakes, main roads, map lines
//   { cmd: 'town', slug }      one town: its buildings, streets, trees, temples (asked for when
//                              the camera comes near, see Scene.jsx)
//   { cmd: 'tile', key }       one 2 km square of the countryside: the houses, streets and temples
//                              of the villages outside the towns (asked for when the camera is low)
// Typed arrays are transferred back without copying.
import { buildCity, transferList, districtTransferList, makeRelief } from './geometry.js'
import { buildDistrict } from './district.js'

let S = null // { base, lite, radius, towns, parts } once the district is built
const say = (msg) => self.postMessage({ progress: msg })
const getJson = (url) =>
  fetch(url).then((r) => (r.ok && /json/.test(r.headers.get('content-type') || '') ? r.json() : Promise.reject(new Error('Map data is missing. Run `npm run fetch-data` first.'))))

async function district({ base, lite, radius }) {
  say('Downloading the Kutch map…')
  const [info, land, tiles] = await Promise.all([
    getJson(`${base}data/kutch.json`),
    getJson(`${base}data/kutch-land.json`),
    getJson(`${base}data/tiles/index.json`).catch(() => null), // village tiles are optional (scripts/fetch_villages.py)
  ])
  info.land = land
  // the hills of the district: one small file for each 20 km square that has any (optional)
  let relief = null
  const index = await getJson(`${base}data/relief/index.json`).catch(() => null)
  if (index) {
    const keys = Object.keys(index.tiles)
    // each file is gzipped by the script (hosts do not compress .bin), so it is unpacked here
    // (some servers unpack a .gz on the way, so look for the gzip signature first)
    const unzip = async (r) => {
      const buf = await r.arrayBuffer()
      const sig = new Uint8Array(buf, 0, 2)
      if (sig[0] !== 0x1f || sig[1] !== 0x8b) return buf
      return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    }
    const bins = await Promise.all(keys.map((k) => fetch(`${base}data/relief/${k}.bin.gz`).then((r) => (r.ok ? unzip(r) : null)).catch(() => null)))
    relief = { size: index.size, step: index.step, n: index.n, source: index.source, tiles: new Map() }
    keys.forEach((k, i) => bins[i] && bins[i].byteLength === index.n * index.n * 2 && relief.tiles.set(k, new Int16Array(bins[i])))
  }
  const ground = makeRelief(relief)
  say('Drawing Kutch…')
  const t0 = performance.now()
  const { district, townParts } = buildDistrict(info, { lite, ground })
  district.buildMs = Math.round(performance.now() - t0)
  district.tiles = tiles ? { size: tiles.size, buildings: tiles.buildings, has: tiles.tiles } : null
  S = { base, lite, radius, towns: district.towns, parts: townParts, tileSize: tiles?.size, ground }
  // the page gets its own copy of the hill heights (to draw them, and for pins and the camera)
  const copies = relief ? [...relief.tiles.values()].map((a) => a.slice()) : []
  district.relief = relief ? { size: relief.size, step: relief.step, n: relief.n, source: relief.source, keys: [...relief.tiles.keys()], data: copies } : null
  self.postMessage({ district }, [...districtTransferList(district), ...copies.map((a) => a.buffer)])
}

async function town(slug) {
  const i = S.towns.findIndex((t) => t.slug === slug)
  const t = S.towns[i]
  const [file, streets, ...hills] = await Promise.all([
    getJson(`${S.base}data/towns/${slug}.json`).catch(() => null),
    getJson(`${S.base}data/towns/${slug}.roads.json`).catch(() => ({ roads: [] })),
    ...(t.hills || []).map((h) => getJson(`${S.base}data/terrain/${h}.json`).catch(() => null)),
  ])
  // hills: heights arrive in decimetres, row by row
  const terrains = hills.filter(Boolean).map((h) => ({ ...h, h: Float32Array.from(h.h, (v) => v / 10) }))
  // phones: only buildings near the town centre, dropped before they are unpacked
  // landmark extras from scripts/config.json, by building number (a clock tower, so far)
  const towers = new Map((file?.landmarks || []).filter((m) => m.tower).map((m) => [m.i, m.tower]))
  let packed = (file?.buildings || []).map((a, i) => [a, i])
  if (S.radius) packed = packed.filter(([a]) => Math.hypot(a[2], a[3]) < S.radius)
  const buildings = packed.map(([a, i]) => {
    const pts = []
    for (let k = 2; k < a.length; k += 2) pts.push([a[k], a[k + 1]])
    return { h: a[0], kind: a[1], pts, tower: towers.get(i) || 0 }
  })
  const t0 = performance.now()
  const city = buildCity({
    roads: [...S.parts[i].roads, ...streets.roads],
    buildings,
    businesses: file?.worship || [],
    parks: S.parts[i].parks,
    transit: { stops: S.parts[i].stops },
    walls: streets.walls || [],
    terrains,
    ground0: S.ground ? (x, z) => S.ground(x + t.p[0], z + t.p[1]) : null,
    lite: S.lite,
    release: file?.release,
  })
  city.buildMs = Math.round(performance.now() - t0)
  Object.assign(city, { slug, name: t.name, origin: t.p, r: t.r })
  // credit for the satellite height estimates (scripts/fetch_heights.py)
  city.heights = file?.heights ? { source: file.heights.source, year: file.heights.year, license: file.heights.license } : null
  city.landmarks = (file?.landmarks || []).filter((m) => !m.part).map((m) => m.name)
  city.hills = terrains.map((h) => ({ name: h.name, source: h.source }))
  city.terrains = terrains.map((h) => ({ x0: h.x0, z0: h.z0, step: h.step, n: h.n, h: h.h })) // for pins and the camera (ground.js)
  // street names join the search box, in district coordinates
  city.searchIndex = city.searchIndex.map((it) => ({ name: it.name, kind: 'Street', addr: t.name, p: [it.p[0] + t.p[0], it.p[1] + t.p[1]], hay: (it.name + ' ' + t.name + ' street road').toLowerCase() }))
  self.postMessage({ town: city }, transferList(city))
}

// A square of countryside. It is built like a small town with no main roads of its own (the
// district draws those), so it has no traffic and no footpaths: houses, streets, trees, temples.
async function tile(key) {
  const [ix, iz] = key.split('_').map(Number)
  const file = await getJson(`${S.base}data/tiles/${key}.json`)
  const buildings = file.buildings.map((a) => {
    const pts = []
    for (let k = 2; k < a.length; k += 2) pts.push([a[k], a[k + 1]])
    return { h: a[0], kind: a[1], pts }
  })
  const origin = [(ix + 0.5) * S.tileSize, (iz + 0.5) * S.tileSize]
  const t0 = performance.now()
  const city = buildCity({
    roads: file.roads || [],
    buildings,
    businesses: file.worship || [],
    parks: [],
    transit: { stops: [] },
    ground0: S.ground ? (x, z) => S.ground(x + origin[0], z + origin[1]) : null,
    lite: S.lite,
  })
  city.buildMs = Math.round(performance.now() - t0)
  Object.assign(city, { slug: 'tile:' + key, name: null, light: true, origin, r: S.tileSize * 0.71, heights: null, landmarks: [], hills: [] })
  city.searchIndex = city.searchIndex.map((it) => ({ name: it.name, kind: 'Street', p: [it.p[0] + origin[0], it.p[1] + origin[1]], hay: (it.name + ' street road').toLowerCase() }))
  self.postMessage({ town: city }, transferList(city))
}

self.onmessage = async ({ data }) => {
  try {
    if (data.cmd === 'district') await district(data)
    else if (data.cmd === 'town') await town(data.slug)
    else if (data.cmd === 'tile') await tile(data.slug.slice(5))
  } catch (e) {
    self.postMessage({ error: e.message, slug: data.slug })
  }
}
