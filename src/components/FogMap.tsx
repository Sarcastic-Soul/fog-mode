// The fog map: train A's real track to the junction, where it is now, train B's track on
// from the junction, and the fog that airports along the way are reporting right now.
// Tiles: Amazon Location Service (colour map or satellite). Loaded lazily: MapLibre is big.
import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type LngLatLike, type Map as MlMap, type Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useReducedMotion } from "motion/react";
import type { FogReport, Prediction, Timeline } from "../lib/api";
import { clock } from "../lib/format";
import { INK, INK2, addFogLayers, createMap, esc, fogLabels, fogPoints, levelWord, mapAvailable, visText, type LonLat } from "../lib/mapkit";
import MapLookSwitch from "./MapLookSwitch";
import { Spinner } from "./Loader";

type PathPt = [number, number, number]; // km, lon, lat

/** Position at `km` along a path, interpolated. */
function posAt(path: PathPt[], km: number): LonLat | null {
  if (!path.length) return null;
  if (km <= path[0][0]) return [path[0][1], path[0][2]];
  for (let i = 1; i < path.length; i++) {
    const [k1, x1, y1] = path[i - 1];
    const [k2, x2, y2] = path[i];
    if (km <= k2) {
      const f = k2 === k1 ? 0 : (km - k1) / (k2 - k1);
      return [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
    }
  }
  const l = path[path.length - 1];
  return [l[1], l[2]];
}

function split(path: PathPt[], km: number): { done: LonLat[]; ahead: LonLat[] } {
  const here = posAt(path, km);
  const done: LonLat[] = path.filter((p) => p[0] < km).map((p) => [p[1], p[2]]);
  const ahead: LonLat[] = path.filter((p) => p[0] > km).map((p) => [p[1], p[2]]);
  if (here) {
    done.push(here);
    ahead.unshift(here);
  }
  return { done, ahead };
}

const line = (coords: LonLat[]): GeoJSON.Feature => ({
  type: "Feature",
  properties: {},
  geometry: { type: "LineString", coordinates: coords.length >= 2 ? coords : [] },
});


interface Props {
  tl: Timeline;
  fog: FogReport | null;
  p: Prediction | null;
  junction: string;
  A: string;
  B: string;
  J: string;
  destName: string | null;
  /** The trip's clock (replay time in replays) when this estimate was made. */
  clockNow?: number | null;
  /** Replay minutes per real minute (1 when live). */
  simSpeed?: number;
}

export default function FogMap({ tl, fog, p, junction, A, B, J, destName, clockNow = null, simSpeed = 1 }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const markers = useRef<Record<string, Marker>>({});
  const fogMarkers = useRef<Marker[]>([]);
  const userMoved = useRef(false);
  const [ready, setReady] = useState(false);
  const [styleGen, setStyleGen] = useState(0);
  const [failed, setFailed] = useState(false);
  const reduce = useReducedMotion();

  const geo = useMemo(() => {
    const pathA: PathPt[] = tl.a.path?.length ? tl.a.path : tl.a.stops.filter((s) => s.pos).map((s) => [s.km, s.pos![0], s.pos![1]]);
    const pathB: PathPt[] = tl.b.path ?? [];
    const jStop = tl.a.stops.find((s) => s.code === junction);
    const jKm = jStop?.km ?? pathA[pathA.length - 1]?.[0] ?? 0;
    const lastKm = p ? Math.max(0, jKm - p.a.kmLeft) : tl.a.lastKm ?? 0;
    const arrived = p?.a.arrived ?? false;
    const train = arrived ? posAt(pathA, jKm) : posAt(pathA, lastKm);
    const jPos = jStop?.pos ?? posAt(pathA, jKm);
    const dest = pathB.length ? ([pathB[pathB.length - 1][1], pathB[pathB.length - 1][2]] as LonLat) : null;
    return { pathA, pathB, ...split(pathA, arrived ? jKm : lastKm), train, jPos, dest, arrived, lastKm, jKm };
  }, [tl, p, junction]);

  // Create the map once.
  useEffect(() => {
    if (!el.current || !mapAvailable) return;
    let m: MlMap;
    try {
      m = createMap(el.current, { center: geo.train ?? [80, 26] });
    } catch {
      setFailed(true);
      return;
    }
    map.current = m;
    m.on("error", (e) => {
      // A failed style means no map at all; a failed tile is fine.
      if (!m.isStyleLoaded() && String(e?.error?.message ?? "").match(/style|Unauthorized|403|Forbidden/i)) setFailed(true);
    });
    const markMoved = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent) userMoved.current = true;
    };
    m.on("dragstart", markMoved);
    m.on("zoomstart", markMoved);
    // Runs for every base style (first load and each Map/Satellite switch).
    m.on("style.load", () => {
      addFogLayers(m);
      if (!m.getSource("route-b")) m.addSource("route-b", { type: "geojson", data: line([]) });
      if (!m.getSource("route-done")) m.addSource("route-done", { type: "geojson", data: line([]) });
      if (!m.getSource("route-ahead")) m.addSource("route-ahead", { type: "geojson", data: line([]) });
      if (!m.getLayer("route-b")) m.addLayer({
        id: "route-b",
        type: "line",
        source: "route-b",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": INK2, "line-width": 2.5, "line-dasharray": [1, 1.6] },
      });
      if (!m.getLayer("route-ahead")) m.addLayer({
        id: "route-ahead",
        type: "line",
        source: "route-ahead",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": INK, "line-width": 3, "line-dasharray": [1.2, 1.4] },
      });
      if (!m.getLayer("route-done")) m.addLayer({
        id: "route-done",
        type: "line",
        source: "route-done",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": INK, "line-width": 3.5 },
      });
      setStyleGen((g) => g + 1);
      setReady(true);
    });
    return () => {
      m.remove();
      map.current = null;
      markers.current = {};
      fogMarkers.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Draw the trip and the fog, and keep the camera on the stretch that matters.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    (m.getSource("route-done") as GeoJSONSource | undefined)?.setData(line(geo.done));
    (m.getSource("route-ahead") as GeoJSONSource | undefined)?.setData(line(geo.ahead));
    (m.getSource("route-b") as GeoJSONSource | undefined)?.setData(line(geo.pathB.map((x) => [x[1], x[2]])));
    (m.getSource("fog") as GeoJSONSource | undefined)?.setData(fogPoints(fog?.obs ?? []));

    const place = (id: string, pos: LonLat | null, html: string, cls: string) => {
      let mk = markers.current[id];
      if (!pos) {
        mk?.remove();
        delete markers.current[id];
        return;
      }
      if (!mk) {
        const d = document.createElement("div");
        mk = new maplibregl.Marker({ element: d, anchor: "left", offset: [-7, 0] }).setLngLat(pos).addTo(m);
        markers.current[id] = mk;
      }
      const d = mk.getElement();
      // Keep MapLibre's own marker classes: they position the element.
      d.classList.add("mk", cls);
      d.innerHTML = html;
      mk.setLngLat(pos);
    };
    const late = p ? Math.round(p.a.delayNow) : tl.a.delayNow;
    place(
      "train",
      geo.arrived ? null : geo.train,
      `<i></i><span><b>${esc(A)}</b>${late > 0 ? `${late} min late` : late < 0 ? `${-late} min early` : "on time"}</span>`,
      "mk-train",
    );
    place(
      "junction",
      geo.jPos,
      `<i></i><span><b>Change at ${esc(J)}</b>${p ? `${esc(B)} ${clock(p.b.expDep)}` : esc(B)}</span>`,
      "mk-junction",
    );
    place("dest", geo.dest, `<i></i><span>${esc(destName ?? "")}</span>`, "mk-dest");

    // Labels for airports in fog or mist.
    for (const f of fogMarkers.current) f.remove();
    fogMarkers.current = fogLabels(m, fog?.obs ?? [], clock);

    if (userMoved.current) return;
    // Frame the train and the junction, clear of the info card and with room for the labels.
    const pts: LonLat[] = [...(geo.arrived ? geo.done.slice(-40) : geo.ahead), ...(geo.jPos ? [geo.jPos] : [])];
    if (geo.arrived && geo.dest) pts.push(...geo.pathB.slice(0, 60).map((x) => [x[1], x[2]] as LonLat));
    if (pts.length < 2) return;
    const b = new maplibregl.LngLatBounds(pts[0], pts[0]);
    for (const x of pts) b.extend(x as LngLatLike);
    const W = el.current?.clientWidth ?? 1000;
    const c = card.current;
    // Wide: the card sits bottom-left, so keep the route to its right. Narrow: it spans the bottom.
    const wide = W >= 700 && c != null;
    const padding = {
      top: 60,
      right: wide ? 250 : 190, // labels (up to ~230 px) hang to the right of their markers
      left: wide ? c.offsetLeft + c.offsetWidth + 40 : 24,
      bottom: !wide && c ? c.offsetHeight + 36 : 50,
    };
    const cam = m.cameraForBounds(b, { padding, maxZoom: 8.5 });
    if (!cam) return;
    m.easeTo({ ...cam, duration: reduce ? 0 : 900 });
  }, [ready, geo, fog, p, tl, A, B, J, destName, reduce, styleGen]);

  // Glide the train along the track between checks, at the speed measured between the last two,
  // instead of jumping once a minute (replay) or every 10 minutes (live).
  const glide = useRef({ shown: -1, target: -1, at: 0, speed: 0, span: 0 });
  useEffect(() => {
    const m = map.current;
    const mk = markers.current.train;
    if (!m || !ready || !mk || geo.arrived || reduce) return;
    const g = glide.current;
    const now = performance.now();
    // Data arrives about every 10 minutes of trip time; glide until roughly the next one.
    g.span = (10 * 60_000) / Math.max(simSpeed, 1);
    if (p && clockNow != null && p.a.predEta > clockNow) {
      // Speed from our own estimate: km left over the time left, in real milliseconds.
      g.speed = Math.min((p.a.kmLeft / (p.a.predEta - clockNow)) * Math.max(simSpeed, 1), 0.001);
    } else if (g.target >= 0 && geo.lastKm > g.target) {
      g.speed = Math.min((geo.lastKm - g.target) / Math.max(now - g.at, 1), 0.001); // km per ms
    }
    if (g.shown < 0 || geo.lastKm < g.shown - 15) g.shown = geo.lastKm; // first draw, or way off: jump
    // Restart the glide only when the reported position moves; a check with the same
    // position must not pull the train back.
    if (geo.lastKm !== g.target) {
      g.target = geo.lastKm;
      g.at = now;
    }
    let raf = 0;
    let lastLines = 0;
    let prev = now;
    const step = (t: number) => {
      const ahead = Math.min(g.speed * (t - g.at), g.speed * g.span * 0.9);
      const want = Math.min(Math.max(g.target + ahead, g.shown), geo.jKm); // never backwards
      g.shown += (want - g.shown) * Math.min(1, (t - prev) / 700);
      prev = t;
      const pos = posAt(geo.pathA, g.shown);
      if (pos) mk.setLngLat(pos);
      if (t - lastLines > 500) {
        lastLines = t;
        const sp = split(geo.pathA, g.shown);
        (m.getSource("route-done") as GeoJSONSource | undefined)?.setData(line(sp.done));
        (m.getSource("route-ahead") as GeoJSONSource | undefined)?.setData(line(sp.ahead));
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [ready, geo, reduce, styleGen, p, clockNow, simSpeed]);

  const worst = fog?.aheadA.worst;
  const kmLeft = p?.a.kmLeft ?? null;

  if (failed || !mapAvailable) return null;
  return (
    <section className="fogmap" aria-label={`Map of the ${A}'s route to ${J}, with fog reported by airports along the way`}>
      <div ref={el} className="fogmap-canvas" />
      <MapLookSwitch map={ready ? map.current : null} />
      {!ready && <div className="map-wait"><Spinner /></div>}
      <div ref={card} className="fogmap-card">
        <h2 className="h2-map">Fog on the way</h2>
        {fog ? (
          worst && worst.visM < 2500 ? (
            <>
              <p className="fm-big">
                {levelWord(worst.visM)}, <b>{visText(worst.visM)}</b>
              </p>
              <p className="fm-sub">
                {worst.place} airport, {clock(worst.at)}
                {fog.aheadA.kmInFog > 0 && kmLeft
                  ? `. About ${Math.min(fog.aheadA.kmInFog, kmLeft)} of the ${kmLeft} km left are under 1 km visibility.`
                  : "."}
              </p>
            </>
          ) : (
            <p className="fm-sub">Airports near the route ahead report clear air right now.</p>
          )
        ) : (
          <p className="fm-sub">Waiting for airport weather reports…</p>
        )}
        <ul className="fm-key">
          <li>
            <i className="k-fog" /> Fog reported by airports (METAR)
          </li>
          <li>
            <i className="k-line" /> {A}
          </li>
          <li>
            <i className="k-dash" /> {B}
          </li>
        </ul>
        {fog && <p className="fm-time">Latest reports as of {clock(fog.at)} IST</p>}
      </div>
    </section>
  );
}
