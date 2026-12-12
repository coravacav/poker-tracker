import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GameApp } from "../components/GameApp";
import { HandsCheatSheetDrawer } from "../components/gameApp/HandsCheatSheetDrawer";
import { SpectatorScreen } from "../components/spectator/SpectatorScreen";
import { POKER_HAND_RANKINGS, TIE_BREAKER_RULES, describeHandCards } from "../domain/pokerHands";
import type { Id } from "../../convex/_generated/dataModel";
import type { SpectatorRoomProjection } from "../session/types";
import { createDefaultGameState } from "../state/seedGame";

describe("pokerHands domain data", () => {
  it("lists all 10 Texas Hold'em hands with unique 5-card examples, accurate kicker counts, and tie-breakers", () => {
    expect(POKER_HAND_RANKINGS.map((hand) => hand.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(POKER_HAND_RANKINGS[0].name).toBe("Royal Flush");
    expect(POKER_HAND_RANKINGS[9].name).toBe("High Card");

    const expectedKickers = [0, 0, 1, 0, 0, 0, 2, 1, 3, 4];
    expect(
      POKER_HAND_RANKINGS.map((hand) => hand.cards.filter((card) => card.kicker).length)
    ).toEqual(expectedKickers);

    for (const hand of POKER_HAND_RANKINGS) {
      expect(hand.cards).toHaveLength(5);
      const uniqueCards = new Set(hand.cards.map((card) => `${card.rank}-${card.suit}`));
      expect(uniqueCards.size).toBe(5);
      expect(hand.summary.length).toBeGreaterThan(0);
      expect(hand.tieBreaker.length).toBeGreaterThan(0);

      const spoken = describeHandCards(hand.cards);
      expect(spoken).toContain(" of ");
      if (hand.cards.some((card) => card.kicker)) {
        expect(spoken).toContain("(kicker)");
      } else {
        expect(spoken).not.toContain("(kicker)");
      }
    }

    expect(TIE_BREAKER_RULES.length).toBeGreaterThanOrEqual(5);
  });
});

describe("HandsCheatSheetDrawer", () => {
  it("renders all 10 hands and expands tie-breakers on tap", () => {
    const onClose = vi.fn();
    render(<HandsCheatSheetDrawer onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Poker Hand Rankings" });
    const flushRow = within(dialog).getByRole("button", { name: /Rank 5: Flush/i });
    const fullHouseRow = within(dialog).getByRole("button", { name: /Rank 4: Full House/i });

    expect(flushRow).toHaveAttribute("aria-expanded", "false");
    expect(within(dialog).queryByText(/compare down to the 5th card/i)).not.toBeInTheDocument();

    fireEvent.click(flushRow);
    expect(flushRow).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByText(/compare down to the 5th card/i)).toBeVisible();

    // Expanding another hand collapses the first so the sheet stays compact.
    fireEvent.click(fullHouseRow);
    expect(flushRow).toHaveAttribute("aria-expanded", "false");
    expect(fullHouseRow).toHaveAttribute("aria-expanded", "true");
    expect(within(dialog).getByText(/Higher three-of-a-kind wins first/i)).toBeVisible();

    // Tapping the active row again collapses it.
    fireEvent.click(fullHouseRow);
    expect(fullHouseRow).toHaveAttribute("aria-expanded", "false");
  });

  it("supports complete WAI-ARIA tablist keyboard navigation and keeps both panels mounted with hidden", () => {
    render(<HandsCheatSheetDrawer onClose={vi.fn()} />);

    const rankingsTab = screen.getByRole("tab", { name: "Rankings" });
    const rulesTab = screen.getByRole("tab", { name: "Tie-breakers" });
    const rankingsPanel = document.getElementById("hands-panel-rankings")!;
    const rulesPanel = document.getElementById("hands-panel-rules")!;

    expect(rankingsTab).toHaveAttribute("aria-selected", "true");
    expect(rankingsTab).toHaveAttribute("tabindex", "0");
    expect(rulesTab).toHaveAttribute("aria-selected", "false");
    expect(rulesTab).toHaveAttribute("tabindex", "-1");
    expect(rankingsPanel).toHaveAttribute("tabindex", "0");
    expect(rulesPanel).not.toHaveAttribute("tabindex");
    expect(rankingsPanel.hidden).toBe(false);
    expect(rulesPanel.hidden).toBe(true);

    rankingsTab.focus();
    fireEvent.keyDown(rankingsTab, { key: "ArrowRight" });
    expect(document.activeElement).toBe(rulesTab);
    expect(rulesTab).toHaveAttribute("aria-selected", "true");
    expect(rulesTab).toHaveAttribute("tabindex", "0");
    expect(rankingsTab).toHaveAttribute("tabindex", "-1");
    expect(rankingsPanel.hidden).toBe(true);
    expect(rankingsPanel).not.toHaveAttribute("tabindex");
    expect(rulesPanel.hidden).toBe(false);
    expect(rulesPanel).toHaveAttribute("tabindex", "0");
    expect(screen.getByText("Common table mix-ups")).toBeVisible();

    fireEvent.keyDown(rulesTab, { key: "Home" });
    expect(document.activeElement).toBe(rankingsTab);
    expect(rankingsPanel.hidden).toBe(false);
    expect(rulesPanel.hidden).toBe(true);

    fireEvent.keyDown(rankingsTab, { key: "End" });
    expect(document.activeElement).toBe(rulesTab);
    expect(rulesPanel.hidden).toBe(false);

    fireEvent.keyDown(rulesTab, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(rankingsTab);
    expect(rankingsPanel.hidden).toBe(false);
  });

  it("keeps Tab focus inside the open drawer and closes on Escape, Close button, and backdrop click", () => {
    const onClose = vi.fn();
    const { container } = render(<HandsCheatSheetDrawer onClose={onClose} />);

    const dialog = screen.getByRole("dialog", { name: "Poker Hand Rankings" });
    const closeButton = within(dialog).getByRole("button", { name: "Close" });
    const highCardRow = within(dialog).getByRole("button", { name: /Rank 10: High Card/i });

    expect(document.activeElement).toBe(dialog);
    fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(highCardRow);
    fireEvent.keyDown(document.activeElement!, { key: "Tab" });
    expect(document.activeElement).toBe(closeButton);

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(closeButton);
    expect(onClose).toHaveBeenCalledTimes(2);

    const backdrop = container.querySelector(".hands-drawer-backdrop")!;
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});

describe("GameApp and SpectatorScreen header Hands cheat sheet integration", () => {
  it("opens from the header in host mode, exposes accessible Hands label, and restores focus on close", async () => {
    render(
      <GameApp
        state={createDefaultGameState()}
        dispatch={vi.fn()}
        forcedReadOnly={false}
        guest={false}
        ledgerLabel="Local ledger"
        sessionNotice={null}
        onMarkNotificationsRead={vi.fn()}
        onSubmitGuestTransaction={vi.fn()}
        roomHistory={[]}
        initialMode="play"
      />
    );

    const handsButton = screen.getByRole("button", { name: /^Hands/i });
    expect(handsButton).toHaveAttribute("aria-expanded", "false");

    handsButton.focus();
    fireEvent.click(handsButton);

    const dialog = await screen.findByRole("dialog", { name: "Poker Hand Rankings" });
    expect(dialog).toBeVisible();
    expect(handsButton).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Poker Hand Rankings" })).not.toBeInTheDocument();
    expect(handsButton).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(handsButton);
  });

  it("opens from the header in guest mode as well", async () => {
    render(
      <GameApp
        state={createDefaultGameState()}
        dispatch={vi.fn()}
        forcedReadOnly
        guest
        ledgerLabel="Shared game"
        sessionNotice={null}
        onMarkNotificationsRead={vi.fn()}
        onSubmitGuestTransaction={vi.fn()}
        roomHistory={[]}
        initialMode="play"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /^Hands/i }));
    expect(await screen.findByRole("dialog", { name: "Poker Hand Rankings" })).toBeVisible();
  });

  it("closes the drawer when a host phone pairs and triggers cinematic table view", async () => {
    const baseProps: React.ComponentProps<typeof GameApp> = {
      state: createDefaultGameState(),
      dispatch: vi.fn(),
      forcedReadOnly: false,
      hostingSharedRoom: true,
      cinematicAvailable: true,
      remoteHostDevices: [],
      guest: false,
      ledgerLabel: "Shared host ledger",
      sessionNotice: null,
      onMarkNotificationsRead: vi.fn(),
      onSubmitGuestTransaction: vi.fn(),
      roomHistory: [],
      initialMode: "play"
    };

    const { rerender } = render(<GameApp {...baseProps} />);
    fireEvent.click(screen.getByRole("button", { name: /^Hands/i }));
    expect(await screen.findByRole("dialog", { name: "Poker Hand Rankings" })).toBeVisible();

    rerender(
      <GameApp
        {...baseProps}
        remoteHostDevices={[
          {
            id: "phone-1" as Id<"roomHostDevices">,
            label: "Host phone",
            pairedAt: Date.now()
          }
        ]}
      />
    );

    expect(screen.queryByRole("dialog", { name: "Poker Hand Rankings" })).not.toBeInTheDocument();
  });

  it("opens and closes from the SpectatorScreen header", async () => {
    const room: SpectatorRoomProjection = {
      publicId: "room-watch-1",
      name: "Friday Night",
      status: "active",
      state: createDefaultGameState(),
      version: 1,
      endedAt: null,
      events: []
    };

    render(
      <SpectatorScreen
        room={room}
        connected
        error={null}
        onLeave={vi.fn()}
      />
    );

    const handsButton = screen.getByRole("button", { name: /^Hands/i });
    handsButton.focus();
    fireEvent.click(handsButton);

    expect(await screen.findByRole("dialog", { name: "Poker Hand Rankings" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Poker Hand Rankings" })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(handsButton);
  });
});
