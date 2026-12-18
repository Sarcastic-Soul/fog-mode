import type { Schema } from "../../amplify/data/resource";
import { json } from "./format";
import { gql, subscribe, type GqlResult } from "./gql";

export type Trip = Schema["Trip"]["type"];

const TRIP_FIELDS = `id trainA trainB trainAName trainBName junction junctionName destination destinationName
  junctionDate startDateA startDateB mode replayFrom replaySpeed transferMin replayStartedAt status risk
  missChance prediction alternatives timeline lastChecked clockNow alerts message track fog advice actualArrival
  createdAt updatedAt`;

// Shapes written by the fog-engine Lambda (see amplify/lib/predict.ts, trip.ts, handler.ts).
export type Risk = "low" | "medium" | "high" | "missed" | "made";

export interface Advice {
  en: { headline: string; steps: string[] };
  hi: { headline: string; steps: string[] };
  model: string;
  at: number;
}

export interface StayOn {
  kind: "destination" | "catch-b";
  code: string;
  name: string;
  aArr: number;
  bDep: number | null;
  slackMin: number | null;
}

export interface Prediction {
  stayOn?: StayOn[]; // staying on train A instead of changing, when that works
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
  fromStation?: string;
  fromName?: string | null;
  crossMin?: number; // minutes allowed to cross the city to fromStation (0 = the junction)
  vsPlanMin?: number | null; // arrival minus the original plan's arrival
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
  pos?: [number, number] | null; // [lon, lat]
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
  /** Every station on the route with coordinates, as [km, lon, lat] (A: up to the junction; B: junction to destination). */
  path?: [number, number, number][];
}

export interface Timeline {
  a: RunSummary;
  b: RunSummary;
}

export type FogLevel = "dense" | "fog" | "mist" | "clear";

export interface FogObs {
  id: string;
  place: string;
  lon: number;
  lat: number;
  at: number;
  visM: number;
  wx: string | null;
}

export interface FogAhead {
  points: { km: number; visM: number; airport: string; place: string; distKm: number }[];
  kmInFog: number;
  worst: { visM: number; place: string; level: FogLevel; at: number } | null;
}

/** Airport fog reports at the trip's time (see amplify/lib/fog.ts). */
export interface FogReport {
  at: number;
  obs: FogObs[];
  aheadA: FogAhead;
  aheadB: FogAhead | null;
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

function unwrap<T>(res: GqlResult<Record<string, unknown>>, field: string): T {
  if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
  const v = json<T>(res.data?.[field]);
  if (v == null) throw new Error("Empty response from the server");
  return v;
}

export async function lookupTrain(trainNo: string) {
  return unwrap<Schedule>(await gql(`query Q($trainNo: String!) { lookupTrain(trainNo: $trainNo) }`, { trainNo }), "lookupTrain");
}

export async function watchTrip(args: Schema["watchTrip"]["args"]) {
  const q = `mutation M($trainA: String!, $trainB: String!, $junction: String!, $destination: String, $junctionDate: String!,
    $email: String, $transferMin: Int, $replay: String) {
    watchTrip(trainA: $trainA, trainB: $trainB, junction: $junction, destination: $destination, junctionDate: $junctionDate,
      email: $email, transferMin: $transferMin, replay: $replay)
  }`;
  return unwrap<{ id: string }>(await gql(q, args as Record<string, unknown>), "watchTrip");
}

export async function stopTrip(id: string) {
  return unwrap<{ id: string }>(await gql(`mutation M($id: String!) { stopTrip(id: $id) }`, { id }), "stopTrip");
}

export async function subscribePush(tripId: string, subscription: unknown) {
  return unwrap<{ ok: boolean }>(
    await gql(`mutation M($tripId: String!, $subscription: AWSJSON!) { subscribePush(tripId: $tripId, subscription: $subscription) }`, {
      tripId,
      subscription: JSON.stringify(subscription),
    }),
    "subscribePush",
  );
}

export async function getTrip(id: string): Promise<Trip | null> {
  const res = await gql<{ getTrip: Trip | null }>(`query Q($id: ID!) { getTrip(id: $id) { ${TRIP_FIELDS} } }`, { id });
  if (res.errors?.length) throw new Error(res.errors.map((e) => e.message).join("; "));
  return res.data?.getTrip ?? null;
}

/** Calls onTrip on every update to this trip (AppSync subscription). */
export function watchTripUpdates(id: string, onTrip: (t: Trip) => void, onError: (e: unknown) => void) {
  return subscribe<{ onUpdateTrip: Trip | null }>(
    `subscription S($filter: ModelSubscriptionTripFilterInput) { onUpdateTrip(filter: $filter) { ${TRIP_FIELDS} } }`,
    { filter: { id: { eq: id } } },
    (d) => d?.onUpdateTrip && onTrip(d.onUpdateTrip),
    onError,
  );
}

export interface BoardTrain {
  trainNo: string;
  trainName: string;
  delayNow: number | null;
  lastStation: string | null;
  from: string | null;
  to: string | null;
  pos: [number, number];
  path: [number, number][];
}

/** Trains we follow that are running, with the fog airports report, now or at a recorded time. */
export interface FogBoard {
  at: number;
  live: boolean;
  obs: FogObs[];
  trains: BoardTrain[];
}

export async function fogNow(at?: number) {
  return unwrap<FogBoard>(await gql(`query Q($at: Float) { fogNow(at: $at) }`, at == null ? {} : { at }), "fogNow");
}
