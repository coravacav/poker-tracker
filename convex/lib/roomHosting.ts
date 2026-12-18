// Host room lifecycle: create, claim the controller, friend visibility, and end.
import { withoutAgreementMetadata } from "../../src/domain/agreementMetadata";
import type { GameState } from "../../src/domain/pokerTypes";
import {
  CREATION_LIMITED_CODE,
  ROOM_CREATION_LIMITED_MESSAGE
} from "../../src/session/creationLimits";
import { normalizeGameState, roomStateError } from "../../src/session/roomProtocol";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { hostAgreements } from "./roomAgreementViews";
import { cancelRoomAgreements } from "./agreementCleanup";
import { requireHostControl } from "./hostControl";
import { hashSecret, sameHash, validIdentifier, validSecret } from "./capabilities";
import {
  creationLimiter,
  decrementActiveRoomCounter,
  reserveActiveRoomSlot
} from "./creationLimits";
import {
  clearLegacyActiveRoom,
  syncFriendRoomListing,
  verifyProfileOwner
} from "./friendDiscovery";
import { requireHost, requireHostAuth, roomByPublicId } from "./roomAccess";
import { requireClientActionId, requireHostVersion } from "./roomActions";
import { appendAuditEvent } from "./roomAudit";
import { fail } from "./roomErrors";
import { rejectPendingGuestRequests } from "./roomGuests";
import { HOST_RECIPIENT_KEY } from "./roomNotifications";
import { deletePushSubscriptionsForHostDevice, hostSubscriberKey } from "./roomPush";
import { publicRoomWithActivity } from "./roomViews";

/** How long a one-time host-device pairing link works once made. */
export const HOST_DEVICE_LINK_TTL_MS = 10 * 60 * 1000;
/** Maximum non-revoked paired host devices per room (in addition to the primary host). */
export const MAX_ROOM_HOST_DEVICES = 10;
/** Maximum total host-device records per room including revoked ones. */
export const MAX_ROOM_HOST_DEVICE_RECORDS = 30;

