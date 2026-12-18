// Public and internal Convex functions for shared rooms. Function paths here
// (api.rooms.*, internal.rooms.*) are the client and scheduler API, so every
// registration stays in this module; implementations live in convex/lib/room*.ts.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import { applyHostAction, decideGuestRequest } from "./lib/roomActions";
import {
  joinWithFriendCode,
  joinWithHostPhoneLink,
  joinWithInvite,
  previewInvite,
  recordGuestHeartbeat,
  revokeRoomGuest,
  rotateRoomInvite,
  setRoomJoiningOpen,
  submitGuestTransactionRequest
} from "./lib/roomGuests";
import {
  cancelHostDeviceLink as cancelHostDeviceLinkForRoom,
  claimRoomHost,
  createHostDeviceLink as createHostDeviceLinkForRoom,
  createRoom,
  endRoom,
  joinHostDevice as joinHostDeviceForRoom,
  revokeHostDevice as revokeHostDeviceForRoom,
  setRoomFriendVisibility
} from "./lib/roomHosting";
import {
  answerRoomAgreement,
  cancelOwnRoomAgreement,
  closeInactiveRoomAgreements,
  dismissOwnRoomAgreement,
  hostAnswerRoomAgreement,
  hostResolveBouncedRoomAgreement,
  proposeRoomAgreement,
  setRoomPeerConfirm
} from "./lib/roomAgreements";
import {
  assignRoomSeat,
  claimRoomSeat,
  cancelHostPhoneLink as cancelHostPhoneLinkForRoom,
  createHostPhoneLink as createHostPhoneLinkForRoom,
  releaseRoomSeat,
  reopenRoomSeat,
  setRoomHostPlayer
} from "./lib/roomSeats";
import { lifecycleBatchResultValidator, runLifecycleBatch } from "./lib/roomLifecycle";
import { removeGuestPresence as removeRoomGuestPresence } from "./lib/roomPresence";
import {
  recordSpectatorHeartbeat,
  removeWatcherPresence as removeWatcherPresenceBatches,
  rotateRoomSpectatorLink,
  spectatorRoomView
} from "./lib/roomSpectators";
import {
  acknowledgeGuestNotificationsForRoom,
  acknowledgeHostNotificationsForRoom
} from "./lib/roomNotifications";
import {
  prunePushSubscriptionsById,
  registerGuestPushSubscription as registerGuestPushSubscriptionForRoom,
  registerHostPushSubscription as registerHostPushSubscriptionForRoom,
  unregisterGuestPushSubscription as unregisterGuestPushSubscriptionForRoom,
  unregisterHostPushSubscription as unregisterHostPushSubscriptionForRoom
} from "./lib/roomPush";
import {
  agreementResultValidator,
  cashOutKindValidator,
  chipCountLineValidator,
  endResultValidator,
  guestRoomValidator,
  guestViewValidator,
  historyViewValidator,
  hostActionResultValidator,
  hostRoomValidator,
  invitePreviewValidator,
  joinHostDeviceResultValidator,
  publicRoomValidator,
  spectatorViewValidator
} from "./lib/roomValidators";
import { guestRoomView, hostRoomView, roomHistoryView } from "./lib/roomViews";

export const create = mutation({
  args: {
    publicId: v.string(),
    localGameId: v.string(),
    snapshot: v.any(),
    hostSecret: v.string(),
    inviteSecret: v.string(),
    controllerId: v.string(),
    friendCode: v.optional(v.string()),
    profileOwnerSecret: v.optional(v.string()),
    visibleToFriends: v.optional(v.boolean()),
    // "Players confirm each other"; absent (older clients) leaves it off.
    peerConfirm: v.optional(v.boolean())
  },
  returns: publicRoomValidator,
  handler: createRoom
});

export const invitePreview = query({
  args: { publicId: v.string(), inviteSecret: v.string() },
  returns: invitePreviewValidator,
  handler: previewInvite
});

/** Joins with a seat (taking its player's name) or, without one, with a display name. */
export const join = mutation({
  args: {
    publicId: v.string(),
    inviteSecret: v.string(),
    guestSecret: v.string(),
    displayName: v.optional(v.string()),
    playerId: v.optional(v.string())
  },
  returns: guestRoomValidator,
  handler: joinWithInvite
});

/** The host's own phone joins through the host's one-time phone link, seated in the host's seat. */
export const joinHostPhone = mutation({
  args: { publicId: v.string(), linkSecret: v.string(), guestSecret: v.string() },
  returns: guestRoomValidator,
  handler: joinWithHostPhoneLink
});

