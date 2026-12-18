// Where train data comes from: live NTES (with a DynamoDB cache), and S3
// recordings of real NTES responses for replay mode.
//
// Every live running-status response is also saved to S3, so any train the
// app has watched can later be replayed exactly as it happened.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ntes } from "./ntes";
import { FOG_AIRPORTS, latestAt, parseMetars, type FogObs, type RawMetar } from "./fog";
import { parseNtesDate } from "./time";
import {
  parseBetween,
  parseBoard,
  parseRun,
  parseSchedule,
  parseTrainInfo,
  type BetweenTrain,
  type BoardTrain,
  type Run,
  type Schedule,
} from "./parse";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const s3 = new S3Client({});
const TABLE = () => process.env.CACHE_TABLE!;
const BUCKET = () => process.env.REC_BUCKET!;

const HOUR = 3600;
const FOREVER = 30 * 24 * HOUR;

export async function cached<T>(key: string, ttlSec: number, load: () => Promise<T>): Promise<T> {
  const now = Math.floor(Date.now() / 1000);
  const hit = await ddb.send(new GetCommand({ TableName: TABLE(), Key: { pk: key } }));
  if (hit.Item && hit.Item.expiresAt > now) return JSON.parse(hit.Item.body) as T;
  const value = await load();
  await ddb.send(
    new PutCommand({ TableName: TABLE(), Item: { pk: key, body: JSON.stringify(value), expiresAt: now + ttlSec } }),
  );
  return value;
}

/** Read a cached value without loading it. */
export async function peekCache<T>(key: string): Promise<T | null> {
  const hit = await ddb.send(new GetCommand({ TableName: TABLE(), Key: { pk: key } }));
  return hit.Item && hit.Item.expiresAt > Math.floor(Date.now() / 1000) ? (JSON.parse(hit.Item.body) as T) : null;
}

export async function putCache(key: string, value: unknown, ttlSec: number) {
  await ddb.send(
    new PutCommand({ TableName: TABLE(), Item: { pk: key, body: JSON.stringify(value), expiresAt: Math.floor(Date.now() / 1000) + ttlSec } }),
  );
}

// ---------- recordings ----------

const recKey = (kind: string, id: string, at: number) => `rec/${kind}/${id}/${String(at).padStart(14, "0")}.json`;

async function record(kind: string, id: string, raw: unknown, at = Date.now()) {
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET(),
      Key: recKey(kind, id, at),
      Body: JSON.stringify(raw),
      ContentType: "application/json",
    }),
  );
}

/** Latest recording at or before `at` (or the earliest one, if all are later). */
async function recordedAt(kind: string, id: string, at: number): Promise<unknown | null> {
  const prefix = `rec/${kind}/${id}/`;
  let best: string | null = null;
  let earliest: string | null = null;
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET(), Prefix: prefix, ContinuationToken: token }));
    for (const o of res.Contents ?? []) {
      const t = Number(o.Key!.slice(prefix.length, -5));
      if (t <= at && (!best || o.Key! > best)) best = o.Key!;
      if (!earliest || o.Key! < earliest) earliest = o.Key!;
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  best ??= earliest;
  if (!best) return null;
  const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET(), Key: best }));
  return JSON.parse(await obj.Body!.transformToString());
}

/** Time range of recordings for a train run (for building replay scenarios). */
export async function recordingRange(kind: string, id: string): Promise<{ first: number; last: number; count: number } | null> {
  const prefix = `rec/${kind}/${id}/`;
  const times: number[] = [];
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET(), Prefix: prefix, ContinuationToken: token }));
    for (const o of res.Contents ?? []) times.push(Number(o.Key!.slice(prefix.length, -5)));
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return times.length ? { first: Math.min(...times), last: Math.max(...times), count: times.length } : null;
}

// ---------- data access ----------

/** Replay clock: when set, data is read from recordings at this time instead of live NTES. */
export type Clock = { replayAt?: number };

/** Count a hit in a time window (e.g. per minute) and return the new count. Used as a cheap global rate limit. */
export async function countHit(name: string, windowSec: number): Promise<number> {
  const win = Math.floor(Date.now() / 1000 / windowSec);
  const r = await ddb.send(
    new UpdateCommand({
      TableName: TABLE(),
      Key: { pk: `rl:${name}:${win}` },
      UpdateExpression: "ADD n :one SET expiresAt = :exp",
      ExpressionAttributeValues: { ":one": 1, ":exp": (win + 2) * windowSec },
      ReturnValues: "UPDATED_NEW",
    }),
  );
  return Number(r.Attributes?.n ?? 0);
}

export const getSchedule = (trainNo: string): Promise<Schedule> =>
  cached(`schedule:${trainNo}`, 7 * 24 * HOUR, async () => parseSchedule(await ntes.schedule(trainNo)));

export const getTrainInfo = (trainNo: string) =>
  cached(`info:${trainNo}`, HOUR, async () => parseTrainInfo(await ntes.trainInfo(trainNo)));

