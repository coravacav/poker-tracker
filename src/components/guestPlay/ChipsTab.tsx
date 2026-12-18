import { Minus, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  chipCountTotalCents,
  snapshotNonzeroChipCountLines
} from "../../domain/chipCounts";
import { centsToInputValue, parseMoneyToCents } from "../../domain/money";
import type {
  CashOutKind,
  ChipCountLine,
  ChipDenomination,
  Player,
  PlayerLedgerSummary
} from "../../domain/pokerTypes";
import type { AgreementKind, AgreementProposal, SeatOption } from "../../session/types";
import { useFormatCurrency } from "../CurrencyContext";
import { settleUpLine } from "./agreementText";
import { createChipsRequestIds, type ChipsRequestIds } from "./chipsRequestIds";
import type { CashOutEntryMode, ChipsDraft } from "./types";

export { createChipsRequestIds, type ChipsRequestIds };

/** The most one entry may be; the server refuses more. */
const MAX_ENTRY_CENTS = 1_000_000;
const FALLBACK_AMOUNTS = [500, 1000, 2000, 5000];
const BUY_IN_FRACTIONS = [
  { label: "1/4 buy-in", numerator: 1, denominator: 4 },
  { label: "1/2 buy-in", numerator: 1, denominator: 2 },
  { label: "1 buy-in", numerator: 1, denominator: 1 },
  { label: "2 buy-ins", numerator: 2, denominator: 1 }
] as const;

/** Buy in comes first: it's what players record most. */
const kindOrder = ["bank", "give", "buy", "cash_out"] as const satisfies readonly AgreementKind[];
const kindLabels: Record<AgreementKind, string> = {
  bank: "Buy in",
  give: "Give to",
  buy: "Buy from",
  cash_out: "Cash out"
};

export type ChipsQuickAmount = { cents: number; label: string | null };

/** 1/4, 1/2, 1, and 2 default buy-ins, or $5 / $10 / $20 / $50 without one. */
export function chipsQuickAmounts(defaultBuyInCents: number): ChipsQuickAmount[] {
  if (defaultBuyInCents <= 0) return FALLBACK_AMOUNTS.map((cents) => ({ cents, label: null }));
  const seen = new Set<number>();
  return BUY_IN_FRACTIONS.flatMap(({ label, numerator, denominator }) => {
    const cents = Math.round((defaultBuyInCents * numerator) / denominator);
    if (cents <= 0 || cents > MAX_ENTRY_CENTS || seen.has(cents)) return [];
    seen.add(cents);
    return [{ cents, label }];
  });
}

function amountInputFor(draft: ChipsDraft | null | undefined): string {
  if (draft?.amountInput !== undefined) return draft.amountInput;
  return draft?.amountCents ? centsToInputValue(draft.amountCents).replace(/\.00$/, "") : "";
}

function validateChipCountInputs(
  denominations: ChipDenomination[],
  chipCounts: Record<string, string>
): { lines: ChipCountLine[]; totalCents: number; error: string | null } {
  const lines: ChipCountLine[] = [];
  for (const denomination of denominations) {
    const raw = chipCounts[denomination.id] ?? "";
    if (raw !== "" && !/^\d+$/.test(raw)) {
      return { lines: [], totalCents: 0, error: "Chip counts must be nonnegative whole numbers." };
    }
    const count = raw === "" ? 0 : Number(raw);
    if (!Number.isSafeInteger(count) || !Number.isSafeInteger(count * denomination.valueCents)) {
      return { lines: [], totalCents: 0, error: "Chip count is too large." };
    }
    lines.push({
      denominationId: denomination.id,
      label: denomination.label,
      colorHex: denomination.colorHex,
      valueCents: denomination.valueCents,
      count
    });
  }
  const totalCents = chipCountTotalCents(lines);
  if (!Number.isSafeInteger(totalCents)) {
    return { lines, totalCents: 0, error: "Chip count total is too large." };
  }
  return { lines, totalCents, error: null };
}

