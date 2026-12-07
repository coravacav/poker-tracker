// Per-participant Web Push subscriptions and delivery scheduling for shared rooms.
import { formatPlainCurrency } from "../../src/domain/money";
import type { GameState } from "../../src/domain/pokerTypes";
import { MAX_ROOM_GUESTS } from "../../src/session/roomProtocol";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, type MutationCtx, type QueryCtx } from "../_generated/server";
import { creationLimiter } from "./creationLimits";
import { requireGuest, requireHostAuth } from "./roomAccess";
import type { AuditEventKind } from "./roomAudit";
import { fail } from "./roomErrors";
import { liveHostPlayerId, liveSeatOf } from "./roomSeats";
import {
  isValidAuthSecret,
  isValidP256PublicKey,
  isValidPushEndpoint,
  isValidVapidPrivateKey,
  type PushNotificationPayload
} from "./webPush";

// Covers all active guests (MAX_ROOM_GUESTS), primary host, and paired host devices (MAX_ROOM_HOST_DEVICES = 10).
const MAX_ROOM_PUSH_SUBSCRIPTIONS = MAX_ROOM_GUESTS + 12;

export function guestSubscriberKey(guestId: Id<"roomGuests">): string {
  return `guest:${guestId}`;
}

export function hostSubscriberKey(hostDevice: Doc<"roomHostDevices"> | null): string {
  return hostDevice ? `host:${hostDevice._id}` : "host:primary";
}

/** Public VAPID key when both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are validly configured. */
export function configuredVapidPublicKey(): string | null {
  const publicKey = env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  if (!isValidP256PublicKey(publicKey) || !isValidVapidPrivateKey(privateKey)) return null;
  return publicKey;
}

export async function hasPushSubscription(
  ctx: QueryCtx | MutationCtx,
  roomId: Id<"rooms">,
  subscriberKey: string
): Promise<boolean> {
  const existing = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_room_id_and_subscriber_key", (index) =>
      index.eq("roomId", roomId).eq("subscriberKey", subscriberKey)
    )
    .unique();
  return existing !== null;
}

function validatePushSubscriptionInput(args: {
  endpoint: string;
  p256dh: string;
  auth: string;
}) {
  if (!isValidPushEndpoint(args.endpoint)) {
    fail("INVALID_ARGUMENT", "Push subscription endpoint is invalid.");
  }
  if (!isValidP256PublicKey(args.p256dh)) {
    fail("INVALID_ARGUMENT", "Push subscription key is invalid.");
  }
  if (!isValidAuthSecret(args.auth)) {
    fail("INVALID_ARGUMENT", "Push subscription auth secret is invalid.");
  }
}

async function upsertRoomPushSubscription(
  ctx: MutationCtx,
  room: Doc<"rooms">,
  identity:
    | { subscriberKey: string; subscriberKind: "guest"; guestId: Id<"roomGuests"> }
    | { subscriberKey: string; subscriberKind: "host"; hostDeviceId?: Id<"roomHostDevices"> },
  subscription: { endpoint: string; p256dh: string; auth: string }
) {
  if (room.status !== "active") {
    fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  }
  if (configuredVapidPublicKey() === null) {
    fail("INVALID_ARGUMENT", "Push notifications are not configured on this server.");
  }
  validatePushSubscriptionInput(subscription);

  const existing = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_room_id_and_subscriber_key", (index) =>
      index.eq("roomId", room._id).eq("subscriberKey", identity.subscriberKey)
    )
    .unique();

  // Exact same subscription already stored: idempotent no-op without consuming rate-limit tokens.
  if (
    existing &&
    existing.endpoint === subscription.endpoint &&
    existing.p256dh === subscription.p256dh &&
    existing.auth === subscription.auth
  ) {
    return null;
  }

  const limit = await creationLimiter.limit(ctx, "pushSubscriptionUpdate", {
    key: `${room._id}:${identity.subscriberKey}`
  });
  if (!limit.ok) {
    fail("ROOM_LIMIT_REACHED", "Too many notification changes. Try again in a few minutes.");
  }

  // If the same browser endpoint was previously registered under a different subscriber in this room
  // (e.g. rejoined on the same browser), remove the stale row so it never gets duplicate pushes.
  const sameEndpointRows = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_room_id_and_endpoint", (index) =>
      index.eq("roomId", room._id).eq("endpoint", subscription.endpoint)
    )
    .take(10);
  for (const row of sameEndpointRows) {
    if (row.subscriberKey !== identity.subscriberKey) {
      await ctx.db.delete("roomPushSubscriptions", row._id);
    }
  }

  const now = Date.now();
  if (existing) {
    await ctx.db.patch("roomPushSubscriptions", existing._id, {
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
      updatedAt: now
    });
    return null;
  }

  await ctx.db.insert("roomPushSubscriptions", {
    roomId: room._id,
    subscriberKey: identity.subscriberKey,
    subscriberKind: identity.subscriberKind,
    ...(identity.subscriberKind === "guest" ? { guestId: identity.guestId } : {}),
    ...(identity.subscriberKind === "host" && identity.hostDeviceId !== undefined
      ? { hostDeviceId: identity.hostDeviceId }
      : {}),
    endpoint: subscription.endpoint,
    p256dh: subscription.p256dh,
    auth: subscription.auth,
    createdAt: now,
    updatedAt: now
  });
  return null;
}

