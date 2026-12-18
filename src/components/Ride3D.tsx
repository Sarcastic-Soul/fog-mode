// "3D view": an optional, just-for-fun ride along with train A on satellite imagery and 3D terrain,
// with sky, light and fog from the trip's clock and the nearest airport's visibility.
// Loaded on demand (three.js and the scene code are a separate chunk).
import { useEffect, useMemo, useRef, useState } from "react";
import { CircleNotch, Clock, CloudFog, Drone, MapPin, Moon, Sun, SunHorizon, Train, VideoCamera, X } from "@phosphor-icons/react";
import "maplibre-gl/dist/maplibre-gl.css";
import "../ride3d.css";
import type { FogReport, Prediction, Timeline } from "../lib/api";
import { clock, dayLabel, duration, nice } from "../lib/format";
import type { PathPt } from "../lib/ride3d/centerline";
import { nearestObs, type FogChoice, type TimeChoice } from "../lib/ride3d/atmosphere";
import { RideEngine, webglOk, type CamMode } from "../lib/ride3d/engine";

const KEY = import.meta.env.VITE_MAP_KEY as string | undefined;
const REGION = (import.meta.env.VITE_MAP_REGION as string | undefined) ?? "ap-south-1";
const STYLE = `https://maps.geo.${REGION}.amazonaws.com/v2/styles/Hybrid/descriptor?key=${KEY}`;

interface Props {
  tl: Timeline;
  p: Prediction | null;
  fog: FogReport | null;
  junction: string;
  J: string; // junction name, for people
  trainNo: string;
  trainName: string; // as NTES gives it, e.g. "LKO SHTBDI EXP"
  now: number | null; // trip clock, ms (replay time in a replay)
  fixAt: number | null; // trip clock time of the last check
  speed: number; // replay speed (1 when live)
  onClose: () => void;
}

const MODES: { id: CamMode; label: string; icon: typeof Train }[] = [
  { id: "chase", label: "Chase", icon: Train },
  { id: "side", label: "Side", icon: VideoCamera },
  { id: "aerial", label: "Above", icon: Drone },
  { id: "junction", label: "Junction", icon: MapPin },
];

const TIMES: { id: TimeChoice; label: string; icon?: typeof Sun }[] = [
  { id: "live", label: "Trip time", icon: Clock },
  { id: "dawn", label: "Dawn", icon: SunHorizon },
  { id: "day", label: "Day", icon: Sun },
  { id: "night", label: "Night", icon: Moon },
];

const FOGS: { id: FogChoice; label: string }[] = [
  { id: "live", label: "Live" },
  { id: "clear", label: "Clear" },
  { id: "mist", label: "Mist" },
  { id: "dense", label: "Dense" },
];

function posAt(path: PathPt[], km: number): [number, number] | null {
  if (!path.length) return null;
  if (km <= path[0][0]) return [path[0][1], path[0][2]];
  for (let i = 1; i < path.length; i++) {
    const [k1, x1, y1] = path[i - 1];
    const [k2, x2, y2] = path[i];
    if (km <= k2) {
      const t = k2 > k1 ? (km - k1) / (k2 - k1) : 0;
      return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    }
  }
  const l = path[path.length - 1];
  return [l[1], l[2]];
}

const phase = (h: number) => (h >= 5 && h < 7 ? "Dawn" : h >= 7 && h < 17.5 ? "Day" : h >= 17.5 && h < 19.5 ? "Dusk" : "Night");

