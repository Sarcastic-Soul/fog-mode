// Does real fog data (airport METARs) improve the Fog Mode arrival estimate? An honest check.
//
// Same points as scripts/backtest.mts (real NTES recordings replayed through the real predict()).
// For each point we add: km of route between the train and the target stop where the nearest airport
// (within 90 km) reported visibility < 1 km at the time of the snapshot. Then we fit ONE parameter,
// k = extra minutes per km in fog, and test it with leave-one-run-out cross-validation.
//
// Read-only: lists/reads S3 under rec/run/ (cached in .tmp/backtest-cache), writes only .tmp/fog-factor.json.
//
// Run:
//   AWS_PROFILE=sarcastic-soul AWS_REGION=ap-south-1 REC_BUCKET=<recordings bucket> npx tsx scripts/fog-factor.mts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { fogAhead, latestAt, parseMetars, stationPos, type FogObs, type RawMetar } from "../amplify/lib/fog.ts";
import { parseRun, type Run, type Stop } from "../amplify/lib/parse.ts";
import { predict } from "../amplify/lib/predict.ts";
import { MIN, parseNtesDate } from "../amplify/lib/time.ts";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = join(ROOT, ".tmp", "backtest-cache");
const BUCKET = process.env.REC_BUCKET;
if (!BUCKET) throw new Error("Set REC_BUCKET to the recordings bucket name");
const MIN_KM_AHEAD = 60;
const TRANSFER_MIN = 15;
const s3 = new S3Client({});

// ---------- read recordings (read-only, cached on disk) ----------
interface Rec { t: number; file: string }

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
  await Promise.all(Array.from({ length: limit }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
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

// ---------- METARs ----------
const metars: FogObs[] = parseMetars(JSON.parse(readFileSync(join(ROOT, "fixtures", "metar", "2026-12-15_18.json"), "utf8")) as RawMetar[]);
const metarFrom = Math.min(...metars.map((o) => o.at));
const metarTo = Math.max(...metars.map((o) => o.at));

// ---------- build points ----------
interface Point {
  runId: string; train: string; station: string; t: number; actual: number;
  fogEta: number; ntesEta: number | null; delayNow: number;
  kmAhead: number; kmInFog: number; share: number; metarCount: number; routeKnownShare: number;
}

const byRun = await loadAll();
const finals = new Map<string, Run>();
for (const [id, recs] of byRun) finals.set(id, parseAt(id, recs.at(-1)!));
const finishTime = (r: Run): number | null => (r.state === "arrived" ? r.stops.at(-1)?.arr ?? null : null);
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
let ntesAbsent = 0;
const missingCoord = new Map<string, Set<string>>(); // run -> station codes with no coordinates
let snapshotsNoMetar = 0, snapshotsAll = 0;
const recOutsideMetar = { before: 0, after: 0 };

for (const [id, recs] of byRun) {
  const fin = finals.get(id)!;
  const targets = fin.stops.filter((s, i) => i > 0 && s.arrived && s.arr != null && s.schArr != null);
  if (!targets.length) continue;
  for (const rec of recs) {
    const run = parseAt(id, rec);
    if (run.state !== "running") continue;
    const lastKm = run.lastStation != null && run.kmByCode[run.lastStation] != null
      ? run.kmByCode[run.lastStation]
      : Math.max(0, ...run.stops.filter((s) => s.arrived || s.departed).map((s) => s.km));
    const history = historyFor(id, rec.t);
    const obs = latestAt(metars, rec.t);
    const route = Object.entries(run.kmByCode).map(([code, km]) => ({ code, km }));
    for (const r of route) if (!stationPos(r.code)) { (missingCoord.get(id) ?? missingCoord.set(id, new Set()).get(id)!).add(r.code); }
    let counted = false;
    for (const tg of targets) {
      const s = run.stops.find((x) => x.code === tg.code);
      if (!s || s.arrived || s.schArr == null) continue;
      if (s.km - lastKm < MIN_KM_AHEAD) continue;
      if (tg.arr! <= rec.t) continue;
      let p;
      try { p = predict({ runA: run, runB: dummyB(s.code, s.schArr), junction: s.code, history }); } catch { continue; }
      if (s.arr == null) ntesAbsent++;
      const fa = fogAhead(route, lastKm, s.km, obs);
      const known = route.filter((r) => r.km >= lastKm && r.km <= s.km && stationPos(r.code)).length;
      const all = route.filter((r) => r.km >= lastKm && r.km <= s.km).length;
      if (!counted) {
        counted = true; snapshotsAll++;
        if (!obs.length) snapshotsNoMetar++;
        if (rec.t < metarFrom) recOutsideMetar.before++;
        if (rec.t > metarTo) recOutsideMetar.after++;
      }
      points.push({
        runId: id, train: run.trainNo, station: s.code, t: rec.t, actual: tg.arr!,
        fogEta: p.a.predEta, ntesEta: s.arr, delayNow: p.a.delayNow,
        kmAhead: s.km - lastKm, kmInFog: fa.kmInFog, share: fa.kmInFog / (s.km - lastKm),
        metarCount: obs.length, routeKnownShare: all ? known / all : 0,
      });
    }
  }
}

// ---------- stats helpers ----------
const mean = (a: number[]) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a: number[]) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y); const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const sd = (a: number[]) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const r1 = (x: number) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : null);
const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : null);
function pearson(x: number[], y: number[]) {
  const mx = mean(x), my = mean(y);
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < x.length; i++) { sxy += (x[i] - mx) * (y[i] - my); sxx += (x[i] - mx) ** 2; syy += (y[i] - my) ** 2; }
  return sxx && syy ? sxy / Math.sqrt(sxx * syy) : NaN;
}
const absErr = (eta: number, actual: number) => Math.abs(eta - actual) / MIN;

