// The height of the ground above the flat map, at a point in district metres. It is zero on
// the plains. Two things raise it: the hills of the whole district (100 m grid), and the
// finer hills of the towns that are in 3D now (Bhujia Dungar, Kalo Dungar). Pins stand on
// it and the camera rides over it.
import { makeGround, makeRelief } from './geometry.js'

let coarse = () => 0
let fine = () => 0

// call once, when the district has loaded
export function setRelief(relief) {
  coarse = makeRelief(relief) || (() => 0)
}
// call when the set of loaded towns changes
export function setGround(towns) {
  fine = makeGround(towns.flatMap((t) => (t.terrains || []).map((h) => ({ ...h, x0: h.x0 + t.origin[0], z0: h.z0 + t.origin[1] }))))
}
export const groundAt = (x, z) => Math.max(coarse(x, z), fine(x, z))

// true while the camera is flying to a place (Props.jsx CameraRig): nothing else moves it then
export const flight = { on: false }
