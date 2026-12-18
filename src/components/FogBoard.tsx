// Home page map: the trains Fog Mode follows, where they are and how late, under the fog the
// airports report. Live, or a recorded fog night you can scrub and play through.
import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl, { type GeoJSONSource, type Map as MlMap, type Marker } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useReducedMotion } from "motion/react";
import { Pause, Play } from "@phosphor-icons/react";
import { Skel, Spinner } from "./Loader";
import { fogNow, type BoardTrain, type FogBoard as Board } from "../lib/api";
import { clock, duration, shortName } from "../lib/format";
import { INK, INK2, LAMP, RED, addFogLayers, createMap, esc, fogLabels, fogPoints, mapAvailable, visText, type LonLat } from "../lib/mapkit";
import MapLookSwitch from "./MapLookSwitch";

const MIN = 60_000;
const istTime = (y: number, mo: number, d: number, h: number, m: number) => Date.UTC(y, mo, d, h, m) - 330 * MIN;

// A recorded night: every 30 minutes from 23:30 to 09:00 IST.
const NIGHT = {
  label: "17–18 Dec",
  from: istTime(2026, 11, 17, 23, 30),
  to: istTime(2026, 11, 18, 9, 0),
  start: istTime(2026, 11, 18, 4, 30),
};
const STEP = 30 * MIN;
const STEPS = Array.from({ length: Math.round((NIGHT.to - NIGHT.from) / STEP) + 1 }, (_, i) => NIGHT.from + i * STEP);

type Mode = "live" | "night";

const delayOf = (t: BoardTrain) => t.delayNow ?? 0;
const late = (d: number) => (d >= 5 ? `${duration(d)} late` : d <= -5 ? `${duration(-d)} early` : "on time");

// NTES shortens some names ("RJPB TEJAS RAJ"); RAJ at the end of a train name is Rajdhani.
const trainLabel = (t: BoardTrain) => shortName(t.trainName.replace(/\bRAJ$/i, "RAJDHANI"), t.trainNo);

