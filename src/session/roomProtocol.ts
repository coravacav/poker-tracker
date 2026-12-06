import { withoutAgreementMetadata, withUsableAgreementMetadata } from "../domain/agreementMetadata";
import type { GameState, Transaction } from "../domain/pokerTypes";
import { cleanNotPersonIds, isValidPersonId } from "../domain/people";
import { normalizeLegacyPlayerTransaction } from "../domain/playerTransactions";
import { sanitizeSettlementPins } from "../domain/settlement";
import { normalizeVenmoHandle } from "../domain/venmo";
import { toCurrencyCode } from "../domain/money";
import { schemaVersionForCurrency, validatePersistedState } from "../domain/validation";
import { gameReducer, type GameAction } from "../state/gameReducer";

export const MAX_ROOM_SNAPSHOT_BYTES = 700_000;
export const MAX_ROOM_TRANSACTIONS = 5_000;
export const MAX_ROOM_ACTIONS = 10_000;
export const MAX_ROOM_GUESTS = 50;
export const MAX_ROOM_PLAYERS = 24;
/** Guest records (including revoked ones) a single room may accumulate. */
export const MAX_ROOM_GUEST_RECORDS = 200;
/** Longest note (or void reason) a submitted room transaction may carry. */
export const MAX_ROOM_NOTE_LENGTH = 500;
/** Longest game or player name a room action may set. */
export const MAX_ROOM_NAME_LENGTH = 200;

const HOSTED_ACTION_TYPES = new Set<GameAction["type"]>([
  "set_game_name",
  "set_default_buy_in",
  "set_currency",
  "set_chip_denominations",
  "set_table_shape",
  "move_table_seat",
  "move_player_to_seat",
  "set_player_count",
  "add_player",
  "replace_active_players",
  "rename_player",
  "set_player_venmo_handle",
  "archive_player",
  "reorder_players",
  "add_transaction",
  "add_transactions",
  "save_cash_out_draft",
  "clear_cash_out_draft",
  "start_cash_out_correction",
  "record_cash_out",
  "replace_cash_out",
  "flip_transaction",
  "void_transaction",
  "set_transaction_category",
  "undo_recent_transaction",
  "pin_settlement_payment",
  "set_settlement_pin_status",
  "unpin_settlement_payment",
  "clear_settlement_pins"
]);

/**
 * Host actions the server may apply on top of changes the host has not seen
 * yet, when those changes were made by the server itself (for example an entry
 * two players agreed on). Each one targets ids or only adds, and is re-run
 * through the reducer and validation against the latest state. Anything that
 * reorders, removes, depends on "the latest entry", or changes what an amount
 * or a seat means (currency, names, final cash-outs, settlement pins) is left out.
 */
const REBASEABLE_HOSTED_ACTION_TYPES = new Set<GameAction["type"]>([
  "set_game_name",
  "set_default_buy_in",
  "set_chip_denominations",
  "set_table_shape",
  "add_player",
  "set_player_venmo_handle",
  "add_transaction",
  "add_transactions",
  "save_cash_out_draft",
  "clear_cash_out_draft",
  "start_cash_out_correction",
  "replace_cash_out",
  "flip_transaction",
  "void_transaction",
  "set_transaction_category",
  "unpin_settlement_payment",
  "clear_settlement_pins"
  // Left out on purpose: set_currency, rename_player, record_cash_out,
  // pin_settlement_payment, and set_settlement_pin_status depend on balances or
  // identities that a peer-confirmed agreement the host has not seen may change.
]);

export function isRebaseableHostedAction(action: unknown): boolean {
  if (!action || typeof action !== "object") return false;
  const type = (action as { type?: unknown }).type;
  return typeof type === "string" && REBASEABLE_HOSTED_ACTION_TYPES.has(type as GameAction["type"]);
}

