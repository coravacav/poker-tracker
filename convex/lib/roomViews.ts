// Room projections returned to hosts and guests.
import type { GameState } from "../../src/domain/pokerTypes";
import { MAX_ROOM_GUESTS, normalizeGameState, sanitizeGuestState } from "../../src/session/roomProtocol";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { publicHostProfile } from "./friendDiscovery";
import { requireGuest, requireHost, requireHostAuth } from "./roomAccess";
import { MAX_ROOM_HOST_DEVICES } from "./roomHosting";
import { guestAgreements, hostAgreements } from "./roomAgreementViews";
import { activityForRecipient, HOST_RECIPIENT_KEY } from "./roomNotifications";
import { onlineWatchers, presence, watchLinkId } from "./roomPresence";
import {
  configuredVapidPublicKey,
  guestSubscriberKey,
  hasPushSubscription,
  hostSubscriberKey
} from "./roomPush";
import { guestShownName, hostSeats, liveHostPlayerId, liveSeatOf, seatOptions } from "./roomSeats";

export async function publicRoomWithActivity<T extends Record<string, unknown> = Record<never, never>>(
  ctx: QueryCtx | MutationCtx,
  room: Doc<"rooms">,
  state: GameState,
  recipientKey: string,
  extra = {} as T,
  subscriberKey?: string
) {
  return publicRoom(room, state, {
    ...extra,
    activity: await activityForRecipient(ctx, room, recipientKey, subscriberKey)
  });
}

async function pendingGuestRequests(ctx: QueryCtx | MutationCtx, room: Doc<"rooms">) {
  const requests = await ctx.db
    .query("roomGuestRequests")
    .withIndex("by_room_id_and_status", (index) =>
      index.eq("roomId", room._id).eq("status", "pending")
    )
    .order("desc")
    .take(50);

  return await Promise.all(
    requests.map(async (request) => {
      const guest = await ctx.db.get("roomGuests", request.guestId);
      return {
        id: request._id,
        displayName: guest ? guestShownName(room, guest) : "Guest",
        transaction: request.transaction,
        status: request.status,
        createdAt: request.createdAt
      };
    })
  );
}

async function guestRequestsForGuest(ctx: QueryCtx | MutationCtx, guest: Doc<"roomGuests">) {
  return (await ctx.db
    .query("roomGuestRequests")
    .withIndex("by_guest_id", (index) => index.eq("guestId", guest._id))
    .order("desc")
    .take(20))
    .map((request) => ({
      id: request._id,
      transaction: request.transaction,
      status: request.status,
      createdAt: request.createdAt,
      decidedAt: request.decidedAt ?? null
    }));
}

export function publicRoom<T extends Record<string, unknown> = Record<never, never>>(
  room: Doc<"rooms">,
  state: GameState,
  extra = {} as T
) {
  const normalizedState = normalizeGameState(state);
  return {
    publicId: room.publicId,
    status: room.status,
    name: room.name,
    state: normalizedState,
    version: room.version,
    endedAt: room.endedAt ?? null,
    ...extra
  };
}

export async function guestRoomView(
  ctx: QueryCtx,
  args: { publicId: string; guestSecret: string }
) {
  const { room, guest } = await requireGuest(ctx, args.publicId, args.guestSecret);
  const subscriberKey = guestSubscriberKey(guest._id);
  return await publicRoomWithActivity(
    ctx,
    room,
    sanitizeGuestState(room.state as GameState),
    String(guest._id),
    {
      displayName: guestShownName(room, guest),
      hostProfile: await publicHostProfile(ctx, room),
      seatPlayerId: liveSeatOf(room, guest),
      seatLost: guest.seatLost ?? null,
      seats: await seatOptions(ctx, room, guest),
      guestRequests: await guestRequestsForGuest(ctx, guest),
      peerConfirm: room.peerConfirm === true,
      inviteSecret:
        room.status === "active" && room.joiningOpen !== false ? (room.inviteSecret ?? null) : null,
      spectatorSecret:
        room.spectatorSecretHash !== undefined && room.detailsPrunedAt === undefined
          ? (room.spectatorSecret ?? null)
          : null,
      agreements: await guestAgreements(ctx, room, guest),
      pushPublicKey: configuredVapidPublicKey(),
      pushSubscribed: await hasPushSubscription(ctx, room._id, subscriberKey)
    },
    subscriberKey
  );
}

