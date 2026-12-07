// Ledger writes to a room: host actions, approving a guest's requested
// transaction, and (via commitRoomAction) any server-authored change.
import type { GameState } from "../../src/domain/pokerTypes";
import {
  applyHostedAction,
  isRebaseableHostedAction,
  MAX_ROOM_ACTIONS
} from "../../src/session/roomProtocol";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { validIdentifier } from "./capabilities";
import { syncFriendRoomListing } from "./friendDiscovery";
import { requireActiveHostController } from "./roomAccess";
import { appendAuditEvent, buildAuditEvent } from "./roomAudit";
import { releaseChangedSeats } from "./roomSeats";
import { fail } from "./roomErrors";
import { HOST_RECIPIENT_KEY } from "./roomNotifications";
import { hostSubscriberKey, schedulePushForAuditEvent } from "./roomPush";
import { publicRoomWithActivity } from "./roomViews";

/**
 * The version the host last wrote. Rooms from before hostBaseVersion existed
 * have only host writes, so their current version is that base.
 */
export function hostBaseVersion(room: Doc<"rooms">): number {
  return room.hostBaseVersion ?? room.version;
}

/**
 * A host write must be based on the current version, or, for an action that
 * is safe to rebase, on any version since the host's own last write: the only
 * changes in between were made by the server, and the action is re-run
 * through the reducer and validation against the latest state.
 */
export function requireHostVersion(
  room: Doc<"rooms">,
  expectedVersion: number,
  rebaseable: boolean
) {
  if (Number.isSafeInteger(expectedVersion)) {
    if (expectedVersion === room.version) return;
    if (
      rebaseable &&
      expectedVersion < room.version &&
      expectedVersion >= hostBaseVersion(room)
    ) {
      return;
    }
  }
  fail("VERSION_CONFLICT", `Room changed; reload version ${room.version}.`);
}

/**
 * Applies one action to the room and records it: the new state and version,
 * a processedActions row for `clientActionId`, and the shared audit event.
 * Callers check access, idempotency, and the expected version first.
 *
 * `hostAuthored` writes move hostBaseVersion to the new version; server-
 * authored ones leave it where it was, so the host's in-flight actions based
 * on the previous version can still be rebased.
 */
/** Prefixes of the action ids the server makes for its own writes. */
const SERVER_ACTION_ID_PREFIXES = ["agreement_", "guest_request_"];

/**
 * A host-supplied action id: well formed, and never one of the server's own
 * (an agreed entry or an approved guest request), so a client can't mark one
 * of those as already done or replay its result.
 */
export function requireClientActionId(clientActionId: string) {
  if (
    !validIdentifier(clientActionId) ||
    SERVER_ACTION_ID_PREFIXES.some((prefix) => clientActionId.startsWith(prefix))
  ) {
    fail("INVALID_ARGUMENT", "Client action identity is invalid.");
  }
}

export async function commitRoomAction(
  ctx: MutationCtx,
  room: Doc<"rooms">,
  action: unknown,
  options: {
    actorLabel: string;
    actorSubscriberKey?: string;
    clientActionId: string;
    hostAuthored: boolean;
    /** Keep agreement metadata on the action's transactions (server-built only). */
    trustAgreementMetadata?: boolean;
  }
) {
  if (room.acceptedActionCount >= MAX_ROOM_ACTIONS) {
    fail("ROOM_LIMIT_REACHED", "This room has reached its action limit.");
  }

  const now = Date.now();
  const beforeState = room.state as GameState;
  const applied = applyHostedAction(
    beforeState,
    action,
    new Date(now).toISOString(),
    () => `transaction_${crypto.randomUUID()}`,
    { trustAgreementMetadata: options.trustAgreementMetadata === true }
  );
  if ("error" in applied) fail("INVALID_ARGUMENT", applied.error);
  const version = room.version + 1;
  const name = applied.state.settings.gameName.trim().slice(0, 80) || "Poker Night";
  // A seat whose player was renamed, relinked, archived, or removed is no
  // longer the person its phone claimed.
  const { hostPlayerId, releasedSeatPlayerIds } = await releaseChangedSeats(ctx, room, beforeState, applied.state);
  const nextRoom: Doc<"rooms"> = {
    ...room,
    state: applied.state,
    name,
    version,
    hostPlayerId,
    releasedSeatPlayerIds,
    hostBaseVersion: options.hostAuthored ? version : hostBaseVersion(room),
    acceptedActionCount: room.acceptedActionCount + 1,
    lastActivityAt: now
  };
  await ctx.db.patch(room._id, {
    state: nextRoom.state,
    hostPlayerId,
    releasedSeatPlayerIds,
    name: nextRoom.name,
    version: nextRoom.version,
    hostBaseVersion: nextRoom.hostBaseVersion,
    acceptedActionCount: nextRoom.acceptedActionCount,
    lastActivityAt: now
  });
  if (room.hostProfileId && name !== room.name) {
    await syncFriendRoomListing(ctx, nextRoom);
  }
  await ctx.db.insert("processedActions", {
    roomId: room._id,
    clientActionId: options.clientActionId,
    resultingVersion: version,
    processedAt: now
  });
  const auditEvent = buildAuditEvent(
    beforeState,
    applied.state,
    action,
    version,
    now,
    options.actorLabel,
    options.actorSubscriberKey
  );
  if (auditEvent) {
    // The room's creation event plus one per accepted action, this one included.
    await appendAuditEvent(ctx, room._id, auditEvent, {
      maxPossibleEvents: nextRoom.acceptedActionCount + 1
    });
    await schedulePushForAuditEvent(ctx, nextRoom, auditEvent, options.actorSubscriberKey);
  }
  return { room: nextRoom, state: applied.state };
}

