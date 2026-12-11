import { useDraggable } from "@dnd-kit/core";
import { CSS } from "@dnd-kit/utilities";
import { useCallback } from "react";
import {
  ArrowRightLeft,
  BadgeDollarSign,
  CircleDollarSign,
  HandCoins,
  Pencil,
  Move
} from "lucide-react";
import { describeSignedMoney, formatCurrency } from "../domain/money";
import { useCurrencyCode } from "./CurrencyContext";
import type { Player, PlayerLedgerSummary } from "../domain/pokerTypes";

type PlayerSeatProps = {
  /** Whether the player's final chip count is recorded, which makes their net a result. */
  cashedOut?: boolean;
  cinematic?: boolean;
  compactView?: boolean;
  layoutEditing?: boolean;
  player: Player;
  hideActions?: boolean;
  /** The viewing guest's own seat, marked "You". */
  isYou?: boolean;
  readOnly: boolean;
  recentlyUpdated?: boolean;
  summary?: PlayerLedgerSummary;
  onBuyIn: (player: Player) => void;
  onCashOut: (player: Player) => void;
  onEdit: (player: Player) => void;
  onSeatElementChange?: (playerId: Player["id"], element: HTMLElement | null) => void;
  onStartTransfer: (fromPlayer: Player) => void;
};

export function PlayerSeat({
  cashedOut = false,
  cinematic = false,
  compactView = false,
  layoutEditing = false,
  player,
  hideActions = false,
  isYou = false,
  readOnly,
  recentlyUpdated = false,
  summary,
  onBuyIn,
  onCashOut,
  onEdit,
  onSeatElementChange,
  onStartTransfer
}: PlayerSeatProps) {
  const currencyCode = useCurrencyCode();
  const seatDrag = useDraggable({
    id: layoutEditing ? `table-seat:${player.seatIndex}` : `seat:${player.id}`,
    disabled: readOnly || !layoutEditing
  });
  const bucketDrag = useDraggable({
    id: `bucket:${player.id}`,
    disabled: readOnly || layoutEditing || compactView
  });

  const netCents = summary?.netCents ?? 0;
  const hasBoughtIn = (summary?.bankBuyInsCents ?? 0) > 0;
  // Until the final count, the net leaves out the chips the player still holds, so a
  // negative net is what they are in for rather than a loss, and is not shown in red.
  const inForCents = !cashedOut && netCents < 0 ? -netCents : 0;
  const netClass =
    netCents > 0 ? "positive" : netCents < 0 && inForCents === 0 ? "negative" : "neutral";
  const buyInTitle = hasBoughtIn
    ? compactView
      ? "Record rebuy"
      : "Record one-tap default rebuy"
    : "Record default buy-in";
  // Icon buttons repeat on every seat, so each name says whose seat it acts on. In the compact
  // list the visible word leads the name, so speech input can use what is on screen.
  const actionLabel = (visible: string, full: string) =>
    compactView ? `${visible} for ${player.name}` : `${full} for ${player.name}`;
  const setSeatNodeRef = useCallback(
    (element: HTMLElement | null) => {
      seatDrag.setNodeRef(element);
      onSeatElementChange?.(player.id, element);
    },
    [onSeatElementChange, player.id, seatDrag.setNodeRef]
  );

  return (
    <article
      ref={setSeatNodeRef}
      className={[
        "player-seat",
        compactView ? "is-compact" : "",
        hideActions ? "is-view-only" : "",
        isYou ? "is-you" : "",
        cinematic ? "is-cinematic" : "",
        cashedOut ? "is-cashed-out" : "",
        recentlyUpdated ? "is-recently-updated" : ""
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        transform: CSS.Translate.toString(seatDrag.transform)
      }}
    >
      {layoutEditing ? (
        <div className="seat-topline">
          <button
            className="icon-button drag-handle"
            type="button"
            disabled={readOnly}
            title="Drag to move physical seat"
            aria-label={`Drag to move seat ${player.seatIndex + 1} (${player.name})`}
            ref={seatDrag.setActivatorNodeRef}
            {...seatDrag.attributes}
            {...seatDrag.listeners}
          >
            <Move size={15} />
          </button>
          <span>Seat {player.seatIndex + 1}</span>
          <button
            className="icon-button"
            type="button"
            disabled={readOnly || layoutEditing}
            title="Rename player"
            aria-label={`Rename player ${player.name}`}
            onClick={() => onEdit(player)}
          >
            <Pencil size={14} />
          </button>
        </div>
      ) : null}

      <div className="seat-name-row">
        <h3>{player.name}</h3>
        {isYou ? <span className="seat-you-badge">You</span> : null}
        {cinematic && cashedOut ? <span className="seat-cashed-out-badge">Out</span> : null}
        {!layoutEditing && !hideActions ? (
          <button
            className="icon-button"
            type="button"
            disabled={readOnly}
            title="Rename player"
            aria-label={`Rename player ${player.name}`}
            onClick={() => onEdit(player)}
          >
            <Pencil size={14} />
          </button>
        ) : null}
      </div>
      <p className={`seat-net ${netClass}`}>
        {inForCents > 0
          ? `in for ${formatCurrency(inForCents, currencyCode)}`
          : describeSignedMoney(netCents, currencyCode)}
      </p>

      {!hideActions ? <div className="seat-actions">
        <button
          className="icon-button"
          type="button"
          disabled={readOnly || layoutEditing}
          title={buyInTitle}
          aria-label={actionLabel(hasBoughtIn ? "Rebuy" : "Buy in", buyInTitle)}
          onClick={() => onBuyIn(player)}
        >
          <HandCoins size={16} />
          <span className="seat-action-label" aria-hidden={!compactView}>{hasBoughtIn ? "Rebuy" : "Buy in"}</span>
        </button>
        <button
          className="icon-button"
          type="button"
          disabled={readOnly || layoutEditing}
          title="Record partial cash-out"
          aria-label={actionLabel("Cash out", "Record partial cash-out")}
          onClick={() => onCashOut(player)}
        >
          <BadgeDollarSign size={16} />
          <span className="seat-action-label" aria-hidden={!compactView}>Cash out</span>
        </button>
        <button
          className="icon-button"
          type="button"
          disabled={readOnly || layoutEditing}
          title="Start player transaction"
          aria-label={actionLabel("Transaction", "Start player transaction")}
          onClick={() => onStartTransfer(player)}
        >
          <ArrowRightLeft size={16} />
          <span className="seat-action-label" aria-hidden={!compactView}>Transaction</span>
        </button>
        {!compactView ? (
          <button
            ref={bucketDrag.setNodeRef}
            className="icon-button chip-drag"
            type="button"
            disabled={readOnly}
            title="Drag onto another player to record a rebuy from this player"
            aria-label={`Drag onto another player to record a rebuy from ${player.name}`}
            style={{
              transform: CSS.Translate.toString(bucketDrag.transform)
            }}
            {...bucketDrag.attributes}
            {...bucketDrag.listeners}
          >
            <CircleDollarSign size={17} />
          </button>
        ) : null}
      </div> : null}
    </article>
  );
}
