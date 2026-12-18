// Web Push: alerts as phone/desktop notifications, no app store and no SMS rules.
// Subscriptions are kept per trip in the cache table and expire with the trip.
import { sendNotification } from "web-push";
import { VAPID_PUBLIC_KEY, VAPID_SUBJECT } from "./push-config";

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

// Only real browser push services, so the Lambda can't be pointed at any other URL.
const PUSH_HOSTS = [
  /(^|\.)fcm\.googleapis\.com$/, // Chrome, Edge, Android
  /(^|\.)push\.services\.mozilla\.com$/, // Firefox
  /(^|\.)push\.apple\.com$/, // Safari, iPhone (installed to Home Screen)
  /(^|\.)notify\.windows\.com$/, // Windows
];

export function parseSubscription(raw: unknown): PushSub | null {
  const v = typeof raw === "string" ? safeJson(raw) : raw;
  if (!v || typeof v !== "object") return null;
  const s = v as Partial<PushSub>;
  if (typeof s.endpoint !== "string" || s.endpoint.length > 1000) return null;
  let url: URL;
  try {
    url = new URL(s.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !PUSH_HOSTS.some((re) => re.test(url.hostname))) return null;
  const p256dh = s.keys?.p256dh;
  const auth = s.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || p256dh.length > 200 || auth.length > 100) return null;
  return { endpoint: s.endpoint, keys: { p256dh, auth } };
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag: string;
}

/** Sends to every subscription. Returns the endpoints that are gone (to forget them). */
export async function sendPush(subs: PushSub[], msg: PushMessage): Promise<string[]> {
  const key = process.env.VAPID_PRIVATE_KEY;
  if (!subs.length) return [];
  if (!key) {
    console.error("push skipped: VAPID_PRIVATE_KEY is not set");
    return [];
  }
  const vapidDetails = { subject: VAPID_SUBJECT, publicKey: VAPID_PUBLIC_KEY, privateKey: key };
  const gone: string[] = [];
  await Promise.all(
    subs.map(async (s) => {
      try {
        await sendNotification(s, JSON.stringify(msg), { TTL: 3600, urgency: "high", timeout: 8000, vapidDetails });
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) {
          console.log("push subscription gone", code, new URL(s.endpoint).host);
          gone.push(s.endpoint);
        }
        else console.error("push failed", code, (e as Error).message);
      }
    }),
  );
  return gone;
}
