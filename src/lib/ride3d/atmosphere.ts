// Sky, light and haze from the trip's clock (IST) and the nearest airport's visibility.
import type { FogObs } from "../api";

export type TimeChoice = "live" | "dawn" | "day" | "night";
export type FogChoice = "live" | "clear" | "mist" | "dense";

export interface Atmos {
  hour: number; // IST, 0..24
  night: number; // 0 day .. 1 full night
  warm: number; // 0..1 dawn/dusk glow
  sky: string;
  horizon: string;
  fogColor: string;
  horizonBlend: number;
  imageryBrightness: number; // raster-brightness-max
  imagerySaturation: number;
  fogDensity: number; // for our own 3D objects, per metre
  fogMax: number;
  sun: number; // directional light intensity
  ambient: number;
  sunDir: [number, number, number]; // local x east, y north, z up
  lampsOn: boolean;
  visM: number | null;
  fogLabel: string;
}

const istHour = (t: number) => (((t / 3_600_000 + 5.5) % 24) + 24) % 24;

function mixHex(a: string, b: string, t: number) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  const c = pa.map((v, i) => Math.round(v + (pb[i] - v) * Math.max(0, Math.min(1, t))));
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}

/** Nearest airport report to a point, within 160 km. */
export function nearestObs(obs: FogObs[] | undefined, lon: number, lat: number): { o: FogObs; km: number } | null {
  let best: { o: FogObs; km: number } | null = null;
  for (const o of obs ?? []) {
    const dx = (o.lon - lon) * 111.32 * Math.cos((lat * Math.PI) / 180);
    const dy = (o.lat - lat) * 110.57;
    const km = Math.hypot(dx, dy);
    if (km < 160 && (!best || km < best.km)) best = { o, km };
  }
  return best;
}

export function atmosphere(clock: number, timeChoice: TimeChoice, liveVisM: number | null, fogChoice: FogChoice): Atmos {
  const hour = timeChoice === "dawn" ? 6.3 : timeChoice === "day" ? 12.5 : timeChoice === "night" ? 23.5 : istHour(clock);
  // Sun elevation, roughly: up 06:45, down 17:35 in December north India.
  const rise = 6.75;
  const set = 17.6;
  const dayLen = set - rise;
  const sunEl = hour >= rise && hour <= set ? Math.sin(((hour - rise) / dayLen) * Math.PI) : -Math.min(Math.abs(hour - rise), Math.abs(hour + 24 - set), Math.abs(hour - set)) / 3;
  const night = Math.max(0, Math.min(1, -sunEl * 2.2 + 0.15));
  const nearTwilight = Math.max(0, 1 - Math.min(Math.abs(hour - rise), Math.abs(hour - set)) / 1.3);
  const warm = nearTwilight * (1 - night * 0.6);

  const visM = fogChoice === "clear" ? 10000 : fogChoice === "mist" ? 1500 : fogChoice === "dense" ? 120 : liveVisM;
  const v = visM ?? 8000;
  const fogLabel = v < 200 ? "Dense fog" : v < 1000 ? "Fog" : v < 2500 ? "Mist" : "Clear";

  // Base sky by time.
  const daySky = "#a9c3d6";
  const dayHorizon = "#e4e7e3";
  const nightSky = "#0b1320";
  const nightHorizon = "#1f2b3b";
  let sky = mixHex(daySky, nightSky, night);
  let horizon = mixHex(dayHorizon, nightHorizon, night);
  horizon = mixHex(horizon, "#e7a66b", warm * 0.75);
  sky = mixHex(sky, "#6d7d93", warm * 0.4);

  // Fog: whitish by day, grey-blue at night (lit by lamps, not the sky).
  const fogBase = mixHex("#dfe3e0", "#4f5966", night);
  const fogAmount = v < 200 ? 1 : v < 1000 ? 0.75 : v < 2500 ? 0.45 : 0.08;
  const fogColor = mixHex(horizon, fogBase, Math.min(1, fogAmount * 1.2));
  sky = mixHex(sky, fogColor, fogAmount * 0.75);
  horizon = mixHex(horizon, fogColor, fogAmount);

  // Haze on our 3D objects: e^-(d*k)^2 hits ~95% at about the visibility distance.
  const fogDensity = fogAmount < 0.1 ? 1 / 9000 : 1.75 / Math.max(80, v);

  return {
    hour,
    night,
    warm,
    sky,
    horizon,
    fogColor,
    horizonBlend: 0.5 + fogAmount * 0.45,
    imageryBrightness: 1 - night * 0.62 - fogAmount * 0.05,
    imagerySaturation: -0.15 - night * 0.55 - fogAmount * 0.3,
    fogDensity,
    fogMax: fogAmount < 0.1 ? 0.6 : 0.97,
    sun: Math.max(0.05, 1.6 * Math.max(0, sunEl) * (1 - fogAmount * 0.5) + 0.12 * (1 - night)),
    ambient: 0.6 + (1 - night) * 0.5,
    sunDir: (() => {
      // East in the morning, south at noon, west in the evening; moon-ish from the south-east at night.
      const az = night > 0.6 ? 2.3 : Math.PI * (0.5 + (hour - rise) / dayLen); // from +x (east), counter-clockwise
      const el = Math.max(0.25, sunEl);
      return [Math.cos(az) * Math.cos(el), -Math.abs(Math.sin(az)) * Math.cos(el), Math.sin(el)];
    })(),
    lampsOn: night > 0.35 || v < 400,
    visM,
    fogLabel,
  };
}
