import { lazy, Suspense, useEffect, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { CircleNotch, Play } from "@phosphor-icons/react";
import { listReplays, watchTrip, type Replay } from "../lib/api";
import { go } from "../App";
import TripForm from "./TripForm";
import Accuracy from "./Accuracy";

// The map pulls in MapLibre (big), so it loads after the rest of the page.
const FogBoard = lazy(() => import("./FogBoard"));
const hasMapKey = Boolean(import.meta.env.VITE_MAP_KEY);

const ease = [0.16, 1, 0.3, 1] as const;

export default function Home() {
  const reduce = useReducedMotion();
  useEffect(() => {
    document.title = "Fog Mode · Will you make your connection?";
  }, []);
  const fade = (i: number) =>
    reduce ? {} : { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.6, ease, delay: i * 0.06 } };

  return (
    <div className="wrap">
      <nav className="nav">
        <span className="brand">
          Fog <span>Mode</span>
        </span>
        <div className="status">For trips with a change of train</div>
      </nav>

      <main>
      <section className="home-hero">
        <motion.h1 {...fade(0)}>
          Fog makes trains hours late. Know if you'll miss your connection <em>before you reach the platform.</em>
        </motion.h1>
        <motion.p className="lede" {...fade(1)}>
          Tell us your two trains and where you change. Fog Mode follows the first train live, works out when it will really
          arrive, and tells you how likely you are to miss the second one. If it looks bad, you get an email and a list of
          trains that still get you there.
        </motion.p>
      </section>

      {hasMapKey && (
        <Suspense fallback={<div className="board" aria-hidden />}>
          <FogBoard />
        </Suspense>
      )}

      <section className="home-grid">
        <motion.div {...fade(2)}>
          <h2>Replay a real fog night</h2>
          <p className="muted">Recorded from live NTES data in December 2026, played fast so you can watch a whole night in minutes.</p>
          <Replays />
        </motion.div>
        <motion.div {...fade(3)}>
          <h2>Watch your own trip</h2>
          <TripForm />
        </motion.div>
      </section>

      <Accuracy />

      <section className="how">
        <h2>How the estimate works</h2>
        <ol>
          <li>
            <span>
            <b>Where the train is now.</b> Every 10 minutes we read its running status from NTES, the Indian Railways system: how late
            it is and how far it still has to go.
            </span>
          </li>
          <li>
            <span>
            <b>How it is doing today.</b> If it has been losing time since it left, it will probably keep losing time at the same
            rate per km.
            </span>
          </li>
          <li>
            <span>
            <b>How it did before.</b> We look at its last 3 finished runs and how much time it lost on the same stretch of track.
            </span>
          </li>
          <li>
            <span>
            <b>How sure we are.</b> The further away it is, and the more those signals disagree with NTES, the wider the range. That
            range gives the chance of missing your train.
            </span>
          </li>
        </ol>
        <p className="stack">
          Runs on AWS: <span>Lambda</span> <span>EventBridge Scheduler</span> <span>DynamoDB</span> <span>S3</span> <span>SNS</span>{" "}
          <span>AppSync</span> <span>Amplify</span> <span>Amazon Location Service</span>
        </p>
      </section>

      </main>
      <footer className="foot">
        <span>Data: NTES, Indian Railways. Estimates, not promises.</span>
        <a href="https://github.com/Sarcastic-Soul/fog-mode">Source on GitHub</a>
      </footer>
    </div>
  );
}

function Replays() {
  const [items, setItems] = useState<Replay[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [starting, setStarting] = useState<string | null>(null);

  useEffect(() => {
    listReplays()
      .then(setItems)
      .catch((e) => setError(String(e?.message ?? e)));
  }, []);

  async function start(r: Replay) {
    setStarting(r.id);
    setStartError(null);
    try {
      const { id } = await watchTrip({
        trainA: r.trainA,
        trainB: r.trainB,
        junction: r.junction,
        junctionDate: r.junctionDate,
        replay: r.id,
      });
      go(id);
    } catch (e) {
      setStartError(String((e as Error)?.message ?? e));
      setStarting(null);
    }
  }

  if (error) return <p className="notice error">{error}</p>;
  if (!items) return <p className="loading">Loading recordings…</p>;
  if (!items.length) return <p className="muted">No recordings yet.</p>;
  return (
    <>
    {startError && <p className="notice error">{startError}</p>}
    <ul className="replays">
      {items.map((r) => (
        <li key={r.id}>
          <button className="replay" onClick={() => start(r)} disabled={!!starting}>
            <span className="replay-icon" aria-hidden>
              {starting === r.id ? <CircleNotch className="spin" weight="bold" /> : <Play weight="fill" />}
            </span>
            <span>
              <span className="replay-label">{r.label}</span>
              <span className="replay-meta">
                {r.trainA} → {r.trainB} at {r.junction} · {r.speed}× speed
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
    </>
  );
}
