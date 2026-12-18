import { BellRing, Tv, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, ReactNode } from "react";
import { AppShell, type AppMode } from "./AppShell";
import { CurrencyProvider } from "./CurrencyContext";
import { LazyBoundary, lazyWithPreload } from "./lazyComponent";
import { SharedNotifications } from "./SharedNotifications";
import type { GameState, Transaction } from "../domain/pokerTypes";
import { formatCurrency } from "../domain/money";
import { buyInToAllConfirmation } from "../domain/quickEntry";
import { describeRecentTransactionAction } from "../domain/recentTransactionAction";
import { validateTransaction } from "../domain/validation";
import type { HostDevice, RoomHistoryProjection, SharedActivity } from "../session/types";
import type { TransactionAlertsControl } from "../session/useTransactionNotifications";
import type { GameAction } from "../state/gameReducer";
import { createId } from "../state/seedGame";
import type { GuestSeatControls } from "./gameApp/GuestSeatPrompt";
import { LazyHandsCheatSheetDrawer } from "./gameApp/lazyHandsCheatSheet";
import { waitingOnMeCount } from "./guestPlay/agreementText";
import { createChipsRequestIds } from "./guestPlay/chipsRequestIds";
import type { ChipsDraft, PeerGuestControls } from "./guestPlay/types";
import { useLedgerOverview } from "./gameApp/useLedgerOverview";

// Every mode, guest tab, and drawer loads as a separate chunk, so Home paints
// without the table and drag code. Play is preloaded as soon as a game screen
// is coming (see preloadPlayMode); the rest once the browser is idle.
const PlayMode = lazyWithPreload(() => import("./gameApp/PlayMode").then((module) => module.PlayMode));
const CinematicTableView = lazyWithPreload(() =>
  import("./gameApp/CinematicTableView").then((module) => module.CinematicTableView)
);
const SetupMode = lazyWithPreload(() => import("./gameApp/SetupMode").then((module) => module.SetupMode));
const CashOutMode = lazyWithPreload(() => import("./CashOutMode").then((module) => module.CashOutMode));
const SettleMode = lazyWithPreload(() => import("./gameApp/SettleMode").then((module) => module.SettleMode));
const AuditDrawer = lazyWithPreload(() => import("./gameApp/AuditDrawer").then((module) => module.AuditDrawer));
const TransactionDrawer = lazyWithPreload(() =>
  import("./gameApp/TransactionDrawer").then((module) => module.TransactionDrawer)
);
const GuestTableTab = lazyWithPreload(() =>
  import("./guestPlay/GuestTableTab").then((module) => module.GuestTableTab)
);
const ChipsTab = lazyWithPreload(() =>
  import("./guestPlay/ChipsTab").then((module) => module.ChipsTab)
);
const InboxTab = lazyWithPreload(() =>
  import("./guestPlay/InboxTab").then((module) => module.InboxTab)
);

/** Loads every lazily split game surface so switching to it never waits. */
export function preloadGameApp(): Promise<unknown> {
  return Promise.all(
    [
      PlayMode,
      CinematicTableView,
      SetupMode,
      CashOutMode,
      SettleMode,
      AuditDrawer,
      LazyHandsCheatSheetDrawer,
      TransactionDrawer,
      GuestTableTab,
      ChipsTab,
      InboxTab
    ].map((surface) => surface.preload())
  );
}

/** Starts loading Play, the main screen of every game; safe to call repeatedly. */
export function preloadPlayMode(): Promise<unknown> {
  return Promise.all([PlayMode.preload(), CinematicTableView.preload()]);
}

function modeFallback(label: string) {
  return <p className="muted" role="status">Loading {label}…</p>;
}