export async function decideGuestRequest(
  ctx: MutationCtx,
  args: {
    publicId: string;
    hostSecret: string;
    controllerId: string;
    requestId: Id<"roomGuestRequests">;
    decision: "approved" | "rejected";
    expectedVersion: number;
  }
) {
  const { room, hostDevice } = await requireActiveHostController(
    ctx,
    args.publicId,
    args.hostSecret,
    args.controllerId
  );
  const request = await ctx.db.get("roomGuestRequests", args.requestId);
  if (!request || request.roomId !== room._id || request.status !== "pending") {
    fail("INVALID_ARGUMENT", "This guest request is no longer pending.");
  }
  if (args.decision === "rejected") {
    await ctx.db.patch(request._id, { status: "rejected", decidedAt: Date.now() });
    return null;
  }
  const guest = await ctx.db.get("roomGuests", request.guestId);
  if (!guest || guest.revokedAt !== undefined) {
    fail("INVALID_ARGUMENT", "This guest no longer has access to the room.");
  }
  // Approving adds one transaction, so it rebases like a host add_transaction.
  requireHostVersion(room, args.expectedVersion, true);
  const { room: nextRoom } = await commitRoomAction(
    ctx,
    room,
    { type: "add_transaction", transaction: request.transaction },
    {
      actorLabel: "Host-approved guest request",
      actorSubscriberKey: hostSubscriberKey(hostDevice),
      clientActionId: `guest_request_${request._id}`,
      hostAuthored: true
    }
  );
  await ctx.db.patch(request._id, { status: "approved", decidedAt: nextRoom.lastActivityAt });
  return null;
}

export async function applyHostAction(
  ctx: MutationCtx,
  args: {
    publicId: string;
    hostSecret: string;
    controllerId: string;
    expectedVersion: number;
    clientActionId: string;
    action: unknown;
  }
) {
  const { room, hostDevice } = await requireActiveHostController(
    ctx,
    args.publicId,
    args.hostSecret,
    args.controllerId
  );
  const subscriberKey = hostSubscriberKey(hostDevice);
  requireClientActionId(args.clientActionId);

  const processed = await ctx.db
    .query("processedActions")
    .withIndex("by_room_id_and_client_action_id", (index) =>
      index.eq("roomId", room._id).eq("clientActionId", args.clientActionId)
    )
    .unique();
  if (processed) {
    return {
      ...(await publicRoomWithActivity(ctx, room, room.state as GameState, HOST_RECIPIENT_KEY, {}, subscriberKey)),
      duplicate: true,
      resultingVersion: processed.resultingVersion
    };
  }
  requireHostVersion(room, args.expectedVersion, isRebaseableHostedAction(args.action));

  const { room: nextRoom, state } = await commitRoomAction(ctx, room, args.action, {
    actorLabel: "Host",
    actorSubscriberKey: subscriberKey,
    clientActionId: args.clientActionId,
    hostAuthored: true
  });
  return {
    ...(await publicRoomWithActivity(ctx, nextRoom, state, HOST_RECIPIENT_KEY, {}, subscriberKey)),
    duplicate: false,
    resultingVersion: nextRoom.version
  };
}
