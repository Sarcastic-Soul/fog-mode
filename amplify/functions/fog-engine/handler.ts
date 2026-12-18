// fog-engine: the one Lambda behind Fog Mode.
//   - AppSync resolver: lookupTrain, watchTrip, stopTrip, listReplays
//   - EventBridge Scheduler target: { action: "check", tripId } every few minutes per trip
//   - EventBridge rule every 10 min: record watchlist trains for replay
import { createHash, randomUUID } from "node:crypto";
import type { Context } from "aws-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { CreateScheduleCommand, DeleteScheduleCommand, ListSchedulesCommand, SchedulerClient } from "@aws-sdk/client-scheduler";
import { PublishCommand, SNSClient, SubscribeCommand } from "@aws-sdk/client-sns";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { env } from "$amplify/env/fog-engine";
import type { Schema } from "../../data/resource";
import { cached, countHit, getBetween, getBoard, getFog, getHistory, getPushSubs, getRun, getSchedule, getTrainInfo, peekCache, putCache, putPushSubs, recordedRunIds, recordedRunNear, type Clock } from "../../lib/source";
import { parseSubscription, sendPush, type PushSub } from "../../lib/push";
import { writeAdvice } from "../../lib/advice";
import { fogAhead, stationPos } from "../../lib/fog";
import { predict, type Prediction, type Risk } from "../../lib/predict";
import { findAlternatives, stayOnOptions, planTrip, type StayOn } from "../../lib/trip";
import { MIN, fmtClock, fmtDuration, formatNtesDate, parseNtesDate } from "../../lib/time";
import type { Run } from "../../lib/parse";
import { SCENARIOS } from "../../lib/scenarios";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const scheduler = new SchedulerClient({});
const sns = new SNSClient({});
const lambda = new LambdaClient({});

type Trip = Schema["Trip"]["type"];

const RISK_ORDER: Record<string, number> = { low: 0, made: 0, medium: 1, high: 2, missed: 3 };

// Guards for the public API (anyone with the site can call it).
const MAX_ACTIVE_TRIPS = 25; // schedules running at once
const MAX_NEW_TRIPS_PER_MIN = 10;
const MAX_LOOKUPS_PER_MIN = 60;
const TRIP_TTL_DAYS = 21;
const TRAIN_RE = /^\d{5}$/;
const STATION_RE = /^[A-Z]{1,5}$/;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[A-Za-z]{2,}$/;

class UserError extends Error {}

async function activeTrips(): Promise<number> {
  let n = 0;
  let token: string | undefined;
  do {
    const r = await scheduler.send(new ListSchedulesCommand({ NamePrefix: "fog-", NextToken: token, MaxResults: 100 }));
    n += r.Schedules?.length ?? 0;
    token = r.NextToken;
  } while (token && n <= MAX_ACTIVE_TRIPS);
  return n;
}

// ---------------- entry point ----------------

export const handler = async (event: any, context: Context) => {
  const field = event?.fieldName ?? event?.info?.fieldName;
  if (field) return resolve(field, event.arguments ?? {}, context);
  if (event?.action === "check") return checkTrip(event.tripId);
  if (event?.action === "advice") return adviceFor(event.tripId, event.facts, event.version, event.cacheKey ?? null);
  if (event?.source === "aws.events" || event?.["detail-type"] === "Scheduled Event") return recordWatchlist();
  throw new Error("unknown event");
};

async function resolve(field: string, args: any, context: Context) {
  switch (field) {
    case "lookupTrain":
      return lookupTrain(String(args.trainNo).trim());
    case "watchTrip":
      return watchTrip(args, context);
    case "stopTrip":
      return stopTrip(args.id);
    case "listReplays":
      return listReplays();
    case "subscribePush":
      return subscribePush(String(args.tripId ?? ""), args.subscription);
    case "fogNow":
      return fogNow(args.at == null ? null : Number(args.at));
    default:
      throw new Error(`unknown field ${field}`);
  }
}

// ---------------- resolvers ----------------

async function lookupTrain(trainNo: string) {
  if (!TRAIN_RE.test(trainNo)) throw new UserError("Train number should be 5 digits");
  if ((await countHit("lookup", 60)) > MAX_LOOKUPS_PER_MIN) throw new UserError("Too many lookups right now. Try again in a minute.");
  const s = await getSchedule(trainNo);
  if (!s.stops.length) throw new Error(`No timetable found for ${trainNo}`);
  return s;
}

