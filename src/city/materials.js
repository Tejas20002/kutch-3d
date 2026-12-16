import * as THREE from 'three'

// Shared uniforms: uNight 0 (day) .. 1 (night)
export const U = { uNight: { value: 0 } }

const NOISE = /* glsl */ `
varying vec3 vWPos;
varying vec3 vWN;
uniform float uNight;
float hash12(vec2 p){ vec3 p3=fract(vec3(p.xyx)*.1031); p3+=dot(p3,p3.yzx+33.33); return fract((p3.x+p3.y)*p3.z); }
float vnoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash12(i),hash12(i+vec2(1,0)),f.x), mix(hash12(i+vec2(0,1)),hash12(i+1.),f.x), f.y); }
float fbm(vec2 p){ float s=0., a=.5; for(int i=0;i<4;i++){ s+=a*vnoise(p); p*=2.03; a*=.5; } return s; }
`

function patch(mat, key, { frag = {}, vertexExtra = '', vertexHead = '', fragHead = '' }) {
  mat.onBeforeCompile = (s) => {
    s.uniforms.uNight = U.uNight
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWN;\n' + vertexHead)
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec4 wp_ = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wp_ = instanceMatrix * wp_;
        #endif
        vWPos = (modelMatrix * wp_).xyz;
        vWN = normalize(mat3(modelMatrix) * objectNormal);
        ${vertexExtra}`,
      )
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\n' + NOISE + fragHead)
    for (const [chunk, code] of Object.entries(frag)) {
      s.fragmentShader = s.fragmentShader.replace(`#include <${chunk}>`, `#include <${chunk}>\n${code}`)
    }
  }
  mat.customProgramCacheKey = () => key
  return mat
}

// Satellite roof texture: a top-down render of the imagery around the camera (Satellite.jsx).
// uSatRect = (x0, z1, size, on): u = (x - x0) / size, v = (z1 - z) / size.
const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1)
blank.needsUpdate = true
U.uSat = { value: blank }
U.uSatRect = { value: new THREE.Vector4(0, 0, 1, 0) }

