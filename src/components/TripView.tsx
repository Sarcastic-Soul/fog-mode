import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { ArrowLeft, ArrowRight, Check, EnvelopeSimple, LinkSimple, Play, X } from "@phosphor-icons/react";
import {
  getTrip,
  stopTrip,
  watchTripUpdates,
  type AlertLog,
  type Alternative,
  type Prediction,
  type Timeline,
  type Trip,
} from "../lib/api";
import { clock, dayLabel, duration, json, MIN, nice, weekday } from "../lib/format";
import { go } from "../App";
import TimeStrip from "./TimeStrip";
import Journey from "./Journey";

const ease = [0.16, 1, 0.3, 1] as const;

export default function TripView({ id }: { id: string }) {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [copied, setCopied] = useState(false);
  const tick = useTick(1000);
  const reduce = useReducedMotion();

  useEffect(() => {
    let alive = true;
    const load = () =>
      getTrip(id)
        .then((t) => {
          if (!alive) return;
          if (!t) setError("We couldn't find this trip. It may have been removed.");
          else setTrip(t);
        })
        .catch((e) => alive && setError(String(e?.message ?? e)));
    load();
    const unsub = watchTripUpdates(id, (t) => alive && setTrip(t), () => {});
    // Backup in case the subscription drops (phones going to sleep, bad station Wi-Fi).
    const poll = window.setInterval(load, 30_000);
    return () => {
      alive = false;
      unsub();
      window.clearInterval(poll);
    };
  }, [id]);

  const p = useMemo(() => json<Prediction>(trip?.prediction), [trip?.prediction]);
  const alts = useMemo(() => json<Alternative[]>(trip?.alternatives) ?? [], [trip?.alternatives]);
  const tl = useMemo(() => json<Timeline>(trip?.timeline), [trip?.timeline]);
  const alerts = useMemo(() => json<AlertLog[]>(trip?.alerts) ?? [], [trip?.alerts]);

  if (error) return <Shell><p className="notice error">{error}</p></Shell>;
  if (!trip) return <Shell><p className="loading">Loading your trip…</p></Shell>;

  const A = shortName(trip.trainAName, trip.trainA);
  const B = shortName(trip.trainBName, trip.trainB);
  const J = nice(trip.junctionName) || trip.junction;
  const replay = trip.mode === "replay";
  const watching = trip.status === "watching";
  // In a replay the clock runs fast; work it out locally so it ticks every second.
  const now =
    replay && trip.replayFrom && trip.replayStartedAt
      ? watching
        ? trip.replayFrom + (tick - trip.replayStartedAt) * (trip.replaySpeed ?? 1)
        : trip.clockNow ?? null
      : tick;
  const chance = p ? Math.round(p.missChance * 100) : null;
  const head = headline(p, A, B, J);

  async function onStop() {
    setStopping(true);
    try {
      await stopTrip(id);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setStopping(false);
    }
  }

  function onCopy() {
    navigator.clipboard?.writeText(window.location.href).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  }

  return (
    <Shell
      status={
        <>
          {watching ? <span className="pulse" /> : <Check weight="bold" />}
          {replay ? (
            <>
              Replay · {trip.replaySpeed}× · {now ? `${dayLabel(now)} ${clock(now)}` : ""}
            </>
          ) : watching ? (
            <>Watching · checked {clock(trip.lastChecked)}</>
          ) : (
            <>Finished · last checked {clock(trip.lastChecked)}</>
          )}
        </>
      }
    >
      <div className="trip-pills" aria-label="Your trip">
        <span className="pill">{trip.trainA} {nice(trip.trainAName)}</span>
        <ArrowRight aria-hidden />
        <span className="pill pill-strong">Change at {J}</span>
        <ArrowRight aria-hidden />
        <span className="pill">{trip.trainB} {nice(trip.trainBName)}</span>
        {trip.destinationName && (
          <>
            <ArrowRight aria-hidden />
            <span className="pill">{nice(trip.destinationName)}</span>
          </>
        )}
      </div>

      {replay && (
        <p className="replay-note">
          <Play weight="fill" aria-hidden /> This is a replay of real NTES data recorded on {dayLabel(trip.replayFrom ?? Date.now())}, played at{" "}
          {trip.replaySpeed}× speed. Fog Mode re-checks every minute, which is every {trip.replaySpeed} minutes of train time.
        </p>
      )}

      <section className="hero">
        <AnimatePresence mode="wait" initial={false}>
          <motion.h1
            key={head.key}
            initial={reduce ? false : { opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -10 }}
            transition={{ duration: 0.45, ease }}
          >
            {head.plain} <em>{head.em}</em>
          </motion.h1>
        </AnimatePresence>
        {chance != null && p && !["missed", "made"].includes(p.risk) && (
          <div className="chance" aria-live="polite">
            <div className="n">{chance}%</div>
            <div className="l">chance of missing it</div>
          </div>
        )}
      </section>

      {trip.message && !(p && ["missed", "made"].includes(p.risk) && !trip.message.startsWith("Could not")) && (
        <p className={`notice${trip.message.startsWith("Could not") ? " error" : ""}`}>{trip.message}</p>
      )}

      {p && <TimeStrip p={p} trainA={A} trainB={B} junction={J} now={now} />}

      <section className="lower">
        <div>
          {p && !p.a.arrived && <Ledger p={p} J={J} />}
          {tl && <Journey run={tl.a} junction={trip.junction} name={A} />}
        </div>

        <div>
          <h2>{trip.destinationName ? <>Trains that still get you to {nice(trip.destinationName)}</> : "Other trains"}</h2>
          <Alternatives p={p} alts={alts} hasDest={!!trip.destination} />
          <div className="actions">
            {watching && (
              <button className="btn" onClick={onStop} disabled={stopping}>
                <X weight="bold" aria-hidden />
                {stopping ? "Stopping…" : "Stop watching"}
              </button>
            )}
            <button className="btn" onClick={onCopy}>
              <LinkSimple weight="bold" aria-hidden />
              {copied ? "Link copied" : "Copy link"}
            </button>
          </div>

          <h2 className="h2-small">
            {replay ? "Alerts (emails are off in replays)" : "Alerts sent"}
          </h2>
          {alerts.length ? (
            <ul className="alerts">
              {[...alerts].reverse().map((a) => (
                <li key={a.at}>
                  <EnvelopeSimple weight="bold" aria-hidden />
                  <div>
                    <span className="mono">{clock(a.at)}</span> {a.text.split("\n")[0].replace(/\b[A-Z]{2,}(?: [A-Z]{2,})+\b/g, (m) => nice(m))}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None yet. We alert when the risk goes up to medium or high.</p>
          )}
        </div>
      </section>
    </Shell>
  );
}

function Shell({ children, status }: { children: React.ReactNode; status?: React.ReactNode }) {
  return (
    <div className="wrap">
      <nav className="nav">
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            go(null);
          }}
        >
          Fog <span>Mode</span>
        </a>
        {status && <div className="status">{status}</div>}
      </nav>
      {children}
      <footer className="foot">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            go(null);
          }}
        >
          <ArrowLeft aria-hidden /> Watch another trip
        </a>
        <span>Data: NTES, Indian Railways. Estimates, not promises.</span>
      </footer>
    </div>
  );
}

