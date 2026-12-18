import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TransactionTable } from "../components/TransactionTable";

describe("TransactionTable chip breakdown", () => {
  it("shows an expandable saved breakdown and correction metadata", () => {
    render(
      <TransactionTable
        dispatch={vi.fn()}
        players={[{ id: "p1", name: "Alex", seatIndex: 0, isActive: true }]}
        readOnly={false}
        transactions={[
          {
            id: "cashout",
            type: "bank_cash_out",
            createdAt: "2026-01-01",
            amountCents: 1000,
            fromPlayerId: "p1",
            correctsTransactionId: "old",
            chipCountBreakdown: [
              { denominationId: "blue", label: "Blue", colorHex: "#0000ff", valueCents: 500, count: 2 }
            ]
          }
        ]}
        variant="compact"
      />
    );

    expect(screen.getByText("Corrects a previous cash-out")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Chip breakdown"));
    expect(screen.getByText("2 × $5.00")).toBeInTheDocument();
  });

  it("labels covered buy-ins and debt coverage while disabling debt flips", () => {
    render(
      <TransactionTable
        dispatch={vi.fn()}
        players={[
          { id: "alex", name: "Alex", seatIndex: 0, isActive: true },
          { id: "blair", name: "Blair", seatIndex: 1, isActive: true }
        ]}
        readOnly={false}
        transactions={[
          {
            id: "buy-in",
            type: "bank_buy_in",
            createdAt: "2026-01-01",
            amountCents: 2000,
            toPlayerId: "blair",
            coveredByPlayerId: "alex"
          },
          {
            id: "coverage",
            type: "debt_coverage",
            createdAt: "2026-01-02",
            amountCents: 1500,
            coveredPlayerId: "blair",
            coveredByPlayerId: "alex"
          }
        ]}
        variant="compact"
      />
    );

    expect(screen.getByRole("heading", { name: "Covered buy-in" })).toBeInTheDocument();
    expect(screen.getByText("Covered by Alex")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Debt coverage" })).toBeInTheDocument();
    expect(screen.getByText("Alex covers Blair")).toBeInTheDocument();
    const flipButtons = screen.getAllByRole("button", { name: /Reverse transaction/ });
    expect(flipButtons[0]).toBeDisabled();
    expect(flipButtons[1]).not.toBeDisabled();
  });

  it("labels self-recorded bank buy-ins with who recorded them", () => {
    render(
      <TransactionTable
        dispatch={vi.fn()}
        players={[{ id: "maya", name: "Maya", seatIndex: 0, isActive: true }]}
        readOnly={false}
        transactions={[
          {
            id: "self-buy-in",
            type: "bank_buy_in",
            createdAt: "2026-01-01T00:00:00Z",
            amountCents: 2000,
            toPlayerId: "maya",
            proposedByPlayerId: "maya",
            agreementId: "agreement_self",
            confirmedVia: "self"
          }
        ]}
        variant="compact"
      />
    );

    expect(screen.getByText("Recorded by Maya")).toBeInTheDocument();
  });

  it("labels player gifts and debts with their explicit direction", () => {
    render(
      <TransactionTable
        dispatch={vi.fn()}
        players={[
          { id: "alex", name: "Alex", seatIndex: 0, isActive: true },
          { id: "blair", name: "Blair", seatIndex: 1, isActive: true }
        ]}
        readOnly={false}
        transactions={[
          {
            id: "gift",
            type: "player_gave",
            createdAt: "2026-01-01T00:00:00Z",
            amountCents: 500,
            fromPlayerId: "alex",
            toPlayerId: "blair",
            category: "poker"
          },
          {
            id: "debt",
            type: "player_owes",
            createdAt: "2026-01-01T01:00:00Z",
            amountCents: 300,
            fromPlayerId: "alex",
            toPlayerId: "blair",
            category: "food"
          }
        ]}
        variant="compact"
      />
    );

    expect(screen.getByRole("heading", { name: "Player gave" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Player owes" })).toBeInTheDocument();
    expect(screen.getByText("owes")).toBeInTheDocument();
    expect(screen.getByText("Food")).toBeInTheDocument();
    expect(screen.getByText("Poker")).toBeInTheDocument();
  });

  it("disables Reverse on a $0 cash-out, which would otherwise record a $0 buy-in", () => {
    const dispatch = vi.fn();
    render(
      <TransactionTable
        dispatch={dispatch}
        players={[{ id: "alex", name: "Alex", seatIndex: 0, isActive: true }]}
        readOnly={false}
        transactions={[
          {
            id: "zero",
            type: "bank_cash_out",
            cashOutKind: "final",
            createdAt: "2026-01-01T00:00:00Z",
            amountCents: 0,
            fromPlayerId: "alex"
          },
          {
            id: "paid",
            type: "bank_cash_out",
            cashOutKind: "final",
            createdAt: "2026-01-01T01:00:00Z",
            amountCents: 1200,
            fromPlayerId: "alex"
          }
        ]}
        variant="compact"
      />
    );

    const reverse = screen.getAllByRole("button", { name: "Reverse transaction" });
    const disabled = reverse.filter((button) => (button as HTMLButtonElement).disabled);
    expect(disabled).toHaveLength(1);
    fireEvent.click(disabled[0]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // The $0 entry can still be voided.
    for (const button of screen.getAllByRole("button", { name: "Void transaction" })) {
      expect(button).not.toBeDisabled();
    }
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("submits a void with its reason when Enter is pressed in the reason field", () => {
    const dispatch = vi.fn();
    render(
      <TransactionTable
        dispatch={dispatch}
        players={[{ id: "alex", name: "Alex", seatIndex: 0, isActive: true }]}
        readOnly={false}
        transactions={[
          { id: "buy", type: "bank_buy_in", createdAt: "2026-01-01", amountCents: 2000, toPlayerId: "alex" }
        ]}
        variant="compact"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Void transaction" }));
    const dialog = screen.getByRole("dialog", { name: "Void transaction" });
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    fireEvent.change(reason, { target: { value: "Typo" } });
    fireEvent.submit(reason.closest("form")!);
    expect(dispatch).toHaveBeenCalledWith({ type: "void_transaction", transactionId: "buy", reason: "Typo" });
    expect(dialog).not.toBeInTheDocument();
  });

  it("lets the table owner recategorize past transfers between poker and food, but hides it for guests", () => {
    const dispatch = vi.fn();
    const transactions = [
      {
        id: "gift",
        type: "player_gave" as const,
        createdAt: "2026-01-01T00:00:00Z",
        amountCents: 1500,
        fromPlayerId: "alex",
        toPlayerId: "blair",
        category: "poker" as const
      },
      {
        id: "pizza",
        type: "player_gave" as const,
        createdAt: "2026-01-01T01:00:00Z",
        amountCents: 2000,
        fromPlayerId: "blair",
        toPlayerId: "alex",
        category: "food" as const
      }
    ];
    const tablePlayers = [
      { id: "alex", name: "Alex", seatIndex: 0, isActive: true },
      { id: "blair", name: "Blair", seatIndex: 1, isActive: true }
    ];

    const { rerender } = render(
      <TransactionTable
        dispatch={dispatch}
        players={tablePlayers}
        readOnly={false}
        transactions={transactions}
        variant="compact"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Mark food" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "set_transaction_category",
      transactionId: "gift",
      category: "food"
    });

    fireEvent.click(screen.getByRole("button", { name: "Change category from Food to Poker" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "set_transaction_category",
      transactionId: "pizza",
      category: "poker"
    });

    // Guests (hideActions) see static pills only and cannot recategorize.
    rerender(
      <TransactionTable
        dispatch={dispatch}
        hideActions
        players={tablePlayers}
        readOnly
        transactions={transactions}
        variant="compact"
      />
    );
    expect(screen.queryByRole("button", { name: "Mark food" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Change category/ })).not.toBeInTheDocument();
  });
});
