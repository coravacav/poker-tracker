import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { centsToInputValue, parseMoneyToCents } from "../domain/money";
import { useFormatCurrency } from "./CurrencyContext";
import type {
  BankDirection,
  ChipDenomination,
  Player,
  PlayerId,
  PlayerLedgerSummary,
  Transaction,
  TransactionCategory,
  TransactionType
} from "../domain/pokerTypes";
import { validateTransaction } from "../domain/validation";
import { createId } from "../state/seedGame";
import { LedgerImpactPreview, TransferPreview } from "./TransferPreview";
import { TransferQuickAmountButtons } from "./TransferQuickAmountButtons";

type TransactionFormProps = {
  defaultBuyInCents: number;
  bankBalanceCents?: number;
  onAddTransaction: (transaction: Transaction) => boolean;
  players: Player[];
  readOnly: boolean;
  summaryByPlayerId?: Map<PlayerId, PlayerLedgerSummary>;
  allowFinalCashOut?: boolean;
  chipDenominations?: ChipDenomination[];
  /** The submit button's label; a guest's entry is a request for the host. */
  submitLabel?: string;
  /** The player picked to start with (a seated guest's own seat); the first player otherwise. */
  defaultPlayerId?: string;
};

type TransactionEntryType =
  | Exclude<TransactionType, "debt_coverage" | "player_transfer">
  | "covered_buy_in"
  | "final_chip_count";

const transactionLabels: Record<TransactionEntryType, string> = {
  bank_buy_in: "Chip buy-in",
  covered_buy_in: "Covered buy-in",
  bank_cash_out: "Partial cash-out",
  final_chip_count: "Final chip count",
  player_gave: "Player gave",
  player_owes: "Player owes",
  manual_bank_adjustment: "Chip adjustment"
};