function Ledger({ p, J }: { p: Prediction; J: string }) {
  const lateAtJ = Math.round((p.a.predEta - p.a.schArr) / MIN);
  const { momentumMin: m, historyMin: h, historyRuns: n, combinedMin: c, ntesMin } = p.parts;
  const ntesLate = p.a.ntesEta != null ? Math.round((p.a.ntesEta - p.a.schArr) / MIN) : null;
  const both = m != null && h != null;
  const signed = (x: number) => (x >= 0 ? `+${x}` : `${x}`);
  return (
    <div className="block">
      <h2>
        How we got <em>{clock(p.a.predEta)}</em>
      </h2>
      <div className="ledger">
        <div className="row">
          <span>
            {p.a.delayNow > 0 ? "Late right now" : "On time so far"}
            <small>{Math.round(p.a.kmLeft)} km before {J}</small>
          </span>
          <span>{p.a.delayNow} min</span>
        </div>
        <div className="row">
          <span>
            Today's pace
            <small>{m == null ? "Not enough distance covered yet" : m > 0 ? "It keeps losing time today" : "It is holding or making up time"}</small>
          </span>
          <span className="muted">{m == null ? "–" : signed(m)}</span>
        </div>
        <div className="row">
          <span>
            {n ? `Last ${n} runs` : "Past runs"}
            <small>{h == null ? "No finished runs to compare yet" : "Time lost or gained on this same stretch"}</small>
          </span>
          <span className="muted">{h == null ? "–" : signed(h)}</span>
        </div>
        {both && (
          <div className="row">
            <span>We average those two</span>
            <span>{signed(Math.round(c))} min</span>
          </div>
        )}
        {m == null && h == null && ntesMin != null && (
          <div className="row">
            <span>
              Using NTES's estimate<small>Until we have our own signals</small>
            </span>
            <span>{signed(ntesMin)} min</span>
          </div>
        )}
        <div className="row total">
          <span>Late at {J}</span>
          <span>{lateAtJ} min</span>
        </div>
      </div>
      {ntesLate != null && Math.abs(ntesLate - lateAtJ) >= 10 && (
        <p className="muted small">
          NTES expects {ntesLate} min late, which{" "}
          {ntesLate < lateAtJ ? "assumes the train makes up time." : "is more than we expect."}
          {h != null && ntesLate < lateAtJ && h > 0 ? " Its last runs did not." : ""}
        </p>
      )}
    </div>
  );
}

