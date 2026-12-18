// Turn raw NTES responses into small, typed objects the rest of the app uses.
import { MIN, parseClockNear, parseDayMonTime, parseDelay, parseNtesDate } from "./time";

export interface Stop {
  code: string;
  name: string;
  km: number;
  schArr: number | null; // scheduled (epoch ms)
  schDep: number | null;
  arr: number | null; // actual if arrived, else NTES expected
  dep: number | null;
  arrDelay: number | null; // minutes
  depDelay: number | null;
  arrived: boolean;
  departed: boolean;
  platform: string | null;
}

export type RunState = "not_started" | "running" | "arrived" | "cancelled";

export interface Run {
  trainNo: string;
  trainName: string;
  startDate: string; // "17-Dec-2026"
  state: RunState;
  position: string; // "Departed from CHAMROLA(CMR) at 22:44 17-Dec"
  lastUpdate: number | null;
  lastStation: string | null; // code of the last station reported (may be a non-stop station)
  delayNow: number | null; // minutes, at lastStation
  notice: string | null; // rescheduled / diverted message
  stops: Stop[];
  /** km from source for every station on the route, including non-stop ones */
  kmByCode: Record<string, number>;
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function parseRun(raw: any, trainNo: string, startDate: string): Run {
  const ref = parseNtesDate(startDate) + 12 * 60 * MIN;
  const kmByCode: Record<string, number> = {};
  const stops: Stop[] = (raw?.STNS ?? []).map((s: any): Stop => {
    kmByCode[s.SC] = Number(s.DIST) || 0;
    for (const w of s.WTTSTNS ?? []) kmByCode[w.SC] = Number(w.DIST) || 0;
    return {
      code: s.SC,
      name: s.SN,
      km: Number(s.DIST) || 0,
      schArr: parseDayMonTime(s.STA, ref),
      schDep: parseDayMonTime(s.STD, ref),
      arr: parseDayMonTime(s.ETA, ref),
      dep: parseDayMonTime(s.ETD, ref),
      arrDelay: parseDelay(s.DARR),
      depDelay: parseDelay(s.DDEP),
      arrived: Boolean(s.ISA),
      departed: Boolean(s.ISD),
      platform: str(s.PF) || null,
    };
  });

  const ldel = Number(raw?.LDEL);
  const cancelled = Number(raw?.ISCANCEL) === 1;
  const state: RunState = cancelled
    ? "cancelled"
    : raw?.isArrDSTN || Number(raw?.TRUNST) === 2
      ? "arrived"
      : stops.some((s) => s.departed || s.arrived)
        ? "running"
        : "not_started";

  return {
    trainNo,
    trainName: str(raw?.TNM),
    startDate,
    state,
    position: str(raw?.CPOS),
    lastUpdate: parseLTime(str(raw?.LTIME)),
    lastStation: str(raw?.LSTN) || null,
    delayNow: Number.isFinite(ldel) && str(raw?.LDEL) !== "" ? ldel : null,
    notice: str(raw?.EXCP).replace(/^\[|\]$/g, "") || null,
    stops,
    kmByCode,
  };
}

/** "17-Dec-2026 22:44" -> epoch */
function parseLTime(s: string): number | null {
  const m = /^(\d{1,2}-[A-Za-z]{3}-\d{4})\s+(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return null;
  return parseNtesDate(m[1]) + (Number(m[2]) * 60 + Number(m[3])) * MIN;
}

export interface ScheduleStop {
  code: string;
  name: string;
  km: number;
  day: number; // 1 = the day the train starts from its source
  sta: string | null; // "21:30"
  std: string | null;
  haltMin: number;
}

export interface Schedule {
  trainNo: string;
  trainName: string;
  from: string;
  to: string;
  daysOfRun: string;
  stops: ScheduleStop[];
}

export function parseSchedule(raw: any): Schedule {
  return {
    trainNo: str(raw?.TrainNumber),
    trainName: str(raw?.TrainName),
    from: str(raw?.Source),
    to: str(raw?.Destination),
    daysOfRun: str(raw?.DaysOfRun),
    stops: (raw?.stations ?? []).map((s: any) => ({
      code: s.StationCode,
      name: s.StationName,
      km: Number(s.Distance) || 0,
      day: Number(s.Day) || 1,
      sta: str(s.STA) || null,
      std: str(s.STD) || null,
      haltMin: Number(s.Halt) || 0,
    })),
  };
}

export interface RunInstance {
  startDate: string;
  state: "not_started" | "running" | "arrived";
  position: string;
  notice: string | null;
}

export function parseTrainInfo(raw: any): { trainName: string; runs: RunInstance[] } {
  return {
    trainName: str(raw?.TrainName),
    runs: (raw?.vInstanceList ?? []).map((r: any) => ({
      startDate: str(r.startDate),
      state: r.trainStatus === 2 ? "arrived" : r.trainStatus === 1 ? "running" : "not_started",
      position: str(r.trainPosition),
      notice: str(r.excpMsg).replace(/^\[|\]$/g, "") || null,
    })),
  };
}

export interface BoardTrain {
  trainNo: string;
  trainName: string;
  from: string;
  to: string;
  startDate: string;
  schArr: number | null;
  schDep: number | null;
  expArr: number | null;
  expDep: number | null;
  arrDelay: number | null;
  depDelay: number | null;
  platform: string | null;
  cancelled: boolean;
}

export function parseBoard(raw: any): BoardTrain[] {
  return (raw?.TrainsAtStation ?? []).map((t: any): BoardTrain => {
    const ref = parseNtesDate(t.StartDate) + 12 * 60 * MIN;
    const schArr = parseDayMonTime(t.STA, ref);
    const schDep = parseDayMonTime(t.STD, ref);
    return {
      trainNo: t.TrainNumber,
      trainName: t.TrainName,
      from: t.Source,
      to: t.Destination,
      startDate: t.StartDate,
      schArr,
      schDep,
      expArr: schArr ? parseClockNear(t.ETA, schArr) : null,
      expDep: schDep ? parseClockNear(t.ETD, schDep) : null,
      arrDelay: parseDelay(t.DelayArr),
      depDelay: parseDelay(t.DelayDep),
      platform: str(t.Platform) || null,
      cancelled: Number(t.Cancel) === 1 || Number(t.DepCancelFlag) === 1,
    };
  });
}

export interface BetweenTrain {
  trainNo: string;
  trainName: string;
  fromStation: string;
  fromName?: string; // "KANPUR CENTRAL"
  toStation: string;
  dep: string; // "00:40" at fromStation
  arr: string; // "13:30" at toStation
  travelMin: number;
  daysOfRun: string;
}

export function parseBetween(raw: any): BetweenTrain[] {
  return (raw?.Trains ?? []).map((t: any) => ({
    trainNo: t.TrainNumber,
    trainName: t.TrainName,
    fromStation: t.FromStation,
    fromName: str(t.FromStationName) || undefined,
    toStation: t.toStation,
    dep: t.DepTimeFrom,
    arr: t.ArrTimeTo,
    travelMin: parseDelay(t.TravelTime) ?? 0,
    daysOfRun: str(t.DayOfRun),
  }));
}
