import type { CashOutOverview } from "./chipCounts";
import { isFoodTransaction } from "./ledger";
import type { ChipDenomination, Transaction } from "./pokerTypes";

export function reconcileCashOut(overview: CashOutOverview, denominations: ChipDenomination[]) {
  // Include earlier payouts on both sides. Adjustments are already in the bank balance.
  const expectedCents = overview.projectedTotalCents + overview.projectedRemainingCents;
  const keyOf = (chip: ChipDenomination) => JSON.stringify([chip.id, chip.valueCents, chip.label, chip.colorHex.toLowerCase()]);
  const active = new Set(denominations.map(keyOf));
  const rows = new Map<string, ChipDenomination & { count: number }>();
  for (const chip of [...denominations.map(chip => ({ ...chip, count: 0 })), ...overview.aggregates]) {
    const key = keyOf(chip);
    rows.set(key, chip);
  }
  const attributedCents = overview.aggregates.reduce((sum, chip) => sum + chip.totalCents, 0);
  return {
    expectedCents,
    unattributedCents: overview.projectedTotalCents - attributedCents,
    rows: Array.from(rows, ([key, chip]) => ({ key, ...chip, previous: !active.has(key) }))
  };
}

export function recentChipActivity(transactions: Transaction[]) {
  const timestamp = (item: Transaction) => Date.parse(item.voidedAt ?? item.createdAt) || 0;
  const recent = transactions
    .filter((item) => !isFoodTransaction(item) && item.type !== "debt_coverage")
    .sort((a, b) => timestamp(b) - timestamp(a));
  const groups = {
    Purchases: [] as Transaction[],
    Transfers: [] as Transaction[],
    Corrections: [] as Transaction[]
  };
  for (const item of recent) {
    if (item.voidedAt || item.correctsTransactionId || item.flippedFromTransactionId ||
        item.type === "manual_bank_adjustment") {
      groups.Corrections.push(item);
    } else if (item.type === "bank_buy_in") {
      groups.Purchases.push(item);
    } else if (item.type !== "bank_cash_out") {
      groups.Transfers.push(item);
    }
  }
  return Object.entries(groups).map(([title, items]) => ({ title, items: items.slice(0, 3) }));
}
