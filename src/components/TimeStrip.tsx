import type { Prediction } from "../lib/api";
import { clock, duration, MIN } from "../lib/format";

const HOUR = 60 * MIN;

interface Props {
  p: Prediction;
  trainA: string;
  trainB: string;
  junction: string;
  now: number | null;
}

/** Time line at the junction: when B leaves, when A will likely arrive (the orange haze), and NTES's guess. */
export default function TimeStrip({ p, trainA, trainB, junction, now }: Props) {
  const aTime = p.a.predEta;
  const pts = [p.b.expDep, p.a.predLow, p.a.predHigh, aTime, p.a.ntesEta ?? aTime];
  let start = Math.floor((Math.min(...pts) - 30 * MIN) / HOUR) * HOUR;
  let end = Math.ceil((Math.max(...pts) + 30 * MIN) / HOUR) * HOUR;
  if (end - start < 3 * HOUR) {
    const pad = (3 * HOUR - (end - start)) / 2;
    start = Math.floor((start - pad) / HOUR) * HOUR;
    end = Math.ceil((end + pad) / HOUR) * HOUR;
  }
  const span = end - start;
  const pos = (t: number) => Math.min(100, Math.max(0, ((t - start) / span) * 100));
  const step = span > 8 * HOUR ? 2 * HOUR : HOUR;
  const hours: number[] = [];
  for (let t = start; t <= end; t += step) hours.push(t);

  const xA = pos(aTime);
  const xB = pos(p.b.expDep);
  const close = Math.abs(xA - xB) < 24;
  const xN = p.a.ntesEta != null && !p.a.arrived ? pos(p.a.ntesEta) : null;
  const xNow = now != null && now > start && now < end ? pos(now) : null;
  const gapL = Math.min(xA, xB);
  const gapW = Math.abs(xA - xB);
  const late = p.slackMin < 0;
  const gapText = `${duration(p.slackMin)} ${late ? "short" : "to spare"}`;
  const edge = (x: number) => (x < 12 ? "left" : x > 88 ? "right" : "mid");

  return (
    <section className="strip" aria-label={`Times at ${junction}`}>
      <div className="strip-head">
        <span>{junction}</span>
        <span>{p.a.arrived ? `${trainA} has arrived` : `Orange haze = when the ${trainA} will likely arrive`}</span>
      </div>
      <div className="track-scroll">
        <div className={`track${close ? " is-close" : ""}`}>
          {!p.a.arrived && (
            <div className="fogband" style={{ left: `${pos(p.a.predLow)}%`, width: `${pos(p.a.predHigh) - pos(p.a.predLow)}%` }} />
          )}
          <div className="rail" />
          {hours.map((t) => (
            <div key={t} className="hour" style={{ left: `${pos(t)}%` }}>
              {clock(t)}
            </div>
          ))}
          {gapW > 1 && (
            <div className={`gap${late ? " late" : ""}`} style={{ left: `${gapL}%`, width: `${gapW}%` }}>
              {gapW > 14 && <span>{gapText}</span>}
            </div>
          )}
          <div className={`pin b ${edge(xB)}`} style={{ left: `${xB}%` }}>
            <b>
              {trainB} {p.b.departed ? "left" : "leaves"}
            </b>
            {clock(p.b.expDep)}
            {p.b.platform ? ` · Pf ${p.b.platform}` : ""}
            <div className="stem" />
          </div>
          <div className={`pin a ${edge(xA)}${close ? " below" : ""}`} style={{ left: `${xA}%` }}>
            {close && <div className="stem" />}
            <b>
              {trainA} {p.a.arrived ? "arrived" : "arrives"}
            </b>
            {p.a.arrived ? "" : "~"}
            {clock(aTime)}
            {p.a.platform ? ` · Pf ${p.a.platform}` : ""}
            {!close && <div className="stem" />}
          </div>
          {xN != null && !close && (
            <div className={`pin ntes ${edge(xN)}`} style={{ left: `${xN}%` }}>
              NTES says {clock(p.a.ntesEta)}
            </div>
          )}
          {xNow != null && (
            <div className="now" style={{ left: `${xNow}%` }}>
              <span>now {clock(now)}</span>
            </div>
          )}
        </div>
      </div>
      <div className="strip-foot">
        Timetable said {clock(p.a.schArr)}.
        {!p.a.arrived && ` The haze runs from ${clock(p.a.predLow)} to ${clock(p.a.predHigh)}.`}
        {(close || gapW <= 14) && ` ${gapText}, counting ${p.transferMin} min to change.`}
        {close && xN != null && ` NTES says ${clock(p.a.ntesEta)}.`}
      </div>
    </section>
  );
}
