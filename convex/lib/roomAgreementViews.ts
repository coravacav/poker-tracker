// What guests and the host see of agreements (convex/lib/roomAgreements.ts):
// a guest's Inbox buckets and the host's Needs you. Every read is indexed and
// bounded by the per-guest caps in agreementCleanup.ts.
import { hashSecret } from "./capabilities";
import { MAX_PENDING_REQUESTS_PER_GUEST } from "./roomGuests";
import { MAX_ROOM_GUESTS } from "../../src/session/roomProtocol";
import type { GameState } from "../../src/domain/pokerTypes";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { MAX_ROOM_AGREEMENTS_PER_STATUS } from "./agreementCleanup";
import { activeSeatPlayers, liveHostPlayerId, liveSeatOf } from "./roomSeats";

/** Recorded entries a guest's Done list shows. */
const RECENT_DONE_AGREEMENTS = 10;
/** Entries the host's Needs you lists per section. */
const HOST_NEEDS_LIMIT = 50;

type Agreement = Doc<"roomAgreements">;
type Ctx = QueryCtx | MutationCtx;

export function isActiveSeat(room: Doc<"rooms">, playerId: string | undefined) {
  return playerId !== undefined && activeSeatPlayers(room).some((player) => player.id === playerId);
}

export function agreementPlayerName(state: GameState, playerId: string | undefined): string {
  const player = playerId === undefined ? undefined : state.players.find((candidate) => candidate.id === playerId);
  return player?.name.trim().slice(0, 40) || "Player";
}

/**
 * How the host may answer an open agreement, or null: "self" as the host's
 * own seat (the counterparty, or for bank the host's seat as witness), "seat"
 * for a counterparty seat that had no phone when it was proposed (even if a
 * phone has claimed it since), or "bank" for any bank buy-in when the host
 * has no seat of their own. The host's own buy-in (sent from the host's
 * phone) is for another player to see, like anyone's.
 */
export function hostAnswerRole(room: Doc<"rooms">, agreement: Agreement): "self" | "seat" | "bank" | null {
  const hostSeat = liveHostPlayerId(room);
  if (agreement.kind === "cash_out") return null;
  if (agreement.kind === "bank") {
    if (hostSeat === null) return "bank";
    return hostSeat === agreement.proposerPlayerId ? null : "self";
  }
  if (!isActiveSeat(room, agreement.counterpartyPlayerId)) return null;
  if (agreement.counterpartyPlayerId === hostSeat) return "self";
  return agreement.seatGuestId === undefined ? "seat" : null;
}

/**
 * Whether the host may step in to confirm or reject an open peer-to-peer entry
 * that is waiting on another player's phone. The host never confirms their own
 * proposal (or their own buy-in).
 */
export function canHostOverrideAgreement(room: Doc<"rooms">, agreement: Agreement): boolean {
  const hostSeat = liveHostPlayerId(room);
  if (agreement.kind === "bank" || agreement.kind === "cash_out") return false;
  if (hostSeat !== null && agreement.proposerPlayerId === hostSeat) return false;
  return isActiveSeat(room, agreement.counterpartyPlayerId);
}

/** The same claim that held a seat when the agreement was proposed. */
function heldSinceProposal(agreement: Agreement, guest: Doc<"roomGuests">) {
  return agreement.seatGuestId === guest._id && guest.claimedAt === agreement.seatClaimedAt;
}

export type GuestAnswerBlock =
  | "own"
  | "no_seat"
  | "not_counterparty"
  | "own_buy_in"
  | "not_witness"
  | "host_answers"
  | "claimed_later";

/**
 * Why this guest can't answer (Confirm / I saw it, or Not right) an open
 * agreement, or null when they can. Give/buy: the phone that held the
 * counterparty seat when it was proposed, on that same claim. Bank: the
 * named witness's phone on the same terms, or with no named witness any
 * other seated phone whose claim predates the proposal. The proposer's own
 * phone never can, and a seat that had no phone at proposal is the host's.
 * The host's own phone answers for the host's seat whenever the host could.
 */
export function guestAnswerBlock(
  agreement: Agreement,
  guest: Doc<"roomGuests">,
  seat: string | null
): GuestAnswerBlock | null {
  if (agreement.proposerGuestId === guest._id) return "own";
  if (seat === null) return "no_seat";
  // A seated host phone's seat is the host's seat (see liveSeatOf).
  const hostPhone = guest.hostPhone === true;
  if (agreement.kind === "cash_out") return "own";
  if (agreement.kind !== "bank") {
    if (agreement.counterpartyPlayerId !== seat) return "not_counterparty";
    if (hostPhone) return null;
  } else {
    if (seat === agreement.proposerPlayerId) return "own_buy_in";
    if (hostPhone && (agreement.witnessPlayerId === undefined || agreement.witnessPlayerId === seat)) return null;
    if (agreement.witnessPlayerId === undefined) {
      return guest.claimedAt !== undefined && guest.claimedAt <= agreement.createdAt
        ? null
        : "claimed_later";
    }
    if (agreement.witnessPlayerId !== seat) return "not_witness";
  }
  if (agreement.seatGuestId === undefined) return "host_answers";
  return heldSinceProposal(agreement, guest) ? null : "claimed_later";
}