export async function roomHistoryView(
  ctx: QueryCtx,
  args: { publicId: string; role: "host" | "guest"; secret: string }
) {
  if (args.role === "host") {
    const room = await requireHost(ctx, args.publicId, args.secret);
    return {
      ...publicRoom(room, room.state as GameState),
      role: "host" as const,
      createdAt: room.createdAt,
      displayName: null,
      watchLinkOn: room.spectatorSecretHash !== undefined
    };
  }
  const { room, guest } = await requireGuest(ctx, args.publicId, args.secret);
  return {
    ...publicRoom(room, sanitizeGuestState(room.state as GameState)),
    role: "guest" as const,
    createdAt: room.createdAt,
    displayName: guestShownName(room, guest)
  };
}

export async function hostRoomView(
  ctx: QueryCtx,
  args: { publicId: string; hostSecret: string; controllerId: string }
) {
  const { room, hostDevice } = await requireHostAuth(ctx, args.publicId, args.hostSecret);
  const presentGuests = await presence.listRoom(ctx, room.publicId, true, MAX_ROOM_GUESTS);
  const onlineGuestIds = new Set(presentGuests.map((guest) => guest.userId));
  // Every active guest (at most MAX_ROOM_GUESTS), then the most recently
  // revoked ones, so revoked guests can never push active ones off the list.
  const activeGuestDocs = await ctx.db
    .query("roomGuests")
    .withIndex("by_room_id_and_revoked_at", (index) =>
      index.eq("roomId", room._id).eq("revokedAt", undefined)
    )
    .order("desc")
    .take(MAX_ROOM_GUESTS);
  const revokedGuestDocs = await ctx.db
    .query("roomGuests")
    .withIndex("by_room_id_and_revoked_at", (index) =>
      index.eq("roomId", room._id).gte("revokedAt", 0)
    )
    .order("desc")
    .take(MAX_ROOM_GUESTS);
  const guestDocs = [...activeGuestDocs, ...revokedGuestDocs];
  const hostDeviceDocs = await ctx.db
    .query("roomHostDevices")
    .withIndex("by_room_id_and_revoked_at", (index) =>
      index.eq("roomId", room._id).eq("revokedAt", undefined)
    )
    .order("desc")
    .take(MAX_ROOM_HOST_DEVICES);
  const guestCount = presentGuests.length;
  const activeControllerId = hostDevice ? hostDevice.controllerId : room.hostControllerId;
  const subscriberKey = hostSubscriberKey(hostDevice);
  return await publicRoomWithActivity(
    ctx,
    room,
    room.state as GameState,
    HOST_RECIPIENT_KEY,
    {
      guestCount,
      joiningOpen: room.joiningOpen !== false,
      visibleToFriends: room.visibleToFriends === true,
      friendProfileLinked: room.hostProfileId !== undefined,
      inviteSecret: room.inviteSecret ?? null,
      watchLinkOn: room.spectatorSecretHash !== undefined,
      watchLinkId:
        room.spectatorSecretHash !== undefined ? watchLinkId(room.spectatorSecretHash) : null,
      spectatorSecret: room.spectatorSecretHash !== undefined ? (room.spectatorSecret ?? null) : null,
      watcherCount: (await onlineWatchers(ctx, room)).length,
      hostDevices: hostDeviceDocs.map((device) => ({
        id: device._id,
        label: device.label,
        pairedAt: device.pairedAt
      })),
      currentHostDeviceId: hostDevice ? hostDevice._id : null,
      guests: guestDocs.map((guest) => ({
        id: guest._id,
        displayName: guestShownName(room, guest),
        joinedAt: guest.joinedAt,
        connected: onlineGuestIds.has(String(guest._id)),
        revoked: guest.revokedAt !== undefined
      })),
      hostPlayerId: liveHostPlayerId(room),
      hostNotPlaying: room.hostNotPlaying === true,
      seats: await hostSeats(ctx, room, onlineGuestIds),
      guestRequests: await pendingGuestRequests(ctx, room),
      peerConfirm: room.peerConfirm === true,
      needsHost: await hostAgreements(ctx, room),
      pushPublicKey: configuredVapidPublicKey(),
      pushSubscribed: await hasPushSubscription(ctx, room._id, subscriberKey),
      controllerStatus:
        activeControllerId === args.controllerId
          ? ("active" as const)
          : ("duplicate" as const)
    },
    subscriberKey
  );
}
