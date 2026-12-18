// The Fog Mode prediction: will train A reach the junction in time for train B?
//
// NTES gives its own expected time, but in fog it is usually optimistic (it
// assumes the train recovers). We combine three signals and show each one:
//   1. delay now           - where train A is and how late it is right now
//   2. today's momentum    - how fast A has been losing time since it started
//   3. recent history      - how much A usually gains or loses on the stretch
//                            still ahead, from its last few finished runs
import type { Run, Stop } from "./parse";
import { MIN } from "./time";

export type Risk = "low" | "medium" | "high" | "missed" | "made";

export interface PredictInput {
  runA: Run;
  runB: Run;
  junction: string;
  history?: Run[]; // finished past runs of train A
  transferMin?: number; // override; otherwise 5 (same platform) or 15
  now?: number; // the current time (replay time in replays); estimates are never earlier than this
}

export interface Prediction {
  junction: string;
  risk: Risk;
  missChance: number; // 0..1
  slackMin: number; // B departs minus (A arrives + transfer); negative = miss
  transferMin: number;
  a: {
    schArr: number;
    ntesEta: number | null;
    predEta: number;
    predLow: number;
    predHigh: number;
    arrived: boolean;
    platform: string | null;
    delayNow: number;
    kmLeft: number;
  };
  b: {
    schDep: number;
    expDep: number;
    departed: boolean;
    platform: string | null;
  };
  parts: {
    momentumMin: number | null; // extra delay expected from today's pace
    historyMin: number | null; // extra delay expected from recent runs
    historyRuns: number;
    ntesMin: number | null; // extra delay NTES expects
    combinedMin: number;
  };
  reasons: string[];
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Standard normal CDF (Abramowitz-Stegun 7.1.26). */
function phi(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

function stopAt(run: Run, code: string): Stop {
  const s = run.stops.find((x) => x.code === code);
  if (!s) throw new Error(`${run.trainNo} does not stop at ${code}`);
  return s;
}

/** Index of the last stop A has reached, or -1. */
function lastReachedIndex(run: Run): number {
  let idx = -1;
  run.stops.forEach((s, i) => {
    if (s.arrived || s.departed) idx = i;
  });
  return idx;
}

/** Delay (minutes) of a finished run at the stop nearest to `km` without going past it. */
function delayNearKm(run: Run, km: number): number | null {
  let best: number | null = null;
  for (const s of run.stops) {
    if (s.km > km) break;
    const d = s.depDelay ?? s.arrDelay;
    if (d != null) best = d;
  }
  return best;
}

export function predict(input: PredictInput): Prediction {
  const { runA, runB, junction } = input;
  const aJ = stopAt(runA, junction);
  const bJ = stopAt(runB, junction);
  const reasons: string[] = [];

  if (aJ.schArr == null) throw new Error(`${runA.trainNo} has no arrival time at ${junction}`);
  const bSchDep = bJ.schDep ?? bJ.schArr;
  if (bSchDep == null) throw new Error(`${runB.trainNo} has no departure time at ${junction}`);

  // ---- Train A at the junction ----
  const reached = lastReachedIndex(runA);
  const lastKm = runA.lastStation != null && runA.kmByCode[runA.lastStation] != null
    ? runA.kmByCode[runA.lastStation]
    : reached >= 0 ? runA.stops[reached].km : 0;
  const kmLeft = Math.max(0, aJ.km - lastKm);
  const src = runA.stops[0];
  const srcDelay = src?.depDelay ?? 0;
  const delayNow = runA.delayNow ?? (reached >= 0 ? runA.stops[reached].depDelay ?? runA.stops[reached].arrDelay ?? 0 : srcDelay);
  const ntesDelayJ = aJ.arrDelay;
  const ntesMin = ntesDelayJ != null ? ntesDelayJ - delayNow : null;

  let momentumMin: number | null = null;
  let historyMin: number | null = null;
  let historyStd = 0;
  const historyRuns = (input.history ?? []).filter((h) => h.stops.some((s) => s.code === junction));

  let predDelay: number;
  let sigmaA: number;

  if (aJ.arrived) {
    predDelay = aJ.arrDelay ?? Math.round(((aJ.arr ?? aJ.schArr) - aJ.schArr) / MIN);
    sigmaA = 0;
    reasons.push(`${runA.trainName} has reached ${aJ.name}.`);
  } else {
    // Today's pace: minutes lost per km since leaving the source.
    if (lastKm >= 40) {
      const rate = clamp((delayNow - srcDelay) / lastKm, -0.05, 0.5);
      momentumMin = Math.round(rate * kmLeft);
    }
    // Recent runs: how the delay changed between here and the junction.
    const changes = historyRuns
      .map((h) => {
        const dHere = delayNearKm(h, lastKm);
        const dJ = stopAt(h, junction).arrDelay;
        return dHere != null && dJ != null ? dJ - dHere : null;
      })
      .filter((x): x is number => x != null);
    if (changes.length) {
      historyMin = Math.round(changes.reduce((a, b) => a + b, 0) / changes.length);
      const mean = historyMin;
      historyStd = Math.sqrt(changes.reduce((a, b) => a + (b - mean) ** 2, 0) / changes.length);
    }

    const signals = [momentumMin, historyMin].filter((x): x is number => x != null);
    const combined = signals.length
      ? signals.reduce((a, b) => a + b, 0) / signals.length
      : ntesMin ?? 0;
    predDelay = Math.max(-10, Math.round(delayNow + combined));

    sigmaA = clamp(8 + 0.05 * kmLeft + 0.5 * historyStd + 0.25 * Math.abs(predDelay - (ntesDelayJ ?? predDelay)), 5, 120);

    reasons.push(
      delayNow > 0
        ? `${runA.trainName} is running ${delayNow} min late, ${Math.round(kmLeft)} km before ${aJ.name}.`
        : `${runA.trainName} is on time so far, ${Math.round(kmLeft)} km before ${aJ.name}.`,
    );
    if (momentumMin != null && momentumMin > 5)
      reasons.push(`Today it has been losing time; at this pace it loses about ${momentumMin} more min.`);
    if (historyMin != null)
      reasons.push(
        historyMin >= 0
          ? `On its last ${changes.length} runs it lost ${historyMin} min on this stretch on average.`
          : `On its last ${changes.length} runs it made up ${-historyMin} min on this stretch on average.`,
      );
    if (ntesDelayJ != null && predDelay - ntesDelayJ > 15)
      reasons.push(`NTES expects only ${ntesDelayJ} min late at ${aJ.name}; that assumes it catches up.`);
  }

  const now = input.now;
  // A train that hasn't arrived can't arrive in the past: NTES data lags, so never predict before "now".
  let predEta = aJ.schArr + predDelay * MIN;
  if (!aJ.arrived && now != null && predEta < now) predEta = now;

  // ---- Train B at the junction ----
  // Same for B: if it hasn't left yet, it leaves no earlier than now.
  let bExpDep = bJ.dep ?? bSchDep;
  if (!bJ.departed && now != null && bExpDep < now) bExpDep = now;
  const bStarted = runB.state === "running" || runB.state === "arrived";
  const sigmaB = bJ.departed ? 0 : bStarted ? 6 : 4;
  const bDelay = Math.round((bExpDep - bSchDep) / MIN);
  if (bDelay > 5 && !bJ.departed) reasons.push(`${runB.trainName} is also expected ${bDelay} min late at ${bJ.name}.`);
  if (runB.notice) reasons.push(`${runB.trainName}: ${runB.notice}`);

  // ---- Connection ----
  const samePlatform = aJ.platform != null && aJ.platform === bJ.platform;
  const transferMin = input.transferMin ?? (samePlatform ? 5 : 15);
  const slackMin = Math.round((bExpDep - predEta) / MIN - transferMin);
  const sigma = Math.sqrt(sigmaA ** 2 + sigmaB ** 2);

  let risk: Risk;
  let missChance: number;
  const cancelled = runA.state === "cancelled" ? runA : runB.state === "cancelled" ? runB : null;
  if (cancelled) {
    missChance = 1;
    risk = "missed";
    reasons.unshift(`NTES says ${cancelled.trainName} is cancelled today.`);
  } else if (bJ.departed && aJ.arrived) {
    // Both happened: decide from actual times.
    missChance = (bJ.dep ?? bExpDep) - (aJ.arr ?? predEta) < transferMin * MIN ? 1 : 0;
    risk = missChance ? "missed" : "made";
  } else if (bJ.departed && !aJ.arrived) {
    missChance = 1;
    risk = "missed";
  } else {
    missChance = sigma === 0 ? (slackMin < 0 ? 1 : 0) : phi(-slackMin / sigma);
    risk = missChance < 0.25 ? "low" : missChance < 0.6 ? "medium" : "high";
  }

  reasons.push(
    slackMin >= 0
      ? `That leaves about ${slackMin} min spare after ${transferMin} min to change${samePlatform ? " (same platform)" : " platforms"}.`
      : `You would be about ${-slackMin} min short, counting ${transferMin} min to change${samePlatform ? " (same platform)" : " platforms"}.`,
  );

  return {
    junction,
    risk,
    missChance: Math.round(missChance * 100) / 100,
    slackMin,
    transferMin,
    a: {
      schArr: aJ.schArr,
      ntesEta: aJ.arr,
      predEta,
      predLow: Math.max(predEta - Math.round(sigmaA) * MIN, aJ.arrived || now == null ? -Infinity : now),
      predHigh: predEta + Math.round(sigmaA) * MIN,
      arrived: aJ.arrived,
      platform: aJ.platform,
      delayNow,
      kmLeft: Math.round(kmLeft),
    },
    b: { schDep: bSchDep, expDep: bExpDep, departed: bJ.departed, platform: bJ.platform },
    parts: {
      momentumMin,
      historyMin,
      historyRuns: historyRuns.length,
      ntesMin,
      combinedMin: predDelay - delayNow,
    },
    reasons,
  };
}

