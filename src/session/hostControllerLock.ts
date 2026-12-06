import { useEffect, useRef, useState } from "react";

type HostControllerLockOptions = {
  /** Stable key for the hosted room + host device (e.g. `${publicId}:${hostDeviceId ?? "primary"}`), or null when not hosting. */
  roomKey: string | null;
  /** True while this tab is connected to an active hosted room and its snapshot is ready. */
  ready: boolean;
  /** Current server-reported controller status for this tab, or null before the first snapshot. */
  controllerStatus: "active" | "duplicate" | null;
  /** Claims host control for this tab's controllerId. */
  onAutoClaim: () => Promise<void>;
};

export function hostControllerLockName(roomKey: string): string {
  return `poker-tracker:host-controller:${roomKey}`;
}

function getLockManager(): LockManager | null {
  if (typeof navigator === "undefined") return null;
  const locks = navigator.locks;
  return locks && typeof locks.request === "function" ? locks : null;
}

/**
 * Coordinates single-tab host control within a browser using the Web Locks API:
 *
 * 1. While this tab is the active controller, it holds an exclusive Web Lock
 *    for the hosted room + host device. If the tab closes, crashes, or is
 *    evicted by mobile Safari / PWA restart, the browser releases the lock
 *    automatically.
 * 2. When a freshly opened visible tab lands in `duplicate` status (e.g. after
 *    a mobile tab reload, PWA relaunch, or deploy that cleared sessionStorage
 *    while localStorage kept the hosted room), it probes the lock with
 *    `ifAvailable: true`. If no other live tab in this browser holds it, this
 *    tab automatically reclaims control once. If another live tab still holds
 *    the lock — or if this tab was previously active and another tab took over
 *    — it stays in `duplicate` mode and leaves the manual takeover UI up.
 */
export function useHostControllerLock({
  roomKey,
  ready,
  controllerStatus,
  onAutoClaim
}: HostControllerLockOptions) {
  const onAutoClaimRef = useRef(onAutoClaim);
  onAutoClaimRef.current = onAutoClaim;

  // Tracks whether this tab has already held active control for the current room,
  // so a tab displaced by another tab taking control never steals it back.
  const lastRoomKeyRef = useRef<string | null>(roomKey);
  const currentRoomKeyRef = useRef<string | null>(roomKey);
  const controllerStatusRef = useRef(controllerStatus);
  const mountedRef = useRef(true);
  const activeRoomKeyRef = useRef<string | null>(null);
  const autoClaimedRoomKeyRef = useRef<string | null>(null);

  currentRoomKeyRef.current = roomKey;
  controllerStatusRef.current = controllerStatus;

  if (lastRoomKeyRef.current !== roomKey) {
    lastRoomKeyRef.current = roomKey;
    activeRoomKeyRef.current = null;
    autoClaimedRoomKeyRef.current = null;
  }

  // Mark as having been active as soon as the server confirms this tab controls the room.
  if (roomKey && controllerStatus === "active") {
    activeRoomKeyRef.current = roomKey;
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden"
  );

  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  // Hold the exclusive Web Lock while this tab is the active controller.
  useEffect(() => {
    if (!roomKey || controllerStatus !== "active") return;
    const locks = getLockManager();
    if (!locks) return;

    const controller = new AbortController();
    let releaseLock: (() => void) | null = null;
    let disposed = false;

    void locks
      .request(
        hostControllerLockName(roomKey),
        { mode: "exclusive", signal: controller.signal },
        () =>
          new Promise<void>((resolve) => {
            if (disposed) {
              resolve();
              return;
            }
            releaseLock = resolve;
          })
      )
      .catch(() => {
        // AbortError when releasing a queued request before acquisition is expected.
      });

    return () => {
      disposed = true;
      if (releaseLock) {
        releaseLock();
      } else {
        controller.abort();
      }
    };
  }, [roomKey, controllerStatus]);

  // On a fresh visible tab that starts in duplicate status, reclaim automatically if no live tab holds the lock.
  useEffect(() => {
    if (!roomKey || !ready || controllerStatus !== "duplicate" || !visible) return;
    if (activeRoomKeyRef.current === roomKey) return;
    if (autoClaimedRoomKeyRef.current === roomKey) return;

    const locks = getLockManager();
    if (!locks) return;

    void locks
      .request(
        hostControllerLockName(roomKey),
        { mode: "exclusive", ifAvailable: true },
        async (lock) => {
          if (
            !lock ||
            !mountedRef.current ||
            currentRoomKeyRef.current !== roomKey ||
            controllerStatusRef.current !== "duplicate" ||
            activeRoomKeyRef.current === roomKey ||
            autoClaimedRoomKeyRef.current === roomKey
          ) {
            return;
          }
          autoClaimedRoomKeyRef.current = roomKey;
          await onAutoClaimRef.current();
        }
      )
      .catch(() => {
        // Ignore lock errors; the manual "Take control here" banner remains available.
      });
  }, [roomKey, ready, controllerStatus, visible]);
}
