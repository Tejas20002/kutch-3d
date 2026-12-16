import { useMemo, useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'

// A flock gliding over the city when it's peaceful.
const N = 70
export default function Birds({ visible, center = [0, 0] }) {
  const mesh = useRef()
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry()
    // two wings forming a V, nose toward +z
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 1, -3, 0, -0.5, 0, 0, -0.5, 0, 0, 1, 0, 0, -0.5, 3, 0, -0.5], 3))
    g.computeVertexNormals()
    return g
  }, [])
  const birds = useMemo(
    () =>
      Array.from({ length: N }, (_, i) => ({
        flock: i % 3,
        r: 250 + Math.random() * 120,
        off: Math.random() * 0.5,
        h: 90 + Math.random() * 50,
        ph: Math.random() * 6.28,
        rad: (Math.random() - 0.5) * 40,
      })),
    [],
  )
  const o = useMemo(() => new THREE.Object3D(), [])
  const fade = useRef(0)
  useFrame(({ clock }, dt) => {
    if (!mesh.current) return
    fade.current += ((visible ? 1 : 0) - fade.current) * Math.min(1, dt * 1.5)
    mesh.current.visible = fade.current > 0.02
    const t = clock.elapsedTime
    const flocks = [
      [center[0] - 300, center[1] - 200],
      [center[0] + 900, center[1] + 600],
      [center[0] - 1200, center[1] + 900],
    ]
    birds.forEach((b, i) => {
      const [cx, cz] = flocks[b.flock]
      const a = t * 0.08 + b.off + b.flock * 2
      const x = cx + Math.cos(a) * (b.r + b.rad), z = cz + Math.sin(a) * (b.r + b.rad)
      o.position.set(x, b.h + Math.sin(t + b.ph) * 4, z)
      o.rotation.set(0, Math.atan2(-Math.sin(a), Math.cos(a)), 0)
      const flap = 0.4 + 0.6 * Math.abs(Math.sin(t * 6 + b.ph))
      const s = 2.2 * fade.current
      o.scale.set(s * flap, s, s)
      o.updateMatrix()
      mesh.current.setMatrixAt(i, o.matrix)
    })
    mesh.current.instanceMatrix.needsUpdate = true
  })
  return (
    <instancedMesh ref={mesh} args={[geo, undefined, N]} frustumCulled={false}>
      <meshBasicMaterial color="#2a2a2a" side={THREE.DoubleSide} />
    </instancedMesh>
  )
}
