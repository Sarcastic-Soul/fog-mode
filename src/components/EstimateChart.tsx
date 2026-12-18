import { useEffect, useRef, useState } from "react";
import { clock, MIN } from "../lib/format";

export interface TrackPoint {
  at: number;
  fog: number;
  low?: number;
  high?: number;
  ntes: number | null;
  chance: number;
  risk: string;
}

const HOUR = 60 * MIN;
const IST = 330 * MIN;
const snap = (t: number, f: (x: number) => number, step: number) => f((t + IST) / step) * step - IST;
// Validated pair (dataviz validator, light surface #e4e7e3): Fog Mode orange, NTES blue.
const FOG = "#c85a12";
const NTES = "#1d78a8";

interface Props {
  track: TrackPoint[];
  trainA: string;
  junction: string;
  mustArriveBy: number | null; // B leaves minus time to change
  actual: number | null;
}

/** How Fog Mode's and NTES's estimates of A's arrival moved over the trip, against what really happened. */
export default function EstimateChart({ track, trainA, junction, mustArriveBy, actual }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(300, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const pts = track.filter((p) => p.fog);
  if (pts.length < 2) return null;

  const H = 250;
  const narrow = w < 520;
  const m = { l: 46, r: narrow ? 100 : 138, t: 14, b: 30 };
  const iw = w - m.l - m.r;
  const ih = H - m.t - m.b;
  const x0 = pts[0].at;
  const x1 = Math.max(pts[pts.length - 1].at, x0 + 30 * MIN);
  const ys = pts.flatMap((p) => [p.fog, p.low ?? p.fog, p.high ?? p.fog, p.ntes ?? p.fog]);
  if (mustArriveBy) ys.push(mustArriveBy);
  if (actual) ys.push(actual);
  const span0 = Math.max(...ys) - Math.min(...ys);
  const step = span0 > 6 * HOUR ? 2 * HOUR : span0 > 2 * HOUR ? HOUR : 30 * MIN;
  const y0 = snap(Math.min(...ys) - 10 * MIN, Math.floor, step);
  const y1 = snap(Math.max(...ys) + 10 * MIN, Math.ceil, step);
  const X = (t: number) => m.l + ((t - x0) / (x1 - x0)) * iw;
  // Later arrival = higher on the chart.
  const Y = (t: number) => m.t + ih - ((t - y0) / (y1 - y0)) * ih;
  const yTicks: number[] = [];
  for (let t = y0; t <= y1; t += step) yTicks.push(t);
  const xStep = x1 - x0 > 4 * HOUR ? HOUR : x1 - x0 > 90 * MIN ? 30 * MIN : 15 * MIN;
  const xTicks: number[] = [];
  for (let t = snap(x0, Math.ceil, xStep); t <= x1; t += xStep) xTicks.push(t);

  const line = (get: (p: TrackPoint) => number | null) =>
    pts
      .filter((p) => get(p) != null)
      .map((p, i) => `${i ? "L" : "M"}${X(p.at).toFixed(1)},${Y(get(p)!).toFixed(1)}`)
      .join("");
  const band =
    pts.every((p) => p.low && p.high)
      ? `M${pts.map((p) => `${X(p.at).toFixed(1)},${Y(p.high!).toFixed(1)}`).join("L")}L${[...pts]
          .reverse()
          .map((p) => `${X(p.at).toFixed(1)},${Y(p.low!).toFixed(1)}`)
          .join("L")}Z`
      : null;
  const last = pts[pts.length - 1];
  const lastNtes = [...pts].reverse().find((p) => p.ntes != null);

  // Right-side labels (line ends and reference lines): sort by height and push apart so none overlap.
  type Lab = { key: string; y: number; text: string; cls: string };
  const labs: Lab[] = [];
  if (mustArriveBy && mustArriveBy >= y0 && mustArriveBy <= y1)
    labs.push({ key: "must", y: Y(mustArriveBy), text: `${narrow ? "Need by" : "Must arrive by"} ${clock(mustArriveBy)}`, cls: "ref-label" });
  if (actual) labs.push({ key: "actual", y: Y(actual), text: `Arrived ${clock(actual)}`, cls: "ref-label strong" });
  if (!actual) {
    labs.push({ key: "fog", y: Y(last.fog), text: `${narrow ? "Fog" : "Fog Mode"} ${clock(last.fog)}`, cls: "end-label fog" });
    if (lastNtes) labs.push({ key: "ntes", y: Y(lastNtes.ntes!), text: `NTES ${clock(lastNtes.ntes)}`, cls: "end-label" });
  }
  labs.sort((a, b) => a.y - b.y);
  for (let i = 1; i < labs.length; i++) if (labs[i].y - labs[i - 1].y < 15) labs[i].y = labs[i - 1].y + 15;
  const overflow = labs.length ? labs[labs.length - 1].y - (m.t + ih) : 0;
  if (overflow > 0) labs.forEach((l) => (l.y -= overflow));

  function onMove(e: React.PointerEvent<SVGRectElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const t = x0 + ((e.clientX - r.left) / r.width) * (x1 - x0);
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(p.at - t) < Math.abs(pts[best].at - t)) best = i;
    });
    setHover(best);
  }
  const hp = hover != null ? pts[hover] : null;

  return (
    <div className="block chart" ref={wrap}>
      <h2>
        How the estimate <em>moved</em>
      </h2>
      <p className="muted small chart-sub">
        When we expected the {trainA} at {junction}, at each check. Higher means later.
      </p>
      <div className="chart-legend" aria-hidden>
        <span>
          <i style={{ background: FOG }} /> Fog Mode
        </span>
        <span>
          <i className="dash" style={{ borderColor: NTES }} /> NTES
        </span>
      </div>
      <svg width={w} height={H} role="img" aria-label={`Line chart of estimated arrival over time. ${summary(pts, actual)}`}>
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={m.l} x2={m.l + iw} y1={Y(t)} y2={Y(t)} className="grid" />
            <text x={m.l - 8} y={Y(t) + 4} textAnchor="end" className="tick">
              {clock(t)}
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <text key={t} x={X(t)} y={H - 8} textAnchor="middle" className="tick">
            {clock(t)}
          </text>
        ))}
        {band && <path d={band} fill={FOG} opacity={0.12} />}
        {mustArriveBy && mustArriveBy >= y0 && mustArriveBy <= y1 && (
          <g>
            <line x1={m.l} x2={m.l + iw} y1={Y(mustArriveBy)} y2={Y(mustArriveBy)} className="ref" />
          </g>
        )}
        {actual && (
          <g>
            <line x1={m.l} x2={m.l + iw} y1={Y(actual)} y2={Y(actual)} className="ref actual" />
          </g>
        )}
        <path d={line((p) => p.ntes)} fill="none" stroke={NTES} strokeWidth={2} strokeDasharray="5 4" strokeLinejoin="round" strokeLinecap="round" />
        <path d={line((p) => p.fog)} fill="none" stroke={FOG} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <circle cx={X(last.at)} cy={Y(last.fog)} r={4} fill={FOG} stroke="#e4e7e3" strokeWidth={2} />
        {lastNtes && <circle cx={X(lastNtes.at)} cy={Y(lastNtes.ntes!)} r={4} fill={NTES} stroke="#e4e7e3" strokeWidth={2} />}
        {labs.map((l) => (
          <text key={l.key} x={m.l + iw + 10} y={l.y + 4} className={l.cls}>
            {l.text}
          </text>
        ))}
        {hp && (
          <g pointerEvents="none">
            <line x1={X(hp.at)} x2={X(hp.at)} y1={m.t} y2={m.t + ih} className="crosshair" />
            <circle cx={X(hp.at)} cy={Y(hp.fog)} r={5} fill={FOG} stroke="#e4e7e3" strokeWidth={2} />
            {hp.ntes != null && <circle cx={X(hp.at)} cy={Y(hp.ntes)} r={5} fill={NTES} stroke="#e4e7e3" strokeWidth={2} />}
          </g>
        )}
        <rect
          x={m.l}
          y={m.t}
          width={iw}
          height={ih}
          fill="transparent"
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
        />
      </svg>
      {hp && (
        <div className="chart-tip" style={{ left: Math.min(X(hp.at) + 12, w - 190), top: 90 }} aria-hidden>
          <b>Checked at {clock(hp.at)}</b>
          <span>Fog Mode: {clock(hp.fog)}</span>
          {hp.low && hp.high && (
            <span className="muted">
              range {clock(hp.low)} to {clock(hp.high)}
            </span>
          )}
          <span>NTES: {clock(hp.ntes)}</span>
          <span>Chance of missing: {Math.round(hp.chance * 100)}%</span>
        </div>
      )}
      <details className="chart-table">
        <summary>See the numbers</summary>
        <table>
          <thead>
            <tr>
              <th scope="col">Checked</th>
              <th scope="col">Fog Mode</th>
              <th scope="col">NTES</th>
              <th scope="col">Chance of missing</th>
            </tr>
          </thead>
          <tbody>
            {pts.map((p) => (
              <tr key={p.at}>
                <td>{clock(p.at)}</td>
                <td>{clock(p.fog)}</td>
                <td>{clock(p.ntes)}</td>
                <td>{Math.round(p.chance * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
        {actual && <p className="muted small">Actually arrived: {clock(actual)}.</p>}
      </details>
    </div>
  );
}

function summary(pts: TrackPoint[], actual: number | null) {
  const a = pts[0];
  const z = pts[pts.length - 1];
  return `At ${clock(a.at)} Fog Mode said ${clock(a.fog)} and NTES said ${clock(a.ntes)}. At ${clock(z.at)} Fog Mode said ${clock(z.fog)} and NTES said ${clock(z.ntes)}.${actual ? ` The train arrived at ${clock(actual)}.` : ""}`;
}
