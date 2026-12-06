import { X } from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { centsToInputValue, parseMoneyToCents } from "../../domain/money";
import type { PlayerId, PlayerLedgerSummary, Transaction } from "../../domain/pokerTypes";
import { createId } from "../../state/seedGame";
import { LedgerImpactPreview } from "../TransferPreview";
import { TransferQuickAmountButtons } from "../TransferQuickAmountButtons";
import { backdropCloseProps, useDialogFocus } from "../useDialogFocus";

export type RebuyDraft = {
  playerId: PlayerId;
  amountInput: string;
  note: string;
};

type RebuyDialogProps = {
  rebuyDraft: RebuyDraft;
  setRebuyDraft: Dispatch<SetStateAction<RebuyDraft | null>>;
  rebuyError: string | null;
  setRebuyError: Dispatch<SetStateAction<string | null>>;
  bankBalanceCents: number;
  defaultBuyInCents: number;
  summaryByPlayerId: Map<PlayerId, PlayerLedgerSummary>;
  onAddTransaction: (transaction: Transaction) => boolean;
  playerName: (playerId: PlayerId) => string;
};

export function RebuyDialog({
  rebuyDraft,
  setRebuyDraft,
  rebuyError,
  setRebuyError,
  bankBalanceCents,
  defaultBuyInCents,
  summaryByPlayerId,
  onAddTransaction,
  playerName
}: RebuyDialogProps) {
  const dialogRef = useDialogFocus<HTMLElement>(true, () => setRebuyDraft(null));

  function confirmRebuy() {
    if (!rebuyDraft) return;
    const amountCents = parseMoneyToCents(rebuyDraft.amountInput);
    if (!amountCents || amountCents <= 0) {
      setRebuyError("Enter a positive rebuy amount.");
      return;
    }

    const added = onAddTransaction({
      id: createId("transaction"),
      type: "bank_buy_in",
      createdAt: new Date().toISOString(),
      amountCents,
      toPlayerId: rebuyDraft.playerId,
      note: rebuyDraft.note.trim() || undefined
    });

    if (added) {
      setRebuyDraft(null);
      setRebuyError(null);
    }
  }

  const rebuyAmountCents = rebuyDraft ? parseMoneyToCents(rebuyDraft.amountInput) : null;
  const rebuyPlayerNet = rebuyDraft
    ? summaryByPlayerId.get(rebuyDraft.playerId)?.netCents ?? 0
    : 0;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      {...backdropCloseProps(() => setRebuyDraft(null))}
    >
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal table-action-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Rebuy"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            confirmRebuy();
          }}
        >
          <div className="modal-heading">
            <div>
              <p className="eyebrow">Rebuy</p>
              <h2>Rebuy {playerName(rebuyDraft.playerId)}</h2>
            </div>
            <button
              className="icon-button"
              type="button"
              onClick={() => setRebuyDraft(null)}
              title="Close"
              aria-label="Close"
            >
              <X size={17} />
            </button>
          </div>

          <p className="muted modal-description">
            Record a rebuy from the chip pool for a full, partial, or custom amount.
          </p>

          <div className="form-grid two">
            <label>
              <span>Amount</span>
              <input
                inputMode="decimal"
                value={rebuyDraft.amountInput}
                onChange={(event) => {
                  setRebuyDraft({
                    ...rebuyDraft,
                    amountInput: event.currentTarget.value
                  });
                  setRebuyError(null);
                }}
              />
            </label>
            <label>
              <span>Note</span>
              <input
                value={rebuyDraft.note}
                placeholder="Optional"
                onChange={(event) =>
                  setRebuyDraft({
                    ...rebuyDraft,
                    note: event.currentTarget.value
                  })
                }
              />
            </label>
          </div>

          {defaultBuyInCents > 0 ? (
            <div className="quick-amounts">
              <TransferQuickAmountButtons
                defaultBuyInCents={defaultBuyInCents}
                onSelect={(amountCents) => {
                  setRebuyDraft({
                    ...rebuyDraft,
                    amountInput: centsToInputValue(amountCents)
                  });
                  setRebuyError(null);
                }}
              />
            </div>
          ) : null}

          {rebuyAmountCents !== null && rebuyAmountCents > 0 ? (
            <LedgerImpactPreview
              ariaLabel="Rebuy preview"
              impacts={[
                {
                  currentCents: rebuyPlayerNet,
                  deltaCents: -rebuyAmountCents,
                  name: playerName(rebuyDraft.playerId),
                  role: "Player net"
                },
                {
                  currentCents: bankBalanceCents,
                  deltaCents: rebuyAmountCents,
                  name: "Chip Pool",
                  role: "In play"
                }
              ]}
            />
          ) : null}

          {rebuyError ? <div className="notice notice-warning">{rebuyError}</div> : null}
          <div className="modal-actions">
            <button type="button" onClick={() => setRebuyDraft(null)}>
              Cancel
            </button>
            <button className="primary-button" type="submit">
              Record rebuy
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
