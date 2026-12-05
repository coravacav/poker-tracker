// Host controls (joining, links, guests, seats) check the host capability and,
// when the caller names its tab, that the tab controls the room.
import type { MutationCtx } from "../_generated/server";
import { requireHostAuth } from "./roomAccess";
import { fail } from "./roomErrors";

/**
 * The room, once the host capability checks out. With a `controllerId` on an
 * active room, the call must also come from the tab that controls this host
 * device (the primary host's tab, or a paired host device's own tab), so a
 * stale tab can't change guests, seats, or links behind the active one.
 * Callers that don't send one (older clients) keep the capability-only check.
 */
export async function requireHostControl(
  ctx: MutationCtx,
  args: { publicId: string; hostSecret: string; controllerId?: string }
) {
  const { room, hostDevice } = await requireHostAuth(ctx, args.publicId, args.hostSecret);
  if (args.controllerId !== undefined && room.status === "active") {
    const activeControllerId = hostDevice ? hostDevice.controllerId : room.hostControllerId;
    if (activeControllerId !== args.controllerId) {
      fail("DUPLICATE_CONTROLLER", "Another tab controls this hosted room.");
    }
  }
  return room;
}
