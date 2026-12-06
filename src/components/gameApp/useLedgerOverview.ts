import { useMemo } from "react";
import { getCashOutOverview } from "../../domain/chipCounts";
import {
  buildPlayerSummaries,
  calculateBankSummary,
  calculateLedgerImbalanceCents,
  getSummaryByPlayerId
} from "../../domain/ledger";
import type { GameState } from "../../domain/pokerTypes";
import { latestRepeatableTransaction } from "../../domain/quickEntry";
import { getUndoableTransactionAction } from "../../domain/recentTransactionAction";
import { filterSettlementSummariesForDisplay } from "../../domain/settlement";

/** Ledger figures derived from the game state for every app mode. */
export function useLedgerOverview(state: GameState) {
  const activePlayers = useMemo(
    () =>
      state.players
        .filter((player) => player.isActive)
        .sort((a, b) => a.seatIndex - b.seatIndex),
    [state.players]
  );

  const playerSummaries = useMemo(
    () => buildPlayerSummaries(state.players, state.transactions),
    [state.players, state.transactions]
  );

  const summaryByPlayerId = useMemo(
    () => getSummaryByPlayerId(playerSummaries),
    [playerSummaries]
  );

  // Mid-game totals exclude food transfers so chip counts and in-for amounts stay poker-only.
  const midGameSummaries = useMemo(
    () => buildPlayerSummaries(state.players, state.transactions, { excludeFood: true }),
    [state.players, state.transactions]
  );

  const midGameSummaryByPlayerId = useMemo(
    () => getSummaryByPlayerId(midGameSummaries),
    [midGameSummaries]
  );

  const foodNetByPlayerId = useMemo(() => {
    const foodByPlayer = new Map<string, number>();
    for (const summary of playerSummaries) {
      const pokerNet = midGameSummaryByPlayerId.get(summary.playerId)?.netCents ?? 0;
      const foodNet = summary.netCents - pokerNet;
      if (foodNet !== 0) {
        foodByPlayer.set(summary.playerId, foodNet);
      }
    }
    return foodByPlayer;
  }, [midGameSummaryByPlayerId, playerSummaries]);

  const bankSummary = useMemo(
    () => calculateBankSummary(state.transactions),
    [state.transactions]
  );

  const settlementSummaries = useMemo(
    () => filterSettlementSummariesForDisplay(state.players, playerSummaries),
    [playerSummaries, state.players]
  );

  const imbalanceCents = useMemo(
    () => calculateLedgerImbalanceCents(playerSummaries, bankSummary),
    [bankSummary, playerSummaries]
  );

  const cashOutOverview = useMemo(
    () =>
      getCashOutOverview(
        activePlayers,
        state.transactions,
        state.cashOutDrafts,
        state.settings.chipDenominations,
        bankSummary
      ),
    [activePlayers, bankSummary, state.cashOutDrafts, state.settings.chipDenominations, state.transactions]
  );

  const recentTransactionAction = useMemo(
    // Agreed entries are voided, never undone, so Undo doesn't offer them.
    () => getUndoableTransactionAction(state.transactions),
    [state.transactions]
  );
  const repeatableTransaction = useMemo(
    () => latestRepeatableTransaction(state.transactions),
    [state.transactions]
  );

  const settlementReady =
    cashOutOverview.cashOutsCompleteForSettlement &&
    bankSummary.balanceCents === 0 &&
    imbalanceCents === 0;

  return {
    activePlayers,
    playerSummaries,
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
  };
}

export type LedgerOverview = ReturnType<typeof useLedgerOverview>;
