import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { App } from "../App";
import { saveHostRecovery } from "../session/sessionPersistence";
import type { HostRoomProjection, RoomTransport } from "../session/types";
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

function setupPrimaryHostRoom(state = createDefaultGameState()) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  saveHostRecovery({
    schemaVersion: 1,
    publicId: "room_cinema_123456",
    localGameId: state.localGameId,
    hostSecret: "host_abcdefghijklmnopqrstuvwxyz0123456789",
    inviteSecret: "invite_abcdefghijklmnopqrstuvwxyz0123456789",
    inviteUrl:
      "https://example.test/#/join/room_cinema_123456/invite_abcdefghijklmnopqrstuvwxyz0123456789",
    roomName: state.settings.gameName,
    lastKnownVersion: 0
  });

  let emitHost: ((room: HostRoomProjection) => void) | null = null;
  const transport = baseTransport({
    subscribeHost: (_args, onUpdate) => {
      emitHost = onUpdate;
      return () => undefined;
    }
  });

  return { transport, getEmitHost: () => emitHost };
}

describe("cinematic table display when host PC is controlled by phone", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("auto-enters zoomed cinematic mode and removes editing controls when a host phone pairs, and restores controls on exit or disconnect", async () => {
    const state = createDefaultGameState();
    state.settings.gameName = "Friday Night Cinema";
    state.transactions.push({
      id: "tx_buy_1",
      type: "bank_buy_in",
      createdAt: "2026-05-10T20:00:00.000Z",
      amountCents: 2000,
      toPlayerId: state.players[0]!.id
    });
    const { transport, getEmitHost } = setupPrimaryHostRoom(state);

    render(<App roomTransport={transport} />);

    // Initially no phone is paired: Share dialog is open and normal host UI is behind it.
    act(() => {
      getEmitHost()?.({
        publicId: "room_cinema_123456",
        status: "active",
        name: "Friday Night Cinema",
        state,
        version: 1,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [],
        currentHostDeviceId: null
      });
    });

    expect(await screen.findByRole("dialog", { name: "Share game" })).toBeInTheDocument();
    expect(screen.queryByTestId("cinematic-table-view")).not.toBeInTheDocument();

    // Host pairs their phone: Share dialog dismisses automatically and cinematic mode takes over.
    const phoneId = "hostdev_phone_1" as Id<"roomHostDevices">;
    act(() => {
      getEmitHost()?.({
        publicId: "room_cinema_123456",
        status: "active",
        name: "Friday Night Cinema",
        state,
        version: 2,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [{ id: phoneId, label: "Phone", pairedAt: Date.now() }],
        currentHostDeviceId: null,
        activity: {
          events: [
            {
              id: "ev_1",
              version: 2,
              actionType: "add_transaction",
              kind: "transaction",
              summary: `${state.players[0]!.name} bought in $20.00`,
              transactionIds: ["tx_buy_1"],
              playerIds: [state.players[0]!.id],
              actorLabel: "Host",
              createdAt: Date.now(),
              notify: true
            }
          ],
          notifications: [],
          unreadNotificationCount: 0
        }
      });
    });

    const cinemaView = await screen.findByTestId("cinematic-table-view");
    expect(cinemaView).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Share game" })).not.toBeInTheDocument();

    // Broadcast status, felt centerpiece, live event ticker, and chip values are visible.
    expect(screen.getByText("Controlled by Phone")).toBeInTheDocument();
    expect(screen.getByText("In play")).toBeInTheDocument();
    expect(screen.getByText("$20.00")).toBeInTheDocument();
    expect(screen.getByText(`${state.players[0]!.name} bought in $20.00`)).toBeInTheDocument();

    // Editing controls, mode tabs, play rail, table toolbar, and per-seat actions are removed.
    expect(screen.queryByRole("navigation", { name: "Poker tracker modes" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Table Layout" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add transaction" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Transaction Audit" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: new RegExp(`Rename player ${state.players[0]!.name}`) })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: new RegExp(`Record .* for ${state.players[0]!.name}`) })
    ).not.toBeInTheDocument();

    // Zoom controls adjust zoom cleanly and reset to Fit.
    const tableEl = screen.getByRole("group", { name: "Poker seating" });
    const initialScale = Number.parseFloat(tableEl.style.getPropertyValue("--cinema-scale"));
    expect(initialScale).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Zoom in table" }));
    expect(screen.getByRole("button", { name: "Reset table zoom" })).toHaveTextContent("110%");
    const zoomedScale = Number.parseFloat(tableEl.style.getPropertyValue("--cinema-scale"));
    expect(zoomedScale).toBeGreaterThan(initialScale);

    fireEvent.keyDown(window, { key: "0" });
    expect(screen.getByRole("button", { name: "Reset table zoom" })).toHaveTextContent("Fit");

    // Clicking "Controls" exits cinematic mode cleanly and exposes the full host UI + "Table view" button.
    fireEvent.click(screen.getByRole("button", { name: "Show host controls" }));
    await waitFor(() =>
      expect(screen.queryByTestId("cinematic-table-view")).not.toBeInTheDocument()
    );
    expect(screen.getByRole("navigation", { name: "Poker tracker modes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add transaction" })).toBeInTheDocument();

    // Re-entering cinematic mode via header "Table view" button works immediately.
    fireEvent.click(screen.getByRole("button", { name: "Enter cinematic table view" }));
    expect(await screen.findByTestId("cinematic-table-view")).toBeInTheDocument();

    // If the user exits back to auto-exit behavior or phone disconnects while in auto mode:
    fireEvent.click(screen.getByRole("button", { name: "Show host controls" }));
    await waitFor(() =>
      expect(screen.queryByTestId("cinematic-table-view")).not.toBeInTheDocument()
    );
    // Simulate re-pairing so preference is back in auto, then disconnecting all host phones.
    act(() => {
      getEmitHost()?.({
        publicId: "room_cinema_123456",
        status: "active",
        name: "Friday Night Cinema",
        state,
        version: 3,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [],
        currentHostDeviceId: null
      });
    });
    act(() => {
      getEmitHost()?.({
        publicId: "room_cinema_123456",
        status: "active",
        name: "Friday Night Cinema",
        state,
        version: 4,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [{ id: phoneId, label: "Phone", pairedAt: Date.now() }],
        currentHostDeviceId: null
      });
    });
    expect(await screen.findByTestId("cinematic-table-view")).toBeInTheDocument();

    // Disconnecting the phone automatically restores full host controls.
    act(() => {
      getEmitHost()?.({
        publicId: "room_cinema_123456",
        status: "active",
        name: "Friday Night Cinema",
        state,
        version: 5,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [],
        currentHostDeviceId: null
      });
    });
    await waitFor(() =>
      expect(screen.queryByTestId("cinematic-table-view")).not.toBeInTheDocument()
    );
    expect(screen.getByRole("button", { name: "Add transaction" })).toBeInTheDocument();
  });

  it("keeps full host controls on the paired phone itself rather than entering cinematic mode", async () => {
    const state = createDefaultGameState();
    const phoneId = "hostdev_self_1" as Id<"roomHostDevices">;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    saveHostRecovery({
      schemaVersion: 1,
      publicId: "room_phone_self_123",
      localGameId: state.localGameId,
      hostSecret: "host_phone_abcdefghijklmnopqrstuvwxyz012345",
      roomName: state.settings.gameName,
      lastKnownVersion: 0,
      hostDeviceId: phoneId
    });

    let emitHost: ((room: HostRoomProjection) => void) | null = null;
    const transport = baseTransport({
      subscribeHost: (_args, onUpdate) => {
        emitHost = onUpdate;
        return () => undefined;
      }
    });

    render(<App roomTransport={transport} />);
    act(() => {
      emitHost?.({
        publicId: "room_phone_self_123",
        status: "active",
        name: state.settings.gameName,
        state,
        version: 1,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [{ id: phoneId, label: "Phone", pairedAt: Date.now() }],
        currentHostDeviceId: phoneId
      });
    });

    // The paired phone is the controller, so it keeps full host controls and does not enter cinema mode.
    expect(await screen.findByRole("navigation", { name: "Poker tracker modes" })).toBeInTheDocument();
    expect(screen.queryByTestId("cinematic-table-view")).not.toBeInTheDocument();
  });

  it("offers View Settlement in the cinematic HUD once all players have cashed out", async () => {
    const state = createDefaultGameState();
    state.players = state.players.slice(0, 2);
    state.settings.tableSeatPlacements = state.settings.tableSeatPlacements.slice(0, 2);
    state.transactions = [
      {
        id: "tx_1",
        type: "bank_buy_in",
        createdAt: "2026-05-10T20:00:00.000Z",
        amountCents: 2000,
        toPlayerId: state.players[0]!.id
      },
      {
        id: "tx_2",
        type: "bank_buy_in",
        createdAt: "2026-05-10T20:01:00.000Z",
        amountCents: 2000,
        toPlayerId: state.players[1]!.id
      },
      {
        id: "tx_3",
        type: "bank_cash_out",
        cashOutKind: "final",
        createdAt: "2026-05-10T22:00:00.000Z",
        amountCents: 3500,
        fromPlayerId: state.players[0]!.id
      },
      {
        id: "tx_4",
        type: "bank_cash_out",
        cashOutKind: "final",
        createdAt: "2026-05-10T22:01:00.000Z",
        amountCents: 500,
        fromPlayerId: state.players[1]!.id
      }
    ];
    const phoneId = "hostdev_settle_1" as Id<"roomHostDevices">;
    const { transport, getEmitHost } = setupPrimaryHostRoom(state);

    render(<App roomTransport={transport} />);
    act(() => {
      getEmitHost()?.({
        publicId: "room_cinema_123456",
        status: "active",
        name: state.settings.gameName,
        state,
        version: 4,
        endedAt: null,
        guestCount: 0,
        joiningOpen: true,
        controllerStatus: "active",
        hostDevices: [{ id: phoneId, label: "Phone", pairedAt: Date.now() }],
        currentHostDeviceId: null
      });
    });

    expect(await screen.findByTestId("cinematic-table-view")).toBeInTheDocument();
    const viewSettlementButton = screen.getByRole("button", { name: "View Settlement" });
    expect(viewSettlementButton).toBeInTheDocument();

    fireEvent.click(viewSettlementButton);
    await waitFor(() =>
      expect(screen.queryByTestId("cinematic-table-view")).not.toBeInTheDocument()
    );
    expect(await screen.findByRole("heading", { name: /Settlement/i })).toBeInTheDocument();
  });
});