export async function createRoom(
  ctx: MutationCtx,
  args: {
    publicId: string;
    localGameId: string;
    snapshot: unknown;
    hostSecret: string;
    inviteSecret: string;
    controllerId: string;
    friendCode?: string;
    profileOwnerSecret?: string;
    visibleToFriends?: boolean;
    peerConfirm?: boolean;
  }
) {
  if (
    !validIdentifier(args.publicId) ||
    !validIdentifier(args.localGameId) ||
    !validIdentifier(args.controllerId) ||
    !validSecret(args.hostSecret) ||
    !validSecret(args.inviteSecret) ||
    args.hostSecret === args.inviteSecret
  ) {
    fail("INVALID_ARGUMENT", "Room identifiers or capabilities are invalid.");
  }

  const stateError = roomStateError(args.snapshot);
  if (stateError) fail("INVALID_ARGUMENT", stateError);
  // Only the room server records who agreed to an entry, so a shared
  // snapshot can't arrive already carrying "confirmed by" claims.
  const normalized = normalizeGameState(args.snapshot as GameState);
  const snapshot: GameState = {
    ...normalized,
    transactions: normalized.transactions.map(withoutAgreementMetadata)
  };
  if (snapshot.localGameId !== args.localGameId) {
    fail("INVALID_ARGUMENT", "Local game identity does not match the snapshot.");
  }
  const name = snapshot.settings.gameName.trim().slice(0, 80) || "Poker Night";

  const existingPublicRoom = await roomByPublicId(ctx, args.publicId);
  if (existingPublicRoom) fail("INVALID_ARGUMENT", "Room identifier is already in use.");
  const existingLocalRoom = await ctx.db
    .query("rooms")
    .withIndex("by_local_game_id_and_status", (index) =>
      index.eq("localGameId", args.localGameId).eq("status", "active")
    )
    .first();
  if (existingLocalRoom) {
    fail("ROOM_LIMIT_REACHED", "This local game already has an active shared room.");
  }

  let hostProfile: Doc<"friendProfiles"> | null = null;
  if ((args.friendCode === undefined) !== (args.profileOwnerSecret === undefined)) {
    fail("INVALID_ARGUMENT", "Friend code and profile owner secret must be provided together.");
  }
  if (args.friendCode !== undefined && args.profileOwnerSecret !== undefined) {
    const check = await verifyProfileOwner(ctx, args.friendCode, args.profileOwnerSecret);
    if (!check.ok) {
      if (check.reason === "invalid_argument") {
        fail("INVALID_ARGUMENT", "Friend profile capability is invalid.");
      }
      fail("INVALID_CAPABILITY", "Friend profile capability is invalid.");
    }
    hostProfile = check.profile;
  }

  // Creation limits run last so that invalid requests are rejected with
  // their specific error. A failure anywhere in this mutation rolls back
  // the consumed tokens and the reserved slot.
  const globalLimit = await creationLimiter.limit(ctx, "roomCreation");
  if (!globalLimit.ok) fail(CREATION_LIMITED_CODE, ROOM_CREATION_LIMITED_MESSAGE);
  if (hostProfile) {
    const profileLimit = await creationLimiter.limit(ctx, "profileRoomCreation", {
      key: hostProfile._id
    });
    if (!profileLimit.ok) fail(CREATION_LIMITED_CODE, ROOM_CREATION_LIMITED_MESSAGE);
  }
  if (!(await reserveActiveRoomSlot(ctx))) {
    fail(CREATION_LIMITED_CODE, ROOM_CREATION_LIMITED_MESSAGE);
  }

  const now = Date.now();
  const roomId = await ctx.db.insert("rooms", {
    publicId: args.publicId,
    status: "active",
    name,
    localGameId: args.localGameId,
    state: snapshot,
    version: 0,
    hostBaseVersion: 0,
    acceptedActionCount: 0,
    createdAt: now,
    lastActivityAt: now,
    hostSecretHash: await hashSecret(args.hostSecret),
    inviteSecretHash: await hashSecret(args.inviteSecret),
    inviteSecret: args.inviteSecret,
    joiningOpen: true,
    hostControllerId: args.controllerId,
    countedActive: true,
    // Clients from before "Players confirm each other" leave it off.
    ...(args.peerConfirm === true ? { peerConfirm: true } : {}),
    ...(hostProfile ? {
      hostProfileId: hostProfile._id,
      visibleToFriends: args.visibleToFriends ?? true
    } : {})
  });
  if (hostProfile) {
    // Each linked room gets its own listing, so hosting a second room no
    // longer hides the first from followers.
    const createdRoom = await ctx.db.get("rooms", roomId);
    if (createdRoom) await syncFriendRoomListing(ctx, createdRoom);
  }
  await ctx.db.insert("roomNotificationCursors", {
    roomId,
    recipientKey: HOST_RECIPIENT_KEY,
    lastReadVersion: 0,
    updatedAt: now
  });
  await appendAuditEvent(ctx, roomId, {
    eventId: `event_${crypto.randomUUID()}`,
    version: 0,
    actionType: "create_room",
    kind: "game",
    summary: "Created shared room",
    transactionIds: [],
    playerIds: [],
    actorLabel: "Host",
    createdAt: now,
    notify: false
  }, { maxPossibleEvents: 1 });
  return {
    publicId: args.publicId,
    status: "active" as const,
    name,
    state: snapshot,
    version: 0,
    endedAt: null
  };
}

export async function claimRoomHost(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; controllerId: string }
) {
  const { room, hostDevice } = await requireHostAuth(ctx, args.publicId, args.hostSecret);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  if (!validIdentifier(args.controllerId)) {
    fail("INVALID_ARGUMENT", "Host controller identity is invalid.");
  }
  const now = Date.now();
  if (hostDevice) {
    await ctx.db.patch(hostDevice._id, { controllerId: args.controllerId });
    await ctx.db.patch(room._id, { lastActivityAt: now });
  } else {
    await ctx.db.patch(room._id, { hostControllerId: args.controllerId, lastActivityAt: now });
  }
  return null;
}

/**
 * Host: creates a one-time link (replacing any earlier unused one) that pairs
 * another device (such as the host's phone) as a full dual-host controller.
 */
export async function createHostDeviceLink(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; linkSecret: string }
) {
  const room = await requireHost(ctx, args.publicId, args.hostSecret);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  if (!validSecret(args.linkSecret) || args.linkSecret === args.hostSecret) {
    fail("INVALID_ARGUMENT", "Host pairing link capability is invalid.");
  }
  const hostDeviceLinkHash = await hashSecret(args.linkSecret);
  if (
    sameHash(room.hostSecretHash, hostDeviceLinkHash) ||
    sameHash(room.inviteSecretHash, hostDeviceLinkHash) ||
    (room.spectatorSecretHash !== undefined && sameHash(room.spectatorSecretHash, hostDeviceLinkHash)) ||
    (room.hostPhoneLinkHash !== undefined && sameHash(room.hostPhoneLinkHash, hostDeviceLinkHash))
  ) {
    fail("INVALID_ARGUMENT", "Host pairing link capability is invalid.");
  }
  const expiresAt = Date.now() + HOST_DEVICE_LINK_TTL_MS;
  await ctx.db.patch(room._id, { hostDeviceLinkHash, hostDeviceLinkExpiresAt: expiresAt });
  return { expiresAt };
}

