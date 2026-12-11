import {
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  Smartphone,
  TriangleAlert,
  Tv,
  WifiOff,
  ZoomIn,
  ZoomOut
} from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Dispatch } from "react";
import {
  CINEMATIC_ZOOM_STEP,
  MAX_CINEMATIC_USER_ZOOM,
  MIN_CINEMATIC_USER_ZOOM,
  clampCinematicUserZoom,
  computeCinematicLayout
} from "../../domain/cinematicLayout";
import type { GameState, PlayerId } from "../../domain/pokerTypes";
import { getSeatSlots } from "../../domain/tableLayout";
import type { HostDevice, SharedActivity } from "../../session/types";
import type { GameAction } from "../../state/gameReducer";
import { useFormatCurrency } from "../CurrencyContext";
import { PokerTable } from "../PokerTable";
import type { LedgerOverview } from "./useLedgerOverview";

type CinematicTableViewProps = {
  state: GameState;
  dispatch: Dispatch<GameAction>;
  title?: string;
  activePlayers: LedgerOverview["activePlayers"];
  bankSummary: LedgerOverview["bankSummary"];
  cashedOutPlayerIds: LedgerOverview["cashOutOverview"]["completedPlayerIds"];
  imbalanceCents: number;
  summaryByPlayerId: LedgerOverview["summaryByPlayerId"];
  settlementReady: boolean;
  sharedActivity?: SharedActivity;
  remoteHostDevices?: HostDevice[];
  connected?: boolean;
  duplicateController?: boolean;
  onClaimHost?: () => void;
  sessionNotice?: string | null;
  onCompactViewChange: (compactView: boolean) => void;
  onExitCinematic: () => void;
  onOpenSettlement: () => void;
};

const refuseTransaction = () => false;
const SEAT_HIGHLIGHT_MS = 1_800;

function formatEventTime(createdAt: number): string {
  return new Date(createdAt).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit"
  });
}

function canUseFullscreen(): boolean {
  if (typeof document === "undefined") return false;
  return (
    Boolean(document.fullscreenEnabled) &&
    typeof document.documentElement?.requestFullscreen === "function"
  );
}

/** Keeps the laptop/TV display awake while the table display is up. */
function useScreenWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
    const wakeLock = (
      navigator as Navigator & {
        wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
      }
    ).wakeLock;
    if (!wakeLock) return;

    let released = false;
    let sentinel: { release: () => Promise<void> } | null = null;

    async function acquire() {
      if (released || document.visibilityState === "hidden") return;
      try {
        sentinel = await wakeLock!.request("screen");
        if (released) {
          await sentinel.release().catch(() => undefined);
          sentinel = null;
        }
      } catch {
        // Wake lock is best-effort (battery saver, unsupported browsers, or background tabs).
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void acquire();
    };

    void acquire();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (sentinel) void sentinel.release().catch(() => undefined);
    };
  }, [active]);
}

/** Tracks which seats just changed balance or cashed-out status so they pulse briefly on screen. */
function useRecentlyUpdatedSeats(
  activePlayers: LedgerOverview["activePlayers"],
  summaryByPlayerId: LedgerOverview["summaryByPlayerId"],
  cashedOutPlayerIds: ReadonlySet<PlayerId>
): ReadonlySet<PlayerId> {
  const [updatedIds, setUpdatedIds] = useState<Set<PlayerId>>(() => new Set());
  const prevSnapshotsRef = useRef<Map<PlayerId, string> | null>(null);
  const timersRef = useRef<Map<PlayerId, number>>(new Map());

  useEffect(() => {
    const nextSnapshots = new Map<PlayerId, string>();
    for (const player of activePlayers) {
      const net = summaryByPlayerId.get(player.id)?.netCents ?? 0;
      const cashed = cashedOutPlayerIds.has(player.id) ? 1 : 0;
      nextSnapshots.set(player.id, `${net}:${cashed}`);
    }

    const prev = prevSnapshotsRef.current;
    prevSnapshotsRef.current = nextSnapshots;
    if (!prev) return;

    const changed: PlayerId[] = [];
    for (const [playerId, snapshot] of nextSnapshots) {
      const prior = prev.get(playerId);
      if (prior !== undefined && prior !== snapshot) {
        changed.push(playerId);
      }
    }
    if (changed.length === 0) return;

    setUpdatedIds((current) => {
      const next = new Set(current);
      for (const id of changed) next.add(id);
      return next;
    });

    for (const id of changed) {
      const existing = timersRef.current.get(id);
      if (existing !== undefined) window.clearTimeout(existing);
      const timer = window.setTimeout(() => {
        timersRef.current.delete(id);
        setUpdatedIds((current) => {
          if (!current.has(id)) return current;
          const next = new Set(current);
          next.delete(id);
          return next;
        });
      }, SEAT_HIGHLIGHT_MS);
      timersRef.current.set(id, timer);
    }
  }, [activePlayers, summaryByPlayerId, cashedOutPlayerIds]);

  useEffect(() => {
    return () => {
      for (const timer of timersRef.current.values()) {
        window.clearTimeout(timer);
      }
      timersRef.current.clear();
    };
  }, []);

  return updatedIds;
}

