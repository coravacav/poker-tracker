import { useCallback, useEffect, useRef, useState } from "react";
import { formatCurrency } from "../domain/money";
import type { SessionState } from "./sessionState";
import {
  detectNotificationEnvironment,
  loadRoomAlertOptIn,
  requestBrowserNotificationPermission,
  saveRoomAlertOptIn,
  showBrowserNotification,
  subscribeBrowserPush,
  type BrowserNotificationPermission
} from "./transactionNotifications";
import type { RoomAgreement, RoomTransport } from "./types";
import { roomErrorMessage } from "./convexRoomTransport";

export type TransactionAlertToast = {
  id: string;
  title: string;
  body: string;
  kind: "transaction" | "agreement_open" | "agreement_bounced";
};

export type AlertDeliveryMode = "off" | "push" | "browser" | "in_app";

export type TransactionAlertsControl = {
  /** Whether this participant has opted into alerts for transactions involving their seat. */
  enabled: boolean;
  /** Whether a permission prompt or push subscription update is in flight. */
  pending: boolean;
  /** Active delivery channel while enabled. */
  deliveryMode: AlertDeliveryMode;
  /** Current browser Notification API permission state. */
  permission: BrowserNotificationPermission;
  /** True on iOS Safari outside Home Screen standalone mode (where Web Push isn't active yet). */
  iosNeedsHomeScreen: boolean;
  /** Whether this participant currently holds a seat in an active room. */
  canEnable: boolean;
  /** Participant's current seat playerId, if any. */
  seatPlayerId: string | null;
  /** Participant's current seat display name, if any. */
  seatName: string | null;
  /** Error message from the most recent toggle attempt, if any. */
  error: string | null;
  /** Active in-app toast banner, if any. */
  toast: TransactionAlertToast | null;
  dismissToast: () => void;
  toggleAlerts: () => Promise<void>;
};

const TOAST_DURATION_MS = 6_000;

function describeOpenAgreement(agreement: RoomAgreement, currencyCode: string): string {
  const amount = formatCurrency(agreement.amountCents, currencyCode, { trimWholeCents: true });
  const foodSuffix = agreement.category === "food" ? " (food)" : "";
  if (agreement.kind === "give") {
    return `${agreement.proposerName} says they gave you ${amount}${foodSuffix} — tap to confirm`;
  }
  if (agreement.kind === "buy") {
    return `${agreement.proposerName} says they bought ${amount} from you${foodSuffix} — tap to confirm`;
  }
  return `${agreement.proposerName} bought in for ${amount} — tap to confirm you saw it`;
}

function describeBouncedAgreement(agreement: RoomAgreement, currencyCode: string): string {
  const amount = formatCurrency(agreement.amountCents, currencyCode, { trimWholeCents: true });
  const who = agreement.bouncedByHost
    ? "The host"
    : agreement.counterpartyName ?? agreement.witnessName ?? "Another player";
  const reason = agreement.bounceReason ? `: “${agreement.bounceReason}”` : "";
  return `${who} marked your ${amount} entry as not right${reason}`;
}

type ParticipantContext = {
  publicId: string;
  roomName: string;
  roomActive: boolean;
  currencyCode: string;
  role: "guest" | "host";
  secret: string;
  seatPlayerId: string | null;
  seatName: string | null;
  pushPublicKey: string | null;
  pushSubscribed: boolean;
};

