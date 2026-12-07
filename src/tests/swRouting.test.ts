import { describe, expect, it } from "vitest";
import {
  isBuildAssetRequest,
  parsePushPayload,
  precacheName,
  resolveNotificationTargetUrl,
  routeRequest,
  shouldFallbackNavigationResponse,
  staleCacheNames
} from "../pwa/swRouting";

const scope = {
  origin: "https://poker.example",
  base: "/",
  precached: new Set(["/", "/assets/index-Ab12.js", "/assets/HistoryTrends-Cd34.js", "/manifest.webmanifest"])
};

function route(url: string, init: { method?: string; mode?: string } = {}) {
  return routeRequest({ url, method: init.method ?? "GET", mode: init.mode ?? "cors" }, scope);
}

describe("service worker routing", () => {
  it("falls back to the precached app shell for any page load", () => {
    expect(route("https://poker.example/", { mode: "navigate" })).toEqual({ kind: "navigate", fallbackUrl: "/" });
    expect(route("https://poker.example/room/abc?x=1", { mode: "navigate" })).toEqual({ kind: "navigate", fallbackUrl: "/" });
  });

  it("serves build files, including lazy chunks, from the precache", () => {
    expect(route("https://poker.example/assets/index-Ab12.js")).toEqual({ kind: "precache", cacheKey: "/assets/index-Ab12.js" });
    expect(route("https://poker.example/assets/HistoryTrends-Cd34.js")).toEqual({
      kind: "precache",
      cacheKey: "/assets/HistoryTrends-Cd34.js"
    });
    expect(route("https://poker.example/manifest.webmanifest", { mode: "same-origin" }).kind).toBe("precache");
  });

  it("leaves Convex, other origins, writes, and unknown files to the network", () => {
    expect(route("https://happy-otter-123.convex.cloud/api/query", { method: "POST" }).kind).toBe("bypass");
    expect(route("https://happy-otter-123.convex.cloud/api/1.0/sync").kind).toBe("bypass");
    expect(route("https://cdn.example/assets/index-Ab12.js").kind).toBe("bypass");
    expect(route("https://poker.example/", { method: "POST", mode: "navigate" }).kind).toBe("bypass");
    expect(route("https://poker.example/assets/old-Zz99.js").kind).toBe("bypass");
    expect(route("https://poker.example/assets/index-Ab12.js?v=2").kind).toBe("bypass");
  });

  it("versions the cache and clears only this app's older caches", () => {
    const current = precacheName("abc123");
    expect(current).toBe("poker-tracker-precache-abc123");
    expect(staleCacheNames(["poker-tracker-shell-v1", "poker-tracker-precache-old", current, "other-app"], current)).toEqual([
      "poker-tracker-shell-v1",
      "poker-tracker-precache-old"
    ]);
  });

  it("can keep the most recent previous precache while pruning older and legacy caches", () => {
    const oldest = precacheName("v1");
    const previous = precacheName("v2");
    const current = precacheName("v3");
    expect(
      staleCacheNames(["poker-tracker-shell-v1", oldest, previous, current, "other-app"], current, { keepPrevious: 1 })
    ).toEqual(["poker-tracker-shell-v1", oldest]);
  });

  it("falls back to the precached shell for 5xx navigation responses only", () => {
    expect(shouldFallbackNavigationResponse({ status: 500 })).toBe(true);
    expect(shouldFallbackNavigationResponse({ status: 502 })).toBe(true);
    expect(shouldFallbackNavigationResponse({ status: 503 })).toBe(true);
    expect(shouldFallbackNavigationResponse({ status: 200 })).toBe(false);
    expect(shouldFallbackNavigationResponse({ status: 304 })).toBe(false);
    expect(shouldFallbackNavigationResponse({ status: 404 })).toBe(false);
  });

  it("identifies same-origin build asset requests for retained previous-precache fallback", () => {
    const assetScope = { origin: "https://poker.example", base: "/" };
    expect(isBuildAssetRequest({ method: "GET", url: "https://poker.example/assets/old-Zz99.js" }, assetScope)).toBe(true);
    expect(isBuildAssetRequest({ method: "POST", url: "https://poker.example/assets/old-Zz99.js" }, assetScope)).toBe(false);
    expect(isBuildAssetRequest({ method: "GET", url: "https://poker.example/assets/old-Zz99.js?v=1" }, assetScope)).toBe(false);
    expect(isBuildAssetRequest({ method: "GET", url: "https://cdn.example/assets/old-Zz99.js" }, assetScope)).toBe(false);
    expect(isBuildAssetRequest({ method: "GET", url: "https://poker.example/other.js" }, assetScope)).toBe(false);
  });

  it("parses push payloads with safe defaults and keeps click targets same-origin", () => {
    expect(
      parsePushPayload({
        title: "Friday Poker · Transaction recorded",
        body: "Alex gave Sam $20",
        tag: "event:123",
        url: "/#room=room_abc",
        kind: "transaction"
      })
    ).toEqual({
      title: "Friday Poker · Transaction recorded",
      body: "Alex gave Sam $20",
      tag: "event:123",
      url: "/#room=room_abc",
      kind: "transaction"
    });
    expect(parsePushPayload(null)).toEqual({
      title: "Poker Tracker",
      body: "New transaction involving you",
      tag: "poker-tracker-transaction",
      url: "/"
    });
    const originScope = { origin: "https://poker.example", base: "/" };
    expect(resolveNotificationTargetUrl("/#room=room_abc", originScope)).toBe(
      "https://poker.example/#room=room_abc"
    );
    expect(resolveNotificationTargetUrl("https://evil.example/phish", originScope)).toBe(
      "https://poker.example/"
    );
  });
});
