/// <reference lib="webworker" />
/**
 * Service worker, built to /sw.js by vite-plugins/serviceWorkerPrecache.ts, which also
 * replaces __PRECACHE_MANIFEST__ with the list of every file in the build. Installing
 * caches all of them, so one online visit is enough for the whole app (lazy chunks
 * included) to work offline.
 */
import {
  isBuildAssetRequest,
  parsePushPayload,
  precacheName,
  resolveNotificationTargetUrl,
  routeRequest,
  shouldFallbackNavigationResponse,
  staleCacheNames,
  type PrecacheManifest
} from "./swRouting";

declare const __PRECACHE_MANIFEST__: PrecacheManifest;
declare const self: ServiceWorkerGlobalScope;

const manifest = __PRECACHE_MANIFEST__;
const cacheName = precacheName(manifest.version);
const base = new URL(self.registration.scope).pathname;
const precached = new Set(manifest.urls);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(cacheName);
      try {
        // addAll is all-or-nothing; a failure rejects install so this worker never activates.
        // "no-cache" revalidates against the server instead of trusting the HTTP cache.
        await cache.addAll(manifest.urls.map((url) => new Request(url, { cache: "no-cache" })));
      } catch (error) {
        await caches.delete(cacheName);
        throw error;
      }
      // Take over only after the new build's precache is complete.
      await self.skipWaiting();
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // Keep the most recent previous precache so already-open tabs can still load their lazy chunks.
      const stale = staleCacheNames(await caches.keys(), cacheName, { keepPrevious: 1 });
      await Promise.all(stale.map((name) => caches.delete(name)));
      await self.clients.claim();
    })()
  );
});

async function fromPrecache(key: string) {
  const cache = await caches.open(cacheName);
  return (await cache.match(key)) ?? (await caches.match(key));
}

self.addEventListener("fetch", (event) => {
  const route = routeRequest(event.request, { origin: self.location.origin, base, precached });
  if (route.kind === "bypass") {
    if (!isBuildAssetRequest(event.request, { origin: self.location.origin, base })) return;
    const assetKey = new URL(event.request.url).pathname;
    event.respondWith(caches.match(assetKey).then((cached) => cached ?? fetch(event.request)));
    return;
  }

  if (route.kind === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(event.request);
          if (!shouldFallbackNavigationResponse(response)) return response;
          const cached = await fromPrecache(route.fallbackUrl);
          return cached ?? response;
        } catch {
          const cached = await fromPrecache(route.fallbackUrl);
          return cached ?? new Response("Offline", { status: 503, statusText: "Offline" });
        }
      })()
    );
    return;
  }

  event.respondWith(fromPrecache(route.cacheKey).then((cached) => cached ?? fetch(event.request)));
});

self.addEventListener("push", (event) => {
  let raw: unknown = null;
  try {
    raw = event.data?.json() ?? null;
  } catch {
    const text = event.data?.text();
    raw = text ? { body: text } : null;
  }
  const notification = parsePushPayload(raw);
  const icon = new URL(`${base}icon-192.png`, self.location.origin).href;
  event.waitUntil(
    self.registration.showNotification(notification.title, {
      body: notification.body,
      tag: notification.tag,
      icon,
      badge: icon,
      data: { url: notification.url, kind: notification.kind }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const data = event.notification.data as { url?: unknown; kind?: unknown } | undefined;
  const targetUrl = resolveNotificationTargetUrl(data?.url, {
    origin: self.location.origin,
    base
  });
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const matching =
        windows.find((client) => client.url === targetUrl) ??
        windows.find((client) => client.url.startsWith(self.location.origin));
      if (matching) {
        await matching.focus();
        if (data?.kind === "agreement_open" || data?.kind === "agreement_bounced") {
          matching.postMessage({ type: "poker-tracker:open-inbox" });
        }
        return;
      }
      await self.clients.openWindow(targetUrl);
    })()
  );
});
