// Shared map setup for the trip map and the home page map: Amazon Location tiles and fog
// drawn from airport visibility reports. Flat and north-up on purpose: no tilt, no rotation,
// so dragging and zooming behave like any map people already know.
// Two looks: "map" (colour map with hill shading, toned down: green land, blue water, no shop
// icons) and "satellite" (aerial photos with place names). The choice is remembered.
import maplibregl, { type Map as MlMap, type StyleSpecification, type LayerSpecification } from "maplibre-gl";
import type { FogObs } from "./api";

const KEY = import.meta.env.VITE_MAP_KEY as string | undefined;
const REGION = (import.meta.env.VITE_MAP_REGION as string | undefined) ?? "ap-south-1";
const BASE = `https://maps.geo.${REGION}.amazonaws.com/v2/styles`;
export const mapAvailable = Boolean(KEY);

export type MapLook = "map" | "satellite";
const styleUrl = (look: MapLook) =>
  look === "satellite"
    ? `${BASE}/Hybrid/descriptor?key=${KEY}`
    : `${BASE}/Standard/descriptor?key=${KEY}&color-scheme=Light&terrain=Hillshade`;
/** Kept for other modules that want the plain light map. */
export const STYLE = styleUrl("map");

export function savedLook(): MapLook {
  try {
    return localStorage.getItem("fm-map-look") === "satellite" ? "satellite" : "map";
  } catch {
    return "map";
  }
}
function saveLook(look: MapLook) {
  try {
    localStorage.setItem("fm-map-look", look);
  } catch {
    /* private mode: fine */
  }
}

export const FOG = "#e4e7e3";
export const INK = "#1c211e";
export const INK2 = "#545d57";
export const LAMP = "#c85a12";
export const RED = "#a3301c";

export type LonLat = [number, number];

/** How much to darken the base map so white fog stands out. */
const dimFor = (look: MapLook) => (look === "satellite" ? 0.14 : 0.06);

// Layers and sources Fog Mode adds on top of the base map. Carried over when the look changes.
const OURS = new Set(["dim", "fog", "route-b", "route-done", "route-ahead", "paths", "trains"]);

/** Tone a base style: our colours on the map look, fewer labels on both. */
function tone(look: MapLook, style: StyleSpecification): StyleSpecification {
  const hideSymbols = new Set(["pois", "buildings", "landuse", ...(look === "map" ? ["roads"] : [])]);
  const layers = style.layers
    .filter((l) => !(l.type === "symbol" && hideSymbols.has((l as { "source-layer"?: string })["source-layer"] ?? "")))
    .map((l) => {
      if (look !== "map") return l;
      const paint = { ...(l as { paint?: Record<string, unknown> }).paint };
      const set = (k: string, v: unknown) => (paint[k] = v);
      if (l.id === "land") set("background-color", "hsl(78, 24%, 89%)"); // farmland
      else if (l.id === "landuse_greenspace") set("fill-color", "hsl(98, 30%, 80%)"); // parks, forests
      else if (l.id === "landuse_urban") set("fill-color", "hsl(36, 14%, 87%)"); // towns
      else if (l.id.startsWith("water_fill") || l.id.startsWith("water_ocean")) {
        set("fill-color", "hsl(203, 48%, 74%)");
        set("fill-outline-color", "hsl(203, 48%, 74%)");
      } else if (l.type === "line" && (l as { "source-layer"?: string })["source-layer"] === "water") set("line-color", "hsl(203, 48%, 70%)");
      else if (l.id.startsWith("building_fill")) set("fill-color", "hsl(30, 16%, 80%)"); // buildings, when zoomed in
      else return l;
      return { ...l, paint } as LayerSpecification;
    });
  return { ...style, layers };
}

/** Switch the base map; Fog Mode's own layers stay on top. */
export function setLook(m: MlMap, look: MapLook) {
  saveLook(look);
  m.setStyle(styleUrl(look), {
    diff: false,
    transformStyle: (prev, next) => {
      const toned = tone(look, next);
      if (!prev) return toned;
      const ours = prev.layers
        .filter((l) => OURS.has(l.id))
        .map((l) => (l.id === "dim" ? ({ ...l, paint: { ...(l as { paint?: object }).paint, "background-opacity": dimFor(look) } } as LayerSpecification) : l));
      const sources = { ...toned.sources };
      for (const [id, src] of Object.entries(prev.sources)) if (OURS.has(id)) sources[id] = src;
      return { ...toned, sources, layers: [...toned.layers, ...ours] };
    },
  });
}

export function createMap(container: HTMLElement, opts: Partial<maplibregl.MapOptions> = {}): MlMap {
  const m = new maplibregl.Map({
    container,
    // Empty to start; setLook loads the real style (toned) right after.
    style: { version: 8, sources: {}, layers: [] },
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
  setLook(m, savedLook());
  return m;
}

/** Call on each "style.load": a slightly darker base so fog stands out, and the fog layer. */
export function addFogLayers(m: MlMap) {
  if (m.getLayer("fog")) return; // carried over from the previous base style
  m.addLayer({ id: "dim", type: "background", paint: { "background-color": INK, "background-opacity": dimFor(savedLook()) } });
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