async function deleteRoomPushSubscription(
  ctx: MutationCtx,
  roomId: Id<"rooms">,
  subscriberKey: string
) {
  const existing = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_room_id_and_subscriber_key", (index) =>
      index.eq("roomId", roomId).eq("subscriberKey", subscriberKey)
    )
    .unique();
  if (existing) {
    await ctx.db.delete("roomPushSubscriptions", existing._id);
  }
}

export async function registerGuestPushSubscription(
  ctx: MutationCtx,
  args: {
    publicId: string;
    guestSecret: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }
) {
  const { room, guest } = await requireGuest(ctx, args.publicId, args.guestSecret);
  return await upsertRoomPushSubscription(
    ctx,
    room,
    {
      subscriberKey: guestSubscriberKey(guest._id),
      subscriberKind: "guest",
      guestId: guest._id
    },
    { endpoint: args.endpoint, p256dh: args.p256dh, auth: args.auth }
  );
}

export async function unregisterGuestPushSubscription(
  ctx: MutationCtx,
  args: { publicId: string; guestSecret: string }
) {
  const { room, guest } = await requireGuest(ctx, args.publicId, args.guestSecret);
  await deleteRoomPushSubscription(ctx, room._id, guestSubscriberKey(guest._id));
  return null;
}

export async function registerHostPushSubscription(
  ctx: MutationCtx,
  args: {
    publicId: string;
    hostSecret: string;
    endpoint: string;
    p256dh: string;
    auth: string;
  }
) {
  const { room, hostDevice } = await requireHostAuth(ctx, args.publicId, args.hostSecret);
  return await upsertRoomPushSubscription(
    ctx,
    room,
    {
      subscriberKey: hostSubscriberKey(hostDevice),
      subscriberKind: "host",
      ...(hostDevice ? { hostDeviceId: hostDevice._id } : {})
    },
    { endpoint: args.endpoint, p256dh: args.p256dh, auth: args.auth }
  );
}

export async function unregisterHostPushSubscription(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string }
) {
  const { room, hostDevice } = await requireHostAuth(ctx, args.publicId, args.hostSecret);
  await deleteRoomPushSubscription(ctx, room._id, hostSubscriberKey(hostDevice));
  return null;
}

export async function deletePushSubscriptionsForGuest(
  ctx: MutationCtx,
  guestId: Id<"roomGuests">
) {
  const rows = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_guest_id", (index) => index.eq("guestId", guestId))
    .take(10);
  for (const row of rows) {
    await ctx.db.delete("roomPushSubscriptions", row._id);
  }
}

export async function deletePushSubscriptionsForHostDevice(
  ctx: MutationCtx,
  hostDeviceId: Id<"roomHostDevices">
) {
  const rows = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_host_device_id", (index) => index.eq("hostDeviceId", hostDeviceId))
    .take(10);
  for (const row of rows) {
    await ctx.db.delete("roomPushSubscriptions", row._id);
  }
}

export async function prunePushSubscriptionsById(
  ctx: MutationCtx,
  args: { subscriptionIds: Id<"roomPushSubscriptions">[] }
) {
  for (const subscriptionId of args.subscriptionIds.slice(0, 100)) {
    const existing = await ctx.db.get("roomPushSubscriptions", subscriptionId);
    if (existing) {
      await ctx.db.delete("roomPushSubscriptions", subscriptionId);
    }
  }
  return null;
}

