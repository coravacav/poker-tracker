import type { GuestSession, HostRecovery, RoomHistoryCredential } from "./types";
import {
  quarantineEntries,
  quarantineRaw,
  readStoredJson,
  reasonForInvalid
} from "../state/storageQuarantine";

export const HOST_RECOVERY_KEY = "poker-tracker:v1:hosted-room";
export const GUEST_SESSION_KEY = "poker-tracker:v1:guest-room";
export const HOST_CONTROLLER_KEY = "poker-tracker:v1:host-controller";
export const ROOM_HISTORY_KEY = "poker-tracker:v1:room-history";
export const WATCH_SESSION_KEY = "poker-tracker:v1:watch-room";
export const WATCH_CREDENTIALS_KEY = "poker-tracker:v1:watch-credentials";

export type WatchCredentials = {
  publicId: string;
  spectatorSecret: string;
};

let fallbackHostControllerId: string | null = null;

function parseStored<T>(storage: Storage | undefined, key: string): T | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(key);
    return value ? (JSON.parse(value) as T) : null;
  } catch {
    return null;
  }
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

const SESSION_SCHEMA_VERSION = 1;

export function loadHostRecovery(): HostRecovery | null {
  const stored = readStoredJson(HOST_RECOVERY_KEY);
  if (!stored) return null;
  const value = (stored.value && typeof stored.value === "object" ? stored.value : {}) as Partial<HostRecovery>;
  const valid = value.schemaVersion === 1 &&
    isString(value.publicId) &&
    isString(value.localGameId) &&
    isString(value.hostSecret) &&
    (value.inviteSecret === undefined || isString(value.inviteSecret)) &&
    (value.inviteUrl === undefined || isString(value.inviteUrl)) &&
    isString(value.roomName) &&
    typeof value.lastKnownVersion === "number" &&
    (value.deploymentUrl === undefined || isString(value.deploymentUrl));
  if (valid) {
    let cleaned = value as HostRecovery;
    // An unusable watch secret or hostDeviceId never costs the host secret.
    if (cleaned.spectatorSecret !== undefined && !isString(cleaned.spectatorSecret)) {
      const { spectatorSecret: _spectatorSecret, ...rest } = cleaned;
      cleaned = rest;
    }
    if (cleaned.hostDeviceId !== undefined && !isString(cleaned.hostDeviceId)) {
      const { hostDeviceId: _hostDeviceId, ...rest } = cleaned;
      cleaned = rest;
    }
    return cleaned;
  }
  // The host secret cannot be recreated, so keep a copy before a new room replaces it.
  quarantineRaw(HOST_RECOVERY_KEY, stored.raw, reasonForInvalid(stored.value, SESSION_SCHEMA_VERSION));
  return null;
}

export function saveHostRecovery(value: HostRecovery): boolean {
  if (typeof localStorage === "undefined") return false;
  try {
    localStorage.setItem(HOST_RECOVERY_KEY, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function clearHostRecovery(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(HOST_RECOVERY_KEY);
  } catch {
    // Ignore storage access failures.
  }
}

export function loadGuestSession(publicId?: string): GuestSession | null {
  const value = parseStored<Partial<GuestSession>>(
    typeof sessionStorage === "undefined" ? undefined : sessionStorage,
    GUEST_SESSION_KEY
  );
  return value?.schemaVersion === 1 &&
    isString(value.publicId) &&
    isString(value.guestSecret) &&
    isString(value.presenceSessionId) &&
    isString(value.displayName) &&
    (!publicId || value.publicId === publicId)
    ? (value as GuestSession)
    : null;
}

export function saveGuestSession(value: GuestSession): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(GUEST_SESSION_KEY, JSON.stringify(value));
  } catch {
    // The active guest session still works in memory when sessionStorage is unavailable.
  }
}

export function clearGuestSession(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(GUEST_SESSION_KEY);
  } catch {
    // Ignore storage access failures.
  }
}

export function loadWatchCredentials(publicId?: string): WatchCredentials | null {
  const value = parseStored<Partial<WatchCredentials>>(
    typeof sessionStorage === "undefined" ? undefined : sessionStorage,
    WATCH_CREDENTIALS_KEY
  );
  return isString(value?.publicId) &&
    isString(value?.spectatorSecret) &&
    (!publicId || value.publicId === publicId)
    ? { publicId: value.publicId, spectatorSecret: value.spectatorSecret }
    : null;
}

export function saveWatchCredentials(value: WatchCredentials): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(WATCH_CREDENTIALS_KEY, JSON.stringify(value));
  } catch {
    // Watching still works in memory; a reload will need the original watch link.
  }
}

