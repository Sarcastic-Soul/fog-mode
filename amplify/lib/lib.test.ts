import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { encodePayload, decodePayload } from "./ntes";
import { parseBetween, parseBoard, parseRun, parseSchedule, parseTrainInfo } from "./parse";
import { predict } from "./predict";
import { fogAhead, latestAt, parseMetars, stationPos, visibilityM } from "./fog";
import { findAlternatives, planTrip, stayOnOptions } from "./trip";
import { parseAdvice } from "./advice";
import type { Run, Stop } from "./parse";
import { fmtClock, ist, parseClockNear, parseDayMonTime, parseDelay, MIN } from "./time";

const fx = (name: string) => JSON.parse(readFileSync(`fixtures/ntes/${name}.json`, "utf8"));

describe("time", () => {
  it("parses delays", () => {
    expect(parseDelay("03:17")).toBe(197);
    expect(parseDelay("On Time")).toBe(0);
    expect(parseDelay("RT")).toBe(0);
    expect(parseDelay("-00:05")).toBe(-5);
    expect(parseDelay("")).toBeNull();
  });
  it("picks the right year across New Year", () => {
    const ref = ist(2026, 11, 31, 22, 0);
    expect(parseDayMonTime("01:10 01-Jan", ref)).toBe(ist(2027, 0, 1, 1, 10));
    expect(parseDayMonTime("Source", ref)).toBeNull();
  });
  it("places a bare clock time after its anchor", () => {
    const sta = ist(2026, 11, 17, 23, 40);
    expect(parseClockNear("00:37", sta)).toBe(ist(2026, 11, 18, 0, 37));
    expect(fmtClock(ist(2026, 11, 17, 9, 5))).toBe("09:05");
  });
});

