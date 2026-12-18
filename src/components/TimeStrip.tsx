import { useEffect, useRef, useState } from "react";
import type { Prediction } from "../lib/api";
import { clock, dayLabel, duration, MIN, weekday } from "../lib/format";

const HOUR = 60 * MIN;
const IST = 330 * MIN;
// Snap to whole hours in IST (epoch hours are UTC, which would put ticks at HH:30 in India).
const snap = (t: number, f: (x: number) => number, step = HOUR) => f((t + IST) / step) * step - IST;

/** Width of an element in px, kept up to date. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(800);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Props {
  p: Prediction;
  trainA: string;
  trainB: string;
  junction: string;
  now: number | null;
}

/** Time line at the junction: when B leaves, when A will likely arrive (the orange haze), and NTES's guess. */
export default function TimeStrip({ p, trainA, trainB, junction, now }: Props) {
  const [trackRef, width] = useWidth<HTMLDivElement>();
  // Show the weekday when a time falls on a different day from the timetable arrival.
  const when = (t: number | null | undefined) =>
    t == null ? clock(t) : dayLabel(t) === dayLabel(p.a.schArr) ? clock(t) : `${weekday(t)} ${clock(t)}`;
  const aTime = p.a.predEta;
  const pts = [p.b.expDep, p.a.predLow, p.a.predHigh, aTime, p.a.ntesEta ?? aTime];
  let start = snap(Math.min(...pts) - 30 * MIN, Math.floor);
  let end = snap(Math.max(...pts) + 30 * MIN, Math.ceil);
  if (end - start < 3 * HOUR) {
    const pad = (3 * HOUR - (end - start)) / 2;
    start = snap(start - pad, Math.floor);
    end = snap(end + pad, Math.ceil);
  }
  // Fewer hour labels when the range is long or the screen is narrow.
  const pxPerHour = width / ((end - start) / HOUR);
  const step = pxPerHour >= 70 ? HOUR : pxPerHour >= 35 ? 2 * HOUR : pxPerHour >= 18 ? 4 * HOUR : 6 * HOUR;
  start = snap(start, Math.floor, step);
  end = snap(end, Math.ceil, step);
  const span = end - start;
  const pos = (t: number) => Math.min(100, Math.max(0, ((t - start) / span) * 100));
  const hours: number[] = [];
  for (let t = start; t <= end; t += step) hours.push(t);

  const xA = pos(aTime);
  const xB = pos(p.b.expDep);
  // The time you need to change trains, drawn as a hatched block before B leaves.
  const readyBy = p.b.expDep - p.transferMin * MIN;
  const xR = pos(readyBy);
  const bLeft = p.b.departed || (now != null && now >= p.b.expDep);
  // Labels are ~170px wide; put A's label below the line when they would overlap.
  const close = (Math.abs(xA - xB) / 100) * width < 175;
  const xN = p.a.ntesEta != null && !p.a.arrived ? pos(p.a.ntesEta) : null;
  const xNow = now != null && now > start && now < end ? pos(now) : null;
  // The gap is the slack: from A's arrival to the moment you must be ready (B leaves minus change time).
  const gapL = Math.min(xA, xR);
  const gapW = Math.abs(xA - xR);
  const late = p.slackMin < 0;
  const ntesStale = !p.a.arrived && p.a.ntesEta != null && p.a.ntesEta === p.a.schArr && p.a.delayNow > 15;
  const wideGap = (gapW / 100) * width > 130;
  const gapText = `${duration(p.slackMin)} ${late ? "short" : "to spare"}`;
  const edge = (x: number) => (x < 12 ? "left" : x > 88 ? "right" : "mid");

  return (
    <section className="strip">
      <p className="sr-only">
        At {junction}: the {trainB} {bLeft ? "left" : "leaves"} at {when(p.b.expDep)}. The {trainA}{" "}
        {p.a.arrived ? `arrived at ${when(aTime)}` : `is expected around ${when(aTime)}, likely between ${when(p.a.predLow)} and ${when(p.a.predHigh)}`}. {gapText}, counting {p.transferMin} min to change.
      </p>
      <div className="strip-head">
        <span>{junction}</span>
        <span>{p.a.arrived ? `${trainA} has arrived` : `Orange haze = when the ${trainA} will likely arrive`}</span>
      </div>
      <div className="track-scroll" aria-hidden>
        <div ref={trackRef} className={`track${close ? " is-close" : ""}`}>
          {!p.a.arrived && (
            <div className="fogband" style={{ left: `${pos(p.a.predLow)}%`, width: `${pos(p.a.predHigh) - pos(p.a.predLow)}%` }} />
          )}
          <div className="rail" />
          {hours.map((t) => (
            <div key={t} className="hour" style={{ left: `${pos(t)}%` }}>
              {clock(t)}
            </div>
          ))}
          <div className="buffer" style={{ left: `${xR}%`, width: `${xB - xR}%` }} title={`${p.transferMin} min to change trains`}>
            {((xB - xR) / 100) * width > 70 && <span>{p.transferMin} min to change</span>}
          </div>
          {gapW > 1 && (
            <div className={`gap${late ? " late" : ""}`} style={{ left: `${gapL}%`, width: `${gapW}%` }}>
              {wideGap && <span>{gapText}</span>}
            </div>
          )}
          <div className={`pin b ${edge(xB)}`} style={{ left: `${xB}%` }}>
            <b>
              {trainB} {bLeft ? "left" : "leaves"}
            </b>
            {when(p.b.expDep)}
            {p.b.platform ? <> · <abbr title="Platform">Pf</abbr> {p.b.platform}</> : ""}
            <div className="stem" />
          </div>
          <div className={`pin a ${edge(xA)}${close ? " below" : ""}`} style={{ left: `${xA}%` }}>
            {close && <div className="stem" />}
            <b>
              {trainA} {p.a.arrived ? "arrived" : "arrives"}
            </b>
            {p.a.arrived ? "" : "~"}
            {when(aTime)}
            {p.a.platform ? <> · <abbr title="Platform">Pf</abbr> {p.a.platform}</> : ""}
            {!close && <div className="stem" />}
          </div>
          {xN != null && !close && (
            <div className={`pin ntes ${edge(xN)}`} style={{ left: `${xN}%` }}>
              NTES says {when(p.a.ntesEta)}
              {ntesStale ? " (timetable)" : ""}
            </div>
          )}
          {xNow != null && (
            <div className="now" style={{ left: `${xNow}%` }} aria-hidden>
              <span>now {clock(now)}</span>
            </div>
          )}
        </div>
      </div>
      <div className="strip-foot">
        Timetable said {clock(p.a.schArr)}.
        {!p.a.arrived && ` The haze runs from ${clock(p.a.predLow)} to ${clock(p.a.predHigh)}.`}
        {(close || !wideGap) && ` ${gapText}, counting ${p.transferMin} min to change.`}
        {close && xN != null && ` NTES says ${when(p.a.ntesEta)}.`}
        {ntesStale && " NTES still shows the timetable time, even though the train is late."}
      </div>
    </section>
  );
}
