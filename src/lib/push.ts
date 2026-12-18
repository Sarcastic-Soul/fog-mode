// Alerts as notifications on this device (Web Push). Works in Chrome, Edge, Firefox and
// desktop Safari; on iPhone only after "Add to Home Screen" (iOS 16.4+).
import { VAPID_PUBLIC_KEY } from "../../amplify/lib/push-config";
import { subscribePush } from "./api";

export type PushState = "unsupported" | "ios-install" | "denied" | "ready" | "on";

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export function pushState(): PushState {
  const supported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (!supported) return isIos() && !standalone() ? "ios-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  return "ready";
}

function keyBytes(base64url: string) {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Ask permission, subscribe this browser, and tell the server to push this trip's alerts here. */
export async function enablePush(tripId: string): Promise<PushState> {
  const reg = await navigator.serviceWorker.register("/sw.js");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm === "denied" ? "denied" : "ready";
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) }));
  await subscribePush(tripId, sub.toJSON());
  localStorage.setItem(`push:${tripId}`, "1");
  return "on";
}

export const pushOnFor = (tripId: string) => localStorage.getItem(`push:${tripId}`) === "1";
