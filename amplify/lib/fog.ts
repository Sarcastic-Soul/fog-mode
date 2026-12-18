// Real fog, from airport weather reports (METAR).
//
// Weather models are poor at fog: at 04:30 on 18 Dec 2026 Open-Meteo said 5.4 km at Lucknow while
// Lucknow airport reported 50 m in dense fog. So we use what the airports actually see.
// METARs come from aviationweather.gov (NOAA). Each airport reports every 30–60 minutes.
import STATIONS from "./stations.json";

/** Airports across the North India fog belt that send METARs (checked 2026-12-18). */
export const FOG_AIRPORTS = [
  "VIDP", "VIAG", "VIGR", "VILK", "VEAY", "VEGK", "VEKI", "VEPT", "VEGY", "VEDO", "VEDG", "VECC",
  "VEBD", "VECO", "VEGT", "VEMN", "VIJP", "VIKG", "VICG", "VIAR", "VIDN", "VIPT", "VIJU", "VEKO",
  "VABP", "VAJB", "VERC", "VEJS", "VEBU", "VERP", "VEAT", "VELR", "VIKO", "VAID",
];

export interface FogObs {
  id: string; // ICAO code
  place: string; // "Lucknow"
  lon: number;
  lat: number;
  at: number; // epoch ms of the observation
  visM: number; // visibility in metres (10000 = 10 km or more)
  wx: string | null; // "FG" fog, "BR" mist, "HZ" haze...
}

/** Raw METAR JSON from the aviationweather.gov data API (fields we use). */
export interface RawMetar {
  icaoId: string;
  name?: string;
  lat: number;
  lon: number;
  obsTime?: number; // epoch seconds
  reportTime?: string;
  visib?: number | string; // statute miles, or "10+"
  wxString?: string | null;
  rawOb?: string;
}

const VIS_RE = /(?:\d{5}(?:G\d{2,3})?(?:KT|MPS)|VRB\d{2}(?:KT|MPS))\s+(?:\d{3}V\d{3}\s+)?(CAVOK|\d{3,4})(?:[NSEW]{1,2}|NDV)?\b/;

/** Visibility in metres: the METAR's own metre group when there is one, else the miles field. */
export function visibilityM(m: RawMetar): number | null {
  const g = VIS_RE.exec(m.rawOb ?? "");
  if (g) return g[1] === "CAVOK" || g[1] === "9999" ? 10000 : Number(g[1]);
  if (typeof m.visib === "number") return Math.min(10000, Math.round((m.visib * 1609) / 50) * 50);
  if (typeof m.visib === "string" && m.visib.startsWith("10")) return 10000;
  return null;
}

/** "Lucknow/Singh Arpt, JK, IN" -> "Lucknow"; "Siliguri/Bagdogra Arpt, WB, IN" -> "Bagdogra". */
function placeName(name: string | undefined, id: string): string {
  if (!name) return id;
  const first = name.split(",")[0].replace(/\s+(Intl|Arpt)$/i, "");
  const special: Record<string, string> = { VEBD: "Bagdogra", VIDP: "Delhi", VECC: "Kolkata", VEGT: "Guwahati" };
  return special[id] ?? first.split("/")[0].trim();
}

export function parseMetars(raw: RawMetar[]): FogObs[] {
  const out: FogObs[] = [];
  for (const m of raw ?? []) {
    const visM = visibilityM(m);
    const at = m.obsTime ? m.obsTime * 1000 : m.reportTime ? Date.parse(m.reportTime) : NaN;
    if (visM == null || Number.isNaN(at) || m.lat == null || m.lon == null) continue;
    const wx = (m.wxString ?? "").match(/\b(?:FG|BR|HZ|FU|DU|RA|TS)\b/)?.[0] ?? null;
    out.push({ id: m.icaoId, place: placeName(m.name, m.icaoId), lon: m.lon, lat: m.lat, at, visM, wx });
  }
  return out;
}