type ResolvedSubscriber = {
  subscription: Doc<"roomPushSubscriptions">;
  seatPlayerId: string;
};

/** Resolves each active push subscription in the room to its live seat (skipping revoked/unseated devices). */
async function activeSeatedSubscribers(
  ctx: MutationCtx,
  room: Doc<"rooms">
): Promise<ResolvedSubscriber[]> {
  if (room.status !== "active") return [];
  const subscriptions = await ctx.db
    .query("roomPushSubscriptions")
    .withIndex("by_room_id", (index) => index.eq("roomId", room._id))
    .take(MAX_ROOM_PUSH_SUBSCRIPTIONS);
  if (subscriptions.length === 0) return [];

  const hostSeat = liveHostPlayerId(room);
  const resolved: ResolvedSubscriber[] = [];
  for (const subscription of subscriptions) {
    if (subscription.subscriberKind === "guest") {
      if (!subscription.guestId) continue;
      const guest = await ctx.db.get("roomGuests", subscription.guestId);
      if (!guest || guest.revokedAt !== undefined) continue;
      const seat = liveSeatOf(room, guest);
      if (seat !== null) resolved.push({ subscription, seatPlayerId: seat });
    } else {
      if (hostSeat === null) continue;
      if (subscription.hostDeviceId !== undefined) {
        const device = await ctx.db.get("roomHostDevices", subscription.hostDeviceId);
        if (!device || device.revokedAt !== undefined) continue;
      }
      resolved.push({ subscription, seatPlayerId: hostSeat });
    }
  }
  return resolved;
}

function roomUrlForSubscriber(room: Doc<"rooms">, subscriberKind: "guest" | "host"): string {
  return subscriberKind === "guest" ? `/#room=${encodeURIComponent(room.publicId)}` : "/";
}

function auditEventTitle(roomName: string, kind: AuditEventKind): string {
  if (kind === "cash_out") return `${roomName} · Cash-out updated`;
  if (kind === "correction") return `${roomName} · Ledger correction`;
  return `${roomName} · Transaction recorded`;
}

function playerName(state: GameState, playerId: string | undefined): string {
  if (!playerId) return "Another player";
  return state.players.find((player) => player.id === playerId)?.name ?? "Another player";
}

function formatAmount(amountCents: number, state: GameState): string {
  return formatPlainCurrency(amountCents, state.settings.currencyCode);
}

/**
 * Schedules Web Push delivery to every opted-in seated participant involved in
 * a recorded transaction/cash-out/correction, excluding the device that committed it.
 */
export async function schedulePushForAuditEvent(
  ctx: MutationCtx,
  room: Doc<"rooms">,
  event: {
    eventId: string;
    kind: AuditEventKind;
    summary: string;
    playerIds: string[];
    notify: boolean;
  },
  excludeSubscriberKey?: string
) {
  if (!event.notify || event.playerIds.length === 0) return;
  if (configuredVapidPublicKey() === null) return;
  const involved = new Set(event.playerIds);
  const subscribers = await activeSeatedSubscribers(ctx, room);
  const deliveries = subscribers
    .filter(
      ({ subscription, seatPlayerId }) =>
        subscription.subscriberKey !== excludeSubscriberKey && involved.has(seatPlayerId)
    )
    .map(({ subscription }) => ({
      subscriptionId: subscription._id,
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
      payload: {
        title: auditEventTitle(room.name, event.kind),
        body: event.summary,
        tag: `event:${event.eventId}`,
        url: roomUrlForSubscriber(room, subscription.subscriberKind),
        roomId: room.publicId,
        kind: "transaction"
      } satisfies PushNotificationPayload
    }));
  if (deliveries.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.pushDelivery.deliverBatch, { deliveries });
}

/**
 * Schedules Web Push delivery for a newly proposed peer-confirmation agreement
 * to participants who need to confirm or witness it, excluding the proposer's device.
 */
