import {
  Copy,
  Eye,
  EyeOff,
  LogOut,
  QrCode as QrCodeIcon,
  Radio,
  RefreshCw,
  Share2,
  Smartphone,
  StopCircle,
  TriangleAlert,
  UserRound,
  WifiOff,
  X
} from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ExpandableQrCode } from "./QrCode";
import { SaveSharedGameButton } from "./SaveSharedGameButton";
import { backdropCloseProps, useDialogFocus } from "./useDialogFocus";
import { HostSeatList } from "./HostSeatList";
import { HostAgreementNeeds, outstandingCounts } from "./HostAgreementNeeds";
import { useNow } from "./guestPlay/useNow";
import type { GameState } from "../domain/pokerTypes";
import { APP_BUILD } from "../pwa/appUpdate";
import { createInviteUrl, createWatchUrl, isThisDeviceOnly, watchLinkIdForSecret } from "../session/capabilities";
import type { AgreementResult, HostDevice, HostRecovery, HostRoomProjection } from "../session/types";
import type { Id } from "../../convex/_generated/dataModel";

type HostSharingControlsProps = {
  recovery: HostRecovery;
  room: HostRoomProjection | null;
  connected: boolean;
  roomReady: boolean;
  roomUnavailable: boolean;
  pending: boolean;
  recoveryRequired: boolean;
  error: string | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onClaimHost: () => void;
  onEnd: (confirmedOutstanding?: string) => Promise<"review" | undefined>;
  onLeaveHostDevice?: () => void;
  onRetryRecovery: () => Promise<"review" | undefined>;
  onRetryRoom: () => void;
  onContinueLocally: () => void;
  onCreateNewShare: () => void;
  onDecideGuestTransaction: (
    requestId: Id<"roomGuestRequests">,
    decision: "approved" | "rejected"
  ) => Promise<void>;
  onSetJoiningOpen: (open: boolean) => void;
  onSetFriendVisibility: (visible: boolean) => void;
  onRotateInvite: () => void;
  /** Turns the watch link on with a new secret (also how it is rotated), or off. */
  onSetWatchLink: (on: boolean) => void;
  onRevokeGuest: (guestId: Id<"roomGuests">) => void;
  onReleaseSeat: (guestId: Id<"roomGuests">, playerId: string) => void;
  onReopenSeat?: (playerId: string) => void;
  onAssignSeat: (guestId: Id<"roomGuests">, playerId: string) => void;
  onSetHostPlayer: (playerId: string | null) => void;
  /** Makes a one-time link that puts the host's own phone in the host's seat. */
  onCreatePhoneLink?: () => Promise<{ url: string; expiresAt: number } | null>;
  /** Voids an unused phone link. */
  onCancelPhoneLink?: () => void;
  /** Makes a one-time link to pair another device (e.g. phone) as a full dual-host controller. */
  onCreateHostDeviceLink?: () => Promise<{ url: string; expiresAt: number } | null>;
  /** Voids an unused host-device pairing link. */
  onCancelHostDeviceLink?: () => void;
  /** Removes a paired host device so it can no longer control the room. */
  onRevokeHostDevice?: (hostDeviceId: Id<"roomHostDevices">) => void;
  /** Turns "Players confirm each other" on or off. */
  onSetPeerConfirm?: (on: boolean) => void;
  onHostAnswerAgreement?: (
    agreementId: Id<"roomAgreements">,
    answer: "confirm" | "not_right"
  ) => Promise<AgreementResult | null>;
  onResolveBouncedAgreement?: (
    agreementId: Id<"roomAgreements">,
    decision: "dismiss" | "record"
  ) => Promise<AgreementResult | null>;
};

type ShareTab = "players" | "watchers" | "devices";

function useCopy() {
  const [copied, setCopied] = useState(false);
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }
  return { copied, copy };
}

function canNativeShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

async function nativeShareLink(title: string, url: string): Promise<void> {
  if (!canNativeShare()) return;
  try {
    await navigator.share({ title, url });
  } catch {
    // Cancelling the system share sheet is not an error.
  }
}

