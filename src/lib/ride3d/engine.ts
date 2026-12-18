// The 3D ride: MapLibre with satellite imagery and 3D terrain, plus a three.js layer in the
// same WebGL context for the train, track, masts, trees and stations.
import maplibregl, { type CustomLayerInterface, type Map as MlMap } from "maplibre-gl";
import * as THREE from "three";
import { Centerline, LocalFrame, type PathPt } from "./centerline";
import { atmosphere, type Atmos, type FogChoice, type TimeChoice } from "./atmosphere";
import { buildLine, buildStation, buildTrain, disposeGroup, disposeTrain, fogUniforms, nightMats, railTop, TRACK_OFFSET, type Elev, type Train } from "./models";

export type CamMode = "chase" | "side" | "aerial" | "junction";

export interface RideOptions {
  container: HTMLElement;
  styleUrl: string;
  path: PathPt[];
  stations: { name: string; km: number }[];
  junctionKm: number;
  junctionName: string;
  trainName: string;
  reduceMotion: boolean;
  onError: (msg: string) => void;
  onReady: () => void;
}

export interface TrainFix {
  km: number; // head position, km along the route
  at: number; // trip clock (ms) the position refers to
  kmh: number; // speed used to move it forward until the next fix
  arrived: boolean;
}

const EXAGGERATION = 1.15;
const TERRAIN_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const BEHIND_KM = 3; // track built behind the train
const AHEAD_KM = 5; // and ahead of it
const REBUILD_KM = 1.2;
const SHELLS = 20;
const LIFT = 0.9; // the line runs on a low embankment, clear of small terrain bumps

type V3 = [number, number, number];

interface Range {
  k0: number;
  k1: number;
  step: number; // km
  vals: number[]; // smoothed and lifted, what the line is built on
  raw: number[]; // as sampled, to spot when the terrain under us changes
}

export class RideEngine {
  private map: MlMap;
  private opts: RideOptions;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene = new THREE.Scene();
  private camera = new THREE.Camera();
  // three's world is our local frame: x east, y north, z up, metres. The flip to mercator's
  // y-south lives in the projection matrix (as in MapLibre's three.js example), so three's
  // face culling stays right.
  private root = new THREE.Group();
  private sun = new THREE.DirectionalLight("#ffffff", 1);
  private hemi = new THREE.HemisphereLight("#dfe7ee", "#5b5a4c", 1);
  // Ground fog. MapLibre's own fog starts at sea level under the map centre, which from a low
  // camera is kilometres away, so we draw nested see-through shells around the camera instead.
  // They depth-test against the terrain, so ground further away gets more layers of fog.
  private fogScene = new THREE.Scene();
  private shells: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>[] = [];
  private train: Train;
  private world: THREE.Group | null = null; // track, trees, stations for the current window

  private frame: LocalFrame;
  private cl: Centerline;
  private ranges: Range[] = [];
  private builtAt = NaN; // km the current world was built around
  private lastProbe = 0;

  private fix: TrainFix | null = null;
  private clock = { base: Date.now(), recvd: performance.now(), speed: 1 };
  private shownKm = NaN;
  private camLocal: V3 = [0, 0, 0];

  private mode: CamMode = "chase";
  private prevMode: CamMode = "chase";
  private modeT = 1;
  private yaw = 0; // user orbit, radians
  private tilt = 0; // user tilt change, radians
  private zoom = 0; // user zoom, log2 steps

  private timeChoice: TimeChoice = "live";
  private fogChoice: FogChoice = "live";
  private liveVisM: number | null = null;
  private atmos: Atmos | null = null;
  private atmosKey = "";

  private raf = 0;
  private last = performance.now();
  private dead = false;
  private ready = false;
  private loadTimer = 0;
  private cleanup: (() => void)[] = [];

