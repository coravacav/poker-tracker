import { Bell, BellRing, CheckCheck, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Player } from "../domain/pokerTypes";
import type { SharedActivity, SharedNotification } from "../session/types";
import type { TransactionAlertsControl } from "../session/useTransactionNotifications";
import { useDialogFocus } from "./useDialogFocus";

type SharedNotificationsProps = {
  activity: SharedActivity;
  players: Player[];
  onMarkRead: () => void;
  guest?: boolean;
  alerts?: TransactionAlertsControl;
};

type ActivityFilter = "all" | "mine";

function notificationTime(createdAt: number): string {
  return new Date(createdAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit"
  });
}

function affectedPlayerNames(notification: SharedNotification, players: Player[]): string[] {
  return notification.playerIds
    .map((playerId) => players.find((player) => player.id === playerId)?.name)
    .filter((name): name is string => !!name);
}

function alertStatusCopy(alerts: TransactionAlertsControl): string {
  const who = alerts.seatName ?? "you";
  if (!alerts.enabled) {
    return `Get notified for transactions involving ${who}.`;
  }
  if (alerts.deliveryMode === "push") {
    return `Push alerts on for ${who} — works even when closed.`;
  }
  if (alerts.deliveryMode === "browser") {
    return `Alerts on for ${who} while this tab is open.`;
  }
  return `In-app alerts on for ${who}.`;
}

export function SharedNotifications({
  activity,
  players,
  onMarkRead,
  guest = false,
  alerts
}: SharedNotificationsProps) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const unreadCount = activity.unreadNotificationCount;
  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useDialogFocus<HTMLElement>(open, () => setOpen(false));
  const seatPlayerId = alerts?.seatPlayerId ?? null;
  const activeFilter: ActivityFilter = seatPlayerId ? filter : "all";
  const visibleNotifications =
    activeFilter === "mine" && seatPlayerId
      ? activity.notifications.filter((notification) => notification.playerIds.includes(seatPlayerId))
      : activity.notifications;
  const alertsActive = Boolean(alerts?.enabled && alerts.canEnable);

  // A press anywhere outside the button and panel closes the panel.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target;
      if (target instanceof Node && containerRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  return (
    <div className="shared-notifications" ref={containerRef}>
      <button
        className={`notification-button ${open ? "is-active" : ""} ${alertsActive ? "has-alerts-on" : ""}`}
        type="button"
        aria-expanded={open}
        aria-label={unreadCount > 0 ? `${unreadCount} unread shared notifications` : "Shared notifications"}
        onClick={() => setOpen((current) => !current)}
      >
        {alertsActive ? <BellRing size={16} /> : <Bell size={16} />}
        <span>Activity</span>
        {unreadCount > 0 ? <strong className="notification-count">{unreadCount > 99 ? "99+" : unreadCount}</strong> : null}
      </button>

      {open ? (
        <section
          ref={panelRef}
          tabIndex={-1}
          className="notification-popover"
          role="dialog"
          aria-label="Shared notifications"
        >
          <div className="notification-heading">
            <div>
              <p className="eyebrow">Shared room</p>
              <h2>Activity</h2>
            </div>
            <button
              className="icon-button"
              type="button"
              aria-label="Close shared notifications"
              title="Close"
              onClick={() => setOpen(false)}
            >
              <X size={16} />
            </button>
          </div>

          {alerts ? (
            <div className="notification-alerts-card">
              <div className="notification-alerts-row">
                <div className="notification-alerts-copy">
                  <strong>My transaction alerts</strong>
                  <p className="muted">
                    {alerts.canEnable
                      ? alertStatusCopy(alerts)
                      : !alerts.seatPlayerId
                        ? guest
                          ? "Pick your seat to get alerts for transactions involving you."
                          : "Pick your seat (“This is me”) in Share to get alerts for your transactions."
                        : "Alerts are available while the room is active."}
                  </p>
                </div>
                {alerts.canEnable ? (
                  <button
                    className={`notification-alerts-toggle ${alerts.enabled ? "is-on" : ""}`}
                    type="button"
                    aria-pressed={alerts.enabled}
                    disabled={alerts.pending}
                    onClick={() => void alerts.toggleAlerts()}
                  >
                    {alerts.pending ? "Saving…" : alerts.enabled ? "Turn off" : "Turn on"}
                  </button>
                ) : null}
              </div>
              {alerts.enabled && alerts.canEnable && alerts.permission === "denied" ? (
                <p className="notification-alerts-hint">
                  Browser notifications are blocked in your settings; showing in-app alerts instead.
                </p>
              ) : null}
              {alerts.enabled &&
              alerts.canEnable &&
              alerts.deliveryMode !== "push" &&
              alerts.iosNeedsHomeScreen ? (
                <p className="notification-alerts-hint">
                  Add this app to your Home Screen for push alerts when the app is closed.
                </p>
              ) : null}
              {alerts.error ? <p className="notification-alerts-error">{alerts.error}</p> : null}
            </div>
          ) : null}

          <div className="notification-toolbar">
            {seatPlayerId ? (
              <div className="notification-filter" role="group" aria-label="Filter activity">
                <button
                  type="button"
                  className={activeFilter === "all" ? "is-active" : ""}
                  aria-pressed={activeFilter === "all"}
                  onClick={() => setFilter("all")}
                >
                  All
                </button>
                <button
                  type="button"
                  className={activeFilter === "mine" ? "is-active" : ""}
                  aria-pressed={activeFilter === "mine"}
                  onClick={() => setFilter("mine")}
                >
                  Involving me
                </button>
              </div>
            ) : (
              <span className="muted">
                {unreadCount > 0 ? `${unreadCount} unread` : "All caught up"}
              </span>
            )}
            <button
              className="text-button"
              type="button"
              disabled={unreadCount === 0}
              onClick={onMarkRead}
            >
              <CheckCheck size={15} /> Mark read
            </button>
          </div>

          <div className="notification-list">
            {visibleNotifications.length === 0 ? (
              <p className="muted notification-empty">
                {activeFilter === "mine"
                  ? "No transactions involving you yet."
                  : "Transfers, cash-outs, and corrections will appear here."}
              </p>
            ) : (
              visibleNotifications.map((notification) => {
                const names = affectedPlayerNames(notification, players);
                return (
                  <article
                    className={`notification-item ${notification.read ? "is-read" : "is-unread"}`}
                    key={notification.id}
                  >
                    <div className="notification-item-heading">
                      <strong>{notification.title}</strong>
                      <time dateTime={new Date(notification.createdAt).toISOString()}>
                        {notificationTime(notification.createdAt)}
                      </time>
                    </div>
                    <p>{notification.summary}</p>
                    <div className="notification-item-meta">
                      {names.length > 0 ? <span>{names.join(" · ")}</span> : null}
                      {!notification.read ? <span className="notification-new">New</span> : null}
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
