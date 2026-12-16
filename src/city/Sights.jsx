import { useMemo, useRef, useState } from 'react'
import { useFrame } from '@react-three/fiber'
import { Html } from '@react-three/drei'
import * as THREE from 'three'
import { SIGHTS, sightPos } from '../sights.js'
import { groundAt } from './ground.js'

const _v = new THREE.Vector3()

const pinScale = (dist) => THREE.MathUtils.clamp(dist / 900, 1, 900)
const LABEL_Y = 110 // height of a pin's label above the ground, at scale 1

// A floating pin with a label. It grows with the camera's distance, so it looks the same
// size on screen from street level up to the whole district. `slot` (optional) is written
// by <Markers>: slot.show hides the pin, slot.label hides just its label.
export function Pin({ pos, active, onClick, label, number, color = '#ff9f1c', activeColor = '#ff3d71', seed = 0, labelClass = '', slot }) {
  const root = useRef(), g = useRef(), lab = useRef(), ring = useRef()
  useFrame(({ clock, camera }) => {
    if (!root.current || !g.current) return
    const s = pinScale(camera.position.distanceTo(_v.set(pos[0], 0, pos[1])))
    root.current.scale.setScalar(s)
    root.current.position.y = groundAt(pos[0], pos[1]) // on a hill the pin stands on the slope
    root.current.visible = !slot || slot.show
    if (ring.current) ring.current.visible = s < 12 // the ground ring marks the exact spot: only useful close up
    g.current.position.y = 70 + Math.sin(clock.elapsedTime * 2 + seed) * 4
    if (lab.current) lab.current.style.visibility = !slot || (slot.show && slot.label) ? 'visible' : 'hidden'
  })
  const col = active ? activeColor : color
  return (
    <group ref={root} position={[pos[0], 0, pos[1]]} onClick={(e) => (e.stopPropagation(), onClick?.())}>
      <group ref={g}>
        <mesh rotation={[Math.PI, 0, 0]}>
          <coneGeometry args={[9, 26, 16]} />
          <meshStandardMaterial color={col} emissive={col} emissiveIntensity={0.5} />
        </mesh>
        <mesh position={[0, 16, 0]}>
          <sphereGeometry args={[11, 20, 16]} />
          <meshStandardMaterial color={col} emissive={col} emissiveIntensity={0.5} />
        </mesh>
        <Html center position={[0, 40, 0]} zIndexRange={[20, 10]}>
          <div ref={lab} className={'sight-label' + (labelClass ? ' ' + labelClass : active ? ' active' : '')} onClick={onClick}>
            {number != null && <b>{number}</b>} {label}
          </div>
        </Html>
      </group>
      <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]} position={[0, 1.6, 0]}>
        <ringGeometry args={[14, 19, 40]} />
        <meshBasicMaterial color={col} transparent opacity={0.85} depthWrite={false} />
      </mesh>
    </group>
  )
}

function TownLabel({ item, onClick }) {
  const lab = useRef()
  useFrame(() => {
    if (lab.current) lab.current.style.visibility = item.slot.show ? 'visible' : 'hidden'
  })
  return (
    <Html center position={[item.p[0], groundAt(item.p[0], item.p[1]), item.p[1]]} zIndexRange={[9, 1]}>
      <div ref={lab} className={'town-label' + (item.big ? ' big' : '') + (item.plain ? ' plain' : '')} onClick={onClick} style={{ visibility: 'hidden' }}>
        {item.name}
      </div>
    </Html>
  )
}

