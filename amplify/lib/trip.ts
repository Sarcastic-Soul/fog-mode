// Work out which runs of train A and train B the traveller is on, from the
// timetables and one date: the day train A reaches the junction.
import type { BetweenTrain, BoardTrain, Run, Schedule, Stop } from "./parse";
import { MIN, addDays, formatNtesDate, fromIsoDate, isoDate, istParts, parseClockNear } from "./time";

const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

function runsOn(daysOfRun: string, epoch: number): boolean {
  const days = daysOfRun.toLowerCase();
  if (!days || days.includes("daily")) return true;
  return days.split(/[,\s]+/).includes(WEEKDAYS[istParts(epoch).weekday]);
}

function clockToMin(hhmm: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

export interface TripPlan {
  trainA: string;
  trainB: string;
  junction: string;
  junctionName: string;
  startDateA: string; // NTES format
  startDateB: string;
  aSchArr: number; // epoch
  bSchDep: number;
  plannedBufferMin: number;
}

/**
 * @param junctionDate ISO date ("2026-12-17") on which train A is scheduled to reach the junction
 */
export function planTrip(schedA: Schedule, schedB: Schedule, junction: string, junctionDate: string): TripPlan {
  const aStop = schedA.stops.find((s) => s.code === junction);
  const bStop = schedB.stops.find((s) => s.code === junction);
  if (!aStop) throw new Error(`Train ${schedA.trainNo} does not stop at ${junction}`);
  if (!bStop) throw new Error(`Train ${schedB.trainNo} does not stop at ${junction}`);
  const aMin = clockToMin(aStop.sta ?? aStop.std);
  const bMin = clockToMin(bStop.std ?? bStop.sta);
  if (aMin == null) throw new Error(`No arrival time for ${schedA.trainNo} at ${junction}`);
  if (bMin == null) throw new Error(`No departure time for ${schedB.trainNo} at ${junction}`);

  const dayJ = fromIsoDate(junctionDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(junctionDate) || Number.isNaN(dayJ) || isoDate(dayJ) !== junctionDate)
    throw new Error(`"${junctionDate}" is not a real date`);
  const startA = addDays(dayJ, -(aStop.day - 1));
  const aSchArr = dayJ + aMin * MIN;
  if (!runsOn(schedA.daysOfRun, startA))
    throw new Error(`${schedA.trainNo} doesn't reach ${aStop.name} on ${junctionDate}. It runs on: ${schedA.daysOfRun}`);

  // First run of B that leaves the junction after A is due, within 3 days.
  for (let k = 0; k <= 3; k++) {
    const dayBJ = addDays(dayJ, k);
    const bSchDep = dayBJ + bMin * MIN;
    const startB = addDays(dayBJ, -(bStop.day - 1));
    if (bSchDep >= aSchArr && runsOn(schedB.daysOfRun, startB)) {
      if (bSchDep - aSchArr > 12 * 60 * MIN)
        throw new Error(`The next ${schedB.trainNo} leaves ${aStop.name} more than 12 hours after ${schedA.trainNo} arrives. That's not a tight connection.`);
      return {
        trainA: schedA.trainNo,
        trainB: schedB.trainNo,
        junction,
        junctionName: aStop.name,
        startDateA: formatNtesDate(startA),
        startDateB: formatNtesDate(startB),
        aSchArr,
        bSchDep,
        plannedBufferMin: Math.round((bSchDep - aSchArr) / MIN),
      };
    }
  }
  throw new Error(`No run of ${schedB.trainNo} leaves ${junction} after ${schedA.trainNo} arrives`);
}

export interface Alternative {
  /** Station it leaves from: the junction, or another station in the same city. */
  fromStation: string;
  fromName: string | null;
  /** Minutes allowed to get across the city to that station (0 at the junction). */
  crossMin: number;
  trainNo: string;
  trainName: string;
  schDep: number;
  expDep: number;
  delayMin: number | null;
  platform: string | null;
  arrDest: number; // estimate at the destination
  live: boolean; // true when the time comes from the live station board
  cancelled: boolean;
}

/**
 * Time to allow to get from the junction to another station in the same city (NTES lists
 * trains from the whole city: New Delhi, Old Delhi, Nizamuddin, Anand Vihar...). A cab or
 * the metro usually takes 30–60 min at night; we allow an hour.
 */
export const CROSS_CITY_MIN = 60;

/** Other trains to the destination that you can still catch, from the junction or elsewhere in the city. */
export function findAlternatives(opts: {
  between: BetweenTrain[];
  board: BoardTrain[]; // live departures at the junction
  junction: string;
  readyAt: number; // when the traveller can board at the junction (A arrival + transfer)
  exclude?: string[];
  limit?: number;
}): Alternative[] {
  const { between, board, junction } = opts;
  const out: Alternative[] = [];
  for (const t of between) {
    if (opts.exclude?.includes(t.trainNo)) continue;
    const here = t.fromStation === junction;
    const crossMin = here ? 0 : CROSS_CITY_MIN;
    const readyAt = opts.readyAt + crossMin * MIN;
    // The live board is the junction's; for other stations we only have the timetable.
    const live = here ? board.find((b) => b.trainNo === t.trainNo && b.schDep != null && !b.cancelled) : undefined;
    const cancelledLive = here && board.some((b) => b.trainNo === t.trainNo && b.cancelled);
    let schDep: number | null = null;
    let expDep: number | null = null;
    if (live?.schDep) {
      schDep = live.schDep;
      expDep = live.expDep ?? live.schDep;
    } else {
      // Next timetable departure at or after readyAt (within 24 h).
      const first = parseClockNear(t.dep, readyAt);
      for (const cand of first == null ? [] : [first, first + 24 * 60 * MIN]) {
        if (cand >= readyAt && runsOn(t.daysOfRun, cand)) {
          schDep = expDep = cand;
          break;
        }
      }
    }
    if (schDep == null || expDep == null || expDep < readyAt || expDep > readyAt + 24 * 60 * MIN) continue;
    const delayMin = live ? Math.round((expDep - schDep) / MIN) : null;
    out.push({
      fromStation: t.fromStation,
      fromName: t.fromName ?? null,
      crossMin,
      trainNo: t.trainNo,
      trainName: t.trainName,
      schDep,
      expDep,
      delayMin,
      platform: live?.platform ?? null,
      arrDest: expDep + t.travelMin * MIN,
      live: Boolean(live),
      cancelled: cancelledLive,
    });
  }
  // NTES sometimes lists one service under two numbers (12055 / 14355): keep one.
  const seen = new Set<string>();
  return out
    .filter((a) => !a.cancelled)
    .sort((a, b) => a.arrDest - b.arrDest || a.crossMin - b.crossMin)
    .filter((a) => {
      const k = `${a.fromStation}|${a.expDep}|${a.arrDest}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    })
    .slice(0, opts.limit ?? 6);
}

/**
 * Staying on train A instead of changing at the junction:
 * - "destination": A itself goes on to the destination.
 * - "catch-b": A reaches a later stop on B's route in time to board B there.
 * A's time at a later stop = its timetable time plus the delay we expect at the junction
 * (a simple carry-over; delay rarely shrinks much over a few stops in fog).
 * B's time = NTES's expected departure, or timetable if NTES has none.
 */
export interface StayOn {
  kind: "destination" | "catch-b";
  code: string;
  name: string;
  aArr: number; // expected arrival of A there
  bDep: number | null; // expected departure of B there (catch-b only)
  slackMin: number | null;
}

export function stayOnOptions(opts: {
  runA: Run;
  runB: Run;
  junction: string;
  destination: string | null;
  aDelayMin: number; // expected delay of A at the junction
  transferMin: number;
  now: number;
}): StayOn[] {
  const { runA, runB, junction, destination, aDelayMin, transferMin, now } = opts;
  const jA = runA.stops.findIndex((s) => s.code === junction);
  const jB = runB.stops.findIndex((s) => s.code === junction);
  if (jA < 0 || jB < 0) return [];
  const aEta = (s: Stop) => (s.arrived && s.arr != null ? s.arr : s.schArr != null ? Math.max(s.schArr + aDelayMin * MIN, now) : null);
  const out: StayOn[] = [];
  const laterA = runA.stops.slice(jA + 1);
  if (destination) {
    const d = laterA.find((s) => s.code === destination);
    const t = d && aEta(d);
    if (d && t != null) out.push({ kind: "destination", code: d.code, name: d.name, aArr: t, bDep: null, slackMin: null });
  }
  for (const sb of runB.stops.slice(jB + 1)) {
    if (sb.departed || sb.schDep == null) continue;
    const sa = laterA.find((s) => s.code === sb.code);
    const t = sa && aEta(sa);
    if (!sa || t == null) continue;
    const bDep = sb.dep ?? sb.schDep;
    const slack = Math.round((bDep - t) / MIN - transferMin);
    if (slack >= 0) {
      out.push({ kind: "catch-b", code: sb.code, name: sb.name, aArr: t, bDep, slackMin: slack });
      break; // the first place it works is the one to tell people about
    }
  }
  return out;
}
