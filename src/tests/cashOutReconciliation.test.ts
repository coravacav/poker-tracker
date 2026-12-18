import { expect, it } from "vitest";
import { recentChipActivity, reconcileCashOut } from "../domain/cashOutReconciliation";
import type { Transaction } from "../domain/pokerTypes";

it("separates corrections from active purchases and excludes food transfers", () => {
  const purchase: Transaction = {
    id: "buy", type: "bank_buy_in", amountCents: 500, createdAt: "2026-01-01", toPlayerId: "a"
  };
  const transfer: Transaction = {
    ...purchase, id: "transfer", type: "player_gave", fromPlayerId: "b"
  };
  const voided = { ...purchase, id: "void", voidedAt: "2026-01-05" };
  const adjustment: Transaction = {
    id: "adjustment", type: "manual_bank_adjustment", bankDirection: "outgoing",
    amountCents: 100, createdAt: "2026-01-04"
  };
  expect(recentChipActivity([
    purchase, transfer, { ...transfer, id: "food", category: "food" }, adjustment, voided
  ])).toEqual([
    { title: "Purchases", items: [purchase] },
    { title: "Transfers", items: [transfer] },
    { title: "Corrections", items: [voided, adjustment] }
  ]);
});

it("distinguishes earlier chip colors and accounts for payouts without chip counts", () => {
  const chip = { id: "blue", label: "Blue", colorHex: "#0000ff", valueCents: 500 };
  const result = reconcileCashOut({
    completedPlayerIds: new Set(), missingPlayers: [], manualFinalPlayerIds: new Set(),
    cashOutsCompleteForSettlement: false, recordedTotalCents: 800,
    projectedTotalCents: 800, projectedRemainingCents: 200,
    aggregates: [{ ...chip, colorHex: "#1122ff", count: 1, totalCents: 500 }]
  }, [chip]);
  expect(result.expectedCents).toBe(1000);
  expect(result.unattributedCents).toBe(300);
  expect(result.rows).toMatchObject([{ previous: false, count: 0 }, { previous: true, count: 1 }]);
});
