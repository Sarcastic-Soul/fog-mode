// Fog Mode service worker: shows alert notifications. No offline caching on purpose:
// train data must be fresh, and a stale copy of the app is worse than none.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let msg = { title: "Fog Mode", body: "Your connection changed.", url: "/", tag: "fog" };
  try {
    msg = { ...msg, ...e.data.json() };
  } catch {
    /* keep the default */
  }
  e.waitUntil(
    self.registration.showNotification(msg.title, {
      body: msg.body,
      tag: msg.tag,
      renotify: true,
      icon: "/icon-192.png",
      badge: "/badge-96.png",
      data: { url: msg.url },
    }),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url || "/";
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      const same = wins.find((w) => w.url === url);
      return same ? same.focus() : self.clients.openWindow(url);
    }),
  );
});