// Town names and sight pins. Several times a second each one is projected to the screen and,
// in order of importance, kept only if its label does not cover one already kept. So the
// far view shows the main towns and a few sights, and more appear as the camera comes closer.
export default function Markers({ district, active, onSelectSight, onSelectTown }) {
  const sights = useMemo(() => SIGHTS.map((s, i) => ({ kind: 'sight', i, name: s.name, p: sightPos(district.center, s), slot: { show: false, label: false } })), [district])
  const towns = useMemo(
    () => [
      ...district.towns.map((t) => ({ kind: 'town', name: t.name, p: t.p, r: t.r, big: t.r >= 6000, town: t, slot: { show: false } })),
      ...district.labels.map((l) => ({ kind: 'town', name: l.name, p: l.p, r: 1000, plain: true, slot: { show: false } })),
    ],
    [district],
  )
  // village names: only the ones near what the camera looks at, once it is low enough to see houses
  const [near, setNear] = useState([])
  const nearKey = useRef('')
  const slow = useRef(0)
  useFrame(({ camera, controls, clock }) => {
    if (!controls || clock.elapsedTime - slow.current < 0.5) return
    slow.current = clock.elapsedTime
    const tgt = controls.target, dist = camera.position.distanceTo(tgt)
    let list = []
    if (dist < 14000) {
      const reach = Math.max(3000, dist * 1.1)
      list = district.villages
        .map((v) => [Math.hypot(v.p[0] - tgt.x, v.p[1] - tgt.z), v])
        .filter(([d]) => d < reach)
        .sort((a, b) => a[0] - b[0])
        .slice(0, 24)
        .map(([, v]) => v)
    }
    const key = list.map((v) => v.name).join('|')
    if (key === nearKey.current) return
    nearKey.current = key
    setNear(list.map((v) => ({ kind: 'town', name: v.name, p: v.p, r: 400, plain: true, village: true, slot: { show: false } })))
  })

  const tick = useRef(0)
  useFrame(({ camera, size, clock }) => {
    if (clock.elapsedTime - tick.current < 0.15) return
    tick.current = clock.elapsedTime
    const rank = (it) => (it.kind === 'sight' ? (it.i === active ? 0 : 2) : it.big ? 1 : it.r >= 3000 ? 3 : it.village ? 5 : 4)
    const order = [...towns, ...near, ...sights].sort((a, b) => rank(a) - rank(b))
    const boxes = []
    for (const it of order) {
      const dist = camera.position.distanceTo(_v.set(it.p[0], 0, it.p[1]))
      // where the label is on screen: a town's name sits on the ground, a sight's floats above its pin
      _v.set(it.p[0], groundAt(it.p[0], it.p[1]) + (it.kind === 'sight' ? LABEL_Y * pinScale(dist) : 0), it.p[1]).project(camera)
      const behind = _v.z > 1 || Math.abs(_v.x) > 1.15 || Math.abs(_v.y) > 1.15
      const x = (_v.x * 0.5 + 0.5) * size.width, y = (-_v.y * 0.5 + 0.5) * size.height
      const w = it.name.length * (it.big ? 9 : 7.2) + (it.kind === 'sight' ? 50 : 16), h = it.big ? 30 : 26
      const box = [x - w / 2, y - h / 2, x + w / 2, y + h / 2]
      const free = !behind && !boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])
      if (it.kind === 'sight') {
        const isActive = it.i === active
        // close up every pin shows; from far away only those whose label has room
        it.slot.show = !behind && (isActive || free || dist < 9000)
        it.slot.label = isActive || free
        if (it.slot.label) boxes.push(box)
      } else {
        // inside a town its own name is not needed
        it.slot.show = free && dist > Math.min(2500, it.r)
        if (it.slot.show) boxes.push(box)
      }
    }
  })
  return (
    <>
      {towns.map((it) => (
        <TownLabel key={it.name} item={it} onClick={() => onSelectTown(it)} />
      ))}
      {near.map((it) => (
        <TownLabel key={'v:' + it.name + it.p[0]} item={it} onClick={() => {}} />
      ))}
      {sights.map((it) => (
        <Pin key={it.name} pos={it.p} label={it.name} number={it.i + 1} seed={it.i} active={active === it.i} slot={it.slot} onClick={() => onSelectSight(it.i)} />
      ))}
    </>
  )
}