type GameAppProps = {
  state: GameState;
  dispatch: Dispatch<GameAction>;
  forcedReadOnly: boolean;
  hostingSharedRoom?: boolean;
  /** Whether the zoomed cinematic table display can be shown (active shared room, not recovery/ended). */
  cinematicAvailable?: boolean;
  /** Paired host devices controlling this primary host PC remotely (triggers cinematic table view). */
  remoteHostDevices?: HostDevice[];
  roomConnected?: boolean;
  duplicateController?: boolean;
  onClaimHost?: () => void;
  syncPending?: boolean;
  guest: boolean;
  /** A guest's own seat and the seats they could take (shared rooms that have seats). */
  guestSeat?: GuestSeatControls;
  /** A seated guest in a room where players confirm each other: Table · Chips · Inbox. */
  peerGuest?: PeerGuestControls;
  ledgerLabel: string;
  title?: string;
  sessionControls?: ReactNode;
  topBanner?: ReactNode;
  sessionNotice: string | null;
  sessionStatus?: string | null;
  sharedActivity?: SharedActivity;
  cashOutRequests?: import("./CashOutReconciliation").ReconciliationControls["requests"];
  transactionAlerts?: TransactionAlertsControl;
  onMarkNotificationsRead: () => void;
  onSubmitGuestTransaction: (transaction: Transaction) => void;
  roomHistory: RoomHistoryProjection[];
  /** Turns off a hosted room's watch link from Player History's Shared rooms. */
  onTurnOffWatchLink?: (publicId: string) => Promise<void>;
  initialMode: AppMode;
  onHome?: () => void;
};