export function agreementView(state: GameState, agreement: Agreement, hostSeat: string | null = null) {
  const name = (playerId: string | undefined) =>
    playerId === undefined ? null : agreementPlayerName(state, playerId);
  const transaction = agreement.appliedTransactionId === undefined
    ? undefined
    : state.transactions.find((candidate) => candidate.id === agreement.appliedTransactionId);
  return {
    id: agreement._id,
    kind: agreement.kind,
    ...(agreement.category !== undefined ? { category: agreement.category } : {}),
    ...(agreement.cashOutKind !== undefined ? { cashOutKind: agreement.cashOutKind } : {}),
    ...(agreement.chipCountBreakdown !== undefined
      ? { chipCountBreakdown: agreement.chipCountBreakdown }
      : {}),
    amountCents: agreement.amountCents,
    note: agreement.note ?? null,
    proposerPlayerId: agreement.proposerPlayerId,
    proposerName: agreementPlayerName(state, agreement.proposerPlayerId),
    counterpartyPlayerId: agreement.counterpartyPlayerId ?? null,
    counterpartyName: name(agreement.counterpartyPlayerId),
    witnessPlayerId: agreement.witnessPlayerId ?? null,
    witnessName: name(agreement.witnessPlayerId),
    // The other seat had no phone when it was sent, so the host answers. (The
    // host's own seat is answered by the host, as that player.)
    hostAnswers:
      agreement.kind !== "bank" &&
      agreement.kind !== "cash_out" &&
      agreement.seatGuestId === undefined &&
      agreement.counterpartyPlayerId !== hostSeat,
    // Returned entries read as bounced: back with the proposer either way.
    status: agreement.status === "returned" ? ("bounced" as const) : agreement.status,
    closedReason: agreement.closedReason ?? null,
    bounceReason: agreement.bounceReason ?? null,
    bouncedByHost: agreement.status === "returned" && agreement.decidedByHost === true,
    createdAt: agreement.createdAt,
    decidedAt: agreement.decidedAt ?? null,
    confirmedByPlayerId: agreement.confirmedByPlayerId ?? null,
    confirmedByName: name(agreement.confirmedByPlayerId),
    confirmedVia: agreement.confirmedVia ?? null,
    transactionId: agreement.appliedTransactionId ?? null,
    voided: transaction?.voidedAt !== undefined
  };
}

function oldestFirst(left: Agreement, right: Agreement) {
  return left.createdAt - right.createdAt || left._creationTime - right._creationTime;
}

function newestFirst(left: Agreement, right: Agreement) {
  return (
    (right.decidedAt ?? right.createdAt) - (left.decidedAt ?? left.createdAt) ||
    right._creationTime - left._creationTime
  );
}

/**
 * A guest's Inbox: entries waiting on them (open give/buy to their seat, open
 * bank buy-ins they may witness), their own open and bounced proposals, and
 * the latest recorded entries involving them.
 */