export const joinFriend = mutation({
  args: {
    publicId: v.string(),
    friendCode: v.string(),
    guestSecret: v.string(),
    displayName: v.string()
  },
  returns: guestRoomValidator,
  handler: joinWithFriendCode
});

export const guestView = query({
  args: { publicId: v.string(), guestSecret: v.string() },
  returns: guestViewValidator,
  handler: guestRoomView
});

export const historyView = query({
  args: {
    publicId: v.string(),
    role: v.union(v.literal("host"), v.literal("guest")),
    secret: v.string()
  },
  returns: historyViewValidator,
  handler: roomHistoryView
});

export const submitGuestTransaction = mutation({
  args: {
    publicId: v.string(),
    guestSecret: v.string(),
    transaction: v.any()
  },
  returns: v.id("roomGuestRequests"),
  handler: submitGuestTransactionRequest
});

/** A guest takes an open seat, moving off any seat they held. */
export const claimSeat = mutation({
  args: { publicId: v.string(), guestSecret: v.string(), playerId: v.string() },
  returns: v.null(),
  handler: claimRoomSeat
});

/**
 * A seated guest submits an entry ("Players confirm each other" rooms only):
 * give (I gave them chips) or buy (I bought chips from them), confirmed by the
 * other player, or bank (I bought in) / cash_out (I cashed out), recorded
 * immediately with no witness needed. Idempotent on clientRequestId.
 */
export const proposeAgreement = mutation({
  args: {
    publicId: v.string(),
    guestSecret: v.string(),
    kind: v.union(v.literal("give"), v.literal("buy"), v.literal("bank"), v.literal("cash_out")),
    category: v.optional(v.union(v.literal("poker"), v.literal("food"))),
    cashOutKind: v.optional(cashOutKindValidator),
    chipCountBreakdown: v.optional(v.array(chipCountLineValidator)),
    amountCents: v.number(),
    counterpartyPlayerId: v.optional(v.string()),
    witnessPlayerId: v.optional(v.string()),
    clientRequestId: v.string(),
    note: v.optional(v.string())
  },
  returns: v.id("roomAgreements"),
  handler: proposeRoomAgreement
});

/** The other player confirms (or, for bank, says "I saw it"); the entry is recorded at once. */
export const confirmAgreement = mutation({
  args: { publicId: v.string(), guestSecret: v.string(), agreementId: v.id("roomAgreements") },
  returns: agreementResultValidator,
  handler: (ctx, args) => answerRoomAgreement(ctx, { ...args, answer: "confirm" })
});

/** "Not right" / "I didn't see it": back to the proposer and into the host's Needs you. */
export const bounceAgreement = mutation({
  args: {
    publicId: v.string(),
    guestSecret: v.string(),
    agreementId: v.id("roomAgreements"),
    reason: v.optional(v.string())
  },
  returns: agreementResultValidator,
  handler: (ctx, args) => answerRoomAgreement(ctx, { ...args, answer: "not_right" })
});

/** The proposer takes back an open proposal. */
export const cancelAgreement = mutation({
  args: { publicId: v.string(), guestSecret: v.string(), agreementId: v.id("roomAgreements") },
  returns: agreementResultValidator,
  handler: cancelOwnRoomAgreement
});

/** The proposer clears a bounced proposal from their Inbox. */
export const dismissAgreement = mutation({
  args: { publicId: v.string(), guestSecret: v.string(), agreementId: v.id("roomAgreements") },
  returns: agreementResultValidator,
  handler: dismissOwnRoomAgreement
});

export const heartbeat = mutation({
  args: { publicId: v.string(), guestSecret: v.string(), sessionId: v.string() },
  returns: v.null(),
  handler: recordGuestHeartbeat
});

export const hostView = query({
  args: { publicId: v.string(), hostSecret: v.string(), controllerId: v.string() },
  returns: hostRoomValidator,
  handler: hostRoomView
});

export const setJoiningOpen = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    open: v.boolean()
  },
  returns: v.null(),
  handler: setRoomJoiningOpen
});

export const setFriendVisibility = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    visible: v.boolean()
  },
  returns: v.null(),
  handler: setRoomFriendVisibility
});

export const rotateInvite = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    inviteSecret: v.string()
  },
  returns: v.null(),
  handler: rotateRoomInvite
});

/** Turns the read-only watch link on (or replaces it) with a new secret, or off with null. */
export const rotateSpectatorLink = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    spectatorSecret: v.union(v.string(), v.null())
  },
  returns: v.null(),
  handler: rotateRoomSpectatorLink
});

export const spectatorView = query({
  args: { publicId: v.string(), spectatorSecret: v.string() },
  returns: spectatorViewValidator,
  handler: spectatorRoomView
});

