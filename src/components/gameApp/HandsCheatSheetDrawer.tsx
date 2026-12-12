import { X } from "lucide-react";
import { useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import {
  POKER_HAND_RANKINGS,
  SUIT_META,
  TIE_BREAKER_RULES,
  describeHandCards,
  type PokerHandRank
} from "../../domain/pokerHands";
import { backdropCloseProps, useDialogFocus } from "../useDialogFocus";

type HandsCheatSheetDrawerProps = {
  onClose: () => void;
};

type CheatSheetTab = "rankings" | "rules";

const TABS: readonly { id: CheatSheetTab; label: string; tabId: string; panelId: string }[] = [
  { id: "rankings", label: "Rankings", tabId: "hands-tab-rankings", panelId: "hands-panel-rankings" },
  { id: "rules", label: "Tie-breakers", tabId: "hands-tab-rules", panelId: "hands-panel-rules" }
];

function HandRankRow({
  hand,
  expanded,
  onToggle
}: {
  hand: PokerHandRank;
  expanded: boolean;
  onToggle: () => void;
}) {
  const detailId = `hand-detail-${hand.id}`;
  const itemClasses = [
    "hands-rank-item",
    expanded ? "is-expanded" : "",
    hand.rank === 1 ? "is-top" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <li className={itemClasses}>
      <button
        type="button"
        className="hands-rank-trigger"
        aria-expanded={expanded}
        aria-controls={detailId}
        aria-label={`Rank ${hand.rank}: ${hand.name}, ${hand.summary}. Example: ${describeHandCards(hand.cards)}`}
        onClick={onToggle}
      >
        <span className="hands-rank-number" aria-hidden="true">
          {hand.rank}
        </span>
        <span className="hands-rank-copy" aria-hidden="true">
          <span className="hands-rank-name">{hand.name}</span>
          <span className="hands-rank-summary">{hand.summary}</span>
        </span>
        <span className="hands-cards-row" aria-hidden="true">
          {hand.cards.map((card) => {
            const suit = SUIT_META[card.suit];
            const classes = [
              "hands-mini-card",
              suit.isRed ? "is-red" : "",
              card.kicker ? "is-kicker" : ""
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <span key={`${card.rank}-${card.suit}`} className={classes}>
                <span className="hands-mini-card-rank">{card.rank}</span>
                <span className="hands-mini-card-suit">{suit.symbol}</span>
              </span>
            );
          })}
        </span>
      </button>
      {expanded ? (
        <div id={detailId} className="hands-rank-detail">
          <strong>Tie-breaker:</strong> {hand.tieBreaker}
        </div>
      ) : null}
    </li>
  );
}

export function HandsCheatSheetDrawer({ onClose }: HandsCheatSheetDrawerProps) {
  const dialogRef = useDialogFocus<HTMLElement>(true, onClose);
  const bodyRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<Record<CheatSheetTab, HTMLButtonElement | null>>({
    rankings: null,
    rules: null
  });
  const [tab, setTab] = useState<CheatSheetTab>("rankings");
  const [expandedId, setExpandedId] = useState<string | null>(null);

  function selectTab(nextTab: CheatSheetTab, focusTab = false) {
    setTab(nextTab);
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    if (focusTab) tabRefs.current[nextTab]?.focus();
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    selectTab(TABS[nextIndex].id, true);
  }

  return (
    <div className="drawer-backdrop hands-drawer-backdrop" role="presentation" {...backdropCloseProps(onClose)}>
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="drawer-panel hands-drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hands-cheat-sheet-title"
      >
        <div className="hands-drawer-header">
          <div className="hands-sheet-handle" aria-hidden="true" />
          <div className="drawer-heading hands-drawer-heading">
            <div>
              <p className="eyebrow">Texas Hold&apos;em</p>
              <h2 id="hands-cheat-sheet-title">Poker Hand Rankings</h2>
            </div>
            <button
              className="icon-button"
              type="button"
              onClick={onClose}
              title="Close"
              aria-label="Close"
            >
              <X size={17} />
            </button>
          </div>
          <div className="hands-sheet-tabs" role="tablist" aria-label="Cheat sheet sections">
            {TABS.map((item, index) => {
              const selected = tab === item.id;
              return (
                <button
                  key={item.id}
                  ref={(node) => {
                    tabRefs.current[item.id] = node;
                  }}
                  id={item.tabId}
                  type="button"
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  aria-controls={item.panelId}
                  className={selected ? "is-active" : undefined}
                  onClick={() => selectTab(item.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>

        <div ref={bodyRef} className="hands-drawer-body">
          <div
            id="hands-panel-rankings"
            role="tabpanel"
            tabIndex={tab === "rankings" ? 0 : undefined}
            aria-labelledby="hands-tab-rankings"
            className="hands-rankings-panel"
            hidden={tab !== "rankings"}
          >
            <ol className="hands-rank-list">
              {POKER_HAND_RANKINGS.map((hand) => (
                <HandRankRow
                  key={hand.id}
                  hand={hand}
                  expanded={expandedId === hand.id}
                  onToggle={() => setExpandedId((current) => (current === hand.id ? null : hand.id))}
                />
              ))}
            </ol>
            <p className="hands-panel-hint">Tap any hand to see tie-breaker rules. Dimmed cards are kickers.</p>
          </div>

          <div
            id="hands-panel-rules"
            role="tabpanel"
            tabIndex={tab === "rules" ? 0 : undefined}
            aria-labelledby="hands-tab-rules"
            className="hands-rules-list"
            hidden={tab !== "rules"}
          >
            {TIE_BREAKER_RULES.map((rule) => (
              <article
                key={rule.id}
                className={rule.highlight ? "hands-rule-card is-highlight" : "hands-rule-card"}
              >
                <h3>{rule.title}</h3>
                <p>{rule.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
