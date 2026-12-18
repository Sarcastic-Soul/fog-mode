import type { RunSummary } from "../lib/api";
import { clock, nice } from "../lib/format";

/** Where train A is: its stops up to the junction, with scheduled and real times. */
export default function Journey({ run, junction, name }: { run: RunSummary; junction: string; name: string }) {
  const stops = run.stops;
  if (!stops.length) return null;
  // Show the last few passed stops, the next ones, and always the source and the junction.
  const lastDone = stops.reduce((i, s, k) => (s.arrived || s.departed ? k : i), -1);
  const keep = new Set<number>([0, stops.length - 1]);
  for (let k = Math.max(0, lastDone - 2); k <= Math.min(stops.length - 1, lastDone + 3); k++) keep.add(k);
  const rows: (number | "gap")[] = [];
  let prev = -1;
  for (let k = 0; k < stops.length; k++) {
    if (!keep.has(k)) continue;
    if (prev >= 0 && k - prev > 1) rows.push("gap");
    rows.push(k);
    prev = k;
  }

  return (
    <div className="block journey">
      <h2>
        Where the <em>{name}</em> is
      </h2>
      {run.position && <p className="muted small">{run.position}</p>}
      {run.notice && <p className="muted small">{run.notice}</p>}
      <ol className="stops">
        {rows.map((r, i) => {
          if (r === "gap") return <li key={`g${i}`} className="stop-gap" aria-hidden />;
          const s = stops[r];
          const done = s.arrived || s.departed;
          const isJ = s.code === junction;
          const sch = isJ || r === stops.length - 1 ? s.schArr : (s.schDep ?? s.schArr);
          const real = isJ ? s.arr : s.departed ? s.dep : s.arrived ? s.arr : (s.dep ?? s.arr);
          const delay = isJ ? s.arrDelay : (s.depDelay ?? s.arrDelay);
          return (
            <li key={s.code} className={`stop${done ? " done" : ""}${r === lastDone ? " last" : ""}${isJ ? " junction" : ""}`}>
              <span className="dot" aria-hidden />
              <span className="sn">
                {nice(s.name)}
                <small>
                  {s.km} km{s.platform ? ` · Pf ${s.platform}` : ""}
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
      <p className="muted small">Times after the last passed station are NTES's own estimates.</p>
    </div>
  );
}
