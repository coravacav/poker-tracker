import type { GameState } from "../domain/pokerTypes";
import { validatePersistedState } from "../domain/validation";
import { migratePersistedState } from "../state/persistence";
import { createCapability, createInviteUrl, parseInviteRoute, type InviteRoute } from "./capabilities";
import {
  loadGuestSession,
  loadHostRecovery,
  loadWatchCredentials,
  recoverGuestSession,
  saveHostRecovery,
  saveWatchCredentials,
  watchPresenceSessionId
} from "./sessionPersistence";
import type {
  GuestRoomProjection,
  GuestSession,
  HostRecovery,
  HostRoomProjection,
  SeatOption,
  SpectatorRoomProjection
} from "./types";

export type InviteState = {
  mode: "joining";
  route: Extract<InviteRoute, { kind: "invite" }>;
  preview: {
    status: "loading" | "active" | "invalid" | "ended" | "closed";
    name?: string;
    seats?: SeatOption[];
  };
  error: string | null;
  joining: boolean;
};

export type GuestState = {
  mode: "guest";
  credentials: GuestSession;
  room: GuestRoomProjection | null;
  connected: boolean;
  error: string | null;
  notice?: string | null;
  /** The invitation a returning phone reopened, to join afresh if its earlier session was revoked. */
  invite?: InviteState["route"];
};

export type HostState = {
  mode: "hosting" | "creating_room" | "ending" | "recovery_required" | "room_unavailable";
  recovery: HostRecovery | null;
  room: HostRoomProjection | null;
  connected: boolean;
  roomReady: boolean;
  pending: boolean;
  error: string | null;
};

/** Watching through the read-only watch link: no name, no requests, nothing stored but a presence id. */
export type SpectatorState = {
  mode: "spectating";
  route: Extract<InviteRoute, { kind: "watch" }>;
  presenceSessionId: string;
  room: SpectatorRoomProjection | null;
  connected: boolean;
  error: string | null;
};

/** Opening the host's one-time phone link: joins in the host's seat, then becomes a guest session. */
export type PairingState = {
  mode: "pairing_phone";
  route: Extract<InviteRoute, { kind: "host_phone" }>;
  error: string | null;
};

/** Opening a one-time host-device pairing link: registers this device as a full dual-host controller. */
export type PairingHostState = {
  mode: "pairing_host";
  route: Extract<InviteRoute, { kind: "host_device" }>;
  error: string | null;
};

export type LocalState = { mode: "local"; notice: string | null };
export type InvalidState = { mode: "invalid_invite"; message: string };
export type SessionState =
  | LocalState
  | InviteState
  | PairingState
  | PairingHostState
  | GuestState
  | SpectatorState
  | HostState
  | InvalidState;
export type LocalEntryDestination = "play" | "setup";

export const DEPLOYMENT_MISMATCH_COPY =
  "This shared room belongs to a different deployment. Your local copy is safe on this device.";

export function normalizeRoomState(value: unknown): GameState | null {
  if (
    !validatePersistedState(value) ||
    (value.schemaVersion !== 6 && value.schemaVersion !== 7 && value.schemaVersion !== 8)
  ) {
    return null;
  }

  return migratePersistedState(value);
}

/** Recovery record with the room's latest name, version, and synced invite/watch links; does not persist it. */
export function withRoomMetadata(
  recovery: HostRecovery,
  room: Pick<HostRoomProjection, "name" | "version" | "inviteSecret" | "spectatorSecret" | "watchLinkOn">,
  deploymentUrl: string | null
): HostRecovery {
  const next: HostRecovery = {
    ...recovery,
    roomName: room.name,
    lastKnownVersion: room.version,
    ...(deploymentUrl ? { deploymentUrl } : {})
  };
  if (typeof room.inviteSecret === "string" && room.inviteSecret.length > 0) {
    next.inviteSecret = room.inviteSecret;
    next.inviteUrl = createInviteUrl(recovery.publicId, room.inviteSecret);
  }
  if (typeof room.spectatorSecret === "string" && room.spectatorSecret.length > 0) {
    next.spectatorSecret = room.spectatorSecret;
  } else if (room.watchLinkOn === false) {
    delete next.spectatorSecret;
  }
  return next;
}

export function updateHostRecovery(
  recovery: HostRecovery,
  room: Pick<HostRoomProjection, "name" | "version" | "inviteSecret" | "spectatorSecret" | "watchLinkOn">,
  deploymentUrl: string | null
): HostRecovery {
  const next = withRoomMetadata(recovery, room, deploymentUrl);
  saveHostRecovery(next);
  return next;
}

/** The "Who are you?" screen for an invitation. */
export function joiningSession(route: InviteState["route"]): InviteState {
  return { mode: "joining", route, preview: { status: "loading" }, error: null, joining: false };
}

/** This device's own guest session in a room, from this tab or remembered from an earlier one. */
export function storedGuestSession(publicId: string, deploymentUrl: string | null): GuestSession | null {
  return loadGuestSession(publicId) ?? recoverGuestSession(publicId, createCapability(18), deploymentUrl);
}

export function initialSession(localGameId: string, deploymentUrl: string | null): SessionState {
  const route = parseInviteRoute();
  if (route.kind === "invite") {
    // A phone that already joined (its tab was closed, or the QR code scanned again) goes
    // back to its own seat, which the seat picker would show as taken by another phone.
    const credentials = storedGuestSession(route.publicId, deploymentUrl);
    return credentials
      ? { mode: "guest", credentials, room: null, connected: false, error: null, invite: route }
      : joiningSession(route);
  }
  if (route.kind === "host_phone") {
    return { mode: "pairing_phone", route, error: null };
  }
  if (route.kind === "host_device") {
    return { mode: "pairing_host", route, error: null };
  }
  if (route.kind === "watch") {
    saveWatchCredentials({ publicId: route.publicId, spectatorSecret: route.spectatorSecret });
    return {
      mode: "spectating",
      route,
      presenceSessionId: watchPresenceSessionId(route.publicId, () => createCapability(18)),
      room: null,
      connected: false,
      error: null
    };
  }
  if (route.kind === "watch_room") {
    const credentials = loadWatchCredentials(route.publicId);
    if (!credentials) {
      return {
        mode: "invalid_invite",
        message: "This watch link is not available in this browser tab. Open the original watch link again."
      };
    }
    return {
      mode: "spectating",
      route: { kind: "watch", publicId: credentials.publicId, spectatorSecret: credentials.spectatorSecret },
      presenceSessionId: watchPresenceSessionId(credentials.publicId, () => createCapability(18)),
      room: null,
      connected: false,
      error: null
    };
  }
  if (route.kind === "guest_room") {
    const credentials = storedGuestSession(route.publicId, deploymentUrl);
    return credentials
      ? { mode: "guest", credentials, room: null, connected: false, error: null }
      : {
          mode: "invalid_invite",
          message: "This guest session is not available in this browser tab. Open the original invite again."
        };
  }
  const recovery = loadHostRecovery();
  if (recovery?.localGameId === localGameId) {
    const deploymentMismatch =
      recovery.deploymentUrl !== undefined &&
      deploymentUrl !== null &&
      recovery.deploymentUrl !== deploymentUrl;
    return {
      mode: deploymentMismatch ? "room_unavailable" : "hosting",
      recovery,
      room: null,
      connected: false,
      roomReady: false,
      pending: false,
      error: deploymentMismatch ? DEPLOYMENT_MISMATCH_COPY : null
    };
  }
  return { mode: "local", notice: null };
}
