// fog-engine: the one Lambda behind Fog Mode.
//   - AppSync resolver: lookupTrain, watchTrip, stopTrip, listReplays
//   - EventBridge Scheduler target: { action: "check", tripId } every few minutes per trip
//   - EventBridge rule every 10 min: record watchlist trains for replay
import { randomUUID } from "node:crypto";
import type { Context } from "aws-lambda";
import { Amplify } from "aws-amplify";
import { generateClient } from "aws-amplify/data";
import { getAmplifyDataClientConfig } from "@aws-amplify/backend/function/runtime";
import { CreateScheduleCommand, DeleteScheduleCommand, SchedulerClient } from "@aws-sdk/client-scheduler";
import { PublishCommand, SNSClient, SubscribeCommand } from "@aws-sdk/client-sns";
import { env } from "$amplify/env/fog-engine";
import type { Schema } from "../../data/resource";
import { getBetween, getBoard, getHistory, getRun, getSchedule, getTrainInfo, type Clock } from "../../lib/source";
import { predict, type Prediction, type Risk } from "../../lib/predict";
import { findAlternatives, planTrip } from "../../lib/trip";
import { MIN, fmtClock, fmtDuration, formatNtesDate, parseNtesDate } from "../../lib/time";
import type { Run } from "../../lib/parse";
import { SCENARIOS } from "../../lib/scenarios";

const { resourceConfig, libraryOptions } = await getAmplifyDataClientConfig(env);
Amplify.configure(resourceConfig, libraryOptions);
const client = generateClient<Schema>();
const scheduler = new SchedulerClient({});
const sns = new SNSClient({});

type Trip = Schema["Trip"]["type"];

const RISK_ORDER: Record<string, number> = { low: 0, made: 0, medium: 1, high: 2, missed: 3 };

// ---------------- entry point ----------------

export const handler = async (event: any, context: Context) => {
  const field = event?.fieldName ?? event?.info?.fieldName;
  if (field) return resolve(field, event.arguments ?? {}, context);
  if (event?.action === "check") return checkTrip(event.tripId);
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
    default:
      throw new Error(`unknown field ${field}`);
  }
}

// ---------------- resolvers ----------------

async function lookupTrain(trainNo: string) {
  if (!/^\d{5}$/.test(trainNo)) throw new Error("Train number should be 5 digits");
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
    if (!sc) throw new Error("Unknown replay");
    ({ trainA, trainB, junction, junctionDate } = sc);
    destination = sc.destination ?? "";
    mode = "replay";
    replayFrom = sc.from;
    replaySpeed = sc.speed;
  }

  const sA = await getSchedule(trainA);
  const sB = await getSchedule(trainB);
  const plan = planTrip(sA, sB, junction, junctionDate);
  const destStop = destination ? sB.stops.find((s) => s.code === destination) : undefined;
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
    transferMin: args.transferMin ?? null,
    status: "watching",
    alerts: JSON.stringify([]),
  });
  if (errors?.length) throw new Error(errors.map((e) => e.message).join("; "));

  if (args.email && mode === "live") {
    await sns.send(
      new SubscribeCommand({
        TopicArn: process.env.ALERT_TOPIC_ARN,
        Protocol: "email",
        Endpoint: String(args.email).trim(),
        Attributes: { FilterPolicy: JSON.stringify({ tripId: [id] }) },
      }),
    );
  }

  // One schedule per trip; it deletes itself when it ends.
  const fnArn = context.invokedFunctionArn.split(":").slice(0, 7).join(":");
  const endsAt =
    mode === "replay"
      ? Date.now() + 90 * MIN
      : Math.min(plan.bSchDep + 6 * 60 * MIN, Date.now() + 3 * 24 * 60 * MIN);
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

  await checkTrip(id);
  return { id };
}

async function stopTrip(id: string) {
  await client.models.Trip.update({ id, status: "done", message: "Stopped by you." });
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

// ---------------- the check ----------------

async function checkTrip(tripId: string) {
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
    const startA = parseNtesDate(trip.startDateA!);
    const history = (await getHistory(trip.trainA, trip.startDateA!)).filter(
      (h) => parseNtesDate(h.startDate) < startA,
    );
    const p = predict({ runA, runB, junction: trip.junction, history, transferMin: trip.transferMin ?? undefined });

    let alternatives = null;
    if (trip.destination && RISK_ORDER[p.risk] >= 1) {
      try {
        const between = await getBetween(trip.junction, trip.destination);
        const board = await getBoard(trip.junction, clock).catch(() => []);
        alternatives = findAlternatives({
          between,
          board,
          junction: trip.junction,
          readyAt: p.a.predEta + p.transferMin * MIN,
          exclude: [trip.trainB],
        });
      } catch (e) {
        console.error("alternatives failed", e);
      }
    }

    const alerts: any[] = parseJson(trip.alerts) ?? [];
    const maxAlerted = alerts.reduce((m, a) => Math.max(m, RISK_ORDER[a.risk] ?? 0), 0);
    if (RISK_ORDER[p.risk] >= 1 && RISK_ORDER[p.risk] > maxAlerted) {
      const text = alertText(trip, p, alternatives);
      alerts.push({ at: now, risk: p.risk, text });
      if (trip.mode === "live") await sendAlert(trip, p, text);
    }

    const done =
      p.risk === "missed" ||
      p.risk === "made" ||
      p.b.departed ||
      runA.state === "cancelled" ||
      now > p.b.expDep + 3 * 60 * MIN;

    await client.models.Trip.update({
      id: trip.id,
      risk: p.risk,
      missChance: p.missChance,
      prediction: JSON.stringify(p),
      alternatives: JSON.stringify(alternatives),
      timeline: JSON.stringify(timeline(runA, runB, trip.junction)),
      alerts: JSON.stringify(alerts),
      lastChecked: Date.now(),
      clockNow: now,
      status: done ? "done" : "watching",
      message: done ? doneMessage(p) : null,
    });
    if (done) await deleteSchedule(trip.id);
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

function timeline(runA: Run, runB: Run, junction: string) {
  const compact = (r: Run) => ({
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
    })),
  });
  const a = compact(runA);
  const jIdx = a.stops.findIndex((s) => s.code === junction);
  return { a: { ...a, stops: a.stops.slice(0, jIdx + 1) }, b: compact(runB) };
}

function alertText(trip: Trip, p: Prediction, alts: ReturnType<typeof findAlternatives> | null): string {
  const lines = [
    `${riskLabel(p.risk)}: ${Math.round(p.missChance * 100)}% chance of missing ${trip.trainBName} (${trip.trainB}) at ${trip.junctionName}.`,
    `${trip.trainAName} is now expected at ${fmtClock(p.a.predEta)} (scheduled ${fmtClock(p.a.schArr)}). ${trip.trainBName} leaves at ${fmtClock(p.b.expDep)}.`,
    ...p.reasons,
  ];
  if (alts?.length) {
    lines.push("", "Trains you can still catch:");
    for (const a of alts.slice(0, 3))
      lines.push(`- ${a.trainNo} ${a.trainName}, leaves ${fmtClock(a.expDep)}${a.platform ? ` from PF ${a.platform}` : ""}`);
  }
  return lines.join("\n");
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

const riskLabel = (r: Risk) =>
  ({ low: "Low risk", medium: "Connection at risk", high: "Likely to miss", missed: "Missed", made: "Made it" })[r];

function doneMessage(p: Prediction): string {
  if (p.risk === "made") return "You made the connection.";
  if (p.risk === "missed") return "The connection was missed.";
  return `Watching ended. Final estimate: ${fmtDuration(p.slackMin)} spare.`;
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