  constructor(opts: RideOptions) {
    this.opts = opts;
    const first = opts.path[0];
    this.frame = new LocalFrame(first[1], first[2]);
    this.cl = new Centerline(opts.path, this.frame);
    this.train = buildTrain(opts.trainName);
    this.root.add(this.train.group);
    this.scene.add(this.root, this.sun, this.sun.target, this.hemi);
    const shellGeo = new THREE.SphereGeometry(1, 40, 20);
    for (let i = 0; i < SHELLS; i++) {
      const m = new THREE.Mesh(shellGeo, new THREE.MeshBasicMaterial({ transparent: true, side: THREE.BackSide, depthWrite: false }));
      this.shells.push(m);
      this.fogScene.add(m);
    }
    this.hemi.position.set(0, 0, 1);
    this.camera.matrixAutoUpdate = false;

    const start = this.cl.at(Math.min(opts.junctionKm, this.cl.endKm));
    const ll = this.frame.toLngLat(start.x, start.y);
    this.map = new maplibregl.Map({
      container: opts.container,
      style: opts.styleUrl,
      center: ll,
      zoom: 15.5,
      pitch: 70,
      maxPitch: 85,
      interactive: false,
      attributionControl: { compact: true, customAttribution: "Terrain: Mapzen, AWS Open Data" },
      canvasContextAttributes: { antialias: true },
    });
    this.map.setCenterClampedToGround(false);
    this.loadTimer = window.setTimeout(() => {
      if (!this.ready && !this.dead) opts.onError("The map took too long to load.");
    }, 25_000);
    this.map.on("error", (e) => {
      if (!this.dead && !this.ready && !this.map.isStyleLoaded() && /style|descriptor|40[13]/i.test(String(e?.error?.message ?? ""))) opts.onError("The satellite map could not load.");
    });
    // map.remove() drops the context on purpose; only a loss while open is an error.
    this.map.getCanvas().addEventListener("webglcontextlost", () => !this.dead && opts.onError("The 3D view lost its graphics context."));
    this.map.on("load", () => this.onLoad());
    this.bindControls();
  }

  // ---------- public ----------

  setTrain(f: TrainFix) {
    this.fix = f;
  }

  setClock(ms: number, speed: number) {
    this.clock = { base: ms, recvd: performance.now(), speed: Math.max(1, speed) };
  }

  setMode(m: CamMode) {
    if (m === this.mode) return;
    this.prevMode = this.mode;
    this.mode = m;
    this.modeT = this.opts.reduceMotion ? 1 : 0;
    this.yaw = 0;
    this.tilt = 0;
    this.zoom = 0;
  }

  setWeather(liveVisM: number | null, time: TimeChoice, fog: FogChoice) {
    this.liveVisM = liveVisM;
    this.timeChoice = time;
    this.fogChoice = fog;
  }

  /** Current sky state, for the HUD. */
  get state() {
    return this.atmos;
  }

  /** Trip clock as the view sees it (ms). */
  simNow() {
    const dt = performance.now() - this.clock.recvd;
    return this.clock.base + Math.min(dt, 1500) * this.clock.speed;
  }