export const spectatorHeartbeat = mutation({
  args: { publicId: v.string(), spectatorSecret: v.string(), sessionId: v.string() },
  returns: v.null(),
  handler: recordSpectatorHeartbeat
});

/** Removes an old watch link's presence rows in batches (rotate, turn off, pruning). */
export const removeWatcherPresence = internalMutation({
  args: { presenceKey: v.string() },
  returns: v.null(),
  handler: removeWatcherPresenceBatches
});

/** Removes a pruned room's guest presence rows (scheduled by the lifecycle job). */
export const removeGuestPresence = internalMutation({
  args: { publicId: v.string() },
  returns: v.null(),
  handler: removeRoomGuestPresence
});

export const revokeGuest = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    guestId: v.id("roomGuests")
  },
  returns: v.null(),
  handler: revokeRoomGuest
});

/** Host: frees the seat a guest's phone holds. */
export const releaseSeat = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    guestId: v.id("roomGuests"),
    // The seat the host saw the phone in; refused if it has moved since.
    playerId: v.string()
  },
  returns: v.null(),
  handler: releaseRoomSeat
});

/** Host: reopens a previously released seat so a phone can claim it on its own again. */
export const reopenSeat = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    playerId: v.string()
  },
  returns: v.null(),
  handler: reopenRoomSeat
});

/** Host: moves a guest's phone to an open seat. */
export const assignSeat = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    guestId: v.id("roomGuests"),
    playerId: v.string()
  },
  returns: v.null(),
  handler: assignRoomSeat
});

/** Host: marks the host's own seat, or says they aren't playing with null. */
export const setHostPlayer = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    playerId: v.union(v.string(), v.null())
  },
  returns: v.null(),
  handler: setRoomHostPlayer
});

/** Host: makes a one-time link that seats the host's own phone in the host's seat. */
export const createHostPhoneLink = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string()),
    linkSecret: v.string()
  },
  returns: v.object({ expiresAt: v.number() }),
  handler: createHostPhoneLinkForRoom
});

/** Host: voids an unused phone link. */
export const cancelHostPhoneLink = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    // The caller's tab; when sent, it must be the tab controlling the room.
    controllerId: v.optional(v.string())
  },
  returns: v.null(),
  handler: cancelHostPhoneLinkForRoom
});

/** Host: makes a one-time link to pair another device (e.g. phone) as a full dual-host controller. */
export const createHostDeviceLink = mutation({
  args: { publicId: v.string(), hostSecret: v.string(), linkSecret: v.string() },
  returns: v.object({ expiresAt: v.number() }),
  handler: createHostDeviceLinkForRoom
});

/** Host: voids an unused host-device pairing link. */
export const cancelHostDeviceLink = mutation({
  args: { publicId: v.string(), hostSecret: v.string() },
  returns: v.null(),
  handler: cancelHostDeviceLinkForRoom
});

/** Pairs a second device (e.g. phone) as a full dual-host controller via a one-time link. */
export const joinHostDevice = mutation({
  args: {
    publicId: v.string(),
    linkSecret: v.string(),
    hostSecret: v.string(),
    controllerId: v.string(),
    label: v.optional(v.string())
  },
  returns: joinHostDeviceResultValidator,
  handler: joinHostDeviceForRoom
});

/** Host: removes a paired host device so it can no longer control the room. */
export const revokeHostDevice = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    hostDeviceId: v.id("roomHostDevices")
  },
  returns: v.null(),
  handler: revokeHostDeviceForRoom
});

/** Host: turns "Players confirm each other" on or off (off cancels open proposals). */
export const setPeerConfirm = mutation({
  args: { publicId: v.string(), hostSecret: v.string(), controllerId: v.string(), on: v.boolean() },
  returns: v.null(),
  handler: setRoomPeerConfirm
});

/**
 * Host: answers an open agreement for the host's own seat, a seat no phone
 * holds, or any bank buy-in. "not_right" sends it back to the proposer.
 */
export const hostConfirmAgreement = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    controllerId: v.string(),
    agreementId: v.id("roomAgreements"),
    answer: v.union(v.literal("confirm"), v.literal("not_right"))
  },
  returns: agreementResultValidator,
  handler: hostAnswerRoomAgreement
});

/** Host: Dismiss a bounced entry, or Record anyway. */
export const hostResolveBounced = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    controllerId: v.string(),
    agreementId: v.id("roomAgreements"),
    decision: v.union(v.literal("dismiss"), v.literal("record"))
  },
  returns: agreementResultValidator,
  handler: hostResolveBouncedRoomAgreement
});

/** Closes an expired room's open and bounced agreements (scheduled by the lifecycle job). */
export const closeRoomAgreements = internalMutation({
  args: { roomId: v.id("rooms") },
  returns: v.null(),
  handler: closeInactiveRoomAgreements
});