// Buildings, drawn from per-vertex facade data aB = (u along wall, wall length, height H,
// style + random): floors of 3.2 m, windows centred in bays that fit each wall, balconies in
// some bay columns, AC units, shop shutters and signboards at street level, a parapet band,
// rain streaks and dirt. Styles: 0 apartments, 1 commercial glazing, 2 old house,
// 3 godown or shed (sheet walls, ventilators, roller doors), 4 museum or palace (stone, arched windows).
// Roofs show the satellite photo when it is loaded.
export function buildingMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, metalness: 0.0 })
  const inner = patch(m, 'building2', {
    // aBaseY: the ground height under a building on a hill (0, and not stored, everywhere else)
    vertexHead: 'attribute vec4 aB;\nattribute float aBaseY;\nvarying vec4 vB;\nvarying float vBase;',
    vertexExtra: 'vB = aB; vBase = aBaseY;',
    fragHead: 'varying vec4 vB;\nvarying float vBase;\nuniform sampler2D uSat;\nuniform vec4 uSatRect;',
    frag: {
      color_fragment: /* glsl */ `
        float isWall = 1.0 - step(0.5, abs(vWN.y));
        float isRoof = step(0.5, vWN.y) * step(-0.5, vB.y); // wall length -1 marks temple plinths
        float H = vB.z, L = vB.y, u = vB.x;
        float style = floor(vB.w), brnd = fract(vB.w);
        float shed = step(2.5, style) * step(style, 3.5), herit = step(3.5, style);
        float modern = step(4.5, style); // 5: a modern stone museum (Smritivan)
        float y = vWPos.y - vBase;
        float camD = length(vWPos - cameraPosition);
        float fade = 1.0 - smoothstep(700.0, 2400.0, camD);
        float FH = 3.2;
        float fl = y / FH, floorI = floor(fl), fy = fract(fl);
        float nFloors = floor((H - 0.9 + 0.05) / FH);
        float nb = max(1.0, floor(L / 3.3));
        float bx = u / max(L / nb, 0.01), bi = floor(bx), fx = fract(bx);
        float wallOK = isWall * step(2.4, L);
        float upper = wallOK * step(1.0, floorI) * step(floorI, nFloors - 1.0);
        float ground = wallOK * (1.0 - step(1.0, floorI));
        float para = isWall * step(H - 0.9, y) * step(y, H + 0.01);
        float rnd = hash12(vec2(bi, floorI) + brnd * 97.0);
        float colR = hash12(vec2(bi, 3.0) + brnd * 31.0); // same for the whole bay column
        vec3 base = diffuseColor.rgb;

        // weathering: rain streaks from the top, dirt near the ground, older buildings darker
        float age = 0.4 + 0.6 * fract(brnd * 7.13);
        float streak = smoothstep(0.45, 0.95, vnoise(vec2(u * 0.9 + brnd * 50.0, y * 0.05)));
        float fromTop = 1.0 - smoothstep(0.0, 3.0 + 9.0 * brnd, H - y);
        float dirt = isWall * age * (0.22 * streak * (0.4 + fromTop) + 0.2 * (1.0 - smoothstep(0.0, 0.9, y)));
        base *= 1.0 - dirt;
        base *= 0.93 + 0.12 * vnoise(vec2(u, y) * 0.6 + brnd * 9.0);

        // corner pillars (RCC columns show at wall ends) and a darker base band
        float pillar = wallOK * step(2.0, floorI + 1.0) * (1.0 - step(0.45, u) * step(u, L - 0.45)) * (1.0 - para);
        base = mix(base, base * 1.07, pillar * fade);
        base = mix(base, base * 0.74, isWall * (1.0 - step(0.45, y)));

        // floor slab lines
        float slab = upper * (1.0 - smoothstep(0.0, 0.07, fy));
        base *= 1.0 - 0.16 * slab * fade * (1.0 - shed);

        vec3 glass = pow(mix(vec3(0.15, 0.19, 0.23), vec3(0.42, 0.5, 0.58), rnd * 0.7), vec3(2.2));
        float win = 0.0;
        float bal = 0.0;
        float frameW = 0.0;
        if (style < 0.5) {
          // apartments: punched windows, balconies in some bay columns, AC units
          bal = upper * step(0.55, colR) * step(3.0, L);
          float w = step(0.22, fx) * step(fx, 0.78) * step(0.3, fy) * step(fy, 0.86);
          float door = step(0.3, fx) * step(fx, 0.7) * step(0.08, fy) * step(fy, 0.86);
          win = upper * mix(w, door, bal);
          // balcony: lit slab edge, railing with bars, deep shadow behind
          float edge = bal * step(fy, 0.07);
          float rail = bal * step(0.07, fy) * step(fy, 0.38) * step(0.04, fx) * step(fx, 0.96);
          float bars = step(0.55, fract(u * 5.0));
          base = mix(base, base * 1.18, edge * fade);
          base = mix(base, mix(base * 0.42, vec3(0.05), bars * 0.6), rail * fade);
          float ac = upper * (1.0 - bal) * step(rnd, 0.22) * step(0.81, fx) * step(fx, 0.97) * step(0.32, fy) * step(fy, 0.52);
          base = mix(base, vec3(0.62, 0.62, 0.6), ac * fade);
          // window frame, sill and a concrete sunshade (chajja) with its shadow
          float sill = upper * (1.0 - bal) * step(0.2, fx) * step(fx, 0.8) * step(0.26, fy) * step(fy, 0.3);
          base = mix(base, base * 1.2, sill * fade);
          float chajja = upper * (1.0 - bal) * step(0.16, fx) * step(fx, 0.84) * step(0.87, fy) * step(fy, 0.93);
          base = mix(base, base * 1.22, chajja * fade);
          base = mix(base, base * 0.7, upper * (1.0 - bal) * step(0.16, fx) * step(fx, 0.84) * step(0.93, fy) * step(fy, 0.97) * fade);
          float inner = step(0.245, fx) * step(fx, 0.755) * step(0.33, fy) * step(fy, 0.83);
          frameW = w * (1.0 - inner) * (1.0 - bal);
          glass *= 1.0 - 0.6 * step(abs(fx - 0.5), 0.012) - 0.4 * step(abs(fy - 0.58), 0.01);
          glass *= mix(1.0, 0.45, bal);
          glass *= 1.0 - 0.35 * smoothstep(0.7, 0.83, fy) * (1.0 - bal); // chajja shadow on the glass
        } else if (style < 1.5) {
          // commercial: continuous glazing bands with thin mullions
          win = upper * step(0.25, fy) * step(fy, 0.92) * step(0.02, fx) * step(fx, 0.98);
          glass = pow(mix(vec3(0.16, 0.26, 0.3), vec3(0.4, 0.55, 0.62), colR), vec3(2.2));
          glass *= 1.0 - 0.5 * step(fract(u / 1.5), 0.04);
        } else if (style > 4.5) {
          // modern memorial museum: courses of local stone, a few tall narrow slots, no ornament
          base *= 1.0 - 0.1 * step(0.86, fract(y * 1.6)) * fade * isWall;
          base *= 0.94 + 0.1 * hash12(vec2(floor(u * 0.8), floor(y * 1.6)) + brnd * 13.0);
          float slot = wallOK * step(floorI, nFloors - 1.0) * step(0.55, colR) * step(abs(fx - 0.5), 0.09) * step(0.12, fy) * step(fy, 0.9);
          win = slot;
          glass = pow(vec3(0.1, 0.12, 0.14), vec3(2.2));
        } else if (style > 3.5) {
          // museum or palace: stone walls, a tall arched window in every bay on every floor,
          // pilasters between the bays and a cornice under each floor
          float bayW = L / nb;
          float ax = (fx - 0.5) * bayW, ay = (fy - 0.6) * FH;
          float rect = step(abs(ax), 0.62) * step(0.16, fy) * step(fy, 0.6);
          float arch = step(length(vec2(ax, ay)), 0.62) * step(0.6, fy);
          float opening = max(rect, arch);
          float surround = max(step(abs(ax), 0.8) * step(0.12, fy) * step(fy, 0.6), step(length(vec2(ax, ay)), 0.8) * step(0.6, fy)) * (1.0 - opening);
          float anyFloor = wallOK * step(floorI, nFloors - 1.0);
          win = anyFloor * opening;
          base = mix(base, base * 1.16, anyFloor * surround * fade);
          float pil = anyFloor * (step(fx, 0.07) + step(0.93, fx));
          base = mix(base, base * 0.9, pil * fade);
          base = mix(base, base * 1.2, anyFloor * step(0.94, fy) * fade);
          glass = pow(mix(vec3(0.1, 0.11, 0.12), vec3(0.24, 0.2, 0.15), rnd), vec3(2.2));
          glass *= 1.0 - 0.5 * step(abs(ax), 0.03) - 0.35 * step(abs(fy - 0.4), 0.012);
        } else if (style > 2.5) {
          // godown or shed: ribbed sheet walls, a line of ventilators under the roof, no windows
          base *= 1.0 - 0.07 * step(0.5, fract(u * 2.2)) * fade * isWall;
          float vent = wallOK * step(H - 2.5, y) * step(y, H - 1.7) * step(0.18, fx) * step(fx, 0.82);
          base = mix(base, base * (0.45 + 0.25 * step(0.5, fract(y * 9.0))), vent * fade);
          base = mix(base, base * 0.82, isWall * step(y, 1.1));
        } else {
          // old house: few windows with wooden shutters, painted plinth
          float w = step(0.32, fx) * step(fx, 0.68) * step(0.32, fy) * step(fy, 0.8) * step(0.3, rnd);
          win = upper * w;
          float shutter = upper * w * (step(fx, 0.37) + step(0.63, fx));
          float chajja = upper * step(0.3, rnd) * step(0.27, fx) * step(fx, 0.73) * step(0.82, fy) * step(fy, 0.88);
          base = mix(base, base * 1.2, chajja * fade);
          glass = mix(glass, pow(vec3(0.33, 0.22, 0.13), vec3(2.2)), shutter);
          float plinth = isWall * (1.0 - step(0.6, y));
          base = mix(base, base * 0.7, plinth);
        }

        // street level: rolling shutters and shop signs (apartments and commercial), doors (houses)
        float shopBldg = step(style, 1.5) * step(0.3, brnd);
        float shopBay = ground * shopBldg * step(0.06, fx) * step(fx, 0.94);
        float shutterA = shopBay * step(0.2, y) * step(y, 2.55);
        float open = step(rnd, 0.45);
        vec3 shutterC = vec3(0.5, 0.51, 0.53) * (0.82 + 0.18 * step(0.5, fract(y * 7.0)));
        vec3 shopIn = pow(vec3(0.22, 0.18, 0.14), vec3(2.2));
        base = mix(base, mix(shutterC, shopIn, open), shutterA * fade);
        float sign = shopBay * step(2.6, y) * step(y, 3.1);
        // clamp: rounding can push the base just below 0, and pow() of a negative is NaN
        vec3 signC = pow(clamp(0.5 + 0.5 * cos(6.2831 * (colR + vec3(0.0, 0.33, 0.67))), 0.0, 1.0), vec3(2.2));
        base = mix(base, signC, sign * fade);
        float hdoor = ground * (1.0 - shopBldg) * (1.0 - shed) * (1.0 - herit) * step(bi, 0.5) * step(0.35, fx) * step(fx, 0.65) * step(y, 2.2);
        base = mix(base, pow(vec3(0.3, 0.2, 0.12), vec3(2.2)), hdoor * fade);
        // godown: wide roller doors in some bays
        float gdoor = shed * wallOK * step(0.58, colR) * step(0.1, fx) * step(fx, 0.9) * step(0.05, y) * step(y, min(3.6, H - 2.8));
        base = mix(base, shutterC * 0.85, gdoor * fade);

        // parapet band with a lighter coping
        base = mix(base, diffuseColor.rgb * 1.08, para * 0.8);
        base = mix(base, diffuseColor.rgb * 1.25, isWall * step(H - 0.12, y) * step(y, H + 0.01));

        win *= fade;
        vec3 frameC = mix(vec3(0.62, 0.6, 0.57), vec3(0.08), step(0.6, brnd)); // white or dark aluminium frames
        win *= 1.0 - frameW;
        base = mix(base, frameC, frameW * fade);
        diffuseColor.rgb = mix(base, glass, win);
        float bLit = step(0.5, rnd) * win;
        float shopLit = shutterA * open + sign;

        // terrace: concrete stains, or the satellite photo
        vec2 st = vec2(vWPos.x - uSatRect.x, uSatRect.y - vWPos.z) / uSatRect.z;
        vec4 sat = texture2D(uSat, st);
        float inR = uSatRect.w * step(0.0, st.x) * step(st.x, 1.0) * step(0.0, st.y) * step(st.y, 1.0) * sat.a;
        vec3 terrace = diffuseColor.rgb * (0.82 + 0.25 * fbm(vWPos.xz * 0.4));
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(terrace, sat.rgb, inR), isRoof);
      `,
      roughnessmap_fragment: 'roughnessFactor = mix(roughnessFactor, 0.12, win);',
      metalnessmap_fragment: 'metalnessFactor = mix(metalnessFactor, 0.6, win);',
      emissivemap_fragment: /* glsl */ `
        vec3 warm = mix(vec3(1.0, 0.72, 0.38), vec3(0.75, 0.85, 1.0), step(0.82, rnd));
        totalEmissiveRadiance += uNight * (bLit * warm * 2.2 + isWall * (1.0 - fade) * vec3(0.35, 0.25, 0.14));
        totalEmissiveRadiance += uNight * fade * shopLit * mix(vec3(1.0, 0.8, 0.5), signC * 3.0, sign) * 1.4;
      `,
    },
  })
  const prev = inner.onBeforeCompile
  inner.onBeforeCompile = (sh) => {
    prev(sh)
    sh.uniforms.uSat = U.uSat
    sh.uniforms.uSatRect = U.uSatRect
  }
  return inner
}

