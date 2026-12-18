// Low-poly Indian railway scene: WAP-7-style loco, LHB coaches, broad-gauge double line with
// concrete sleepers and OHE masts, trees, and stations (platforms, tin-roof shelters, benches,
// a tea stall, sodium lamps, yellow name boards, a foot-over-bridge at the junction).
// Local frame: x east, y north, z up, metres. Everything static is merged or instanced.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Centerline } from "./centerline";
import { coachSide, copingTexture, liveryFor, locoFront, locoSide, nameBoard, platformTexture, sleeperTexture, type Livery } from "./textures";

// ---------- haze for our own objects (MapLibre's fog only covers the terrain) ----------

export const fogUniforms = {
  uFogColor: { value: new THREE.Vector3(0.88, 0.9, 0.89) }, // output (sRGB) colour
  uFogDensity: { value: 1 / 9000 },
  uFogMax: { value: 0.6 },
  uCam: { value: new THREE.Vector3() }, // camera position in three's world frame
};

/** Adds distance haze to a material. `nearCut` hides anything closer than that to the camera (trees in the way). */
function hazed<T extends THREE.Material>(m: T, nearCut = 0): T {
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, fogUniforms);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vHazeW;")
      .replace(
        "#include <project_vertex>",
        `#include <project_vertex>
        vec4 hz = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          hz = instanceMatrix * hz;
        #endif
        vHazeW = (modelMatrix * hz).xyz;`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vHazeW;\nuniform vec3 uFogColor;\nuniform float uFogDensity;\nuniform float uFogMax;\nuniform vec3 uCam;",
      )
      .replace(
        "#include <dithering_fragment>",
        `#include <dithering_fragment>
        float hzDist = distance(vHazeW, uCam);
        ${nearCut > 0 ? `if (hzDist < ${nearCut.toFixed(1)}) discard;` : ""}
        float hzd = hzDist * uFogDensity;
        float hzf = clamp(1.0 - exp(-hzd * hzd), 0.0, uFogMax);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uFogColor, hzf);`,
      );
  };
  m.customProgramCacheKey = () => `hazed${nearCut}`;
  return m;
}

const std = (o: THREE.MeshStandardMaterialParameters, nearCut = 0) => hazed(new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, ...o }), nearCut);

// Shared materials whose brightness follows the time of day.
export const nightMats = {
  windows: [] as THREE.MeshStandardMaterial[], // coach windows, warm
  lamps: [] as THREE.MeshStandardMaterial[], // sodium bulbs
  platform: [] as THREE.MeshStandardMaterial[], // lit concrete under lamps
  glows: [] as THREE.ShaderMaterial[], // additive halos
};

/**
 * A soft halo for lamps and the headlight: a sphere that is bright facing the camera and fades to
 * nothing at its edge, added on top of what's behind it.
 */
