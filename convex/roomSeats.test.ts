// @vitest-environment edge-runtime
/// <reference types="vite/client" />

import presenceTest from "@convex-dev/presence/test";
import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { createDefaultGameState } from "../src/state/seedGame";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob(["./**/*.*s", "!./**/*.*.*"]);
const hostSecret = "host_abcdefghijklmnopqrstuvwxyz0123456789AB";
const inviteSecret = "invite_abcdefghijklmnopqrstuvwxyz0123456789";
const guestSecret = "guest_abcdefghijklmnopqrstuvwxyz0123456789A";
const otherGuestSecret = "guest_zyxwvutsrqponmlkjihgfedcba9876543210Z";
const wrongHostSecret = "host_ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210ab";
const controllerId = "controller_abcdefghijklmnop";
const publicId = "room_abcdefghijklmnop";

type Test = ReturnType<typeof setup>;

function setup() {
  const test = convexTest(schema, modules);
  presenceTest.register(test);
  rateLimiterTest.register(test);
  return test;
}

async function createRoom() {
  const test = setup();
  const snapshot = createDefaultGameState();
  snapshot.players = snapshot.players.map((player, index) => ({
    ...player,
    name: ["Alex", "Maya", "Jon", "Priya"][index] ?? player.name
  }));
  await test.mutation(api.rooms.create, {
    publicId,
    localGameId: snapshot.localGameId,
    snapshot,
    hostSecret,
    inviteSecret,
    controllerId
  });
  const [first, second, third] = snapshot.players.map((player) => player.id);
  return { test, snapshot, players: { first, second, third } };
}

async function joinSeat(test: Test, playerId: string, secret = guestSecret) {
  return await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: secret, playerId });
}

async function joinNamed(test: Test, displayName: string, secret = guestSecret) {
  return await test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: secret, displayName });
}

async function hostView(test: Test) {
  return await test.query(api.rooms.hostView, { publicId, hostSecret, controllerId });
}

async function guestView(test: Test, secret = guestSecret) {
  return await test.query(api.rooms.guestView, { publicId, guestSecret: secret });
}

async function preview(test: Test) {
  const result = await test.query(api.rooms.invitePreview, { publicId, inviteSecret });
  if (result.status === "invalid") throw new Error("invite invalid");
  return result.seats ?? [];
}

async function guestId(test: Test, displayName: string) {
  const guest = (await hostView(test)).guests.find((entry) => entry.displayName === displayName);
  if (!guest) throw new Error(`no guest ${displayName}`);
  return guest.id as Id<"roomGuests">;
}

async function hostAction(test: Test, expectedVersion: number, clientActionId: string, action: unknown) {
  return await test.mutation(api.rooms.applyAction, {
    publicId,
    hostSecret,
    controllerId,
    expectedVersion,
    clientActionId,
    action
  });
}

function holders(seats: { playerId: string; guest: { displayName: string } | null }[]) {
  return Object.fromEntries(seats.map((seat) => [seat.playerId, seat.guest?.displayName ?? null]));
}