export function TransactionForm({
  bankBalanceCents = 0,
  defaultBuyInCents,
  onAddTransaction,
  players,
  readOnly,
  summaryByPlayerId,
  allowFinalCashOut = false,
  chipDenominations = [],
  submitLabel = "Add transaction",
  defaultPlayerId
}: TransactionFormProps) {
  const formatCurrency = useFormatCurrency();
  const ownPlayerId = players.some((player) => player.id === defaultPlayerId) ? defaultPlayerId : undefined;
  const firstPlayerId = ownPlayerId ?? players[0]?.id ?? "";
  const [type, setType] = useState<TransactionEntryType>("bank_buy_in");
  const [bankPlayerId, setBankPlayerId] = useState(firstPlayerId);
  const [fromPlayerId, setFromPlayerId] = useState(firstPlayerId);
  // With a seat of your own, a transfer starts from you to someone else.
  const [toPlayerId, setToPlayerId] = useState(
    ownPlayerId ? (players.find((player) => player.id !== ownPlayerId)?.id ?? ownPlayerId) : firstPlayerId
  );
  const [amountInput, setAmountInput] = useState(centsToInputValue(defaultBuyInCents));
  const [note, setNote] = useState("");
  const [category, setCategory] = useState<TransactionCategory>("poker");
  const [bankDirection, setBankDirection] = useState<BankDirection>("incoming");
  const [error, setError] = useState<string | null>(null);
  const [chipCounts, setChipCounts] = useState<Record<string, string>>({});

  useEffect(() => {
    if (players.length === 0) {
      return;
    }

    if (!players.some((player) => player.id === bankPlayerId)) {
      setBankPlayerId(firstPlayerId);
    }

    if (!players.some((player) => player.id === fromPlayerId)) {
      setFromPlayerId(firstPlayerId);
    }

    if (!players.some((player) => player.id === toPlayerId)) {
      setToPlayerId(players[0].id);
    }
  }, [bankPlayerId, firstPlayerId, fromPlayerId, players, toPlayerId]);

  function applyQuickAmount(cents: number) {
    setAmountInput(centsToInputValue(cents));
  }

  const finalChipLines = chipDenominations.map((denomination) => ({
    denominationId: denomination.id,
    label: denomination.label,
    colorHex: denomination.colorHex,
    valueCents: denomination.valueCents,
    count: Number.parseInt(chipCounts[denomination.id] || "0", 10)
  }));
  const finalChipTotalCents = finalChipLines.reduce(
    (total, line) => total + (Number.isSafeInteger(line.count) ? line.count * line.valueCents : 0),
    0
  );
  const previewAmountCents = type === "final_chip_count"
    ? finalChipTotalCents
    : parseMoneyToCents(amountInput);
  const isPlayerTransaction = type === "player_gave" || type === "player_owes";
  const showTransferPreview =
    (isPlayerTransaction || type === "covered_buy_in") &&
    !!previewAmountCents &&
    previewAmountCents > 0 &&
    fromPlayerId !== toPlayerId;
  const fromPlayer = players.find((player) => player.id === fromPlayerId);
  const toPlayer = players.find((player) => player.id === toPlayerId);
  const fromCurrentNet = summaryByPlayerId?.get(fromPlayerId)?.netCents ?? 0;
  const toCurrentNet = summaryByPlayerId?.get(toPlayerId)?.netCents ?? 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountCents = type === "final_chip_count"
      ? finalChipTotalCents
      : parseMoneyToCents(amountInput);

    if (amountCents === null) {
      setError("Enter a valid amount.");
      return;
    }

    const transaction: Transaction = {
      id: createId("transaction"),
      type: type === "covered_buy_in"
        ? "bank_buy_in"
        : type === "final_chip_count"
          ? "bank_cash_out"
          : type,
      createdAt: new Date().toISOString(),
      amountCents,
      note: note.trim() || undefined
    };

    if (type === "bank_buy_in") {
      transaction.toPlayerId = bankPlayerId;
    }

    if (type === "bank_cash_out") {
      transaction.fromPlayerId = bankPlayerId;
      transaction.cashOutKind = "partial";
    }

    if (type === "final_chip_count") {
      transaction.fromPlayerId = bankPlayerId;
      transaction.cashOutKind = "final";
      transaction.chipCountBreakdown = finalChipLines.filter((line) => line.count > 0);
      transaction.note = note.trim() || "Guest-submitted final chip count";
    }

    if (type === "player_gave" || type === "player_owes") {
      transaction.fromPlayerId = fromPlayerId;
      transaction.toPlayerId = toPlayerId;
      transaction.category = category;
    }

    if (type === "covered_buy_in") {
      transaction.toPlayerId = toPlayerId;
      transaction.coveredByPlayerId = fromPlayerId;
    }

    if (type === "manual_bank_adjustment") {
      transaction.bankDirection = bankDirection;
    }

    const validationError = validateTransaction(transaction, players);
    if (validationError) {
      setError(validationError);
      return;
    }

    if (onAddTransaction(transaction)) {
      setError(null);
      setNote("");
      setCategory("poker");
      setAmountInput(centsToInputValue(defaultBuyInCents));
      setChipCounts({});
    }
  }

  return (
    <section className="panel transaction-form-panel">
      <form onSubmit={submit}>
        <div className="form-grid">
          <label>
            <span>Type</span>
            <select
              disabled={readOnly}
              value={type}
              onChange={(event) => {
                const nextType = event.currentTarget.value as TransactionEntryType;
                setType(nextType);
                setCategory("poker");
              }}
            >
              {Object.entries(transactionLabels).map(([value, label]) => (
                value === "final_chip_count" && !allowFinalCashOut ? null :
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>

          {(type === "bank_cash_out" || type === "final_chip_count" ||
            isPlayerTransaction ||
            type === "covered_buy_in") && (
            <label>
              <span>
                {type === "covered_buy_in"
                  ? "Covered by"
                  : type === "player_owes"
                    ? "Owes"
                    : "From"}
              </span>
              <select
                disabled={readOnly}
                value={type === "bank_cash_out" || type === "final_chip_count" ? bankPlayerId : fromPlayerId}
                onChange={(event) => {
                  if (type === "bank_cash_out" || type === "final_chip_count") {
                    setBankPlayerId(event.currentTarget.value);
                  } else {
                    setFromPlayerId(event.currentTarget.value);
                  }
                }}
              >
                {players.map((player) => (
                  <option key={player.id} value={player.id}>
                    {player.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {(type === "bank_buy_in" ||
            isPlayerTransaction ||
            type === "covered_buy_in") && (
            <label>
              <span>
                {type === "covered_buy_in"
                  ? "Chips to"
                  : type === "player_owes"
                    ? "Owed to"
                    : "To"}
              </span>
              <select
                disabled={readOnly}
                value={type === "bank_buy_in" ? bankPlayerId : toPlayerId}
                onChange={(event) => {
                  if (type === "bank_buy_in") {
                    setBankPlayerId(event.currentTarget.value);
                  } else {
                    setToPlayerId(event.currentTarget.value);
                  }
                }}
              >
                {players.map((player) => (
                  <option key={player.id} value={player.id}>
                    {player.name}
                  </option>
                ))}
              </select>
            </label>
          )}

          {type === "manual_bank_adjustment" && (
            <label>
              <span>Chip direction</span>
              <select
                disabled={readOnly}
                value={bankDirection}
                onChange={(event) => setBankDirection(event.currentTarget.value as BankDirection)}
              >
                <option value="incoming">Issued</option>
                <option value="outgoing">Returned</option>
              </select>
            </label>
          )}

          {type !== "final_chip_count" ? <label>
            <span>Amount</span>
            <input
              disabled={readOnly}
              inputMode="decimal"
              value={amountInput}
              onChange={(event) => setAmountInput(event.currentTarget.value)}
            />
          </label> : null}

          <label className="note-field">
            <span>Note</span>
            <input
              disabled={readOnly}
              value={note}
              onChange={(event) => setNote(event.currentTarget.value)}
              placeholder="Optional"
            />
          </label>
        </div>

        {type === "final_chip_count" ? (
          chipDenominations.length === 0 ? (
            <div className="notice notice-warning">The host has not configured chip denominations.</div>
          ) : (
            <div className="guest-final-chip-count" role="group" aria-label="Final chip counts">
              {finalChipLines.map((line) => (
                <label className="chip-count-line" key={line.denominationId}>
                  <span className="chip-swatch" style={{ backgroundColor: line.colorHex }} />
                  <span className="chip-count-name">
                    {line.label}
                    <small>{formatCurrency(line.valueCents)} each</small>
                  </span>
                  <span className="chip-unit-value">{formatCurrency(line.valueCents)}</span>
                  <input
                    aria-label={`${line.label} chip count`}
                    inputMode="numeric"
                    value={chipCounts[line.denominationId] ?? ""}
                    placeholder="0"
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      if (/^\d*$/.test(value)) {
                        setChipCounts((current) => ({ ...current, [line.denominationId]: value }));
                      }
                    }}
                  />
                  <strong>{formatCurrency(line.count * line.valueCents)}</strong>
                </label>
              ))}
              <strong>Final total {formatCurrency(finalChipTotalCents)}</strong>
            </div>
          )
        ) : null}

        {type === "bank_cash_out" ? (
          <p className="muted">
            Records a during-game payout. Record the player&apos;s final chip count in Cash Out mode.
          </p>
        ) : null}

        {isPlayerTransaction ? (
          <label className={`food-category-toggle ${category === "food" ? "is-checked" : ""}`}>
            <input
              type="checkbox"
              disabled={readOnly}
              checked={category === "food"}
              onChange={(event) => setCategory(event.currentTarget.checked ? "food" : "poker")}
            />
            <span>
              <span>Food / non-poker expense</span>
              <small>Counts at settle-up, hidden from mid-game totals</small>
            </span>
          </label>
        ) : null}

        <div className="quick-amounts">
          {type !== "final_chip_count" ? (
            isPlayerTransaction || type === "covered_buy_in" || type === "bank_cash_out" ? (
            <TransferQuickAmountButtons
              defaultBuyInCents={defaultBuyInCents}
              disabled={readOnly}
              onSelect={applyQuickAmount}
            />
          ) : (
            <>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => applyQuickAmount(Math.round(defaultBuyInCents / 2))}
              >
                Half
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => applyQuickAmount(defaultBuyInCents)}
              >
                Buy-in
              </button>
              <button
                type="button"
                disabled={readOnly}
                onClick={() => applyQuickAmount(defaultBuyInCents * 2)}
              >
                Double
              </button>
            </>
            )
          ) : null}
          <button className="primary-button" type="submit" disabled={readOnly || (type === "final_chip_count" && chipDenominations.length === 0)}>
            {submitLabel}
          </button>
        </div>

        {showTransferPreview ? (
          type === "covered_buy_in" ? (
            <>
              <LedgerImpactPreview
                ariaLabel="Covered buy-in preview"
                impacts={[
                  {
                    currentCents: fromCurrentNet,
                    deltaCents: -(previewAmountCents ?? 0),
                    name: fromPlayer?.name ?? "Covering player",
                    role: "Coverer"
                  },
                  {
                    currentCents: bankBalanceCents,
                    deltaCents: previewAmountCents ?? 0,
                    name: "Chip Pool",
                    role: "In play"
                  }
                ]}
              />
              <p className="muted transfer-recipient-note">
                {toPlayer?.name ?? "Recipient"} receives {formatCurrency(previewAmountCents ?? 0)} in chips; their net is unchanged.
              </p>
            </>
          ) : (
            <TransferPreview
              amountCents={previewAmountCents ?? 0}
              fromCurrentNetCents={fromCurrentNet}
              fromName={fromPlayer?.name ?? "From player"}
              toCurrentNetCents={toCurrentNet}
              toName={toPlayer?.name ?? "To player"}
              mode={type === "player_owes" ? "owes" : "gave"}
            />
          )
        ) : null}

        {error ? <div className="notice notice-warning">{error}</div> : null}
      </form>
    </section>
  );
}
