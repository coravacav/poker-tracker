import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import type { Id } from "../../convex/_generated/dataModel";
import { App } from "../App";
import { createHostDeviceUrl, parseInviteRoute } from "../session/capabilities";
import { saveGuestSession, saveHostRecovery } from "../session/sessionPersistence";
import type { GuestRoomProjection, HostRoomProjection, RoomTransport, SpectatorRoomProjection } from "../session/types";
import { loadArchivedGames } from "../state/gameArchive";
import { STORAGE_KEY } from "../state/persistence";
import { createDefaultGameState } from "../state/seedGame";

function baseTransport(overrides: Partial<RoomTransport> = {}): RoomTransport {
  return {
    configured: true,
    connectionState: () => true,
    subscribeToConnection: (listener) => {
      listener(true);
      return () => undefined;
    },
    createRoom: vi.fn(async () => {
      throw new Error("unexpected createRoom");
    }),
    getInvitePreview: vi.fn(async () => ({ status: "invalid" as const })),
    joinRoom: vi.fn(async () => {
      throw new Error("unexpected joinRoom");
    }),
    subscribeHost: vi.fn(() => () => undefined),
    subscribeGuest: vi.fn(() => () => undefined),
    heartbeat: vi.fn(async () => undefined),
    submitGuestTransaction: vi.fn(async () => "req_1"),
    decideGuestTransaction: vi.fn(async () => undefined),
    setJoiningOpen: vi.fn(async () => undefined),
    rotateInvite: vi.fn(async () => undefined),
    revokeGuest: vi.fn(async () => undefined),
    getRoomHistory: vi.fn(async () => []),
    applyAction: vi.fn(async () => {
      throw new Error("unexpected applyAction");
    }),
    acknowledgeHostNotifications: vi.fn(async () => undefined),
    acknowledgeGuestNotifications: vi.fn(async () => undefined),
    claimHost: vi.fn(async () => undefined),
    endRoom: vi.fn(async () => {
      throw new Error("unexpected endRoom");
    }),
    ...overrides
  };
}

