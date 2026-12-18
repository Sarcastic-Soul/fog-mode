// "What should I do?": a short plan in English and Hindi, written by an LLM on Amazon Bedrock
// from the numbers Fog Mode already worked out. The model only words the advice: every time,
// train and chance comes from the facts we pass in, and the prompt forbids adding others.
//
// Model choice (bake-off, 18 Dec 2026, scripts/advice-bakeoff.mts, two recorded fog nights):
// Kimi K3 was the only one of 8 usable models with no factual slips in 8 runs. It never offered
// a train that leaves before you can get there, and it wrote clean, natural Hindi. Qwen3 235B,
// DeepSeek V3.2, Mistral Large 3, Gemma 3 and Nova Pro offered an impossible train;
// gpt-oss-120b misspelt station names in Hindi. Called through the India inference profile,
// so requests stay in ap-south-1 / ap-south-2.
// Cost about $0.05 a call; only called when the risk goes up or clears.
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

export const ADVICE_MODEL = "in.moonshotai.kimi-k3";

export interface AdviceText {
  headline: string;
  steps: string[];
}
export interface Advice {
  en: AdviceText;
  hi: AdviceText;
  model: string;
  at: number;
}

export const ADVICE_SYSTEM = `You help a train passenger in India whose first train is running late in winter fog and who may miss a connecting train.
You get the facts as JSON: estimates, chances and options already worked out by a model. Turn them into what the passenger should do now.
Rules:
- Use only the facts given. Never invent trains, times, platforms, fares, rules or phone numbers. If a fact is missing, leave it out.
- Times are 24-hour IST, exactly as given.
- Headline: one sentence, at most 14 words, saying how things stand.
- Steps: 2 to 4 short steps in the order to do them, each at most 25 words, plain everyday words.
- Prefer, in this order: staying on the first train if an option says that works; then the earliest alternative; mention crossing to another station only with the time allowed.
- If the connection still looks fine, say so and say what to watch for; do not tell them to change plans.
- If the chance of missing is 30-70%, say it is uncertain and give a fallback.
- Write the same advice twice: "en" in English, "hi" in simple, natural Hindi (Devanagari) as people speak it at a station; keep train numbers and times in digits. In Hindi, write station and train names in Devanagari too (नई दिल्ली, पुष्पक एक्सप्रेस), not in English letters.
Reply with only a JSON object, no other text: {"en":{"headline":"...","steps":["..."]},"hi":{"headline":"...","steps":["..."]}}`;

/** Pulls the JSON object out of the reply and checks its shape. Null if it isn't usable. */
export function parseAdvice(text: string): { en: AdviceText; hi: AdviceText } | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let v: unknown;
  try {
    v = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const part = (x: unknown): AdviceText | null => {
    const o = x as Partial<AdviceText> | undefined;
    if (!o || typeof o.headline !== "string" || !Array.isArray(o.steps)) return null;
    const steps = o.steps.filter((s): s is string => typeof s === "string" && s.trim() !== "");
    if (!o.headline.trim() || steps.length === 0) return null;
    return { headline: o.headline.trim().slice(0, 200), steps: steps.slice(0, 4).map((s) => s.trim().slice(0, 300)) };
  };
  const en = part((v as { en?: unknown })?.en);
  const hi = part((v as { hi?: unknown })?.hi);
  return en && hi ? { en, hi } : null;
}

let client: BedrockRuntimeClient | null = null;

export async function writeAdvice(facts: unknown): Promise<Advice | null> {
  client ??= new BedrockRuntimeClient({ region: process.env.AWS_REGION });
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await client.send(
      new ConverseCommand({
        modelId: ADVICE_MODEL,
        system: [{ text: ADVICE_SYSTEM }],
        messages: [{ role: "user", content: [{ text: JSON.stringify(facts) }] }],
        inferenceConfig: { maxTokens: 6000 },
      }),
      { abortSignal: AbortSignal.timeout(25_000) },
    );
    const text = (res.output?.message?.content ?? []).map((c) => c.text ?? "").join("");
    const parsed = parseAdvice(text);
    console.log("advice", { attempt, ok: !!parsed, stop: res.stopReason, out: res.usage?.outputTokens, ms: res.metrics?.latencyMs });
    if (parsed) return { ...parsed, model: ADVICE_MODEL, at: Date.now() };
  }
  return null;
}
