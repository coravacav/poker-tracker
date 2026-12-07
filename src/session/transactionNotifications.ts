// Browser Notification + Web Push subscription helpers and per-room opt-in storage.

const ROOM_ALERTS_STORAGE_KEY = "poker-tracker:v1:room-alerts";
const MAX_STORED_ROOM_ALERTS = 30;
const SW_READY_TIMEOUT_MS = 4_000;

export type BrowserNotificationPermission = "default" | "granted" | "denied" | "unsupported";

export type NotificationEnvironment = {
  notificationApiSupported: boolean;
  permission: BrowserNotificationPermission;
  pushSupported: boolean;
  iosNeedsHomeScreen: boolean;
};

export type BrowserPushSubscription = {
  endpoint: string;
  p256dh: string;
  auth: string;
};

type StoredRoomAlerts = Record<string, { enabled: boolean; updatedAt: number }>;

function readStoredRoomAlerts(): StoredRoomAlerts {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(ROOM_ALERTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: StoredRoomAlerts = {};
    for (const [key, entry] of Object.entries(parsed as Record<string, unknown>)) {
      if (
        entry &&
        typeof entry === "object" &&
        typeof (entry as { enabled?: unknown }).enabled === "boolean" &&
        typeof (entry as { updatedAt?: unknown }).updatedAt === "number"
      ) {
        out[key] = {
          enabled: (entry as { enabled: boolean }).enabled,
          updatedAt: (entry as { updatedAt: number }).updatedAt
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredRoomAlerts(map: StoredRoomAlerts): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(map)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, MAX_STORED_ROOM_ALERTS);
    window.localStorage.setItem(ROOM_ALERTS_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Storage quota or private mode; opt-in stays active in memory for this session.
  }
}

export function loadRoomAlertOptIn(publicId: string): boolean {
  return readStoredRoomAlerts()[publicId]?.enabled === true;
}

export function saveRoomAlertOptIn(publicId: string, enabled: boolean): void {
  const map = readStoredRoomAlerts();
  if (enabled) {
    map[publicId] = { enabled: true, updatedAt: Date.now() };
  } else {
    delete map[publicId];
  }
  writeStoredRoomAlerts(map);
}

export function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const unpadded = base64Url.replace(/=+$/g, "");
  const standard = unpadded.replace(/-/g, "+").replace(/_/g, "/");
  const padded = standard + "=".repeat((4 - (standard.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function uint8ArrayToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function isIosBrowserOutsideStandalone(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  const ua = navigator.userAgent ?? "";
  const isIos =
    /iPad|iPhone|iPod/i.test(ua) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (!isIos) return false;
  const standaloneNav = (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const standaloneMedia = window.matchMedia?.("(display-mode: standalone)")?.matches === true;
  return !standaloneNav && !standaloneMedia;
}

export function detectNotificationEnvironment(): NotificationEnvironment {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      notificationApiSupported: false,
      permission: "unsupported",
      pushSupported: false,
      iosNeedsHomeScreen: false
    };
  }
  const notificationApiSupported = "Notification" in window;
  const permission: BrowserNotificationPermission = notificationApiSupported
    ? window.Notification.permission
    : "unsupported";
  const pushSupported =
    notificationApiSupported &&
    "serviceWorker" in navigator &&
    "PushManager" in window;
  return {
    notificationApiSupported,
    permission,
    pushSupported,
    iosNeedsHomeScreen: isIosBrowserOutsideStandalone()
  };
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermission> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  if (window.Notification.permission !== "default") return window.Notification.permission;
  try {
    return await window.Notification.requestPermission();
  } catch {
    return window.Notification.permission;
  }
}

function extractSubscriptionKeys(subscription: PushSubscription): BrowserPushSubscription | null {
  const json = typeof subscription.toJSON === "function" ? subscription.toJSON() : null;
  let p256dh = json?.keys?.p256dh;
  let auth = json?.keys?.auth;
  if (!p256dh && typeof subscription.getKey === "function") {
    const raw = subscription.getKey("p256dh");
    if (raw) p256dh = uint8ArrayToBase64Url(new Uint8Array(raw));
  }
  if (!auth && typeof subscription.getKey === "function") {
    const raw = subscription.getKey("auth");
    if (raw) auth = uint8ArrayToBase64Url(new Uint8Array(raw));
  }
  if (!subscription.endpoint || !p256dh || !auth) return null;
  return { endpoint: subscription.endpoint, p256dh, auth };
}

function sameApplicationServerKey(existing: PushSubscription, expectedKey: Uint8Array): boolean {
  const current = existing.options?.applicationServerKey;
  if (!current) return true;
  const currentBytes = new Uint8Array(current);
  if (currentBytes.byteLength !== expectedKey.byteLength) return false;
  for (let i = 0; i < currentBytes.byteLength; i += 1) {
    if (currentBytes[i] !== expectedKey[i]) return false;
  }
  return true;
}

async function activeServiceWorkerRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (!existing) return null;
    if (existing.active) return existing;
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), SW_READY_TIMEOUT_MS))
    ]);
  } catch {
    return null;
  }
}

/**
 * Subscribes (or reuses the existing subscription) via the active Service Worker PushManager.
 * Returns null if no service worker is registered or PushManager is unavailable.
 */
export async function subscribeBrowserPush(
  vapidPublicKey: string
): Promise<BrowserPushSubscription | null> {
  const env = detectNotificationEnvironment();
  if (!env.pushSupported || env.permission !== "granted") return null;
  const registration = await activeServiceWorkerRegistration();
  if (!registration?.pushManager) return null;

  const applicationServerKey = base64UrlToUint8Array(vapidPublicKey);
  let subscription = await registration.pushManager.getSubscription();
  if (subscription && !sameApplicationServerKey(subscription, applicationServerKey)) {
    await subscription.unsubscribe().catch(() => undefined);
    subscription = null;
  }
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey
    });
  }
  return extractSubscriptionKeys(subscription);
}

/** Shows a client-side OS Notification when the browser permits it (in-tab fallback). */
export function showBrowserNotification(options: {
  title: string;
  body: string;
  tag: string;
  onClick?: () => void;
}): boolean {
  if (typeof window === "undefined" || !("Notification" in window)) return false;
  if (window.Notification.permission !== "granted") return false;
  try {
    const notification = new window.Notification(options.title, {
      body: options.body,
      tag: options.tag,
      icon: "/icon-192.png"
    });
    notification.onclick = () => {
      window.focus();
      options.onClick?.();
      notification.close();
    };
    return true;
  } catch {
    // Some mobile browsers forbid `new Notification()` outside a ServiceWorkerRegistration.
    return false;
  }
}