async function watchTrip(args: any, context: Context) {
  let { trainA, trainB, junction, destination, junctionDate } = args as Record<string, string>;
  let mode: "live" | "replay" = "live";
  let replayFrom: number | null = null;
  let replaySpeed: number | null = null;

  if (args.replay) {
    const sc = SCENARIOS.find((x) => x.id === args.replay);
    if (!sc) throw new UserError("Unknown replay");
    ({ trainA, trainB, junction, junctionDate } = sc);
    destination = sc.destination ?? "";
    mode = "replay";
    replayFrom = sc.from;
    replaySpeed = sc.speed;
  }

  // Validate before doing anything that costs money or calls NTES.
  trainA = String(trainA ?? "").trim();
  trainB = String(trainB ?? "").trim();
  junction = String(junction ?? "").trim().toUpperCase();
  destination = String(destination ?? "").trim().toUpperCase();
  junctionDate = String(junctionDate ?? "").trim();
  if (!TRAIN_RE.test(trainA) || !TRAIN_RE.test(trainB)) throw new UserError("Train numbers should be 5 digits");
  if (trainA === trainB) throw new UserError("Pick two different trains");
  if (!STATION_RE.test(junction) || (destination && !STATION_RE.test(destination))) throw new UserError("Unknown station code");
  const jDay = Date.parse(`${junctionDate}T00:00:00+05:30`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(junctionDate) || Number.isNaN(jDay)) throw new UserError("Date should look like 2026-12-18");
  if (mode === "live" && (jDay < Date.now() - 3 * 1440 * MIN || jDay > Date.now() + 30 * 1440 * MIN))
    throw new UserError("Pick a date from the last 2 days to the next 30 days");
  const email = args.email ? String(args.email).trim() : "";
  if (email && (email.length > 254 || !EMAIL_RE.test(email))) throw new UserError("That email address doesn't look right");
  const transferMin = args.transferMin == null ? null : Math.round(Number(args.transferMin));
  if (transferMin != null && !(transferMin >= 0 && transferMin <= 120)) throw new UserError("Change time should be 0 to 120 min");

  if ((await countHit("watch", 60)) > MAX_NEW_TRIPS_PER_MIN)
    throw new UserError("Lots of people are starting trips right now. Try again in a minute.");
  if ((await activeTrips()) >= MAX_ACTIVE_TRIPS)
    throw new UserError("Fog Mode is watching as many trips as it can right now. Try again a little later, or try a replay.");

  const sA = await getSchedule(trainA);
  const sB = await getSchedule(trainB);
  const plan = planTrip(sA, sB, junction, junctionDate);
  const destStop = destination ? sB.stops.find((s) => s.code === destination) : undefined;
  if (destination && !destStop) throw new UserError(`Train ${trainB} doesn't stop at ${destination}`);
  const endsAt =
    mode === "replay"
      ? Date.now() + 90 * MIN
      : Math.min(plan.bSchDep + 6 * 60 * MIN, Date.now() + 3 * 24 * 60 * MIN);
  if (endsAt <= Date.now() + 5 * MIN) throw new UserError("That connection is already over. Pick a later date, or try a replay.");
  const id = randomUUID();

  const { errors } = await client.models.Trip.create({
    id,
    trainA,
    trainB,
    trainAName: sA.trainName,
    trainBName: sB.trainName,
    junction,
    junctionName: plan.junctionName,
    destination: destination || null,
    destinationName: destStop?.name ?? null,
    junctionDate,
    startDateA: plan.startDateA,
    startDateB: plan.startDateB,
    mode,
    replayFrom,
    replaySpeed,
    replayStartedAt: mode === "replay" ? Date.now() : null,
    transferMin,
    status: "watching",
    alerts: JSON.stringify([]),
    track: JSON.stringify([]),
    ttl: Math.floor(Date.now() / 1000) + TRIP_TTL_DAYS * 86400,
  });
  if (errors?.length) throw new Error(errors.map((e) => e.message).join("; "));

  // One schedule per trip; it deletes itself when it ends.
  const fnArn = context.invokedFunctionArn.split(":").slice(0, 7).join(":");
  try {
  await scheduler.send(
    new CreateScheduleCommand({
      Name: scheduleName(id),
      ScheduleExpression: mode === "replay" ? "rate(1 minute)" : "rate(10 minutes)",
      FlexibleTimeWindow: { Mode: "OFF" },
      EndDate: new Date(endsAt),
      ActionAfterCompletion: "DELETE",
      Target: {
        Arn: fnArn,
        RoleArn: process.env.SCHEDULER_ROLE_ARN,
        Input: JSON.stringify({ action: "check", tripId: id }),
        RetryPolicy: { MaximumRetryAttempts: 1 },
      },
    }),
  );
  } catch (e) {
    // Don't leave a trip that says "watching" with nothing watching it.
    await client.models.Trip.update({ id, status: "done", message: "Could not start watching this trip." });
    throw e;
  }

  // Email alerts (live only). A bad address must not break the trip, so this comes last and can fail quietly.
  let emailNote: string | null = null;
  if (email && mode === "live") {
    try {
      await sns.send(
        new SubscribeCommand({
          TopicArn: process.env.ALERT_TOPIC_ARN,
          Protocol: "email",
          Endpoint: email,
          Attributes: { FilterPolicy: JSON.stringify({ tripId: [id] }) },
        }),
      );
      emailNote = "Check your inbox: AWS sent a confirmation email. Click it to get alerts.";
    } catch (e) {
      console.error("subscribe failed", e);
      emailNote = "We couldn't set up email alerts for that address. The trip is still being watched here.";
    }
  }

  // The first check runs now so the trip page opens with an estimate; its advice (~10 s of
  // Bedrock) is written by a separate run of this function so the button answers quickly.
  await checkTrip(id, emailNote, context.invokedFunctionArn);
  return { id };
}

