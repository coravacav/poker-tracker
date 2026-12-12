type HandsButtonProps = {
  open?: boolean;
  onClick: () => void;
  onPreload?: () => void;
};

/** Two overlapping playing cards, distinct from the Spade icon on a guest's Table tab. */
function PlayingCardsIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="12" height="16" rx="2" />
      <path d="M15 7h3a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7" />
      <path
        d="M9 10.5c-1.3 1.4-2.5 2.5-2.5 3.7a1.7 1.7 0 0 0 2.5 1.5 1.7 1.7 0 0 0 2.5-1.5c0-1.2-1.2-2.3-2.5-3.7Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}

/** Header button that opens the Texas Hold'em hand rankings cheat sheet. */
export function HandsButton({ open = false, onClick, onPreload }: HandsButtonProps) {
  return (
    <button
      className={open ? "text-button hands-button is-active" : "text-button hands-button"}
      type="button"
      aria-label="Hands: poker hand rankings"
      aria-expanded={open}
      aria-haspopup="dialog"
      title="Poker hand rankings"
      onClick={onClick}
      onPointerEnter={onPreload}
      onFocus={onPreload}
    >
      <PlayingCardsIcon size={16} />
      <span className="hands-button-label">Hands</span>
    </button>
  );
}
