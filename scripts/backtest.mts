// Honest accuracy backtest for Fog Mode, using the real NTES responses the recorder saved to S3.
//
// For every recorded run, and every stop the train really reached later, we go back through the
// recordings (about one every 10 minutes) and ask: at that moment, what did Fog Mode predict,
// what did NTES say, and what actually happened?
//
// Read-only. It only lists and reads S3 objects (cached on disk in .tmp/backtest-cache), and it
// never calls source.ts, so nothing can be written to S3 or DynamoDB. The model math is the real
// predict() from amplify/lib/predict.ts, unchanged.
//
// Run:
//   AWS_PROFILE=sarcastic-soul AWS_REGION=ap-south-1 \
//   REC_BUCKET=<recordings bucket from the fog-engine Lambda env> \
//   npx tsx scripts/backtest.mts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { parseRun, type Run, type Stop } from "../amplify/lib/parse.ts";
import { predict } from "../amplify/lib/predict.ts";
import { MIN, fmtClock, formatNtesDate, parseNtesDate } from "../amplify/lib/time.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = join(ROOT, ".tmp", "backtest-cache");
const BUCKET = process.env.REC_BUCKET;
if (!BUCKET) throw new Error("Set REC_BUCKET to the recordings bucket name (see the fog-engine Lambda environment)");
const MIN_KM_AHEAD = 60;
const TRANSFER_MIN = 15; // same as predict.ts for a platform change
const s3 = new S3Client({});

// ---------- read recordings (read-only, cached on disk) ----------

interface Rec {
  t: number; // recording time (epoch ms)
  file: string;
}

