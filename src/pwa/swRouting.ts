/**
 * Pure routing and cache-naming rules for the service worker (src/pwa/serviceWorker.ts).
 * Kept free of worker globals so they can be unit tested.
 */

/** Written into the built sw.js by vite-plugins/serviceWorkerPrecache.ts. */
export type PrecacheManifest = {
  /** Hash of every precached file's path and content; changes whenever any of them does. */
  version: string;
  /** Root-relative URLs of every build file, with index.html listed as the base path ("/"). */
  urls: string[];
};

export const CACHE_PREFIX = "poker-tracker-";
export const PRECACHE_PREFIX = `${CACHE_PREFIX}precache-`;

export function precacheName(version: string) {
  return `${PRECACHE_PREFIX}${version}`;
}

/**
 * Caches this app owns that are not the current precache (older builds, the pre-manifest shell cache).
 * Pass `keepPrevious` to retain the most recent previous precache(s) so open tabs running the prior
 * build can still load their lazy chunks until they reload.
 */
export function staleCacheNames(
  names: readonly string[],
  currentCache: string,
  options?: { keepPrevious?: number }
) {
  const keepPrevious = Math.max(0, options?.keepPrevious ?? 0);
  const owned = names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== currentCache);
  if (keepPrevious === 0) return owned;
  const previousPrecaches = owned.filter((name) => name.startsWith(PRECACHE_PREFIX));
  const kept = new Set(previousPrecaches.slice(-keepPrevious));
  return owned.filter((name) => !kept.has(name));
}

/** Whether a navigation response should fall back to the precached app shell (origin/gateway 5xx). */
export function shouldFallbackNavigationResponse(response: { status: number }): boolean {
  return response.status >= 500;
}

/** Same-origin hashed build asset request (used to serve lazy chunks from a retained previous precache). */
export function isBuildAssetRequest(
  request: Pick<RoutableRequest, "method" | "url">,
  scope: { origin: string; base: string }
): boolean {
  if (request.method !== "GET") return false;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || url.search) return false;
  const prefix = scope.base.endsWith("/") ? scope.base : `${scope.base}/`;
  return url.pathname.startsWith(`${prefix}assets/`);
}

export type SwRoute =
  /** Leave to the browser: non-GET, cross-origin (Convex, APIs), or not part of the build. */
  | { kind: "bypass" }
  /** Page load: network first, then the precached index.html. */
  | { kind: "navigate"; fallbackUrl: string }
  /** Build file: served from the precache, network only if it is somehow missing. */
  | { kind: "precache"; cacheKey: string };

export type RoutableRequest = { method: string; url: string; mode: string };

export function routeRequest(
  request: RoutableRequest,
  scope: { origin: string; base: string; precached: ReadonlySet<string> }
): SwRoute {
  if (request.method !== "GET") return { kind: "bypass" };
  const url = new URL(request.url);
  if (url.origin !== scope.origin) return { kind: "bypass" };
  if (request.mode === "navigate") return { kind: "navigate", fallbackUrl: scope.base };
  if (!url.search && scope.precached.has(url.pathname)) return { kind: "precache", cacheKey: url.pathname };
  return { kind: "bypass" };
}

export type ParsedPushNotification = {
  title: string;
  body: string;
  tag: string;
  url: string;
  kind?: string;
};

/** Parses a Web Push JSON payload with safe defaults for malformed or empty payloads. */
export function parsePushPayload(raw: unknown): ParsedPushNotification {
  const candidate = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const title =
    typeof candidate.title === "string" && candidate.title.trim()
      ? candidate.title.trim().slice(0, 140)
      : "Poker Tracker";
  const body =
    typeof candidate.body === "string" && candidate.body.trim()
      ? candidate.body.trim().slice(0, 280)
      : "New transaction involving you";
  const tag =
    typeof candidate.tag === "string" && candidate.tag.trim()
      ? candidate.tag.trim().slice(0, 120)
      : "poker-tracker-transaction";
  const url =
    typeof candidate.url === "string" && candidate.url.trim() ? candidate.url.trim() : "/";
  const kind = typeof candidate.kind === "string" ? candidate.kind : undefined;
  return { title, body, tag, url, ...(kind ? { kind } : {}) };
}

/** Resolves a notification click URL strictly within this app's origin. */
export function resolveNotificationTargetUrl(
  rawUrl: unknown,
  scope: { origin: string; base: string }
): string {
  const fallback = new URL(scope.base, scope.origin).href;
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return fallback;
  try {
    const resolved = new URL(rawUrl, scope.origin);
    if (resolved.origin !== scope.origin) return fallback;
    return resolved.href;
  } catch {
    return fallback;
  }
}