export async function getRun(trainNo: string, startDate: string, clock: Clock = {}): Promise<Run> {
  const id = `${trainNo}_${startDate}`;
  if (clock.replayAt != null) {
    const raw = await recordedAt("run", id, clock.replayAt);
    if (!raw) throw new Error(`No recording of ${trainNo} (${startDate}) at that time`);
    return parseRun(raw, trainNo, startDate);
  }
  const finished = await cached<Run | null>(`done:${id}`, FOREVER, async () => null);
  if (finished) return finished;
  return cached(`run:${id}`, 4 * 60, async () => {
    const raw = await ntes.liveStatus(trainNo, startDate);
    await record("run", id, raw);
    const run = parseRun(raw, trainNo, startDate);
    if (run.state === "arrived") {
      await ddb.send(
        new PutCommand({
          TableName: TABLE(),
          Item: { pk: `done:${id}`, body: JSON.stringify(run), expiresAt: Math.floor(Date.now() / 1000) + FOREVER },
        }),
      );
    }
    return run;
  });
}

/** Finished recent runs of a train (up to 3), for the history part of the prediction. */
/** Up to 3 finished runs of a train that started before `beforeStartDate` (NTES format). */
export async function getHistory(trainNo: string, beforeStartDate: string): Promise<Run[]> {
  const info = await getTrainInfo(trainNo);
  const before = parseNtesDate(beforeStartDate);
  const past = info.runs
    .filter((r) => r.state === "arrived" && parseNtesDate(r.startDate) < before)
    .slice(0, 3);
  const runs: (Run | null)[] = [];
  for (const r of past) runs.push(await getRun(trainNo, r.startDate).catch(() => null));
  return runs.filter((r): r is Run => r != null && r.state === "arrived");
}

export async function getBoard(station: string, clock: Clock = {}): Promise<BoardTrain[]> {
  if (clock.replayAt != null) {
    const raw = await recordedAt("board", station, clock.replayAt);
    return raw ? parseBoard(raw) : [];
  }
  return cached(`board:${station}`, 8 * 60, async () => {
    const raw = await ntes.stationBoard(station, 4);
    await record("board", station, raw);
    return parseBoard(raw);
  });
}

export const getBetween = (from: string, to: string): Promise<BetweenTrain[]> =>
  cached(`between2:${from}:${to}`, 24 * HOUR, async () => parseBetween(await ntes.trainsBetween(from, to)));

// ---------- fog (airport weather reports) ----------

const METAR_URL = "https://aviationweather.gov/api/data/metar";

async function fetchMetars(hours: number): Promise<RawMetar[]> {
  const url = `${METAR_URL}?ids=${FOG_AIRPORTS.join(",")}&hours=${hours}&format=json`;
  const res = await fetch(url, { headers: { "User-Agent": "fog-mode/1.0 (hackathon project)" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`METAR ${res.status}`);
  return (await res.json()) as RawMetar[];
}

/**
 * Latest fog report from each airport at the clock's time. Live: aviationweather.gov,
 * cached 10 min and recorded to S3. Replay: the recording made at or before that time.
 */
export async function getFog(clock: Clock = {}): Promise<FogObs[]> {
  if (clock.replayAt != null) {
    const raw = (await recordedAt("metar", "north", clock.replayAt)) as RawMetar[] | null;
    return raw ? latestAt(parseMetars(raw), clock.replayAt) : [];
  }
  const raw = await cached<RawMetar[]>("metar:north", 10 * 60, async () => {
    const r = await fetchMetars(3);
    await record("metar", "north", r);
    return r;
  });
  return latestAt(parseMetars(raw), Date.now());
}

// ---------- the "fog tonight" board ----------

/** Train runs that have recordings, e.g. "12302_17-Dec-2026". */
export async function recordedRunIds(): Promise<string[]> {
  const ids: string[] = [];
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET(), Prefix: "rec/run/", Delimiter: "/", ContinuationToken: token }));
    for (const p of r.CommonPrefixes ?? []) ids.push(p.Prefix!.slice("rec/run/".length, -1));
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return ids;
}

/** A run as recorded at `at`, if there is a recording from the 30 minutes before it. */
export async function recordedRunNear(id: string, at: number): Promise<Run | null> {
  const prefix = `rec/run/${id}/`;
  let best: { key: string; t: number } | null = null;
  let token: string | undefined;
  do {
    const res = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET(), Prefix: prefix, ContinuationToken: token }));
    for (const o of res.Contents ?? []) {
      const t = Number(o.Key!.slice(prefix.length, -5));
      if (t <= at && t >= at - 30 * 60_000 && (!best || t > best.t)) best = { key: o.Key!, t };
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  if (!best) return null;
  const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET(), Key: best.key }));
  const [trainNo, startDate] = id.split("_");
  return parseRun(JSON.parse(await obj.Body!.transformToString()), trainNo, startDate);
}

// ---------- web push subscriptions (per trip) ----------

export async function getPushSubs<T>(tripId: string): Promise<T[]> {
  const hit = await ddb.send(new GetCommand({ TableName: TABLE(), Key: { pk: `push:${tripId}` } }));
  return hit.Item ? (JSON.parse(hit.Item.body) as T[]) : [];
}

export async function putPushSubs<T>(tripId: string, subs: T[], expiresAt: number) {
  await ddb.send(new PutCommand({ TableName: TABLE(), Item: { pk: `push:${tripId}`, body: JSON.stringify(subs), expiresAt } }));
}
