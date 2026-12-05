// @vitest-environment edge-runtime
/// <reference types="vite/client" />

import presenceTest from "@convex-dev/presence/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultGameState } from "../src/state/seedGame";
import { api, internal } from "./_generated/api";
import { HOST_DEVICE_LINK_TTL_MS } from "./lib/roomHosting";
import { ENDED_DETAIL_RETENTION_MS } from "./lib/roomLifecycle";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.*s", "!./**/*.*.*"]);
const primaryHostSecret = "host_primary_abcdefghijklmnopqrstuvwxyz01234";
const phoneHostSecret = "host_phone_zyxwvutsrqponmlkjihgfedcba9876543";
const inviteSecret = "invite_abcdefghijklmnopqrstuvwxyz0123456789";
const rotatedInviteSecret = "invite_rotated_zyxwvutsrqponmlkjihgfedcba98";
const watchSecret = "watch_abcdefghijklmnopqrstuvwxyz0123456789AB";
const guestSecret = "guest_maya_abcdefghijklmnopqrstuvwxyz012345";
const linkSecret = "hostlink_abcdefghijklmnopqrstuvwxyz0123456";
const laptopController = "controller_laptop_001";
const phoneController = "controller_phone_001";
const phoneSecondTabController = "controller_phone_002";
const publicId = "room_dualhost_123456";

function setup() {
  const test = convexTest(schema, modules);
  presenceTest.register(test);
  rateLimiterTest.register(test);
  return test;
}

afterEach(() => {
  vi.useRealTimers();
});

async function createRoom() {
  const test = setup();
  const snapshot = createDefaultGameState();
  await test.mutation(api.rooms.create, {
    publicId,
    localGameId: snapshot.localGameId,
    snapshot,
    hostSecret: primaryHostSecret,
    inviteSecret,
    controllerId: laptopController,
    peerConfirm: true
  });
  return { test, snapshot };
}