describe("dual-client hosting and mobile QR sharing", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("round-trips the host device pairing URL route", () => {
    const url = createHostDeviceUrl("room_abc1234567890", "link_secret_1234567890", {
      origin: "https://poker.example",
      pathname: "/"
    });
    expect(url).toBe("https://poker.example/#/host/room_abc1234567890/link_secret_1234567890");
    expect(parseInviteRoute("#/host/room_abc1234567890/link_secret_1234567890")).toEqual({
      kind: "host_device",
      publicId: "room_abc1234567890",
      linkSecret: "link_secret_1234567890"
    });
  });

  it("lets a host pair another host device via QR and expand any QR code fullscreen", async () => {
    const local = createDefaultGameState();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
    saveHostRecovery({
      schemaVersion: 1,
      publicId: "room_public_123456",
      localGameId: local.localGameId,
      hostSecret: "host_abcdefghijklmnopqrstuvwxyz0123456789",
      inviteSecret: "invite_abcdefghijklmnopqrstuvwxyz0123456789",
      inviteUrl: "https://example.test/#/join/room_public_123456/invite_abcdefghijklmnopqrstuvwxyz0123456789",
      roomName: "Friday Night",
      lastKnownVersion: 0
    });

    let emitHost: ((room: HostRoomProjection) => void) | null = null;
    const createHostDeviceLink = vi.fn(async () => ({ expiresAt: Date.now() + 600_000 }));
    const cancelHostDeviceLink = vi.fn(async () => undefined);
    const transport = baseTransport({
      createHostDeviceLink,
      cancelHostDeviceLink,
      subscribeHost: (_args, onUpdate) => {
        emitHost = onUpdate;
        return () => undefined;
      }
    });

    render(<App roomTransport={transport} />);
    act(() => {
      emitHost?.({
        publicId: "room_public_123456",
        status: "active",
        name: "Friday Night",
        state: local,
        version: 0,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [],
        currentHostDeviceId: null
      });
    });

    // Click the inline Player invite QR code to enlarge it fullscreen.
    const inviteQrButton = await screen.findByRole("button", { name: "Guest invitation QR code" });
    fireEvent.click(inviteQrButton);
    const fullscreenDialog = await screen.findByRole("dialog", { name: "Player invite fullscreen QR code" });
    expect(fullscreenDialog).toBeInTheDocument();
    fireEvent.click(within(fullscreenDialog).getByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Player invite fullscreen QR code" })).not.toBeInTheDocument()
    );

    // Switch to Host tab and generate a one-time host device pairing QR.
    fireEvent.click(screen.getByRole("button", { name: "Host" }));
    fireEvent.click(screen.getByRole("button", { name: /Pair another host device/ }));

    await waitFor(() => expect(createHostDeviceLink).toHaveBeenCalledTimes(1));
    const hostQr = await screen.findByRole("button", { name: "Host device pairing QR code" });
    expect(hostQr).toBeInTheDocument();

    // Expand the host pairing QR fullscreen too.
    fireEvent.click(hostQr);
    expect(await screen.findByRole("dialog", { name: "Pair host device fullscreen QR code" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Pair host device fullscreen QR code" })).not.toBeInTheDocument()
    );

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(cancelHostDeviceLink).toHaveBeenCalledTimes(1);
  });

  it("pairs a phone as a dual-host, archives its prior local game, syncs QR links, and disconnects cleanly", async () => {
    // Phone already has an unrelated local game with a transaction.
    const priorLocal = createDefaultGameState();
    priorLocal.settings.gameName = "Old Phone Game";
    priorLocal.transactions.push({
      id: "tx_old_1",
      type: "bank_buy_in",
      createdAt: "2026-01-01T00:00:00.000Z",
      amountCents: 2000,
      toPlayerId: priorLocal.players[0]!.id
    });
    localStorage.setItem(STORAGE_KEY, JSON.stringify(priorLocal));

    const laptopGame = createDefaultGameState();
    laptopGame.settings.gameName = "Laptop Main Game";
    const hostDeviceId = "hostdev_1" as Id<"roomHostDevices">;
    const inviteSecret = "invite_synced_abcdefghijklmnopqrstuvwxyz01";
    const watchSecret = "watch_synced_abcdefghijklmnopqrstuvwxyz012";

    window.history.replaceState(null, "", "#/host/room_dual_123456/hostlink_secret_12345678901234567890");

    let emitHost: ((room: HostRoomProjection) => void) | null = null;
    const joinHostDevice = vi.fn(async () => ({
      publicId: "room_dual_123456",
      localGameId: laptopGame.localGameId,
      status: "active" as const,
      name: "Laptop Main Game",
      state: laptopGame,
      version: 3,
      endedAt: null,
      hostDeviceId,
      inviteSecret,
      spectatorSecret: watchSecret
    }));
    const revokeHostDevice = vi.fn(async () => undefined);
    const transport = baseTransport({
      joinHostDevice,
      revokeHostDevice,
      subscribeHost: (_args, onUpdate) => {
        emitHost = onUpdate;
        return () => undefined;
      }
    });

    render(<App roomTransport={transport} />);

    await waitFor(() => expect(joinHostDevice).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Guest invitation QR code" })).toBeInTheDocument());

    // Phone's prior local game was archived safely into Player History.
    const archived = await loadArchivedGames();
    expect(archived.some((game) => game.state.localGameId === priorLocal.localGameId)).toBe(true);

    // Emit hostView with synced invite & watch secrets.
    act(() => {
      emitHost?.({
        publicId: "room_dual_123456",
        status: "active",
        name: "Laptop Main Game",
        state: laptopGame,
        version: 3,
        endedAt: null,
        guestCount: 1,
        joiningOpen: true,
        inviteSecret,
        watchLinkOn: true,
        spectatorSecret: watchSecret,
        watcherCount: 2,
        hostDevices: [{ id: hostDeviceId, label: "Phone", pairedAt: Date.now() }],
        currentHostDeviceId: hostDeviceId,
        controllerStatus: "active"
      });
    });

    // Paired host phone immediately has BOTH Player invite QR and Watch link QR without rotating.
    expect((screen.getByRole("textbox", { name: "Invite link" }) as HTMLInputElement).value).toContain(inviteSecret);
    fireEvent.click(screen.getByRole("button", { name: "Watchers" }));
    expect(await screen.findByRole("button", { name: "Watch link QR code" })).toBeInTheDocument();
    expect((screen.getByRole("textbox", { name: "Watch link" }) as HTMLInputElement).value).toContain(watchSecret);

    // Disconnecting this host device revokes only itself without ending the room.
    fireEvent.click(screen.getByRole("button", { name: /Disconnect device/ }));
    await waitFor(() => expect(revokeHostDevice).toHaveBeenCalledTimes(1));
    expect(transport.endRoom).not.toHaveBeenCalled();
    expect(await screen.findByText(/Disconnected this host device/)).toBeInTheDocument();
  });

  it("keeps hosting when a paired phone scans its used pairing link again", async () => {
    const local = createDefaultGameState();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
    saveHostRecovery({
      schemaVersion: 1,
      publicId: "room_public_123456",
      localGameId: local.localGameId,
      hostSecret: "device_abcdefghijklmnopqrstuvwxyz0123456789",
      roomName: "Poker Night",
      lastKnownVersion: 0,
      hostDeviceId: "device_1" as Id<"roomHostDevices">
    });
    const subscribeHost = vi.fn((..._args: Parameters<RoomTransport["subscribeHost"]>) => () => undefined);
    window.history.replaceState(null, "", "/#/host/room_public_123456/link_abcdefghijklmnopqrstuvwxyz0123456789");
    render(<App roomTransport={baseTransport({
      subscribeHost,
      joinHostDevice: vi.fn(async () => {
        throw new ConvexError({ code: "INVALID_CAPABILITY", message: "This host link was already used or replaced." });
      })
    })} />);
    await waitFor(() => expect(subscribeHost).toHaveBeenCalled());
    expect(subscribeHost.mock.calls[0]![0]).toMatchObject({ hostSecret: "device_abcdefghijklmnopqrstuvwxyz0123456789" });
    expect(screen.queryByText("Host link unavailable")).not.toBeInTheDocument();
    expect(window.location.hash).toBe("");
  });

  it("exits cleanly when a paired host device is revoked by the primary host", async () => {
    const local = createDefaultGameState();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(local));
    saveHostRecovery({
      schemaVersion: 1,
      publicId: "room_revoked_123456",
      localGameId: local.localGameId,
      hostSecret: "host_phone_abcdefghijklmnopqrstuvwxyz012345",
      roomName: "Friday Night",
      lastKnownVersion: 0,
      hostDeviceId: "hostdev_99" as Id<"roomHostDevices">
    });

    let emitError: ((error: Error) => void) | null = null;
    const transport = baseTransport({
      subscribeHost: (_args, _onUpdate, onError) => {
        emitError = onError;
        return () => undefined;
      }
    });

    render(<App roomTransport={transport} />);
    act(() => {
      emitError?.(new ConvexError({ code: "INVALID_CAPABILITY", message: "Host capability is invalid." }));
    });

    expect(await screen.findByText(/Host access on this device was removed/)).toBeInTheDocument();
    expect(localStorage.getItem("poker-tracker:v1:hosted-room")).toBeNull();
  });

  it("lets guests share both Player invite QR and Watch link QR from their phones with fullscreen view", async () => {
    const roomState = createDefaultGameState();
    roomState.settings.gameName = "Saturday Cash";
    const inviteSecret = "invite_guest_share_abcdefghijklmnopqrstuv";
    const watchSecret = "watch_guest_share_abcdefghijklmnopqrstuvw";
    saveGuestSession({
      schemaVersion: 1,
      publicId: "room_guest_share_123",
      guestSecret: "guest_secret_abcdefghijklmnopqrstuvwxyz01",
      presenceSessionId: "presence_1234567890",
      displayName: roomState.players[0]!.name
    });
    window.history.replaceState(null, "", "#/room/room_guest_share_123");

    let emitGuest: ((room: GuestRoomProjection) => void) | null = null;
    const transport = baseTransport({
      subscribeGuest: (_args, onUpdate) => {
        emitGuest = onUpdate;
        return () => undefined;
      }
    });

    render(<App roomTransport={transport} />);
    act(() => {
      emitGuest?.({
        publicId: "room_guest_share_123",
        status: "active",
        name: "Saturday Cash",
        state: roomState,
        version: 1,
        endedAt: null,
        displayName: roomState.players[0]!.name,
        seatPlayerId: roomState.players[0]!.id,
        inviteSecret,
        spectatorSecret: watchSecret
      });
    });

    // Guest taps Share QR in the top bar.
    fireEvent.click(await screen.findByRole("button", { name: /Share QR/ }));
    const dialog = await screen.findByRole("dialog", { name: "Share room QR code" });
    expect((within(dialog).getByRole("textbox", { name: "Invite link" }) as HTMLInputElement).value).toContain(
      inviteSecret
    );

    // Switch to Watchers tab in guest QR modal and tap fullscreen.
    fireEvent.click(within(dialog).getByRole("button", { name: "Watchers" }));
    expect((within(dialog).getByRole("textbox", { name: "Watch link" }) as HTMLInputElement).value).toContain(
      watchSecret
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Watch link QR code" }));
    expect(await screen.findByRole("dialog", { name: "Watch link fullscreen QR code" })).toBeInTheDocument();
  });

  it("lets watchers share the Watch link QR code from SpectatorScreen", async () => {
    const roomState = createDefaultGameState();
    roomState.settings.gameName = "Sunday Tournament";
    const watchSecret = "watch_spectator_share_abcdefghijklmnopqrs";
    window.history.replaceState(null, "", `#/watch/room_watch_share_123/${watchSecret}`);

    let emitSpectator: ((room: SpectatorRoomProjection) => void) | null = null;
    const transport = baseTransport({
      subscribeSpectator: (_args, onUpdate) => {
        emitSpectator = onUpdate;
        return () => undefined;
      },
      spectatorHeartbeat: vi.fn(async () => undefined)
    });

    render(<App roomTransport={transport} />);
    act(() => {
      emitSpectator?.({
        publicId: "room_watch_share_123",
        status: "active",
        name: "Sunday Tournament",
        state: roomState,
        version: 1,
        endedAt: null,
        events: []
      });
    });

    fireEvent.click(await screen.findByRole("button", { name: /Share QR/ }));
    const dialog = await screen.findByRole("dialog", { name: "Share room QR code" });
    expect((within(dialog).getByRole("textbox", { name: "Watch link" }) as HTMLInputElement).value).toContain(
      watchSecret
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Watch link QR code" }));
    expect(await screen.findByRole("dialog", { name: "Watch link fullscreen QR code" })).toBeInTheDocument();
  });
});
