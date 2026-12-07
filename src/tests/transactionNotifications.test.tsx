import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Id } from "../../convex/_generated/dataModel";
import { SharedNotifications } from "../components/SharedNotifications";
import type { SessionState } from "../session/sessionState";
import type {
  GuestRoomProjection,
  RoomAgreement,
  RoomTransport,
  SharedActivity,
  SharedNotification
} from "../session/types";
import {
  useTransactionNotifications,
  type TransactionAlertsControl
} from "../session/useTransactionNotifications";
import { createDefaultGameState } from "../state/seedGame";

function makeGuestSession(overrides: Partial<GuestRoomProjection> = {}): SessionState {
  const state = createDefaultGameState();
  state.players[0] = { ...state.players[0], id: "player_maya", name: "Maya" };
  state.players[1] = { ...state.players[1], id: "player_jon", name: "Jon" };
  state.players[2] = { ...state.players[2], id: "player_priya", name: "Priya" };
  const room: GuestRoomProjection = {
    publicId: "room_alerts_test_1234",
    status: "active",
    name: "Friday Poker",
    state,
    version: 1,
    endedAt: null,
    displayName: "Maya",
    seatPlayerId: "player_maya",
    peerConfirm: true,
    pushPublicKey: null,
    pushSubscribed: false,
    agreements: { needsMe: [], mine: [], bounced: [], recentDone: [] },
    activity: { events: [], notifications: [], unreadNotificationCount: 0 },
    ...overrides
  };
  return {
    mode: "guest",
    credentials: {
      schemaVersion: 1,
      publicId: room.publicId,
      guestSecret: "guest_secret_abcdefghijklmnopqrstuvwxyz012345",
      presenceSessionId: "presence_1234567890123456",
      displayName: "Maya"
    },
    room,
    connected: true,
    error: null,
    notice: null
  };
}

function makeTransport(overrides: Partial<RoomTransport> = {}): RoomTransport {
  return {
    configured: true,
    connectionState: () => true,
    subscribeToConnection: () => () => undefined,
    createRoom: vi.fn(),
    getInvitePreview: vi.fn(),
    joinRoom: vi.fn(),
    subscribeHost: vi.fn(() => () => undefined),
    subscribeGuest: vi.fn(() => () => undefined),
    heartbeat: vi.fn(),
    submitGuestTransaction: vi.fn(),
    decideGuestTransaction: vi.fn(),
    setJoiningOpen: vi.fn(),
    rotateInvite: vi.fn(),
    revokeGuest: vi.fn(),
    getRoomHistory: vi.fn(),
    applyAction: vi.fn(),
    acknowledgeHostNotifications: vi.fn(),
    acknowledgeGuestNotifications: vi.fn(),
    claimHost: vi.fn(),
    endRoom: vi.fn(),
    registerGuestPushSubscription: vi.fn(async () => undefined),
    unregisterGuestPushSubscription: vi.fn(async () => undefined),
    registerHostPushSubscription: vi.fn(async () => undefined),
    unregisterHostPushSubscription: vi.fn(async () => undefined),
    ...overrides
  };
}

