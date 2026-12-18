// Guest access: invitations, joining, guest requests, presence, and the host
// controls that open, rotate, or revoke guest access.
import { withoutAgreementMetadata } from "../../src/domain/agreementMetadata";
import type { GameState, Transaction } from "../../src/domain/pokerTypes";
import { parseFriendCode } from "../../src/session/friendCode";
import {
  applyHostedAction,
  MAX_ROOM_GUEST_RECORDS,
  MAX_ROOM_GUESTS,
  sanitizeGuestState
} from "../../src/session/roomProtocol";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { cancelGuestAgreements, cancelSeatAgreements } from "./agreementCleanup";
import { requireHostControl } from "./hostControl";
import { hashSecret, sameHash, validIdentifier, validSecret } from "./capabilities";
import { creationLimiter } from "./creationLimits";
import { isDiscoverable, profileByFriendCode, publicHostProfile } from "./friendDiscovery";
import { requireGuest, roomByPublicId } from "./roomAccess";
import { fail } from "./roomErrors";
import { GUEST_PRESENCE_INTERVAL_MS, presence } from "./roomPresence";
import { deletePushSubscriptionsForGuest, guestSubscriberKey } from "./roomPush";
import {
  claimHostSeatForPhone,
  claimSeatForGuest,
  guestShownName,
  liveHostPlayerId,
  liveSeatOf,
  seatOptions
} from "./roomSeats";
import { publicRoomWithActivity } from "./roomViews";

/** Requests one guest may have waiting for the host at a time. */
export const MAX_PENDING_REQUESTS_PER_GUEST = 25;
/**
 * Largest single entry a guest may ask the host to record, matching the
 * largest entry players may agree on between themselves (MAX_AGREEMENT_CENTS).
 */
export const MAX_GUEST_REQUEST_CENTS = 1_000_000;

const TRANSACTION_PLAYER_FIELDS = [
  "fromPlayerId",
  "toPlayerId",
  "coveredByPlayerId",
  "coveredPlayerId"
] as const;

/**
 * Rejects every request still waiting in the room (when it ends) or from one
 * guest (when they are revoked), so none can be approved afterwards.
 */
export async function rejectPendingGuestRequests(
  ctx: MutationCtx,
  scope: { roomId: Id<"rooms"> } | { guestId: Id<"roomGuests"> },
  decidedAt: number
) {
  const pending = "guestId" in scope
    ? await ctx.db
        .query("roomGuestRequests")
        .withIndex("by_guest_id_and_status", (index) =>
          index.eq("guestId", scope.guestId).eq("status", "pending")
        )
        .take(MAX_PENDING_REQUESTS_PER_GUEST * 10)
    : await ctx.db
        .query("roomGuestRequests")
        .withIndex("by_room_id_and_status", (index) =>
          index.eq("roomId", scope.roomId).eq("status", "pending")
        )
        .take(MAX_ROOM_GUESTS * MAX_PENDING_REQUESTS_PER_GUEST);
  for (const request of pending) {
    await ctx.db.patch(request._id, { status: "rejected", decidedAt });
  }
}

/**
 * Joins (or rejoins) a room. With a seat, the guest claims it in the same
 * step and takes its player's name; without one, they join under the name
 * they typed and can pick a seat later.
 */
