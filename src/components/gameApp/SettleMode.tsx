import { CircleCheck } from "lucide-react";
import type { Dispatch } from "react";
import { firstTransactionAtMs } from "../../domain/ledger";
import { formatCurrency } from "../../domain/money";
import type { GameState, Transaction } from "../../domain/pokerTypes";
import type { GameAction } from "../../state/gameReducer";
import { BankSummaryPanel } from "../BankSummary";
import { SettlementPanel } from "../SettlementPanel";
import type { LedgerOverview } from "./useLedgerOverview";

type SettleModeProps = {
  state: GameState;
  dispatch: Dispatch<GameAction>;
  guest: boolean;
  readOnly: boolean;
  bankSummary: LedgerOverview["bankSummary"];
  imbalanceCents: number;
  cashOutOverview: LedgerOverview["cashOutOverview"];
  settlementReady: boolean;
  settlementSummaries: LedgerOverview["settlementSummaries"];
  foodNetByPlayerId?: LedgerOverview["foodNetByPlayerId"];
  addTransaction: (transaction: Transaction) => boolean;
  setNotice: (notice: string | null) => void;
  setAuditDrawerOpen: (open: boolean) => void;
};

/** Settle mode: settlement readiness warnings and the settlement plan. */
export function SettleMode({
  state,
  dispatch,
  guest,
  readOnly,
  bankSummary,
  imbalanceCents,
  cashOutOverview,
  settlementReady,
  settlementSummaries,
  foodNetByPlayerId,
  addTransaction,
  setNotice,
  setAuditDrawerOpen
}: SettleModeProps) {
  const auditButton = (
    <button
      className="text-button"
      type="button"
      onClick={() => setAuditDrawerOpen(true)}
    >
      Transaction Audit
    </button>
  );
  const settlementPanel = (
    <SettlementPanel
      bankSummary={bankSummary}
      currencyCode={state.settings.currencyCode}
      gameName={state.settings.gameName}
      startedAtMs={firstTransactionAtMs(state.transactions)}
      hideActions={guest}
      imbalanceCents={imbalanceCents}
      onAddTransaction={addTransaction}
      onSettlementPinAction={guest ? undefined : (action) => {
        if (readOnly) {
          setNotice("Reconnect before changing the shared game.");
          return;
        }
        dispatch(action);
      }}
      players={state.players}
      readOnly={readOnly}
      settlementPins={state.settlementPins}
      settlementReady={settlementReady}
      summaries={settlementSummaries}
      foodNetByPlayerId={foodNetByPlayerId}
    />
  );

  // Once every chip is back and the ledger balances, the pool needs no attention:
  // lead with who pays whom and fold the pool into one confirming line.
  if (settlementReady && bankSummary.balanceCents === 0 && imbalanceCents === 0) {
    return (
      <div className="settle-mode is-ready">
        {settlementPanel}
        <section className="settle-toolbar settle-pool-balanced" aria-label="Chip pool">
          <p>
            <CircleCheck size={17} aria-hidden="true" />
            Chip pool balanced: {formatCurrency(bankSummary.incomingCents, state.settings.currencyCode)} issued, all returned.
            {cashOutOverview.missingPlayers.length > 0
              ? " Recorded partial cash-outs cover the pool."
              : null}
          </p>
          {auditButton}
        </section>
      </div>
    );
  }

  // Before anyone buys in there is nothing to count or settle, so say so once rather
  // than listing every seat as a missing cash-out.
  const nothingIssued = bankSummary.incomingCents === 0 && bankSummary.balanceCents === 0;

  return (
    <div className="settle-mode">
      <section className="settle-toolbar" aria-label="Settle controls">
        <BankSummaryPanel
          bankSummary={bankSummary}
          imbalanceCents={imbalanceCents}
          variant="compact"
        />
        <div className="settle-actions">
          {auditButton}
        </div>
      </section>
      {nothingIssued ? (
        <div className="notice notice-info">
          Nobody has bought in yet. Payments appear here once players buy in and cash out.
        </div>
      ) : cashOutOverview.missingPlayers.length > 0 || bankSummary.balanceCents !== 0 ? (
        <div className="settle-warnings">
          {cashOutOverview.missingPlayers.length > 0 &&
          !cashOutOverview.cashOutsCompleteForSettlement ? (
            <div className="notice notice-warning">
              Missing cash-outs: {cashOutOverview.missingPlayers.map((player) => player.name).join(", ")}.
            </div>
          ) : null}
          {cashOutOverview.missingPlayers.length > 0 &&
          cashOutOverview.cashOutsCompleteForSettlement ? (
            <div className="notice notice-ok">
              No chips remain in play; recorded partial cash-outs cover the pool.
            </div>
          ) : null}
          {bankSummary.balanceCents !== 0 ? (
            <div className="notice notice-warning">
              The chip pool still has {formatCurrency(bankSummary.balanceCents, state.settings.currencyCode)} remaining.
            </div>
          ) : null}
        </div>
      ) : null}
      {settlementPanel}
    </div>
  );
}
