// Capability checks: resolve a room by public id and verify host, guest, or watch secrets.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { hashSecret, sameHash, validSecret } from "./capabilities";
import { fail } from "./roomErrors";

export async function roomByPublicId(ctx: QueryCtx | MutationCtx, publicId: string) {
  return await ctx.db
    .query("rooms")
    .withIndex("by_public_id", (index) => index.eq("publicId", publicId))
    .unique();
}

/**
 * Verifies a host capability against either the primary host secret on the room
 * or a non-revoked paired host device in `roomHostDevices`.
 */
export async function requireHostAuth(
  ctx: QueryCtx | MutationCtx,
  publicId: string,
  hostSecret: string
): Promise<{ room: Doc<"rooms">; hostDevice: Doc<"roomHostDevices"> | null }> {
  if (!validSecret(hostSecret)) {
    fail("INVALID_CAPABILITY", "Host capability is invalid.");
  }
  const room = await roomByPublicId(ctx, publicId);
  if (!room) fail("ROOM_NOT_FOUND", "Shared room was not found.");
  const presentedHash = await hashSecret(hostSecret);
  if (sameHash(room.hostSecretHash, presentedHash)) {
    return { room, hostDevice: null };
  }
  const hostDevice = await ctx.db
    .query("roomHostDevices")
    .withIndex("by_room_id_and_host_secret_hash", (index) =>
      index.eq("roomId", room._id).eq("hostSecretHash", presentedHash)
    )
    .unique();
  if (hostDevice && hostDevice.revokedAt === undefined) {
    return { room, hostDevice };
  }
  fail("INVALID_CAPABILITY", "Host capability is invalid.");
}

export async function requireHost(ctx: QueryCtx | MutationCtx, publicId: string, hostSecret: string) {
  const { room } = await requireHostAuth(ctx, publicId, hostSecret);
  return room;
}

/**
 * Verifies host capability and that the caller's tab is the active controller
 * for *this* host device (primary host uses `room.hostControllerId`; a paired
 * host device uses `hostDevice.controllerId`, so laptop and phone can both
 * control the room simultaneously without conflicting).
 */
export async function requireHostController(
  ctx: QueryCtx | MutationCtx,
  publicId: string,
  hostSecret: string,
  controllerId: string
): Promise<{ room: Doc<"rooms">; hostDevice: Doc<"roomHostDevices"> | null }> {
  const auth = await requireHostAuth(ctx, publicId, hostSecret);
  const activeControllerId = auth.hostDevice ? auth.hostDevice.controllerId : auth.room.hostControllerId;
  if (activeControllerId !== controllerId) {
    fail("DUPLICATE_CONTROLLER", "Another tab controls this hosted room.");
  }
  return auth;
}

export async function requireActiveHostController(
  ctx: QueryCtx | MutationCtx,
  publicId: string,
  hostSecret: string,
  controllerId: string
): Promise<{ room: Doc<"rooms">; hostDevice: Doc<"roomHostDevices"> | null }> {
  const auth = await requireHostAuth(ctx, publicId, hostSecret);
  if (auth.room.status !== "active") fail("ROOM_NOT_ACTIVE", "This room is no longer active.");
  const activeControllerId = auth.hostDevice ? auth.hostDevice.controllerId : auth.room.hostControllerId;
  if (activeControllerId !== controllerId) {
    fail("DUPLICATE_CONTROLLER", "Another tab controls this hosted room.");
  }
  return auth;
}

export async function requireGuest(ctx: QueryCtx | MutationCtx, publicId: string, guestSecret: string) {
  if (!validSecret(guestSecret)) {
    fail("INVALID_CAPABILITY", "Guest capability is invalid.");
  }
  const room = await roomByPublicId(ctx, publicId);
  if (!room) fail("ROOM_NOT_FOUND", "Shared room was not found.");
  const secretHash = await hashSecret(guestSecret);
  const guest = await ctx.db
    .query("roomGuests")
    .withIndex("by_room_id_and_guest_secret_hash", (index) =>
      index.eq("roomId", room._id).eq("guestSecretHash", secretHash)
    )
    .unique();
  if (!guest || guest.revokedAt !== undefined) {
    fail("INVALID_CAPABILITY", "Guest session is invalid or revoked.");
  }
  return { room, guest };
}

/**
 * Resolves a room by its watch link. The watch secret is checked only against
 * the room's spectator verifier, so it never authorizes hosting, joining, or
 * guest requests; a rotated or turned-off link stops working at once. Ended
 * rooms stay watchable until the lifecycle job prunes their details.
 */
export async function requireSpectator(
  ctx: QueryCtx | MutationCtx,
  publicId: string,
  spectatorSecret: string
) {
  if (!validSecret(spectatorSecret)) {
    fail("INVALID_CAPABILITY", "This watch link is invalid or turned off.");
  }
  const room = await roomByPublicId(ctx, publicId);
  if (!room) fail("ROOM_NOT_FOUND", "Shared room was not found.");
  const presentedHash = await hashSecret(spectatorSecret);
  if (room.spectatorSecretHash === undefined || !sameHash(room.spectatorSecretHash, presentedHash)) {
    fail("INVALID_CAPABILITY", "This watch link is invalid or turned off.");
  }
  if (room.detailsPrunedAt !== undefined) {
    fail("ROOM_ENDED", "This game ended a while ago and can no longer be watched.");
  }
  return room;
}