function Alternatives({ p, alts, hasDest }: { p: Prediction | null; alts: Alternative[]; hasDest: boolean }) {
  if (!hasDest) return <p className="muted">Add a destination when you start a trip to see other trains.</p>;
  if (!alts.length) {
    if (!p || p.risk === "low" || p.risk === "made")
      return <p className="muted">You look fine. If the risk goes up, we'll list other trains here.</p>;
    return <p className="muted">No other trains found from here in the next 24 hours.</p>;
  }
  const ready = p ? p.a.predEta + p.transferMin * MIN : null;
  return (
    <ul className="alts">
      {alts.map((a, i) => (
        <li key={a.trainNo + a.schDep} className={a.cancelled ? "cancelled" : ""}>
          <span className="nm">
            {i === 0 && <span className="best">Earliest there · </span>}
            <span className="no">{a.trainNo}</span>
            {nice(a.trainName)}
          </span>
          <span className="when">
            {clock(a.expDep)} → {clock(a.arrDest)}
          </span>
          <span className="meta">
            {[
              `Leaves ${weekday(a.expDep)}`,
              ready ? `about ${duration((a.expDep - ready) / MIN)} after you're ready` : null,
              a.platform ? `Pf ${a.platform}` : null,
              a.live ? (a.delayMin ? `running ${a.delayMin} min late` : "live: on time") : "timetable time",
              a.cancelled ? "cancelled" : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </li>
      ))}
    </ul>
  );
}

function headline(p: Prediction | null, A: string, B: string, J: string) {
  if (!p) return { key: "wait", plain: "Checking the trains", em: "with NTES…" };
  switch (p.risk) {
    case "made":
      return { key: "made", plain: `You made the ${B}.`, em: "Have a good trip." };
    case "missed":
      return p.b.departed && !p.a.arrived
        ? { key: "missed", plain: `The ${B} has left ${J}.`, em: "Other trains are below." }
        : { key: "missed", plain: `You missed the ${B}.`, em: "Other trains are below." };
    case "high":
      return { key: "high", plain: `The ${A} won't reach ${J} in time.`, em: `You'll likely miss the ${B}.` };
    case "medium":
      return { key: "medium", plain: `It's going to be close at ${J}.`, em: `Keep an eye on the ${A}.` };
    default:
      return {
        key: "low",
        plain: `You should make the ${B}.`,
        em: p.slackMin >= 0 ? `About ${duration(p.slackMin)} to spare.` : "",
      };
  }
}

/** "HWH RAJDHANI" → "Rajdhani", "PUSHPAK EXPRESS" → "Pushpak". Short names read better in sentences. */
function shortName(name: string | null | undefined, no: string) {
  if (!name) return no;
  const words = nice(name)
    .split(" ")
    .filter((w) => !/^(Express|Exp|Mail|SF|Superfast|Special|Spl)$/i.test(w) && /[a-z]/.test(w));
  return words.length ? words.join(" ") : nice(name);
}

function useTick(ms: number) {
  const [t, setT] = useState(Date.now());
  useEffect(() => {
    const h = window.setInterval(() => setT(Date.now()), ms);
    return () => window.clearInterval(h);
  }, [ms]);
  return t;
}