/** The short id of a stored watch secret, once computed (null until then). */
function useWatchLinkId(secret: string | undefined): string | null {
  const [computed, setComputed] = useState<{ secret: string; id: string } | null>(null);
  useEffect(() => {
    if (!secret) return;
    let cancelled = false;
    void watchLinkIdForSecret(secret)
      .then((id) => {
        if (!cancelled) setComputed({ secret, id });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [secret]);
  return secret && computed?.secret === secret ? computed.id : null;
}

/** The Watchers tab: the read-only watch link, its QR code, rotate and turn off, and who is watching. */
function WatchLinkPanel({
  publicId,
  roomName,
  spectatorSecret,
  on,
  currentLinkId,
  watcherCount,
  onSetWatchLink
}: {
  publicId: string;
  roomName: string;
  spectatorSecret?: string;
  on: boolean;
  /** The server's id for the current link; a stored secret with another id was replaced elsewhere. */
  currentLinkId?: string | null;
  watcherCount: number;
  onSetWatchLink: (on: boolean) => void;
}) {
  const { copied, copy } = useCopy();
  const storedLinkId = useWatchLinkId(spectatorSecret);
  if (!on) {
    return (
      <div className="watch-link-panel">
        <p className="muted">
          Anyone with the watch link sees the table, the chip key, and the results live. They can’t join
          or send requests, and they don’t take a guest spot.
        </p>
        <button className="primary-button" type="button" onClick={() => onSetWatchLink(true)}>
          <Eye size={16} /> Turn on watch link
        </button>
      </div>
    );
  }
  // Another tab or device may have rotated the link since this one stored it.
  const replaced = Boolean(currentLinkId && storedLinkId && storedLinkId !== currentLinkId);
  const watchUrl = spectatorSecret && !replaced ? createWatchUrl(publicId, spectatorSecret) : null;
  return (
    <div className="watch-link-panel">
      {watchUrl ? (
        <>
          <ExpandableQrCode
            label="Watch link QR code"
            title="Watch link"
            subtitle={roomName}
            value={watchUrl}
            size={210}
            level="M"
            marginSize={2}
          />
          <p className="muted">Watchers scan this to follow the game. They can’t change anything.</p>
          <label className="invite-link-field">
            <span>Watch link</span>
            <span>
              <input aria-label="Watch link" readOnly value={watchUrl} />
              <button className="text-button" type="button" onClick={() => void copy(watchUrl)}>
                <Copy size={15} /> {copied ? "Copied" : "Copy"}
              </button>
            </span>
          </label>
        </>
      ) : (
        <div className="notice notice-warning">
          {replaced
            ? "The watch link was changed in another tab or on another device. Make a new one to share it from here."
            : "The watch link is on, but this device doesn’t have it. Make a new one to share it from here."}
        </div>
      )}
      <div className="invite-management-row">
        {watchUrl && canNativeShare() ? (
          <button
            className="text-button"
            type="button"
            onClick={() => void nativeShareLink(`${roomName} (watch live)`, watchUrl)}
          >
            <Share2 size={15} /> Share link
          </button>
        ) : null}
        <button className="text-button" type="button" onClick={() => onSetWatchLink(true)}>
          <RefreshCw size={15} /> {watchUrl ? "Rotate link" : "New watch link"}
        </button>
        <button className="text-button danger" type="button" onClick={() => onSetWatchLink(false)}>
          <EyeOff size={15} /> Turn off
        </button>
      </div>
      <div className="guest-count"><Eye size={16} /> {watcherCount} watching</div>
    </div>
  );
}

/** The Host devices tab: pair another device (e.g. phone) for seamless dual-client hosting. */
function HostDevicesPanel({
  roomName,
  hostDevices,
  currentHostDeviceId,
  onCreateHostDeviceLink,
  onCancelHostDeviceLink,
  onRevokeHostDevice,
  onLeaveHostDevice
}: {
  roomName: string;
  hostDevices: HostDevice[];
  currentHostDeviceId: Id<"roomHostDevices"> | null;
  onCreateHostDeviceLink?: () => Promise<{ url: string; expiresAt: number } | null>;
  onCancelHostDeviceLink?: () => void;
  onRevokeHostDevice?: (hostDeviceId: Id<"roomHostDevices">) => void;
  onLeaveHostDevice?: () => void;
}) {
  const [deviceLink, setDeviceLink] = useState<{ url: string; expiresAt: number; pairedCount: number } | null>(null);
  const [makingLink, setMakingLink] = useState(false);
  const { copied, copy } = useCopy();
  const now = useNow(deviceLink !== null);
  const showLink =
    deviceLink !== null &&
    now < deviceLink.expiresAt &&
    hostDevices.length <= deviceLink.pairedCount;

  async function makeLink() {
    if (!onCreateHostDeviceLink || makingLink) return;
    setMakingLink(true);
    const created = await onCreateHostDeviceLink();
    setMakingLink(false);
    if (created) {
      setDeviceLink({ ...created, pairedCount: hostDevices.length });
    }
  }

  return (
    <div className="host-device-panel">
      <p className="muted">
        Pair your phone or another device as a host. Both devices stay in sync and can edit, approve
        requests, cash out, and settle at the same time—even after you close your laptop. While your
        phone is paired, this screen switches to a clean zoomed-in table display automatically.
      </p>
      {showLink && deviceLink ? (
        <div className="host-phone-link" role="group" aria-label="Host device pairing link">
          <ExpandableQrCode
            label="Host device pairing QR code"
            title="Pair host device"
            subtitle={roomName}
            value={deviceLink.url}
            size={195}
            level="M"
            marginSize={2}
          />
          <p className="muted">
            Scan with your phone’s camera to host this game there too. Works once, for 10 minutes,
            until you tap Done. Don’t share it with other players: it grants full host control.
          </p>
          <label className="invite-link-field">
            <span>Host pairing link</span>
            <span>
              <input aria-label="Host pairing link" readOnly value={deviceLink.url} />
              <button className="text-button" type="button" onClick={() => void copy(deviceLink.url)}>
                <Copy size={15} aria-hidden="true" /> {copied ? "Copied" : "Copy"}
              </button>
            </span>
          </label>
          <button
            className="text-button"
            type="button"
            onClick={() => {
              setDeviceLink(null);
              onCancelHostDeviceLink?.();
            }}
          >
            Done
          </button>
        </div>
      ) : onCreateHostDeviceLink ? (
        <button
          className="primary-button"
          type="button"
          disabled={makingLink}
          onClick={() => void makeLink()}
        >
          <Smartphone size={16} aria-hidden="true" /> {makingLink ? "Making link…" : "Pair another host device"}
        </button>
      ) : null}

      <section className="host-seat-list" aria-labelledby="host-devices-title">
        <div className="host-seat-heading">
          <h3 id="host-devices-title">Active host devices</h3>
          <span className="muted">
            {1 + hostDevices.length} {hostDevices.length === 0 ? "device" : "devices"}
          </span>
        </div>
        <ul>
          <li className="host-seat-row">
            <span className="host-seat-name">Primary host</span>
            {currentHostDeviceId === null ? (
              <span className="host-seat-badge">This device</span>
            ) : (
              <span className="host-seat-phone">Original host device</span>
            )}
          </li>
          {hostDevices.map((device) => {
            const isSelf = device.id === currentHostDeviceId;
            return (
              <li key={device.id} className="host-seat-row">
                <span className="host-seat-name">{device.label}</span>
                {isSelf ? <span className="host-seat-badge">This device</span> : null}
                <span className="host-seat-actions">
                  {isSelf && onLeaveHostDevice ? (
                    <button
                      className="host-seat-action danger"
                      type="button"
                      onClick={onLeaveHostDevice}
                    >
                      Disconnect
                    </button>
                  ) : !isSelf && onRevokeHostDevice ? (
                    <button
                      className="host-seat-action danger"
                      type="button"
                      aria-label={`Remove ${device.label}`}
                      onClick={() => onRevokeHostDevice(device.id)}
                    >
                      Remove
                    </button>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

export function LocalShareButton({ onShare }: { onShare: () => void }) {
  return (
    <button className="share-button" type="button" onClick={onShare}>
      <Share2 size={16} />
      Share game
    </button>
  );
}

export function HostSharingControls({
  recovery,
  room,
  connected,
  roomReady,
  roomUnavailable,
  pending,
  recoveryRequired,
  error,
  open: controlledOpen,
  onOpenChange,
  onClaimHost,
  onEnd,
  onLeaveHostDevice,
  onRetryRecovery,
  onRetryRoom,
  onContinueLocally,
  onCreateNewShare,
  onDecideGuestTransaction,
  onSetJoiningOpen,
  onSetFriendVisibility,
  onRotateInvite,
  onSetWatchLink,
  onRevokeGuest,
  onReleaseSeat,
  onReopenSeat,
  onAssignSeat,
  onSetHostPlayer,
  onCreatePhoneLink,
  onCancelPhoneLink,
  onCreateHostDeviceLink,
  onCancelHostDeviceLink,
  onRevokeHostDevice,
  onSetPeerConfirm,
  onHostAnswerAgreement,
  onResolveBouncedAgreement
}: HostSharingControlsProps) {
  const [confirmation, setConfirmation] = useState<{ token: string | null; rejected?: boolean } | null>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(true);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (!next) setConfirmation(null);
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const [tab, setTab] = useState<ShareTab>("players");
  const { copied, copy } = useCopy();
  const duplicate = room?.controllerStatus === "duplicate";
  const dialogRef = useDialogFocus<HTMLElement>(open, () => setOpen(false));

  const sharingLive = connected && roomReady && room?.status === "active" && !duplicate;
  const statusLabel = recoveryRequired
    ? "Recovery needed"
    : roomUnavailable
      ? "Share unavailable"
      : duplicate
        ? "Another tab"
        : sharingLive
          ? "Sharing live"
          : "Reconnecting";
  const totals = outstandingCounts(room?.status === "active" ? room : null);
  const waitingRequests = totals.requests;
  const needsYou = totals.answer + totals.bounced;
  const waitingPeers = totals.waiting;
  const total = waitingRequests + needsYou + waitingPeers + totals.returned;
  const unresolved = total > 0 || confirmation?.rejected === true;
  const endDisabled = !sharingLive || pending || recoveryRequired;
  async function stopSharing(token?: string) {
    const result = await onEnd(token);
    setConfirmation(result === "review" ? { token: null, rejected: true } : null);
  }
  useEffect(() => {
    if (!open) return;
    const body = dialogRef.current?.querySelector(".share-dialog-body");
    if (body) body.scrollTop = 0;
    dialogRef.current?.focus();
  }, [confirmation, open, dialogRef]);
  const waitingLabel = [
    waitingRequests > 0 ? `${waitingRequests} guest ${waitingRequests === 1 ? "request" : "requests"} waiting` : null,
    needsYou > 0 ? `${needsYou} ${needsYou === 1 ? "entry needs" : "entries need"} you` : null,
    waitingPeers > 0 ? `${waitingPeers} waiting on ${waitingPeers === 1 ? "a player" : "players"}` : null
  ].filter(Boolean).join(", ");

  const roomName = room?.name ?? recovery.roomName;
  const inviteUrl = room?.inviteSecret
    ? createInviteUrl(recovery.publicId, room.inviteSecret)
    : recovery.inviteUrl ?? null;
  const syncedSpectatorSecret = room?.spectatorSecret ?? recovery.spectatorSecret;
  const hostDevices = room?.hostDevices ?? [];
  const currentHostDeviceId = room?.currentHostDeviceId ?? recovery.hostDeviceId ?? null;
  const isPairedHostDevice = currentHostDeviceId !== null;
  const showDevicesTab = Boolean(onCreateHostDeviceLink || hostDevices.length > 0 || isPairedHostDevice);
  const tabs: ShareTab[] = showDevicesTab ? ["players", "watchers", "devices"] : ["players", "watchers"];
  const activeTab: ShareTab = tabs.includes(tab) ? tab : "players";

  return (
    <div className="sharing-controls">
      <button
        className={`share-button ${duplicate ? "is-warning" : "is-active"}`}
        type="button"
        aria-label={waitingLabel ? `${statusLabel}, ${waitingLabel}` : undefined}
        onClick={() => {
          setTab("players");
          setOpen(true);
        }}
      >
        {duplicate ? <TriangleAlert size={16} /> : sharingLive ? <Radio size={16} /> : <WifiOff size={16} />}
        {statusLabel}
        {waitingRequests + needsYou > 0 ? (
          <strong className="notification-count">{waitingRequests + needsYou}</strong>
        ) : waitingPeers > 0 ? (
          <strong className="host-waiting-count">{waitingPeers}</strong>
        ) : null}
      </button>
      {open
        ? createPortal(
            // The header's backdrop-filter would otherwise make this fixed overlay
            // resolve its inset against the header instead of the viewport.
            <div className="drawer-backdrop sharing-backdrop" role="presentation">
              <section
                ref={dialogRef}
                tabIndex={-1}
                className="share-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Share game"
              >
                <div className="drawer-heading">
                  <div>
                    <p className="eyebrow">Realtime sharing</p>
                    <h2>{roomName}</h2>
                  </div>
                  <button className="icon-button" type="button" onClick={() => setOpen(false)} title="Close">
                    <X size={17} />
                  </button>
                </div>

                <div className="share-dialog-body">
                  {roomUnavailable ? (
                    <>
                      <div className="notice notice-warning">
                        <div className="share-recovery-copy">
                          <strong>Shared room unavailable.</strong>
                          <p>
                            {error ?? "The room could not be found on the current deployment."}
                          </p>
                          <p>Your latest accepted game is safe on this device. The old invite will not work.</p>
                        </div>
                      </div>
                      <div className="share-dialog-actions">
                        <button className="primary-button" type="button" onClick={onRetryRoom}>
                          <RefreshCw size={16} /> Retry room
                        </button>
                        <button className="primary-button" type="button" onClick={onCreateNewShare}>
                          <Share2 size={16} /> Create new share
                        </button>
                        <button className="text-button" type="button" onClick={onContinueLocally}>
                          Continue locally
                        </button>
                      </div>
                    </>
                  ) : !roomReady || !room ? (
                    <>
                      <div className="notice notice-warning">
                        {connected ? "Restoring the shared room…" : "Waiting for the shared room connection…"}
                      </div>
                      {error ? <div className="notice notice-warning">{error}</div> : null}
                    </>
                  ) : confirmation ? (
                    <section className="host-needs" role="alert" aria-label="Confirm stop sharing">
                      <h3>Stop sharing?</h3>
                      {!connected ? <p>Reconnect to stop sharing.</p> : duplicate ? <p>Review and take control before stopping sharing.</p> : null}
                      {confirmation.rejected || confirmation.token !== totals.token
                        ? <p>Outstanding transactions changed. Review the updated list before stopping.</p>
                        : error ? <p>{error}</p> : null}
                      {total ? (
                        <>
                          <p>Ending now will reject pending guest requests and cancel unresolved entries. Recorded transactions will stay in your game.</p>
                          <ul>
                            <li>Guest requests ({waitingRequests})</li>
                            <li>Needs approval ({totals.answer})</li>
                            <li>Waiting on players ({waitingPeers})</li>
                            <li>Disputed ({totals.bounced})</li>
                            {totals.returned ? <li>Returned to players ({totals.returned})</li> : null}
                          </ul>
                        </>
                      ) : <p>This ends the room for every phone and can’t be undone. The final game stays saved on this device.</p>}
                      <div className="share-dialog-actions">
                        <button className="primary-button" type="button" disabled={pending} onClick={() => setConfirmation(null)}>{unresolved ? "Review" : "Keep sharing"}</button>
                        <button className="danger-button" type="button" disabled={endDisabled || confirmation.rejected || confirmation.token !== totals.token}
                          onClick={() => void stopSharing(confirmation.token ?? undefined)}>{unresolved ? "End anyway" : "End sharing"}</button>
                      </div>
                    </section>
                  ) : (
                    <>
                      {duplicate ? (
                        <div className="notice notice-warning duplicate-controller-notice" role="alert">
                          <span>Another tab currently controls this room.</span>
                          <button className="primary-button" type="button" onClick={onClaimHost}>
                            Take control here
                          </button>
                        </div>
                      ) : null}
                      {isThisDeviceOnly() ? (
                        <div className="notice notice-warning">
                          Phones can’t open these links: this page is running at “{window.location.hostname}”, which
                          only works on this computer. Open the hosted app here instead, then share.
                        </div>
                      ) : null}
                      {!connected ? <div className="notice notice-warning">Host edits are paused until the room reconnects.</div> : null}
                      {error ? <div className="notice notice-warning">{error}</div> : null}
                      <HostAgreementNeeds
                        room={room}
                        needs={room.needsHost ?? { answer: [], bounced: [] }}
                        hostPlayerId={room.hostPlayerId ?? null}
                        disabled={endDisabled}
                        onDecide={onDecideGuestTransaction}
                        onAnswer={onHostAnswerAgreement}
                        onResolve={onResolveBouncedAgreement}
                      />
                      <div
                        className={`shape-segments share-link-segments ${tabs.length === 3 ? "has-three" : ""}`}
                        role="group"
                        aria-label="Link type"
                      >
                        {tabs.map((option) => (
                          <button
                            key={option}
                            type="button"
                            aria-pressed={activeTab === option}
                            onClick={() => setTab(option)}
                          >
                            {option === "players"
                              ? "Players"
                              : option === "watchers"
                                ? "Watchers"
                                : hostDevices.length > 0
                                  ? `Host (${1 + hostDevices.length})`
                                  : "Host"}
                          </button>
                        ))}
                      </div>
                      {activeTab === "watchers" ? (
                        <WatchLinkPanel
                          publicId={recovery.publicId}
                          roomName={roomName}
                          spectatorSecret={syncedSpectatorSecret}
                          on={room.watchLinkOn === true}
                          currentLinkId={room.watchLinkId}
                          watcherCount={room.watcherCount ?? 0}
                          onSetWatchLink={onSetWatchLink}
                        />
                      ) : activeTab === "devices" ? (
                        <HostDevicesPanel
                          roomName={roomName}
                          hostDevices={hostDevices}
                          currentHostDeviceId={currentHostDeviceId}
                          onCreateHostDeviceLink={onCreateHostDeviceLink}
                          onCancelHostDeviceLink={onCancelHostDeviceLink}
                          onRevokeHostDevice={onRevokeHostDevice}
                          onLeaveHostDevice={onLeaveHostDevice}
                        />
                      ) : (
                        <>
                        {inviteUrl ? (
                          <>
                            <ExpandableQrCode
                              label="Guest invitation QR code"
                              title="Player invite"
                              subtitle={roomName}
                              value={inviteUrl}
                              size={210}
                              level="M"
                              marginSize={2}
                            />
                            <p className="muted">Players scan this with their camera to pick their seat.</p>
                            <label className="invite-link-field">
                              <span>Invite link</span>
                              <span>
                                <input aria-label="Invite link" readOnly value={inviteUrl} />
                                <button className="text-button" type="button" onClick={() => void copy(inviteUrl)}>
                                  <Copy size={15} /> {copied ? "Copied" : "Copy"}
                                </button>
                              </span>
                            </label>
                          </>
                        ) : (
                          <div className="notice notice-warning">
                            This device doesn’t have the player invite link yet. Rotate the invite to share it from here.
                          </div>
                        )}
                        <div className="invite-management-row">
                          <label>
                            <input
                              type="checkbox"
                              checked={room.joiningOpen !== false}
                              onChange={(event) => onSetJoiningOpen(event.currentTarget.checked)}
                            />
                            Accept new guests
                          </label>
                          {inviteUrl && canNativeShare() ? (
                            <button
                              className="text-button"
                              type="button"
                              onClick={() => void nativeShareLink(`Join ${roomName}`, inviteUrl)}
                            >
                              <Share2 size={15} /> Share
                            </button>
                          ) : null}
                          <button className="text-button" type="button" onClick={onRotateInvite}>
                            <RefreshCw size={15} /> Rotate invite
                          </button>
                        </div>
                        {room.peerConfirm !== undefined && onSetPeerConfirm ? (
                          <label className="peer-confirm-toggle">
                            <input
                              type="checkbox"
                              checked={room.peerConfirm}
                              aria-describedby="peer-confirm-help"
                              onChange={(event) => onSetPeerConfirm(event.currentTarget.checked)}
                            />
                            <span>
                              <strong>Players confirm each other</strong>
                              <small id="peer-confirm-help">
                                {room.peerConfirm
                                  ? "Buy-ins and cash-outs are recorded right away; give and buy entries are recorded when the other player agrees. You don’t need to approve."
                                  : "Players send their chips to you as requests to approve."}
                              </small>
                            </span>
                          </label>
                        ) : null}
                        {room.friendProfileLinked ? (
                          <label className="friend-visibility-toggle">
                            <input
                              type="checkbox"
                              checked={room.visibleToFriends}
                              onChange={(event) => onSetFriendVisibility(event.currentTarget.checked)}
                            />
                            Show this room to followers on Home
                          </label>
                        ) : null}
                        <div className="guest-count"><UserRound size={16} /> {room.guestCount} currently online</div>
                        {room.seats ? (
                          <HostSeatList
                            seats={room.seats}
                            hostPlayerId={room.hostPlayerId ?? null}
                            hostNotPlaying={room.hostNotPlaying === true}
                            onReleaseSeat={onReleaseSeat}
                            onReopenSeat={onReopenSeat}
                            onAssignSeat={onAssignSeat}
                            onSetHostPlayer={onSetHostPlayer}
                            onCreatePhoneLink={onCreatePhoneLink}
                            onCancelPhoneLink={onCancelPhoneLink}
                          />
                        ) : null}
                        {(room.guests?.length ?? 0) > 0 ? (() => {
                          const seatedGuestIds = new Set(
                            (room.seats ?? []).flatMap((seat) => (seat.guest ? [seat.guest.id] : []))
                          );
                          const openSeatsForGuests = (room.seats ?? []).filter((seat) => !seat.guest && !seat.isHost);
                          return (
                            <section className="guest-management-list" aria-labelledby="host-phones-title">
                              <div className="host-seat-heading">
                                <h3 id="host-phones-title">Phones</h3>
                                <span className="muted">Revoke removes a phone and frees its seat</span>
                              </div>
                              {room.guests?.map((guest) => {
                                const unseated = !guest.revoked && (room.seats?.length ?? 0) > 0 && !seatedGuestIds.has(guest.id);
                                return (
                                  <div className="guest-management-item" key={guest.id}>
                                    <span className={guest.connected ? "positive" : "muted"}>
                                      {guest.displayName} · {guest.revoked ? "Revoked" : guest.connected ? "Online" : "Away"}
                                      {unseated ? " · No seat" : ""}
                                    </span>
                                    {!guest.revoked ? (
                                      <span className="guest-management-actions">
                                        {unseated && openSeatsForGuests.length > 0 ? (
                                          <select
                                            className="host-seat-move"
                                            aria-label={`Seat ${guest.displayName}’s phone`}
                                            value=""
                                            onChange={(event) => {
                                              const playerId = event.currentTarget.value;
                                              if (playerId) onAssignSeat(guest.id, playerId);
                                            }}
                                          >
                                            <option value="" disabled>
                                              Seat at…
                                            </option>
                                            {openSeatsForGuests.map((seat) => (
                                              <option key={seat.playerId} value={seat.playerId}>
                                                {seat.name}
                                              </option>
                                            ))}
                                          </select>
                                        ) : null}
                                        <button className="text-button danger" type="button" onClick={() => onRevokeGuest(guest.id)}>
                                          Revoke
                                        </button>
                                      </span>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </section>
                          );
                        })() : null}
                        </>
                      )}
                      <div className="share-dialog-actions">
                        {isPairedHostDevice && onLeaveHostDevice && !recoveryRequired ? (
                          <button className="text-button" type="button" onClick={onLeaveHostDevice}>
                            <LogOut size={15} /> Disconnect device
                          </button>
                        ) : null}
                        {recoveryRequired ? (
                          <button className="primary-button" type="button" onClick={async () => {
                            if (await onRetryRecovery() === "review") setConfirmation({ token: null, rejected: true });
                          }}>
                            <RefreshCw size={16} /> Retry final sync
                          </button>
                        ) : (
                          <button
                            className="danger-button"
                            type="button"
                            disabled={endDisabled}
                            onClick={() => setConfirmation({ token: totals.token })}
                          >
                            <StopCircle size={16} /> {pending ? "Finishing…" : "Stop sharing"}
                          </button>
                        )}
                      </div>
                      <p className="muted">Build {APP_BUILD}</p>
                    </>
                  )}
                </div>
              </section>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

/**
 * Compact Share QR button + modal for guests and watchers so any phone at the
 * table can display the player invite QR (when joining is open) or watch QR
 * (when enabled), and tap to enlarge it fullscreen.
 */
export function RoomQrShareButton({
  roomName,
  inviteUrl,
  watchUrl
}: {
  roomName: string;
  inviteUrl?: string | null;
  watchUrl?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"players" | "watchers">(() => (inviteUrl ? "players" : "watchers"));
  const { copied, copy } = useCopy();
  const dialogRef = useDialogFocus<HTMLElement>(open, () => setOpen(false));

  if (!inviteUrl && !watchUrl) return null;
  const activeTab: "players" | "watchers" =
    tab === "players" && inviteUrl ? "players" : watchUrl ? "watchers" : "players";
  const activeUrl = activeTab === "players" ? inviteUrl : watchUrl;
  const hasBoth = Boolean(inviteUrl && watchUrl);

  return (
    <>
      <button
        className="text-button room-qr-share-button"
        type="button"
        onClick={() => {
          setTab(inviteUrl ? "players" : "watchers");
          setOpen(true);
        }}
      >
        <QrCodeIcon size={15} aria-hidden="true" /> Share QR
      </button>
      {open && activeUrl && typeof document !== "undefined"
        ? createPortal(
            <div
              className="drawer-backdrop sharing-backdrop"
              role="presentation"
              {...backdropCloseProps(() => setOpen(false))}
            >
              <section
                ref={dialogRef}
                tabIndex={-1}
                className="share-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="Share room QR code"
              >
                <div className="drawer-heading">
                  <div>
                    <p className="eyebrow">Share room</p>
                    <h2>{roomName}</h2>
                  </div>
                  <button className="icon-button" type="button" onClick={() => setOpen(false)} title="Close">
                    <X size={17} />
                  </button>
                </div>
                <div className="share-dialog-body">
                  {hasBoth ? (
                    <div className="shape-segments share-link-segments" role="group" aria-label="Share link type">
                      <button
                        type="button"
                        aria-pressed={activeTab === "players"}
                        onClick={() => setTab("players")}
                      >
                        Players
                      </button>
                      <button
                        type="button"
                        aria-pressed={activeTab === "watchers"}
                        onClick={() => setTab("watchers")}
                      >
                        Watchers
                      </button>
                    </div>
                  ) : null}
                  <ExpandableQrCode
                    label={activeTab === "players" ? "Guest invitation QR code" : "Watch link QR code"}
                    title={activeTab === "players" ? "Player invite" : "Watch link"}
                    subtitle={roomName}
                    value={activeUrl}
                    size={210}
                    level="M"
                    marginSize={2}
                  />
                  <p className="muted">
                    {activeTab === "players"
                      ? "Players scan this with their camera to join and pick their seat."
                      : "Watchers scan this to follow the game live, read-only."}
                  </p>
                  <label className="invite-link-field">
                    <span>{activeTab === "players" ? "Invite link" : "Watch link"}</span>
                    <span>
                      <input
                        aria-label={activeTab === "players" ? "Invite link" : "Watch link"}
                        readOnly
                        value={activeUrl}
                      />
                      <button className="text-button" type="button" onClick={() => void copy(activeUrl)}>
                        <Copy size={15} /> {copied ? "Copied" : "Copy"}
                      </button>
                    </span>
                  </label>
                  {canNativeShare() ? (
                    <div className="share-dialog-actions">
                      <button
                        className="primary-button"
                        type="button"
                        onClick={() =>
                          void nativeShareLink(
                            activeTab === "players" ? `Join ${roomName}` : `${roomName} (watch live)`,
                            activeUrl
                          )
                        }
                      >
                        <Share2 size={15} /> Share link
                      </button>
                    </div>
                  ) : null}
                  <p className="muted">Build {APP_BUILD}</p>
                </div>
              </section>
            </div>,
            document.body
          )
        : null}
    </>
  );
}

export function GuestSessionControls({
  connected,
  ended,
  displayName,
  seatName,
  roomName,
  inviteUrl,
  watchUrl,
  hostProfile,
  followingHost,
  onFollowHost,
  onLeave,
  savableGame
}: {
  connected: boolean;
  ended: boolean;
  displayName: string;
  /** The guest's seat's player name, while they hold a seat. */
  seatName?: string;
  roomName?: string;
  /** Active player invite URL when the room is open to new guests. */
  inviteUrl?: string | null;
  /** Active watch link URL when the watch link is turned on. */
  watchUrl?: string | null;
  hostProfile?: { friendCode: string; displayName: string } | null;
  followingHost?: boolean;
  onFollowHost?: () => void;
  onLeave: () => void;
  /** The room's game and when it closed, offered for saving once the room has ended (null when a later room of it was joined). */
  savableGame?: { state: GameState; closedAt: number } | null;
}) {
  return (
    <div className="guest-session-controls">
      <span className="guest-session-status">{ended
          ? "Session ended"
          : !connected
            ? "Reconnecting"
            : seatName
              ? `Playing as ${seatName}`
              : `Viewing as ${displayName}`}</span>
      <RoomQrShareButton
        roomName={roomName ?? "Poker Night"}
        inviteUrl={inviteUrl}
        watchUrl={watchUrl}
      />
      {hostProfile ? (
        <button className="text-button" type="button" disabled={followingHost} onClick={onFollowHost}>
          <UserRound size={15} /> {followingHost ? `Following ${hostProfile.displayName}` : `Follow ${hostProfile.displayName}`}
        </button>
      ) : null}
      {ended && savableGame ? <SaveSharedGameButton compact {...savableGame} /> : null}
      <button className="text-button guest-leave-button" type="button" onClick={onLeave}>Leave</button>
    </div>
  );
}