export async function schedulePushForAgreementProposed(
  ctx: MutationCtx,
  room: Doc<"rooms">,
  agreement: {
    id: Id<"roomAgreements">;
    kind: "give" | "buy" | "bank";
    category?: "poker" | "food";
    amountCents: number;
    proposerPlayerId: string;
    counterpartyPlayerId?: string;
    witnessPlayerId?: string;
  },
  excludeSubscriberKey: string
) {
  if (configuredVapidPublicKey() === null) return;
  const subscribers = await activeSeatedSubscribers(ctx, room);
  if (subscribers.length === 0) return;

  const state = room.state as GameState;
  const hostSeat = liveHostPlayerId(room);
  const proposerName = playerName(state, agreement.proposerPlayerId);
  const amount = formatAmount(agreement.amountCents, state);
  const foodSuffix = agreement.category === "food" ? " (food)" : "";

  const targetSubscribers = subscribers.filter(({ subscription, seatPlayerId }) => {
    if (subscription.subscriberKey === excludeSubscriberKey) return false;
    if (agreement.kind === "give" || agreement.kind === "buy") {
      return seatPlayerId === agreement.counterpartyPlayerId;
    }
    // bank buy-in
    if (agreement.witnessPlayerId !== undefined) {
      return seatPlayerId === agreement.witnessPlayerId;
    }
    // Open bank witness: any other seated player (and not host screen when host proposed their own buy-in).
    if (seatPlayerId === agreement.proposerPlayerId) return false;
    if (agreement.proposerPlayerId === hostSeat && subscription.subscriberKind === "host") return false;
    return true;
  });

  if (targetSubscribers.length === 0) return;

  const deliveries = targetSubscribers.map(({ subscription }) => {
    const body =
      agreement.kind === "give"
        ? `${proposerName} says they gave you ${amount}${foodSuffix} — tap to confirm`
        : agreement.kind === "buy"
          ? `${proposerName} says they bought ${amount} from you${foodSuffix} — tap to confirm`
          : `${proposerName} bought in for ${amount} — tap to confirm you saw it`;
    return {
      subscriptionId: subscription._id,
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
      payload: {
        title: `${room.name} · Confirmation needed`,
        body,
        tag: `agreement:${agreement.id}:open`,
        url: roomUrlForSubscriber(room, subscription.subscriberKind),
        roomId: room.publicId,
        kind: "agreement_open"
      } satisfies PushNotificationPayload
    };
  });

  await ctx.scheduler.runAfter(0, internal.pushDelivery.deliverBatch, { deliveries });
}

/**
 * Schedules Web Push delivery when a peer-confirmation entry is bounced ("Not right"),
 * alerting the proposer so they can fix and resend or dismiss it.
 */
export async function schedulePushForAgreementBounced(
  ctx: MutationCtx,
  room: Doc<"rooms">,
  agreement: {
    id: Id<"roomAgreements">;
    proposerGuestId: Id<"roomGuests">;
    proposerPlayerId: string;
    amountCents: number;
    bounceReason?: string;
  },
  bouncedByLabel: string,
  excludeSubscriberKey: string
) {
  if (configuredVapidPublicKey() === null) return;
  const proposerKey = guestSubscriberKey(agreement.proposerGuestId);
  if (proposerKey === excludeSubscriberKey) return;
  const subscribers = await activeSeatedSubscribers(ctx, room);
  const target = subscribers.find(
    ({ subscription, seatPlayerId }) =>
      subscription.subscriberKey === proposerKey && seatPlayerId === agreement.proposerPlayerId
  );
  if (!target) return;

  const state = room.state as GameState;
  const amount = formatAmount(agreement.amountCents, state);
  const suffix = agreement.bounceReason ? `: “${agreement.bounceReason}”` : "";
  await ctx.scheduler.runAfter(0, internal.pushDelivery.deliverBatch, {
    deliveries: [
      {
        subscriptionId: target.subscription._id,
        endpoint: target.subscription.endpoint,
        p256dh: target.subscription.p256dh,
        auth: target.subscription.auth,
        payload: {
          title: `${room.name} · Entry bounced back`,
          body: `${bouncedByLabel} marked your ${amount} entry as not right${suffix}`,
          tag: `agreement:${agreement.id}:bounced`,
          url: roomUrlForSubscriber(room, target.subscription.subscriberKind),
          roomId: room.publicId,
          kind: "agreement_bounced"
        } satisfies PushNotificationPayload
      }
    ]
  });
}
