// Shared map setup for the trip map and the home page map: Amazon Location tiles and fog
// drawn from airport visibility reports. Flat and north-up on purpose: no tilt, no rotation,
// so dragging and zooming behave like any map people already know.
import maplibregl, { type Map as MlMap } from "maplibre-gl";
import type { FogObs } from "./api";

const KEY = import.meta.env.VITE_MAP_KEY as string | undefined;
const REGION = (import.meta.env.VITE_MAP_REGION as string | undefined) ?? "ap-south-1";
export const STYLE = `https://maps.geo.${REGION}.amazonaws.com/v2/styles/Monochrome/descriptor?key=${KEY}&color-scheme=Light`;
export const mapAvailable = Boolean(KEY);

export const FOG = "#e4e7e3";
export const INK = "#1c211e";
export const INK2 = "#545d57";
export const LAMP = "#c85a12";
export const RED = "#a3301c";

export type LonLat = [number, number];

export function createMap(container: HTMLElement, opts: Partial<maplibregl.MapOptions> = {}): MlMap {
  const m = new maplibregl.Map({
    container,
    style: STYLE,
    zoom: 5,
    pitch: 0,
    maxPitch: 0,
    bearing: 0,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    minZoom: 3.5,
    maxZoom: 11,
    maxBounds: [
      [60, 2],
      [102, 40],
    ],
    attributionControl: { compact: true },
    cooperativeGestures: true,
    fadeDuration: 0,
    ...opts,
  });
  m.touchZoomRotate.disableRotation();
  m.keyboard.disableRotation();
  m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  return m;
}

/** Call on "load": a slightly darker base so fog stands out, and the fog layer. */
export function addFogLayers(m: MlMap) {
  m.addLayer({ id: "dim", type: "background", paint: { "background-color": INK, "background-opacity": 0.13 } });
  m.addSource("fog", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  m.addLayer({
    id: "fog",
    type: "heatmap",
    source: "fog",
    paint: {
      "heatmap-weight": ["get", "w"],
      "heatmap-intensity": 1.1,
      "heatmap-radius": ["interpolate", ["exponential", 2], ["zoom"], 3, 18, 5, 70, 7, 280, 9, 1100],
      "heatmap-opacity": 0.95,
      "heatmap-color": [
        "interpolate",
        ["linear"],
        ["heatmap-density"],
        0, "rgba(250,251,249,0)",
        0.1, "rgba(250,251,249,0.45)",
        0.35, "rgba(251,252,250,0.8)",
        1, "rgba(253,253,252,0.97)",
      ],
      "heatmap-opacity-transition": { duration: 600 },
    },
  });
}

/** Heavier weight for thicker fog. Clear air adds nothing. */
const fogWeight = (visM: number) => (visM < 200 ? 1 : visM < 500 ? 0.85 : visM < 1000 ? 0.65 : visM < 2500 ? 0.3 : 0);

export function fogPoints(obs: FogObs[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: obs
      .filter((o) => fogWeight(o.visM) > 0)
      .map((o) => ({ type: "Feature", properties: { w: fogWeight(o.visM) }, geometry: { type: "Point", coordinates: [o.lon, o.lat] } })),
  };
}

export const visText = (m: number) => (m >= 10000 ? "10 km+" : m >= 1000 ? `${(m / 1000).toFixed(m % 1000 ? 1 : 0)} km` : `${m} m`);
export const levelWord = (m: number) => (m < 200 ? "Dense fog" : m < 1000 ? "Fog" : m < 2500 ? "Mist" : "Clear");
export const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Text labels on airports in fog or mist. Returns the markers so they can be removed. */
export function fogLabels(m: MlMap, obs: FogObs[], clock: (t: number) => string, max = 14) {
  return obs
    .filter((o) => o.visM < 2500)
    .sort((a, b) => a.visM - b.visM)
    .slice(0, max)
    .map((o) => {
      const d = document.createElement("div");
      d.className = `mk mk-fog${o.visM < 1000 ? " thick" : ""}`; // set before MapLibre adds its own classes
      d.innerHTML = `<span>${esc(o.place)} <b>${visText(o.visM)}</b></span>`;
      d.title = `${o.place} airport, ${clock(o.at)}: ${levelWord(o.visM).toLowerCase()}, visibility ${visText(o.visM)}`;
      return new maplibregl.Marker({ element: d, anchor: "center" }).setLngLat([o.lon, o.lat]).addTo(m);
    });
}
