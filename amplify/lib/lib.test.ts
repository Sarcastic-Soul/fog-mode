import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { encodePayload, decodePayload } from "./ntes";
import { parseBetween, parseBoard, parseRun, parseSchedule, parseTrainInfo } from "./parse";
import { predict } from "./predict";
import { findAlternatives, planTrip } from "./trip";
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
    for (const a of alts) expect(a.expDep).toBeGreaterThanOrEqual(p.a.predEta + p.transferMin * MIN);
  });
});