/**
 * Full-bleed, zoomed-in table presentation for a host PC/TV being controlled
 * remotely from a paired phone (or toggled manually on desktop).
 */
export function CinematicTableView({
  state,
  dispatch,
  title,
  activePlayers,
  bankSummary,
  cashedOutPlayerIds,
  imbalanceCents,
  summaryByPlayerId,
  settlementReady,
  sharedActivity,
  remoteHostDevices = [],
  connected = true,
  duplicateController = false,
  onClaimHost,
  sessionNotice,
  onCompactViewChange,
  onExitCinematic,
  onOpenSettlement
}: CinematicTableViewProps) {
  const formatCurrency = useFormatCurrency();
  const stageRef = useRef<HTMLElement | null>(null);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window === "undefined" ? 1280 : Math.max(320, window.innerWidth - 48),
    height: typeof window === "undefined" ? 720 : Math.max(240, window.innerHeight - 136)
  }));
  const [userZoom, setUserZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== "undefined" && Boolean(document.fullscreenElement)
  );
  const fullscreenSupported = canUseFullscreen();

  useScreenWakeLock(true);

  const updatedPlayerIds = useRecentlyUpdatedSeats(
    activePlayers,
    summaryByPlayerId,
    cashedOutPlayerIds
  );

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const measure = () => {
      const width = stage.clientWidth > 0 ? stage.clientWidth : window.innerWidth - 48;
      const height = stage.clientHeight > 0 ? stage.clientHeight : window.innerHeight - 136;
      setStageSize((current) =>
        current.width === width && current.height === height ? current : { width, height }
      );
    };

    measure();
    window.addEventListener("resize", measure);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(stage);

    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!fullscreenSupported) return;
    const onFullscreenChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, [fullscreenSupported]);

  // Keyboard zoom shortcuts (+, -, 0) for quick TV/monitor tuning.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (event.key === "+" || event.key === "=") {
        setUserZoom((current) => clampCinematicUserZoom(current + CINEMATIC_ZOOM_STEP));
      } else if (event.key === "-") {
        setUserZoom((current) => clampCinematicUserZoom(current - CINEMATIC_ZOOM_STEP));
      } else if (event.key === "0") {
        setUserZoom(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const seatSlots = useMemo(
    () => getSeatSlots(state.settings.tableShape, state.settings.tableSeatPlacements),
    [state.settings.tableSeatPlacements, state.settings.tableShape]
  );

  const layout = useMemo(
    () =>
      computeCinematicLayout({
        containerWidth: Math.max(320, stageSize.width - 28),
        containerHeight: Math.max(240, stageSize.height - 20),
        seatSlots,
        tableShape: state.settings.tableShape,
        userZoom
      }),
    [stageSize.width, stageSize.height, seatSlots, state.settings.tableShape, userZoom]
  );

  const latestEvent = useMemo(
    () => sharedActivity?.events.find((event) => event.kind !== "game") ?? null,
    [sharedActivity?.events]
  );

  const displayTitle = title ?? (state.settings.gameName.trim() || "Poker Tracker");
  const controllerLabel =
    remoteHostDevices.length === 1
      ? `Controlled by ${remoteHostDevices[0]!.label}`
      : remoteHostDevices.length > 1
        ? `Controlled by ${remoteHostDevices.length} devices`
        : "Table view";
  const showFooter = latestEvent !== null || state.settings.chipDenominations.length > 0;
  const zoomPercent = Math.round(userZoom * 100);

  async function toggleFullscreen() {
    if (!fullscreenSupported) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      // Fullscreen requests can be rejected by browser policies.
    }
  }

  return (
    <div className="cinematic-shell" data-testid="cinematic-table-view">
      <header className="cinematic-hud">
        <div className="cinematic-hud-brand">
          <h1 title={displayTitle}>{displayTitle}</h1>
          {duplicateController ? (
            <span className="cinematic-status-pill is-warning" role="status">
              <TriangleAlert size={14} aria-hidden="true" />
              <span>Another tab controls this room</span>
              {onClaimHost ? (
                <button type="button" className="cinematic-inline-action" onClick={onClaimHost}>
                  Take control
                </button>
              ) : null}
            </span>
          ) : !connected ? (
            <span className="cinematic-status-pill is-warning" role="status">
              <WifiOff size={14} aria-hidden="true" />
              <span>Reconnecting…</span>
            </span>
          ) : (
            <span className="cinematic-status-pill is-live" role="status">
              <span className="cinematic-live-dot" aria-hidden="true" />
              {remoteHostDevices.length > 0 ? (
                <Smartphone size={14} aria-hidden="true" />
              ) : (
                <Tv size={14} aria-hidden="true" />
              )}
              <span>{controllerLabel}</span>
            </span>
          )}
        </div>

        <div className="cinematic-hud-actions">
          {settlementReady ? (
            <button
              type="button"
              className="cinematic-pill-button is-highlight"
              onClick={onOpenSettlement}
            >
              View Settlement
            </button>
          ) : null}

          <div className="cinematic-zoom-group" role="group" aria-label="Table zoom">
            <button
              type="button"
              aria-label="Zoom out table"
              title="Zoom out (-)"
              disabled={userZoom <= MIN_CINEMATIC_USER_ZOOM}
              onClick={() =>
                setUserZoom((current) => clampCinematicUserZoom(current - CINEMATIC_ZOOM_STEP))
              }
            >
              <ZoomOut size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cinematic-zoom-readout"
              aria-label="Reset table zoom"
              title="Reset zoom to fit (0)"
              onClick={() => setUserZoom(1)}
            >
              {zoomPercent === 100 ? "Fit" : `${zoomPercent}%`}
            </button>
            <button
              type="button"
              aria-label="Zoom in table"
              title="Zoom in (+)"
              disabled={userZoom >= MAX_CINEMATIC_USER_ZOOM}
              onClick={() =>
                setUserZoom((current) => clampCinematicUserZoom(current + CINEMATIC_ZOOM_STEP))
              }
            >
              <ZoomIn size={15} aria-hidden="true" />
            </button>
          </div>

          {fullscreenSupported ? (
            <button
              type="button"
              className="cinematic-pill-button cinematic-icon-pill"
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              onClick={() => void toggleFullscreen()}
            >
              {isFullscreen ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}
            </button>
          ) : null}

          <button
            type="button"
            className="cinematic-pill-button"
            aria-label="Show host controls"
            onClick={onExitCinematic}
          >
            <SlidersHorizontal size={15} aria-hidden="true" />
            <span>Controls</span>
          </button>
        </div>
      </header>

      {sessionNotice ? (
        <div className="cinematic-notice" role="status">
          {sessionNotice}
        </div>
      ) : null}

      <section ref={stageRef} className="cinematic-stage" aria-label="Poker table">
        <PokerTable
          activePlayers={activePlayers}
          bankBalanceCents={bankSummary.balanceCents}
          cashedOutPlayerIds={cashedOutPlayerIds}
          cinematic
          cinematicScale={layout.scale}
          cinematicTableSize={{ width: layout.tableWidth, height: layout.tableHeight }}
          defaultBuyInCents={state.settings.defaultBuyInCents}
          dispatch={dispatch}
          feltCenter={
            <div className="cinematic-felt-center">
              <span className="cinematic-pot-label">In play</span>
              <strong className="cinematic-pot-amount">
                {formatCurrency(bankSummary.balanceCents)}
              </strong>
              <span className="cinematic-pot-meta">
                {activePlayers.length} {activePlayers.length === 1 ? "player" : "players"}
                {state.settings.defaultBuyInCents > 0
                  ? ` · ${formatCurrency(state.settings.defaultBuyInCents, { trimWholeCents: true })} buy-in`
                  : ""}
              </span>
              {imbalanceCents !== 0 ? (
                <span className="cinematic-pot-imbalance">
                  <TriangleAlert size={13} aria-hidden="true" />
                  Imbalance {formatCurrency(imbalanceCents)}
                </span>
              ) : null}
            </div>
          }
          hideActions
          layoutEditing={false}
          onAddTransaction={refuseTransaction}
          onCompactViewChange={onCompactViewChange}
          readOnly
          summaryByPlayerId={summaryByPlayerId}
          tableSeatPlacements={state.settings.tableSeatPlacements}
          tableShape={state.settings.tableShape}
          updatedPlayerIds={updatedPlayerIds}
        />
      </section>

      {showFooter ? (
        <footer className="cinematic-footer">
          {latestEvent ? (
            <div key={latestEvent.id} className="cinematic-ticker" aria-live="polite">
              <span className="cinematic-ticker-dot" aria-hidden="true" />
              <span className="cinematic-ticker-summary">{latestEvent.summary}</span>
              <time dateTime={new Date(latestEvent.createdAt).toISOString()}>
                {formatEventTime(latestEvent.createdAt)}
              </time>
            </div>
          ) : (
            <div />
          )}

          {state.settings.chipDenominations.length > 0 ? (
            <section className="cinematic-chip-strip" aria-label="Chip values">
              {state.settings.chipDenominations.map((denomination) => (
                <span
                  key={denomination.id}
                  className="cinematic-chip-pill"
                  title={`${denomination.label}: ${formatCurrency(denomination.valueCents, { trimWholeCents: true })}`}
                >
                  <span
                    className="cinematic-chip-dot"
                    style={{ backgroundColor: denomination.colorHex }}
                    aria-hidden="true"
                  />
                  <span>{formatCurrency(denomination.valueCents, { trimWholeCents: true })}</span>
                </span>
              ))}
            </section>
          ) : null}
        </footer>
      ) : null}
    </div>
  );
}
