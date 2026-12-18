import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CircleNotch } from "@phosphor-icons/react";
import { lookupTrain, watchTrip, type Schedule } from "../lib/api";
import { MIN, nice, todayIST } from "../lib/format";

const isoIn = (days: number) => new Date(Date.now() + 330 * MIN + days * 1440 * MIN).toISOString().slice(0, 10);
const hint = (no: string, t: { sched: Schedule | null; loading: boolean; error: string | null }, idle: string) =>
  t.loading ? <><CircleNotch className="spin" weight="bold" aria-hidden /> Looking up</> : t.error ?? (t.sched ? nice(t.sched.trainName) : no.length && no.length < 5 ? "Train numbers have 5 digits" : idle);
import { go } from "../App";

/** Look up a 5-digit train as soon as it is typed. */
function useTrain(no: string) {
  const [sched, setSched] = useState<Schedule | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSched(null);
    setError(null);
    setLoading(false);
    if (!/^\d{5}$/.test(no)) return;
    let alive = true;
    setLoading(true);
    lookupTrain(no)
      .then((s) => alive && setSched(s))
      .catch((e) => {
        if (!alive) return;
        const msg = String(e?.message ?? e);
        setError(/invalid train|no timetable/i.test(msg) ? `We can't find train ${no}.` : `Couldn't look it up: ${msg}`);
      })
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [no]);
  return { sched, loading, error };
}

export default function TripForm() {
  const [aNo, setANo] = useState("");
  const [bNo, setBNo] = useState("");
  const [junction, setJunction] = useState("");
  const [dest, setDest] = useState("");
  const [date, setDate] = useState(todayIST());
  const [email, setEmail] = useState("");
  const [transfer, setTransfer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const A = useTrain(aNo);
  const B = useTrain(bNo);

  // Stations where you can change: on A after its first stop, and on B before its last.
  const junctions = useMemo(() => {
    const aStops = A.sched?.stops.slice(1) ?? [];
    if (!B.sched) return aStops;
    const bCodes = new Set(B.sched.stops.slice(0, -1).map((s) => s.code));
    return aStops.filter((s) => bCodes.has(s.code));
  }, [A.sched, B.sched]);

  useEffect(() => {
    if (junction && !junctions.some((s) => s.code === junction)) setJunction("");
    if (!junction && B.sched && junctions.length === 1) setJunction(junctions[0].code);
  }, [junctions, junction, B.sched]);

  const dests = useMemo(() => {
    if (!B.sched || !junction) return [];
    const i = B.sched.stops.findIndex((s) => s.code === junction);
    return i < 0 ? [] : B.sched.stops.slice(i + 1);
  }, [B.sched, junction]);

  useEffect(() => {
    if (dests.length && !dests.some((s) => s.code === dest)) setDest(dests[dests.length - 1].code);
    if (!dests.length) setDest("");
  }, [dests, dest]);

  const jName = nice(junctions.find((s) => s.code === junction)?.name) || "the junction";
  const noCommon = !!(A.sched && B.sched && !junctions.length);
  const ready = A.sched && B.sched && junction && date && !busy;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      const { id } = await watchTrip({
        trainA: aNo,
        trainB: bNo,
        junction,
        destination: dest || undefined,
        junctionDate: date,
        email: email.trim() || undefined,
        transferMin: transfer ? Number(transfer) : undefined,
      });
      go(id);
    } catch (err) {
      setError(String((err as Error)?.message ?? err));
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit} noValidate>
      <div className="field-row">
        <label className="field">
          <span>First train</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            placeholder="12302"
            maxLength={5}
            value={aNo}
            onChange={(e) => setANo(e.target.value.replace(/\D/g, ""))}
            aria-describedby="a-help"
          />
          <small id="a-help" className={A.error ? "err" : ""} aria-live="polite">
            {hint(aNo, A, "The train that might run late")}
          </small>
        </label>
        <label className="field">
          <span>Connecting train</span>
          <input
            inputMode="numeric"
            autoComplete="off"
            placeholder="12533"
            maxLength={5}
            value={bNo}
            onChange={(e) => setBNo(e.target.value.replace(/\D/g, ""))}
            aria-describedby="b-help"
          />
          <small id="b-help" className={B.error ? "err" : ""} aria-live="polite">
            {hint(bNo, B, "The train you must catch")}
          </small>
        </label>
      </div>

      <label className="field">
        <span id="j-label">Change at</span>
        <select aria-labelledby="j-label" value={junction} onChange={(e) => setJunction(e.target.value)} disabled={!junctions.length}>
          <option value="">{A.sched ? (noCommon ? "These trains share no station" : "Pick the station") : "Enter the first train"}</option>
          {junctions.map((s) => (
            <option key={s.code} value={s.code}>
              {nice(s.name)} ({s.code}){s.sta ? ` · arr ${s.sta}` : ""}
            </option>
          ))}
        </select>
        {noCommon && (
          <small className="err">
            No station works: the {nice(B.sched?.trainName)} must stop somewhere after the {nice(A.sched?.trainName)} starts, and before its own last stop.
          </small>
        )}
      </label>

      <div className="field-row">
        <label className="field">
          <span id="d-label">Going to</span>
          <select aria-labelledby="d-label" aria-describedby="d-help" value={dest} onChange={(e) => setDest(e.target.value)} disabled={!dests.length}>
            {!dests.length && <option value="">Pick the change first</option>}
            {dests.map((s) => (
              <option key={s.code} value={s.code}>
                {nice(s.name)} ({s.code})
              </option>
            ))}
          </select>
          <small id="d-help">Starts as the last stop. Used to find other trains there.</small>
        </label>
        <label className="field">
          <span>Date you reach {jName}</span>
          <input type="date" value={date} min={isoIn(-2)} max={isoIn(30)} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>

      <div className="field-row">
        <label className="field">
          <span>Email for alerts (optional)</span>
          <input type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <small>AWS sends one confirmation email first. Click it to get alerts.</small>
        </label>
        <label className="field">
          <span id="t-label">Time to change trains</span>
          <select aria-labelledby="t-label" value={transfer} onChange={(e) => setTransfer(e.target.value)}>
            <option value="">Auto: 5 min same platform, else 15</option>
            <option value="10">10 min</option>
            <option value="20">20 min</option>
            <option value="30">30 min (heavy luggage)</option>
          </select>
        </label>
      </div>

      {error && <p className="notice error">{error}</p>}
      <button className="btn primary" type="submit" disabled={!ready} aria-describedby="submit-help">
        {busy ? (
          <>
            <CircleNotch className="spin" weight="bold" aria-hidden /> Checking both trains with NTES…
          </>
        ) : (
          <>
            Start watching <ArrowRight weight="bold" aria-hidden />
          </>
        )}
      </button>
      {!ready && !busy && (
        <small id="submit-help" className="muted">
          {!A.sched || !B.sched ? "Enter both train numbers first." : !junction ? "Pick where you change trains." : "Pick the date."}
        </small>
      )}
    </form>
  );
}
