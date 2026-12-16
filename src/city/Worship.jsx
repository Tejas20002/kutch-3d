import { useLayoutEffect, useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { U } from './materials.js'

// Models are built at unit size (base width 1) and scaled to the building footprint.
function col(g, color, glow = 0) {
  g = g.index ? g.toNonIndexed() : g
  const c = new THREE.Color(color)
  const n = g.attributes.position.count
  g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(n * 3).map((_, i) => [c.r, c.g, c.b][i % 3]), 3))
  g.deleteAttribute('uv')
  return g
}
const lathe = (profile, seg) => new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg)
const GOLD = '#c98a10', SAFFRON = '#ff5a00', WHITE = '#f6f2ea'

function flag(x, y, z, h, color) {
  const pole = new THREE.CylinderGeometry(0.012, 0.012, h, 4).translate(x, y + h / 2, z)
  const tri = new THREE.BufferGeometry()
  tri.setAttribute('position', new THREE.Float32BufferAttribute([x, y + h, z, x + h * 0.7, y + h * 0.84, z, x, y + h * 0.66, z], 3))
  tri.computeVertexNormals()
  return [col(pole, '#8a7a66'), col(tri, color)]
}

const MODELS = [
  // 0 Hindu / Jain temple (Nagara style): plinth, pillared mandapa with dome, ribbed shikhara
  //   ringed by smaller urushringa spires, amalaka, golden kalash, saffron dhvaja
  () => {
    const spire = (r, h, x, y, z) =>
      lathe([[r, 0], [r, h * 0.06], [r * 0.9, h * 0.27], [r * 0.74, h * 0.54], [r * 0.5, h * 0.77], [r * 0.24, h * 0.94], [r * 0.08, h]], 12).translate(x, y, z)
    const parts = [
      col(new THREE.BoxGeometry(1.2, 0.12, 1.3).translate(0, 0.06, 0.05), '#e8dcc6'),
      col(new THREE.BoxGeometry(0.8, 0.42, 0.8).translate(0, 0.33, -0.18), '#f4ead8'), // garbhagriha
      col(new THREE.BoxGeometry(0.62, 0.3, 0.5).translate(0, 0.27, 0.45), '#f4ead8'), // mandapa
      col(new THREE.SphereGeometry(0.24, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.42, 0.45), '#efdcbc'),
      col(new THREE.SphereGeometry(0.035, 6, 4).translate(0, 0.68, 0.45), GOLD),
      col(spire(0.4, 1.25, 0, 0.54, -0.18), '#efd9b2'), // main shikhara
      ...[[-0.3, -0.42], [0.3, -0.42], [-0.3, 0.06], [0.3, 0.06]].map(([x, z]) => col(spire(0.13, 0.45, x, 0.54, z), '#ead2a8')),
      col(new THREE.CylinderGeometry(0.11, 0.11, 0.05, 14).translate(0, 1.82, -0.18), '#e4cfa6'), // amalaka
      col(new THREE.SphereGeometry(0.065, 10, 8).translate(0, 1.9, -0.18), GOLD), // kalash
      col(new THREE.ConeGeometry(0.03, 0.08, 8).translate(0, 1.99, -0.18), GOLD),
      ...flag(0.0, 1.95, -0.18, 0.5, SAFFRON),
    ]
    return parts
  },
  // 1 Mosque: hall, central dome, two minarets
  () => [
    col(new THREE.BoxGeometry(1, 0.5, 0.8).translate(0, 0.25, 0), WHITE),
    col(new THREE.SphereGeometry(0.3, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.5, 0), '#f2f2f2'),
    col(new THREE.SphereGeometry(0.035, 6, 4).translate(0, 0.83, 0), GOLD),
    ...[-0.5, 0.5].flatMap((x) => [
      col(new THREE.CylinderGeometry(0.05, 0.06, 1.3, 8).translate(x, 0.65, 0.4), WHITE),
      col(new THREE.ConeGeometry(0.07, 0.18, 8).translate(x, 1.39, 0.4), '#2e7d5b'),
    ]),
  ],
  // 2 Church: nave with pitched roof, bell tower spire, cross
  () => [
    col(new THREE.BoxGeometry(0.6, 0.45, 1).translate(0, 0.225, 0), WHITE),
    col(new THREE.CylinderGeometry(0, 0.42, 0.25, 4, 1).rotateY(Math.PI / 4).scale(1, 1, 1.65).translate(0, 0.57, 0), '#9b4a3a'),
    col(new THREE.BoxGeometry(0.3, 0.9, 0.3).translate(0, 0.45, 0.6), WHITE),
    col(new THREE.ConeGeometry(0.21, 0.5, 4).rotateY(Math.PI / 4).translate(0, 1.15, 0.6), '#7a3b2e'),
    col(new THREE.BoxGeometry(0.02, 0.2, 0.02).translate(0, 1.5, 0.6), GOLD),
    col(new THREE.BoxGeometry(0.11, 0.02, 0.02).translate(0, 1.55, 0.6), GOLD),
  ],
  // 3 Gurdwara: white hall, onion dome with gold finial, tall Nishan Sahib
  () => [
    col(new THREE.BoxGeometry(0.9, 0.5, 0.9).translate(0, 0.25, 0), WHITE),
    col(lathe([[0.001, 0], [0.3, 0.05], [0.33, 0.18], [0.25, 0.32], [0.1, 0.43], [0.02, 0.5]], 14).translate(0, 0.5, 0), '#f7f3e8'),
    col(new THREE.ConeGeometry(0.03, 0.15, 6).translate(0, 1.07, 0), GOLD),
    ...flag(0.6, 0, 0.6, 1.6, SAFFRON),
  ],
]