export default function FogBoard() {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const labels = useRef<Marker[]>([]);
  const fogMarks = useRef<Marker[]>([]);
  const shown = useRef<{ key: string; pos: LonLat }[]>([]);
  const anim = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [styleGen, setStyleGen] = useState(0);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState<Mode | null>(null);
  const [at, setAt] = useState(NIGHT.start);
  const [playing, setPlaying] = useState(false);
  const [boards, setBoards] = useState<Record<string, Board>>({});
  const [error, setError] = useState<string | null>(null);
  const reduce = useReducedMotion();
  const loading = useRef(new Set<string>());

  const load = (key: string, t?: number) => {
    if (boards[key] || loading.current.has(key)) return;
    loading.current.add(key);
    fogNow(t)
      .then((b) => setBoards((cur) => ({ ...cur, [key]: b })))
      .catch((e) => setError(String(e?.message ?? e)))
      .finally(() => loading.current.delete(key));
  };

  // Live first. If there's little to see right now (daytime, clear air), open on the recorded night.
  useEffect(() => {
    fogNow()
      .then((b) => {
        setBoards((cur) => ({ ...cur, live: b }));
        const foggy = b.obs.some((o) => o.visM < 1000);
        setMode(foggy && b.trains.length >= 3 ? "live" : "night");
      })
      .catch(() => setMode("night"));
  }, []);

  const key = mode === "live" ? "live" : `n${at}`;
  useEffect(() => {
    if (mode === "night") load(key, at);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, at]);
  const board = boards[key] ?? null;

  // Play: step through the night once each step has loaded.
  useEffect(() => {
    if (!playing || mode !== "night") return;
    const i = STEPS.indexOf(at);
    const next = STEPS[(i + 1) % STEPS.length];
    load(`n${next}`, next);
    if (!boards[`n${at}`] || !boards[`n${next}`]) return;
    const h = window.setTimeout(() => {
      setAt(next);
      if (next === STEPS[STEPS.length - 1]) setPlaying(false);
    }, 1300);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, mode, at, boards]);

  // Create the map once.
  useEffect(() => {
    if (!el.current || !mapAvailable) return;
    let m: MlMap;
    const small = window.innerWidth < 880;
    try {
      m = createMap(el.current, {
        center: small ? [82.5, 25.4] : [81.6, 25.9],
        zoom: small ? 4.1 : 4.95,
      });
    } catch {
      setFailed(true);
      return;
    }
    map.current = m;
    m.on("error", (e) => {
      if (!m.isStyleLoaded() && String(e?.error?.message ?? "").match(/style|Unauthorized|403|Forbidden/i)) setFailed(true);
    });
    // Runs for every base style (first load and each Map/Satellite switch): our layers are
    // added if missing, then redrawn.
    m.on("style.load", () => {
      addFogLayers(m);
      if (!m.getSource("paths")) m.addSource("paths", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      if (!m.getSource("trains")) m.addSource("trains", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      if (!m.getLayer("paths")) m.addLayer({ id: "paths", type: "line", source: "paths", paint: { "line-color": INK2, "line-width": 1.2, "line-opacity": 0.45 } });
      if (!m.getLayer("trains")) m.addLayer({
        id: "trains",
        type: "circle",
        source: "trains",
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["get", "delay"], 0, 4.5, 180, 8],
          "circle-color": ["step", ["get", "delay"], INK, 15, LAMP, 120, RED],
          "circle-stroke-color": "#eef0ec",
          "circle-stroke-width": 1.5,
        },
      });
      setStyleGen((g) => g + 1);
      setReady(true);
    });
    return () => {
      if (anim.current) cancelAnimationFrame(anim.current);
      m.remove();
      map.current = null;
    };
  }, []);

  // Draw the board. Trains glide to their new places when the time changes.
  useEffect(() => {
    const m = map.current;
    if (!m || !ready || !board) return;
    (m.getSource("fog") as GeoJSONSource | undefined)?.setData(fogPoints(board.obs));
    (m.getSource("paths") as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: board.trains.map((t) => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: t.path } })),
    });

    // Match each train to where it was shown before (same number, nearest), to animate.
    const prev = [...shown.current];
    const targets = board.trains.map((t) => {
      let best = -1;
      let bestD = Infinity;
      prev.forEach((p, i) => {
        if (p.key !== t.trainNo) return;
        const d = Math.hypot(p.pos[0] - t.pos[0], p.pos[1] - t.pos[1]);
        if (d < bestD && d < 4) {
          bestD = d;
          best = i;
        }
      });
      const from = best >= 0 ? prev.splice(best, 1)[0].pos : t.pos;
      return { t, from, to: t.pos };
    });
    const draw = (f: number) => {
      const feats = targets.map(({ t, from, to }) => ({
        type: "Feature" as const,
        properties: { delay: delayOf(t) },
        geometry: { type: "Point" as const, coordinates: [from[0] + (to[0] - from[0]) * f, from[1] + (to[1] - from[1]) * f] },
      }));
      (m.getSource("trains") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: feats });
    };
    if (anim.current) cancelAnimationFrame(anim.current);
    if (reduce) draw(1);
    else {
      const t0 = performance.now();
      const tick = (now: number) => {
        const f = Math.min(1, (now - t0) / 1000);
        draw(1 - (1 - f) ** 3);
        if (f < 1) anim.current = requestAnimationFrame(tick);
      };
      anim.current = requestAnimationFrame(tick);
    }
    shown.current = board.trains.map((t) => ({ key: t.trainNo, pos: t.pos }));

    // Name the latest trains, then the foggiest airports, skipping any label that would sit on another.
    const small = (el.current?.clientWidth ?? 1200) < 700;
    const taken: { x: number; y: number }[] = [];
    const free = (pos: LonLat, minPx: number) => {
      const p = m.project(pos);
      if (taken.some((q) => Math.abs(q.x - p.x) < minPx * 1.6 && Math.abs(q.y - p.y) < minPx * 0.6)) return false;
      taken.push(p);
      return true;
    };
    // Dense fog first: it's the point of the map.
    const dense = board.obs.filter((o) => o.visM < 500).sort((a, b) => a.visM - b.visM).filter((o) => free([o.lon, o.lat], 60)).slice(0, small ? 2 : 4);
    for (const l of labels.current) l.remove();
    labels.current = [...board.trains]
      .sort((a, b) => delayOf(b) - delayOf(a))
      .filter((t) => delayOf(t) >= 15)
      .filter((t) => free(t.pos, 70))
      .slice(0, small ? 2 : 4)
      .map((t) => {
        const d = document.createElement("div");
        d.className = "mk mk-board";
        d.innerHTML = `<span><b>${esc(trainLabel(t))}</b>${esc(late(delayOf(t)))}</span>`;
        return new maplibregl.Marker({ element: d, anchor: "left", offset: [10, 0] }).setLngLat(t.pos).addTo(m);
      });
    for (const f of fogMarks.current) f.remove();
    const fogShown = [...board.obs]
      .filter((o) => o.visM >= 500 && o.visM < 1500)
      .sort((a, b) => a.visM - b.visM)
      .filter((o) => free([o.lon, o.lat], 60))
      .slice(0, small ? 1 : 4);
    fogMarks.current = fogLabels(m, [...dense, ...fogShown], clock);
  }, [ready, board, reduce, styleGen]);

  const stats = useMemo(() => {
    if (!board) return null;
    const hourLate = board.trains.filter((t) => delayOf(t) >= 60).length;
    const thick = [...board.obs].filter((o) => o.visM < 1000).sort((a, b) => a.visM - b.visM).slice(0, 3);
    const worst = [...board.trains].sort((a, b) => delayOf(b) - delayOf(a)).slice(0, 3);
    return { n: board.trains.length, hourLate, thick, worst };
  }, [board]);

  if (!mapAvailable || failed) return null;
  const idx = STEPS.indexOf(at);
  return (
    <section className="board" aria-label="Map of the trains Fog Mode follows and the fog airports report">
      <div ref={el} className="fogmap-canvas" />
      <MapLookSwitch map={ready ? map.current : null} />
      {!ready && <div className="map-wait"><Spinner /></div>}
      <div className="board-card">
        <div className="seg" role="group" aria-label="Which time to show">
          <button className={mode === "live" ? "on" : ""} aria-pressed={mode === "live"} onClick={() => (setPlaying(false), setMode("live"))}>
            Now
          </button>
          <button className={mode === "night" ? "on" : ""} aria-pressed={mode === "night"} onClick={() => setMode("night")}>
            Night of {NIGHT.label}
          </button>
        </div>
        <h2 className="h2-map">{mode === "live" ? "Fog right now" : `Fog at ${clock(at)}, ${NIGHT.label.split("–")[1]}`}</h2>
        {!board || !stats ? (
          error ? (
            <p className="fm-sub">{error}</p>
          ) : (
            <div className="card-skel" aria-busy="true">
              <Skel w="70%" h={30} r={5} />
              <Skel w="45%" h={30} r={5} />
              <Skel w="80%" h={12} />
              <Skel w="100%" h={12} />
              <Skel w="100%" h={12} />
              <span className="sr-only">Loading trains</span>
            </div>
          )
        ) : (
          <>
            <p className="fm-big">
              {stats.n} trains running{stats.hourLate ? <>, <b>{stats.hourLate} over an hour late</b></> : ""}
            </p>
            <p className="fm-sub">
              {stats.thick.length
                ? `Fog at ${stats.thick.map((o) => `${o.place} (${visText(o.visM)})`).join(", ")}.`
                : "No airport on the map reports fog under 1 km."}
            </p>
            {stats.worst.length > 0 && (
              <ul className="board-list">
                {stats.worst.map((t) => (
                  <li key={t.trainNo + t.pos.join()}>
                    <span>
                      <span className="no">{t.trainNo}</span> {trainLabel(t)}
                    </span>
                    <span className={delayOf(t) >= 60 ? "lt" : ""}>{late(delayOf(t))}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {mode === "night" && (
          <div className="scrub">
            <button className="btn icon" onClick={() => setPlaying((p) => !p)} aria-label={playing ? "Pause" : "Play the night"}>
              {playing ? <Pause weight="fill" /> : <Play weight="fill" />}
            </button>
            <label className="sr-only" htmlFor="night-time">Time of night</label>
            <input
              id="night-time"
              type="range"
              min={0}
              max={STEPS.length - 1}
              step={1}
              value={idx < 0 ? 0 : idx}
              onChange={(e) => (setPlaying(false), setAt(STEPS[Number(e.target.value)]))}
              aria-valuetext={`${clock(at)} IST`}
            />
            <span className="mono">{clock(at)}</span>
          </div>
        )}
        <p className="fm-time">
          {mode === "live" && board ? `Live NTES data and airport reports, ${clock(board.at)} IST.` : "Recorded live NTES data and airport reports (METAR)."}
        </p>
      </div>
    </section>
  );
}