function jsonSize(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function normalizeGameState(state: GameState): GameState {
  const playerIds = new Set(state.players.map((player) => player.id));
  const settlementPins = sanitizeSettlementPins(state.settlementPins, state.players);
  // Validated before it gets here; the fallback only guards the type.
  const currencyCode = toCurrencyCode(state.settings.currencyCode);
  const normalized: GameState = {
    // 7 for US dollars so rooms keep the shape older clients sent and accept.
    schemaVersion: schemaVersionForCurrency(currencyCode),
    localGameId: state.localGameId,
    settings: {
      gameName: state.settings.gameName,
      currencyCode,
      defaultBuyInCents: state.settings.defaultBuyInCents,
      tableShape: state.settings.tableShape,
      tableSeatPlacements: state.settings.tableSeatPlacements.map(({ seatIndex, rail, order }) => ({
        seatIndex,
        rail,
        order
      })),
      chipDenominations: state.settings.chipDenominations.map(
        ({ id, label, colorHex, valueCents }) => ({ id, label, colorHex, valueCents })
      ),
      createdAt: state.settings.createdAt
    },
    players: state.players.map(
      ({ id, name, seatIndex, isActive, personId, notPersonIds, venmoHandle }) => {
        const usableVenmoHandle = normalizeVenmoHandle(venmoHandle);
        const usableNotPersonIds = cleanNotPersonIds(notPersonIds);
        return {
          id,
          name,
          seatIndex,
          isActive,
          // Host-device people links (and corrections to them) ride along so
          // the host's copy keeps them; sanitizeGuestState strips both.
          ...(isValidPersonId(personId) ? { personId } : {}),
          ...(usableNotPersonIds ? { notPersonIds: usableNotPersonIds } : {}),
          // Set by the host for settlement pay links; guests see it too.
          ...(usableVenmoHandle ? { venmoHandle: usableVenmoHandle } : {})
        };
      }
    ),
    transactions: state.transactions.map(
      ({
        id,
        type,
        createdAt,
        amountCents,
        fromPlayerId,
        toPlayerId,
        coveredByPlayerId,
        coveredPlayerId,
        bankDirection,
        category,
        cashOutKind,
        note,
        flippedFromTransactionId,
        chipCountBreakdown,
        correctsTransactionId,
        voidedAt,
        voidReason,
        proposedByPlayerId,
        confirmedByPlayerId,
        agreementId,
        confirmedVia
      }) =>
        withUsableAgreementMetadata(normalizeLegacyPlayerTransaction({
          id,
          type,
          createdAt,
          amountCents,
          fromPlayerId,
          toPlayerId,
          coveredByPlayerId,
          coveredPlayerId,
          bankDirection,
          category,
          cashOutKind,
          note,
          flippedFromTransactionId,
          chipCountBreakdown: chipCountBreakdown?.map(
            ({ denominationId, label, colorHex, valueCents, count }) => ({
              denominationId,
              label,
              colorHex,
              valueCents,
              count
            })
          ),
          correctsTransactionId,
          voidedAt,
          voidReason,
          proposedByPlayerId,
          confirmedByPlayerId,
          agreementId,
          confirmedVia
        }), playerIds)
    ),
    cashOutDrafts: state.cashOutDrafts.map(({ playerId, lines, correctingTransactionId }) => ({
      playerId,
      lines: lines.map(({ denominationId, label, colorHex, valueCents, count }) => ({
        denominationId,
        label,
        colorHex,
        valueCents,
        count
      })),
      correctingTransactionId
    })),
    // Omitted when empty so pin-free rooms keep the shape older clients sent.
    ...(settlementPins.length > 0 ? { settlementPins } : {})
  };
  return JSON.parse(JSON.stringify(normalized)) as GameState;
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

/** Text fields validatePersistedState leaves alone but a shared room relies on. */
function hasValidTransactionTextFields(transaction: Transaction): boolean {
  return (
    isOptionalString(transaction.note) &&
    isOptionalString(transaction.voidedAt) &&
    isOptionalString(transaction.voidReason) &&
    (transaction.flippedFromTransactionId === undefined ||
      (typeof transaction.flippedFromTransactionId === "string" &&
        transaction.flippedFromTransactionId.length > 0))
  );
}

export function roomStateError(state: unknown): string | null {
  if (
    !validatePersistedState(state) ||
    (state.schemaVersion !== 6 && state.schemaVersion !== 7 && state.schemaVersion !== 8) ||
    !(state as GameState).transactions.every(hasValidTransactionTextFields)
  ) {
    return "Game state does not match the current schema.";
  }
  if (state.players.length > MAX_ROOM_PLAYERS) {
    return `Shared games support at most ${MAX_ROOM_PLAYERS} players.`;
  }
  if (state.transactions.length > MAX_ROOM_TRANSACTIONS) {
    return `Shared games support at most ${MAX_ROOM_TRANSACTIONS} transactions.`;
  }
  if (jsonSize(state) > MAX_ROOM_SNAPSHOT_BYTES) {
    return "The game is too large to share as a room snapshot.";
  }
  return null;
}

export type ApplyHostedActionOptions = {
  /**
   * Keep proposedBy/confirmedBy/agreement metadata on submitted transactions.
   * Only for transactions the server built itself; anything a host or guest
   * submits has that metadata stripped.
   */
  trustAgreementMetadata?: boolean;
};

function withServerTransactionMetadata(
  transaction: unknown,
  nowIso: string,
  createTransactionId: () => string,
  options: ApplyHostedActionOptions
): Transaction | null {
  if (!transaction || typeof transaction !== "object") return null;
  const submitted = transaction as Transaction;
  if (
    submitted.note !== undefined &&
    (typeof submitted.note !== "string" || submitted.note.length > MAX_ROOM_NOTE_LENGTH)
  ) {
    return null;
  }
  // A new entry is never already voided or a flip; only the reducer sets those.
  const {
    voidedAt: _voidedAt,
    voidReason: _voidReason,
    flippedFromTransactionId: _flippedFromTransactionId,
    ...fresh
  } = options.trustAgreementMetadata ? submitted : withoutAgreementMetadata(submitted);
  return {
    ...fresh,
    id: createTransactionId(),
    createdAt: nowIso
  };
}

/**
 * Names the action set or changed that are too long. Only changed values are
 * checked, so a room created before the limit keeps working.
 */
function changedNameError(currentState: GameState, nextState: GameState): string | null {
  if (
    nextState.settings.gameName !== currentState.settings.gameName &&
    nextState.settings.gameName.length > MAX_ROOM_NAME_LENGTH
  ) {
    return `Game names can be at most ${MAX_ROOM_NAME_LENGTH} characters.`;
  }
  const currentNames = new Map(currentState.players.map((player) => [player.id, player.name]));
  const tooLong = nextState.players.some(
    (player) =>
      currentNames.get(player.id) !== player.name && player.name.length > MAX_ROOM_NAME_LENGTH
  );
  return tooLong ? `Player names can be at most ${MAX_ROOM_NAME_LENGTH} characters.` : null;
}

export function applyHostedAction(
  state: GameState,
  actionValue: unknown,
  nowIso: string,
  createTransactionId: () => string,
  options: ApplyHostedActionOptions = {}
): { state: GameState } | { error: string } {
  if (!actionValue || typeof actionValue !== "object") {
    return { error: "Action must be an object." };
  }

  const candidate = actionValue as { type?: unknown; [key: string]: unknown };
  if (
    typeof candidate.type !== "string" ||
    !HOSTED_ACTION_TYPES.has(candidate.type as GameAction["type"])
  ) {
    return { error: "That action is not allowed in a shared room." };
  }

  if (jsonSize(candidate) > 100_000) {
    return { error: "Action payload is too large." };
  }

  let action: GameAction;
  if (candidate.type === "add_transaction" || candidate.type === "record_cash_out") {
    const transaction = withServerTransactionMetadata(
      candidate.transaction,
      nowIso,
      createTransactionId,
      options
    );
    if (!transaction) return { error: "Transaction details are required." };
    action = { ...candidate, transaction } as GameAction;
  } else if (candidate.type === "add_transactions") {
    if (!Array.isArray(candidate.transactions) || candidate.transactions.length > MAX_ROOM_PLAYERS) {
      return { error: "Enter a valid bounded transaction batch." };
    }
    const transactions = candidate.transactions.map((transaction) =>
      withServerTransactionMetadata(transaction, nowIso, createTransactionId, options)
    );
    if (transactions.some((transaction) => transaction === null)) {
      return { error: "Every transaction in the batch must be valid." };
    }
    action = { type: "add_transactions", transactions: transactions as Transaction[] };
  } else if (candidate.type === "replace_cash_out") {
    const replacement = withServerTransactionMetadata(
      candidate.replacement,
      nowIso,
      createTransactionId,
      options
    );
    if (!replacement || typeof candidate.originalTransactionId !== "string") {
      return { error: "Cash-out replacement details are required." };
    }
    action = {
      type: "replace_cash_out",
      originalTransactionId: candidate.originalTransactionId,
      replacement
    };
  } else if (candidate.type === "undo_recent_transaction") {
    action = { ...candidate, requestedAt: nowIso } as GameAction;
  } else {
    action = candidate as GameAction;
  }

  try {
    const currentState = normalizeGameState(state);
    const nextState = normalizeGameState(gameReducer(currentState, action));
    if (JSON.stringify(nextState) === JSON.stringify(currentState)) {
      return { error: "The action did not apply to the current room state." };
    }
    const validationError = changedNameError(currentState, nextState) ?? roomStateError(nextState);
    return validationError ? { error: validationError } : { state: nextState };
  } catch {
    return { error: "Action payload is invalid." };
  }
}

/** What the watch link shows: the guest view without settlement pay handles. */
export function sanitizeSpectatorState(state: GameState): GameState {
  const guestState = sanitizeGuestState(state);
  return {
    ...guestState,
    players: guestState.players.map(({ venmoHandle: _venmoHandle, ...player }) => player)
  };
}

export function sanitizeGuestState(state: GameState): GameState {
  const normalized = normalizeGameState(state);
  return {
    ...normalized,
    // People links (and corrections to them) point into the host's device-local
    // directory; guests have no use for them.
    players: normalized.players.map(
      ({ personId: _personId, notPersonIds: _notPersonIds, ...player }) => player
    ),
    cashOutDrafts: []
  };
}