// ---------- flat map layers of the district (land, land cover, the Rann, salt pans).
// They carry their colour per vertex and are drawn in a fixed order with no depth test, so
// layers lying on the same ground never flicker, however far the camera is. The texture
// has three sizes of noise; the finer ones fade out with distance so they do not shimmer.
const FLAT = { depthTest: false, depthWrite: false }
const LAND_NOISE = /* glsl */ `
  float camD = length(vWPos - cameraPosition);
  float nBig = fbm(vWPos.xz * 0.00006 + 3.0);
  float nMid = fbm(vWPos.xz * 0.0015 + 11.0);
  float nFine = fbm(vWPos.xz * 0.035 + 7.0);
  float fMid = 1.0 - smoothstep(30000.0, 140000.0, camD);
  float fFine = 1.0 - smoothstep(1200.0, 4500.0, camD);
  diffuseColor.rgb *= 0.9 + 0.2 * nBig;
  diffuseColor.rgb *= 1.0 + fMid * 0.22 * (nMid - 0.5);
  diffuseColor.rgb *= 1.0 + fFine * 0.2 * (nFine - 0.5);
`
export function landMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, ...FLAT })
  return patch(m, 'land', { frag: { color_fragment: LAND_NOISE } })
}
// Built-up areas from satellite land cover: a faint glow at night shows where the towns are.
export function urbanMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, ...FLAT })
  return patch(m, 'urban', {
    frag: {
      color_fragment: LAND_NOISE,
      // only from far away: close up the lit windows and street lamps of the 3D town take over
      emissivemap_fragment: 'totalEmissiveRadiance += uNight * smoothstep(6000.0, 40000.0, camD) * vec3(1.0, 0.62, 0.28) * (0.25 + 0.45 * fbm(vWPos.xz * 0.004));',
    },
  })
}
// The sea: one big plane under everything. Deeper blue far from land is faked with noise.
export function seaMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: '#3d8190', roughness: 0.32, metalness: 0.25 })
  return patch(m, 'sea', {
    frag: {
      color_fragment: /* glsl */ `
        float camD = length(vWPos - cameraPosition);
        float n = fbm(vWPos.xz * 0.00004 + 5.0);
        diffuseColor.rgb *= 0.82 + 0.3 * n;
        float fine = 1.0 - smoothstep(800.0, 6000.0, camD);
        diffuseColor.rgb *= 1.0 + fine * 0.12 * (fbm(vWPos.xz * 0.02) - 0.5);
      `,
    },
  })
}