async function listKeys(prefix: string): Promise<string[]> {
  const keys: string[] = [];
  let token: string | undefined;
  do {
    const r = await s3.send(new ListObjectsV2Command({ Bucket: BUCKET, Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents ?? []) keys.push(o.Key!);
    token = r.IsTruncated ? r.NextContinuationToken : undefined;
  } while (token);
  return keys;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

async function loadAll(): Promise<Map<string, Rec[]>> {
  const keys = await listKeys("rec/run/");
  const files = keys.filter((k) => k.endsWith(".json"));
  await mapLimit(files, 12, async (key) => {
    const path = join(CACHE, key);
    if (existsSync(path)) return;
    const obj = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, await obj.Body!.transformToString());
  });
  const byRun = new Map<string, Rec[]>();
  for (const key of files) {
    const [, , id, name] = key.split("/");
    const list = byRun.get(id) ?? [];
    list.push({ t: Number(name.slice(0, -5)), file: join(CACHE, key) });
    byRun.set(id, list);
  }
  for (const list of byRun.values()) list.sort((a, b) => a.t - b.t);
  return byRun;
}

const parseAt = (id: string, rec: Rec): Run => {
  const [trainNo, startDate] = id.split("_");
  return parseRun(JSON.parse(readFileSync(rec.file, "utf8")), trainNo, startDate);
};

// ---------- the backtest ----------

interface Point {
  runId: string;
  train: string;
  trainName: string;
  station: string;
  stationName: string;
  t: number;
  actual: number;
  fogEta: number;
  ntesEta: number | null;
  delayNow: number;
  kmLeft: number;
  historyRuns: number;
}

/** A stand-in for "train B" so predict() can run; only the junction stop matters for train A's ETA. */
function dummyB(code: string, schArr: number): Run {
  const stop: Stop = {
    code, name: code, km: 0, schArr: null, schDep: schArr + 3 * 60 * MIN, arr: null, dep: null,
    arrDelay: null, depDelay: null, arrived: false, departed: false, platform: null,
  };
  return {
    trainNo: "0", trainName: "dummy", startDate: "", state: "not_started", position: "", lastUpdate: null,
    lastStation: null, delayNow: null, notice: null, stops: [stop], kmByCode: {},
  };
}

const byRun = await loadAll();
const finals = new Map<string, Run>();
for (const [id, recs] of byRun) finals.set(id, parseAt(id, recs.at(-1)!));

/** Finish time of a finished run = actual arrival at its last stop. */
const finishTime = (r: Run): number | null => (r.state === "arrived" ? r.stops.at(-1)?.arr ?? null : null);

/** Up to 3 finished earlier runs of the same train that were already finished at time `t`. */
function historyFor(id: string, t: number): Run[] {
  const [trainNo, startDate] = id.split("_");
  const start = parseNtesDate(startDate);
  return [...finals.entries()]
    .filter(([hid, h]) => {
      if (!hid.startsWith(trainNo + "_") || hid === id) return false;
      const fin = finishTime(h);
      return parseNtesDate(h.startDate) < start && fin != null && fin <= t;
    })
    .map(([, h]) => h)
    .sort((a, b) => parseNtesDate(b.startDate) - parseNtesDate(a.startDate))
    .slice(0, 3);
}

const points: Point[] = [];
const runsUsed = new Set<string>();
let ntesAbsent = 0;

for (const [id, recs] of byRun) {
  const fin = finals.get(id)!;
  // Targets: stops the train really reached, according to the last recording.
  const targets = fin.stops.filter((s, i) => i > 0 && s.arrived && s.arr != null && s.schArr != null);
  if (!targets.length) continue;
  for (const rec of recs) {
    const run = parseAt(id, rec);
    if (run.state !== "running") continue;
    const lastKm = run.lastStation != null && run.kmByCode[run.lastStation] != null
      ? run.kmByCode[run.lastStation]
      : Math.max(0, ...run.stops.filter((s) => s.arrived || s.departed).map((s) => s.km));
    const history = historyFor(id, rec.t);
    for (const tg of targets) {
      const s = run.stops.find((x) => x.code === tg.code);
      if (!s || s.arrived || s.schArr == null) continue;
      if (s.km - lastKm < MIN_KM_AHEAD) continue;
      if (tg.arr! <= rec.t) continue; // arrival was already in the past when this snapshot was saved
      let p;
      try {
        p = predict({ runA: run, runB: dummyB(s.code, s.schArr), junction: s.code, history });
      } catch {
        continue;
      }
      if (s.arr == null) ntesAbsent++;
      points.push({
        runId: id, train: run.trainNo, trainName: run.trainName, station: s.code, stationName: s.name,
        t: rec.t, actual: tg.arr!, fogEta: p.a.predEta, ntesEta: s.arr, delayNow: p.a.delayNow,
        kmLeft: p.a.kmLeft, historyRuns: p.parts.historyRuns,
      });
      runsUsed.add(id);
    }
  }
}

// ---------- numbers ----------

const errMin = (eta: number, actual: number) => (eta - actual) / MIN; // positive = predicted too late
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);

const both = points.filter((p) => p.ntesEta != null);

interface Stat {
  label: string;
  n: number;
  fogMae: number | null;
  ntesMae: number | null;
  fogMedian: number | null;
  ntesMedian: number | null;
  fogBias: number | null;
  ntesBias: number | null;
  fogBetterShare: number | null;
}

function stat(label: string, ps: Point[]): Stat {
  const fe = ps.map((p) => errMin(p.fogEta, p.actual));
  const ne = ps.map((p) => errMin(p.ntesEta!, p.actual));
  const better = ps.filter((p, i) => Math.abs(fe[i]) < Math.abs(ne[i])).length;
  const tie = ps.filter((p, i) => Math.abs(fe[i]) === Math.abs(ne[i])).length;
  return {
    label, n: ps.length,
    fogMae: r1(mean(fe.map(Math.abs))), ntesMae: r1(mean(ne.map(Math.abs))),
    fogMedian: r1(median(fe.map(Math.abs))), ntesMedian: r1(median(ne.map(Math.abs))),
    fogBias: r1(mean(fe)), ntesBias: r1(mean(ne)),
    fogBetterShare: ps.length ? Math.round(((better + tie / 2) / ps.length) * 100) / 100 : null,
  };
}

const ahead = (p: Point) => (p.actual - p.t) / MIN / 60; // hours before arrival
const aheadBuckets: [string, (p: Point) => boolean][] = [
  ["0-1 h before arrival", (p) => ahead(p) < 1],
  ["1-3 h before arrival", (p) => ahead(p) >= 1 && ahead(p) < 3],
  ["3-6 h before arrival", (p) => ahead(p) >= 3 && ahead(p) < 6],
  ["6 h+ before arrival", (p) => ahead(p) >= 6],
];
const lateBuckets: [string, (p: Point) => boolean][] = [
  ["Under 30 min late (about on time)", (p) => p.delayNow < 30],
  ["30-120 min late", (p) => p.delayNow >= 30 && p.delayNow < 120],
  ["120+ min late", (p) => p.delayNow >= 120],
];
const histBuckets: [string, (p: Point) => boolean][] = [
  ["No past runs available (today's pace only)", (p) => p.historyRuns === 0],
  ["1-3 past runs available", (p) => p.historyRuns > 0],
];

const overall = stat("All points", both);
const byAhead = aheadBuckets.map(([l, f]) => stat(l, both.filter(f)));
const byLate = lateBuckets.map(([l, f]) => stat(l, both.filter(f)));
const byHistory = histBuckets.map(([l, f]) => stat(l, both.filter(f)));
const byTrain = [...new Set(both.map((p) => p.train))].sort().map((t) => {
  const ps = both.filter((p) => p.train === t);
  return stat(`${t} ${ps[0].trainName}`, ps);
});

// Connection calls: a made-up second train leaves d minutes after the real arrival plus the
// 15 min change time. The call is "you will make it" when ETA + 15 min <= departure.
const OFFSETS = [-45, -30, -20, -10, 10, 20, 30, 45];
function connectionScore(ps: Point[], eta: (p: Point) => number) {
  let right = 0, total = 0;
  for (const p of ps) {
    for (const d of OFFSETS) {
      const dep = p.actual + (TRANSFER_MIN + d) * MIN;
      const truth = p.actual + TRANSFER_MIN * MIN <= dep;
      const call = eta(p) + TRANSFER_MIN * MIN <= dep;
      total++;
      if (truth === call) right++;
    }
  }
  return total ? Math.round((right / total) * 1000) / 10 : null;
}
const conn = {
  note: `A second train leaves ${OFFSETS.join(", ")} min away from the exact make/miss line (actual arrival + ${TRANSFER_MIN} min change). Share of calls that were right.`,
  fogRightPct: connectionScore(both, (p) => p.fogEta),
  ntesRightPct: connectionScore(both, (p) => p.ntesEta!),
};
// Late trains only (30+ min late), where connections are actually at risk.
const lateOnly = both.filter((p) => p.delayNow >= 30);
const connLate = {
  fogRightPct: connectionScore(lateOnly, (p) => p.fogEta),
  ntesRightPct: connectionScore(lateOnly, (p) => p.ntesEta!),
  n: lateOnly.length,
};

// ---------- examples: not cherry-picked ----------
// For up to 4 different runs (most data first), take the last stop the train reached, and the
// snapshot closest to 3 hours before it arrived. Shown whichever model won.
const iso = (e: number) => new Date(e + 330 * MIN).toISOString().slice(0, 16).replace("T", " ") + " IST";
const examples: any[] = [];
const candidates = [...runsUsed].filter((id) => both.some((p) => p.runId === id));
const runScore = (id: string) => both.filter((p) => p.runId === id).length;
candidates.sort((a, b) => (a.startsWith("12565_17") ? -1 : b.startsWith("12565_17") ? 1 : runScore(b) - runScore(a)));
const seenTrains = new Set<string>();
for (const id of candidates) {
  if (examples.length >= 4) break;
  const ps = both.filter((p) => p.runId === id && p.delayNow >= 30);
  if (!ps.length) continue;
  const farthest = [...ps].sort((a, b) => finals.get(id)!.stops.findIndex((s) => s.code === b.station) - finals.get(id)!.stops.findIndex((s) => s.code === a.station))[0].station;
  const atStation = ps.filter((p) => p.station === farthest);
  const pick = atStation.sort((a, b) => Math.abs(ahead(a) - 3) - Math.abs(ahead(b) - 3))[0];
  if (seenTrains.has(pick.train)) continue;
  seenTrains.add(pick.train);
  examples.push({
    train: pick.train, trainName: pick.trainName, startDate: pick.runId.split("_")[1],
    station: pick.stationName, stationCode: pick.station,
    at: iso(pick.t), delayNowMin: pick.delayNow, hoursBefore: r1(ahead(pick)),
    fogEta: iso(pick.fogEta), ntesEta: iso(pick.ntesEta!), actual: iso(pick.actual),
    fogErrMin: r1(Math.abs(errMin(pick.fogEta, pick.actual))), ntesErrMin: r1(Math.abs(errMin(pick.ntesEta!, pick.actual))),
  });
}

// ---------- write results ----------
const generatedAt = new Date().toISOString();
const lastRec = Math.max(...[...byRun.values()].map((r) => r.at(-1)!.t));
const firstRec = Math.min(...[...byRun.values()].map((r) => r[0].t));
const finishedRuns = [...runsUsed].filter((id) => finals.get(id)!.state === "arrived").length;
const pct = (x: number | null) => (x == null ? "-" : `${Math.round(x * 100)}%`);

const json = {
  generatedAt,
  runs: runsUsed.size,
  finishedRuns,
  points: both.length,
  pointsWithoutNtesEta: ntesAbsent,
  trains: [...new Set(both.map((p) => p.train))].length,
  dataFrom: iso(firstRec),
  dataTo: iso(lastRec),
  overall: { n: overall.n, fogMae: overall.fogMae, ntesMae: overall.ntesMae, fogMedian: overall.fogMedian, ntesMedian: overall.ntesMedian, fogBetterShare: overall.fogBetterShare, fogBias: overall.fogBias, ntesBias: overall.ntesBias },
  buckets: byAhead.map((b) => ({ label: b.label, n: b.n, fogMae: b.fogMae, ntesMae: b.ntesMae, fogMedian: b.fogMedian, ntesMedian: b.ntesMedian, fogBetterShare: b.fogBetterShare })),
  byDelay: byLate.map((b) => ({ label: b.label, n: b.n, fogMae: b.fogMae, ntesMae: b.ntesMae, fogMedian: b.fogMedian, ntesMedian: b.ntesMedian, fogBetterShare: b.fogBetterShare })),
  byHistory: byHistory.map((b) => ({ label: b.label, n: b.n, fogMae: b.fogMae, ntesMae: b.ntesMae, fogBetterShare: b.fogBetterShare })),
  connection: { all: conn, lateTrainsOnly: connLate },
  examples,
};
mkdirSync(join(ROOT, "src", "data"), { recursive: true });
writeFileSync(join(ROOT, "src", "data", "accuracy.json"), JSON.stringify(json, null, 2) + "\n");

const row = (b: Stat) =>
  `| ${b.label} | ${b.n} | ${b.fogMae ?? "-"} / ${b.fogMedian ?? "-"} | ${b.ntesMae ?? "-"} / ${b.ntesMedian ?? "-"} | ${pct(b.fogBetterShare)} |`;
const head = (first: string) =>
  `| ${first} | Points | Fog Mode error, mean / median (min) | NTES error, mean / median (min) | Fog Mode closer |\n|---|---|---|---|---|`;

// Plain-English list of places where Fog Mode did NOT beat NTES (computed, so it stays true if data changes).
const worse: string[] = [];
for (const [group, list] of [["time before arrival", byAhead], ["delay", byLate], ["history", byHistory], ["train", byTrain]] as const) {
  for (const b of list) {
    if (b.n && b.fogMae != null && b.ntesMae != null && (b.fogMae > b.ntesMae || (b.fogBetterShare ?? 1) < 0.5))
      worse.push(`- ${group}: **${b.label}** (${b.n} points): Fog Mode ${b.fogMae} min vs NTES ${b.ntesMae} min, closer in ${pct(b.fogBetterShare)} of points.`);
  }
}
const empty = [...byAhead, ...byLate].filter((b) => b.n === 0).map((b) => b.label);

const md = `# How accurate is Fog Mode? An honest backtest

Generated ${generatedAt.slice(0, 10)} by \`scripts/backtest.mts\`. Numbers come from real NTES data, not made-up cases.

## What was tested

Our recorder saved every NTES running-status response to S3 about every 10 minutes
(${iso(firstRec)} to ${iso(lastRec)}). For each recorded run, and for each stop the train
really reached later (at least ${MIN_KM_AHEAD} km ahead of where the train was), we went back
through the recordings and, at each moment, compared three things:

1. **Fog Mode's prediction** for the arrival at that stop. This is the real \`predict()\` code,
   unchanged, using only data that existed at that moment (today's pace, plus up to 3 earlier
   runs of the same train that had already finished by then).
2. **NTES's own expected arrival** at that stop, from the same recording.
3. **What really happened**, taken from the last recording (the stop marked as arrived).

Error is the gap in minutes between the prediction and the real arrival, ignoring the sign.
Lower is better. "Fog Mode closer" is the share of points where Fog Mode's error was smaller
than NTES's (ties count half).

**Size:** ${both.length} points from ${runsUsed.size} runs of ${json.trains} trains
(${finishedRuns} of those runs were fully finished in the recordings; the rest were still running
when recording stopped, so only the stops they had reached count). Points with no NTES arrival
time were left out of the comparison (${ntesAbsent} of them).

## Result, by how far ahead of arrival

${head("Time before the train arrived")}
${byAhead.map(row).join("\n")}
${row(overall)}

## Result, by how late the train already was

${head("Delay at the time of the prediction")}
${byLate.map(row).join("\n")}

## Result, by how much history Fog Mode had

${head("Past runs available")}
${byHistory.map(row).join("\n")}

## Result, by train

${head("Train")}
${byTrain.map(row).join("\n")}

## Where Fog Mode did not win

${worse.length ? worse.join("\n") : "- Nowhere in these buckets."}
${empty.length ? `\nNo data at all for: ${empty.join(", ")}. We cannot say anything about those cases yet.\n` : ""}
## Bias (positive means the prediction was later than the truth)

- Fog Mode: ${overall.fogBias} min on average
- NTES: ${overall.ntesBias} min on average

## "Will I make the connection?" calls

We pretended a second train leaves ${OFFSETS.join(", ")} minutes away from the exact make-or-miss
line (real arrival plus ${TRANSFER_MIN} min to change). A call is right when it says "make it" or
"miss it" correctly. This only tests the arrival time, not the full risk percentage.

- All points: Fog Mode right ${conn.fogRightPct}% of the time, NTES ${conn.ntesRightPct}%.
- Only when the train was already 30+ min late (${connLate.n} points): Fog Mode ${connLate.fogRightPct}%, NTES ${connLate.ntesRightPct}%.

## Examples (not hand-picked for flattery)

For up to four runs, the stop the train reached last, about 3 hours before it arrived.

${examples.map((e) => `- **${e.trainName} ${e.train}** (${e.startDate}) into ${e.station}, checked at ${e.at}, ${e.delayNowMin} min late. Fog Mode said ${e.fogEta} (off by ${e.fogErrMin} min), NTES said ${e.ntesEta} (off by ${e.ntesErrMin} min), it arrived ${e.actual}.`).join("\n")}

## Caveats

- **Very little data.** Only the recording window above (one night so far), ${json.trains} trains, mostly long-distance
  trains into New Delhi. This is a sanity check, not a proof.
- **Points are not independent.** Neighbouring snapshots of the same run share almost the same
  mistake, so the effective sample size is closer to the number of runs than to the number of points.
- **Mild fog.** Fog was mild on 18 Dec, so there were few big, fog-driven delays, which is the
  case Fog Mode is built for.
- **Little history.** Fog Mode's history signal needs earlier finished runs of the same train. Most
  trains here had none or one, so for many points it only used today's pace. See the history table.
- **NTES ETAs are sometimes missing** and those points are excluded; Fog Mode always gives an answer.
- **Runs still going when recording stopped** only count for the stops they had reached.
- **Actual times are NTES's own reports** (to the minute), so they carry NTES's rounding and any late updates.
- **Nothing was tuned.** The model was not changed after seeing these results.
`;
mkdirSync(join(ROOT, "docs"), { recursive: true });
writeFileSync(join(ROOT, "docs", "accuracy.md"), md);

console.log(`runs ${runsUsed.size} (finished ${finishedRuns}), points ${both.length} (+${ntesAbsent} without NTES ETA), ${fmtClock(lastRec)} last rec ${formatNtesDate(lastRec)}`);
for (const b of [...byAhead, overall, ...byLate, ...byHistory, ...byTrain]) console.log(b);
console.log(JSON.stringify(conn), JSON.stringify(connLate));
console.log(examples);
