// Work out which runs of train A and train B the traveller is on, from the
// timetables and one date: the day train A reaches the junction.
import type { BetweenTrain, BoardTrain, Schedule } from "./parse";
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

/** Other trains from the junction to the destination that you can still catch. */
export function findAlternatives(opts: {
  between: BetweenTrain[];
  board: BoardTrain[];
  junction: string;
  readyAt: number; // when the traveller can board (A arrival + transfer)
  exclude?: string[];
  limit?: number;
}): Alternative[] {
  const { between, board, junction, readyAt } = opts;
  const out: Alternative[] = [];
  for (const t of between) {
    if (t.fromStation !== junction || opts.exclude?.includes(t.trainNo)) continue;
    const live = board.find((b) => b.trainNo === t.trainNo && b.schDep != null && !b.cancelled);
    const cancelledLive = board.some((b) => b.trainNo === t.trainNo && b.cancelled);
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
  return out
    .filter((a) => !a.cancelled)
    .sort((a, b) => a.arrDest - b.arrDest)
    .slice(0, opts.limit ?? 5);
}
