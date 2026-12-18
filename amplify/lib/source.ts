// Where train data comes from: live NTES (with a DynamoDB cache), and S3
// recordings of real NTES responses for replay mode.
//
// Every live running-status response is also saved to S3, so any train the
// app has watched can later be replayed exactly as it happened.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { ntes } from "./ntes";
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

async function cached<T>(key: string, ttlSec: number, load: () => Promise<T>): Promise<T> {
  const now = Math.floor(Date.now() / 1000);
  const hit = await ddb.send(new GetCommand({ TableName: TABLE(), Key: { pk: key } }));
  if (hit.Item && hit.Item.expiresAt > now) return JSON.parse(hit.Item.body) as T;
  const value = await load();
  await ddb.send(
    new PutCommand({ TableName: TABLE(), Item: { pk: key, body: JSON.stringify(value), expiresAt: now + ttlSec } }),
  );
  return value;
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
  cached(`between:${from}:${to}`, 24 * HOUR, async () => parseBetween(await ntes.trainsBetween(from, to)));