// A hill's surface (terrainGeo in geometry.js): vertex colours for soil, grass and rock,
// broken up with the same noise as the flat land so the two meet without a hard edge.
export function hillMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 })
  return patch(m, 'hill', {
    frag: {
      color_fragment: /* glsl */ `
        float camD = length(vWPos - cameraPosition);
        float nMid = fbm(vWPos.xz * 0.012 + 3.0);
        float nFine = fbm(vWPos.xz * 0.11 + 7.0);
        float fFine = 1.0 - smoothstep(600.0, 2500.0, camD);
        diffuseColor.rgb *= 0.82 + 0.36 * nMid;
        diffuseColor.rgb *= 1.0 + fFine * 0.3 * (nFine - 0.5);
      `,
    },
  })
}

// The hills in the far view (reliefOverview in geometry.js): a flat map layer like the land
// cover, with no depth test, coloured and sun-shaded so the hills read from high up.
export function hillFarMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0, ...FLAT })
  return patch(m, 'hillfar', {
    frag: {
      color_fragment: /* glsl */ `
        float camD = length(vWPos - cameraPosition);
        float nBig = fbm(vWPos.xz * 0.0009 + 3.0);
        diffuseColor.rgb *= 1.0 + 0.22 * (nBig - 0.5) * (1.0 - smoothstep(50000.0, 220000.0, camD));
      `,
    },
  })
}

