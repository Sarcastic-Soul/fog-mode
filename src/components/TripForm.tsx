import { useEffect, useMemo, useState } from "react";
import { ArrowRight, CircleNotch } from "@phosphor-icons/react";
import { lookupTrain, watchTrip, type Schedule } from "../lib/api";
import { nice, todayIST } from "../lib/format";
import { go } from "../App";

/** Look up a 5-digit train as soon as it is typed. */
function useTrain(no: string) {
  const [sched, setSched] = useState<Schedule | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setSched(null);
    setError(null);
    if (!/^\d{5}$/.test(no)) return;
    let alive = true;
    setLoading(true);
    lookupTrain(no)
      .then((s) => alive && setSched(s))
      .catch((e) => alive && setError(String(e?.message ?? e)))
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
          <small id="a-help" className={A.error ? "err" : ""}>
            {A.loading ? "Looking it up…" : A.error ?? (A.sched ? nice(A.sched.trainName) : "The train that might run late")}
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
          <small id="b-help" className={B.error ? "err" : ""}>
            {B.loading ? "Looking it up…" : B.error ?? (B.sched ? nice(B.sched.trainName) : "The train you must catch")}
          </small>
        </label>
      </div>

      <label className="field">
        <span>Change at</span>
        <select value={junction} onChange={(e) => setJunction(e.target.value)} disabled={!junctions.length}>
          <option value="">{A.sched ? (noCommon ? "These trains share no station" : "Pick the station") : "Enter the first train"}</option>
          {junctions.map((s) => (
            <option key={s.code} value={s.code}>
              {nice(s.name)} ({s.code}){s.sta ? ` · arr ${s.sta}` : ""}
            </option>
          ))}
        </select>
        {noCommon && <small className="err">The {nice(B.sched?.trainName)} doesn't stop at any station on the {nice(A.sched?.trainName)}.</small>}
      </label>

      <div className="field-row">
        <label className="field">
          <span>Going to</span>
          <select value={dest} onChange={(e) => setDest(e.target.value)} disabled={!dests.length}>
            {!dests.length && <option value="">Pick the change first</option>}
            {dests.map((s) => (
              <option key={s.code} value={s.code}>
                {nice(s.name)} ({s.code})
              </option>
            ))}
          </select>
          <small>So we can find other trains there</small>
        </label>
        <label className="field">
          <span>Date you reach {jName}</span>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
      </div>

      <div className="field-row">
        <label className="field">
          <span>Email for alerts (optional)</span>
          <input type="email" autoComplete="email" placeholder="you@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <small>AWS sends one confirmation email first. Click it to get alerts.</small>
        </label>
        <label className="field">
          <span>Time to change trains</span>
          <select value={transfer} onChange={(e) => setTransfer(e.target.value)}>
            <option value="">Auto: 5 min same platform, else 15</option>
            <option value="10">10 min</option>
            <option value="20">20 min</option>
            <option value="30">30 min (heavy luggage)</option>
          </select>
        </label>
      </div>

      {error && <p className="notice error">{error}</p>}
      <button className="btn primary" type="submit" disabled={!ready}>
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
    </form>
  );
}