describe("ntes crypto", () => {
  it("round-trips a payload", () => {
    const wire = encodePayload('{"a":1}');
    expect(wire).toMatch(/^[0-9A-F]{32}#[0-9A-F]+$/);
    expect(decodePayload(wire)).toEqual({ a: 1 });
  });
});

describe("parse", () => {
  it("reads a running train", () => {
    const run = parseRun(fx("live_12302"), "12302", "17-Dec-2026");
    expect(run.state).toBe("running");
    expect(run.delayNow).toBe(231);
    expect(run.lastStation).toBe("CMR");
    expect(run.kmByCode.CMR).toBeGreaterThan(0);
    const cnb = run.stops.find((s) => s.code === "CNB")!;
    expect(cnb.schArr).toBe(ist(2026, 11, 17, 21, 30));
    expect(cnb.arr).toBe(ist(2026, 11, 18, 0, 47));
    expect(cnb.arrDelay).toBe(197);
    expect(cnb.platform).toBe("6");
    expect(run.notice).toContain("Rescheduled");
  });
  it("reads a finished train", () => {
    const run = parseRun(fx("live_12302_2026-12-16"), "12302", "16-Dec-2026");
    expect(run.state).toBe("arrived");
    expect(run.stops.at(-1)!.arrDelay).toBe(11);
  });
  it("reads schedule, info, board and between", () => {
    const s = parseSchedule(fx("schedule_12302"));
    expect(s.stops.find((x) => x.code === "HWH")!.day).toBe(2);
    expect(parseTrainInfo(fx("train_info_12302")).runs[1].state).toBe("arrived");
    const board = parseBoard(fx("station_CNB"));
    const raj = board.find((b) => b.trainNo === "12302")!;
    expect(raj.expArr).toBe(ist(2026, 11, 18, 0, 47));
    expect(raj.depDelay).toBe(193);
    expect(parseBetween(fx("between_CNB_HWH")).length).toBeGreaterThan(5);
  });
});

describe("trip planning", () => {
  it("finds the start dates for both trains", () => {
    const plan = planTrip(parseSchedule(fx("schedule_12302")), parseSchedule(fx("schedule_12533")), "CNB", "2026-12-17");
    expect(plan.startDateA).toBe("17-Dec-2026");
    expect(plan.startDateB).toBe("17-Dec-2026");
    expect(plan.plannedBufferMin).toBe(100); // 21:30 -> 23:10
  });

  it("rejects dates that don't exist or days the train doesn't run", () => {
    const a = parseSchedule(fx("schedule_12302"));
    const b = parseSchedule(fx("schedule_12533"));
    expect(() => planTrip(a, b, "CNB", "2026-02-30")).toThrow(/not a real date/);
    expect(() => planTrip(a, b, "CNB", "2026-13-45")).toThrow(/not a real date/);
    if (!/daily/i.test(a.daysOfRun) && !/fri/i.test(a.daysOfRun))
      expect(() => planTrip(a, b, "CNB", "2026-12-18")).toThrow(/doesn't reach/); // a Friday
  });
});

describe("prediction", () => {
  const runA = parseRun(fx("live_12302"), "12302", "17-Dec-2026");
  const runB = parseRun(fx("live_12533"), "12533", "17-Dec-2026");
  const history = ["16", "15", "14"].map((d) => parseRun(fx(`live_12302_2026-12-${d}`), "12302", `${d}-Dec-2026`));

  it("flags the fog-delayed Rajdhani connection as high risk", () => {
    const p = predict({ runA, runB, junction: "CNB", history });
    expect(p.risk).toBe("high");
    expect(p.missChance).toBeGreaterThan(0.95);
    expect(p.slackMin).toBeLessThan(-60);
    expect(p.parts.historyRuns).toBe(3);
    expect(p.parts.momentumMin).not.toBeNull();
    expect(p.reasons.join(" ")).toMatch(/late/);
  });

  it("is low risk when train A is on time with a big buffer", () => {
    const onTime = parseRun(fx("live_12302_2026-12-16"), "12302", "16-Dec-2026");
    // Pretend A is still before the junction, on time.
    const early = { ...onTime, state: "running" as const, delayNow: 0, lastStation: "NDLS",
      stops: onTime.stops.map((s, i) => (i === 0 ? s : { ...s, arrived: false, departed: false, arrDelay: 0, depDelay: 0 })) };
    const b = { ...runB, stops: runB.stops.map((s) => s.code === "CNB" ? { ...s, schDep: ist(2026, 11, 16, 23, 10), dep: ist(2026, 11, 16, 23, 10) } : s) };
    const p = predict({ runA: early, runB: b, junction: "CNB", history });
    expect(p.risk).toBe("low");
    expect(p.slackMin).toBeGreaterThan(30);
  });

  it("never predicts an arrival or departure in the past", () => {
    const now = ist(2026, 11, 18, 3, 0); // well after both NTES estimates
    const p = predict({ runA, runB: { ...runB, stops: runB.stops.map((s) => (s.code === "CNB" ? { ...s, departed: false } : s)) }, junction: "CNB", history, now });
    expect(p.a.predEta).toBeGreaterThanOrEqual(now);
    expect(p.a.predLow).toBeGreaterThanOrEqual(now);
    expect(p.b.expDep).toBeGreaterThanOrEqual(now);
  });

  it("calls the connection missed when train B is cancelled", () => {
    const p = predict({ runA, runB: { ...runB, state: "cancelled" as const }, junction: "CNB", history });
    expect(p.risk).toBe("missed");
    expect(p.reasons[0]).toMatch(/cancelled/);
  });

  it("suggests alternatives from the junction", () => {
    const p = predict({ runA, runB, junction: "CNB", history });
    const alts = findAlternatives({
      between: parseBetween(fx("between_CNB_HWH")),
      board: parseBoard(fx("station_CNB")),
      junction: "CNB",
      readyAt: p.a.predEta + p.transferMin * MIN,
    });
    expect(alts.length).toBeGreaterThan(0);
    for (const a of alts) expect(a.expDep).toBeGreaterThanOrEqual(p.a.predEta + p.transferMin * MIN + a.crossMin * MIN);
  });
  it("offers trains from other stations in the same city, with time to get there", () => {
    const readyAt = ist(2026, 11, 18, 1, 30);
    const between = parseBetween(fx("between_CNB_HWH"));
    expect(between.some((t) => t.fromStation === "GOY")).toBe(true);
    const alts = findAlternatives({ between, board: [], junction: "CNB", readyAt, limit: 50 });
    const goy = alts.filter((a) => a.fromStation === "GOY");
    expect(goy.length).toBeGreaterThan(0);
    for (const a of goy) {
      expect(a.crossMin).toBe(60);
      expect(a.fromName).toBeTruthy();
      expect(a.expDep).toBeGreaterThanOrEqual(readyAt + 60 * MIN);
    }
    for (const a of alts.filter((x) => x.fromStation === "CNB")) expect(a.crossMin).toBe(0);
  });
});

describe("fog", () => {
  const metars = JSON.parse(readFileSync("fixtures/metar/2026-12-15_18.json", "utf8"));
  it("reads visibility in metres from the METAR text", () => {
    expect(visibilityM({ icaoId: "VILK", lat: 0, lon: 0, rawOb: "METAR VILK 172300Z VRB02KT 0050 R27/0150 FG VV/// 08/08 Q1015" })).toBe(50);
    expect(visibilityM({ icaoId: "VIGR", lat: 0, lon: 0, rawOb: "METAR VIGR 180230Z 00000KT 900 FG SKC 07/07 Q1019 NOSIG" })).toBe(900);
    expect(visibilityM({ icaoId: "VIJU", lat: 0, lon: 0, rawOb: "METAR VIJU 180830Z 32003KT 3000S HZ BKN090 17/07 Q1018" })).toBe(3000);
    expect(visibilityM({ icaoId: "X", lat: 0, lon: 0, rawOb: "METAR X 180830Z 32003KT CAVOK 17/07 Q1018" })).toBe(10000);
    expect(visibilityM({ icaoId: "X", lat: 0, lon: 0, visib: "10+" })).toBe(10000);
  });
  it("takes the latest report per airport at a time", () => {
    const obs = latestAt(parseMetars(metars), ist(2026, 11, 18, 4, 40));
    const lko = obs.find((o) => o.id === "VILK")!;
    expect(lko.place).toBe("Lucknow");
    expect(lko.visM).toBe(50);
    expect(lko.wx).toBe("FG");
    expect(obs.every((o) => o.at <= ist(2026, 11, 18, 4, 40))).toBe(true);
  });
  it("finds fog on the route ahead", () => {
    const obs = latestAt(parseMetars(metars), ist(2026, 11, 18, 4, 40));
    // New Delhi -> Kanpur on the Rajdhani, checked every 20 km: Delhi in mist, dense fog near Kanpur (Lucknow airport).
    const run = parseRun(fx("live_12302"), "12302", "17-Dec-2026");
    const jKm = run.stops.find((s) => s.code === "CNB")!.km;
    const f = fogAhead(run.stops, 0, jKm, obs);
    expect(f.points.length).toBeGreaterThan(10);
    expect(f.worst?.place).toBe("Lucknow");
    expect(f.worst?.level).toBe("dense");
    expect(f.kmInFog).toBeGreaterThan(0);
    expect(stationPos("NDLS")).not.toBeNull();
    expect(stationPos("PRYJ")).not.toBeNull();
  });
});

describe("staying on train A", () => {
  const t0 = ist(2026, 11, 18, 2, 0);
  const stop = (code: string, km: number, schMin: number): Stop => ({
    code, name: code, km, schArr: t0 + schMin * MIN, schDep: t0 + (schMin + 5) * MIN,
    arr: null, dep: null, arrDelay: null, depDelay: null, arrived: false, departed: false, platform: null,
  });
  const run = (no: string, stops: Stop[]) => ({ trainNo: no, trainName: no, stops }) as unknown as Run;
  // A: J at +0, X at +60, D at +120.  B: J at +10, X at +150 (slow), Y at +200.
  const runA = run("A", [stop("S", 0, -60), stop("J", 100, 0), stop("X", 160, 60), stop("D", 220, 120)]);
  const runB = run("B", [stop("J", 0, 10), stop("X", 60, 150), stop("Y", 120, 200)]);
  const base = { runA, runB, junction: "J", transferMin: 15, now: t0 };

  it("finds a later stop where A still gets there before B leaves", () => {
    const [o] = stayOnOptions({ ...base, destination: null, aDelayMin: 40 });
    expect(o.kind).toBe("catch-b");
    expect(o.code).toBe("X");
    expect(o.aArr).toBe(t0 + 100 * MIN); // 60 + 40 min late
    expect(o.slackMin).toBe(155 - 100 - 15);
  });
  it("offers nothing when A is too late everywhere", () => {
    expect(stayOnOptions({ ...base, destination: null, aDelayMin: 200 })).toEqual([]);
  });
  it("says when A itself goes to the destination", () => {
    const out = stayOnOptions({ ...base, destination: "D", aDelayMin: 30 });
    expect(out[0]).toMatchObject({ kind: "destination", code: "D", aArr: t0 + 150 * MIN });
  });
});

describe("advice reply", () => {
  const ok = { en: { headline: "Uncertain.", steps: ["Stay on.", ""] }, hi: { headline: "पक्का नहीं।", steps: ["बने रहें।"] } };
  it("takes the JSON out of extra text and drops empty steps", () => {
    const a = parseAdvice("Here you go:\n" + JSON.stringify(ok) + "\nThanks");
    expect(a?.en.steps).toEqual(["Stay on."]);
    expect(a?.hi.headline).toBe("पक्का नहीं।");
  });
  it("rejects replies missing a language or with no steps", () => {
    expect(parseAdvice(JSON.stringify({ en: ok.en }))).toBeNull();
    expect(parseAdvice(JSON.stringify({ en: ok.en, hi: { headline: "x", steps: [] } }))).toBeNull();
    expect(parseAdvice("not json")).toBeNull();
  });
});