// Grass in parks
export function grassMaterial() {
  const m = new THREE.MeshStandardMaterial({ roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })
  return patch(m, 'grass', {
    frag: {
      color_fragment: /* glsl */ `
        float g = fbm(vWPos.xz * 0.05);
        diffuseColor.rgb = pow(mix(vec3(0.33, 0.47, 0.22), vec3(0.50, 0.56, 0.30), g), vec3(2.2));
      `,
    },
  })
}

// Asphalt with subtle wear; warm sodium-lamp glow at night.
export function asphaltMaterial(base, offset) {
  // constant depth offset only: a slope factor pulls roads in front of building walls at low angles
  const m = new THREE.MeshStandardMaterial({ color: base, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: 0, polygonOffsetUnits: offset })
  return patch(m, 'asphalt' + offset, {
    frag: {
      color_fragment: /* glsl */ `
        float w = fbm(vWPos.xz * 0.15);
        diffuseColor.rgb *= 0.85 + 0.25 * w;
      `,
      emissivemap_fragment: 'totalEmissiveRadiance += uNight * vec3(0.30, 0.17, 0.05) * (0.6 + 0.4 * fbm(vWPos.xz * 0.05));',
    },
  })
}

// Water with moving ripples
export function waterMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: '#2f6f80', roughness: 0.08, metalness: 0.65, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  m.userData.time = { value: 0 }
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = m.userData.time
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos2;').replace(
      '#include <project_vertex>',
      '#include <project_vertex>\nvWPos2 = (modelMatrix * vec4(transformed,1.0)).xyz;',
    )
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos2;\nuniform float uTime;')
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        vec2 q = vWPos2.xz * 0.08;
        float r1 = sin(q.x * 3.1 + uTime * 0.9) * cos(q.y * 2.7 - uTime * 0.7);
        float r2 = sin(q.x * 7.3 - uTime * 1.3 + q.y * 5.1);
        normal = normalize(normal + vec3(r1 * 0.06 + r2 * 0.03, 0.0, r2 * 0.05) );`,
      )
  }
  m.customProgramCacheKey = () => 'water'
  return m
}

// Lakes, reservoirs and rivers of the district layer: the same water, flat on the ground and
// drawn without a depth test like the other map layers. Ripples fade out with distance.
export function lakeMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: '#3c879c', roughness: 0.14, metalness: 0.3, ...FLAT })
  m.userData.time = { value: 0 }
  m.onBeforeCompile = (s) => {
    s.uniforms.uTime = m.userData.time
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vWPos2;').replace(
      '#include <project_vertex>',
      '#include <project_vertex>\nvWPos2 = (modelMatrix * vec4(transformed,1.0)).xyz;',
    )
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos2;\nuniform float uTime;')
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        vec2 q = vWPos2.xz * 0.08;
        float near = 1.0 - smoothstep(600.0, 3000.0, length(vWPos2 - cameraPosition));
        float r1 = sin(q.x * 3.1 + uTime * 0.9) * cos(q.y * 2.7 - uTime * 0.7);
        float r2 = sin(q.x * 7.3 - uTime * 1.3 + q.y * 5.1);
        normal = normalize(normal + near * vec3(r1 * 0.06 + r2 * 0.03, 0.0, r2 * 0.05));`,
      )
  }
  m.customProgramCacheKey = () => 'lake'
  return m
}

