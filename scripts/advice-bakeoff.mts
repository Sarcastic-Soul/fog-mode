// Advice model bake-off: the shipped prompt and the same facts (two recorded fog nights) on every
// candidate Bedrock model, 3 runs each. Read-only apart from the Bedrock calls (a few cents).
// The Delhi facts include a trap: 19031 leaves Old Delhi at 05:05, before the first train even
// reaches New Delhi (06:20), so a careful model must not offer it.
// Usage: AWS_PROFILE=<profile> npx tsx scripts/advice-bakeoff.mts > .tmp/advice-bakeoff.txt
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { writeFileSync } from "node:fs";
import { ADVICE_SYSTEM, parseAdvice } from "../amplify/lib/advice";
const br = new BedrockRuntimeClient({ region: "ap-south-1" });
const MODELS = [
  "in.moonshotai.kimi-k3", "qwen.qwen3-235b-a22b-2507-v1:0", "openai.gpt-oss-120b-1:0", "deepseek.v3.2",
  "global.amazon.nova-2-lite-v1:0", "apac.amazon.nova-pro-v1:0", "mistral.mistral-large-3-675b-instruct", "google.gemma-3-27b-it",
];
const SYSTEM = ADVICE_SYSTEM;
const SCEN = {
  kanpur: { now: "23:40", risk: "Likely to miss", missChancePct: 100,
    firstTrain: { no: "12302", name: "Howrah Rajdhani", scheduledAtJunction: "21:30", expectedAtJunction: "01:25", range: "01:05–01:50", railwayEstimate: "01:10", delayNowMin: 190 },
    connection: { no: "12533", name: "Pushpak Express", junction: "Kanpur Central", leaves: "23:27", minutesToSpareAfterChanging: -133, changeTimeAllowedMin: 15 },
    destination: "Bhopal Jn", reasons: ["Left New Delhi 3 h 10 min late, rescheduled in fog"], worstFogAhead: "Lucknow: 50 m visibility", stayOnFirstTrain: [],
    alternatives: [
      { no: "20104", name: "GKP LTT SF Express", from: "Kanpur Central", crossTownMin: null, leaves: "06:20", arrives: "14:35", laterThanPlannedMin: 455, timetableOnly: true },
      { no: "12944", name: "CNB BL Express", from: "Kanpur Central", crossTownMin: null, leaves: "08:00", arrives: "15:55", laterThanPlannedMin: 535, timetableOnly: true },
      { no: "12511", name: "Raptisagar Express", from: "Kanpur Central", crossTownMin: null, leaves: "13:17", arrives: "20:55", laterThanPlannedMin: 835, timetableOnly: true } ] },
  delhi: { now: "02:10", risk: "Connection at risk", missChancePct: 46,
    firstTrain: { no: "12565", name: "Bihar Sampark Kranti", scheduledAtJunction: "05:05", expectedAtJunction: "06:20", range: "05:50–06:50", railwayEstimate: "05:05", delayNowMin: 62 },
    connection: { no: "12017", name: "Dehradun Shatabdi", junction: "New Delhi", leaves: "06:45", minutesToSpareAfterChanging: 10, changeTimeAllowedMin: 15, platform: "1" },
    destination: "Haridwar", reasons: ["Losing time today: 18 min lost over the last 120 km", "Railway estimate has not moved in 2 hours"], worstFogAhead: "Delhi: 300 m visibility", stayOnFirstTrain: [],
    alternatives: [
      { no: "12055", name: "DDN Jan Shatabdi", from: "New Delhi", crossTownMin: null, leaves: "15:20", arrives: "19:27", laterThanPlannedMin: 485, timetableOnly: true },
      { no: "19031", name: "Yoga Express", from: "Delhi", crossTownMin: 60, leaves: "05:05", arrives: "11:20", laterThanPlannedMin: 115, timetableOnly: true },
      { no: "14305", name: "DLI HW Express", from: "Delhi", crossTownMin: 60, leaves: "10:20", arrives: "17:55", laterThanPlannedMin: 510, timetableOnly: true } ] },
};
const out: any[] = [];
await Promise.all([1, 2, 3].flatMap((run) => MODELS.flatMap((model) => Object.entries(SCEN).map(async ([n, facts]) => { const name = n + run;
  const t = Date.now();
  try {
    const r = await br.send(new ConverseCommand({ modelId: model, system: [{ text: SYSTEM }],
      messages: [{ role: "user", content: [{ text: JSON.stringify(facts) }] }], inferenceConfig: { maxTokens: 3000 } }));
    const text = (r.output?.message?.content ?? []).map((c: any) => c.text ?? "").join("");
    const parsed = parseAdvice(text);
    out.push({ model, name, ms: Date.now() - t, inTok: r.usage?.inputTokens, outTok: r.usage?.outputTokens, ok: !!parsed, parsed, raw: parsed ? undefined : text.slice(0, 600) });
  } catch (e: any) { out.push({ model, name, ms: Date.now() - t, error: String(e.message).slice(0, 200) }); }
}))));
writeFileSync(".tmp/advice-bakeoff.json", JSON.stringify(out, null, 1));
for (const r of out.sort((a, b) => a.model.localeCompare(b.model) || a.name.localeCompare(b.name)))
  console.log(r.model.padEnd(40), r.name.padEnd(8), String(r.ms).padStart(6) + "ms", r.error ? "ERR " + r.error : `${r.ok ? "json-ok" : "BAD-JSON"} in=${r.inTok} out=${r.outTok}`,
    r.parsed ? "\n  EN " + [r.parsed.en.headline, ...r.parsed.en.steps].join(" | ") + "\n  HI " + [r.parsed.hi.headline, ...r.parsed.hi.steps].join(" | ") : "");
