import { describe, expect, it } from "vitest";
import {
  applyHostedAction,
  isRebaseableHostedAction,
  normalizeGameState,
  roomStateError
} from "../session/roomProtocol";
import { createDefaultGameState } from "../state/seedGame";

describe("room transaction compatibility", () => {
  it("normalizes legacy player transfers into explicit v7 transaction types", () => {
    const current = createDefaultGameState();
    const legacy = {
      ...current,
      schemaVersion: 6 as const,
      transactions: [
        {
          id: "chips",
          type: "player_transfer" as const,
          createdAt: "2026-01-01",
          amountCents: 500,
          fromPlayerId: current.players[0].id,
          toPlayerId: current.players[1].id,
          category: "poker" as const
        },
        {
          id: "food",
          type: "player_transfer" as const,
          createdAt: "2026-01-02",
          amountCents: 300,
          fromPlayerId: current.players[0].id,
          toPlayerId: current.players[1].id,
          category: "food" as const
        }
      ]
    };

    expect(roomStateError(legacy)).toBeNull();
    expect(normalizeGameState(legacy as never)).toEqual(
      expect.objectContaining({
        schemaVersion: 7,
        transactions: [
          expect.objectContaining({ id: "chips", type: "player_gave" }),
          expect.objectContaining({
            id: "food",
            type: "player_owes",
            fromPlayerId: current.players[1].id,
            toPlayerId: current.players[0].id
          })
        ]
      })
    );
  });

  it("accepts player owes actions in a shared room", () => {
    const state = createDefaultGameState();
    const [owingPlayer, owedPlayer] = state.players;
    const result = applyHostedAction(
      state,
      {
        type: "add_transaction",
        transaction: {
          id: "client-id",
          type: "player_owes",
          createdAt: "2000-01-01T00:00:00.000Z",
          amountCents: 750,
          fromPlayerId: owingPlayer.id,
          toPlayerId: owedPlayer.id,
          category: "food"
        }
      },
      "2026-01-01T00:00:00.000Z",
      () => "server-transaction"
    );

    expect(result).toEqual(
      expect.objectContaining({
        state: expect.objectContaining({
          schemaVersion: 7,
          transactions: [expect.objectContaining({ type: "player_owes", id: "server-transaction" })]
        })
      })
    );
  });
});

describe("room protocol hardening", () => {
  const nowIso = "2026-05-10T00:00:00.000Z";
  let nextId = 0;
  const createId = () => `server_${++nextId}`;

  it("keeps the host's not-this-person marks but never shows them to guests", async () => {
    const { sanitizeGuestState } = await import("../session/roomProtocol");
    const state = createDefaultGameState();
    state.players[0] = { ...state.players[0], personId: "person_a", notPersonIds: ["person_b", "bad id!"] };

    const normalized = normalizeGameState(state);
    expect(normalized.players[0]).toEqual(
      expect.objectContaining({ personId: "person_a", notPersonIds: ["person_b"] })
    );
    const guest = sanitizeGuestState(state);
    expect(guest.players[0]).not.toHaveProperty("personId");
    expect(guest.players[0]).not.toHaveProperty("notPersonIds");
  });

  it("never lets a submitted entry arrive already voided or flipped", () => {
    const state = createDefaultGameState();
    const result = applyHostedAction(
      state,
      {
        type: "add_transaction",
        transaction: {
          id: "client-id",
          type: "bank_buy_in",
          createdAt: "2000-01-01T00:00:00.000Z",
          amountCents: 2000,
          toPlayerId: state.players[0].id,
          voidedAt: "2000-01-01T00:00:00.000Z",
          voidReason: "spoofed",
          flippedFromTransactionId: "other"
        }
      },
      nowIso,
      createId
    );

    expect("state" in result).toBe(true);
    if (!("state" in result)) return;
    const added = result.state.transactions[result.state.transactions.length - 1];
    expect(added.voidedAt).toBeUndefined();
    expect(added.voidReason).toBeUndefined();
    expect(added.flippedFromTransactionId).toBeUndefined();
  });

  it("rejects non-string or overlong notes on submitted entries", () => {
    const state = createDefaultGameState();
    const buyIn = (note: unknown) => ({
      type: "add_transaction",
      transaction: {
        id: "client-id",
        type: "bank_buy_in",
        createdAt: nowIso,
        amountCents: 2000,
        toPlayerId: state.players[0].id,
        note
      }
    });

    expect(applyHostedAction(state, buyIn("x".repeat(500)), nowIso, createId)).toHaveProperty("state");
    expect(applyHostedAction(state, buyIn("x".repeat(501)), nowIso, createId)).toHaveProperty("error");
    expect(applyHostedAction(state, buyIn(42), nowIso, createId)).toHaveProperty("error");
  });

  it("rejects malformed text fields in a room state", () => {
    const state = createDefaultGameState();
    const entry = {
      id: "entry",
      type: "bank_buy_in" as const,
      createdAt: nowIso,
      amountCents: 2000,
      toPlayerId: state.players[0].id
    };
    expect(roomStateError({ ...state, transactions: [entry] })).toBeNull();
    for (const changes of [{ note: 1 }, { voidedAt: 1 }, { voidReason: {} }, { flippedFromTransactionId: 3 }]) {
      expect(roomStateError({ ...state, transactions: [{ ...entry, ...changes }] })).toMatch(/schema/);
    }
  });

  it("bounds game and player names an action sets, but keeps older long names working", () => {
    const state = createDefaultGameState();
    expect(
      applyHostedAction(state, { type: "set_game_name", name: "g".repeat(201) }, nowIso, createId)
    ).toHaveProperty("error");
    expect(
      applyHostedAction(
        state,
        { type: "rename_player", playerId: state.players[0].id, name: "n".repeat(201) },
        nowIso,
        createId
      )
    ).toHaveProperty("error");

    const longNamed = {
      ...state,
      settings: { ...state.settings, gameName: "g".repeat(300) }
    };
    expect(
      applyHostedAction(longNamed, { type: "set_default_buy_in", amountCents: 5000 }, nowIso, createId)
    ).toHaveProperty("state");
  });

  it("allows rebaseable recategorization of past transfers without bumping the schema version", () => {
    const state = createDefaultGameState();
    const [giver, receiver] = state.players;
    const withTransfer = {
      ...state,
      transactions: [
        {
          id: "t1",
          type: "player_gave" as const,
          createdAt: nowIso,
          amountCents: 1500,
          fromPlayerId: giver.id,
          toPlayerId: receiver.id,
          category: "poker" as const
        }
      ]
    };
    const action = {
      type: "set_transaction_category" as const,
      transactionId: "t1",
      category: "food" as const
    };
    expect(isRebaseableHostedAction(action)).toBe(true);
    const result = applyHostedAction(withTransfer, action, nowIso, createId);
    expect("state" in result).toBe(true);
    if (!("state" in result)) return;
    expect(result.state.schemaVersion).toBe(7);
    expect(result.state.transactions[0].category).toBe("food");
    expect(roomStateError(result.state)).toBeNull();
  });
});