export default function Ride3D({ tl, p, fog, junction, J, trainNo, trainName, now, fixAt, speed, onClose }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const engine = useRef<RideEngine | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(() => (webglOk() && KEY ? "loading" : "error"));
  const [error, setError] = useState(() => (!KEY ? "The map key is missing." : webglOk() ? "" : "This browser can't show 3D (WebGL is off or not supported)."));
  const [mode, setMode] = useState<CamMode>("chase");
  const [timeC, setTimeC] = useState<TimeChoice>("live");
  const [fogC, setFogC] = useState<FogChoice>("live");
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);

  const geo = useMemo(() => {
    const path: PathPt[] = tl.a.path?.length ? tl.a.path : tl.a.stops.filter((s) => s.pos).map((s) => [s.km, s.pos![0], s.pos![1]]);
    const jStop = tl.a.stops.find((s) => s.code === junction);
    const jKm = jStop?.km ?? path[path.length - 1]?.[0] ?? 0;
    const stations = tl.a.stops.filter((s) => s.km <= jKm + 0.01).map((s) => ({ name: s.name || s.code, km: s.km }));
    return { path: path.filter((x) => x[0] <= jKm + 2), jKm, stations, jName: jStop?.name ?? J };
  }, [tl, junction, J]);

  const arrived = Boolean(p?.a.arrived);
  const headKm = p ? Math.max(0, geo.jKm - p.a.kmLeft) : (tl.a.lastKm ?? 0);
  // Speed between checks: what's left over the time left, kept to what a train really does.
  const kmh = useMemo(() => {
    if (!p || arrived || !fixAt) return 0;
    const hrs = (p.a.predEta - fixAt) / 3_600_000;
    return hrs > 0 ? Math.max(35, Math.min(110, p.a.kmLeft / hrs)) : 70;
  }, [p, arrived, fixAt]);

  const here = posAt(geo.path, arrived ? geo.jKm : headKm);
  const near = here ? nearestObs(fog?.obs, here[0], here[1]) : null;
  const liveVisM = near?.o.visM ?? fog?.aheadA.worst?.visM ?? null;

  // Build the scene once.
  useEffect(() => {
    if (!host.current || status === "error" || geo.path.length < 2) {
      if (geo.path.length < 2) {
        setStatus("error");
        setError("We don't have the route's shape for this train yet.");
      }
      return;
    }
    let e: RideEngine | null = null;
    try {
      e = new RideEngine({
        container: host.current,
        styleUrl: STYLE,
        path: geo.path,
        stations: geo.stations,
        junctionKm: geo.jKm,
        junctionName: geo.jName,
        trainName,
        reduceMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        onError: (msg) => {
          setStatus("error");
          setError(msg);
        },
        onReady: () => setStatus((s) => (s === "error" ? s : "ready")),
        onBusy: setBusy,
      });
      engine.current = e;
    } catch (err) {
      setStatus("error");
      setError(`The 3D view could not start: ${String((err as Error)?.message ?? err)}`);
    }
    return () => {
      e?.destroy();
      engine.current = null;
    };
    // The scene is built once per open; later changes go through the setters below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engine.current?.setTrain({ km: headKm, at: fixAt ?? now ?? Date.now(), kmh, arrived });
  }, [headKm, fixAt, kmh, arrived, now]);

  useEffect(() => {
    if (now != null) engine.current?.setClock(now, speed);
  }, [now, speed]);

  useEffect(() => {
    engine.current?.setWeather(liveVisM, timeC, fogC);
  }, [liveVisM, timeC, fogC, status]);

  useEffect(() => {
    engine.current?.setMode(mode);
  }, [mode]);

  // Refresh the HUD's sky label once a second.
  useEffect(() => {
    const h = window.setInterval(() => setTick((t) => t + 1), 1000);
    return () => window.clearInterval(h);
  }, []);

  // Esc closes; focus moves in and back out; the page behind doesn't scroll.
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", key);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", key);
      document.body.style.overflow = overflow;
      before?.focus?.();
    };
  }, []);

  const st = engine.current?.state;
  const sim = engine.current?.simNow() ?? now;
  const delay = p?.a.delayNow ?? null;
  const vis = st?.visM ?? liveVisM;
  const visText = vis == null ? "No report" : vis >= 1000 ? `${(vis / 1000).toFixed(vis >= 5000 ? 0 : 1)} km` : `${Math.round(vis / 10) * 10} m`;

  return (
    <div className="ride3d" role="dialog" aria-modal="true" aria-label={`3D view of ${nice(trainName) || trainNo}`}>
      <div className="ride3d-map" ref={host} />
      <div className={`r3-cut${busy && status === "ready" ? " on" : ""}`} role="status" aria-live="polite">
        {busy && status === "ready" && (
          <span className="r3-loader">
            <CircleNotch weight="bold" className="r3-spin" aria-hidden />
            Catching up
          </span>
        )}
      </div>


      <div className="r3-top">
        <div className="r3-card">
          <p className="r3-kicker">3D view · just for fun</p>
          <p className="r3-train">
            {nice(trainName) || "Train"} <span className="mono">{trainNo}</span>
          </p>
          <dl className="r3-facts">
            <div>
              <dt>Time</dt>
              <dd className="mono">
                {sim ? `${dayLabel(sim)} ${clock(sim)}` : "--:--"} IST{st ? ` · ${timeC === "live" ? phase(st.hour) : TIMES.find((t) => t.id === timeC)?.label}` : ""}
              </dd>
            </div>
            <div>
              <dt>Running</dt>
              <dd>{arrived ? `At ${nice(J)}` : delay == null ? "No data" : delay <= 2 ? "On time" : `${duration(delay)} late`}</dd>
            </div>
            <div>
              <dt>Visibility</dt>
              <dd>
                {visText}
                {fogC === "live" ? (near ? <span className="r3-small"> · {near.o.place}</span> : null) : <span className="r3-small"> · set by you</span>}
              </dd>
            </div>
          </dl>
        </div>
        <button ref={closeBtn} className="r3-close" onClick={onClose} aria-label="Close 3D view">
          <X weight="bold" aria-hidden />
        </button>
      </div>

      <div className="r3-bottom">
        <div className="r3-seg" role="group" aria-label="Camera">
          {MODES.map((m) => (
            <button key={m.id} aria-pressed={mode === m.id} onClick={() => setMode(m.id)}>
              <m.icon weight={mode === m.id ? "fill" : "regular"} aria-hidden />
              {m.id === "junction" ? (
                <>
                  <span className="r3-long">{nice(J) || m.label}</span>
                  <span className="r3-short">{m.label}</span>
                </>
              ) : (
                <span>{m.label}</span>
              )}
            </button>
          ))}
        </div>
        <div className="r3-row">
          <div className="r3-seg small" role="group" aria-label="Time of day">
            {TIMES.map((t) => (
              <button key={t.id} aria-pressed={timeC === t.id} onClick={() => setTimeC(t.id)} title={t.label}>
                {t.icon ? <t.icon weight={timeC === t.id ? "fill" : "regular"} aria-hidden className={t.id === "live" ? "r3-show-sm" : ""} /> : null}
                <span className="r3-hide-sm">{t.label}</span>
              </button>
            ))}
          </div>
          <div className="r3-seg small" role="group" aria-label="Fog">
            <span className="r3-seg-label">
              <CloudFog aria-hidden /> <span className="r3-hide-sm">Fog</span>
            </span>
            {FOGS.map((f) => (
              <button key={f.id} aria-pressed={fogC === f.id} onClick={() => setFogC(f.id)}>
                {f.label}
              </button>
            ))}
          </div>
        </div>
        {status === "ready" && <p className="r3-hint">Drag to look around · scroll to zoom</p>}
      </div>

      {status !== "ready" && (
        <div className={`r3-veil${status === "error" ? " error" : ""}`} role={status === "error" ? "alert" : "status"}>
          {status === "error" ? (
            <>
              <p>{error || "The 3D view could not load."}</p>
              <button className="r3-btn" onClick={onClose}>
                Back to the trip
              </button>
            </>
          ) : (
            <span className="r3-loader">
              <CircleNotch weight="bold" className="r3-spin" aria-hidden />
              Loading
            </span>
          )}
        </div>
      )}
    </div>
  );
}