function participantFromSession(session: SessionState): ParticipantContext | null {
  if (session.mode === "guest" && session.room) {
    const seatPlayerId = session.room.seatPlayerId ?? null;
    const seatName = seatPlayerId
      ? (session.room.state.players.find((player) => player.id === seatPlayerId)?.name ?? null)
      : null;
    return {
      publicId: session.credentials.publicId,
      roomName: session.room.name,
      roomActive: session.room.status === "active",
      currencyCode: session.room.state.settings.currencyCode,
      role: "guest",
      secret: session.credentials.guestSecret,
      seatPlayerId,
      seatName,
      pushPublicKey: session.room.pushPublicKey ?? null,
      pushSubscribed: session.room.pushSubscribed === true
    };
  }
  if (
    (session.mode === "hosting" ||
      session.mode === "ending" ||
      session.mode === "recovery_required") &&
    session.recovery &&
    session.room
  ) {
    const seatPlayerId = session.room.hostPlayerId ?? null;
    const seatName = seatPlayerId
      ? (session.room.state.players.find((player) => player.id === seatPlayerId)?.name ?? null)
      : null;
    return {
      publicId: session.recovery.publicId,
      roomName: session.room.name,
      roomActive: session.room.status === "active",
      currencyCode: session.room.state.settings.currencyCode,
      role: "host",
      secret: session.recovery.hostSecret,
      seatPlayerId,
      seatName,
      pushPublicKey: session.room.pushPublicKey ?? null,
      pushSubscribed: session.room.pushSubscribed === true
    };
  }
  return null;
}

/**
 * Manages per-room opt-in for transaction notifications (Web Push when configured
 * and supported, with in-tab Browser Notifications + in-app toast fallback).
 */
