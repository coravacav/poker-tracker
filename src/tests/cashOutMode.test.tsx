import { fireEvent, render, screen, within } from "@testing-library/react";
import { useMemo, useReducer } from "react";
import { describe, expect, it, vi } from "vitest";
import { CashOutMode } from "../components/CashOutMode";
import { buildPlayerSummaries, calculateBankSummary } from "../domain/ledger";
import type { GameState } from "../domain/pokerTypes";
import { gameReducer, type GameAction } from "../state/gameReducer";
import { createDefaultGameState } from "../state/seedGame";

function initialState(): GameState {
  const state = createDefaultGameState();
  const player = state.players[0];
  return {
    ...state,
    players: [player],
    settings: {
      ...state.settings,
      chipDenominations: [
        { id: "blue", label: "Blue", colorHex: "#0000ff", valueCents: 500 },
        { id: "red", label: "Red", colorHex: "#ff0000", valueCents: 100 }
      ]
    },
    transactions: [
      { id: "buy", type: "bank_buy_in", createdAt: "2026-01-01", amountCents: 2000, toPlayerId: player.id }
    ]
  };
}

function Harness({ withPartial = false }: { withPartial?: boolean }) {
  const [state, dispatch] = useReducer(gameReducer, undefined, () => {
    const state = initialState();
    if (withPartial) {
      state.transactions.push({
        id: "partial",
        type: "bank_cash_out",
        cashOutKind: "partial",
        createdAt: "2026-01-02",
        amountCents: 500,
        fromPlayerId: state.players[0].id
      });
    }
    return state;
  });
  const summaries = useMemo(() => buildPlayerSummaries(state.players, state.transactions), [state]);
  const bank = useMemo(() => calculateBankSummary(state.transactions), [state.transactions]);
  return (
    <CashOutMode
      bankSummary={bank}
      denominations={state.settings.chipDenominations}
      dispatch={dispatch}
      drafts={state.cashOutDrafts}
      players={state.players}
      readOnly={false}
      summaries={summaries}
      transactions={state.transactions}
    />
  );
}