export async function guestAgreements(ctx: Ctx, room: Doc<"rooms">, guest: Doc<"roomGuests">) {
  const state = room.state as GameState;
  const seat = liveSeatOf(room, guest);
  const needsMe: Agreement[] = [];
  if (seat !== null) {
    const toMySeat = await ctx.db
      .query("roomAgreements")
      .withIndex("by_room_id_and_status_and_counterparty_player_id", (index) =>
        index.eq("roomId", room._id).eq("status", "open").eq("counterpartyPlayerId", seat)
      )
      .take(MAX_ROOM_AGREEMENTS_PER_STATUS);
    const bank = await ctx.db
      .query("roomAgreements")
      .withIndex("by_room_id_and_status_and_kind", (index) =>
        index.eq("roomId", room._id).eq("status", "open").eq("kind", "bank")
      )
      .take(MAX_ROOM_AGREEMENTS_PER_STATUS);
    needsMe.push(
      ...[...toMySeat, ...bank].filter((agreement) => guestAnswerBlock(agreement, guest, seat) === null)
    );
  }
  const mine = (status: "open" | "bounced" | "returned" | "recorded", limit: number) =>
    ctx.db
      .query("roomAgreements")
      .withIndex("by_proposer_guest_id_and_status", (index) =>
        index.eq("proposerGuestId", guest._id).eq("status", status)
      )
      .order("desc")
      .take(limit);
  const open = await mine("open", MAX_ROOM_AGREEMENTS_PER_STATUS);
  const bounced = [
    ...(await mine("bounced", MAX_ROOM_AGREEMENTS_PER_STATUS)),
    ...(await mine("returned", MAX_ROOM_AGREEMENTS_PER_STATUS))
  ].sort(newestFirst);
  const done = new Map<string, Agreement>();
  const recordedSources = [
    await mine("recorded", RECENT_DONE_AGREEMENTS),
    await ctx.db
      .query("roomAgreements")
      .withIndex("by_decided_by_guest_id_and_status", (index) =>
        index.eq("decidedByGuestId", guest._id).eq("status", "recorded")
      )
      .order("desc")
      .take(RECENT_DONE_AGREEMENTS),
    seat === null
      ? []
      : await ctx.db
          .query("roomAgreements")
          .withIndex("by_room_id_and_status_and_counterparty_player_id", (index) =>
            index.eq("roomId", room._id).eq("status", "recorded").eq("counterpartyPlayerId", seat)
          )
          .order("desc")
          .take(RECENT_DONE_AGREEMENTS)
  ];
  for (const agreement of recordedSources.flat()) done.set(String(agreement._id), agreement);
  const hostSeat = liveHostPlayerId(room);
  const view = (agreement: Agreement) => agreementView(state, agreement, hostSeat);
  return {
    needsMe: needsMe.sort(oldestFirst).map(view),
    mine: open.map(view),
    bounced: bounced.map(view),
    recentDone: [...done.values()].sort(newestFirst).slice(0, RECENT_DONE_AGREEMENTS).map(view)
  };
}

/**
 * The host's agreement views:
 * - `answer`: open entries needing the host directly (own seat, phoneless seat,
 *   or bank buy-in), oldest first.
 * - `bounced`: newest entries a player said weren't right, awaiting Dismiss or
 *   Record anyway. Entries the host turned back or dismissed are "returned" and
 *   stay with their proposer only.
 * - `waiting`: open entries currently waiting on another player's phone (peer
 *   confirmations and the host's own buy-ins), oldest first, so the host can
 *   see everything pending at the table and step in if a player's phone is away.
 */
export async function hostAgreements(ctx: Ctx, room: Doc<"rooms">) {
  const state = room.state as GameState;
  const hostSeat = liveHostPlayerId(room);
  const agreements = (status: "open" | "bounced" | "returned") => ctx.db
    .query("roomAgreements")
    .withIndex("by_room_id_and_status_and_decided_at", (index) =>
      index.eq("roomId", room._id).eq("status", status)
    )
    .order("desc")
    .take(MAX_ROOM_AGREEMENTS_PER_STATUS * 2);
  const [open, disputes, returned, requests] = await Promise.all([
    agreements("open"), agreements("bounced"), agreements("returned"),
    ctx.db.query("roomGuestRequests")
      .withIndex("by_room_id_and_status", (index) => index.eq("roomId", room._id).eq("status", "pending"))
      .order("desc")
      .take(MAX_ROOM_GUESTS * MAX_PENDING_REQUESTS_PER_GUEST)
  ]);
  // Bind consent to the exact rows and their status, including those beyond the display limit.
  const groups = [open, disputes, returned, requests];
  const token = groups.some((rows) => rows.length)
    ? await hashSecret(JSON.stringify(groups.map((rows) => rows.map((row) => row._id))))
    : null;
  const answerItems: Array<{ agreement: Agreement; answerAs: "self" | "seat" | "bank" }> = [];
  const waitingItems: Agreement[] = [];
  for (const agreement of open) {
    const answerAs = hostAnswerRole(room, agreement);
    if (answerAs !== null) {
      answerItems.push({ agreement, answerAs });
    } else {
      waitingItems.push(agreement);
    }
  }
  const answer = answerItems
    .sort((left, right) => oldestFirst(left.agreement, right.agreement))
    .slice(0, HOST_NEEDS_LIMIT)
    .map(({ agreement, answerAs }) => ({ ...agreementView(state, agreement, hostSeat), answerAs }));
  const waiting = waitingItems
    .sort(oldestFirst)
    .slice(0, HOST_NEEDS_LIMIT)
    .map((agreement) => agreementView(state, agreement, hostSeat));
  const bounced = disputes.slice(0, HOST_NEEDS_LIMIT)
    .map((agreement) => agreementView(state, agreement, hostSeat));
  return {
    needsHost: { answer, bounced, waiting },
    requests: requests.slice(0, HOST_NEEDS_LIMIT),
    outstanding: {
      token, requests: requests.length, answer: answerItems.length, waiting: waitingItems.length,
      bounced: disputes.length, returned: returned.length
    }
  };
}