export async function joinRoomAsGuest(
  ctx: MutationCtx,
  room: Doc<"rooms">,
  guestSecret: string,
  choice: { displayName?: string; playerId?: string; hostPhone?: true }
) {
  if (!validSecret(guestSecret)) {
    fail("INVALID_CAPABILITY", "Guest capability is invalid.");
  }
  if (room.status !== "active") fail("ROOM_ENDED", "This shared room has ended.");
  // The host's own phone link works even while new guests are turned away.
  if (room.joiningOpen === false && choice.hostPhone !== true) {
    fail("ROOM_NOT_ACTIVE", "This room is not accepting new guests.");
  }
  const rawDisplayName = choice.displayName ?? "";
  let displayName = rawDisplayName.trim();
  if (choice.hostPhone === true) {
    displayName = "";
  } else if (choice.playerId === undefined) {
    if (rawDisplayName.length > 200 || displayName.length < 1 || displayName.length > 40) {
      fail("INVALID_ARGUMENT", "Display name must be between 1 and 40 characters.");
    }
  } else if (rawDisplayName.length > 200) {
    fail("INVALID_ARGUMENT", "Display name must be between 1 and 40 characters.");
  }

  const guestSecretHash = await hashSecret(guestSecret);
  // A guest secret must not double as the room's invitation, watch, or host-pairing link.
  if (
    sameHash(room.inviteSecretHash, guestSecretHash) ||
    sameHash(room.hostSecretHash, guestSecretHash) ||
    (room.spectatorSecretHash !== undefined && sameHash(room.spectatorSecretHash, guestSecretHash)) ||
    (room.hostPhoneLinkHash !== undefined && sameHash(room.hostPhoneLinkHash, guestSecretHash)) ||
    (room.hostDeviceLinkHash !== undefined && sameHash(room.hostDeviceLinkHash, guestSecretHash))
  ) {
    fail("INVALID_CAPABILITY", "Guest capability is invalid.");
  }
  const existingGuest = await ctx.db
    .query("roomGuests")
    .withIndex("by_room_id_and_guest_secret_hash", (index) =>
      index.eq("roomId", room._id).eq("guestSecretHash", guestSecretHash)
    )
    .unique();
  const now = Date.now();
  if (existingGuest && existingGuest.revokedAt !== undefined) {
    // A revoked capability must not be revived (and must not create a second
    // guest row with the same verifier).
    fail("INVALID_CAPABILITY", "Guest session is invalid or revoked.");
  }
  let guestId = existingGuest?._id;
  if (existingGuest) {
    // A seated guest stays labeled by their seat, whatever name a rejoin sends.
    if (choice.playerId === undefined && choice.hostPhone !== true && liveSeatOf(room, existingGuest) === null) {
      await ctx.db.patch(existingGuest._id, { displayName });
    }
  } else {
    // Count every guest record, revoked ones included, so neither the active
    // guest count nor the total number of guest rows per room is unbounded.
    const guests = await ctx.db
      .query("roomGuests")
      .withIndex("by_room_id", (index) => index.eq("roomId", room._id))
      .take(MAX_ROOM_GUEST_RECORDS);
    if (
      guests.length >= MAX_ROOM_GUEST_RECORDS ||
      guests.filter((guest) => guest.revokedAt === undefined).length >= MAX_ROOM_GUESTS
    ) {
      fail("ROOM_LIMIT_REACHED", "This room has reached its guest limit.");
    }
    guestId = await ctx.db.insert("roomGuests", {
      roomId: room._id,
      // Replaced by the seat's player name just below when joining with a seat.
      displayName: displayName || "Guest",
      guestSecretHash,
      joinedAt: now
    });
  }
  if (!guestId) {
    fail("INVALID_CAPABILITY", "Guest session could not be created.");
  }
  let guest = await ctx.db.get("roomGuests", guestId);
  if (!guest) fail("INVALID_CAPABILITY", "Guest session could not be created.");
  if (choice.hostPhone === true) {
    await claimHostSeatForPhone(ctx, room, guest);
    guest = (await ctx.db.get("roomGuests", guestId))!;
  } else if (choice.playerId !== undefined) {
    // A taken seat fails the whole join, so no seatless guest is left behind.
    await claimSeatForGuest(ctx, room, guest, choice.playerId);
    guest = (await ctx.db.get("roomGuests", guestId))!;
  }
  const guestRecipientKey = String(guestId);
  const existingCursor = await ctx.db
    .query("roomNotificationCursors")
    .withIndex("by_room_id_and_recipient_key", (index) =>
      index.eq("roomId", room._id).eq("recipientKey", guestRecipientKey)
    )
    .unique();
  if (!existingCursor) {
    await ctx.db.insert("roomNotificationCursors", {
      roomId: room._id,
      recipientKey: guestRecipientKey,
      lastReadVersion: room.version,
      updatedAt: now
    });
  }
  return await publicRoomWithActivity(
    ctx,
    room,
    sanitizeGuestState(room.state as GameState),
    guestRecipientKey,
    {
      displayName: guestShownName(room, guest),
      hostProfile: await publicHostProfile(ctx, room),
      seatPlayerId: liveSeatOf(room, guest),
      seatLost: guest.seatLost ?? null,
      seats: await seatOptions(ctx, room, guest)
    },
    guestSubscriberKey(guest._id)
  );
}

export async function previewInvite(
  ctx: QueryCtx,
  args: { publicId: string; inviteSecret: string }
) {
  if (!validSecret(args.inviteSecret)) {
    return { status: "invalid" as const };
  }
  const room = await roomByPublicId(ctx, args.publicId);
  if (!room) return { status: "invalid" as const };
  const presentedHash = await hashSecret(args.inviteSecret);
  if (!sameHash(room.inviteSecretHash, presentedHash)) {
    return { status: "invalid" as const };
  }
  if (room.joiningOpen === false && room.status === "active") {
    return { status: "closed" as const, name: room.name };
  }
  if (room.status !== "active") return { status: room.status, name: room.name };
  // Seats say only whether a phone holds them, never whose.
  return { status: room.status, name: room.name, seats: await seatOptions(ctx, room) };
}

