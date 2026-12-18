import type { RunSummary } from "../lib/api";
import { clock, duration, nice } from "../lib/format";

/** "Departed from FIROZABAD(FZD) at 02:26 18-Dec" → { verb: "Left", name: "Firozabad", time: "02:26" } */
function parsePosition(pos: string | null) {
  const m = pos?.match(/^(Departed from|Arrived at|Passed|Crossed)\s+(.+?)\s*\((\w+)\)\s+at\s+(\d{1,2}:\d{2})/i);
  if (!m) return null;
  const verb = /^arrived/i.test(m[1]) ? "Reached" : /^departed/i.test(m[1]) ? "Left" : "Passed";
  return { verb, name: nice(m[2]), code: m[3], time: m[4] };
}

/** NTES notices are long and shouty; say the common ones plainly. */
function plainNotice(notice: string | null) {
  if (!notice) return null;
  const r = notice.match(/Rescheduled.*?Source:\s*(.+?)\s*\(\w+\)\s+at\s+(\d{1,2}:\d{2}).*?\((\d{1,2}):(\d{2}) hrs?\.? late\)/i);
  if (r) return `Rescheduled: it started from ${nice(r[1])} at ${r[2]}, ${duration(Number(r[3]) * 60 + Number(r[4]))} late.`;
  if (/cancel/i.test(notice)) return "NTES says this train is cancelled.";
  if (/divert/i.test(notice)) return "NTES says this train is diverted. Check the route.";
  return notice;
}

type Row =
  | { kind: "stop"; i: number }
  | { kind: "gap" }
  | { kind: "here"; name: string; verb: string; time: string; km: number | null };

/** Where train A is: its stops up to the junction, with scheduled and real times. */
export default function Journey({ run, junction, name }: { run: RunSummary; junction: string; name: string }) {
  const stops = run.stops;
  if (!stops?.length) return null;
  const lastDone = stops.reduce((i, s, k) => (s.arrived || s.departed ? k : i), -1);
  const here = parsePosition(run.position);
  // The train is often between stops (fast trains skip most stations): show where it really is.
  const hereIsStop = here ? stops.some((s) => s.code === here.code) : true;

  const keep = new Set<number>([0, stops.length - 1]);
  for (let k = Math.max(0, lastDone - 2); k <= Math.min(stops.length - 1, lastDone + 3); k++) keep.add(k);
  const rows: Row[] = [];
  let prev = -1;
  for (let k = 0; k < stops.length; k++) {
    if (!keep.has(k)) continue;
    if (prev >= 0 && k - prev > 1) rows.push({ kind: "gap" });
    rows.push({ kind: "stop", i: k });
    if (k === lastDone && here && !hereIsStop && k < stops.length - 1)
      rows.push({ kind: "here", name: here.name, verb: here.verb, time: here.time, km: run.lastKm });
    prev = k;
  }
  const notice = plainNotice(run.notice);

  return (
    <div className="block journey">
      <h2>
        Where the <em>{name}</em> is
      </h2>
      {here && (
        <p className="muted small">
          {here.verb} {here.name} at {here.time}
          {run.delayNow > 0 ? `, ${duration(run.delayNow)} late` : ""}.
        </p>
      )}
      {notice && <p className="muted small">{notice}</p>}
      <ol className="stops">
        {rows.map((r, n) => {
          if (r.kind === "gap") return <li key={`g${n}`} className="stop-gap" aria-hidden />;
          if (r.kind === "here")
            return (
              <li key="here" className="stop done last here">
                <span className="dot" aria-hidden />
                <span className="sn">
                  {r.verb} {r.name}
                  <small>{r.km != null ? `${Math.round(r.km)} km · ` : ""}not a stop for this train</small>
                </span>
                <span className="st">
                  <span />
                  <span>{r.time}</span>
                </span>
              </li>
            );
          const s = stops[r.i];
          const done = s.arrived || s.departed;
          const isJ = s.code === junction;
          const isLast = r.i === lastDone && (hereIsStop || !here);
          const sch = isJ || r.i === stops.length - 1 ? s.schArr : (s.schDep ?? s.schArr);
          const real = isJ ? s.arr : s.departed ? s.dep : s.arrived ? s.arr : (s.dep ?? s.arr);
          const delay = isJ ? s.arrDelay : (s.depDelay ?? s.arrDelay);
          return (
            <li key={s.code + r.i} className={`stop${done ? " done" : ""}${isLast ? " last" : ""}${isJ ? " junction" : ""}`}>
              <span className="dot" aria-hidden />
              <span className="sn">
                {nice(s.name)}
                <small>
                  {s.km} km{s.platform ? ` · platform ${s.platform}` : ""}
                  {isJ ? " · your change" : ""}
                </small>
              </span>
              <span className="st">
                <span className={`sch${delay != null && delay > 0 ? " off" : ""}`}>{clock(sch)}</span>
                <span>{done ? clock(real) : `~${clock(real)}`}</span>
                {delay != null && delay > 0 && <small>+{delay}</small>}
              </span>
            </li>
          );
        })}
      </ol>
      <p className="muted small">Times with ~ are NTES's own estimates for stops not reached yet.</p>
    </div>
  );
}
