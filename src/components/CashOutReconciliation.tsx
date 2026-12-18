import { useMemo, useState } from "react";
import { recentChipActivity, reconcileCashOut } from "../domain/cashOutReconciliation";
import type { CashOutOverview } from "../domain/chipCounts";
import type { ChipDenomination, Player, Transaction } from "../domain/pokerTypes";
import { useFormatCurrency } from "./CurrencyContext";
import "../styles/cash-out-reconciliation.css";

export type ReconciliationControls = {
  onOpenAudit?: () => void;
  requests?: { requests: number; answer: number; bounced: number; waiting: number; returned: number; review: () => void };
};

type Props = ReconciliationControls & {
  overview: CashOutOverview;
  players: Player[];
  transactions: Transaction[];
  denominations: ChipDenomination[];
  readOnly: boolean;
};

export function CashOutReconciliation({
  overview, players, transactions, denominations, readOnly, onOpenAudit, requests
}: Props) {
  const money = useFormatCurrency();
  const [issued, setIssued] = useState<Record<string, string>>({});
  const { expectedCents, unattributedCents, rows } = reconcileCashOut(overview, denominations);
  const activity = useMemo(() => recentChipActivity(transactions), [transactions]);
  const remaining = overview.projectedRemainingCents;
  const hostCount = requests ? requests.requests + requests.answer + requests.bounced : 0;
  const missing = overview.missingPlayers;
  const difference = remaining < 0 ? "Over" : remaining > 0 ? (missing.length ? "Left to count" : "Short") : "Difference";
  const name = (id?: string) => players.find((player) => player.id === id)?.name ?? "Former player";
  function describe(item: Transaction) {
    const action = item.type === "manual_bank_adjustment"
      ? item.bankDirection === "outgoing" ? "Returned" : "Issued"
      : item.type === "bank_buy_in" ? name(item.toPlayerId)
      : item.type === "bank_cash_out" ? `${name(item.fromPlayerId)} cash-out`
      : name(item.fromPlayerId) + (item.type === "player_owes" ? " owes " : " → ") + name(item.toPlayerId);
    return (item.voidedAt ? "Voided · " : item.flippedFromTransactionId ? "Reversed · " : item.correctsTransactionId ? "Corrected · " : "") + action;
  }
  return (
    <details className="panel reconciliation">
      <summary>Reconcile chips <span>{difference} · {money(Math.abs(remaining))}</span></summary>
      <div className="reconciliation-body">
        <div className="cash-out-metrics">
          <div><span>Expected</span><strong>{money(expectedCents)}</strong></div>
          <div><span>Counted</span><strong>{money(overview.projectedTotalCents)}</strong></div>
          <div><span>{difference}</span><strong>{money(Math.abs(remaining))}</strong></div>
          <div><span>Missing finals</span><strong>{missing.length}</strong></div>
        </div>
        <p className="muted">Expected includes buy-ins and net chip adjustments. Counted includes earlier payouts and current drafts. Transfers move chips between players.</p>
        {requests && (
          <div className="reconciliation-links">
            <strong>Outstanding requests</strong>
            <span>{hostCount} for host · {requests.waiting} waiting on players</span>
            {requests.returned > 0 && <span>{requests.returned} returned to senders</span>}
            {hostCount + requests.waiting > 0 && !readOnly && (
              <button type="button" className="text-button" onClick={requests.review}>Review requests</button>
            )}
          </div>
        )}
        <div className="reconciliation-links">
          <strong>Review counts</strong>
          {[...missing, ...players.filter(p => overview.completedPlayerIds.has(p.id))].map(player => (
            <button type="button" className="text-button" key={player.id} onClick={() =>
              document.getElementById(`cash-count-${player.id}`)?.focus()
            }>{player.name} · {overview.completedPlayerIds.has(player.id) ? "Recorded" : "Missing final"}</button>
          ))}
        </div>
        {rows.length > 0 && (
          <>
            <h3>Count by denomination</h3>
            <p className="muted">Buy-ins track value only. {!readOnly && "Enter net issued quantities to compare colors here. These checks clear when you leave Cash Out."}</p>
            {unattributedCents > 0 && <p className="notice notice-warning">{money(unattributedCents)} has no color breakdown. Only known counts are shown. Color differences are unavailable.</p>}
            <div className="reconciliation-counts">
              <strong>Chip</strong><strong>Quantity</strong>
              {!readOnly && <><strong>Issued</strong><strong>Count − issued</strong></>}
              {rows.map(row => {
                const suffix = row.previous ? ` (previous ${row.colorHex})` : "";
                const value = issued[row.key] ?? "";
                const valid = /^\d+$/.test(value) && Number.isSafeInteger(Number(value));
                const delta = row.count - Number(value);
                return (
                  <div className="reconciliation-row" key={row.key}>
                    <span><span className="chip-swatch" aria-hidden="true" style={{ backgroundColor: row.colorHex }} />{row.label} · {money(row.valueCents)}{suffix}</span><span>{row.count}</span>
                    {!readOnly && <>
                      <input inputMode="numeric" aria-label={`Issued ${row.label} ${money(row.valueCents)}${suffix}`}
                        aria-invalid={!!value && !valid} placeholder="—" value={value}
                        onChange={event => setIssued({ ...issued, [row.key]: event.currentTarget.value })} />
                      <span>{value && !valid ? (/^\d+$/.test(value) ? "Quantity too large" : "Whole numbers only") : !valid || unattributedCents ? "—" : delta > 0 ? `+${delta}` : delta}</span>
                    </>}
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div className="reconciliation-links">
          <h3>Recent activity</h3>
          {onOpenAudit && <button type="button" className="text-button" onClick={onOpenAudit}>Review transaction audit</button>}
        </div>
        <div className="reconciliation-activity">
          {activity.map(({ title, items }) => (
            <div key={title}>
              <strong>{title}</strong>
              {!items.length && <p className="muted">None</p>}
              {items.map(item => <p key={item.id}><span>{describe(item)}</span> <strong>{money(item.amountCents)}</strong></p>)}
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