export async function joinWithInvite(
  ctx: MutationCtx,
  args: {
    publicId: string;
    inviteSecret: string;
    guestSecret: string;
    displayName?: string;
    playerId?: string;
  }
) {
  if (!validSecret(args.inviteSecret) || !validSecret(args.guestSecret)) {
    fail("INVALID_CAPABILITY", "Invitation is invalid.");
  }
  const room = await roomByPublicId(ctx, args.publicId);
  if (!room) fail("ROOM_NOT_FOUND", "Shared room was not found.");
  const inviteHash = await hashSecret(args.inviteSecret);
  if (!sameHash(room.inviteSecretHash, inviteHash)) {
    fail("INVALID_CAPABILITY", "Invitation is invalid.");
  }
  return await joinRoomAsGuest(ctx, room, args.guestSecret, {
    displayName: args.displayName,
    playerId: args.playerId
  });
}

/**
 * The host's phone joins through the host's one-time phone link and sits in
 * the host's seat. The link works once, and only until it expires.
 */
export async function joinWithHostPhoneLink(
  ctx: MutationCtx,
  args: { publicId: string; linkSecret: string; guestSecret: string }
) {
  if (!validSecret(args.linkSecret) || !validSecret(args.guestSecret)) {
    fail("INVALID_CAPABILITY", "This phone link is invalid.");
  }
  const room = await roomByPublicId(ctx, args.publicId);
  if (!room) fail("ROOM_NOT_FOUND", "Shared room was not found.");
  const linkHash = await hashSecret(args.linkSecret);
  if (room.hostPhoneLinkHash === undefined || !sameHash(room.hostPhoneLinkHash, linkHash)) {
    fail("INVALID_CAPABILITY", "This phone link was already used or replaced. Make a new one on the host screen.");
  }
  if (room.hostPhoneLinkExpiresAt === undefined || Date.now() >= room.hostPhoneLinkExpiresAt) {
    fail("INVALID_CAPABILITY", "This phone link has expired. Make a new one on the host screen.");
  }
  if (room.status !== "active") fail("ROOM_ENDED", "This shared room has ended.");
  if (liveHostPlayerId(room) === null) fail("INVALID_ARGUMENT", "The host isn't in a seat any more.");
  // Used up by this join (a join that fails rolls this back too).
  await ctx.db.patch(room._id, { hostPhoneLinkHash: undefined, hostPhoneLinkExpiresAt: undefined });
  return await joinRoomAsGuest(ctx, room, args.guestSecret, { hostPhone: true });
}

export async function joinWithFriendCode(
  ctx: MutationCtx,
  args: { publicId: string; friendCode: string; guestSecret: string; displayName: string }
) {
  const friendCode = parseFriendCode(args.friendCode);
  if (!friendCode) fail("INVALID_CAPABILITY", "Friend code is invalid.");
  const profile = await profileByFriendCode(ctx, friendCode);
  if (!profile) fail("INVALID_CAPABILITY", "Friend code is invalid.");
  const room = await roomByPublicId(ctx, args.publicId);
  // Authorize against the room document itself: it must belong to this
  // profile and currently be discoverable (active and visible to friends).
  if (!room || room.hostProfileId !== profile._id || !isDiscoverable(room)) {
    fail("ROOM_NOT_FOUND", "This friend is not sharing that room.");
  }
  return await joinRoomAsGuest(ctx, room, args.guestSecret, { displayName: args.displayName });
}

export async function submitGuestTransactionRequest(
  ctx: MutationCtx,
  args: { publicId: string; guestSecret: string; transaction: unknown }
) {
  const { room, guest } = await requireGuest(ctx, args.publicId, args.guestSecret);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  const state = room.state as GameState;
  const candidate = applyHostedAction(
    state,
    { type: "add_transaction", transaction: args.transaction },
    new Date().toISOString(),
    () => `transaction_${crypto.randomUUID()}`
  );
  if ("error" in candidate) fail("INVALID_ARGUMENT", candidate.error);

  // Store the entry exactly as the dry run normalized it (unknown fields,
  // legacy shapes, and client-claimed metadata dropped), without the server's
  // id and time, which approval assigns afresh.
  const added = candidate.state.transactions[candidate.state.transactions.length - 1];
  if (!added) fail("INVALID_ARGUMENT", "Transaction details are required.");
  const { id: _id, createdAt: _createdAt, ...normalized } = withoutAgreementMetadata(added);
  const transaction = normalized as Omit<Transaction, "id" | "createdAt">;

  if (transaction.amountCents > MAX_GUEST_REQUEST_CENTS) {
    fail("INVALID_ARGUMENT", "That amount is larger than a guest can request.");
  }
  const activePlayerIds = new Set(
    state.players.filter((player) => player.isActive).map((player) => player.id)
  );
  for (const field of TRANSACTION_PLAYER_FIELDS) {
    const playerId = transaction[field];
    if (playerId !== undefined && !activePlayerIds.has(playerId)) {
      fail("INVALID_ARGUMENT", "Requests can only name players still at the table.");
    }
  }

  const pending = await ctx.db
    .query("roomGuestRequests")
    .withIndex("by_guest_id_and_status", (index) =>
      index.eq("guestId", guest._id).eq("status", "pending")
    )
    .take(MAX_PENDING_REQUESTS_PER_GUEST);
  if (pending.length >= MAX_PENDING_REQUESTS_PER_GUEST) {
    fail("ROOM_LIMIT_REACHED", "Wait for the host to review your pending requests.");
  }

  // A submit-and-reject loop can't flood the room with request rows.
  const limit = await creationLimiter.limit(ctx, "guestTransactionRequest", { key: guest._id });
  if (!limit.ok) {
    fail("ROOM_LIMIT_REACHED", "You're sending requests quickly. Try again in a few minutes.");
  }

  return await ctx.db.insert("roomGuestRequests", {
    roomId: room._id,
    guestId: guest._id,
    transaction,
    status: "pending",
    createdAt: Date.now()
  });
}