/**
 * Deprecated: open agreements no longer expire. Kept as a no-op so jobs
 * scheduled before that change resolve harmlessly.
 */
export const expireAgreement = internalMutation({
  args: { agreementId: v.id("roomAgreements") },
  returns: v.null(),
  handler: async () => null
});

export const decideGuestTransaction = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    controllerId: v.string(),
    requestId: v.id("roomGuestRequests"),
    decision: v.union(v.literal("approved"), v.literal("rejected")),
    expectedVersion: v.number()
  },
  returns: v.null(),
  handler: decideGuestRequest
});

export const claimHost = mutation({
  args: { publicId: v.string(), hostSecret: v.string(), controllerId: v.string() },
  returns: v.null(),
  handler: claimRoomHost
});

export const applyAction = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    controllerId: v.string(),
    expectedVersion: v.number(),
    clientActionId: v.string(),
    action: v.any()
  },
  returns: hostActionResultValidator,
  handler: applyHostAction
});

export const acknowledgeHostNotifications = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    throughVersion: v.number()
  },
  returns: v.null(),
  handler: acknowledgeHostNotificationsForRoom
});

export const acknowledgeGuestNotifications = mutation({
  args: {
    publicId: v.string(),
    guestSecret: v.string(),
    throughVersion: v.number()
  },
  returns: v.null(),
  handler: acknowledgeGuestNotificationsForRoom
});

/** Guest: opts this device into Web Push alerts for transactions involving their seat. */
export const registerGuestPushSubscription = mutation({
  args: {
    publicId: v.string(),
    guestSecret: v.string(),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string()
  },
  returns: v.null(),
  handler: registerGuestPushSubscriptionForRoom
});

/** Guest: opts this device out of Web Push alerts for this room. */
export const unregisterGuestPushSubscription = mutation({
  args: {
    publicId: v.string(),
    guestSecret: v.string()
  },
  returns: v.null(),
  handler: unregisterGuestPushSubscriptionForRoom
});

/** Host: opts this host device into Web Push alerts for transactions involving the host's seat. */
export const registerHostPushSubscription = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string(),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string()
  },
  returns: v.null(),
  handler: registerHostPushSubscriptionForRoom
});

/** Host: opts this host device out of Web Push alerts for this room. */
export const unregisterHostPushSubscription = mutation({
  args: {
    publicId: v.string(),
    hostSecret: v.string()
  },
  returns: v.null(),
  handler: unregisterHostPushSubscriptionForRoom
});

/** Removes expired (404/410) push subscriptions reported by the delivery action. */
export const prunePushSubscriptions = internalMutation({
  args: {
    subscriptionIds: v.array(v.id("roomPushSubscriptions"))
  },
  returns: v.null(),
  handler: prunePushSubscriptionsById
});

export const end = mutation({
  args: {
    confirmedOutstanding: v.optional(v.string()),
    publicId: v.string(),
    hostSecret: v.string(),
    controllerId: v.string(),
    expectedVersion: v.number(),
    clientActionId: v.string()
  },
  returns: endResultValidator,
  handler: endRoom
});

async function runLifecycleBatchAndContinue(ctx: MutationCtx, chainId: string | undefined) {
  const result = await runLifecycleBatch(ctx, chainId);
  if (result.continues && result.chainId !== null) {
    await ctx.scheduler.runAfter(0, internal.rooms.runRoomLifecycle, {
      continuation: true,
      chainId: result.chainId
    });
  }
  return result;
}

/**
 * Daily room maintenance (expiry, detail pruning, guest-record pruning) as a
 * chain of budgeted batches; see convex/lib/roomLifecycle.ts for the limits
 * math and the lease that keeps a single chain running. `continuation` is
 * accepted for continuations scheduled before chains carried a `chainId`;
 * without a `chainId` a call starts a chain unless one is already live.
 */
export const runRoomLifecycle = internalMutation({
  args: { continuation: v.optional(v.boolean()), chainId: v.optional(v.string()) },
  returns: lifecycleBatchResultValidator,
  handler: async (ctx, args) => {
    return await runLifecycleBatchAndContinue(ctx, args.chainId);
  }
});

/**
 * Deprecated: guest-record pruning is now part of `runRoomLifecycle`. Kept so
 * runs scheduled before that change still resolve; it starts (or defers to)
 * the lifecycle chain.
 */
export const pruneOldGuestRecords = internalMutation({
  args: {},
  returns: lifecycleBatchResultValidator,
  handler: async (ctx) => {
    return await runLifecycleBatchAndContinue(ctx, undefined);
  }
});