// ---------- map lines: roads, railways and the district border as lines a few pixels wide.
// Each vertex holds a point on the centre line and a sideways direction (aSide); the shader
// moves it sideways by `halfPx` screen pixels, whatever the camera distance. `near` = [a, b]:
// the line fades in between a and b metres per pixel (real-width roads take over when the
// camera is closer). `far` = [a, b]: it fades out again beyond that (minor roads from space).
U.uPix = { value: 0.001 } // metres per pixel at 1 m from the camera; set every frame (Scene.jsx)
export function lineMaterial({ color, halfPx, near = [1.5, 4], far = [0, 0], glow = 1, opacity = 1 }) {
  const m = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      { uColor: { value: new THREE.Color(color) }, uHalfPx: { value: halfPx }, uNear: { value: new THREE.Vector2(...near) }, uFar: { value: new THREE.Vector2(...far) }, uGlow: { value: glow }, uOpacity: { value: opacity } },
    ]),
    vertexShader: /* glsl */ `
      attribute vec2 aSide;
      uniform float uPix;
      uniform float uHalfPx;
      varying float vMpp;
      #include <common>
      #include <fog_pars_vertex>
      void main() {
        vec4 centre = modelViewMatrix * vec4(position, 1.0);
        vMpp = uPix * max(-centre.z, 1.0);
        vec3 p = position + vec3(aSide.x, 0.0, aSide.y) * (uHalfPx * vMpp);
        vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec2 uNear;
      uniform vec2 uFar;
      uniform float uGlow;
      uniform float uOpacity;
      uniform float uNight;
      varying float vMpp;
      #include <common>
      #include <fog_pars_fragment>
      void main() {
        float a = uOpacity * smoothstep(uNear.x, uNear.y, vMpp);
        if (uFar.y > 0.0) a *= 1.0 - smoothstep(uFar.x, uFar.y, vMpp);
        if (a < 0.01) discard;
        gl_FragColor = vec4(uColor * mix(1.0, uGlow, uNight), a);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    fog: true,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: 0,
    polygonOffsetUnits: -40,
  })
  // shared between all line materials: set once per frame
  m.uniforms.uPix = U.uPix
  m.uniforms.uNight = U.uNight
  return m
}

// Vehicles: per-vertex aGlow drives head/tail lights.
export function vehicleMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.35 })
  return patch(m, 'vehicle', {
    vertexHead: 'attribute vec3 aGlow;\nvarying vec3 vGlow;',
    vertexExtra: 'vGlow = aGlow;',
    fragHead: '\nvarying vec3 vGlow;',
    frag: {
      emissivemap_fragment: 'totalEmissiveRadiance += vGlow * (0.25 + uNight * 4.0);',
    },
  })
}