export async function recordGuestHeartbeat(
  ctx: MutationCtx,
  args: { publicId: string; guestSecret: string; sessionId: string }
) {
  const { room, guest } = await requireGuest(ctx, args.publicId, args.guestSecret);
  if (room.status === "active" && validIdentifier(args.sessionId)) {
    await presence.heartbeat(
      ctx,
      room.publicId,
      String(guest._id),
      args.sessionId,
      GUEST_PRESENCE_INTERVAL_MS
    );
  }
  return null;
}

export async function setRoomJoiningOpen(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; controllerId?: string; open: boolean }
) {
  const room = await requireHostControl(ctx, args);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  await ctx.db.patch(room._id, { joiningOpen: args.open });
  return null;
}

export async function rotateRoomInvite(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; controllerId?: string; inviteSecret: string }
) {
  const room = await requireHostControl(ctx, args);
  if (room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  if (!validSecret(args.inviteSecret) || args.inviteSecret === args.hostSecret) {
    fail("INVALID_ARGUMENT", "New invitation capability is invalid.");
  }
  const inviteSecretHash = await hashSecret(args.inviteSecret);
  if (
    sameHash(room.hostSecretHash, inviteSecretHash) ||
    (room.spectatorSecretHash !== undefined && sameHash(room.spectatorSecretHash, inviteSecretHash)) ||
    (room.hostPhoneLinkHash !== undefined && sameHash(room.hostPhoneLinkHash, inviteSecretHash)) ||
    (room.hostDeviceLinkHash !== undefined && sameHash(room.hostDeviceLinkHash, inviteSecretHash))
  ) {
    fail("INVALID_ARGUMENT", "New invitation capability is invalid.");
  }
  // Nor may it match a guest's own capability.
  const guestWithSameSecret = await ctx.db
    .query("roomGuests")
    .withIndex("by_room_id_and_guest_secret_hash", (index) =>
      index.eq("roomId", room._id).eq("guestSecretHash", inviteSecretHash)
    )
    .first();
  if (guestWithSameSecret) {
    fail("INVALID_ARGUMENT", "New invitation capability is invalid.");
  }
  await ctx.db.patch(room._id, {
    inviteSecretHash,
    inviteSecret: args.inviteSecret,
    joiningOpen: true,
    lastActivityAt: Date.now()
  });
  return null;
}

export async function revokeRoomGuest(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; controllerId?: string; guestId: Id<"roomGuests"> }
) {
  const room = await requireHostControl(ctx, args);
  const guest = await ctx.db.get("roomGuests", args.guestId);
  if (!guest || guest.roomId !== room._id) fail("INVALID_ARGUMENT", "Guest was not found.");
  const now = Date.now();
  if (guest.revokedAt === undefined || guest.playerId !== undefined) {
    // Revoking frees the guest's seat for another phone.
    await ctx.db.patch(guest._id, {
      revokedAt: guest.revokedAt ?? now,
      playerId: undefined,
      claimedAt: undefined,
      claimedName: undefined,
      claimedPersonId: undefined
    });
  }
  // Also clears requests a guest revoked before this rule existed left behind.
  await rejectPendingGuestRequests(ctx, { guestId: guest._id }, now);
  await cancelGuestAgreements(ctx, guest._id, "revoked", { includeBounced: true });
  await deletePushSubscriptionsForGuest(ctx, guest._id);
  // A revoked phone shows as offline right away, not when its heartbeat times out.
  await presence.removeRoomUser(ctx, room.publicId, String(guest._id));
  // Entries this phone was asked to answer for its seat; ones sent while the
  // seat had no phone are the host's to answer and stay open.
  if (guest.playerId !== undefined) {
    await cancelSeatAgreements(ctx, room._id, guest.playerId, { heldBy: guest._id });
  }
  return null;
}