describe("SharedNotifications opt-in & filtering", () => {
  it("shows opt-in controls and filters activity to transactions involving the participant", () => {
    const toggleAlerts = vi.fn(async () => undefined);
    const players = createDefaultGameState().players;
    players[0] = { ...players[0], id: "player_maya", name: "Maya" };
    players[1] = { ...players[1], id: "player_jon", name: "Jon" };
    players[2] = { ...players[2], id: "player_priya", name: "Priya" };
    const activity: SharedActivity = {
      events: [],
      unreadNotificationCount: 2,
      notifications: [
        {
          id: "n1",
          eventId: "e1",
          title: "Transaction recorded",
          summary: "Maya gave Jon $20",
          playerIds: ["player_maya", "player_jon"],
          createdAt: Date.now(),
          version: 2,
          read: false
        },
        {
          id: "n2",
          eventId: "e2",
          title: "Transaction recorded",
          summary: "Jon gave Priya $10",
          playerIds: ["player_jon", "player_priya"],
          createdAt: Date.now(),
          version: 1,
          read: false
        }
      ]
    };
    const alerts: TransactionAlertsControl = {
      enabled: false,
      pending: false,
      deliveryMode: "off",
      permission: "default",
      iosNeedsHomeScreen: false,
      canEnable: true,
      seatPlayerId: "player_maya",
      seatName: "Maya",
      error: null,
      toast: null,
      dismissToast: vi.fn(),
      toggleAlerts
    };

    render(
      <SharedNotifications
        activity={activity}
        alerts={alerts}
        guest
        onMarkRead={vi.fn()}
        players={players}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "2 unread shared notifications" }));
    expect(screen.getByText("My transaction alerts")).toBeInTheDocument();
    expect(screen.getByText("Get notified for transactions involving Maya.")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(toggleAlerts).toHaveBeenCalledTimes(1);

    // Both notifications show under "All"
    expect(screen.getByText("Maya gave Jon $20")).toBeInTheDocument();
    expect(screen.getByText("Jon gave Priya $10")).toBeInTheDocument();

    // Filter to "Involving me"
    fireEvent.click(screen.getByRole("button", { name: "Involving me" }));
    expect(screen.getByText("Maya gave Jon $20")).toBeInTheDocument();
    expect(screen.queryByText("Jon gave Priya $10")).not.toBeInTheDocument();
  });

  it("guides unseated participants to pick a seat first", () => {
    const alerts: TransactionAlertsControl = {
      enabled: false,
      pending: false,
      deliveryMode: "off",
      permission: "default",
      iosNeedsHomeScreen: false,
      canEnable: false,
      seatPlayerId: null,
      seatName: null,
      error: null,
      toast: null,
      dismissToast: vi.fn(),
      toggleAlerts: vi.fn(async () => undefined)
    };
    render(
      <SharedNotifications
        activity={{ events: [], notifications: [], unreadNotificationCount: 0 }}
        alerts={alerts}
        guest
        onMarkRead={vi.fn()}
        players={[]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Shared notifications" }));
    expect(
      screen.getByText("Pick your seat to get alerts for transactions involving you.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).not.toBeInTheDocument();
  });
});

describe("useTransactionNotifications hook", () => {
  const originalNotification = window.Notification;
  let browserNotifications: Array<{ title: string; options?: NotificationOptions }>;
  let permissionState: NotificationPermission;

  beforeEach(() => {
    window.localStorage.clear();
    browserNotifications = [];
    permissionState = "default";

    class MockNotification {
      static get permission(): NotificationPermission {
        return permissionState;
      }
      static requestPermission = vi.fn(async () => {
        permissionState = "granted";
        return permissionState;
      });
      onclick: (() => void) | null = null;
      close = vi.fn();
      constructor(title: string, options?: NotificationOptions) {
        browserNotifications.push({ title, options });
      }
    }

    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: MockNotification
    });
  });

  afterEach(() => {
    Object.defineProperty(window, "Notification", {
      configurable: true,
      writable: true,
      value: originalNotification
    });
  });

  it("opts into in-tab alerts, fires for involved non-self events & peer requests, and suppresses self-authored ones", async () => {
    const transport = makeTransport();
    const initialNotif: SharedNotification = {
      id: "n_old",
      eventId: "event_old",
      title: "Transaction recorded",
      summary: "Maya bought in for $20",
      playerIds: ["player_maya"],
      createdAt: Date.now() - 60_000,
      version: 1,
      read: true,
      authoredByMe: false
    };
    const initialSession = makeGuestSession({
      activity: { events: [], notifications: [initialNotif], unreadNotificationCount: 0 }
    });

    const { result, rerender } = renderHook(
      ({ session }) => useTransactionNotifications(session, transport),
      { initialProps: { session: initialSession } }
    );

    expect(result.current.alerts?.enabled).toBe(false);
    expect(result.current.alerts?.toast).toBeNull();

    // Opt in
    await act(async () => {
      await result.current.alerts?.toggleAlerts();
    });
    expect(result.current.alerts?.enabled).toBe(true);
    expect(result.current.alerts?.deliveryMode).toBe("browser");
    // Old watermarked event should NOT fire on opt-in
    expect(browserNotifications).toHaveLength(0);

    // 1. Uninvolved transaction (Jon -> Priya) should NOT trigger alert
    const uninvolvedNotif: SharedNotification = {
      id: "n_other",
      eventId: "event_other",
      title: "Transaction recorded",
      summary: "Jon gave Priya $10",
      playerIds: ["player_jon", "player_priya"],
      createdAt: Date.now(),
      version: 2,
      read: false,
      authoredByMe: false
    };
    rerender({
      session: makeGuestSession({
        activity: {
          events: [],
          notifications: [uninvolvedNotif, initialNotif],
          unreadNotificationCount: 1
        }
      })
    });
    expect(result.current.alerts?.toast).toBeNull();
    expect(browserNotifications).toHaveLength(0);

    // 2. Self-authored transaction involving Maya should be SUPPRESSED
    const selfNotif: SharedNotification = {
      id: "n_self",
      eventId: "event_self",
      title: "Transaction recorded",
      summary: "Jon gave Maya $15",
      playerIds: ["player_jon", "player_maya"],
      createdAt: Date.now(),
      version: 3,
      read: false,
      authoredByMe: true
    };
    rerender({
      session: makeGuestSession({
        activity: {
          events: [],
          notifications: [selfNotif, uninvolvedNotif, initialNotif],
          unreadNotificationCount: 2
        }
      })
    });
    expect(result.current.alerts?.toast).toBeNull();
    expect(browserNotifications).toHaveLength(0);

    // 3. Transaction involving Maya recorded elsewhere triggers toast + browser Notification
    const involvedNotif: SharedNotification = {
      id: "n_mine",
      eventId: "event_mine",
      title: "Transaction recorded",
      summary: "Jon gave Maya $25",
      playerIds: ["player_jon", "player_maya"],
      createdAt: Date.now(),
      version: 4,
      read: false,
      authoredByMe: false
    };
    rerender({
      session: makeGuestSession({
        activity: {
          events: [],
          notifications: [involvedNotif, selfNotif, uninvolvedNotif, initialNotif],
          unreadNotificationCount: 3
        }
      })
    });
    expect(result.current.alerts?.toast).toEqual({
      id: "event:event_mine",
      title: "Transaction recorded",
      body: "Jon gave Maya $25",
      kind: "transaction"
    });
    expect(browserNotifications).toHaveLength(1);
    expect(browserNotifications[0]?.title).toBe("Friday Poker · Transaction recorded");
    expect(browserNotifications[0]?.options?.body).toBe("Jon gave Maya $25");

    // 4. New peer confirmation waiting on Maya triggers toast + browser Notification
    const pendingAgreement: RoomAgreement = {
      id: "agreement_1" as Id<"roomAgreements">,
      kind: "give",
      amountCents: 3000,
      note: null,
      proposerPlayerId: "player_jon",
      proposerName: "Jon",
      counterpartyPlayerId: "player_maya",
      counterpartyName: "Maya",
      witnessPlayerId: null,
      witnessName: null,
      status: "open",
      closedReason: null,
      bounceReason: null,
      bouncedByHost: false,
      createdAt: Date.now(),
      expiresAt: Date.now() + 60_000,
      decidedAt: null,
      confirmedByPlayerId: null,
      confirmedByName: null,
      confirmedVia: null,
      transactionId: null,
      voided: false
    };
    rerender({
      session: makeGuestSession({
        activity: {
          events: [],
          notifications: [involvedNotif, selfNotif, uninvolvedNotif, initialNotif],
          unreadNotificationCount: 3
        },
        agreements: {
          needsMe: [pendingAgreement],
          mine: [],
          bounced: [],
          recentDone: []
        }
      })
    });
    expect(result.current.alerts?.toast?.title).toBe("Confirmation needed");
    expect(result.current.alerts?.toast?.body).toContain("Jon says they gave you $30");
    expect(browserNotifications).toHaveLength(2);

    // 5. When pushSubscribed is true, browser Notification is NOT double-fired (Web Push delivers it)
    const afterPushNotif: SharedNotification = {
      id: "n_push",
      eventId: "event_push",
      title: "Transaction recorded",
      summary: "Priya gave Maya $10",
      playerIds: ["player_priya", "player_maya"],
      createdAt: Date.now(),
      version: 5,
      read: false,
      authoredByMe: false
    };
    rerender({
      session: makeGuestSession({
        pushSubscribed: true,
        activity: {
          events: [],
          notifications: [afterPushNotif, involvedNotif, selfNotif, uninvolvedNotif, initialNotif],
          unreadNotificationCount: 4
        },
        agreements: {
          needsMe: [pendingAgreement],
          mine: [],
          bounced: [],
          recentDone: []
        }
      })
    });
    expect(result.current.alerts?.deliveryMode).toBe("push");
    expect(result.current.alerts?.toast?.body).toBe("Priya gave Maya $10");
    expect(browserNotifications).toHaveLength(2);
  });
});
