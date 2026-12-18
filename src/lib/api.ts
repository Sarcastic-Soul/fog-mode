import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";
import { json } from "./format";

export const client = generateClient<Schema>();

export type Trip = Schema["Trip"]["type"];

// Shapes written by the fog-engine Lambda (see amplify/lib/predict.ts, trip.ts, handler.ts).
export type Risk = "low" | "medium" | "high" | "missed" | "made";

export interface Prediction {
  junction: string;
  risk: Risk;
  missChance: number;
  slackMin: number;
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
  b: { schDep: number; expDep: number; departed: boolean; platform: string | null };
  parts: {
    momentumMin: number | null;
    historyMin: number | null;
    historyRuns: number;
    ntesMin: number | null;
    combinedMin: number;
  };
  reasons: string[];
}

export interface Alternative {
  trainNo: string;
  trainName: string;
  schDep: number;
  expDep: number;
  delayMin: number | null;
  platform: string | null;
  arrDest: number;
  live: boolean;
  cancelled: boolean;
}

export interface TimelineStop {
  code: string;
  name: string;
  km: number;
  schArr: number | null;
  schDep: number | null;
  arr: number | null;
  dep: number | null;
  arrDelay: number | null;
  depDelay: number | null;
  arrived: boolean;
  departed: boolean;
  platform: string | null;
}

export interface RunSummary {
  trainNo: string;
  trainName: string;
  state: string;
  position: string | null;
  lastUpdate: number | null;
  lastStation: string | null;
  lastKm: number | null;
  delayNow: number;
  notice: string | null;
  stops: TimelineStop[];
}

export interface Timeline {
  a: RunSummary;
  b: RunSummary;
}

export interface AlertLog {
  at: number;
  risk: Risk;
  text: string;
}

export interface ScheduleStop {
  code: string;
  name: string;
  km: number;
  day: number;
  sta: string | null;
  std: string | null;
}

export interface Schedule {
  trainNo: string;
  trainName: string;
  from: string;
  to: string;
  daysOfRun: string;
  stops: ScheduleStop[];
}

export interface Replay {
  id: string;
  label: string;
  trainA: string;
  trainB: string;
  junction: string;
  junctionDate: string;
  speed: number;
}

function unwrap<T>(res: { data?: unknown; errors?: { message: string }[] }): T {
  if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
  const v = json<T>(res.data);
  if (v == null) throw new Error("Empty response from the server");
  return v;
}

export async function lookupTrain(trainNo: string) {
  return unwrap<Schedule>(await client.queries.lookupTrain({ trainNo }));
}

export async function listReplays() {
  return unwrap<Replay[]>(await client.queries.listReplays());
}

export async function watchTrip(args: Schema["watchTrip"]["args"]) {
  return unwrap<{ id: string }>(await client.mutations.watchTrip(args));
}

export async function stopTrip(id: string) {
  return unwrap<{ id: string }>(await client.mutations.stopTrip({ id }));
}

export async function getTrip(id: string) {
  const { data, errors } = await client.models.Trip.get({ id });
  if (errors?.length) throw new Error(errors.map((e) => e.message).join("; "));
  return data;
}

/** Calls onTrip on every update to this trip (AppSync subscription). */
export function watchTripUpdates(id: string, onTrip: (t: Trip) => void, onError: (e: unknown) => void) {
  const sub = client.models.Trip.onUpdate({ filter: { id: { eq: id } } }).subscribe({
    next: onTrip,
    error: onError,
  });
  return () => sub.unsubscribe();
}
