export type CardSuit = "spades" | "hearts" | "diamonds" | "clubs";

export type CardRank =
  | "A"
  | "K"
  | "Q"
  | "J"
  | "10"
  | "9"
  | "8"
  | "7"
  | "6"
  | "5"
  | "4"
  | "3"
  | "2";

export type CheatSheetCard = {
  rank: CardRank;
  suit: CardSuit;
  /** True for side cards that complete the 5-card hand but do not form the core pattern. */
  kicker?: boolean;
};

export type PokerHandRank = {
  rank: number;
  id: string;
  name: string;
  summary: string;
  tieBreaker: string;
  cards: readonly [
    CheatSheetCard,
    CheatSheetCard,
    CheatSheetCard,
    CheatSheetCard,
    CheatSheetCard
  ];
};

export type TieBreakerRule = {
  id: string;
  title: string;
  body: string;
  highlight?: boolean;
};

export const SUIT_META: Record<CardSuit, { symbol: string; label: string; isRed: boolean }> = {
  spades: { symbol: "♠", label: "spades", isRed: false },
  hearts: { symbol: "♥", label: "hearts", isRed: true },
  diamonds: { symbol: "♦", label: "diamonds", isRed: true },
  clubs: { symbol: "♣", label: "clubs", isRed: false }
};

const RANK_LABELS: Partial<Record<CardRank, string>> = {
  A: "Ace",
  K: "King",
  Q: "Queen",
  J: "Jack"
};

export function describeHandCards(cards: readonly CheatSheetCard[]): string {
  return cards
    .map((card) => {
      const rankLabel = RANK_LABELS[card.rank] ?? card.rank;
      const base = `${rankLabel} of ${SUIT_META[card.suit].label}`;
      return card.kicker ? `${base} (kicker)` : base;
    })
    .join(", ");
}