/** Write "What should I do?" for a trip, unless a newer alert has replaced the one it was for. */
async function adviceFor(tripId: string, facts: Parameters<typeof writeAdvice>[0], version: number, cacheKey: string | null = null) {
  const advice = await writeAdvice(facts).catch((e) => {
    console.error("advice failed", (e as Error).message);
    return null;
  });
  if (!advice) return;
  if (cacheKey) await putCache(cacheKey, advice, 60 * 24 * 3600).catch(() => {});
  const { data: trip } = await client.models.Trip.get({ id: tripId });
  if (!trip || ((parseJson(trip.alerts) as unknown[] | null) ?? []).length !== version) return;
  await client.models.Trip.update({ id: tripId, advice: JSON.stringify(advice) });
}

async function stopTrip(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(String(id))) throw new UserError("Unknown trip");
  const { data: trip } = await client.models.Trip.get({ id });
  if (!trip) throw new UserError("Unknown trip");
  if (trip.status === "watching") await client.models.Trip.update({ id, status: "done", message: "Stopped by you." });
  await deleteSchedule(id);
  return { id };
}

async function listReplays() {
  return SCENARIOS.map(({ id, label, trainA, trainB, junction, junctionDate, speed }) => ({
    id,
    label,
    trainA,
    trainB,
    junction,
    junctionDate,
    speed,
  }));
}

// ---------------- phone / desktop notifications ----------------

const SITE = "https://main.ddw1ldnllfxj1.amplifyapp.com";
const MAX_PUSH_PER_TRIP = 5;

async function subscribePush(tripId: string, raw: unknown) {
  if (!/^[0-9a-f-]{36}$/.test(tripId)) throw new UserError("Unknown trip");
  const sub = parseSubscription(raw);
  if (!sub) throw new UserError("This browser's push service isn't supported");
  if ((await countHit("push", 60)) > 30) throw new UserError("Too many requests right now. Try again in a minute.");
  const { data: trip } = await client.models.Trip.get({ id: tripId });
  if (!trip || trip.status !== "watching") throw new UserError("This trip isn't being watched any more");
  const subs = (await getPushSubs<PushSub>(tripId)).filter((s) => s.endpoint !== sub.endpoint);
  subs.push(sub);
  await putPushSubs(tripId, subs.slice(-MAX_PUSH_PER_TRIP), trip.ttl ?? Math.floor(Date.now() / 1000) + TRIP_TTL_DAYS * 86400);
  // A first message right away, so people see it works.
  await sendPush([sub], {
    title: "Fog Mode alerts are on",
    body: `We'll tell you here if your ${trip.junctionName ?? trip.junction} connection is at risk.`,
    url: `${SITE}/?trip=${tripId}`,
    tag: `fog-${tripId}-on`,
  });
  return { ok: true };
}