describe("CashOutMode", () => {
  it("autosaves counts, calculates a total, and records a breakdown", () => {
    render(<Harness />);
    const card = screen.getByRole("article");
    fireEvent.change(within(card).getByLabelText("Player 1 Blue chip count"), { target: { value: "3" } });
    fireEvent.change(within(card).getByLabelText("Player 1 Red chip count"), { target: { value: "5" } });

    expect(within(card).getAllByText("$20.00")).toHaveLength(2);
    fireEvent.click(within(card).getByRole("button", { name: "Record cash-out" }));

    expect(within(card).getByText("Recorded")).toBeInTheDocument();
    expect(within(card).getByText("3 × $5.00")).toBeInTheDocument();
    expect(within(card).getByText("5 × $1.00")).toBeInTheDocument();
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
  });

  it("shows a counted player's total once, with the breakdown folded away", () => {
    render(<Harness />);
    const card = screen.getByRole("article");
    fireEvent.change(within(card).getByLabelText("Player 1 Blue chip count"), { target: { value: "3" } });
    fireEvent.click(within(card).getByRole("button", { name: "Record cash-out" }));

    expect(within(card).getByText("Total cashed out")).toBeInTheDocument();
    expect(within(card).getAllByText("$15.00")).toHaveLength(2); // the total and its one breakdown line
    expect(within(card).queryByText("Total")).not.toBeInTheDocument();
    const breakdown = within(card).getByText("Chip breakdown").closest("details");
    expect(breakdown).not.toHaveAttribute("open");
    expect(within(breakdown as HTMLElement).getByText("3 × $5.00")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Correct count" })).toBeInTheDocument();
  });

  it("requires an explicit zero confirmation", () => {
    render(<Harness />);
    expect(screen.getByText("0 / 1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Confirm $0" }));
    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    expect(screen.getByText("Confirmed with no chips.")).toBeInTheDocument();
  });

  it("keeps recording blocked while any denomination input is invalid", () => {
    render(<Harness />);
    const card = screen.getByRole("article");
    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), {
      target: { value: "-1" }
    });
    fireEvent.change(screen.getByLabelText("Player 1 Red chip count"), {
      target: { value: "2" }
    });

    expect(screen.getByText("Chip counts must be nonnegative whole numbers.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record cash-out" }));
    expect(within(card).queryByText("Recorded")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), {
      target: { value: "1" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Record cash-out" }));
    expect(within(card).getByText("Recorded")).toBeInTheDocument();
  });

  it("restores a recorded count for atomic correction", () => {
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Record cash-out" }));
    fireEvent.click(screen.getByRole("button", { name: "Correct count" }));

    expect(screen.getByLabelText("Player 1 Blue chip count")).toHaveValue("2");
    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Record correction" }));

    expect(screen.getByText("3 × $5.00")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Correct count" })).toBeInTheDocument();
  });

  it("keeps final counting available after a partial cash-out", () => {
    render(<Harness withPartial />);
    const card = screen.getByRole("article");

    expect(within(card).getByText("Partial")).toBeInTheDocument();
    expect(within(card).getByText("Cashed out earlier")).toBeInTheDocument();
    expect(screen.getByText("0 / 1")).toBeInTheDocument();
    expect(screen.queryByText(/multiple active cash-outs/)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), {
      target: { value: "3" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Record cash-out" }));

    expect(screen.getByText("1 / 1")).toBeInTheDocument();
    expect(within(card).getByText("Total cashed out")).toBeInTheDocument();
    expect(within(card).getAllByText("$20.00").length).toBeGreaterThan(0);
    // The earlier cash-out is named once, beside the buy-ins, and the final count is told apart.
    expect(within(card).getAllByText(/earlier/i)).toHaveLength(1);
    expect(within(card).getByText("Final count $15.00.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Correct count" })).toBeInTheDocument();
  });

  it("buffers chip counts while hosting so typing does not dispatch per keystroke or disable inputs", () => {
    const dispatched: GameAction[] = [];
    function HostedHarness({ readOnly = false, inputReadOnly = false }: { readOnly?: boolean; inputReadOnly?: boolean }) {
      const [state, rawDispatch] = useReducer(gameReducer, undefined, initialState);
      const dispatch = (action: GameAction) => {
        dispatched.push(action);
        rawDispatch(action);
      };
      const summaries = useMemo(() => buildPlayerSummaries(state.players, state.transactions), [state]);
      const bank = useMemo(() => calculateBankSummary(state.transactions), [state]);
      return (
        <CashOutMode
          bankSummary={bank}
          denominations={state.settings.chipDenominations}
          dispatch={dispatch}
          drafts={state.cashOutDrafts}
          hostingSharedRoom
          inputReadOnly={inputReadOnly}
          players={state.players}
          readOnly={readOnly}
          summaries={summaries}
          transactions={state.transactions}
        />
      );
    }

    vi.useFakeTimers();
    try {
      const { rerender } = render(<HostedHarness />);
      const blueInput = screen.getByLabelText("Player 1 Blue chip count");
      const redInput = screen.getByLabelText("Player 1 Red chip count");

      fireEvent.change(blueInput, { target: { value: "1" } });
      fireEvent.change(blueInput, { target: { value: "3" } });
      fireEvent.change(redInput, { target: { value: "5" } });

      // Total updates immediately while typing, without dispatching save_cash_out_draft per keystroke.
      expect(dispatched).toHaveLength(0);
      expect(screen.getAllByText("$20.00").length).toBeGreaterThanOrEqual(2);

      // Even while a previous host mutation is temporarily in flight (readOnly=true, inputReadOnly=false),
      // chip inputs stay enabled so focus is never kicked out mid-typing.
      rerender(<HostedHarness readOnly inputReadOnly={false} />);
      expect(blueInput).toBeEnabled();
      expect(redInput).toBeEnabled();

      // Blurring once ready flushes a single save_cash_out_draft.
      rerender(<HostedHarness readOnly={false} inputReadOnly={false} />);
      fireEvent.blur(redInput);
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]).toMatchObject({
        type: "save_cash_out_draft",
        draft: {
          lines: [
            expect.objectContaining({ denominationId: "blue", count: 3 }),
            expect.objectContaining({ denominationId: "red", count: 5 })
          ]
        }
      });

      // Typing more and clicking Record cash-out uses the latest buffered values immediately.
      fireEvent.change(blueInput, { target: { value: "4" } });
      fireEvent.click(screen.getByRole("button", { name: "Record cash-out" }));
      expect(dispatched[dispatched.length - 1]).toMatchObject({
        type: "record_cash_out",
        transaction: expect.objectContaining({ amountCents: 2500 })
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Cash-out reconciliation", () => {
  it("includes drafts and replaces corrected counts without double counting", () => {
    render(<Harness />);
    fireEvent.click(screen.getByText(/Reconcile chips/));
    const panel = within(screen.getByText(/Reconcile chips/).closest("details") as HTMLElement);
    const metric = (name: string) => panel.getByText(name).parentElement;
    expect(metric("Expected")).toHaveTextContent("$20.00");
    fireEvent.click(panel.getByRole("button", { name: "Player 1 · Missing final" }));
    expect(screen.getByRole("article")).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), { target: { value: "3" } });
    expect(metric("Counted")).toHaveTextContent("$15.00");
    fireEvent.change(panel.getByLabelText("Issued Blue $5.00"), { target: { value: "4" } });
    expect(panel.getByText("-1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record cash-out" }));
    expect(metric("Short")).toHaveTextContent("$5.00");
    fireEvent.click(screen.getByRole("button", { name: "Correct count" }));
    fireEvent.change(screen.getByLabelText("Player 1 Blue chip count"), { target: { value: "5" } });
    expect(metric("Over")).toHaveTextContent("$5.00");
    expect(panel.getByText("+1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Record correction" }));
    expect(panel.getByText(/Voided · Player 1 cash-out/)).toBeInTheDocument();
  });

  it("includes partial payouts while suppressing unreliable color differences", () => {
    render(<Harness withPartial />);
    fireEvent.click(screen.getByText(/Reconcile chips/));
    expect(screen.getByText(/\$5.00 has no color breakdown/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Issued Blue $5.00"), { target: { value: "4" } });
    expect(screen.queryByText("-4")).not.toBeInTheDocument();
    expect(screen.getByText("Counted").parentElement).toHaveTextContent("$5.00");
  });

  it("keeps audit review available while locking request actions and counts", () => {
    const state = initialState();
    const review = vi.fn();
    const audit = vi.fn();
    const props = {
      bankSummary: calculateBankSummary(state.transactions),
      denominations: state.settings.chipDenominations,
      dispatch: vi.fn(), drafts: [], players: state.players, summaries: [],
      transactions: state.transactions, onOpenAudit: audit,
      requests: { requests: 1, answer: 0, bounced: 1, waiting: 1, returned: 3, review }
    };
    const { rerender } = render(<CashOutMode {...props} readOnly />);
    fireEvent.click(screen.getByText(/Reconcile chips/));
    expect(screen.getByText("2 for host · 1 waiting on players")).toBeInTheDocument();
    expect(screen.queryByText("Review requests")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Issued Blue/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Review transaction audit"));
    expect(audit).toHaveBeenCalledOnce();
    rerender(<CashOutMode {...props} readOnly={false} />);
    fireEvent.click(screen.getByText("Review requests"));
    expect(review).toHaveBeenCalledOnce();
    const field = screen.getByLabelText("Issued Blue $5.00");
    field.focus();
    rerender(<CashOutMode {...props} readOnly inputReadOnly={false} />);
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "1.5" } });
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText("Whole numbers only")).toBeVisible();
  });
});