const both = points.filter((p) => p.ntesEta != null);
const resid = (p: Point) => (p.actual - p.fogEta) / MIN; // minutes; positive = train came later than Fog Mode said
const runIds = [...new Set(both.map((p) => p.runId))];

// ---------- 2. residual by fog share ----------
const shareBuckets: [string, (p: Point) => boolean][] = [
  ["no fog (0)", (p) => p.kmInFog === 0],
  ["0-25%", (p) => p.share > 0 && p.share <= 0.25],
  ["25-50%", (p) => p.share > 0.25 && p.share <= 0.5],
  [">50%", (p) => p.share > 0.5],
];
const residBuckets = shareBuckets.map(([label, f]) => {
  const ps = both.filter(f); const r = ps.map(resid);
  return { label, n: ps.length, runs: new Set(ps.map((p) => p.runId)).size, meanResid: r1(mean(r)), medianResid: r1(median(r)), sdResid: r1(sd(r)), fogMae: r1(mean(ps.map((p) => absErr(p.fogEta, p.actual)))) };
});
const corr = pearson(both.map((p) => p.kmInFog), both.map(resid));
const corrShare = pearson(both.map((p) => p.share), both.map(resid));
const lateFogPts = both.filter((p) => p.delayNow >= 30);
const corrLate = pearson(lateFogPts.map((p) => p.kmInFog), lateFogPts.map(resid));

// ---------- 3. fit k, leave-one-run-out ----------
type Feature = (p: Point) => number;
const featAll: Feature = (p) => p.kmInFog;
const featLate: Feature = (p) => (p.delayNow >= 30 ? p.kmInFog : 0);
/** Least squares through the origin: residual (min) ~ k * feature (km). */
function fitK(ps: Point[], f: Feature): number {
  let sxy = 0, sxx = 0;
  for (const p of ps) { const x = f(p); sxy += x * resid(p); sxx += x * x; }
  return sxx ? sxy / sxx : 0;
}
const adj = (p: Point, k: number, f: Feature) => p.fogEta + k * f(p) * MIN;

const kAll = fitK(both, featAll), kLate = fitK(both, featLate);
const cv = (f: Feature) => {
  const out = new Map<Point, number>();
  const ks: Record<string, number> = {};
  for (const id of runIds) {
    const k = fitK(both.filter((p) => p.runId !== id), f);
    ks[id] = r3(k)!;
    for (const p of both.filter((q) => q.runId === id)) out.set(p, adj(p, k, f));
  }
  return { eta: (p: Point) => out.get(p)!, ks };
};
const cvAll = cv(featAll), cvLate = cv(featLate);
// Control: the same one-parameter term, but on plain distance ahead (no weather). If this gains as much as
// the fog term, the "fog" gain is just Fog Mode running a bit early on long stretches.
const featDist: Feature = (p) => p.kmAhead;
const cvDist = cv(featDist);
const kDist = fitK(both, featDist);