export const POKER_HAND_RANKINGS: readonly PokerHandRank[] = [
  {
    rank: 1,
    id: "royal-flush",
    name: "Royal Flush",
    summary: "A-K-Q-J-10, same suit",
    tieBreaker: "Unbeatable — two royal flushes split the pot.",
    cards: [
      { rank: "A", suit: "spades" },
      { rank: "K", suit: "spades" },
      { rank: "Q", suit: "spades" },
      { rank: "J", suit: "spades" },
      { rank: "10", suit: "spades" }
    ]
  },
  {
    rank: 2,
    id: "straight-flush",
    name: "Straight Flush",
    summary: "5 in a row, same suit",
    tieBreaker: "Highest top card wins (5-high A-2-3-4-5 is lowest).",
    cards: [
      { rank: "9", suit: "hearts" },
      { rank: "8", suit: "hearts" },
      { rank: "7", suit: "hearts" },
      { rank: "6", suit: "hearts" },
      { rank: "5", suit: "hearts" }
    ]
  },
  {
    rank: 3,
    id: "four-of-a-kind",
    name: "Four of a Kind",
    summary: "4 cards of the same rank",
    tieBreaker: "Higher quad wins; if tied on board, highest 5th card (kicker) wins.",
    cards: [
      { rank: "Q", suit: "spades" },
      { rank: "Q", suit: "hearts" },
      { rank: "Q", suit: "diamonds" },
      { rank: "Q", suit: "clubs" },
      { rank: "7", suit: "spades", kicker: true }
    ]
  },
  {
    rank: 4,
    id: "full-house",
    name: "Full House",
    summary: "3 of a kind + a pair",
    tieBreaker: "Higher three-of-a-kind wins first, then higher pair.",
    cards: [
      { rank: "K", suit: "spades" },
      { rank: "K", suit: "hearts" },
      { rank: "K", suit: "diamonds" },
      { rank: "9", suit: "clubs" },
      { rank: "9", suit: "spades" }
    ]
  },
  {
    rank: 5,
    id: "flush",
    name: "Flush",
    summary: "Any 5 cards, same suit",
    tieBreaker: "Highest card wins; if tied, compare down to the 5th card.",
    cards: [
      { rank: "A", suit: "diamonds" },
      { rank: "J", suit: "diamonds" },
      { rank: "8", suit: "diamonds" },
      { rank: "5", suit: "diamonds" },
      { rank: "2", suit: "diamonds" }
    ]
  },
  {
    rank: 6,
    id: "straight",
    name: "Straight",
    summary: "5 in a row, mixed suits",
    tieBreaker: "Highest top card wins. Ace plays low (A-2-3-4-5) or high (10-J-Q-K-A).",
    cards: [
      { rank: "10", suit: "clubs" },
      { rank: "9", suit: "diamonds" },
      { rank: "8", suit: "hearts" },
      { rank: "7", suit: "spades" },
      { rank: "6", suit: "clubs" }
    ]
  },
  {
    rank: 7,
    id: "three-of-a-kind",
    name: "Three of a Kind",
    summary: "3 cards of the same rank",
    tieBreaker: "Higher trips win, then highest remaining kickers.",
    cards: [
      { rank: "J", suit: "spades" },
      { rank: "J", suit: "hearts" },
      { rank: "J", suit: "diamonds" },
      { rank: "9", suit: "clubs", kicker: true },
      { rank: "4", suit: "spades", kicker: true }
    ]
  },
  {
    rank: 8,
    id: "two-pair",
    name: "Two Pair",
    summary: "2 different pairs",
    tieBreaker: "Highest top pair wins, then second pair, then 5th card kicker.",
    cards: [
      { rank: "A", suit: "clubs" },
      { rank: "A", suit: "diamonds" },
      { rank: "8", suit: "spades" },
      { rank: "8", suit: "hearts" },
      { rank: "K", suit: "diamonds", kicker: true }
    ]
  },
  {
    rank: 9,
    id: "one-pair",
    name: "One Pair",
    summary: "2 cards of the same rank",
    tieBreaker: "Higher pair wins, then compare up to 3 kickers from highest down.",
    cards: [
      { rank: "10", suit: "spades" },
      { rank: "10", suit: "hearts" },
      { rank: "K", suit: "clubs", kicker: true },
      { rank: "6", suit: "diamonds", kicker: true },
      { rank: "3", suit: "spades", kicker: true }
    ]
  },
  {
    rank: 10,
    id: "high-card",
    name: "High Card",
    summary: "Top card plays",
    tieBreaker: "Highest card wins; if tied, compare 2nd, 3rd, 4th, and 5th cards.",
    cards: [
      { rank: "A", suit: "spades" },
      { rank: "Q", suit: "diamonds", kicker: true },
      { rank: "9", suit: "clubs", kicker: true },
      { rank: "6", suit: "hearts", kicker: true },
      { rank: "2", suit: "spades", kicker: true }
    ]
  }
];

export const TIE_BREAKER_RULES: readonly TieBreakerRule[] = [
  {
    id: "mix-ups",
    title: "Common table mix-ups",
    body: "Flush beats Straight · Full House beats Flush · Two Pair beats One Pair (even if One Pair has an Ace kicker).",
    highlight: true
  },
  {
    id: "best-five",
    title: "Best 5 of 7 cards",
    body: "Combine your 2 hole cards and 5 board cards any way you like — use 2, 1, or 0 of your hole cards (\"playing the board\"). Only 5 cards play; a 6th card never breaks a tie."
  },
  {
    id: "suits-equal",
    title: "Suits never break ties",
    body: "♠ ♥ ♦ ♣ are all equal in Hold'em. If two players make the exact same 5-card hand, they split the pot."
  },
  {
    id: "kickers",
    title: "Kickers decide ties",
    body: "If both players share the same pair, two pair, trips, or quads, the highest remaining card(s) in the 5-card hand win. If all 5 cards tie, the pot is split."
  },
  {
    id: "aces",
    title: "Aces go high or low (no wrap-around)",
    body: "A-2-3-4-5 is the lowest straight (\"wheel\", 5-high) and 10-J-Q-K-A is the highest. Straights cannot wrap around (Q-K-A-2-3 is not a straight)."
  }
];
