// "What should I do?": a short plan in English and Hindi, written by Claude on Amazon Bedrock
// from the numbers Fog Mode already worked out. Claude only words the advice: every time,
// train and chance comes from the facts we pass in, and the prompt forbids adding others.
// Called only when the risk goes up (the same moment an alert goes out), so a trip costs
// a few cents at most.
import { AnthropicBedrockMantle } from "@anthropic-ai/bedrock-sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";

export const ADVICE_MODEL = "anthropic.claude-opus-5-5";

export interface Advice {
  en: { headline: string; steps: string[] };
  hi: { headline: string; steps: string[] };
  model: string;
  at: number;
}

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["en", "hi"],
  properties: {
    en: {
      type: "object",
      additionalProperties: false,
      required: ["headline", "steps"],
      properties: { headline: { type: "string" }, steps: { type: "array", items: { type: "string" } } },
    },
    hi: {
      type: "object",
      additionalProperties: false,
      required: ["headline", "steps"],
      properties: { headline: { type: "string" }, steps: { type: "array", items: { type: "string" } } },
    },
  },
} as const;

const SYSTEM = `You help a train passenger in India whose first train is running late in winter fog and who may miss a connecting train.
You get the facts as JSON: estimates, chances and options already worked out by a model. Turn them into what the passenger should do now.

Rules:
- Use only the facts given. Never invent trains, times, platforms, fares, rules or phone numbers. If a fact is missing, leave it out.
- Times are 24-hour IST, exactly as given.
- Headline: one sentence, at most 14 words, saying how things stand.
- Steps: 2 to 4 short steps in the order to do them, each at most 25 words, plain everyday words.
- Prefer, in this order: staying on the first train if an option says that works; then the earliest alternative; mention crossing to another station only with the time allowed.
- If the connection still looks fine, say so and say what to watch for; do not tell them to change plans.
- If the chance of missing is 30-70%, say it is uncertain and give a fallback.
- Write the same advice twice: "en" in English, "hi" in simple, natural Hindi (Devanagari) as people speak it at a station; keep train numbers and times in digits.`;

let client: AnthropicBedrockMantle | null = null;

export async function writeAdvice(facts: unknown): Promise<Advice | null> {
  client ??= new AnthropicBedrockMantle({ awsRegion: process.env.AWS_REGION, timeout: 25_000, maxRetries: 1 });
  const res = await client.messages.parse({
    model: ADVICE_MODEL,
    max_tokens: 4000,
    output_config: { effort: "low", format: jsonSchemaOutputFormat(SCHEMA) },
    system: SYSTEM,
    messages: [{ role: "user", content: JSON.stringify(facts) }],
  });
  if (res.stop_reason !== "end_turn" || !res.parsed_output) {
    console.error("advice not usable", res.stop_reason);
    return null;
  }
  const out = res.parsed_output;
  const clip = (s: { headline: string; steps: string[] }) => ({
    headline: s.headline.slice(0, 200),
    steps: s.steps.slice(0, 4).map((x) => x.slice(0, 300)),
  });
  console.log("advice tokens", res.usage.input_tokens, res.usage.output_tokens);
  return { en: clip(out.en), hi: clip(out.hi), model: ADVICE_MODEL, at: Date.now() };
}
