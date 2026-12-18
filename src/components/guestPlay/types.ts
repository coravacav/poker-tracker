import type { Id } from "../../../convex/_generated/dataModel";
import type { CashOutKind, TransactionCategory } from "../../domain/pokerTypes";
import type {
  AgreementKind,
  AgreementProposal,
  AgreementResult,
  GuestAgreements,
  RoomAgreement,
  SeatOption
} from "../../session/types";

/**
 * What a seated guest's Table · Chips · Inbox needs, in a room where players
 * confirm each other's chips. Present only for a guest holding a seat there.
 */
export type PeerGuestControls = {
  seatPlayerId: string;
  agreements: GuestAgreements;
  /** Every seat, to tell which ones no phone holds (the host confirms for those). */
  seats: SeatOption[];
  ended: boolean;
  onPropose: (proposal: AgreementProposal & { clientRequestId: string }) => Promise<string | null>;
  onAnswer: (agreementId: Id<"roomAgreements">, answer: "confirm" | "not_right") => Promise<AgreementResult | null>;
  onCancel: (agreementId: Id<"roomAgreements">) => Promise<AgreementResult | null>;
  onDismiss: (agreementId: Id<"roomAgreements">) => Promise<AgreementResult | null>;
};

export type CashOutEntryMode = "chips" | "amount";

/** A Chips entry in progress: kept across tab switches, or started from Edit & resend. */
export type ChipsDraft = {
  kind: AgreementKind;
  category?: TransactionCategory;
  counterpartyPlayerId?: string;
  amountCents?: number;
  /** The amount as typed, kept while the tab is switched away. */
  amountInput?: string;
  /** cash_out: final or partial payout. */
  cashOutKind?: CashOutKind;
  /** cash_out: count by chip denominations or type a dollar total. */
  cashOutEntryMode?: CashOutEntryMode;
  /** cash_out: raw per-denomination counts keyed by denomination id. */
  chipCounts?: Record<string, string>;
  /** Optional note (shown when Food is checked). */
  note?: string;
  /** The bounced entry this replaces, cleared once the new one is sent. */
  resendOf?: RoomAgreement["id"];
};