export function clearWatchCredentials(): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.removeItem(WATCH_CREDENTIALS_KEY);
  } catch {
    // Ignore storage access failures.
  }
}

/**
 * The presence id this tab watches a room with, kept for the tab's lifetime so
 * a reload is not counted as a second watcher.
 */
export function watchPresenceSessionId(publicId: string, createId: () => string): string {
  const stored = parseStored<{ publicId?: unknown; presenceSessionId?: unknown }>(
    typeof sessionStorage === "undefined" ? undefined : sessionStorage,
    WATCH_SESSION_KEY
  );
  if (stored?.publicId === publicId && isString(stored.presenceSessionId)) {
    return stored.presenceSessionId;
  }
  const presenceSessionId = createId();
  try {
    sessionStorage.setItem(WATCH_SESSION_KEY, JSON.stringify({ publicId, presenceSessionId }));
  } catch {
    // Watching still works; a reload is just counted as a new watcher for a while.
  }
  return presenceSessionId;
}

export function recoverGuestSession(
  publicId: string,
  presenceSessionId: string,
  deploymentUrl: string | null
): GuestSession | null {
  const credential = loadRoomHistoryCredentials().find(
    (candidate) =>
      candidate.role === "guest" &&
      candidate.publicId === publicId &&
      isString(candidate.displayName) &&
      (candidate.deploymentUrl === undefined ||
        deploymentUrl === null ||
        candidate.deploymentUrl === deploymentUrl)
  );
  if (!credential?.displayName) return null;

  const session: GuestSession = {
    schemaVersion: 1,
    publicId: credential.publicId,
    guestSecret: credential.secret,
    presenceSessionId,
    displayName: credential.displayName
  };
  saveGuestSession(session);
  return session;
}

export function loadRoomHistoryCredentials(): RoomHistoryCredential[] {
  const stored = readStoredJson(ROOM_HISTORY_KEY);
  if (!stored) return [];
  const values = stored.value;
  if (!Array.isArray(values)) {
    quarantineRaw(ROOM_HISTORY_KEY, stored.raw, "invalid");
    return [];
  }
  const skipped: unknown[] = [];
  const credentials = values.filter((value): value is RoomHistoryCredential => {
    const candidate = (value && typeof value === "object" ? value : {}) as Partial<RoomHistoryCredential>;
    const valid = candidate.schemaVersion === 1 &&
      isString(candidate.publicId) &&
      (candidate.role === "host" || candidate.role === "guest") &&
      isString(candidate.secret) &&
      isString(candidate.roomName) &&
      typeof candidate.joinedAt === "number" &&
      (candidate.deploymentUrl === undefined || isString(candidate.deploymentUrl));
    if (!valid) skipped.push(value);
    return valid;
  }).slice(0, 50);
  quarantineEntries(ROOM_HISTORY_KEY, skipped, SESSION_SCHEMA_VERSION);
  return credentials;
}

export function saveRoomHistoryCredential(value: RoomHistoryCredential): void {
  if (typeof localStorage === "undefined") return;
  const existing = loadRoomHistoryCredentials().filter(
    (credential) => !(credential.publicId === value.publicId && credential.role === value.role)
  );
  try {
    localStorage.setItem(ROOM_HISTORY_KEY, JSON.stringify([value, ...existing].slice(0, 50)));
  } catch {
    // The active session still works when optional history storage is unavailable.
  }
}

/** Drops this device's guest credential for a room once the room no longer accepts it. */
export function forgetGuestCredential(publicId: string): void {
  if (loadGuestSession(publicId)) clearGuestSession();
  if (typeof localStorage === "undefined") return;
  const existing = loadRoomHistoryCredentials();
  const kept = existing.filter((credential) => credential.role !== "guest" || credential.publicId !== publicId);
  if (kept.length === existing.length) return;
  try {
    localStorage.setItem(ROOM_HISTORY_KEY, JSON.stringify(kept));
  } catch {
    // Joining again still replaces it.
  }
}

export function getHostControllerId(createId: () => string): string {
  if (typeof sessionStorage !== "undefined") {
    try {
      const existing = sessionStorage.getItem(HOST_CONTROLLER_KEY);
      if (existing) return existing;
      const created = createId();
      sessionStorage.setItem(HOST_CONTROLLER_KEY, created);
      return created;
    } catch {
      // Fall back to a stable in-memory id when sessionStorage is blocked.
    }
  }
  fallbackHostControllerId ??= createId();
  return fallbackHostControllerId;
}