export function glowMaterial(color: string, opacity = 0) {
  const c = new THREE.Color(color);
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Vector3(c.r, c.g, c.b) }, uOpacity: { value: opacity } },
    vertexShader: `varying vec3 vN; varying vec3 vV;
      void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = -mv.xyz; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying vec3 vN; varying vec3 vV;
      void main() { float f = pow(max(dot(normalize(vN), normalize(vV)), 0.0), 3.0); gl_FragColor = vec4(uColor * f * uOpacity, 1.0); }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

// ---------- geometry helpers ----------

/** Re-orders an extruded shape (a = lateral, b = up, extrude = length) into x length, y lateral, z up. */
const PERMUTE = new THREE.Matrix4().set(0, 0, 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1);

function box(lx: number, ly: number, lz: number, x = 0, y = 0, z = 0) {
  return new THREE.BoxGeometry(lx, ly, lz).translate(x, y, z);
}

/** Bakes a heading (radians from +x, counter-clockwise) and position into a geometry. */
function place(g: THREE.BufferGeometry, x: number, y: number, z: number, heading: number) {
  return g.applyMatrix4(new THREE.Matrix4().makeRotationZ(heading).setPosition(x, y, z));
}

function merged(parts: THREE.BufferGeometry[]) {
  const ok = parts.map((p) => (p.index ? p.toNonIndexed() : p));
  for (const p of ok) {
    if (!p.attributes.uv) p.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(p.attributes.position.count * 2), 2));
    for (const name of Object.keys(p.attributes)) if (!["position", "normal", "uv"].includes(name)) p.deleteAttribute(name);
  }
  const g = mergeGeometries(ok, false);
  for (const p of parts) p.dispose();
  return g;
}

/** Ground height in metres at a local point. `k` (km along the line) is given for points on the centreline so a cached profile can be used. */
export type Elev = (x: number, y: number, k?: number) => number;

/**
 * Sweeps a cross-section along the centreline. Profile points are [lateral, height]; lateral is
 * metres to the right of the direction of travel. Points go round clockwise when looking along
 * the track (left-bottom, left-top, right-top, right-bottom) so faces point outwards.
 */
export function sweep(cl: Centerline, k0: number, k1: number, stepM: number, profile: [number, number][], elev: Elev, vScale = 1, closed = false) {
  const rows: { x: number; y: number; nx: number; ny: number; z: number; d: number }[] = [];
  const n = Math.max(1, Math.ceil(((k1 - k0) * 1000) / stepM));
  let d = 0;
  let prev: [number, number] | null = null;
  for (let i = 0; i <= n; i++) {
    const k = k0 + ((k1 - k0) * i) / n;
    const f = cl.at(k);
    if (prev) d += Math.hypot(f.x - prev[0], f.y - prev[1]);
    prev = [f.x, f.y];
    rows.push({ x: f.x, y: f.y, nx: f.dy, ny: -f.dx, z: elev(f.x, f.y, k), d });
  }
  const segs = closed ? profile.length : profile.length - 1;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let s = 0; s < segs; s++) {
    const a = profile[s];
    const b = profile[(s + 1) % profile.length];
    const base = pos.length / 3;
    for (const r of rows) {
      for (const [j, p] of [a, b].entries()) {
        pos.push(r.x + r.nx * p[0], r.y + r.ny * p[0], r.z + p[1]);
        uv.push(j, r.d / vScale);
      }
    }
    for (let i = 0; i < rows.length - 1; i++) {
      const A = base + i * 2;
      const B = A + 1;
      const C = A + 2;
      const D = A + 3;
      idx.push(A, B, C, B, D, C);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// ---------- the train ----------

export interface Car {
  obj: THREE.Object3D;
  len: number; // metres, buffer to buffer
}

export interface Train {
  group: THREE.Group;
  cars: Car[];
  beam: THREE.Mesh;
  beamMat: THREE.MeshBasicMaterial;
  headlight: THREE.ShaderMaterial;
}

const COACH_L = 23.5;
const LOCO_L = 20.0;

function roofGeometry(width: number, rise: number, length: number) {
  const s = new THREE.Shape();
  const w = width / 2;
  s.moveTo(-w, 0);
  s.lineTo(-w, 0.12);
  s.quadraticCurveTo(-w * 0.92, rise * 0.95, 0, rise);
  s.quadraticCurveTo(w * 0.92, rise * 0.95, w, 0.12);
  s.lineTo(w, 0);
  s.lineTo(-w, 0);
  return new THREE.ExtrudeGeometry(s, { depth: length, bevelEnabled: false, curveSegments: 5 }).applyMatrix4(PERMUTE).translate(-length / 2, 0, 0);
}

/** Two side planes facing ±y, text reading left to right from each side. */
function sidePlanes(length: number, height: number, halfWidth: number, zMid: number) {
  const left = new THREE.PlaneGeometry(length, height).rotateX(Math.PI / 2).translate(0, -halfWidth, zMid);
  const right = new THREE.PlaneGeometry(length, height).rotateX(Math.PI / 2).rotateZ(Math.PI).translate(0, halfWidth, zMid);
  return [left, right];
}

function runningGear(length: number, bogieAt: number, bogieLen: number) {
  const dark: THREE.BufferGeometry[] = [
    box(length - 2.5, 2.5, 0.55, 0, 0, 0.92), // underframe and tanks
    box(bogieLen, 2.7, 0.62, bogieAt, 0, 0.52),
    box(bogieLen, 2.7, 0.62, -bogieAt, 0, 0.52),
  ];
  // Wheels: broad gauge, 0.92 m diameter, outside the frames so the chase cam sees them.
  const wheel = new THREE.CylinderGeometry(0.46, 0.46, 0.14, 10);
  const axles = bogieLen > 3.5 ? [-1.6, 0, 1.6] : [-1.25, 1.25];
  for (const bx of [bogieAt, -bogieAt])
    for (const ax of axles)
      for (const side of [-0.84, 0.84]) dark.push(wheel.clone().translate(bx + ax, side, 0.46));
  wheel.dispose();
  return merged(dark);
}

export function buildTrain(trainName: string, coaches = 12): Train {
  const l: Livery = liveryFor(trainName);
  nightMats.windows.length = 0; // a fresh train each time the view opens
  const group = new THREE.Group();
  const cars: Car[] = [];

  const darkMat = std({ color: "#202326", roughness: 0.7, metalness: 0.3 });
  const roofMat = std({ color: l.roof, roughness: 0.6, metalness: 0.2 });
  const bodyMat = std({ color: l.body, roughness: 0.55 });

  // ---- loco ----
  const loco = new THREE.Group();
  const front = locoFront();
  const locoSideMat = std({ map: locoSide(l), roughness: 0.5 });
  const locoFrontMat = std({ map: front.map, emissiveMap: front.emissive, emissive: "#ffffff", emissiveIntensity: 1.6, roughness: 0.5 });
  const locoBody = new THREE.Mesh(box(LOCO_L - 0.4, 3.12, 2.9, 0, 0, 2.65), std({ color: "#efe8d8", roughness: 0.55 }));
  loco.add(locoBody);
  for (const g of sidePlanes(LOCO_L - 0.4, 2.9, 1.565, 2.65)) loco.add(new THREE.Mesh(g, locoSideMat));
  const frontPlane = new THREE.PlaneGeometry(3.12, 2.9).rotateX(Math.PI / 2).rotateZ(Math.PI / 2).translate(LOCO_L / 2 - 0.19, 0, 2.65);
  loco.add(new THREE.Mesh(frontPlane, locoFrontMat));
  const backPlane = new THREE.PlaneGeometry(3.12, 2.9).rotateX(Math.PI / 2).rotateZ(-Math.PI / 2).translate(-LOCO_L / 2 + 0.19, 0, 2.65);
  loco.add(new THREE.Mesh(backPlane, std({ map: front.map, roughness: 0.5 }))); // rear end: lamps off
  loco.add(new THREE.Mesh(roofGeometry(3.12, 0.28, LOCO_L - 0.4).translate(0, 0, 4.1), roofMat));
  // Roof gear and a raised pantograph at the rear.
  const panto = merged([
    box(5.5, 1.6, 0.35, -2.5, 0, 4.5),
    box(2.2, 1.2, 0.3, 4.5, 0, 4.45),
    box(1.4, 0.12, 0.12, -6.3, 0, 4.55),
    box(0.08, 1.6, 0.08, -6.3, 0, 5.95),
    box(0.9, 0.08, 0.08, -6.3, 0.0, 5.95),
  ]);
  const pantoArms = merged([
    new THREE.BoxGeometry(2.0, 0.07, 0.07).rotateY(-0.65).translate(-6.0, 0.4, 5.0),
    new THREE.BoxGeometry(2.0, 0.07, 0.07).rotateY(0.65).translate(-6.6, 0.4, 5.0),
    new THREE.BoxGeometry(2.0, 0.07, 0.07).rotateY(-0.65).translate(-6.0, -0.4, 5.0),
    new THREE.BoxGeometry(2.0, 0.07, 0.07).rotateY(0.65).translate(-6.6, -0.4, 5.0),
  ]);
  loco.add(new THREE.Mesh(panto, darkMat), new THREE.Mesh(pantoArms, darkMat));
  loco.add(new THREE.Mesh(runningGear(LOCO_L, 6.6, 4.4), darkMat));
  // Buffers and a cowcatcher at the front.
  loco.add(new THREE.Mesh(merged([box(0.5, 0.35, 0.35, LOCO_L / 2 + 0.1, -0.9, 1.15), box(0.5, 0.35, 0.35, LOCO_L / 2 + 0.1, 0.9, 1.15), box(0.3, 2.9, 0.5, LOCO_L / 2, 0, 0.55)]), darkMat));
  // Headlight glow and beam.
  const headlight = glowMaterial("#fff2c8", 1);
  const glow = new THREE.Mesh(new THREE.SphereGeometry(1.3, 16, 10).translate(LOCO_L / 2 + 0.3, 0, 3.95), headlight);
  loco.add(glow);
  // Light beam: an open cone that fades out along its length (additive, so black adds nothing).
  const beamMat = new THREE.MeshBasicMaterial({ color: "#fff3cf", vertexColors: true, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  const beamGeo = new THREE.ConeGeometry(7, 110, 24, 8, true).rotateZ(Math.PI / 2).translate(LOCO_L / 2 + 55, 0, 3.4);
  {
    const p = beamGeo.attributes.position;
    const col = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const t = Math.max(0, Math.min(1, (p.getX(i) - LOCO_L / 2) / 110));
      const v = Math.pow(1 - t, 2.2);
      col.set([v, v, v], i * 3);
    }
    beamGeo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  }
  const beam = new THREE.Mesh(beamGeo, beamMat);
  loco.add(beam);
  group.add(loco);
  cars.push({ obj: loco, len: LOCO_L + 0.6 });

  // ---- coaches ----
  const side = coachSide(l);
  const sideMat = std({ map: side.map, emissiveMap: side.emissive, emissive: "#ffffff", emissiveIntensity: 0, roughness: 0.5 });
  nightMats.windows.push(sideMat);
  const coachBody = box(COACH_L, 3.2, 2.45, 0, 0, 2.375);
  const coachRoof = roofGeometry(3.2, 0.62, COACH_L).translate(0, 0, 3.6);
  const coachSides = sidePlanes(COACH_L, 2.45, 1.605, 2.375);
  const sidesGeo = merged(coachSides);
  const gear = runningGear(COACH_L, 8.4, 3.0);
  const gangway = merged([box(0.7, 2.3, 2.7, COACH_L / 2 + 0.25, 0, 2.5), box(0.7, 2.3, 2.7, -COACH_L / 2 - 0.25, 0, 2.5)]);
  for (let i = 0; i < coaches; i++) {
    const c = new THREE.Group();
    c.add(new THREE.Mesh(coachBody, bodyMat), new THREE.Mesh(coachRoof, roofMat), new THREE.Mesh(sidesGeo, sideMat), new THREE.Mesh(gear, darkMat), new THREE.Mesh(gangway, darkMat));
    group.add(c);
    cars.push({ obj: c, len: COACH_L + 0.9 });
  }
  return { group, cars, beam, beamMat, headlight };
}

// ---------- track, masts and trees around a stretch of line ----------

export const TRACK_OFFSET = 2.65; // half the distance between the two lines of a double track
const RAIL_TOP = 0.76; // above ground: ballast 0.57 + rail 0.19
export const railTop = RAIL_TOP;
const GAUGE_HALF = 0.838; // broad gauge 1.676 m

const trackMats = {
  ballast: std({ color: "#77736b", roughness: 1 }),
  sleepers: std({ map: sleeperTexture(), roughness: 0.95 }),
  rail: std({ color: "#8b9096", roughness: 0.35, metalness: 0.7 }),
  wire: std({ color: "#3a3d40", roughness: 0.6, metalness: 0.5 }),
  mast: std({ color: "#8c9296", roughness: 0.6, metalness: 0.4 }),
  trunk: std({ color: "#5a4632", roughness: 1 }, 26),
  canopy: std({ color: "#ffffff", roughness: 1, flatShading: true }, 26),
};

/** Track (both lines), OHE masts and wires, and trees between km k0 and k1. */
export function buildLine(cl: Centerline, k0: number, k1: number, elev: Elev, avoid: { k: number; half: number }[], seed: number) {
  const g = new THREE.Group();
  const step = 12;
  // Ballast on a low embankment whose foot goes into the ground, so terrain detail can't poke through.
  g.add(new THREE.Mesh(sweep(cl, k0, k1, step, [[-12.5, -3.5], [-5.3, 0.57], [5.3, 0.57], [12.5, -3.5]], elev, 1), trackMats.ballast));
  for (const c of [-TRACK_OFFSET, TRACK_OFFSET]) {
    g.add(new THREE.Mesh(sweep(cl, k0, k1, step, [[c - 1.4, 0.575], [c + 1.4, 0.575]], elev, 0.6), trackMats.sleepers));
    const rails: THREE.BufferGeometry[] = [];
    for (const r of [c - GAUGE_HALF, c + GAUGE_HALF])
      rails.push(sweep(cl, k0, k1, step, [[r - 0.04, 0.57], [r - 0.035, RAIL_TOP], [r + 0.035, RAIL_TOP], [r + 0.04, 0.57]], elev, 1));
    // Contact wire 5.6 m above the rails.
    rails.push(sweep(cl, k0, k1, step * 2, [[c - 0.03, RAIL_TOP + 5.55], [c - 0.03, RAIL_TOP + 5.62], [c + 0.03, RAIL_TOP + 5.62], [c + 0.03, RAIL_TOP + 5.55]], elev, 1, true));
    const m = new THREE.Mesh(merged(rails), trackMats.rail);
    g.add(m);
  }

  // OHE masts every 55 m on both sides, with a cantilever arm over each line.
  const lenM = (k1 - k0) * 1000;
  const nMast = Math.max(0, Math.floor(lenM / 55));
  const pole = new THREE.BoxGeometry(0.32, 0.32, 8.6).translate(0, 0, 4.3);
  const arm = new THREE.BoxGeometry(0.12, 3.6, 0.14).translate(0, 1.8, 7.3);
  const poles = new THREE.InstancedMesh(pole, trackMats.mast, nMast * 2);
  const arms = new THREE.InstancedMesh(arm, trackMats.mast, nMast * 2);
  const mtx = new THREE.Matrix4();
  let pi = 0;
  for (let i = 0; i < nMast; i++) {
    const k = k0 + (i * 55) / 1000;
    const f = cl.at(k);
    const h = Math.atan2(f.dy, f.dx);
    const z = elev(f.x, f.y, k);
    for (const s of [-1, 1]) {
      const lat = s * (TRACK_OFFSET + 3.3);
      const x = f.x + f.dy * lat;
      const y = f.y - f.dx * lat;
      // Arm points from the mast towards the track it serves (local +y is the left of travel).
      mtx.makeRotationZ(h + (s < 0 ? Math.PI : 0)).setPosition(x, y, z);
      poles.setMatrixAt(pi, mtx);
      arms.setMatrixAt(pi, mtx);
      pi++;
    }
  }
  poles.count = arms.count = pi;
  g.add(poles, arms);

  // Trees: neem/peepal-ish low-poly canopies, thicker away from the line, none on platforms.
  const rand = mulberry(seed);
  const trees: THREE.Matrix4[] = [];
  const colors: THREE.Color[] = [];
  const greens = ["#3f6a32", "#4b7a36", "#35592b", "#5a7f3a", "#2f5229", "#6b8a3e"];
  for (let d = 0; d < lenM; d += 9) {
    const k = k0 + d / 1000;
    for (let t = 0; t < 2; t++) {
      if (rand() > 0.62) continue;
      const side = rand() < 0.5 ? -1 : 1;
      const lat = side * (24 + Math.pow(rand(), 1.4) * 190);
      const kk = k + (rand() - 0.5) * 0.008;
      if (avoid.some((a) => Math.abs(kk - a.k) < a.half && Math.abs(lat) < 45)) continue;
      const f = cl.at(kk);
      const x = f.x + f.dy * lat;
      const y = f.y - f.dx * lat;
      const s = 2.4 + rand() * 2.6;
      trees.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, elev(x, y)), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), rand() * 6.28), new THREE.Vector3(s, s, s * (0.8 + rand() * 0.4))));
      colors.push(new THREE.Color(greens[Math.floor(rand() * greens.length)]));
    }
  }
  const canopyGeo = new THREE.IcosahedronGeometry(1, 0).scale(1, 1, 0.8).translate(0, 0, 1.75);
  const trunkGeo = new THREE.CylinderGeometry(0.09, 0.13, 1.2, 5).rotateX(Math.PI / 2).translate(0, 0, 0.6);
  const canopies = new THREE.InstancedMesh(canopyGeo, trackMats.canopy, trees.length);
  const trunks = new THREE.InstancedMesh(trunkGeo, trackMats.trunk, trees.length);
  trees.forEach((m, i) => {
    canopies.setMatrixAt(i, m);
    trunks.setMatrixAt(i, m);
    canopies.setColorAt(i, colors[i]);
  });
  g.add(canopies, trunks);
  return g;
}

function mulberry(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- stations ----------

const stationMats = {
  platform: (() => {
    const m = std({ map: platformTexture(), roughness: 0.9, emissive: "#ffb347", emissiveIntensity: 0 });
    nightMats.platform.push(m);
    return m;
  })(),
  edge: std({ color: "#e8bb10", roughness: 0.8 }),
  coping: std({ map: copingTexture(), roughness: 0.8 }),
  steel: std({ color: "#4a5257", roughness: 0.6, metalness: 0.4 }),
  roofGreen: std({ color: "#3c6b4f", roughness: 0.7, metalness: 0.2 }),
  roofBlue: std({ color: "#2f5b78", roughness: 0.7, metalness: 0.2 }),
  roofRed: std({ color: "#7c3626", roughness: 0.7, metalness: 0.2 }),
  bench: std({ color: "#5c6a72", roughness: 0.7 }),
  stall: std({ color: "#b8452c", roughness: 0.8 }),
  stallTop: std({ color: "#e9dcc0", roughness: 0.8 }),
  bridge: std({ color: "#6d777d", roughness: 0.7, metalness: 0.2 }),
  bulb: (() => {
    const m = std({ color: "#3b3326", emissive: "#ffb347", emissiveIntensity: 0 });
    nightMats.lamps.push(m);
    return m;
  })(),
  glow: (() => {
    const m = glowMaterial("#ffa53d");
    nightMats.glows.push(m);
    return m;
  })(),
};

const boardCache = new Map<string, THREE.MeshStandardMaterial>();
function boardMat(name: string) {
  let m = boardCache.get(name);
  if (!m) {
    m = std({ map: nameBoard(name), roughness: 0.6, emissive: "#ffffff", emissiveIntensity: 0 });
    m.emissiveMap = m.map;
    nightMats.platform.push(m); // boards are lit at night too
    boardCache.set(name, m);
  }
  return m;
}

export interface StationSpec {
  name: string;
  km: number;
  junction: boolean;
}

const PLAT_IN = TRACK_OFFSET + 1.7; // platform edge from the line's centre
const PLAT_W = 9;
const PLAT_TOP = RAIL_TOP + 0.76; // high-level platform

/** Builds one station along the centreline. Returns a group of merged meshes. */
export function buildStation(cl: Centerline, st: StationSpec, elev: Elev): THREE.Group {
  const g = new THREE.Group();
  const half = st.junction ? 0.22 : 0.15; // platform length 440 m / 300 m
  const k0 = st.km - half;
  const k1 = st.km + half;
  const sides = st.junction ? [-1, 1] : [-1];
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const add = (m: THREE.Material, geo: THREE.BufferGeometry) => {
    const list = byMat.get(m) ?? [];
    list.push(geo);
    byMat.set(m, list);
  };
  const roofMat = st.junction ? stationMats.roofRed : (st.name.length % 2 ? stationMats.roofGreen : stationMats.roofBlue);

  for (const s of sides) {
    const inner = s * PLAT_IN;
    const outer = s * (PLAT_IN + PLAT_W);
    const lo = Math.min(inner, outer);
    const hi = Math.max(inner, outer);
    add(stationMats.platform, sweep(cl, k0, k1, 10, [[lo, -3], [lo, PLAT_TOP], [hi, PLAT_TOP], [hi, -3]], elev, 4, true));
    // Yellow safety line on top, striped coping on the face towards the track.
    const e0 = inner + s * 0.35;
    const e1 = inner + s * 0.8;
    add(stationMats.edge, sweep(cl, k0, k1, 10, [[Math.min(e0, e1), PLAT_TOP + 0.012], [Math.max(e0, e1), PLAT_TOP + 0.012]], elev, 1));
    const face = inner - s * 0.03;
    add(stationMats.coping, sweep(cl, k0, k1, 10, s > 0 ? [[face, RAIL_TOP - 0.1], [face, PLAT_TOP]] : [[face, PLAT_TOP], [face, RAIL_TOP - 0.1]], elev, 1));

    // Sloped tin roof over the middle on steel posts.
    const r0 = inner + s * 1.6;
    const r1 = outer - s * 1.2;
    const roofK0 = st.km - (st.junction ? 0.09 : 0.055);
    const roofK1 = st.km + (st.junction ? 0.09 : 0.055);
    const hiEdge = PLAT_TOP + 4.9;
    const loEdge = PLAT_TOP + 4.3;
    const rl = Math.min(r0, r1);
    const rh = Math.max(r0, r1);
    const zl = s > 0 ? hiEdge : loEdge; // slopes down away from the track
    const zh = s > 0 ? loEdge : hiEdge;
    add(roofMat, sweep(cl, roofK0, roofK1, 8, [[rl, zl - 0.12], [rl, zl], [rh, zh], [rh, zh - 0.12]], elev, 1, true));

    const mid = (inner + outer) / 2;
    for (let d = roofK0; d <= roofK1 + 1e-6; d += 0.01) {
      const f = cl.at(d);
      const h = Math.atan2(f.dy, f.dx);
      const z = elev(f.x, f.y, d);
      const px = f.x + f.dy * mid;
      const py = f.y - f.dx * mid;
      add(stationMats.steel, place(box(0.22, 0.22, 4.6, 0, 0, PLAT_TOP + 2.3), px, py, z, h));
      // Bench between posts, facing the track.
      add(stationMats.bench, place(merged([box(2.2, 0.5, 0.08, 0, 0, PLAT_TOP + 0.45), box(2.2, 0.08, 0.5, 0, -0.25 * s, PLAT_TOP + 0.7), box(0.08, 0.45, 0.45, -1, 0, PLAT_TOP + 0.22), box(0.08, 0.45, 0.45, 1, 0, PLAT_TOP + 0.22)]), f.x + f.dy * (mid - s * 2.2) + f.dx * 4.5, f.y - f.dx * (mid - s * 2.2) + f.dy * 4.5, z, h));
    }

    // Tea stall near the shelter's end.
    {
      const f = cl.at(roofK1 + 0.018);
      const h = Math.atan2(f.dy, f.dx);
      const z = elev(f.x, f.y, roofK1 + 0.018);
      const px = f.x + f.dy * (mid + s * 1.5);
      const py = f.y - f.dx * (mid + s * 1.5);
      add(stationMats.stall, place(box(3.4, 2.2, 2.3, 0, 0, PLAT_TOP + 1.15), px, py, z, h));
      add(stationMats.stallTop, place(box(3.8, 2.6, 0.25, 0, 0, PLAT_TOP + 2.45), px, py, z, h));
    }

    // Sodium lamps every 25 m, on the track side of the platform.
    const lampLat = inner + s * 1.3;
    for (let d = k0 + 0.012; d <= k1 - 0.012; d += 0.025) {
      const f = cl.at(d);
      const h = Math.atan2(f.dy, f.dx);
      const z = elev(f.x, f.y, d);
      const px = f.x + f.dy * lampLat;
      const py = f.y - f.dx * lampLat;
      add(stationMats.steel, place(merged([new THREE.CylinderGeometry(0.07, 0.1, 6, 6).rotateX(Math.PI / 2).translate(0, 0, PLAT_TOP + 3), box(0.12, 1.1, 0.1, 0, s * 0.5, PLAT_TOP + 6)]), px, py, z, h));
      add(stationMats.bulb, place(box(0.5, 0.35, 0.18, 0, s * 1.0, PLAT_TOP + 5.88), px, py, z, h));
      add(stationMats.glow, place(new THREE.SphereGeometry(2.6, 14, 8), px - f.dy * s, py + f.dx * s, z + PLAT_TOP + 5.7, h));
    }

    // Name boards: both platform ends and the middle, facing the track (readable from both sides).
    const board = boardMat(st.name);
    const boardLat = inner + s * 3.2;
    // Near both platform ends and just past the shelter, where the roof doesn't hide them.
    for (const d of [k0 + 0.03, roofK1 + 0.03, k1 - 0.03]) {
      const f = cl.at(d);
      const h = Math.atan2(f.dy, f.dx);
      const z = elev(f.x, f.y, d);
      const px = f.x + f.dy * boardLat;
      const py = f.y - f.dx * boardLat;
      add(stationMats.steel, place(merged([box(0.1, 0.08, 3.6, -2.5, 0, PLAT_TOP + 1.8), box(0.1, 0.08, 3.6, 2.5, 0, PLAT_TOP + 1.8), box(5.6, 0.1, 1.9, 0, 0, PLAT_TOP + 3.25)]), px, py, z, h));
      // Face towards the track and face away, each reading left to right.
      const towards = new THREE.PlaneGeometry(5.4, 1.7).rotateX(Math.PI / 2).translate(0, -0.06, PLAT_TOP + 3.25);
      const away = new THREE.PlaneGeometry(5.4, 1.7).rotateX(Math.PI / 2).rotateZ(Math.PI).translate(0, 0.06, PLAT_TOP + 3.25);
      add(board, place(towards, px, py, z, h));
      add(board, place(away, px, py, z, h));
    }
  }

  // Foot-over-bridge across both lines at the junction.
  if (st.junction) {
    const f = cl.at(st.km + 0.07);
    const h = Math.atan2(f.dy, f.dx);
    const z = elev(f.x, f.y, st.km + 0.07);
    const span = 2 * (PLAT_IN + PLAT_W) - 2;
    const deckZ = RAIL_TOP + 7.2;
    const parts = [
      box(3.6, span, 0.45, 0, 0, deckZ), // deck
      box(3.6, span, 0.12, 0, 0, deckZ + 3.0), // roof
      box(0.1, span, 1.2, -1.75, 0, deckZ + 0.8), // side walls
      box(0.1, span, 1.2, 1.75, 0, deckZ + 0.8),
    ];
    for (const s of [-1, 1]) {
      const lat = s * (PLAT_IN + PLAT_W / 2 + 1.5);
      parts.push(box(0.3, 0.3, deckZ + 3, -1.7, lat, (deckZ + 3) / 2), box(0.3, 0.3, deckZ + 3, 1.7, lat, (deckZ + 3) / 2));
      // Stairs down along the platform.
      const stair = new THREE.BoxGeometry(14, 2.6, 0.35).rotateY(-Math.atan2(deckZ - PLAT_TOP, 13)).translate(-8.2, lat, (deckZ + PLAT_TOP) / 2);
      parts.push(stair);
    }
    add(stationMats.bridge, place(merged(parts), f.x, f.y, z, h));
  }

  for (const [m, list] of byMat) {
    const mesh = new THREE.Mesh(merged(list), m);
    if (m === stationMats.glow) mesh.renderOrder = 5;
    g.add(mesh);
  }
  return g;
}

/** Frees the train's own materials and textures (each view builds a new train). */
export function disposeTrain(t: Train) {
  const seen = new Set<THREE.Material>();
  t.group.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | undefined;
    if (!m || seen.has(m)) return;
    seen.add(m);
    for (const v of Object.values(m)) if (v instanceof THREE.Texture) v.dispose();
    m.dispose();
  });
  disposeGroup(t.group);
}

/** Frees GPU memory for a group built by buildLine/buildStation (materials are shared and kept). */
export function disposeGroup(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.geometry) m.geometry.dispose();
    if ((o as THREE.InstancedMesh).isInstancedMesh) (o as THREE.InstancedMesh).dispose();
  });
}
