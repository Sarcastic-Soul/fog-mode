// The route as a smooth line in local metres. NTES gives us stations, not track geometry, so
// the line runs station to station and is smoothed (±250 m) so trains and platforms follow
// gentle curves instead of kinks at every station.
import { MercatorCoordinate } from "maplibre-gl";

export type PathPt = [number, number, number]; // [km, lon, lat]

/** Local frame: metres east (x) and north (y) of an origin, via Web Mercator. */
export class LocalFrame {
  readonly origin: MercatorCoordinate;
  readonly scale: number; // mercator units per metre at the origin
  constructor(lon: number, lat: number) {
    this.origin = MercatorCoordinate.fromLngLat([lon, lat], 0);
    this.scale = this.origin.meterInMercatorCoordinateUnits();
  }
  toLocal(lon: number, lat: number): [number, number] {
    const m = MercatorCoordinate.fromLngLat([lon, lat], 0);
    return [(m.x - this.origin.x) / this.scale, -(m.y - this.origin.y) / this.scale];
  }
  toLngLat(x: number, y: number): [number, number] {
    const m = new MercatorCoordinate(this.origin.x + x * this.scale, this.origin.y - y * this.scale, 0);
    const ll = m.toLngLat();
    return [ll.lng, ll.lat];
  }
}

export interface Frame {
  x: number;
  y: number;
  dx: number; // unit direction of travel (increasing km)
  dy: number;
}

const SMOOTH_M = 250;
const SMOOTH_STEP = 25;

export class Centerline {
  private km: number[] = [];
  private xy: [number, number][] = [];
  readonly startKm: number;
  readonly endKm: number;

  constructor(path: PathPt[], frame: LocalFrame) {
    const pts = [...path].sort((a, b) => a[0] - b[0]);
    for (const [k, lon, lat] of pts) {
      if (this.km.length && k <= this.km[this.km.length - 1]) continue;
      this.km.push(k);
      this.xy.push(frame.toLocal(lon, lat));
    }
    this.startKm = this.km[0] ?? 0;
    this.endKm = this.km[this.km.length - 1] ?? 0;
  }

  get ok() {
    return this.km.length >= 2;
  }

  /** Straight-line position at a km (no smoothing). Extends past the ends along the end segments. */
  private raw(k: number): [number, number] {
    const K = this.km;
    const n = K.length;
    let i = 0;
    if (k <= K[0]) i = 0;
    else if (k >= K[n - 1]) i = n - 2;
    else {
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (K[mid] <= k) lo = mid;
        else hi = mid;
      }
      i = lo;
    }
    const t = (k - K[i]) / (K[i + 1] - K[i] || 1);
    const a = this.xy[i];
    const b = this.xy[i + 1];
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  /** Smoothed position at a km. */
  pos(k: number): [number, number] {
    let sx = 0;
    let sy = 0;
    let sw = 0;
    for (let d = -SMOOTH_M; d <= SMOOTH_M; d += SMOOTH_STEP) {
      const w = SMOOTH_M + SMOOTH_STEP - Math.abs(d);
      const [x, y] = this.raw(k + d / 1000);
      sx += x * w;
      sy += y * w;
      sw += w;
    }
    return [sx / sw, sy / sw];
  }

  /** Position and direction of travel at a km. */
  at(k: number): Frame {
    const [x, y] = this.pos(k);
    const [ax, ay] = this.pos(k - 0.006);
    const [bx, by] = this.pos(k + 0.006);
    const len = Math.hypot(bx - ax, by - ay) || 1;
    return { x, y, dx: (bx - ax) / len, dy: (by - ay) / len };
  }
}