/** The latest report from each airport at or before `at`, if it is at most `maxAgeMin` old. */
export function latestAt(obs: FogObs[], at: number, maxAgeMin = 150): FogObs[] {
  const best = new Map<string, FogObs>();
  for (const o of obs) {
    if (o.at > at || o.at < at - maxAgeMin * 60_000) continue;
    const cur = best.get(o.id);
    if (!cur || o.at > cur.at) best.set(o.id, o);
  }
  return [...best.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const STN = STATIONS as unknown as Record<string, [number, number]>;

/** [lon, lat] of a station code, if we know it. */
export function stationPos(code: string): [number, number] | null {
  return STN[code] ?? null;
}

export function distanceKm(a: [number, number], b: [number, number]): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b[1] - a[1]);
  const dLon = toRad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[1])) * Math.cos(toRad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export type FogLevel = "dense" | "fog" | "mist" | "clear";

/** Words people use, by visibility. Indian Railways slows trains a lot below about 200 m. */
export function fogLevel(visM: number): FogLevel {
  if (visM < 200) return "dense";
  if (visM < 1000) return "fog";
  if (visM < 2500) return "mist";
  return "clear";
}

export interface FogAhead {
  /** Nearest airport report every ~20 km of the route ahead (km from the train's source). */
  points: { km: number; visM: number; airport: string; place: string; distKm: number }[];
  /** Km of the route ahead where the nearest report says visibility under 1 km. */
  kmInFog: number;
  /** Worst report on the route ahead. */
  worst: { visM: number; place: string; level: FogLevel; at: number } | null;
}

/** Position at `km` along a route, interpolated between the stops we have coordinates for. */
export function posAtKm(route: { km: number; pos: [number, number] }[], km: number): [number, number] | null {
  if (!route.length) return null;
  if (km <= route[0].km) return route[0].pos;
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    if (km <= b.km) {
      const f = b.km === a.km ? 0 : (km - a.km) / (b.km - a.km);
      return [a.pos[0] + (b.pos[0] - a.pos[0]) * f, a.pos[1] + (b.pos[1] - a.pos[1]) * f];
    }
  }
  return route[route.length - 1].pos;
}

/**
 * Fog on the route between `fromKm` and `toKm`: every `stepKm`, the nearest airport report
 * within `radiusKm`. Stops are joined by straight lines (good enough at this scale).
 */
export function fogAhead(
  stops: { code: string; km: number }[],
  fromKm: number,
  toKm: number,
  obs: FogObs[],
  radiusKm = 90,
  stepKm = 20,
): FogAhead {
  const route = stops
    .map((s) => ({ km: s.km, pos: stationPos(s.code) }))
    .filter((s): s is { km: number; pos: [number, number] } => s.pos != null);
  const points: FogAhead["points"] = [];
  let kmInFog = 0;
  const n = Math.max(1, Math.ceil((toKm - fromKm) / stepKm));
  for (let i = 0; i <= n; i++) {
    const km = fromKm + ((toKm - fromKm) * i) / n;
    const pos = posAtKm(route, km);
    if (!pos) continue;
    let near: FogObs | null = null;
    let nearD = Infinity;
    for (const o of obs) {
      const d = distanceKm(pos, [o.lon, o.lat]);
      if (d < nearD) {
        nearD = d;
        near = o;
      }
    }
    if (!near || nearD > radiusKm) continue;
    points.push({ km: Math.round(km), visM: near.visM, airport: near.id, place: near.place, distKm: Math.round(nearD) });
    if (near.visM < 1000 && i < n) kmInFog += (toKm - fromKm) / n;
  }
  let worst: FogAhead["worst"] = null;
  for (const p of points) {
    const o = obs.find((x) => x.id === p.airport)!;
    if (!worst || p.visM < worst.visM) worst = { visM: p.visM, place: p.place, level: fogLevel(p.visM), at: o.at };
  }
  return { points, kmInFog: Math.round(kmInFog), worst };
}
