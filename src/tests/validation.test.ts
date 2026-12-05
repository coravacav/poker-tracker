import { describe, expect, it } from "vitest";
import { validatePersistedState, validateTransaction } from "../domain/validation";
import { createDefaultGameState } from "../state/seedGame";
import type { Player, Transaction } from "../domain/pokerTypes";

const players: Player[] = [{ id: "p1", name: "Alex", seatIndex: 0, isActive: true }];

function transaction(changes: Partial<Transaction> = {}): Transaction {
  return {
    id: "cashout",
    type: "bank_cash_out",
    cashOutKind: "final",
    createdAt: "2026-01-01",
    amountCents: 1000,
    fromPlayerId: "p1",
    chipCountBreakdown: [
      { denominationId: "blue", label: "Blue", colorHex: "#0000ff", valueCents: 500, count: 2 }
    ],
    ...changes
  };
}

describe("chip count validation", () => {
  it("accepts matching breakdowns and explicit zero counts", () => {
    expect(validateTransaction(transaction(), players)).toBeNull();
    expect(validateTransaction(transaction({ amountCents: 0, chipCountBreakdown: [] }), players)).toBeNull();
  });

  it("rejects mismatched, duplicate, and non-cash-out breakdowns", () => {
    expect(validateTransaction(transaction({ amountCents: 999 }), players)).toMatch(/does not match/);
    const line = transaction().chipCountBreakdown![0];
    expect(validateTransaction(transaction({ chipCountBreakdown: [line, line], amountCents: 2000 }), players)).toMatch(/valid chip count/);
    expect(
      validateTransaction(
        transaction({ type: "bank_buy_in", fromPlayerId: undefined, toPlayerId: "p1" }),
        players
      )
    ).toMatch(/only valid for cash-outs/);
  });

  it("requires positive partial cash-outs and keeps cash-out kinds type-specific", () => {
    expect(
      validateTransaction(
        transaction({ cashOutKind: "partial", amountCents: 0, chipCountBreakdown: [] }),
        players
      )
    ).toMatch(/greater than zero/);
    expect(
      validateTransaction(
        transaction({
          type: "bank_buy_in",
          cashOutKind: "partial",
          fromPlayerId: undefined,
          toPlayerId: "p1",
          chipCountBreakdown: undefined
        }),
        players
      )
    ).toMatch(/only valid for cash-outs/);
  });
});

describe("coverage validation", () => {
  const players = [
    { id: "alex", name: "Alex", seatIndex: 0, isActive: true },
    { id: "blair", name: "Blair", seatIndex: 1, isActive: true }
  ];

  it("accepts covered buy-ins and full debt coverage", () => {
    expect(
      validateTransaction(
        {
          id: "buy-in",
          type: "bank_buy_in",
          createdAt: "2026-01-01",
          amountCents: 2000,
          toPlayerId: "blair",
          coveredByPlayerId: "alex"
        },
        players
      )
    ).toBeNull();
    expect(
      validateTransaction(
        {
          id: "coverage",
          type: "debt_coverage",
          createdAt: "2026-01-01",
          amountCents: 2000,
          coveredPlayerId: "blair",
          coveredByPlayerId: "alex"
        },
        players
      )
    ).toBeNull();
  });

  it("rejects self-coverage, missing players, and misplaced coverage fields", () => {
    expect(
      validateTransaction(
        {
          id: "self",
          type: "bank_buy_in",
          createdAt: "2026-01-01",
          amountCents: 2000,
          toPlayerId: "alex",
          coveredByPlayerId: "alex"
        },
        players
      )
    ).toMatch(/different player/);
    expect(
      validateTransaction(
        {
          id: "missing",
          type: "debt_coverage",
          createdAt: "2026-01-01",
          amountCents: 2000,
          coveredPlayerId: "missing",
          coveredByPlayerId: "alex"
        },
        players
      )
    ).toMatch(/must exist/);
    expect(
      validateTransaction(
        {
          id: "wrong-type",
          type: "player_transfer",
          createdAt: "2026-01-01",
          amountCents: 2000,
          fromPlayerId: "alex",
          toPlayerId: "blair",
          coveredByPlayerId: "alex"
        },
        players
      )
    ).toMatch(/only valid/);
  });

  it("accepts both explicit player relationship transaction types", () => {
    expect(
      validateTransaction(
        {
          id: "gave",
          type: "player_gave",
          createdAt: "2026-01-01",
          amountCents: 2000,
          fromPlayerId: "alex",
          toPlayerId: "blair",
          category: "poker"
        },
        players
      )
    ).toBeNull();
    expect(
      validateTransaction(
        {
          id: "owes",
          type: "player_owes",
          createdAt: "2026-01-01",
          amountCents: 2000,
          fromPlayerId: "alex",
          toPlayerId: "blair",
          category: "food"
        },
        players
      )
    ).toBeNull();
    expect(
      validateTransaction(
        {
          id: "self-debt",
          type: "player_owes",
          createdAt: "2026-01-01",
          amountCents: 2000,
          fromPlayerId: "alex",
          toPlayerId: "alex"
        },
        players
      )
    ).toMatch(/cannot owe themselves/);
  });
});

describe("persisted state validation", () => {
  it("rejects null or non-object players and transactions without throwing", () => {
    const state = createDefaultGameState();
    expect(() => validatePersistedState({ ...state, players: [null] })).not.toThrow();
    expect(validatePersistedState({ ...state, players: [null] })).toBe(false);
    expect(validatePersistedState({ ...state, players: [...state.players, 7] })).toBe(false);
    expect(() => validatePersistedState({ ...state, transactions: [null] })).not.toThrow();
    expect(validatePersistedState({ ...state, transactions: [null] })).toBe(false);
    expect(validatePersistedState({ ...state, transactions: ["entry"] })).toBe(false);
  });

  it("requires a whole, non-negative default buy-in", () => {
    const state = createDefaultGameState();
    expect(validatePersistedState(state)).toBe(true);
    for (const defaultBuyInCents of [-1, 10.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) {
      expect(
        validatePersistedState({ ...state, settings: { ...state.settings, defaultBuyInCents } })
      ).toBe(false);
    }
    expect(
      validatePersistedState({ ...state, settings: { ...state.settings, defaultBuyInCents: 0 } })
    ).toBe(true);
  });

  it("requires whole, non-negative seat indexes", () => {
    const state = createDefaultGameState();
    for (const seatIndex of [-1, 1.5, Number.NaN]) {
      expect(
        validatePersistedState({
          ...state,
          players: state.players.map((player, index) => (index === 0 ? { ...player, seatIndex } : player))
        })
      ).toBe(false);
    }
  });

  it("rejects duplicate player and transaction ids", () => {
    const state = createDefaultGameState();
    const [first] = state.players;
    expect(validatePersistedState({ ...state, players: [...state.players, { ...first }] })).toBe(false);

    const buyIn: Transaction = {
      id: "buy-in",
      type: "bank_buy_in",
      createdAt: "2026-05-10T00:00:00.000Z",
      amountCents: 2000,
      toPlayerId: first.id
    };
    expect(validatePersistedState({ ...state, transactions: [buyIn] })).toBe(true);
    expect(validatePersistedState({ ...state, transactions: [buyIn, { ...buyIn }] })).toBe(false);
  });
});