export function useTransactionNotifications(
  session: SessionState,
  transport: RoomTransport
): {
  alerts: TransactionAlertsControl | undefined;
  unregisterCurrentPush: () => void;
} {
  const participant = participantFromSession(session);
  const publicId = participant?.publicId ?? null;
  const pushSubscribed = participant?.pushSubscribed ?? false;
  const pushPublicKey = participant?.pushPublicKey ?? null;
  const seatPlayerId = participant?.seatPlayerId ?? null;
  const roomActive = participant?.roomActive ?? false;

  const [envState, setEnvState] = useState(detectNotificationEnvironment);
  const [optedIn, setOptedIn] = useState<boolean>(() =>
    publicId ? loadRoomAlertOptIn(publicId) || pushSubscribed : false
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<TransactionAlertToast | null>(null);

  const participantRef = useRef(participant);
  participantRef.current = participant;
  const autoSyncedKeyRef = useRef<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  // Sync opt-in state when switching rooms or when server confirms an active push subscription.
  useEffect(() => {
    setError(null);
    setToast(null);
    if (!publicId) {
      setOptedIn(false);
      return;
    }
    const stored = loadRoomAlertOptIn(publicId);
    setOptedIn(stored || pushSubscribed);
    setEnvState(detectNotificationEnvironment());
  }, [publicId]);

  useEffect(() => {
    if (publicId && pushSubscribed && !optedIn) {
      setOptedIn(true);
      saveRoomAlertOptIn(publicId, true);
    }
  }, [publicId, pushSubscribed, optedIn]);

  // Refresh permission state when the tab regains focus (e.g. user changed browser settings).
  useEffect(() => {
    const refresh = () => setEnvState(detectNotificationEnvironment());
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, []);

  const showToast = useCallback((next: TransactionAlertToast) => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast(next);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, TOAST_DURATION_MS);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast(null);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const registerPushWithServer = useCallback(
    async (current: ParticipantContext, vapidPublicKey: string): Promise<boolean> => {
      const subscription = await subscribeBrowserPush(vapidPublicKey);
      if (!subscription) return false;
      if (current.role === "guest") {
        if (!transport.registerGuestPushSubscription) return false;
        await transport.registerGuestPushSubscription({
          publicId: current.publicId,
          guestSecret: current.secret,
          ...subscription
        });
        return true;
      }
      if (!transport.registerHostPushSubscription) return false;
      await transport.registerHostPushSubscription({
        publicId: current.publicId,
        hostSecret: current.secret,
        ...subscription
      });
      return true;
    },
    [transport]
  );

  const unregisterPushWithServer = useCallback(
    async (current: ParticipantContext): Promise<void> => {
      if (current.role === "guest") {
        await transport.unregisterGuestPushSubscription?.({
          publicId: current.publicId,
          guestSecret: current.secret
        });
      } else {
        await transport.unregisterHostPushSubscription?.({
          publicId: current.publicId,
          hostSecret: current.secret
        });
      }
    },
    [transport]
  );

  // If the user already opted in and granted permission, silently upgrade to Web Push
  // once the service worker and VAPID public key are available.
  useEffect(() => {
    if (
      !optedIn ||
      !participant ||
      !roomActive ||
      !seatPlayerId ||
      !pushPublicKey ||
      pushSubscribed ||
      envState.permission !== "granted"
    ) {
      return;
    }
    const syncKey = `${participant.publicId}:${participant.role}:${pushPublicKey}`;
    if (autoSyncedKeyRef.current === syncKey) return;
    autoSyncedKeyRef.current = syncKey;
    void registerPushWithServer(participant, pushPublicKey).catch(() => undefined);
  }, [
    optedIn,
    participant,
    roomActive,
    seatPlayerId,
    pushPublicKey,
    pushSubscribed,
    envState.permission,
    registerPushWithServer
  ]);

  const toggleAlerts = useCallback(async () => {
    const current = participantRef.current;
    if (!current?.roomActive || !current.seatPlayerId) return;
    setError(null);
    setPending(true);
    try {
      if (optedIn) {
        saveRoomAlertOptIn(current.publicId, false);
        setOptedIn(false);
        autoSyncedKeyRef.current = null;
        if (current.pushSubscribed) {
          await unregisterPushWithServer(current);
        }
        return;
      }

      const permission = await requestBrowserNotificationPermission();
      const nextEnv = { ...detectNotificationEnvironment(), permission };
      setEnvState(nextEnv);
      saveRoomAlertOptIn(current.publicId, true);
      setOptedIn(true);

      if (permission === "granted" && current.pushPublicKey) {
        try {
          await registerPushWithServer(current, current.pushPublicKey);
        } catch (pushError) {
          // Keep in-tab alerts active even if push registration fails transiently.
          setError(roomErrorMessage(pushError));
        }
      }
    } catch (toggleError) {
      setError(roomErrorMessage(toggleError));
    } finally {
      setPending(false);
    }
  }, [optedIn, registerPushWithServer, unregisterPushWithServer]);

  const unregisterCurrentPush = useCallback(() => {
    const current = participantRef.current;
    if (!current) return;
    saveRoomAlertOptIn(current.publicId, false);
    if (current.pushSubscribed) {
      void unregisterPushWithServer(current).catch(() => undefined);
    }
  }, [unregisterPushWithServer]);

  // Watch live room updates for unseen transactions & peer-confirmation agreements involving this seat.
  const seededScopeRef = useRef<string | null>(null);
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const seenOpenAgreementIdsRef = useRef<Set<string>>(new Set());
  const seenBouncedAgreementIdsRef = useRef<Set<string>>(new Set());

  const notifications =
    session.mode === "guest" ||
    session.mode === "hosting" ||
    session.mode === "ending" ||
    session.mode === "recovery_required"
      ? session.room?.activity?.notifications
      : undefined;
  const guestAgreements = session.mode === "guest" ? session.room?.agreements : undefined;
  const hostNeeds =
    session.mode === "hosting" ||
    session.mode === "ending" ||
    session.mode === "recovery_required"
      ? session.room?.needsHost
      : undefined;

  useEffect(() => {
    if (!participant?.seatPlayerId) {
      seededScopeRef.current = null;
      return;
    }
    const scopeKey = `${participant.publicId}:${participant.role}:${participant.seatPlayerId}`;
    const currentNotifications = notifications ?? [];
    const currentOpenAgreements =
      participant.role === "guest"
        ? (guestAgreements?.needsMe ?? [])
        : (hostNeeds?.answer ?? []).filter((entry) => entry.answerAs === "self");
    const currentBouncedAgreements =
      participant.role === "guest" ? (guestAgreements?.bounced ?? []) : [];

    // First render for this room+seat: seed watermarks so existing history never replays.
    if (seededScopeRef.current !== scopeKey) {
      seededScopeRef.current = scopeKey;
      seenEventIdsRef.current = new Set(currentNotifications.map((item) => item.eventId));
      seenOpenAgreementIdsRef.current = new Set(currentOpenAgreements.map((item) => String(item.id)));
      seenBouncedAgreementIdsRef.current = new Set(
        currentBouncedAgreements.map((item) => String(item.id))
      );
      return;
    }

    const mySeatId = participant.seatPlayerId;
    const newAlerts: Array<TransactionAlertToast & { tag: string }> = [];

    for (const item of currentNotifications) {
      if (seenEventIdsRef.current.has(item.eventId)) continue;
      seenEventIdsRef.current.add(item.eventId);
      if (item.authoredByMe === true) continue;
      if (!item.playerIds.includes(mySeatId)) continue;
      newAlerts.push({
        id: `event:${item.eventId}`,
        tag: `event:${item.eventId}`,
        title: item.title,
        body: item.summary,
        kind: "transaction"
      });
    }

    const now = Date.now();
    for (const agreement of currentOpenAgreements) {
      const id = String(agreement.id);
      if (seenOpenAgreementIdsRef.current.has(id)) continue;
      seenOpenAgreementIdsRef.current.add(id);
      if (agreement.expiresAt <= now) continue;
      newAlerts.push({
        id: `agreement:${id}:open`,
        tag: `agreement:${id}:open`,
        title: "Confirmation needed",
        body: describeOpenAgreement(agreement, participant.currencyCode),
        kind: "agreement_open"
      });
    }

    for (const agreement of currentBouncedAgreements) {
      const id = String(agreement.id);
      if (seenBouncedAgreementIdsRef.current.has(id)) continue;
      seenBouncedAgreementIdsRef.current.add(id);
      newAlerts.push({
        id: `agreement:${id}:bounced`,
        tag: `agreement:${id}:bounced`,
        title: "Entry bounced back",
        body: describeBouncedAgreement(agreement, participant.currencyCode),
        kind: "agreement_bounced"
      });
    }

    if (!optedIn || !participant.roomActive || newAlerts.length === 0) return;

    const latest = newAlerts[0]!;
    showToast({
      id: latest.id,
      title: latest.title,
      body: latest.body,
      kind: latest.kind
    });

    // When Web Push is NOT active for this device, deliver via the Browser Notification API.
    if (!participant.pushSubscribed && envState.permission === "granted") {
      for (const alert of newAlerts.slice(0, 3)) {
        showBrowserNotification({
          title: `${participant.roomName} · ${alert.title}`,
          body: alert.body,
          tag: alert.tag
        });
      }
    }
  }, [
    participant,
    notifications,
    guestAgreements,
    hostNeeds,
    optedIn,
    envState.permission,
    showToast
  ]);

  if (!participant) {
    return { alerts: undefined, unregisterCurrentPush };
  }

  const deliveryMode: AlertDeliveryMode = !optedIn
    ? "off"
    : participant.pushSubscribed
      ? "push"
      : envState.permission === "granted"
        ? "browser"
        : "in_app";

  const alerts: TransactionAlertsControl = {
    enabled: optedIn,
    pending,
    deliveryMode,
    permission: envState.permission,
    iosNeedsHomeScreen: envState.iosNeedsHomeScreen,
    canEnable: participant.roomActive && participant.seatPlayerId !== null,
    seatPlayerId: participant.seatPlayerId,
    seatName: participant.seatName,
    error,
    toast,
    dismissToast,
    toggleAlerts
  };

  return { alerts, unregisterCurrentPush };
}
