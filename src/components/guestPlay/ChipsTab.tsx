import { useEffect, useRef, useState } from "react";
import { centsToInputValue, parseMoneyToCents } from "../../domain/money";
import type { Player, PlayerLedgerSummary } from "../../domain/pokerTypes";
import type { AgreementKind, AgreementProposal, SeatOption } from "../../session/types";
import { useFormatCurrency } from "../CurrencyContext";
import { settleUpLine } from "./agreementText";
import { createChipsRequestIds, type ChipsRequestIds } from "./chipsRequestIds";
import type { ChipsDraft } from "./types";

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
const kindOrder = ["bank", "give", "buy"] as const satisfies readonly AgreementKind[];
const kindLabels: Record<AgreementKind, string> = {
  bank: "Buy in",
  give: "Give to",
  buy: "Buy from"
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

type ChipsTabProps = {
  me: Player;
  players: Player[];
  summaryByPlayerId: Map<string, PlayerLedgerSummary>;
  seats: SeatOption[];
  defaultBuyInCents: number;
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

/** Chips: Give to / Buy from another player, or From bank, sent to another phone to confirm. */
export function ChipsTab({
  me,
  players,
  summaryByPlayerId,
  seats,
  defaultBuyInCents,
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
  const [kind, setKind] = useState<AgreementKind>(initialDraft?.kind ?? "bank");
  const [isFood, setIsFood] = useState(initialDraft?.category === "food");
  const [noteInput, setNoteInput] = useState(initialDraft?.note ?? "");
  const [counterpartyId, setCounterpartyId] = useState<string | null>(initialDraft?.counterpartyPlayerId ?? null);
  const [witnessId, setWitnessId] = useState<string | null>(initialDraft?.witnessPlayerId ?? null);
  const [amountInput, setAmountInput] = useState(() => amountInputFor(initialDraft));
  const [sending, setSending] = useState(false);
  const resendOf = initialDraft?.resendOf;
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Only on opening, so later renders leave focus where it is.
  const focusOnMount = useRef(focusOnOpen);
  useEffect(() => {
    if (focusOnMount.current) headingRef.current?.focus();
  }, []);

  const foodActive = kind !== "bank" && isFood;
  const trimmedNote = foodActive ? noteInput.trim() : "";

  const draft: ChipsDraft = {
    kind,
    amountInput,
    ...(foodActive ? { category: "food" as const } : {}),
    ...(foodActive && noteInput ? { note: noteInput } : {}),
    ...(counterpartyId ? { counterpartyPlayerId: counterpartyId } : {}),
    ...(witnessId ? { witnessPlayerId: witnessId } : {}),
    ...(resendOf ? { resendOf } : {})
  };
  const draftKey = JSON.stringify(draft);
  const reportDraft = useRef(onDraftChange);
  reportDraft.current = onDraftChange;
  useEffect(() => {
    reportDraft.current?.(JSON.parse(draftKey) as ChipsDraft);
  }, [draftKey]);

  const quickAmounts = chipsQuickAmounts(defaultBuyInCents);
  const amountCents = amountInput.trim() === "" ? null : parseMoneyToCents(amountInput);
  const amountValid = amountCents !== null && amountCents > 0 && amountCents <= MAX_ENTRY_CENTS;
  const counterparty = kind === "bank" ? null : (others.find((player) => player.id === counterpartyId) ?? null);
  const witness = kind === "bank" ? (others.find((player) => player.id === witnessId) ?? null) : null;
  // A player picked earlier (or in a resent entry) who has since left the table.
  const pickedGone = kind === "bank"
    ? witnessId !== null && witness === null
    : counterpartyId !== null && counterparty === null;
  const ready = amountValid && !pickedGone && (kind === "bank" || counterparty !== null) && !ended;
  const amount = amountValid ? formatCurrency(amountCents, { trimWholeCents: true }) : null;
  // A seat no phone holds (other than the host's own) is confirmed by the host.
  const counterpartySeat = counterparty ? seats.find((seat) => seat.playerId === counterparty.id) : undefined;
  const hostConfirms = counterpartySeat !== undefined && !counterpartySeat.claimed && !counterpartySeat.isHost;
  const self = { id: me.id, name: me.name };

  const summary = !amount
    ? kind === "bank"
      ? "Pick how much you bought in for."
      : "Pick who and how much."
    : kind === "bank"
      ? `You buy ${amount} in chips from the bank.`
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
    ? witness ? `Ask ${witness.name} to confirm` : "Ask for a witness"
    : counterparty ? `Send to ${counterparty.name} to confirm` : "Send to confirm";
  const hint = kind === "bank"
    ? witness
      ? `Nothing is recorded until ${witness.name} says they saw it.`
      : "Shows up in everyone’s Inbox until someone taps “I saw it”."
    : !counterparty
      ? "Nothing is recorded until they confirm."
      : hostConfirms
        ? `${counterparty.name} has no phone here, so nothing is recorded until the host confirms.`
        : `Nothing is recorded until ${counterparty.name} confirms.`;

  async function send() {
    if (!ready || sending || amountCents === null) return;
    const proposal: AgreementProposal = {
      kind,
      amountCents,
      ...(foodActive ? { category: "food" as const } : {}),
      ...(trimmedNote ? { note: trimmedNote } : {}),
      ...(kind === "bank"
        ? witness ? { witnessPlayerId: witness.id } : {}
        : { counterpartyPlayerId: counterparty!.id })
    };
    setSending(true);
    const sent = await onSend(
      { ...proposal, clientRequestId: requestIds.idFor(JSON.stringify(proposal)) },
      {
        kind,
        amountCents,
        ...(foodActive ? { category: "food" as const } : {}),
        ...(trimmedNote ? { note: trimmedNote } : {}),
        ...(proposal.counterpartyPlayerId ? { counterpartyPlayerId: proposal.counterpartyPlayerId } : {}),
        ...(proposal.witnessPlayerId ? { witnessPlayerId: proposal.witnessPlayerId } : {}),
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
      {kind === "bank" ? (
        <>
          <div>
            <h2 id="chips-who">Who saw it?</h2>
            <p className="muted">Another player confirms they saw the buy-in.</p>
          </div>
          <div className="guest-player-grid" role="group" aria-label="Witness">
            <button
              type="button"
              className="guest-player-option is-wide"
              aria-pressed={witnessId === null}
              onClick={() => setWitnessId(null)}
            >
              <span>Anyone at the table</span>
            </button>
            {others.map((player) => (
              <button
                key={player.id}
                type="button"
                className="guest-player-option"
                aria-pressed={witness?.id === player.id}
                onClick={() => setWitnessId(witness?.id === player.id ? null : player.id)}
              >
                <span>{player.name}</span>
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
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
        </>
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
      {amountCents !== null && amountCents > MAX_ENTRY_CENTS ? (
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

  return (
    <div className="guest-tab guest-chips-tab">
      <div className="guest-tab-column">
        {notice ? <div className="notice notice-warning">{notice}</div> : null}
        {ended ? <div className="notice notice-info">The host ended this game.</div> : null}
        {pickedGone ? (
          <div className="notice notice-warning" role="status">
            {kind === "bank"
              ? "The player you asked to see it isn’t at the table any more. Pick who saw it."
              : "The player you picked isn’t at the table any more. Pick again."}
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
                if (option === "bank") setIsFood(false);
              }}
            >
              {kindLabels[option]}
            </button>
          ))}
        </div>

        {kind === "bank" ? amountSection : whoSection}
        {kind === "bank" ? whoSection : amountSection}

        {kind !== "bank" ? (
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
          <button className="primary-button" type="button" disabled={!ready || sending} onClick={() => void send()}>
            {sending ? "Sending…" : sendLabel}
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