  destroy() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    window.clearTimeout(this.loadTimer);
    for (const c of this.cleanup) c();
    this.shells[0]?.geometry.dispose();
    for (const m of this.shells) m.material.dispose();
    if (this.world) disposeGroup(this.world);
    disposeTrain(this.train);
    this.renderer?.dispose();
    this.map.remove();
  }

  // ---------- setup ----------

  private onLoad() {
    if (this.dead) return;
    const map = this.map;
    map.addSource("dem", { type: "raster-dem", tiles: [TERRAIN_URL], encoding: "terrarium", tileSize: 256, maxzoom: 14 });
    map.setTerrain({ source: "dem", exaggeration: EXAGGERATION });
    // Labels lie flat on the ground and read badly from a low camera; keep place names only.
    for (const l of map.getStyle().layers) {
      if (l.type === "symbol" && !/place|settlement|city|town|country|state/i.test(l.id)) map.setLayoutProperty(l.id, "visibility", "none");
    }
    const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
    map.addLayer(this.layer(), firstSymbol);
    this.ready = true;
    window.clearTimeout(this.loadTimer);
    this.opts.onReady();
    // Start with the credits folded into the (i) button; the map can't be dragged to fold them.
    this.opts.container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    const loop = () => {
      if (this.dead) return;
      this.step();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private layer(): CustomLayerInterface {
    return {
      id: "ride3d",
      type: "custom",
      renderingMode: "3d",
      onAdd: (_map, gl) => {
        this.renderer = new THREE.WebGLRenderer({ canvas: this.map.getCanvas(), context: gl, antialias: true });
        this.renderer.autoClear = false;
      },
      render: (_gl, args) => {
        if (!this.renderer || this.dead) return;
        const o = this.frame.origin;
        const s = this.frame.scale;
        const c = this.camLocal;
        fogUniforms.uCam.value.set(c[0], c[1], c[2]);
        // View space centred on the camera keeps the lighting maths right.
        this.camera.matrixWorld.makeTranslation(c[0], c[1], c[2]);
        this.camera.matrixWorldInverse.makeTranslation(-c[0], -c[1], -c[2]);
        const main = new THREE.Matrix4().fromArray(args.defaultProjectionData.mainMatrix as unknown as number[]);
        const local = new THREE.Matrix4().makeTranslation(o.x, o.y, o.z).scale(new THREE.Vector3(s, -s, s)).multiply(new THREE.Matrix4().makeTranslation(c[0], c[1], c[2]));
        this.camera.projectionMatrix = main.multiply(local);
        this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
        this.renderer.resetState();
        for (const m of this.shells) m.position.set(c[0], c[1], c[2]);
        this.renderer.render(this.fogScene, this.camera); // fog over terrain and sky first
        this.renderer.render(this.scene, this.camera); // then our objects, which carry their own haze
      },
    };
  }

  private bindControls() {
    const el = this.opts.container;
    let drag: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      if ((e.target as HTMLElement).closest("button, a, [role=group]")) return;
      drag = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      this.yaw -= (e.clientX - drag.x) * 0.006;
      this.tilt = Math.max(-0.5, Math.min(0.9, this.tilt + (e.clientY - drag.y) * 0.004));
      drag = { x: e.clientX, y: e.clientY };
    };
    const up = () => (drag = null);
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      this.zoom = Math.max(-1.5, Math.min(2.5, this.zoom - e.deltaY * 0.0015));
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", wheel, { passive: false });
    this.cleanup.push(() => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("wheel", wheel);
    });
  }

  // ---------- each frame ----------

  private step() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const sim = this.simNow();

    // Where the train should be now, and a smooth glide towards it.
    const end = Math.min(this.cl.endKm, this.opts.junctionKm + 0.15);
    let target = this.opts.junctionKm;
    if (this.fix) {
      target = this.fix.arrived ? this.opts.junctionKm + 0.15 : this.fix.km + (this.fix.kmh * Math.min(Math.max(0, sim - this.fix.at), 75_000 * this.clock.speed)) / 3_600_000;
    }
    target = Math.max(this.cl.startKm, Math.min(end, target));
    if (!Number.isFinite(this.shownKm) || Math.abs(target - this.shownKm) > 4) this.shownKm = target;
    else this.shownKm += (target - this.shownKm) * (1 - Math.exp(-dt / 0.8));

    if (!Number.isFinite(this.builtAt) || Math.abs(this.shownKm - this.builtAt) > REBUILD_KM) this.rebuild();
    else if (now - this.lastProbe > 1500) this.probe(now);

    this.placeTrain();
    this.applyAtmosphere(sim);
    this.moveCamera(dt);
    this.map.triggerRepaint();
  }

  /** Ground height: a cached profile along the line (so track and train agree), live lookups elsewhere. */
  private elev: Elev = (x, y, k) => {
    if (k != null) {
      for (const r of this.ranges) {
        if (k >= r.k0 && k <= r.k1) {
          const t = (k - r.k0) / r.step;
          const i = Math.min(r.vals.length - 2, Math.floor(t));
          const f = t - i;
          return r.vals[i] * (1 - f) + r.vals[i + 1] * f;
        }
      }
    }
    return this.live(x, y);
  };

  private live(x: number, y: number) {
    return this.map.queryTerrainElevation(this.frame.toLngLat(x, y)) ?? 0;
  }

  /** Ground under the line: the highest of the centre and both sides, so platforms sit on top of bumps. */
  private groundAt(k: number) {
    const f = this.cl.at(k);
    let h = -Infinity;
    for (const lat of [-18, -9, 0, 9, 18]) h = Math.max(h, this.live(f.x + f.dy * lat, f.y - f.dx * lat));
    return h;
  }

  private sampleRanges() {
    const J = this.opts.junctionKm;
    const lo = this.cl.startKm - 0.4;
    const hi = Math.min(this.cl.endKm + 0.6, J + 0.6);
    const want: [number, number][] = [
      [Math.max(lo, this.shownKm - BEHIND_KM), Math.min(hi, this.shownKm + AHEAD_KM)],
      [Math.max(lo, J - 0.7), hi],
    ];
    want.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const w of want) {
      if (w[1] <= w[0]) continue;
      const last = merged[merged.length - 1];
      if (last && w[0] <= last[1] + 0.3) last[1] = Math.max(last[1], w[1]);
      else merged.push([...w]);
    }
    const step = 0.02;
    this.ranges = merged.map(([k0, k1]) => {
      const n = Math.max(2, Math.ceil((k1 - k0) / step) + 1);
      const raw: number[] = [];
      for (let i = 0; i < n; i++) raw.push(this.groundAt(k0 + i * step));
      // The drawn terrain mesh can sit a few metres off the sampled heights in bumpy (urban) data,
      // so take the local maximum first, then smooth so the rails don't kink.
      const top = raw.map((_, i) => Math.max(...raw.slice(Math.max(0, i - 3), i + 4)));
      const sm = top.map((_, i) => {
        let a = 0;
        let w = 0;
        for (let j = -5; j <= 5; j++) {
          const v = top[i + j];
          if (v == null) continue;
          const ww = 6 - Math.abs(j);
          a += v * ww;
          w += ww;
        }
        return a / w + LIFT;
      });
      return { k0, k1: k0 + (n - 1) * step, step, vals: sm, raw };
    });
  }

  private rebuild() {
    // A fresh local frame near the train keeps float precision good on long routes.
    const [hx, hy] = this.cl.pos(this.shownKm);
    const ll = this.frame.toLngLat(hx, hy);
    this.frame = new LocalFrame(ll[0], ll[1]);
    this.cl = new Centerline(this.opts.path, this.frame);
    this.builtAt = this.shownKm;
    this.sampleRanges();
    this.lastProbe = performance.now();
    this.buildWorld();
  }

  private buildWorld() {
    if (this.world) {
      this.root.remove(this.world);
      disposeGroup(this.world);
    }
    const w = new THREE.Group();
    const J = this.opts.junctionKm;
    const stations = this.opts.stations.filter((s) => s.km <= J + 0.01);
    const avoid = stations.map((s) => ({ k: s.km, half: 0.26 }));
    this.ranges.forEach((r, i) => {
      w.add(buildLine(this.cl, r.k0, r.k1, this.elev, avoid, 1000 + Math.round(r.k0 * 10) + i));
      for (const s of stations) {
        const junction = Math.abs(s.km - J) < 0.01;
        const half = junction ? 0.22 : 0.15;
        if (s.km - half >= r.k0 && s.km + half <= r.k1) w.add(buildStation(this.cl, { name: s.name, km: s.km, junction }, this.elev));
      }
    });
    this.world = w;
    this.root.add(w);
  }

  /** Terrain tiles arrive late or change detail; re-sample and rebuild if the ground moved. */
  private probe(now: number) {
    this.lastProbe = now;
    let worst = 0;
    for (const r of this.ranges) {
      for (const t of [0.15, 0.5, 0.85]) {
        const i = Math.round((r.raw.length - 1) * t);
        worst = Math.max(worst, Math.abs(this.groundAt(r.k0 + i * r.step) - r.raw[i]));
      }
    }
    if (worst > 0.8) {
      this.sampleRanges();
      this.buildWorld();
    }
  }

  private trackPoint(k: number, lateral: number, up: number): V3 {
    const f = this.cl.at(k);
    return [f.x + f.dy * lateral, f.y - f.dx * lateral, this.elev(f.x, f.y, k) + up];
  }

  private placeTrain() {
    let k = this.shownKm;
    const lat = -TRACK_OFFSET; // Indian trains keep left
    for (const car of this.train.cars) {
      const kf = Math.max(this.cl.startKm, k - 0.0003);
      const kb = Math.max(this.cl.startKm, k - (car.len - 0.3) / 1000);
      const a = this.trackPoint(kf, lat, railTop);
      const b = this.trackPoint(kb, lat, railTop);
      car.obj.position.set((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
      const len = Math.hypot(a[0] - b[0], a[1] - b[1]);
      car.obj.rotation.set(0, len > 0.01 ? -Math.atan2(a[2] - b[2], len) : 0, len > 0.01 ? Math.atan2(a[1] - b[1], a[0] - b[0]) : 0, "ZYX");
      k -= car.len / 1000;
    }
  }

  // ---------- light, sky, fog ----------

  private applyAtmosphere(sim: number) {
    const a = atmosphere(sim, this.timeChoice, this.liveVisM, this.fogChoice);
    this.atmos = a;
    const key = [a.sky, a.horizon, a.fogColor, a.imageryBrightness.toFixed(2)].join();
    if (key !== this.atmosKey) {
      this.atmosKey = key;
      const map = this.map;
      map.setSky({
        "sky-color": a.sky,
        "horizon-color": a.horizon,
        "fog-color": a.fogColor,
        "fog-ground-blend": 0.98, // our shells do the ground fog
        "horizon-fog-blend": a.horizonBlend,
        "sky-horizon-blend": 0.6,
        "atmosphere-blend": 0,
      });
      for (const l of map.getStyle().layers) {
        if (l.type !== "raster") continue;
        map.setPaintProperty(l.id, "raster-brightness-max", Math.max(0.12, a.imageryBrightness));
        map.setPaintProperty(l.id, "raster-saturation", Math.max(-1, a.imagerySaturation));
        map.setPaintProperty(l.id, "raster-contrast", -0.05 - a.night * 0.15);
      }
    }
    // The haze mixes after colour-space conversion, so it wants sRGB values, not three's linear ones.
    const hex = parseInt(a.fogColor.slice(1), 16);
    fogUniforms.uFogColor.value.set(((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255);
    fogUniforms.uFogDensity.value = a.fogDensity;
    fogUniforms.uFogMax.value = a.fogMax;
    // Shell radii grow geometrically; each one's opacity makes the total match the objects' haze curve.
    const k = a.fogDensity;
    const F = (r: number) => a.fogMax * (1 - Math.exp(-(r * k) * (r * k)));
    let prev = 0;
    this.shells.forEach((m, i) => {
      const r = (0.22 / k) * Math.pow(1.19, i);
      const f = F(r);
      m.scale.setScalar(r);
      m.material.color.set(a.fogColor);
      m.material.opacity = Math.max(0, 1 - (1 - f) / (1 - prev));
      m.visible = m.material.opacity > 0.002 && r < 15_000;
      prev = f;
    });

    this.sun.intensity = a.sun;
    this.sun.color.set(a.warm > 0.3 ? "#ffd7a8" : a.night > 0.6 ? "#a8b8d8" : "#fff6e8");
    this.sun.position.set(a.sunDir[0] * 100, a.sunDir[1] * 100, a.sunDir[2] * 100);
    this.hemi.intensity = a.ambient;
    this.hemi.color.set(a.night > 0.6 ? "#6f7f9c" : "#dfe7ee");
    this.hemi.groundColor.set(a.night > 0.6 ? "#2a2620" : "#5b5a4c");

    const lamps = a.lampsOn ? 1 : 0;
    for (const m of nightMats.windows) m.emissiveIntensity = 0.05 + 1.25 * a.night;
    for (const m of nightMats.lamps) m.emissiveIntensity = 3 * lamps;
    for (const m of nightMats.platform) m.emissiveIntensity = m.emissiveMap ? 0.45 * lamps : 0.1 * lamps * a.night;
    for (const m of nightMats.glows) m.uniforms.uOpacity.value = 0.55 * lamps;
    const fogAmt = a.visM != null && a.visM < 2500 ? 1 : 0.3;
    this.train.beamMat.opacity = (0.04 + 0.06 * fogAmt) * Math.max(a.night, a.visM != null && a.visM < 600 ? 0.6 : 0);
    this.train.beam.visible = this.train.beamMat.opacity > 0.01;
    this.train.headlight.uniforms.uOpacity.value = 0.5 + 0.8 * a.night;
  }

  // ---------- camera ----------

  /** [from, to] in local metres for a camera mode. */
  private pose(m: CamMode): [V3, V3] {
    const k = this.shownKm;
    const lat = -TRACK_OFFSET;
    switch (m) {
      case "side":
        return [this.trackPoint(k - 0.045, lat + 34, 6.5), this.trackPoint(k - 0.035, lat, 2.6)];
      case "aerial": {
        // Come down closer in thick fog, or the train would vanish.
        const v = this.atmos?.visM ?? 10_000;
        const f = Math.max(0.26, Math.min(1, (0.75 * v) / 540));
        return [this.trackPoint(k - 0.06 - 0.39 * f, lat + 170 * f, 330 * f), this.trackPoint(k - 0.06, lat, 0)];
      }
      case "junction": {
        const J = this.opts.junctionKm;
        // From beside the station, at an angle: the name board, the shelter, lamps and the bridge.
        return [this.trackPoint(J + 0.165, -36, 7.5), this.trackPoint(J + 0.115, -7, 4.6)];
      }
      default:
        return [this.trackPoint(k - 0.058, lat + 6.5, 13), this.trackPoint(k + 0.05, lat, 3)];
    }
  }

  private moveCamera(dt: number) {
    if (this.modeT < 1) this.modeT = Math.min(1, this.modeT + dt / 1.3);
    let [from, to] = this.pose(this.mode);
    if (this.modeT < 1) {
      const [f0, t0] = this.pose(this.prevMode);
      const e = 1 - Math.pow(1 - this.modeT, 3);
      const mix = (p: V3, q: V3): V3 => [p[0] + (q[0] - p[0]) * e, p[1] + (q[1] - p[1]) * e, p[2] + (q[2] - p[2]) * e];
      from = mix(f0, from);
      to = mix(t0, to);
    }
    // User orbit around the target: yaw, tilt and distance.
    let v: V3 = [from[0] - to[0], from[1] - to[1], from[2] - to[2]];
    const flat = Math.hypot(v[0], v[1]);
    const dist = Math.hypot(flat, v[2]) * Math.pow(2, -this.zoom);
    const az = Math.atan2(v[1], v[0]) + this.yaw;
    const el = Math.max(0.06, Math.min(1.45, Math.atan2(v[2], flat) + this.tilt));
    v = [Math.cos(az) * Math.cos(el) * dist, Math.sin(az) * Math.cos(el) * dist, Math.sin(el) * dist];
    from = [to[0] + v[0], to[1] + v[1], to[2] + v[2]];
    // Never under the ground.
    from[2] = Math.max(from[2], this.live(from[0], from[1]) + 4);
    this.camLocal = from;

    const fromLL = this.frame.toLngLat(from[0], from[1]);
    const toLL = this.frame.toLngLat(to[0], to[1]);
    const opts = this.map.calculateCameraOptionsFromTo(new maplibregl.LngLat(fromLL[0], fromLL[1]), from[2], new maplibregl.LngLat(toLL[0], toLL[1]), to[2]);
    this.map.jumpTo(opts);
  }
}

export function webglOk() {
  try {
    const c = document.createElement("canvas");
    return Boolean(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}