const ahead = (p: Point) => (p.actual - p.t) / MIN / 60;
const aheadBuckets: [string, (p: Point) => boolean][] = [
  ["0-1 h", (p) => ahead(p) < 1], ["1-3 h", (p) => ahead(p) >= 1 && ahead(p) < 3],
  ["3-6 h", (p) => ahead(p) >= 3 && ahead(p) < 6], ["6+ h", (p) => ahead(p) >= 6],
];
const OFFSETS = [-45, -30, -20, -10, 10, 20, 30, 45];
function connScore(ps: Point[], eta: (p: Point) => number) {
  let right = 0, total = 0;
  for (const p of ps) for (const d of OFFSETS) {
    const dep = p.actual + (TRANSFER_MIN + d) * MIN;
    if ((p.actual + TRANSFER_MIN * MIN <= dep) === (eta(p) + TRANSFER_MIN * MIN <= dep)) right++;
    total++;
  }
  return total ? Math.round((right / total) * 1000) / 10 : null;
}
function evalRow(label: string, ps: Point[]) {
  const mae = (eta: (p: Point) => number) => r1(mean(ps.map((p) => absErr(eta(p), p.actual))));
  return {
    label, n: ps.length,
    baseMae: mae((p) => p.fogEta), cvFogAllMae: mae(cvAll.eta), cvFogLateMae: mae(cvLate.eta), cvDistControlMae: mae(cvDist.eta), ntesMae: mae((p) => p.ntesEta!),
    baseConn: connScore(ps, (p) => p.fogEta), cvAllConn: connScore(ps, cvAll.eta), cvLateConn: connScore(ps, cvLate.eta), ntesConn: connScore(ps, (p) => p.ntesEta!),
  };
}
const evalTable = [
  evalRow("All points", both),
  ...aheadBuckets.map(([l, f]) => evalRow(l, both.filter(f))),
  evalRow("Late >=30 min", both.filter((p) => p.delayNow >= 30)),
  evalRow("Fog on route (kmInFog>0)", both.filter((p) => p.kmInFog > 0)),
];

// Per-run paired difference (equal weight per run) and bootstrap over runs.
const perRun = runIds.map((id) => {
  const ps = both.filter((p) => p.runId === id);
  return { id, n: ps.length, base: mean(ps.map((p) => absErr(p.fogEta, p.actual))), withFog: mean(ps.map((p) => absErr(cvAll.eta(p), p.actual))) };
});
const runDiff = perRun.map((r) => r.base - r.withFog); // positive = fog term helped
const improvedRuns = runDiff.filter((d) => d > 0.05).length, worsenedRuns = runDiff.filter((d) => d < -0.05).length;
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
const boot: number[] = [];
for (let b = 0; b < 2000; b++) {
  const pick = Array.from({ length: perRun.length }, () => perRun[Math.floor(rnd() * perRun.length)]);
  const w = pick.reduce((a, r) => a + r.n, 0);
  boot.push(pick.reduce((a, r) => a + (r.base - r.withFog) * r.n, 0) / w);
}
boot.sort((a, b) => a - b);
const ciDiff: [number, number] = [boot[Math.floor(0.025 * boot.length)], boot[Math.floor(0.975 * boot.length)]];

// ---------- data problems ----------
const withFog = both.filter((p) => p.kmInFog > 0);
const missingTotal = new Set([...missingCoord.values()].flatMap((s) => [...s]));
const lowRoute = both.filter((p) => p.routeKnownShare < 0.5).length;
const noMetarPts = both.filter((p) => p.metarCount === 0).length;
const iso = (e: number) => new Date(e + 330 * MIN).toISOString().slice(0, 16).replace("T", " ") + " IST";
const recTimes = [...byRun.values()].flatMap((r) => r.map((x) => x.t));
const dataProblems = {
  metarReports: metars.length, metarFrom: iso(metarFrom), metarTo: iso(metarTo), airports: new Set(metars.map((o) => o.id)).size,
  recordingsFrom: iso(Math.min(...recTimes)), recordingsTo: iso(Math.max(...recTimes)),
  snapshotsUsed: snapshotsAll, snapshotsWithNoMetarWithin150min: snapshotsNoMetar,
  snapshotsBeforeMetarStart: recOutsideMetar.before, snapshotsAfterMetarEnd: recOutsideMetar.after,
  pointsWithNoMetar: noMetarPts, pointsWithLessThanHalfRouteStopsKnown: lowRoute,
  pointsWithAnyFog: withFog.length, runsWithAnyFog: new Set(withFog.map((p) => p.runId)).size, totalRuns: runIds.length,
  stationsMissingCoordinates: [...missingTotal].sort(),
  medianRouteStopsKnownShare: r3(median(both.map((p) => p.routeKnownShare))),
  trainsWithFog: [...new Set(withFog.map((p) => p.train))].sort(),
};