describe("seat claims", () => {
  it("joins with a seat in one step and takes the seat's player name", async () => {
    const { test, players } = await createRoom();
    const joined = await joinSeat(test, players.second);
    expect(joined.displayName).toBe("Maya");
    expect(joined.seatPlayerId).toBe(players.second);
    expect(joined.seats.find((seat) => seat.playerId === players.second)).toMatchObject({ claimed: false });

    const guest = await guestView(test);
    expect(guest.seatPlayerId).toBe(players.second);
    const host = await hostView(test);
    expect(host.seats.find((seat) => seat.playerId === players.second)?.guest).toMatchObject({
      displayName: "Maya",
      connected: false
    });
  });

  it("gives a contested seat to the first phone only", async () => {
    const { test, players } = await createRoom();
    const results = await Promise.allSettled([
      joinSeat(test, players.second, guestSecret),
      joinSeat(test, players.second, otherGuestSecret)
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected") as PromiseRejectedResult;
    expect(rejected.reason.data).toMatchObject({ code: "SEAT_TAKEN" });
    // The losing join rolled back entirely: no seatless guest row was left behind.
    expect((await hostView(test)).guests).toHaveLength(1);

    // The same race between two guests already in the room.
    await joinNamed(test, "Casey", otherGuestSecret);
    await expect(
      test.mutation(api.rooms.claimSeat, { publicId, guestSecret: otherGuestSecret, playerId: players.second })
    ).rejects.toThrow(/took that seat/);
    const seats = (await guestView(test, otherGuestSecret)).seats;
    expect(seats.find((seat) => seat.playerId === players.second)).toMatchObject({ claimed: true });
  });

  it("keeps the host's seat out of reach of guests", async () => {
    const { test, players } = await createRoom();
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: players.first });
    expect((await preview(test)).find((seat) => seat.playerId === players.first)).toMatchObject({
      isHost: true
    });
    await expect(joinSeat(test, players.first)).rejects.toThrow(/host's seat/);
    await joinNamed(test, "Casey");
    await expect(
      test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.first })
    ).rejects.toThrow(/host's seat/);
    await expect(
      test.mutation(api.rooms.assignSeat, {
        publicId,
        hostSecret,
        guestId: await guestId(test, "Casey"),
        playerId: players.first
      })
    ).rejects.toThrow(/host's seat/);

    // The host can't take a seat a phone holds, and can clear their own.
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.second });
    await expect(
      test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: players.second })
    ).rejects.toThrow(/Release it first/);
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: null });
    expect((await hostView(test)).hostPlayerId).toBeNull();
  });

  it("moves a guest who claims a second seat", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.third });

    const guest = await guestView(test);
    expect(guest.seatPlayerId).toBe(players.third);
    expect(guest.displayName).toBe("Jon");
    const host = await hostView(test);
    expect(holders(host.seats)).toMatchObject({ [players.second]: null, [players.third]: "Jon" });
    // The old seat is open again.
    await joinSeat(test, players.second, otherGuestSecret);
  });

  it("frees a revoked guest's seat", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    await test.mutation(api.rooms.revokeGuest, {
      publicId,
      hostSecret,
      guestId: await guestId(test, "Maya")
    });
    expect((await preview(test)).find((seat) => seat.playerId === players.second)).toMatchObject({
      claimed: false
    });
    const joined = await joinSeat(test, players.second, otherGuestSecret);
    expect(joined.seatPlayerId).toBe(players.second);
  });

  it("treats a claim on an archived player as no claim", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: players.third });
    await hostAction(test, 0, "action_archive_second_seat", { type: "archive_player", playerId: players.second });
    await hostAction(test, 1, "action_archive_third_seat", { type: "archive_player", playerId: players.third });

    const guest = await guestView(test);
    expect(guest.seatPlayerId).toBeNull();
    expect(guest.seats.map((seat) => seat.playerId)).not.toContain(players.second);
    const host = await hostView(test);
    expect(host.hostPlayerId).toBeNull();
    expect(host.seats.map((seat) => seat.playerId)).not.toContain(players.second);
    // An archived seat can't be claimed.
    await expect(
      test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.second })
    ).rejects.toThrow(/no longer at the table/);
    // The guest can pick another seat.
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.first });
    expect((await guestView(test)).seatPlayerId).toBe(players.first);
  });

  it("lets only the host release, move, or mark seats", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    const maya = await guestId(test, "Maya");

    for (const call of [
      () =>
        test.mutation(api.rooms.releaseSeat, {
          publicId,
          hostSecret: wrongHostSecret,
          guestId: maya,
          playerId: players.second
        }),
      () =>
        test.mutation(api.rooms.assignSeat, {
          publicId,
          hostSecret: wrongHostSecret,
          guestId: maya,
          playerId: players.third
        }),
      () =>
        test.mutation(api.rooms.setHostPlayer, {
          publicId,
          hostSecret: wrongHostSecret,
          playerId: players.first
        }),
      // A guest's own secret is not a host secret.
      () =>
        test.mutation(api.rooms.releaseSeat, {
          publicId,
          hostSecret: guestSecret,
          guestId: maya,
          playerId: players.second
        })
    ]) {
      await expect(call()).rejects.toThrow(/Host capability is invalid/);
    }

    await test.mutation(api.rooms.assignSeat, { publicId, hostSecret, guestId: maya, playerId: players.third });
    expect((await guestView(test)).seatPlayerId).toBe(players.third);
    await test.mutation(api.rooms.releaseSeat, { publicId, hostSecret, guestId: maya, playerId: players.third });
    expect((await guestView(test)).seatPlayerId).toBeNull();
    // A move only goes to an open seat.
    await joinSeat(test, players.second, otherGuestSecret);
    await expect(
      test.mutation(api.rooms.assignSeat, { publicId, hostSecret, guestId: maya, playerId: players.second })
    ).rejects.toThrow(/took that seat/);
  });

  it("releases a claim when the host renames or relinks its player", async () => {
    const { test, snapshot, players } = await createRoom();
    await joinSeat(test, players.second);
    await joinSeat(test, players.third, otherGuestSecret);

    // A typo fix or a different person: either way the phone no longer holds the seat.
    await hostAction(test, 0, "action_rename_second_seat", {
      type: "rename_player",
      playerId: players.second,
      name: "Bob"
    });
    const maya = await guestView(test);
    expect(maya.seatPlayerId).toBeNull();
    expect(maya.seatLost).toBe("changed");
    expect(maya.displayName).toBe("Maya");
    const host = await hostView(test);
    expect(holders(host.seats)).toMatchObject({ [players.second]: null, [players.third]: "Jon" });
    // Renaming back doesn't bring the old claim back.
    await hostAction(test, 1, "action_rename_second_back", {
      type: "rename_player",
      playerId: players.second,
      name: "Maya"
    });
    expect((await guestView(test)).seatPlayerId).toBeNull();
    expect(holders((await hostView(test)).seats)[players.second]).toBeNull();

    // Replacing the lineup renames seats in place: every changed seat is released.
    await hostAction(test, 2, "action_replace_lineup_seat", {
      type: "replace_active_players",
      names: snapshot.players.filter((player) => player.isActive).map((player, index) =>
        index === 2 ? "Bob" : ["Alex", "Maya", "Jon", "Priya"][index] ?? player.name)
    });
    const jon = await guestView(test, otherGuestSecret);
    expect(jon.seatPlayerId).toBeNull();
    expect(jon.seatLost).toBe("changed");

    // Even a stored claim that bypassed the release never counts once the name differs.
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.second });
    await test.run(async (ctx) => {
      const room = await ctx.db
        .query("rooms")
        .withIndex("by_public_id", (index) => index.eq("publicId", publicId))
        .unique();
      if (!room) throw new Error("room missing");
      const state = room.state as typeof snapshot;
      await ctx.db.patch(room._id, {
        state: {
          ...state,
          players: state.players.map((player) =>
            player.id === players.second ? { ...player, name: "Someone else" } : player)
        }
      });
    });
    expect((await guestView(test)).seatPlayerId).toBeNull();
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret: otherGuestSecret, playerId: players.second });
    expect((await guestView(test, otherGuestSecret)).seatPlayerId).toBe(players.second);
  });

  it("never revives a claim when an archived player comes back", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    await hostAction(test, 0, "action_archive_second_seat", { type: "archive_player", playerId: players.second });
    const released = await guestView(test);
    expect(released.seatPlayerId).toBeNull();
    expect(released.seatLost).toBe("changed");
    // The claim itself is gone, so nothing invisible is left behind.
    const claims = async () =>
      await test.run(async (ctx) =>
        (await ctx.db.query("roomGuests").collect()).filter((guest) => guest.playerId !== undefined));
    expect(await claims()).toEqual([]);

    // However the player comes back, the seat is open rather than Maya's again.
    await test.run(async (ctx) => {
      const room = await ctx.db
        .query("rooms")
        .withIndex("by_public_id", (index) => index.eq("publicId", publicId))
        .unique();
      if (!room) throw new Error("room missing");
      const state = room.state as { players: { id: string; isActive: boolean }[] };
      await ctx.db.patch(room._id, {
        state: {
          ...state,
          players: state.players.map((player) =>
            player.id === players.second ? { ...player, isActive: true } : player)
        }
      });
    });
    expect((await guestView(test)).seatPlayerId).toBeNull();
    expect(holders((await hostView(test)).seats)[players.second]).toBeNull();
    await joinSeat(test, players.second, otherGuestSecret);
  });

  it("frees the host's seat when the host's player is archived", async () => {
    const { test, players } = await createRoom();
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: players.third });
    await hostAction(test, 0, "action_archive_third_seat", { type: "archive_player", playerId: players.third });
    const room = await test.run(async (ctx) =>
      await ctx.db
        .query("rooms")
        .withIndex("by_public_id", (index) => index.eq("publicId", publicId))
        .unique());
    expect(room?.hostPlayerId).toBeUndefined();
  });

  it("keeps a released guest from retaking that seat until the host moves them back", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    const maya = await guestId(test, "Maya");
    await test.mutation(api.rooms.releaseSeat, { publicId, hostSecret, guestId: maya, playerId: players.second });

    const guest = await guestView(test);
    expect(guest.seatPlayerId).toBeNull();
    expect(guest.seatLost).toBe("released");
    expect(guest.seats.find((seat) => seat.playerId === players.second)).toMatchObject({
      claimed: false,
      releasedByHost: true
    });
    // The host's seat list says so too, so it doesn't read as an open seat.
    expect((await hostView(test)).seats.find((seat) => seat.playerId === players.second)).toMatchObject({
      guest: null,
      releasedByHost: true
    });
    await expect(
      test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.second })
    ).rejects.toThrow(/Ask the host/);
    // Rejoining through the invitation is no way around it.
    await expect(joinSeat(test, players.second)).rejects.toThrow(/Ask the host/);
    // Other seats are still open to them, and other phones may take the released one.
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.third });
    expect((await guestView(test)).seatLost).toBeNull();

    await test.mutation(api.rooms.assignSeat, { publicId, hostSecret, guestId: maya, playerId: players.second });
    expect((await guestView(test)).seatPlayerId).toBe(players.second);
    expect((await hostView(test)).seats.find((seat) => seat.playerId === players.second)?.releasedByHost).toBeUndefined();
    // The host's move clears that release: the guest may come back to it later.
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.third });
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.second });
    expect((await guestView(test)).seatPlayerId).toBe(players.second);
  });

  it("releases only the seat the host saw, and remembers a host who isn't playing", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    const maya = await guestId(test, "Maya");
    await test.mutation(api.rooms.claimSeat, { publicId, guestSecret, playerId: players.third });
    await expect(
      test.mutation(api.rooms.releaseSeat, { publicId, hostSecret, guestId: maya, playerId: players.second })
    ).rejects.toThrow(/no longer in that seat/);
    expect((await guestView(test)).seatPlayerId).toBe(players.third);

    expect((await hostView(test)).hostNotPlaying).toBe(false);
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: null });
    let host = await hostView(test);
    expect(host.hostNotPlaying).toBe(true);
    expect(host.hostPlayerId).toBeNull();
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: players.first });
    host = await hostView(test);
    expect(host.hostNotPlaying).toBe(false);
    expect(host.hostPlayerId).toBe(players.first);
  });

  it("labels a seated guest by their seat, whatever name a rejoin sends", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    // An old client or friend join sends a typed name for the same guest secret.
    const rejoined = await joinNamed(test, "Mallory");
    expect(rejoined.displayName).toBe("Maya");
    expect(rejoined.seatPlayerId).toBe(players.second);
    expect((await hostView(test)).guests[0]).toMatchObject({ displayName: "Maya" });
  });

  it("never shows other guests' names or ids in the invitation or a guest's seat list", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    const mayaId = await guestId(test, "Maya");
    await joinNamed(test, "Casey", otherGuestSecret);
    await test.mutation(api.rooms.setHostPlayer, { publicId, hostSecret, playerId: players.first });

    const seats = await preview(test);
    expect(seats).toEqual([
      expect.objectContaining({ playerId: players.first, name: "Alex", claimed: false, isHost: true }),
      expect.objectContaining({ playerId: players.second, name: "Maya", claimed: true, isHost: false }),
      ...seats.slice(2)
    ]);
    for (const seat of seats) expect(Object.keys(seat).sort()).toEqual(["claimed", "isHost", "name", "playerId"]);
    const serialized = JSON.stringify(seats) + JSON.stringify((await guestView(test, otherGuestSecret)).seats);
    expect(serialized).not.toContain(String(mayaId));
    expect(serialized).not.toContain("Casey");

    // A guest sees their own seat as theirs, not as claimed.
    const own = (await guestView(test)).seats.find((seat) => seat.playerId === players.second);
    expect(own).toMatchObject({ claimed: false });
  });

  it("lets the host reopen a released seat so a phone can claim it again", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    const maya = await guestId(test, "Maya");
    await test.mutation(api.rooms.releaseSeat, { publicId, hostSecret, guestId: maya, playerId: players.second });
    // Also seed a legacy per-phone block to verify reopen clears it too.
    await test.run(async (ctx) => {
      await ctx.db.patch(maya, { hostReleasedPlayerIds: [players.second] });
    });

    expect((await preview(test)).find((seat) => seat.playerId === players.second)?.releasedByHost).toBe(true);
    await expect(joinSeat(test, players.second, otherGuestSecret)).rejects.toThrow(/Ask the host/);

    // Reopen rejects wrong host secret, duplicate controller, and unknown seats.
    await expect(
      test.mutation(api.rooms.reopenSeat, {
        publicId,
        hostSecret: wrongHostSecret,
        playerId: players.second
      })
    ).rejects.toThrow();
    await expect(
      test.mutation(api.rooms.reopenSeat, {
        publicId,
        hostSecret,
        controllerId: "other_tab",
        playerId: players.second
      })
    ).rejects.toThrow();
    await expect(
      test.mutation(api.rooms.reopenSeat, { publicId, hostSecret, playerId: "player_missing" })
    ).rejects.toThrow(/no longer at the table/);

    await test.mutation(api.rooms.reopenSeat, { publicId, hostSecret, controllerId, playerId: players.second });
    expect((await hostView(test)).seats.find((seat) => seat.playerId === players.second)?.releasedByHost).toBeUndefined();
    expect((await preview(test)).find((seat) => seat.playerId === players.second)?.releasedByHost).toBeUndefined();
    expect((await guestView(test)).seats.find((seat) => seat.playerId === players.second)?.releasedByHost).toBeUndefined();

    // A fresh phone can now rejoin and claim the reopened seat on its own.
    const rejoined = await joinSeat(test, players.second, otherGuestSecret);
    expect(rejoined.seatPlayerId).toBe(players.second);
    expect((await hostView(test)).seats.find((seat) => seat.playerId === players.second)?.guest?.displayName).toBe("Maya");

    // Reopen rejects ended rooms.
    await test.mutation(api.rooms.end, {
      publicId,
      hostSecret,
      controllerId,
      expectedVersion: 0,
      clientActionId: "action_end_reopen_test"
    });
    await expect(
      test.mutation(api.rooms.reopenSeat, { publicId, hostSecret, controllerId, playerId: players.third })
    ).rejects.toThrow(/no longer active/);
  });

  it("lets the host assign an unseated phone directly into a released seat", async () => {
    const { test, players } = await createRoom();
    await joinSeat(test, players.second);
    const maya = await guestId(test, "Maya");
    await test.mutation(api.rooms.releaseSeat, { publicId, hostSecret, guestId: maya, playerId: players.second });
    await test.mutation(api.rooms.revokeGuest, { publicId, hostSecret, guestId: maya });

    // A returning player joins with their name (unseated) and the host assigns them to the released seat.
    await joinNamed(test, "Maya", otherGuestSecret);
    const returningGuest = (await hostView(test)).guests.find((guest) => !guest.revoked);
    expect(returningGuest).toBeDefined();
    await test.mutation(api.rooms.assignSeat, {
      publicId,
      hostSecret,
      guestId: returningGuest!.id,
      playerId: players.second
    });
    expect((await guestView(test, otherGuestSecret)).seatPlayerId).toBe(players.second);
    expect((await hostView(test)).seats.find((seat) => seat.playerId === players.second)).toMatchObject({
      guest: { id: returningGuest!.id, displayName: "Maya" }
    });
    expect((await hostView(test)).seats.find((seat) => seat.playerId === players.second)?.releasedByHost).toBeUndefined();
  });

  it("still lets old clients join with just a name", async () => {
    const { test } = await createRoom();
    const joined = await joinNamed(test, "Casey");
    expect(joined.displayName).toBe("Casey");
    expect(joined.seatPlayerId).toBeNull();
    await expect(
      test.mutation(api.rooms.join, { publicId, inviteSecret, guestSecret: otherGuestSecret })
    ).rejects.toThrow(/Display name/);
  });
});