type ChipsTabProps = {
  me: Player;
  players: Player[];
  summaryByPlayerId: Map<string, PlayerLedgerSummary>;
  seats: SeatOption[];
  defaultBuyInCents: number;
  chipDenominations?: ChipDenomination[];
  cashedOut?: boolean;
  ended: boolean;
  notice: string | null;
  /** Where the tab starts: the draft kept from the last visit, or an Edit & resend. */
  initialDraft?: ChipsDraft | null;
  /** Keeps the draft while the tab is switched away. */
  onDraftChange?: (draft: ChipsDraft) => void;
  requestIds: ChipsRequestIds;
  /** Move focus to the form on opening (after Edit & resend). */
  focusOnOpen?: boolean;
  /** Resolves to whether the entry was sent. */
  onSend: (proposal: AgreementProposal & { clientRequestId: string }, draft: ChipsDraft) => Promise<boolean>;
  onAskHost: () => void;
};

/** Chips: Buy in or cash out right away, or Give to / Buy from another player to confirm. */
export function ChipsTab({
  me,
  players,
  summaryByPlayerId,
  seats,
  defaultBuyInCents,
  chipDenominations = [],
  cashedOut = false,
  ended,
  notice,
  initialDraft,
  onDraftChange,
  requestIds,
  focusOnOpen = false,
  onSend,
  onAskHost
}: ChipsTabProps) {
  const formatCurrency = useFormatCurrency();
  const others = players.filter((player) => player.id !== me.id);
  const hasChipKey = chipDenominations.length > 0;
  const [kind, setKind] = useState<AgreementKind>(initialDraft?.kind ?? "bank");
  const [isFood, setIsFood] = useState(initialDraft?.category === "food");
  const [noteInput, setNoteInput] = useState(initialDraft?.note ?? "");
  const [counterpartyId, setCounterpartyId] = useState<string | null>(initialDraft?.counterpartyPlayerId ?? null);
  const [amountInput, setAmountInput] = useState(() => amountInputFor(initialDraft));
  const [cashOutKind, setCashOutKind] = useState<CashOutKind>(
    initialDraft?.cashOutKind ?? (cashedOut ? "partial" : "final")
  );
  const [cashOutEntryMode, setCashOutEntryMode] = useState<CashOutEntryMode>(
    initialDraft?.cashOutEntryMode ?? (hasChipKey ? "chips" : "amount")
  );
  const [chipCounts, setChipCounts] = useState<Record<string, string>>(initialDraft?.chipCounts ?? {});
  const [sending, setSending] = useState(false);
  const resendOf = initialDraft?.resendOf;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Only on opening, so later renders leave focus where it is.
  const focusOnMount = useRef(focusOnOpen);
  useEffect(() => {
    if (focusOnMount.current) headingRef.current?.focus();
  }, []);

  const isPeerKind = kind === "give" || kind === "buy";
  const isCashOut = kind === "cash_out";
  const effectiveCashOutMode: CashOutEntryMode = hasChipKey ? cashOutEntryMode : "amount";
  const usingChipCounter = isCashOut && effectiveCashOutMode === "chips";
  const foodActive = isPeerKind && isFood;
  const trimmedNote = foodActive ? noteInput.trim() : "";

  const draft: ChipsDraft = {
    kind,
    amountInput,
    ...(foodActive ? { category: "food" as const } : {}),
    ...(foodActive && noteInput ? { note: noteInput } : {}),
    ...(counterpartyId ? { counterpartyPlayerId: counterpartyId } : {}),
    ...(isCashOut ? { cashOutKind, cashOutEntryMode: effectiveCashOutMode } : {}),
    ...(isCashOut && Object.keys(chipCounts).length > 0 ? { chipCounts } : {}),
    ...(resendOf ? { resendOf } : {})
  };
  const draftKey = JSON.stringify(draft);
  const reportDraft = useRef(onDraftChange);
  reportDraft.current = onDraftChange;
  useEffect(() => {
    reportDraft.current?.(JSON.parse(draftKey) as ChipsDraft);
  }, [draftKey]);

  const quickAmounts = chipsQuickAmounts(defaultBuyInCents);
  const chipCountState = usingChipCounter
    ? validateChipCountInputs(chipDenominations, chipCounts)
    : null;
  const parsedAmountCents = amountInput.trim() === "" ? null : parseMoneyToCents(amountInput);
  const amountCents = usingChipCounter
    ? (chipCountState?.error ? null : (chipCountState?.totalCents ?? 0))
    : parsedAmountCents;
  const minAmountCents = isCashOut && cashOutKind === "final" ? 0 : 1;
  const amountTooHigh = amountCents !== null && amountCents > MAX_ENTRY_CENTS;
  const amountValid =
    amountCents !== null &&
    amountCents >= minAmountCents &&
    amountCents <= MAX_ENTRY_CENTS &&
    !(chipCountState?.error);
  const alreadyFinalCashedOut = isCashOut && cashOutKind === "final" && cashedOut;
  const counterparty = isPeerKind ? (others.find((player) => player.id === counterpartyId) ?? null) : null;
  // A player picked earlier (or in a resent entry) who has since left the table.
  const pickedGone = isPeerKind && counterpartyId !== null && counterparty === null;
  const ready =
    amountValid &&
    !pickedGone &&
    !alreadyFinalCashedOut &&
    (!isPeerKind || counterparty !== null) &&
    !ended;
  const amount = amountValid ? formatCurrency(amountCents, { trimWholeCents: true }) : null;
  // A seat no phone holds (other than the host's own) is confirmed by the host.
  const counterpartySeat = counterparty ? seats.find((seat) => seat.playerId === counterparty.id) : undefined;
  const hostConfirms = counterpartySeat !== undefined && !counterpartySeat.claimed && !counterpartySeat.isHost;
  const self = { id: me.id, name: me.name };

  const summary = alreadyFinalCashedOut
    ? "Your final cash-out is already recorded. Ask the host if it needs a correction."
    : !amount
      ? kind === "bank"
        ? "Pick how much you bought in for."
        : isCashOut
          ? usingChipCounter
            ? "Count the chips you're cashing out."
            : "Enter how much you're cashing out."
          : "Pick who and how much."
      : kind === "bank"
        ? `You buy ${amount} in chips from the bank.`
        : isCashOut
          ? cashOutKind === "partial"
            ? `You partially cash out ${amount} in chips.`
            : amountCents === 0
              ? `You cash out ${amount} (busted — final count).`
              : `You cash out ${amount} in chips (final count).`
          : !counterparty
            ? "Pick who."
            : foodActive
              ? kind === "give"
                ? `You paid ${amount} for ${counterparty.name}'s food. ${settleUpLine(counterparty, self, me.id, "food")}`
                : `${counterparty.name} paid ${amount} for your food. ${settleUpLine(self, counterparty, me.id, "food")}`
              : kind === "give"
                ? `You give ${counterparty.name} ${amount} in chips. ${settleUpLine(counterparty, self, me.id)}`
                : `You get ${amount} in chips from ${counterparty.name}. ${settleUpLine(self, counterparty, me.id)}`;

  const sendLabel = kind === "bank"
    ? "Record buy-in"
    : isCashOut
      ? cashOutKind === "partial"
        ? "Record partial cash-out"
        : amountValid && amountCents === 0
          ? `Confirm ${formatCurrency(0, { trimWholeCents: true })}`
          : "Record cash-out"
      : counterparty
        ? `Send to ${counterparty.name} to confirm`
        : "Send to confirm";

  const hint = !isPeerKind
    ? "Recorded right away."
    : !counterparty
      ? "Nothing is recorded until they confirm."
      : hostConfirms
        ? `${counterparty.name} has no phone here, so nothing is recorded until the host confirms.`
        : `Nothing is recorded until ${counterparty.name} confirms.`;

  function adjustChipCount(denominationId: string, delta: number) {
    setChipCounts((current) => {
      const raw = current[denominationId] ?? "";
      const parsed = /^\d+$/.test(raw) ? Number(raw) : 0;
      const next = Math.max(0, parsed + delta);
      if (next === 0) {
        const { [denominationId]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [denominationId]: String(next) };
    });
  }

  function updateChipCountInput(denominationId: string, value: string) {
    setChipCounts((current) => {
      if (value === "") {
        const { [denominationId]: _removed, ...rest } = current;
        return rest;
      }
      return { ...current, [denominationId]: value };
    });
  }

  async function send() {
    if (!ready || sending || amountCents === null) return;
    const chipCountBreakdown = usingChipCounter
      ? snapshotNonzeroChipCountLines(chipCountState?.lines ?? [])
      : undefined;
    const proposal: AgreementProposal = {
      kind,
      amountCents,
      ...(isCashOut ? { cashOutKind } : {}),
      ...(chipCountBreakdown !== undefined ? { chipCountBreakdown } : {}),
      ...(foodActive ? { category: "food" as const } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...(isPeerKind ? { counterpartyPlayerId: counterparty!.id } : {})
    };
    setSending(true);
    const sent = await onSend(
      { ...proposal, clientRequestId: requestIds.idFor(JSON.stringify(proposal)) },
      {
        kind,
        amountCents,
        ...(isCashOut ? { cashOutKind, cashOutEntryMode: effectiveCashOutMode, chipCounts } : {}),
        ...(foodActive ? { category: "food" as const } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
        ...(proposal.counterpartyPlayerId ? { counterpartyPlayerId: proposal.counterpartyPlayerId } : {}),
        ...(resendOf ? { resendOf } : {})
      }
    );
    if (sent) requestIds.clear();
    setSending(false);
  }

  function playerSub(player: Player): string {
    const netCents = summaryByPlayerId.get(player.id)?.netCents ?? 0;
    return netCents < 0 ? `In ${formatCurrency(-netCents, { trimWholeCents: true })}` : " ";
  }

  const whoSection = (
    <section className="panel guest-chips-section" aria-labelledby="chips-who">
      <h2 id="chips-who" ref={headingRef} tabIndex={-1}>
        {foodActive
          ? kind === "give"
            ? "Paid food for who?"
            : "Who paid for your food?"
          : kind === "give"
            ? "Give to who?"
            : "Buy from who?"}
      </h2>
      {others.length === 0 ? (
        <p className="muted">Nobody else is at the table yet.</p>
      ) : (
        <div className="guest-player-grid" role="group" aria-label="Player">
          {others.map((player) => (
            <button
              key={player.id}
              type="button"
              className="guest-player-option"
              aria-pressed={counterparty?.id === player.id}
              onClick={() => setCounterpartyId(player.id)}
            >
              <span>{player.name}</span>
              <small>{playerSub(player)}</small>
            </button>
          ))}
        </div>
      )}
    </section>
  );

  // Buying in is mostly about how much, so the amount leads there.
  const amountSection = (
    <section className="panel guest-chips-section" aria-labelledby="chips-amount">
      <h2 id="chips-amount" ref={kind === "bank" ? headingRef : undefined} tabIndex={-1}>How much?</h2>
      <label className="guest-amount-field">
        <span>Amount</span>
        <input
          aria-label="Amount"
          inputMode="decimal"
          placeholder="0"
          value={amountInput}
          onChange={(event) => setAmountInput(event.currentTarget.value)}
        />
      </label>
      {amountTooHigh ? (
        <span className="inline-error">Enter up to {formatCurrency(MAX_ENTRY_CENTS, { trimWholeCents: true })}; ask the host for more.</span>
      ) : null}
      <div className="guest-quick-amounts" role="group" aria-label="Quick amounts">
        {quickAmounts.map(({ cents, label }) => (
          <button
            key={cents}
            type="button"
            aria-pressed={amountCents === cents}
            onClick={() => setAmountInput(centsToInputValue(cents).replace(/\.00$/, ""))}
          >
            {label ? <span>{label}</span> : null}
            {label ? " " : null}
            <small>{formatCurrency(cents, { trimWholeCents: true })}</small>
          </button>
        ))}
      </div>
    </section>
  );

  const cashOutSection = (
    <section className="panel guest-chips-section" aria-labelledby="chips-cash-out">
      <div className="guest-cash-out-heading">
        <div>
          <h2 id="chips-cash-out" ref={isCashOut ? headingRef : undefined} tabIndex={-1}>
            {usingChipCounter ? "Count your chips" : "Cash out amount"}
          </h2>
          <p className="muted">
            {cashOutKind === "final"
              ? "End-of-night count — marks you cashed out."
              : "Mid-game payout — you're still at the table."}
          </p>
        </div>
      </div>

      <div className="guest-cash-out-controls">
        <div className="shape-segments guest-sub-segments" role="group" aria-label="Cash-out type">
          <button
            type="button"
            aria-pressed={cashOutKind === "final"}
            onClick={() => setCashOutKind("final")}
          >
            Final count
          </button>
          <button
            type="button"
            aria-pressed={cashOutKind === "partial"}
            onClick={() => setCashOutKind("partial")}
          >
            Partial
          </button>
        </div>
        {hasChipKey ? (
          <div className="shape-segments guest-sub-segments" role="group" aria-label="Cash-out entry mode">
            <button
              type="button"
              aria-pressed={effectiveCashOutMode === "chips"}
              onClick={() => setCashOutEntryMode("chips")}
            >
              By chips
            </button>
            <button
              type="button"
              aria-pressed={effectiveCashOutMode === "amount"}
              onClick={() => setCashOutEntryMode("amount")}
            >
              By amount
            </button>
          </div>
        ) : null}
      </div>

      {alreadyFinalCashedOut ? (
        <div className="notice notice-info" role="status">
          Your final cash-out is already recorded. Ask the host to correct it, or switch to Partial.
        </div>
      ) : null}

      {usingChipCounter ? (
        <>
          <div className="guest-chip-counter" role="group" aria-label="Chip counts">
            {chipDenominations.map((denomination) => {
              const raw = chipCounts[denomination.id] ?? "";
              const validCount = /^\d+$/.test(raw) ? Number(raw) : 0;
              const lineTotalCents = Number.isSafeInteger(validCount * denomination.valueCents)
                ? validCount * denomination.valueCents
                : 0;
              return (
                <div className="guest-chip-count-row" key={denomination.id}>
                  <span
                    className="chip-swatch"
                    style={{ backgroundColor: denomination.colorHex }}
                    aria-hidden="true"
                  />
                  <div className="guest-chip-meta">
                    <span className="guest-chip-label">{denomination.label}</span>
                    <span className="guest-chip-value">
                      {formatCurrency(denomination.valueCents)} each
                    </span>
                  </div>
                  <div className="guest-chip-stepper">
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Decrease ${denomination.label} chips`}
                      disabled={validCount <= 0 || alreadyFinalCashedOut || ended}
                      onClick={() => adjustChipCount(denomination.id, -1)}
                    >
                      <Minus size={15} aria-hidden="true" />
                    </button>
                    <input
                      aria-label={`${denomination.label} chip count`}
                      disabled={alreadyFinalCashedOut || ended}
                      inputMode="numeric"
                      placeholder="0"
                      value={raw}
                      onChange={(event) =>
                        updateChipCountInput(denomination.id, event.currentTarget.value)
                      }
                    />
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Increase ${denomination.label} chips`}
                      disabled={alreadyFinalCashedOut || ended}
                      onClick={() => adjustChipCount(denomination.id, 1)}
                    >
                      <Plus size={15} aria-hidden="true" />
                    </button>
                  </div>
                  <strong className="guest-chip-subtotal">
                    {formatCurrency(lineTotalCents)}
                  </strong>
                </div>
              );
            })}
          </div>
          <div className="guest-cash-out-total">
            <span>{cashOutKind === "final" ? "Final cash-out total" : "Partial cash-out total"}</span>
            <strong>{formatCurrency(chipCountState?.totalCents ?? 0)}</strong>
          </div>
          {chipCountState?.error ? (
            <span className="inline-error">{chipCountState.error}</span>
          ) : null}
          {amountTooHigh ? (
            <span className="inline-error">
              Enter up to {formatCurrency(MAX_ENTRY_CENTS, { trimWholeCents: true })}; ask the host for more.
            </span>
          ) : null}
        </>
      ) : (
        <>
          {!hasChipKey ? (
            <p className="muted">No chip values are set in Setup — enter your total amount.</p>
          ) : null}
          <label className="guest-amount-field">
            <span>Amount</span>
            <input
              aria-label="Amount"
              disabled={alreadyFinalCashedOut || ended}
              inputMode="decimal"
              placeholder="0"
              value={amountInput}
              onChange={(event) => setAmountInput(event.currentTarget.value)}
            />
          </label>
          {amountTooHigh ? (
            <span className="inline-error">
              Enter up to {formatCurrency(MAX_ENTRY_CENTS, { trimWholeCents: true })}; ask the host for more.
            </span>
          ) : null}
          {cashOutKind === "partial" ? (
            <div className="guest-quick-amounts" role="group" aria-label="Quick amounts">
              {quickAmounts.map(({ cents, label }) => (
                <button
                  key={cents}
                  type="button"
                  disabled={ended}
                  aria-pressed={amountCents === cents}
                  onClick={() => setAmountInput(centsToInputValue(cents).replace(/\.00$/, ""))}
                >
                  {label ? <span>{label}</span> : null}
                  {label ? " " : null}
                  <small>{formatCurrency(cents, { trimWholeCents: true })}</small>
                </button>
              ))}
            </div>
          ) : (
            <div className="guest-busted-row">
              <button
                type="button"
                className="text-button"
                disabled={alreadyFinalCashedOut || ended}
                aria-pressed={amountCents === 0}
                onClick={() => setAmountInput("0")}
              >
                Busted ({formatCurrency(0, { trimWholeCents: true })})
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );

  return (
    <div className="guest-tab guest-chips-tab">
      <div className="guest-tab-column">
        {notice ? <div className="notice notice-warning">{notice}</div> : null}
        {ended ? <div className="notice notice-info">The host ended this game.</div> : null}
        {pickedGone ? (
          <div className="notice notice-warning" role="status">
            The player you picked isn’t at the table any more. Pick again.
          </div>
        ) : null}
        <div className="shape-segments guest-kind-segments" role="group" aria-label="Entry type">
          {kindOrder.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={kind === option}
              onClick={() => {
                setKind(option);
                if (option === "bank" || option === "cash_out") setIsFood(false);
              }}
            >
              {kindLabels[option]}
            </button>
          ))}
        </div>

        {kind === "bank" ? amountSection : isCashOut ? cashOutSection : (
          <>
            {whoSection}
            {amountSection}
          </>
        )}

        {isPeerKind ? (
          <div className="guest-food-option">
            <label className={`food-category-toggle ${foodActive ? "is-checked" : ""}`}>
              <input
                type="checkbox"
                checked={isFood}
                onChange={(event) => setIsFood(event.currentTarget.checked)}
              />
              <span>
                <span>Food / non-poker expense</span>
                <small>Counts at settle-up, hidden from mid-game totals</small>
              </span>
            </label>
            {foodActive ? (
              <label className="guest-food-note">
                <span className="sr-only">Note</span>
                <input
                  aria-label="Food note"
                  maxLength={200}
                  placeholder="Note (optional): pizza, drinks…"
                  value={noteInput}
                  onChange={(event) => setNoteInput(event.currentTarget.value)}
                />
              </label>
            ) : null}
          </div>
        ) : null}

        <p className={`guest-chips-summary ${foodActive ? "is-food" : ""}`} aria-live="polite">
          {summary}
          {foodActive && amount && counterparty ? (
            <small className="guest-chips-summary-sub">Hidden from mid-game totals — included at settle-up.</small>
          ) : null}
        </p>

        <div className="guest-chips-send">
          <button
            className={isCashOut && cashOutKind === "final" && amountValid && amountCents === 0 ? "text-button" : "primary-button"}
            type="button"
            disabled={!ready || sending}
            onClick={() => void send()}
          >
            {sending ? (!isPeerKind ? "Recording…" : "Sending…") : sendLabel}
          </button>
          <p className="muted">{hint}</p>
        </div>

        <button className="guest-ask-host" type="button" onClick={onAskHost}>
          Something else? Ask the host
        </button>
      </div>
    </div>
  );
}