/** Host: voids an unused host-device pairing link. */
export async function cancelHostDeviceLink(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string }
) {
  const room = await requireHost(ctx, args.publicId, args.hostSecret);
  if (room.hostDeviceLinkHash !== undefined) {
    await ctx.db.patch(room._id, {
      hostDeviceLinkHash: undefined,
      hostDeviceLinkExpiresAt: undefined
    });
  }
  return null;
}

/**
 * Redeems a one-time host-device pairing link, registering the caller's own
 * revocable host secret and controllerId so both devices can host seamlessly.
 */
export async function joinHostDevice(
  ctx: MutationCtx,
  args: {
    publicId: string;
    linkSecret: string;
    hostSecret: string;
    controllerId: string;
    label?: string;
  }
) {
  if (!validSecret(args.linkSecret) || !validSecret(args.hostSecret)) {
    fail("INVALID_CAPABILITY", "Host pairing link is invalid.");
  }
  if (!validIdentifier(args.controllerId)) {
    fail("INVALID_ARGUMENT", "Host controller identity is invalid.");
  }
  const rawLabel = args.label ?? "";
  if (rawLabel.length > 200) {
    fail("INVALID_ARGUMENT", "Device label must be 40 characters or fewer.");
  }
  const label = rawLabel.trim().slice(0, 40) || "Paired host";
  const room = await roomByPublicId(ctx, args.publicId);
  if (!room) fail("ROOM_NOT_FOUND", "Shared room was not found.");
  if (room.status !== "active") fail("ROOM_ENDED", "This shared room has ended.");

  const linkHash = await hashSecret(args.linkSecret);
  if (room.hostDeviceLinkHash === undefined || !sameHash(room.hostDeviceLinkHash, linkHash)) {
    fail("INVALID_CAPABILITY", "This host link was already used or replaced. Ask the host for a new one.");
  }
  const now = Date.now();
  if (room.hostDeviceLinkExpiresAt === undefined || now >= room.hostDeviceLinkExpiresAt) {
    fail("INVALID_CAPABILITY", "This host link has expired. Ask the host for a new one.");
  }

  const hostSecretHash = await hashSecret(args.hostSecret);
  if (
    sameHash(room.hostSecretHash, hostSecretHash) ||
    sameHash(room.inviteSecretHash, hostSecretHash) ||
    sameHash(linkHash, hostSecretHash) ||
    (room.spectatorSecretHash !== undefined && sameHash(room.spectatorSecretHash, hostSecretHash)) ||
    (room.hostPhoneLinkHash !== undefined && sameHash(room.hostPhoneLinkHash, hostSecretHash))
  ) {
    fail("INVALID_CAPABILITY", "Host capability is invalid.");
  }
  const existingDevice = await ctx.db
    .query("roomHostDevices")
    .withIndex("by_room_id_and_host_secret_hash", (index) =>
      index.eq("roomId", room._id).eq("hostSecretHash", hostSecretHash)
    )
    .unique();
  if (existingDevice) {
    fail("INVALID_CAPABILITY", "Host capability is invalid.");
  }
  const existingGuest = await ctx.db
    .query("roomGuests")
    .withIndex("by_room_id_and_guest_secret_hash", (index) =>
      index.eq("roomId", room._id).eq("guestSecretHash", hostSecretHash)
    )
    .first();
  if (existingGuest) {
    fail("INVALID_CAPABILITY", "Host capability is invalid.");
  }

  const devices = await ctx.db
    .query("roomHostDevices")
    .withIndex("by_room_id", (index) => index.eq("roomId", room._id))
    .take(MAX_ROOM_HOST_DEVICE_RECORDS);
  if (
    devices.length >= MAX_ROOM_HOST_DEVICE_RECORDS ||
    devices.filter((device) => device.revokedAt === undefined).length >= MAX_ROOM_HOST_DEVICES
  ) {
    fail("ROOM_LIMIT_REACHED", "This room has reached its paired host device limit.");
  }

  // Strictly one-time: consume the pairing link atomically in this transaction.
  await ctx.db.patch(room._id, {
    hostDeviceLinkHash: undefined,
    hostDeviceLinkExpiresAt: undefined,
    lastActivityAt: now
  });
  const hostDeviceId = await ctx.db.insert("roomHostDevices", {
    roomId: room._id,
    label,
    hostSecretHash,
    controllerId: args.controllerId,
    pairedAt: now
  });

  const snapshot = normalizeGameState(room.state as GameState);
  return {
    publicId: room.publicId,
    localGameId: room.localGameId,
    status: room.status,
    name: room.name,
    state: snapshot,
    version: room.version,
    endedAt: room.endedAt ?? null,
    hostDeviceId,
    inviteSecret: room.inviteSecret ?? null,
    spectatorSecret: room.spectatorSecret ?? null
  };
}

