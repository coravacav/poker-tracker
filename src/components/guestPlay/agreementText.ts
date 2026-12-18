import type { AgreementResult, AgreementStatus, GuestAgreements, RoomAgreement } from "../../session/types";

type Format = (cents: number) => string;

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A player's name, or "you" when it is the viewer's own seat. */
function who(playerId: string | null, name: string | null, viewerId: string | null): string {
  if (playerId !== null && playerId === viewerId) return "you";
  return name ?? "another player";
}

/** Open entries waiting on this guest. */
export function waitingOnMeCount(agreements: GuestAgreements | undefined): number {
  return agreements?.needsMe.length ?? 0;
}

function possessive(name: string): string {
  return name === "you" ? "your" : `${name}'s`;
}

/**
 * Plain-English summary of an entry:
 * - Poker: "Jon gave you $20 in chips", "You bought $10 in chips from Dev", "Priya bought $50 in chips from the bank".
 * - Food:  "Maya paid $15 for your food", "You paid $15 for Jon's food".
 */
export function agreementSentence(agreement: RoomAgreement, viewerId: string | null, format: Format): string {
  const proposer = who(agreement.proposerPlayerId, agreement.proposerName, viewerId);
  const other = who(agreement.counterpartyPlayerId, agreement.counterpartyName, viewerId);
  const amount = format(agreement.amountCents);
  if (agreement.kind === "bank") {
    return capitalize(`${proposer} bought ${amount} in chips from the bank`);
  }
  if (agreement.kind === "cash_out") {
    return agreement.cashOutKind === "partial"
      ? capitalize(`${proposer} partially cashed out ${amount}`)
      : capitalize(`${proposer} cashed out ${amount}`);
  }
  if (agreement.category === "food") {
    return agreement.kind === "give"
      ? capitalize(`${proposer} paid ${amount} for ${possessive(other)} food`)
      : capitalize(`${other} paid ${amount} for ${possessive(proposer)} food`);
  }
  if (agreement.kind === "give") return capitalize(`${proposer} gave ${other} ${amount} in chips`);
  return capitalize(`${proposer} bought ${amount} in chips from ${other}`);
}

/**
 * What a give or buy means at settle-up, from the viewer's side. Settle-up
 * pays by everyone's net in as few payments as possible, so this never says
 * who pays whom, only that chips/food taken are paid for and given come back.
 */
export function settleUpLine(
  taker: { id: string | null; name: string | null },
  giver: { id: string | null; name: string | null },
  viewerId: string | null,
  category: "poker" | "food" = "poker"
): string {
  const pronoun = category === "food" ? "it" : "them";
  if (taker.id !== null && taker.id === viewerId) return `You'll pay for ${pronoun} at settle-up.`;
  if (giver.id !== null && giver.id === viewerId) return "You'll get that back at settle-up.";
  return `${taker.name ?? "They"} pays for ${pronoun} at settle-up.`;
}

/** The settle-up line for an agreed entry, or null for a bank buy-in (paid to the bank). */
export function agreementSettleLine(agreement: RoomAgreement, viewerId: string | null): string | null {
  if (agreement.kind === "bank" || agreement.kind === "cash_out") return null;
  const proposer = { id: agreement.proposerPlayerId, name: agreement.proposerName };
  const other = { id: agreement.counterpartyPlayerId, name: agreement.counterpartyName };
  const category = agreement.category === "food" ? "food" : "poker";
  // give: the proposer's chips/food went to the other player; buy: the other way round.
  return agreement.kind === "give"
    ? settleUpLine(other, proposer, viewerId, category)
    : settleUpLine(proposer, other, viewerId, category);
}

/** Who turned a bounced entry back: "Dev said not right", "The host didn't see it". */
export function bouncedByLine(agreement: RoomAgreement, viewerId: string | null): string {
  const byHost = agreement.bouncedByHost;
  if (agreement.kind === "bank") {
    const name = byHost ? "The host" : capitalize(who(agreement.witnessPlayerId, agreement.witnessName ?? "A player", viewerId));
    return `${name} didn't see it`;
  }
  const name = byHost ? "The host" : capitalize(who(agreement.counterpartyPlayerId, agreement.counterpartyName, viewerId));
  return `${name} said not right`;
}

/** Who an open entry is waiting on: "waiting on Sam", "waiting for a witness", "waiting on the host". */
export function waitingOnLine(agreement: RoomAgreement): string {
  if (agreement.kind === "bank") {
    return agreement.witnessName ? `waiting on ${agreement.witnessName}` : "waiting for a witness";
  }
  if (agreement.hostAnswers) return "waiting on the host";
  return `waiting on ${agreement.counterpartyName ?? "the other player"}`;
}

/** How a recorded entry was agreed: "confirmed by Jon", "recorded by you", "voided by the host". */
export function confirmedLine(agreement: RoomAgreement, viewerId: string | null): string {
  if (agreement.voided) return "voided by the host";
  const bank = agreement.kind === "bank" || agreement.kind === "cash_out";
  if (agreement.confirmedVia === "self") {
    return agreement.proposerPlayerId === viewerId
      ? "recorded by you"
      : `recorded by ${agreement.proposerName}`;
  }
  if (agreement.confirmedVia === "host" && agreement.confirmedByPlayerId === null) {
    return bank ? "seen by the host" : "confirmed by the host";
  }
  if (agreement.confirmedByPlayerId !== null && agreement.confirmedByPlayerId === viewerId) {
    return bank ? "you saw it" : "you confirmed";
  }
  const name = agreement.confirmedByName ?? (agreement.confirmedVia === "host" ? "the host" : "another player");
  return bank ? `seen by ${name}` : `confirmed by ${name}`;
}

export function agreementTime(createdAt: number): string {
  return new Date(createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

/** What was asked of an entry: answer it, the host settling a bounced one, cancel, or dismiss. */
export type AgreementRequest = "answer" | "resolve" | "cancel" | "dismiss";

/**
 * A short note when an answer, cancel, or dismiss found the entry already
 * closed (another phone answered first, the host ended the game, etc.),
 * or null when it did what was asked.
 */
export function closedNotice(
  result: AgreementResult,
  expected: AgreementStatus,
  request: AgreementRequest = "answer"
): string | null {
  if (result.status === expected) return null;
  switch (result.status) {
    case "recorded":
      return request === "resolve" ? "That entry was already recorded." : "Someone already confirmed that one.";
    case "bounced":
      // For the host, a bounced entry that won't record was dismissed (in another tab, say).
      return request === "resolve"
        ? "That entry was already dismissed and sent back to the player."
        : "Someone already said that one wasn't right.";
    case "expired":
      return "That entry expired before anyone answered.";
    case "dismissed":
      return request === "resolve" ? "The player already cleared that entry." : "That entry was already cleared.";
    case "open":
      return "That entry is still waiting for an answer.";
    case "cancelled":
      switch (result.reason) {
        case "proposer":
          return "That entry was cancelled.";
        case "ended":
          return "The host ended the game, so that entry was cancelled.";
        case "peer_confirm_off":
          return "The host turned off players confirming each other.";
        case "invalid":
          return "That entry no longer fits the game, so it was cancelled.";
        default:
          return "That entry was cancelled after a seat changed.";
      }
  }
}