// ---------- verdict ----------
const base = evalTable[0];
const gain = (base.baseMae ?? 0) - (base.cvFogAllMae ?? 0);
const gainLate = (base.baseMae ?? 0) - (base.cvFogLateMae ?? 0);
const best = gainLate > gain ? "late-only" : "all";
const bestGain = Math.max(gain, gainLate);
const significant = ciDiff[0] > 0;
const verdict = bestGain <= 0.05
  ? `No. Out of sample the fog term does not improve the estimate (MAE ${base.baseMae} -> ${base.cvFogAllMae} min, late-only ${base.cvFogLateMae}).`
  : significant
    ? `Yes, a little. Out of sample the fog term (${best}) cuts MAE by ${r1(bestGain)} min (${base.baseMae} -> ${best === "all" ? base.cvFogAllMae : base.cvFogLateMae}); bootstrap-over-runs 95% interval for the all-points gain is ${r1(ciDiff[0])} to ${r1(ciDiff[1])} min.`
    : `Not proven. The fog term (${best}) lowers out-of-sample MAE by ${r1(bestGain)} min (${base.baseMae} -> ${best === "all" ? base.cvFogAllMae : base.cvFogLateMae}), but the bootstrap-over-runs 95% interval for the all-points gain, ${r1(ciDiff[0])} to ${r1(ciDiff[1])} min, includes zero.`;

const result = {
  generatedAt: new Date().toISOString(),
  points: both.length, runs: runIds.length, pointsWithoutNtesEta: ntesAbsent,
  residualByFogShare: residBuckets,
  correlation: { residVsKmInFog: r3(corr), residVsShare: r3(corrShare), residVsKmInFogLateOnly: r3(corrLate), nLate: lateFogPts.length },
  fit: { kAllMinPerKm: r3(kAll), kLateOnlyMinPerKm: r3(kLate), kDistanceControlMinPerKm: r3(kDist), perHeldOutRunK_all: cvAll.ks },
  crossValidation: evalTable,
  perRunPairedDiff: { improvedRuns, worsenedRuns, unchangedRuns: runIds.length - improvedRuns - worsenedRuns, bootstrap95CI_allGainMin: [r3(ciDiff[0]), r3(ciDiff[1])] },
  dataProblems, verdict,
  caveats: ["Points from the same run are correlated: effective sample is closer to the number of runs.", "About 2 nights of data.", "METAR coverage is sparse: airports up to 90 km from the line, reports every 30-60 min."],
};
mkdirSync(join(ROOT, ".tmp"), { recursive: true });
writeFileSync(join(ROOT, ".tmp", "fog-factor.json"), JSON.stringify(result, null, 2) + "\n");

// ---------- print ----------
console.log(`Points ${both.length} (+${ntesAbsent} without NTES ETA) from ${runIds.length} runs. Fog on route in ${withFog.length} points (${result.dataProblems.runsWithAnyFog} runs).`);
console.log("\nResidual = actual - Fog Mode ETA (min), by share of route ahead in fog:");
console.table(residBuckets);
console.log("Pearson r (residual vs kmInFog):", r3(corr), "| vs share:", r3(corrShare), `| late>=30 only (n=${lateFogPts.length}):`, r3(corrLate));
console.log(`\nFitted k (all data): ${r3(kAll)} min per km in fog;  late-only variant: ${r3(kLate)}`);
console.log(`Control (distance ahead instead of fog km): k = ${r3(kDist)} min per km, CV MAE ${evalTable[0].cvDistControlMae} vs fog term ${evalTable[0].cvFogAllMae}`);
console.log("\nLeave-one-run-out MAE (min) and connection hit rate (%):");
console.table(evalTable);
console.log(`Per-run paired (equal weight): improved ${improvedRuns}, worsened ${worsenedRuns}, of ${runIds.length} runs. Bootstrap 95% CI for all-points MAE gain: ${r1(ciDiff[0])} to ${r1(ciDiff[1])} min`);
console.log("\nData problems:", JSON.stringify(dataProblems, null, 1));
console.log("\nCaveats: same-run points are correlated (effective n ~ runs); only ~2 nights; METAR coverage sparse (airports up to 90 km, 30-60 min apart).");
console.log("\nVERDICT:", verdict);