describe("dual-client hosting and synced QR secrets", () => {
  it("pairs a phone as a second host device and lets laptop and phone edit simultaneously", async () => {
    const { test, snapshot } = await createRoom();
    const firstPlayerId = snapshot.players[0]!.id;

    // Primary host turns on the watch link before pairing.
    await test.mutation(api.rooms.rotateSpectatorLink, {
      publicId,
      hostSecret: primaryHostSecret,
      spectatorSecret: watchSecret
    });

    await test.mutation(api.rooms.createHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret,
      linkSecret
    });

    const joined = await test.mutation(api.rooms.joinHostDevice, {
      publicId,
      linkSecret,
      hostSecret: phoneHostSecret,
      controllerId: phoneController,
      label: "Phone"
    });

    expect(joined.localGameId).toBe(snapshot.localGameId);
    expect(joined.inviteSecret).toBe(inviteSecret);
    expect(joined.spectatorSecret).toBe(watchSecret);

    // Both laptop and phone are active controllers at the exact same time.
    const laptopView = await test.query(api.rooms.hostView, {
      publicId,
      hostSecret: primaryHostSecret,
      controllerId: laptopController
    });
    const phoneView = await test.query(api.rooms.hostView, {
      publicId,
      hostSecret: phoneHostSecret,
      controllerId: phoneController
    });
    expect(laptopView.controllerStatus).toBe("active");
    expect(laptopView.currentHostDeviceId).toBeNull();
    expect(laptopView.hostDevices).toHaveLength(1);
    expect(laptopView.hostDevices[0]).toMatchObject({ id: joined.hostDeviceId, label: "Phone" });

    expect(phoneView.controllerStatus).toBe("active");
    expect(phoneView.currentHostDeviceId).toBe(joined.hostDeviceId);
    expect(phoneView.inviteSecret).toBe(inviteSecret);
    expect(phoneView.spectatorSecret).toBe(watchSecret);

    // Phone applies a host action directly (as if laptop was closed).
    const afterPhoneEdit = await test.mutation(api.rooms.applyAction, {
      publicId,
      hostSecret: phoneHostSecret,
      controllerId: phoneController,
      expectedVersion: phoneView.version,
      clientActionId: "action_from_phone_001",
      action: {
        type: "add_transaction",
        transaction: {
          id: "tx_phone_1",
          type: "bank_buy_in",
          createdAt: new Date().toISOString(),
          amountCents: 2000,
          toPlayerId: firstPlayerId
        }
      }
    });
    expect(afterPhoneEdit.version).toBe(1);

    // Laptop edits right afterwards without calling claimHost.
    const afterLaptopEdit = await test.mutation(api.rooms.applyAction, {
      publicId,
      hostSecret: primaryHostSecret,
      controllerId: laptopController,
      expectedVersion: afterPhoneEdit.version,
      clientActionId: "action_from_laptop_001",
      action: {
        type: "add_transaction",
        transaction: {
          id: "tx_laptop_1",
          type: "bank_buy_in",
          createdAt: new Date().toISOString(),
          amountCents: 2000,
          toPlayerId: firstPlayerId
        }
      }
    });
    expect(afterLaptopEdit.version).toBe(2);

    // Phone can also end the room directly.
    const ended = await test.mutation(api.rooms.end, {
      publicId,
      hostSecret: phoneHostSecret,
      controllerId: phoneController,
      expectedVersion: afterLaptopEdit.version,
      clientActionId: "end_from_phone_001"
    });
    expect(ended.status).toBe("ended");
  });

  it("keeps duplicate-tab protection isolated per host device", async () => {
    const { test } = await createRoom();
    await test.mutation(api.rooms.createHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret,
      linkSecret
    });
    await test.mutation(api.rooms.joinHostDevice, {
      publicId,
      linkSecret,
      hostSecret: phoneHostSecret,
      controllerId: phoneController,
      label: "Phone"
    });

    // A second tab on the phone sees duplicate status, while the laptop stays active.
    const secondTabView = await test.query(api.rooms.hostView, {
      publicId,
      hostSecret: phoneHostSecret,
      controllerId: phoneSecondTabController
    });
    expect(secondTabView.controllerStatus).toBe("duplicate");

    // Claiming host on the phone's second tab updates only the phone, not the laptop.
    await test.mutation(api.rooms.claimHost, {
      publicId,
      hostSecret: phoneHostSecret,
      controllerId: phoneSecondTabController
    });
    expect(
      (await test.query(api.rooms.hostView, {
        publicId,
        hostSecret: phoneHostSecret,
        controllerId: phoneSecondTabController
      })).controllerStatus
    ).toBe("active");
    expect(
      (await test.query(api.rooms.hostView, {
        publicId,
        hostSecret: phoneHostSecret,
        controllerId: phoneController
      })).controllerStatus
    ).toBe("duplicate");
    expect(
      (await test.query(api.rooms.hostView, {
        publicId,
        hostSecret: primaryHostSecret,
        controllerId: laptopController
      })).controllerStatus
    ).toBe("active");
  });

  it("enforces one-time use, expiry, cancellation, and revocation of paired host devices", async () => {
    const { test } = await createRoom();

    await test.mutation(api.rooms.createHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret,
      linkSecret
    });
    const joined = await test.mutation(api.rooms.joinHostDevice, {
      publicId,
      linkSecret,
      hostSecret: phoneHostSecret,
      controllerId: phoneController,
      label: "Phone"
    });

    // Link cannot be reused.
    await expect(
      test.mutation(api.rooms.joinHostDevice, {
        publicId,
        linkSecret,
        hostSecret: "host_second_zyxwvutsrqponmlkjihgfedcba987654",
        controllerId: "controller_other_001"
      })
    ).rejects.toThrow(/already used or replaced/);

    // Cancelled link stops working.
    const cancelledSecret = "hostlink_cancelled_abcdefghijklmnopqrstuvw";
    await test.mutation(api.rooms.createHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret,
      linkSecret: cancelledSecret
    });
    await test.mutation(api.rooms.cancelHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret
    });
    await expect(
      test.mutation(api.rooms.joinHostDevice, {
        publicId,
        linkSecret: cancelledSecret,
        hostSecret: "host_second_zyxwvutsrqponmlkjihgfedcba987654",
        controllerId: "controller_other_001"
      })
    ).rejects.toThrow(/already used or replaced/);

    // Expired link fails.
    vi.useFakeTimers();
    const expiringSecret = "hostlink_expiring_abcdefghijklmnopqrstuvwxyz";
    await test.mutation(api.rooms.createHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret,
      linkSecret: expiringSecret
    });
    vi.setSystemTime(Date.now() + HOST_DEVICE_LINK_TTL_MS + 1);
    await expect(
      test.mutation(api.rooms.joinHostDevice, {
        publicId,
        linkSecret: expiringSecret,
        hostSecret: "host_second_zyxwvutsrqponmlkjihgfedcba987654",
        controllerId: "controller_other_001"
      })
    ).rejects.toThrow(/expired/);
    vi.useRealTimers();

    // Revoking the paired phone immediately blocks it while keeping the primary host working.
    await test.mutation(api.rooms.revokeHostDevice, {
      publicId,
      hostSecret: primaryHostSecret,
      hostDeviceId: joined.hostDeviceId
    });
    await expect(
      test.query(api.rooms.hostView, {
        publicId,
        hostSecret: phoneHostSecret,
        controllerId: phoneController
      })
    ).rejects.toThrow(/Host capability is invalid/);

    const laptopAfterRevoke = await test.query(api.rooms.hostView, {
      publicId,
      hostSecret: primaryHostSecret,
      controllerId: laptopController
    });
    expect(laptopAfterRevoke.hostDevices).toEqual([]);
  });

  it("syncs invite and watch QR secrets to guests and dual-host devices and hides them when closed or pruned", async () => {
    const { test, snapshot } = await createRoom();
    await test.mutation(api.rooms.join, {
      publicId,
      inviteSecret,
      guestSecret,
      playerId: snapshot.players[0]!.id
    });

    // Guest sees active inviteSecret while joining is open, and null watch secret while watch link is off.
    const guestInitial = await test.query(api.rooms.guestView, { publicId, guestSecret });
    expect(guestInitial.inviteSecret).toBe(inviteSecret);
    expect(guestInitial.spectatorSecret).toBeNull();

    // Turning on watch link & rotating invite updates guestView immediately.
    await test.mutation(api.rooms.rotateSpectatorLink, {
      publicId,
      hostSecret: primaryHostSecret,
      spectatorSecret: watchSecret
    });
    await test.mutation(api.rooms.rotateInvite, {
      publicId,
      hostSecret: primaryHostSecret,
      inviteSecret: rotatedInviteSecret
    });
    const guestAfterUpdates = await test.query(api.rooms.guestView, { publicId, guestSecret });
    expect(guestAfterUpdates.inviteSecret).toBe(rotatedInviteSecret);
    expect(guestAfterUpdates.spectatorSecret).toBe(watchSecret);

    // Closing joining hides inviteSecret from guests while keeping watch link visible.
    await test.mutation(api.rooms.setJoiningOpen, {
      publicId,
      hostSecret: primaryHostSecret,
      open: false
    });
    const guestClosed = await test.query(api.rooms.guestView, { publicId, guestSecret });
    expect(guestClosed.inviteSecret).toBeNull();
    expect(guestClosed.spectatorSecret).toBe(watchSecret);

    // Lifecycle cleanup clears spectatorSecret and revoked host devices after 30 days.
    vi.useFakeTimers();
    await test.mutation(api.rooms.createHostDeviceLink, {
      publicId,
      hostSecret: primaryHostSecret,
      linkSecret
    });
    const paired = await test.mutation(api.rooms.joinHostDevice, {
      publicId,
      linkSecret,
      hostSecret: phoneHostSecret,
      controllerId: phoneController
    });
    await test.mutation(api.rooms.revokeHostDevice, {
      publicId,
      hostSecret: primaryHostSecret,
      hostDeviceId: paired.hostDeviceId
    });
    const hostState = await test.query(api.rooms.hostView, {
      publicId,
      hostSecret: primaryHostSecret,
      controllerId: laptopController
    });
    await test.mutation(api.rooms.end, {
      publicId,
      hostSecret: primaryHostSecret,
      controllerId: laptopController,
      expectedVersion: hostState.version,
      clientActionId: "end_for_prune_001"
    });
    vi.setSystemTime(Date.now() + ENDED_DETAIL_RETENTION_MS + 1000);
    await test.mutation(internal.rooms.runRoomLifecycle, {});

    const guestAfterPrune = await test.query(api.rooms.guestView, { publicId, guestSecret });
    expect(guestAfterPrune.inviteSecret).toBeNull();
    expect(guestAfterPrune.spectatorSecret).toBeNull();
  });
});