async function notifyDevices(trip: Trip, p: Prediction, text: string) {
  const subs = await getPushSubs<PushSub>(trip.id);
  if (!subs.length) return;
  // Line 1 of the alert says the risk; line 2 says when each train is expected.
  const [first, second] = text.split("\n");
  const b = nice(trip.trainBName) || trip.trainB;
  const gone = await sendPush(subs, {
    title: ["missed", "made", "low"].includes(p.risk)
      ? `${riskLabel(p.risk)}: ${b} at ${nice(trip.junctionName) || trip.junction}`
      : `${riskLabel(p.risk)}: ${Math.round(p.missChance * 100)}% chance of missing the ${b}`,
    body: second ?? first,
    url: `${SITE}/?trip=${trip.id}`,
    tag: `fog-${trip.id}`,
  });
  if (gone.length) await putPushSubs(trip.id, subs.filter((s) => !gone.includes(s.endpoint)), trip.ttl ?? 0);
}

// ---------------- fog tonight (home page map) ----------------

const FIRST_RECORDING = Date.UTC(2026, 11, 14);

/**
 * The trains we follow that are running, where they are and how late, with the fog the
 * airports report. Live, or at a past time from the recordings. Cached: 5 min live, 30 days past.
 */
async function fogNow(atArg: number | null) {
  const past = atArg != null;
  if (past && !(Number.isFinite(atArg) && atArg >= FIRST_RECORDING && atArg <= Date.now() - 10 * MIN))
    throw new UserError("Pick a time from the recordings");
  const at = past ? Math.floor(atArg! / (10 * MIN)) * 10 * MIN : Date.now();
  if ((await countHit("fognow", 60)) > MAX_LOOKUPS_PER_MIN) throw new UserError("Too many requests right now. Try again in a minute.");
  return cached(past ? `fognow:${at}` : "fognow:live", past ? 30 * 24 * 3600 : 5 * 60, async () => {
    const clock: Clock = past ? { replayAt: at } : {};
    const obs = await getFog(clock).catch((e) => {
      console.error("fogNow fog failed", e);
      return [];
    });
    const runs: Run[] = [];
    if (past) {
      const ids = await recordedRunIds();
      for (const id of ids) {
        const r = await recordedRunNear(id, at).catch(() => null);
        if (r?.state === "running") runs.push(r);
      }
    } else {
      const trains = (process.env.RECORD_TRAINS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
      for (const t of trains) {
        try {
          const info = await getTrainInfo(t);
          for (const x of info.runs.filter((y) => y.state === "running")) {
            const r = await getRun(t, x.startDate);
            if (r.state === "running") runs.push(r);
          }
        } catch (e) {
          console.error("fogNow train failed", t, e);
        }
      }
    }
    const trains = runs.map((r) => {
      const path = routePath(r);
      const lastKm = r.lastStation != null ? r.kmByCode[r.lastStation] ?? null : null;
      const here = lastKm != null ? atKm(path, lastKm) : null;
      // Every few stations is plenty for a country-wide map.
      const step = Math.max(1, Math.ceil(path.length / 70));
      return {
        trainNo: r.trainNo,
        trainName: r.trainName,
        delayNow: r.delayNow,
        lastStation: r.stops.find((s) => s.code === r.lastStation)?.name ?? r.lastStation,
        from: r.stops[0]?.name ?? null,
        to: r.stops[r.stops.length - 1]?.name ?? null,
        pos: here,
        path: path.filter((_, i) => i % step === 0 || i === path.length - 1).map((p) => [p[1], p[2]]),
      };
    });
    return { at, live: !past, obs, trains: trains.filter((t) => t.pos) };
  });
}

function atKm(path: [number, number, number][], km: number): [number, number] | null {
  if (!path.length) return null;
  for (let i = 1; i < path.length; i++) {
    const [k1, x1, y1] = path[i - 1];
    const [k2, x2, y2] = path[i];
    if (km <= k2) {
      const f = k2 === k1 ? 0 : Math.max(0, (km - k1) / (k2 - k1));
      return [x1 + (x2 - x1) * f, y1 + (y2 - y1) * f];
    }
  }
  const l = path[path.length - 1];
  return [l[1], l[2]];
}

// ---------------- the check ----------------

async function checkTrip(tripId: string, note: string | null = null, adviceElsewhere: string | null = null) {
  const t0 = Date.now();
  const took: Record<string, number> = {};
  const lap = (k: string) => (took[k] = Date.now() - t0);
  const { data: trip } = await client.models.Trip.get({ id: tripId });
  if (!trip || trip.status !== "watching") {
    await deleteSchedule(tripId);
    return;
  }

  const clock: Clock =
    trip.mode === "replay"
      ? { replayAt: trip.replayFrom! + (Date.now() - trip.replayStartedAt!) * (trip.replaySpeed ?? 10) }
      : {};
  const now = clock.replayAt ?? Date.now();

  try {
    const runA = await getRun(trip.trainA, trip.startDateA!, clock);
    const runB = await getRun(trip.trainB, trip.startDateB!, clock);
    lap("runs");
    const startA = parseNtesDate(trip.startDateA!);
    const history = (await getHistory(trip.trainA, trip.startDateA!)).filter(
      (h) => parseNtesDate(h.startDate) < startA,
    );
    const p = predict({ runA, runB, junction: trip.junction, history, transferMin: trip.transferMin ?? undefined, now });

    let alternatives = null;
    if (trip.destination && RISK_ORDER[p.risk] >= 1) {
      try {
        const between = await getBetween(trip.junction, trip.destination);
        const board = await getBoard(trip.junction, clock).catch(() => []);
        // How much later than the original plan each one gets you there.
        const destStop = runB.stops.find((s) => s.code === trip.destination);
        const planned = destStop?.schArr ?? null;
        alternatives = findAlternatives({
          between,
          board,
          junction: trip.junction,
          readyAt: p.a.predEta + p.transferMin * MIN,
          exclude: [trip.trainB],
        }).map((a) => ({ ...a, vsPlanMin: planned != null ? Math.round((a.arrDest - planned) / MIN) : null }));
      } catch (e) {
        console.error("alternatives failed", e);
      }
    }

    // Maybe better than changing: stay on train A (to the destination, or to catch B further on).
    const stayOn =
      RISK_ORDER[p.risk] >= 1 && !p.b.departed
        ? stayOnOptions({
            runA,
            runB,
            junction: trip.junction,
            destination: trip.destination ?? null,
            aDelayMin: Math.max(0, Math.round((p.a.predEta - p.a.schArr) / MIN)),
            transferMin: p.transferMin,
            now,
          })
        : [];

    // Real fog on the way, from airport weather reports. Nice to have: never breaks a check.
    lap("plan");
    const fog = await fogReport(runA, runB, trip, p, clock).catch((e) => {
      console.error("fog failed", e);
      return null;
    });
    lap("fog");

    // Alert when the risk goes up past anything already sent, and once more if it clears after a warning.
    const alerts: any[] = parseJson(trip.alerts) ?? [];
    const maxAlerted = alerts.reduce((m, a) => Math.max(m, RISK_ORDER[a.risk] ?? 0), 0);
    const lastAlert = alerts[alerts.length - 1];
    const escalated = RISK_ORDER[p.risk] >= 1 && RISK_ORDER[p.risk] > maxAlerted;
    const cleared = maxAlerted >= 1 && RISK_ORDER[p.risk] === 0 && lastAlert && RISK_ORDER[lastAlert.risk] >= 1;
    if (escalated || cleared) {
      const text = alertText(trip, p, alternatives, stayOn);
      alerts.push({ at: now, risk: p.risk, text });
      // A failed email or push must not stop the page from updating.
      if (trip.mode === "live") await sendAlert(trip, p, text).catch((e) => console.error("alert failed", e));
      // Device notifications work in replays too: you asked for them on this trip.
      await notifyDevices(trip, p, text).catch((e) => console.error("push failed", e));
    }

    // Each check's estimate, so the page can show how the estimate moved against NTES.
    const track: any[] = parseJson(trip.track) ?? [];
    track.push({ at: now, fog: p.a.predEta, low: p.a.predLow, high: p.a.predHigh, ntes: p.a.ntesEta, chance: p.missChance, risk: p.risk });
    if (track.length > 300) track.splice(0, track.length - 300);

    // A replay's schedule stops after 90 minutes; end the trip cleanly before that.
    const replayOver = trip.mode === "replay" && Date.now() > (trip.replayStartedAt ?? 0) + 88 * MIN;
    const done =
      p.risk === "missed" ||
      p.risk === "made" ||
      p.b.departed ||
      runA.state === "cancelled" ||
      replayOver ||
      now > p.b.expDep + 3 * 60 * MIN;

    await client.models.Trip.update({
      id: trip.id,
      risk: p.risk,
      missChance: p.missChance,
      prediction: JSON.stringify({ ...p, stayOn }),
      alternatives: JSON.stringify(alternatives),
      timeline: JSON.stringify(timeline(runA, runB, trip.junction, trip.destination ?? null)),
      alerts: JSON.stringify(alerts),
      lastChecked: Date.now(),
      clockNow: now,
      track: JSON.stringify(track),
      fog: fog ? JSON.stringify(fog) : trip.fog ?? null,
      actualArrival: p.a.arrived ? p.a.predEta : trip.actualArrival ?? null,
      status: done ? "done" : "watching",
      message: done ? doneMessage(p) : note,
      // New risk level: drop the old advice now; the new one follows a few seconds later.
      ...(escalated || cleared ? { advice: null } : {}),
    });
    if (done) await deleteSchedule(trip.id);

    // "What should I do?" takes ~9 s, so it comes after the page has the new estimate.
    // Capped per hour across all trips; on failure the page just shows no advice box.
    lap("saved");
    if (escalated || cleared) {
      const facts = adviceFacts(trip, p, alternatives, stayOn, fog, now);
      const version = alerts.length;
      // Replays repeat the same facts every time, so their advice is written once and reused:
      // instant for the next visitor, and no Bedrock call against the hourly cap.
      const cacheKey = trip.mode === "replay" ? `advice:${createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 32)}` : null;
      const saved = cacheKey ? await peekCache<unknown>(cacheKey) : null;
      if (saved) {
        await client.models.Trip.update({ id: trip.id, advice: JSON.stringify(saved) });
      } else if ((await countHit("advice", 3600)) <= 20) {
        let sent = false;
        if (adviceElsewhere) {
          sent = await lambda
            .send(new InvokeCommand({ FunctionName: adviceElsewhere, InvocationType: "Event", Payload: JSON.stringify({ action: "advice", tripId: trip.id, facts, version, cacheKey }) }))
            .then(() => true, (e) => (console.error("advice hand-off failed", (e as Error).message), false));
        }
        if (!sent) await adviceFor(trip.id, facts, version, cacheKey);
      } else console.log("advice skipped: hourly cap");
      lap(saved ? "advice-cached" : "advice");
    }
    console.log("check", JSON.stringify({ tripId, mode: trip.mode, took }));
  } catch (e) {
    console.error("check failed", tripId, e);
    await client.models.Trip.update({
      id: trip.id,
      lastChecked: Date.now(),
      clockNow: now,
      message: `Could not get train data: ${(e as Error).message}`,
    });
  }
}

/** Every station on the route (halts and ones it runs through) with coordinates: [km, lon, lat], by km. */
function routePath(r: Run, fromKm = -Infinity, toKm = Infinity): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (const [code, km] of Object.entries(r.kmByCode)) {
    const pos = stationPos(code);
    if (pos && km >= fromKm && km <= toKm) out.push([km, pos[0], pos[1]]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const allStations = (r: Run) => Object.entries(r.kmByCode).map(([code, km]) => ({ code, km }));

function timeline(runA: Run, runB: Run, junction: string, destination: string | null) {
  const kmOf = (r: Run, code: string | null) => (code ? r.stops.find((s) => s.code === code)?.km ?? null : null);
  const jKmA = kmOf(runA, junction) ?? Infinity;
  const jKmB = kmOf(runB, junction) ?? -Infinity;
  const destKmB = kmOf(runB, destination) ?? Infinity;
  const compact = (r: Run, path: [number, number, number][]) => ({
    trainNo: r.trainNo,
    trainName: r.trainName,
    state: r.state,
    position: r.position,
    lastUpdate: r.lastUpdate,
    lastStation: r.lastStation,
    lastKm: r.lastStation != null ? r.kmByCode[r.lastStation] ?? null : null,
    delayNow: r.delayNow,
    notice: r.notice,
    stops: r.stops.map((s) => ({
      code: s.code,
      name: s.name,
      km: s.km,
      schArr: s.schArr,
      schDep: s.schDep,
      arr: s.arr,
      dep: s.dep,
      arrDelay: s.arrDelay,
      depDelay: s.depDelay,
      arrived: s.arrived,
      departed: s.departed,
      platform: s.platform,
      pos: stationPos(s.code),
    })),
    path,
  });
  const a = compact(runA, routePath(runA, 0, jKmA));
  const jIdx = a.stops.findIndex((s) => s.code === junction);
  return { a: { ...a, stops: a.stops.slice(0, jIdx + 1) }, b: compact(runB, routePath(runB, jKmB, destKmB)) };
}

async function fogReport(runA: Run, runB: Run, trip: Trip, p: Prediction, clock: Clock) {
  const obs = await getFog(clock);
  if (!obs.length) return null;
  const jKmA = runA.stops.find((s) => s.code === trip.junction)?.km ?? 0;
  const aheadA = fogAhead(allStations(runA), Math.max(0, jKmA - p.a.kmLeft), jKmA, obs);
  const jKmB = runB.stops.find((s) => s.code === trip.junction)?.km ?? 0;
  const destKmB = trip.destination ? runB.stops.find((s) => s.code === trip.destination)?.km ?? null : null;
  const aheadB = destKmB != null ? fogAhead(allStations(runB), jKmB, destKmB, obs) : null;
  return { at: clock.replayAt ?? Date.now(), obs, aheadA, aheadB };
}

function alertText(trip: Trip, p: Prediction, alts: ReturnType<typeof findAlternatives> | null, stayOn: StayOn[] = []): string {
  const lines = [
    `${riskLabel(p.risk)}: ${Math.round(p.missChance * 100)}% chance of missing ${trip.trainBName} (${trip.trainB}) at ${trip.junctionName}.`,
    `${trip.trainAName} is now expected at ${fmtClock(p.a.predEta)} (scheduled ${fmtClock(p.a.schArr)}). ${trip.trainBName} leaves at ${fmtClock(p.b.expDep)}.`,
    ...p.reasons,
  ];
  for (const o of stayOn)
    lines.push(
      o.kind === "catch-b"
        ? `Option: stay on ${trip.trainAName} to ${nice(o.name)} (about ${fmtClock(o.aArr)}) and board ${trip.trainBName} there (leaves about ${fmtClock(o.bDep!)}).`
        : `Option: ${trip.trainAName} itself goes on to ${nice(o.name)}, about ${fmtClock(o.aArr)}. Check your ticket covers it.`,
    );
  if (alts?.length) {
    lines.push("", "Trains you can still catch:");
    for (const a of alts.slice(0, 3))
      lines.push(
        `- ${a.trainNo} ${a.trainName}, leaves ${fmtClock(a.expDep)}${a.crossMin ? ` from ${a.fromName ?? a.fromStation} (allow ${a.crossMin} min to get there)` : a.platform ? ` from PF ${a.platform}` : ""}`,
      );
  }
  return lines.join("\n");
}

/** Everything the advice writer may use, already worked out, with readable times. */
function adviceFacts(
  trip: Trip,
  p: Prediction,
  alts: ReturnType<typeof findAlternatives> | null,
  stayOn: StayOn[],
  fog: Awaited<ReturnType<typeof fogReport>> | null,
  now: number,
) {
  const worst = fog?.aheadA?.worst;
  return {
    now: fmtClock(now),
    risk: riskLabel(p.risk),
    missChancePct: Math.round(p.missChance * 100),
    firstTrain: {
      no: trip.trainA,
      name: nice(trip.trainAName),
      scheduledAtJunction: fmtClock(p.a.schArr),
      expectedAtJunction: fmtClock(p.a.predEta),
      range: `${fmtClock(p.a.predLow)}–${fmtClock(p.a.predHigh)}`,
      railwayEstimate: p.a.ntesEta != null ? fmtClock(p.a.ntesEta) : null,
      delayNowMin: p.a.delayNow,
      arrived: p.a.arrived,
    },
    connection: {
      no: trip.trainB,
      name: nice(trip.trainBName),
      junction: nice(trip.junctionName) || trip.junction,
      leaves: fmtClock(p.b.expDep),
      minutesToSpareAfterChanging: p.slackMin,
      changeTimeAllowedMin: p.transferMin,
      platform: p.b.platform,
    },
    destination: nice(trip.destinationName) || trip.destination || null,
    reasons: p.reasons,
    worstFogAhead: worst ? `${worst.place}: ${worst.visM} m visibility` : null,
    stayOnFirstTrain: stayOn.map((o) =>
      o.kind === "catch-b"
        ? { option: "stay on and board the connection further on", at: nice(o.name), firstTrainArrives: fmtClock(o.aArr), connectionLeaves: fmtClock(o.bDep!), minutesToSpare: o.slackMin }
        : { option: "first train itself goes to the destination", at: nice(o.name), arrives: fmtClock(o.aArr) },
    ),
    alternatives: (alts ?? []).slice(0, 3).map((a) => ({
      no: a.trainNo,
      name: nice(a.trainName),
      from: nice(a.fromName) || a.fromStation,
      crossTownMin: a.crossMin || null,
      leaves: fmtClock(a.expDep),
      arrives: fmtClock(a.arrDest),
      laterThanPlannedMin: (a as { vsPlanMin?: number | null }).vsPlanMin ?? null,
      timetableOnly: !a.live,
    })),
  };
}

async function sendAlert(trip: Trip, p: Prediction, text: string) {
  await sns.send(
    new PublishCommand({
      TopicArn: process.env.ALERT_TOPIC_ARN,
      Subject: `Fog Mode: ${riskLabel(p.risk)} for your ${trip.junctionName} connection`.slice(0, 99),
      Message: text,
      MessageAttributes: { tripId: { DataType: "String", StringValue: trip.id } },
    }),
  );
}

/** "PUSHPAK EXPRESS" -> "Pushpak Express" (station codes stay upper case). */
const nice = (name?: string | null) =>
  (name ?? "").split(/\s+/).filter(Boolean).map((w) => (w.length <= 3 && !/[aeiou]/i.test(w) ? w : w[0] + w.slice(1).toLowerCase())).join(" ");

const riskLabel = (r: Risk) =>
  ({ low: "Low risk", medium: "Connection at risk", high: "Likely to miss", missed: "Missed", made: "Made it" })[r];

function doneMessage(p: Prediction): string {
  if (p.risk === "made") return "You made the connection.";
  if (p.risk === "missed") return "The connection was missed.";
  return p.slackMin >= 0
    ? `Watching ended. Final estimate: ${fmtDuration(p.slackMin)} to spare.`
    : `Watching ended. Final estimate: ${fmtDuration(-p.slackMin)} short.`;
}

// ---------------- recorder ----------------

async function recordWatchlist() {
  const trains = (process.env.RECORD_TRAINS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const boards = (process.env.RECORD_BOARDS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  for (const t of trains) {
    try {
      const info = await getTrainInfo(t);
      const today = formatNtesDate(Date.now());
      // Running runs, plus today's run before it starts (catches reschedules at the source).
      for (const r of info.runs.filter((x) => x.state === "running" || (x.state === "not_started" && x.startDate === today)))
        await getRun(t, r.startDate);
    } catch (e) {
      console.error("record train failed", t, e);
    }
  }
  for (const b of boards) await getBoard(b).catch((e) => console.error("record board failed", b, e));
  await getFog().catch((e) => console.error("record fog failed", e));
  return { trains: trains.length, boards: boards.length };
}

// ---------------- helpers ----------------

const scheduleName = (id: string) => `fog-${id}`;

async function deleteSchedule(id: string) {
  await scheduler.send(new DeleteScheduleCommand({ Name: scheduleName(id) })).catch(() => undefined);
}

function parseJson(v: unknown): any {
  if (v == null) return null;
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
}

