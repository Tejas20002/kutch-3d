// Phones and tablets get a lighter map and render: one town in 3D at a time with fewer and
// simpler buildings (built in the worker), no shadows, no post effects, lower resolution and
// fewer cars and people. Desktop keeps full quality. Decided once at load.
//
// Safety net: if the last load in this tab never closed normally (the browser killed the page
// for using too much memory and reloaded it), this load uses an even lighter city.
const mq = (q) => typeof window !== 'undefined' && window.matchMedia(q).matches
export const MOBILE = mq('(pointer: coarse)') || mq('(max-width: 760px)')

let crashed = false
try {
  crashed = sessionStorage.getItem('rk-loading') === '1' || sessionStorage.getItem('rk-safe') === '1'
  sessionStorage.setItem('rk-loading', '1')
  // a normal close or reload clears the flag; a crash does not
  addEventListener('pagehide', () => sessionStorage.removeItem('rk-loading'))
} catch {
  /* storage blocked: no safety net */
}
// call once the full city has rendered for a while
export const markStable = () => {
  try {
    sessionStorage.removeItem('rk-loading')
  } catch {
    /* ignore */
  }
}
export const SAFE = crashed

const lite = MOBILE || SAFE
export const Q = lite
  ? {
      lite: true,
      radius: SAFE ? 2500 : 4500, // metres from a town's centre that get buildings
      dpr: SAFE ? 1 : [1, 1.25],
      shadows: false,
      post: false,
      shadowMap: 1024,
      ao: false,
      vehicles: SAFE ? 1500 : 3000,
      people: SAFE ? 300 : 800,
      stars: 1500,
    }
  : { lite: false, radius: 0, dpr: [1, 1.75], shadows: true, post: true, shadowMap: 4096, ao: true, vehicles: 14000, people: 6000, stars: 5000 }