const TINTS = [['#ffffff', '#ffe9c7', '#ffd8b0', '#fff3e3'], ['#ffffff'], ['#ffffff'], ['#ffffff']]

export default function Worship({ data, tile, reveal }) {
  const geos = useMemo(() => MODELS.map((m) => mergeGeometries(m())), [])
  const material = useMemo(() => {
    const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.05, side: THREE.DoubleSide, flatShading: true })
    // floodlit at night: warm uplight, brighter near the base
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uNight = U.uNight
      sh.fragmentShader = 'uniform float uNight;\n' + sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        '#include <emissivemap_fragment>\n  totalEmissiveRadiance += uNight * diffuseColor.rgb * vec3(0.95, 0.7, 0.42) * 0.85;'
      )
    }
    return m
  }, [])
  const byType = useMemo(() => {
    const out = [[], [], [], []]
    for (let i = 0; i < data.length / 6; i++) out[data[i * 6 + 4]]?.push(i)
    return out
  }, [data])
  const refs = useRef([])
  const seen = useRef(-1)
  // Each temple sits on its building's roof. While the building is still rising (lazy
  // loading) the temple stays hidden, then grows in place once the roof is at full height.
  const place = (all) => {
    const o = new THREE.Object3D(), c = new THREE.Color()
    byType.forEach((list, t) => {
      const mesh = refs.current[t]
      if (!mesh) return
      list.forEach((i, j) => {
        const k = tile?.[i] ?? -1
        const g = k < 0 ? 1 : reveal ? reveal.grow[k] : 1
        const a = Math.min(1, Math.max(0, (g - 0.8) / 0.2))
        const s = data[i * 6 + 3] * Math.max(a, 1e-4)
        o.position.set(data[i * 6], data[i * 6 + 1], data[i * 6 + 2])
        o.rotation.set(0, data[i * 6 + 5], 0)
        o.scale.set(s, s, s)
        o.updateMatrix()
        mesh.setMatrixAt(j, o.matrix)
        if (all) mesh.setColorAt(j, c.set(TINTS[t][i % TINTS[t].length]))
      })
      mesh.instanceMatrix.needsUpdate = true
      if (all && mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      if (all) mesh.computeBoundingSphere()
    })
  }
  useLayoutEffect(() => {
    place(true)
    seen.current = reveal?.version ?? 0
  }, [byType, data]) // eslint-disable-line react-hooks/exhaustive-deps
  useFrame(() => {
    if (!reveal || reveal.version === seen.current) return
    seen.current = reveal.version
    place(false)
  })
  return byType.map((list, t) =>
    list.length ? (
      <instancedMesh key={t} ref={(el) => el && (refs.current[t] = el)} args={[geos[t], material, list.length]} castShadow receiveShadow />
    ) : null,
  )
}
