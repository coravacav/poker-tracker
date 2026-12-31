import { useCallback, useRef, useState } from "react";
import type { GameAction } from "../state/gameReducer";
import { useLocalGame, useLocalSave } from "./useLocalGame";
import { guestRoomHash } from "./capabilities";
import { configuredDeploymentUrl, convexRoomTransport } from "./convexRoomTransport";
import { hasSavedLocalGame, loadInitialLocalEntry, type LocalEntry } from "./localEntry";
import {
  initialSession,
  type LocalEntryDestination,
  type SessionState
} from "./sessionState";
import type { RoomTransport } from "./types";
import { useFriendDiscovery } from "./useFriendDiscovery";
import { useGuestSession, useInvitePreview } from "./useGuestSession";
import { useHostControllerLock } from "./hostControllerLock";
import { useHostRoomControls } from "./useHostRoomControls";
import { useHostSession } from "./useHostSession";
import { useLocalEntryActions, useLocalEntryTracking } from "./useLocalEntry";
import { useRoomHistory, useRoomHistoryCredentials } from "./useRoomHistory";
import { useSpectatorSession } from "./useSpectatorSession";
import { useMarkNotificationsRead, useRoomConnection } from "./useSharedRoom";
import { useTransactionNotifications } from "./useTransactionNotifications";

export type { LocalEntryDestination } from "./sessionState";

/**
 * Composes the local game, hosted, guest, and watch-link shared-room sessions, friend
 * discovery, and Home-screen state into the single API the app renders from.
 * Sub-hooks are called in a fixed order so their effects run in the same
 * sequence on every commit.
 */