/** Host: removes a paired host device so it can no longer control the room. */
export async function revokeHostDevice(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; hostDeviceId: Id<"roomHostDevices"> }
) {
  const room = await requireHost(ctx, args.publicId, args.hostSecret);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  const device = await ctx.db.get("roomHostDevices", args.hostDeviceId);
  if (!device || device.roomId !== room._id) {
    fail("INVALID_ARGUMENT", "Paired host device was not found.");
  }
  if (device.revokedAt === undefined) {
    await ctx.db.patch(device._id, { revokedAt: Date.now() });
  }
  await deletePushSubscriptionsForHostDevice(ctx, device._id);
  return null;
}

export async function setRoomFriendVisibility(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; controllerId?: string; visible: boolean }
) {
  const room = await requireHostControl(ctx, args);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  if (!room.hostProfileId) {
    fail("INVALID_ARGUMENT", "This room is not linked to a friend profile.");
  }
  await ctx.db.patch(room._id, {
    visibleToFriends: args.visible,
    lastActivityAt: Date.now()
  });
  await syncFriendRoomListing(ctx, { ...room, visibleToFriends: args.visible });
  return null;
}

export async function endRoom(
  ctx: MutationCtx,
  args: {
    confirmedOutstanding?: string;
    publicId: string;
    hostSecret: string;
    controllerId: string;
    expectedVersion: number;
    clientActionId: string;
  }
) {
  const { room, hostDevice } = await requireHostAuth(ctx, args.publicId, args.hostSecret);
  requireClientActionId(args.clientActionId);
  const processed = await ctx.db
    .query("processedActions")
    .withIndex("by_room_id_and_client_action_id", (index) =>
      index.eq("roomId", room._id).eq("clientActionId", args.clientActionId)
    )
    .unique();
  if (processed && room.status === "ended") {
    return await publicRoomWithActivity(
      ctx,
      room,
      room.state as GameState,
      HOST_RECIPIENT_KEY,
      { duplicate: true },
      hostSubscriberKey(hostDevice)
    );
  }
  // The id already named a different, earlier action in this active room.
  if (processed) fail("INVALID_ARGUMENT", "Client action identity was already used.");
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  const activeControllerId = hostDevice ? hostDevice.controllerId : room.hostControllerId;
  if (activeControllerId !== args.controllerId) {
    fail("DUPLICATE_CONTROLLER", "Another tab controls this hosted room.");
  }
  // Ending changes no entries, so the host may end from any version since its
  // own last write (the room ends at its latest, authoritative state).
  requireHostVersion(room, args.expectedVersion, true);
  const { outstanding } = await hostAgreements(ctx, room);
  if (outstanding.token && outstanding.token !== args.confirmedOutstanding) {
    fail("OUTSTANDING_TRANSACTIONS", "Outstanding transactions changed. Review them before ending sharing.");
  }
  const endedAt = Date.now();
  await ctx.db.patch(room._id, {
    status: "ended",
    endedAt,
    lastActivityAt: endedAt,
    hostPhoneLinkHash: undefined,
    hostPhoneLinkExpiresAt: undefined,
    hostDeviceLinkHash: undefined,
    hostDeviceLinkExpiresAt: undefined,
    // Released here, in the same write, so the large room document is patched once.
    ...(room.countedActive === true ? { countedActive: false } : {})
  });
  if (room.countedActive === true) await decrementActiveRoomCounter(ctx);
  await rejectPendingGuestRequests(ctx, { roomId: room._id }, endedAt);
  await cancelRoomAgreements(ctx, room._id, "ended", { includeBounced: true });
  if (room.hostProfileId) {
    await syncFriendRoomListing(ctx, { ...room, status: "ended" });
    await clearLegacyActiveRoom(ctx, room, endedAt);
  }
  await appendAuditEvent(ctx, room._id, {
    eventId: `event_${crypto.randomUUID()}`,
    version: room.version,
    actionType: "end_room",
    kind: "game",
    summary: "Ended shared room",
    transactionIds: [],
    playerIds: [],
    actorLabel: "Host",
    createdAt: endedAt,
    notify: false
  }, { maxPossibleEvents: room.acceptedActionCount + 2 });
  await ctx.db.insert("processedActions", {
    roomId: room._id,
    clientActionId: args.clientActionId,
    resultingVersion: room.version,
    processedAt: endedAt
  });
  return await publicRoomWithActivity(
    ctx,
    { ...room, status: "ended", endedAt },
    room.state as GameState,
    HOST_RECIPIENT_KEY,
    {},
    hostSubscriberKey(hostDevice)
  );
}