export function GameApp({
  state,
  dispatch,
  forcedReadOnly,
  hostingSharedRoom = false,
  cinematicAvailable = false,
  remoteHostDevices = [],
  roomConnected = true,
  duplicateController = false,
  onClaimHost,
  syncPending = false,
  guest,
  guestSeat,
  peerGuest,
  ledgerLabel,
  title,
  onMarkNotificationsRead,
  onSubmitGuestTransaction,
  roomHistory,
  onTurnOffWatchLink,
  sessionControls,
  topBanner,
  sessionNotice,
  sessionStatus = null,
  sharedActivity,
  cashOutRequests,
  transactionAlerts,
  initialMode,
  onHome
}: GameAppProps) {
  const [mode, setMode] = useState<AppMode>(() => initialMode);
  const [manualReadOnly, setManualReadOnly] = useState(false);
  const readOnly = forcedReadOnly || manualReadOnly;
  const cashOutInputReadOnly = manualReadOnly || guest || (forcedReadOnly && !syncPending);
  const [notice, setNotice] = useState<string | null>(null);
  const [transactionDrawerOpen, setTransactionDrawerOpen] = useState(false);
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(false);
  const [handsDrawerOpen, setHandsDrawerOpen] = useState(false);
  const [layoutEditing, setLayoutEditing] = useState(false);
  const [compactPlayerView, setCompactPlayerView] = useState(false);
  const [cinematicPreference, setCinematicPreference] = useState<"auto" | "on" | "off">("auto");
  const phoneControlled = !guest && remoteHostDevices.length > 0;
  const prevPhoneControlledRef = useRef(false);

  // Automatically enter cinematic table display when a phone pairs as host, and restore full
  // controls automatically if all paired host devices disconnect.
  useEffect(() => {
    if (phoneControlled && !prevPhoneControlledRef.current) {
      setCinematicPreference("auto");
      setLayoutEditing(false);
      setTransactionDrawerOpen(false);
      setAuditDrawerOpen(false);
      setHandsDrawerOpen(false);
      setMode((current) => (current === "setup" ? "play" : current));
    } else if (!phoneControlled && prevPhoneControlledRef.current) {
      setCinematicPreference((current) => (current === "on" ? current : "auto"));
    }
    prevPhoneControlledRef.current = phoneControlled;
  }, [phoneControlled]);
  // A seated guest's Chips draft (Edit & resend, or a shortcut from Table) and the note Inbox opens with.
  // The draft and its request ids live here, not in the tab, so a retry after
  // switching tabs is the same entry with the same id.
  const [chipsDraft, setChipsDraft] = useState<{ key: number; draft: ChipsDraft; focus?: boolean } | null>(null);
  const [chipsRequestIds] = useState(createChipsRequestIds);
  const [peerNotice, setPeerNotice] = useState<string | null>(null);
  const {
    activePlayers,
    summaryByPlayerId,
    midGameSummaries,
    midGameSummaryByPlayerId,
    foodNetByPlayerId,
    bankSummary,
    settlementSummaries,
    imbalanceCents,
    cashOutOverview,
    recentTransactionAction,
    repeatableTransaction,
    settlementReady
  } = useLedgerOverview(state);

  const peerSeatPlayer = guest && peerGuest
    ? activePlayers.find((player) => player.id === peerGuest.seatPlayerId)
    : undefined;
  const peer = peerSeatPlayer && peerGuest ? { ...peerGuest, me: peerSeatPlayer } : null;
  const settleAvailable = settlementReady || (peer?.ended ?? false);
  const inboxCount = peer ? waitingOnMeCount(peer.agreements) : 0;
  // Tabs that don't exist for this guest fall back to their Table / Play.
  const activeMode: AppMode = peer
    ? mode === "setup" || mode === "cash_out" || (mode === "settle" && !settleAvailable) ? "play" : mode
    : mode === "chips" || mode === "inbox" ? "play" : mode;
  const canUseCinematic = !guest && !compactPlayerView && cinematicAvailable;
  const cinematicMode =
    canUseCinematic &&
    activeMode === "play" &&
    (cinematicPreference === "on" || (cinematicPreference === "auto" && phoneControlled));

  useEffect(() => {
    if (!cinematicMode) return;
    setLayoutEditing(false);
    setTransactionDrawerOpen(false);
    setAuditDrawerOpen(false);
    setHandsDrawerOpen(false);
  }, [cinematicMode]);

  function addTransaction(transaction: Transaction): boolean {
    if (readOnly) {
      setNotice(guest ? "Guests have a read-only view." : sharedActivity ? "Reconnect before changing the shared game." : "This game is read only in this tab.");
      return false;
    }

    const validationError = validateTransaction(transaction, state.players);
    if (validationError) {
      setNotice(validationError);
      return false;
    }

    if (
      transaction.type === "debt_coverage" &&
      transaction.coveredPlayerId
    ) {
      if (!settlementReady) {
        setNotice("Complete all cash-outs and balance the chip pool before covering debt.");
        return false;
      }

      const coveredSummary = summaryByPlayerId.get(transaction.coveredPlayerId);
      if (
        !coveredSummary ||
        coveredSummary.netCents >= 0 ||
        transaction.amountCents !== Math.abs(coveredSummary.netCents)
      ) {
        setNotice("Balances changed. Review the current full debt before recording coverage.");
        return false;
      }
    }

    dispatch({ type: "add_transaction", transaction });
    setNotice(null);
    return true;
  }

  function addDefaultBuyInToAll() {
    if (readOnly) {
      setNotice(guest ? "Guests have a read-only view." : sharedActivity ? "Reconnect before changing the shared game." : "This game is read only in this tab.");
      return;
    }

    const confirmation = buyInToAllConfirmation(
      activePlayers.map((player) => player.id),
      state.transactions,
      state.settings.defaultBuyInCents,
      (cents) => formatCurrency(cents, state.settings.currencyCode)
    );
    if (confirmation && !window.confirm(confirmation)) return;

    const createdAt = new Date().toISOString();
    const transactions: Transaction[] = activePlayers.map((player) => ({
      id: createId("transaction"),
      type: "bank_buy_in",
      createdAt,
      amountCents: state.settings.defaultBuyInCents,
      toPlayerId: player.id,
      note: "Default buy-in"
    }));

    const validationError = transactions
      .map((transaction) => validateTransaction(transaction, state.players))
      .find((error) => error !== null);
    if (validationError) {
      setNotice(validationError);
      return;
    }

    dispatch({ type: "add_transactions", transactions });
    setNotice(null);
  }

  function changeMode(nextMode: AppMode) {
    setMode(nextMode);
    setPeerNotice(null);
    setTransactionDrawerOpen(false);
    setAuditDrawerOpen(false);
    setHandsDrawerOpen(false);
    setLayoutEditing(false);
  }

  /** Opens Chips on a new draft (Edit & resend, which also moves focus there). */
  function openChips(draft: ChipsDraft, focus = false) {
    setChipsDraft((current) => ({ key: (current?.key ?? 0) + 1, draft, focus }));
    changeMode("chips");
  }

  async function sendProposal(
    proposal: Parameters<PeerGuestControls["onPropose"]>[0],
    draft: ChipsDraft
  ): Promise<boolean> {
    if (!peer) return false;
    const sent = await peer.onPropose(proposal);
    if (sent === null) return false;
    // Resending a bounced entry replaces it.
    if (draft.resendOf) void peer.onDismiss(draft.resendOf);
    const nameOf = (playerId: string | undefined) =>
      state.players.find((player) => player.id === playerId)?.name ?? "them";
    setChipsDraft(null);
    if (proposal.kind === "bank") {
      changeMode("play");
      setPeerNotice(
        `Bought in for ${formatCurrency(proposal.amountCents, state.settings.currencyCode, { trimWholeCents: true })}.`
      );
      return true;
    }
    if (proposal.kind === "cash_out") {
      changeMode("play");
      const formatted = formatCurrency(proposal.amountCents, state.settings.currencyCode, {
        trimWholeCents: true
      });
      setPeerNotice(
        proposal.cashOutKind === "partial"
          ? `Partially cashed out ${formatted}.`
          : `Cashed out ${formatted}.`
      );
      return true;
    }
    changeMode("inbox");
    setPeerNotice(`Sent. Waiting on ${nameOf(proposal.counterpartyPlayerId)} to confirm.`);
    return true;
  }

  const handleCompactPlayerViewChange = useCallback((compactView: boolean) => {
    setCompactPlayerView(compactView);
    if (compactView) setLayoutEditing(false);
  }, []);

  // When a seated guest taps a peer-confirmation push notification, switch straight to Inbox.
  useEffect(() => {
    if (!peer || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === "poker-tracker:open-inbox") {
        setMode("inbox");
        setPeerNotice(null);
        setTransactionDrawerOpen(false);
        setAuditDrawerOpen(false);
        setHandsDrawerOpen(false);
        setLayoutEditing(false);
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [peer !== null]);

  return (
    <CurrencyProvider currencyCode={state.settings.currencyCode}>
      <AppShell
        cinematic={cinematicMode}
        headerAction={
          canUseCinematic && hostingSharedRoom && !cinematicMode ? (
            <button
              className="cinematic-enter-button"
              type="button"
              aria-label="Enter cinematic table view"
              title="Zoomed table display with minimal controls"
              onClick={() => {
                setCinematicPreference("on");
                changeMode("play");
              }}
            >
              <Tv size={15} aria-hidden="true" />
              <span>Table view</span>
            </button>
          ) : null
        }
        cashOut={
          <LazyBoundary key="cash_out" fallback={modeFallback("Cash Out")}>
            <CashOutMode
              bankSummary={bankSummary}
              denominations={state.settings.chipDenominations}
              dispatch={dispatch}
              drafts={state.cashOutDrafts}
              hostingSharedRoom={hostingSharedRoom}
              inputReadOnly={cashOutInputReadOnly}
              requests={guest ? undefined : cashOutRequests}
              onOpenAudit={() => setAuditDrawerOpen(true)}
              players={activePlayers}
              readOnly={readOnly || guest}
              summaries={midGameSummaries}
              transactions={state.transactions}
            />
          </LazyBoundary>
        }
        guest={guest}
        guestTabs={peer ? { inboxCount, showSettle: settleAvailable } : undefined}
        chips={peer ? (
          <LazyBoundary key="chips" fallback={modeFallback("Chips")}>
            <ChipsTab
              key={chipsDraft?.key ?? 0}
              me={peer.me}
              players={activePlayers}
              summaryByPlayerId={midGameSummaryByPlayerId}
              seats={peer.seats}
              defaultBuyInCents={state.settings.defaultBuyInCents}
              chipDenominations={state.settings.chipDenominations}
              cashedOut={cashOutOverview.completedPlayerIds.has(peer.me.id)}
              ended={peer.ended}
              notice={notice ?? sessionNotice ?? sessionStatus}
              initialDraft={chipsDraft?.draft ?? null}
              onDraftChange={(draft) =>
                setChipsDraft((current) => ({ key: current?.key ?? 0, draft }))
              }
              requestIds={chipsRequestIds}
              focusOnOpen={chipsDraft?.focus === true}
              onSend={sendProposal}
              onAskHost={() => setTransactionDrawerOpen(true)}
            />
          </LazyBoundary>
        ) : null}
        inbox={peer ? (
          <LazyBoundary key="inbox" fallback={modeFallback("Inbox")}>
            <InboxTab
              seatPlayerId={peer.me.id}
              agreements={peer.agreements}
              notice={peerNotice ?? sessionStatus}
              error={sessionNotice}
              onAnswer={peer.onAnswer}
              onCancel={peer.onCancel}
              onDismiss={peer.onDismiss}
              onResend={(agreement) =>
                openChips(
                  {
                    kind: agreement.kind,
                    amountCents: agreement.amountCents,
                    resendOf: agreement.id,
                    ...(agreement.category === "food" ? { category: "food" as const } : {}),
                    ...(agreement.note ? { note: agreement.note } : {}),
                    ...(agreement.counterpartyPlayerId ? { counterpartyPlayerId: agreement.counterpartyPlayerId } : {})
                  },
                  true
                )
              }
            />
          </LazyBoundary>
        ) : null}
        ledgerLabel={ledgerLabel}
        title={title}
        notifications={
          sharedActivity ? (
            <SharedNotifications
              activity={sharedActivity}
              alerts={transactionAlerts}
              guest={guest}
              onMarkRead={() => void onMarkNotificationsRead()}
              players={state.players}
            />
          ) : null
        }
        layoutEditing={layoutEditing}
        layoutEditingDisabled={readOnly}
        hideLayoutEditing={compactPlayerView}
        mode={activeMode}
        onLayoutEditingChange={setLayoutEditing}
        onHome={onHome}
        onOpenHands={() => setHandsDrawerOpen((open) => !open)}
        onPreloadHands={() => void LazyHandsCheatSheetDrawer.preload().catch(() => undefined)}
        handsOpen={handsDrawerOpen}
        onModeChange={changeMode}
        onUndoRecentTransaction={(action) =>
          dispatch({
            type: "undo_recent_transaction",
            action,
            requestedAt: new Date().toISOString()
          })
        }
        readOnly={readOnly}
        recentTransactionAction={recentTransactionAction}
        recentTransactionLabel={
          recentTransactionAction
            ? describeRecentTransactionAction(
                recentTransactionAction,
                state.transactions,
                state.players,
                (cents) => formatCurrency(cents, state.settings.currencyCode)
              )
            : null
        }
        sessionControls={sessionControls}
        topBanner={topBanner}
        setup={
          <LazyBoundary key="setup" fallback={modeFallback("Setup")}>
            <SetupMode
              state={state}
              dispatch={dispatch}
              forcedReadOnly={forcedReadOnly}
              hostingSharedRoom={hostingSharedRoom}
              readOnly={readOnly}
              setReadOnly={setManualReadOnly}
              activePlayers={activePlayers}
              roomHistory={roomHistory}
              onTurnOffWatchLink={onTurnOffWatchLink}
            />
          </LazyBoundary>
        }
        play={peer ? (
          <LazyBoundary key="guest_table" fallback={modeFallback("Table")}>
            <GuestTableTab
              state={state}
              me={peer.me}
              notice={notice ?? sessionNotice ?? sessionStatus}
              statusNotice={peerNotice}
              activePlayers={activePlayers}
              bankSummary={bankSummary}
              cashedOutPlayerIds={cashOutOverview.completedPlayerIds}
              imbalanceCents={imbalanceCents}
              summaryByPlayerId={midGameSummaryByPlayerId}
              settleAvailable={settleAvailable}
              waitingOnMe={inboxCount}
              events={sharedActivity?.events ?? []}
              live={!peer.ended}
              onOpenChips={(kind) => {
                // Keep what was being entered; only switch to the kind asked for.
                const current = chipsDraft?.draft;
                const nextKind =
                  kind === "bank" || kind === "cash_out"
                    ? kind
                    : current && current.kind !== "bank" && current.kind !== "cash_out"
                      ? current.kind
                      : "give";
                openChips({ ...current, kind: nextKind });
              }}
              onOpenInbox={() => changeMode("inbox")}
              onOpenSettle={() => changeMode("settle")}
              onOpenAudit={() => setAuditDrawerOpen(true)}
              alerts={transactionAlerts}
            />
          </LazyBoundary>
        ) : cinematicMode ? (
          <LazyBoundary key="cinematic_play" fallback={modeFallback("Table view")}>
            <CinematicTableView
              state={state}
              dispatch={dispatch}
              title={title}
              activePlayers={activePlayers}
              bankSummary={bankSummary}
              cashedOutPlayerIds={cashOutOverview.completedPlayerIds}
              imbalanceCents={imbalanceCents}
              summaryByPlayerId={midGameSummaryByPlayerId}
              settlementReady={settlementReady}
              sharedActivity={sharedActivity}
              remoteHostDevices={remoteHostDevices}
              connected={roomConnected}
              duplicateController={duplicateController}
              onClaimHost={onClaimHost}
              sessionNotice={notice ?? sessionNotice ?? sessionStatus}
              onCompactViewChange={handleCompactPlayerViewChange}
              onExitCinematic={() => setCinematicPreference("off")}
              onOpenSettlement={() => {
                setCinematicPreference("off");
                changeMode("settle");
              }}
            />
          </LazyBoundary>
        ) : (
          <LazyBoundary key="play" fallback={modeFallback("Play")}>
            <PlayMode
              state={state}
              dispatch={dispatch}
              guest={guest}
              guestSeat={guestSeat}
              readOnly={readOnly}
              notice={notice}
              sessionNotice={sessionNotice ?? sessionStatus}
              layoutEditing={layoutEditing}
              compactPlayerView={compactPlayerView}
              activePlayers={activePlayers}
              bankSummary={bankSummary}
              cashedOutPlayerIds={cashOutOverview.completedPlayerIds}
              imbalanceCents={imbalanceCents}
              summaryByPlayerId={midGameSummaryByPlayerId}
              repeatableTransaction={repeatableTransaction}
              addTransaction={addTransaction}
              addDefaultBuyInToAll={addDefaultBuyInToAll}
              handleCompactPlayerViewChange={handleCompactPlayerViewChange}
              setAuditDrawerOpen={setAuditDrawerOpen}
              setTransactionDrawerOpen={setTransactionDrawerOpen}
            />
          </LazyBoundary>
        )}
        settle={
          <LazyBoundary key="settle" fallback={modeFallback("Settle")}>
            <SettleMode
              state={state}
              dispatch={dispatch}
              guest={guest}
              readOnly={readOnly}
              bankSummary={bankSummary}
              imbalanceCents={imbalanceCents}
              cashOutOverview={cashOutOverview}
              settlementReady={settlementReady}
              settlementSummaries={settlementSummaries}
              foodNetByPlayerId={foodNetByPlayerId}
              addTransaction={addTransaction}
              setNotice={setNotice}
              setAuditDrawerOpen={setAuditDrawerOpen}
            />
          </LazyBoundary>
        }
      />

      {transactionDrawerOpen ? (
        <LazyBoundary fallback={null}>
          <TransactionDrawer
            state={state}
            guest={guest}
            readOnly={readOnly}
            activePlayers={activePlayers}
            bankSummary={bankSummary}
            summaryByPlayerId={midGameSummaryByPlayerId}
            addTransaction={addTransaction}
            onSubmitGuestTransaction={onSubmitGuestTransaction}
            setTransactionDrawerOpen={setTransactionDrawerOpen}
            defaultPlayerId={guest ? (guestSeat?.seatPlayerId ?? undefined) : undefined}
          />
        </LazyBoundary>
      ) : null}

      {auditDrawerOpen ? (
        <LazyBoundary fallback={null}>
          <AuditDrawer
            state={state}
            dispatch={dispatch}
            guest={guest}
            readOnly={readOnly}
            sharedActivity={sharedActivity}
            setAuditDrawerOpen={setAuditDrawerOpen}
          />
        </LazyBoundary>
      ) : null}

      {handsDrawerOpen ? (
        <LazyBoundary fallback={null}>
          <LazyHandsCheatSheetDrawer onClose={() => setHandsDrawerOpen(false)} />
        </LazyBoundary>
      ) : null}

      {transactionAlerts?.toast ? (
        <div className={`transaction-alert-toast ${peer ? "has-guest-tabs" : ""}`} role="status" aria-live="polite">
          <div className="transaction-alert-toast-icon" aria-hidden="true">
            <BellRing size={17} />
          </div>
          <div className="transaction-alert-toast-copy">
            <strong>{transactionAlerts.toast.title}</strong>
            <p>{transactionAlerts.toast.body}</p>
          </div>
          {peer &&
          (transactionAlerts.toast.kind === "agreement_open" ||
            transactionAlerts.toast.kind === "agreement_bounced") ? (
            <button
              className="text-button transaction-alert-toast-action"
              type="button"
              onClick={() => {
                transactionAlerts.dismissToast();
                changeMode("inbox");
              }}
            >
              Open Inbox
            </button>
          ) : null}
          <button
            className="icon-button"
            type="button"
            aria-label="Dismiss transaction alert"
            onClick={transactionAlerts.dismissToast}
          >
            <X size={15} />
          </button>
        </div>
      ) : null}
    </CurrencyProvider>
  );
}