export function useGameSession(transport: RoomTransport = convexRoomTransport) {
  const localGame = useLocalGame();
  const { state: localState, dispatch: localDispatch } = localGame;
  const deploymentUrl = transport === convexRoomTransport ? configuredDeploymentUrl() : null;
  const [session, setSession] = useState<SessionState>(() =>
    initialSession(localState.localGameId, deploymentUrl)
  );
  const [localEntry, setLocalEntry] = useState<LocalEntry | null>(() =>
    session.mode === "local" ? loadInitialLocalEntry() : null
  );
  const [localEntryDestination, setLocalEntryDestination] =
    useState<LocalEntryDestination>("play");
  const localSave = useLocalSave(localGame, session.mode === "local", !!localEntry, setLocalEntry);
  const sessionRef = useRef(session);
  const localStateRef = useRef(localState);
  const localEntryRef = useRef(localEntry);
  sessionRef.current = session;
  localStateRef.current = localState;
  localEntryRef.current = localEntry;

  const { roomHistory, refreshRoomHistory, turnOffWatchLink } = useRoomHistory(transport);
  const friends = useFriendDiscovery({
    transport,
    deploymentUrl,
    sessionRef,
    setSession,
    setLocalEntry,
    refreshRoomHistory
  });
  useRoomHistoryCredentials(session, deploymentUrl);
  useLocalEntryTracking({
    unsaved: localSave.failed,
    sessionMode: session.mode,
    sessionRef,
    localStateRef,
    localEntryRef,
    setLocalEntry,
    setLocalEntryDestination
  });
  useRoomConnection(session, transport, sessionRef, setSession);
  useInvitePreview(session, transport, setSession);
  const host = useHostSession({
    session,
    transport,
    deploymentUrl,
    friendProfile: friends.friendProfile,
    localDispatch,
    sessionRef,
    localStateRef,
    setSession,
    refreshRoomHistory
  });
  const guest = useGuestSession({
    session,
    transport,
    deploymentUrl,
    sessionRef,
    setSession,
    setLocalEntryDestination,
    refreshRoomHistory
  });
  const { alerts: transactionAlerts, unregisterCurrentPush } = useTransactionNotifications(
    session,
    transport
  );
  // Leaving a room (or turning down an invitation) on a device with no local game of its
  // own opens Home, rather than an empty table nobody set up.
  const { leaveGuest: leaveGuestRoom, dismissInvite: dismissGuestInvite } = guest;
  const leaveGuest = useCallback(() => {
    unregisterCurrentPush();
    const toHome = !hasSavedLocalGame();
    leaveGuestRoom();
    if (toHome) setLocalEntry({ reason: "first_visit", savedGame: null });
  }, [leaveGuestRoom, unregisterCurrentPush]);
  const { leaveHostDevice: leaveHostRoomDevice } = host;
  const leaveHostDevice = useCallback(async () => {
    unregisterCurrentPush();
    await leaveHostRoomDevice();
  }, [leaveHostRoomDevice, unregisterCurrentPush]);
  const dismissInvite = useCallback(() => {
    const toHome = !hasSavedLocalGame();
    dismissGuestInvite();
    // A device that hosts a room goes back to hosting it, not to a local copy of its game.
    const next = initialSession(localStateRef.current.localGameId, deploymentUrl);
    if (next.mode !== "local") {
      setSession(next);
      return;
    }
    if (toHome) setLocalEntry({ reason: "first_visit", savedGame: null });
  }, [deploymentUrl, dismissGuestInvite]);
  /** Reopens a shared room this device joined earlier, from Home. */
  const rejoinRoom = useCallback((publicId: string) => {
    if (sessionRef.current.mode !== "local") return;
    window.history.replaceState(null, "", guestRoomHash(publicId));
    setLocalEntry(null);
    setSession(initialSession(localStateRef.current.localGameId, deploymentUrl));
  }, [deploymentUrl]);
  // Leaving the watch view returns a host or guest to their room, and anyone else Home.
  const sessionAfterWatching = useCallback(
    () => initialSession(localStateRef.current.localGameId, deploymentUrl),
    [deploymentUrl]
  );
  const openHomeAfterWatching = useCallback(() => setLocalEntry(loadInitialLocalEntry()), []);
  const { leaveSpectating } = useSpectatorSession({
    session,
    transport,
    setSession,
    resolveSession: sessionAfterWatching,
    onLeave: openHomeAfterWatching
  });
  const hostControls = useHostRoomControls(transport, sessionRef, setSession);
  const hostLockRoomKey =
    session.mode === "hosting" && session.recovery
      ? `${session.recovery.publicId}:${session.room?.currentHostDeviceId ?? session.recovery.hostDeviceId ?? "primary"}`
      : null;
  useHostControllerLock({
    roomKey: hostLockRoomKey,
    ready:
      session.mode === "hosting" &&
      session.connected &&
      session.roomReady &&
      session.room?.status === "active",
    controllerStatus:
      session.mode === "hosting" ? (session.room?.controllerStatus ?? null) : null,
    onAutoClaim: hostControls.claimHost
  });
  const markNotificationsRead = useMarkNotificationsRead(transport, sessionRef, setSession);
  const localEntryActions = useLocalEntryActions({
    canEdit: localSave.canEdit,
    localDispatch,
    sessionRef,
    localStateRef,
    localEntryRef,
    setLocalEntry,
    setLocalEntryDestination
  });

  const state =
    session.mode === "guest" && session.room
      ? session.room.state
      : (session.mode === "hosting" ||
          session.mode === "ending" ||
          session.mode === "recovery_required" ||
          session.mode === "room_unavailable") &&
          session.room
        ? session.room.state
        : localState;
  const isGuest = session.mode === "guest";
  const hostPending =
    session.mode === "hosting" &&
    session.connected &&
    session.roomReady &&
    session.room?.controllerStatus === "active" &&
    session.pending;
  const hostReadOnly =
    session.mode === "creating_room" ||
    session.mode === "ending" ||
    session.mode === "recovery_required" ||
    session.mode === "room_unavailable" ||
    (session.mode === "hosting" &&
      (!session.connected ||
        !session.roomReady ||
        session.pending ||
        session.room?.controllerStatus !== "active"));


  return {
    state,
    localSave,
    guestPending: guest.pending,
    dispatch: useCallback((action: GameAction) => {
      if (sessionRef.current.mode !== "local" || localSave.canDispatch()) host.dispatch(action);
    }, [host.dispatch, localSave.canDispatch]),
    session,
    isGuest,
    forcedReadOnly: isGuest || hostReadOnly || (session.mode === "local" && localSave.readOnly),
    hostPending,
    shareGame: () => {
      if (session.mode !== "local" || (!localSave.failed && localSave.canEdit())) return host.shareGame();
    },
    joinGame: guest.joinGame,
    claimSeat: guest.claimSeat,
    endSharing: host.endSharing,
    leaveHostDevice,
    retryRecovery: host.retryRecovery,
    retryUnavailableRoom: host.retryUnavailableRoom,
    continueLocally: host.continueLocally,
    claimHost: hostControls.claimHost,
    markNotificationsRead,
    transactionAlerts,
    submitGuestTransaction: guest.submitGuestTransaction,
    proposeAgreement: guest.proposeAgreement,
    answerAgreement: guest.answerAgreement,
    cancelAgreement: guest.cancelAgreement,
    dismissAgreement: guest.dismissAgreement,
    setPeerConfirm: hostControls.setPeerConfirm,
    hostAnswerAgreement: hostControls.answerAgreement,
    resolveBouncedAgreement: hostControls.resolveBouncedAgreement,
    decideGuestTransaction: hostControls.decideGuestTransaction,
    setJoiningOpen: hostControls.setJoiningOpen,
    setFriendVisibility: hostControls.setFriendVisibility,
    rotateInvite: hostControls.rotateInvite,
    setWatchLink: hostControls.setWatchLink,
    revokeGuest: hostControls.revokeGuest,
    releaseSeat: hostControls.releaseSeat,
    reopenSeat: hostControls.reopenSeat,
    assignSeat: hostControls.assignSeat,
    setHostPlayer: hostControls.setHostPlayer,
    createHostPhoneLink: hostControls.createHostPhoneLink,
    cancelHostPhoneLink: hostControls.cancelHostPhoneLink,
    createHostDeviceLink: hostControls.createHostDeviceLink,
    cancelHostDeviceLink: hostControls.cancelHostDeviceLink,
    revokeHostDevice: hostControls.revokeHostDevice,
    leaveGuest,
    leaveSpectating,
    dismissInvite,
    rejoinRoom,
    localEntry,
    localEntryDestination,
    openHome: localEntryActions.openHome,
    continueLocalGame: localEntryActions.continueLocalGame,
    startNewLocalGame: localEntryActions.startNewLocalGame,
    friendFeatureAvailable: friends.friendFeatureAvailable,
    friendProfile: friends.friendProfile,
    followedFriends: friends.followedFriends,
    friendActivity: friends.friendActivity,
    friendPending: friends.friendPending,
    friendError: friends.friendError,
    initialFriendCode: friends.initialFriendCode,
    createFriendProfile: friends.createFriendProfile,
    renameFriendProfile: friends.renameFriendProfile,
    rotateFriendCode: friends.rotateFriendCode,
    addFriend: friends.addFriend,
    removeFriend: friends.removeFriend,
    joinFriendRoom: friends.joinFriendRoom,
    roomHistory,
    refreshRoomHistory,
    turnOffWatchLink
  };
}
