import { ChevronDown, ShieldCheck, ShieldOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Dispatch } from "react";
import {
  CURRENCY_NAMES,
  SUPPORTED_CURRENCY_CODES,
  centsToInputValue,
  formatCurrency,
  isSupportedCurrencyCode,
  parseMoneyToCents
} from "../domain/money";
import { venmoSupportsCurrency } from "../domain/venmo";
import type { GameState } from "../domain/pokerTypes";
import type { GameAction } from "../state/gameReducer";
import { ExportImportControls } from "./ExportImportControls";

type TableSetupPanelProps = {
  dispatch: Dispatch<GameAction>;
  forcedReadOnly?: boolean;
  hostingSharedRoom?: boolean;
  readOnly: boolean;
  setReadOnly: (value: boolean) => void;
  state: GameState;
};

const quickBuyInAmountsCents = [500, 1000, 2000, 5000, 10000] as const;

export function TableSetupPanel({
  dispatch,
  forcedReadOnly = false,
  hostingSharedRoom = false,
  readOnly,
  setReadOnly,
  state
}: TableSetupPanelProps) {
  const [gameNameInput, setGameNameInput] = useState(state.settings.gameName);
  const [gameNameFocused, setGameNameFocused] = useState(false);
  const skipNextGameNameBlurCommit = useRef(false);
  const [buyInInput, setBuyInInput] = useState(
    centsToInputValue(state.settings.defaultBuyInCents)
  );
  const [buyInError, setBuyInError] = useState<string | null>(null);

  useEffect(() => {
    if (!gameNameFocused) {
      setGameNameInput(state.settings.gameName);
    }
  }, [gameNameFocused, state.settings.gameName]);

  useEffect(() => {
    setBuyInInput(centsToInputValue(state.settings.defaultBuyInCents));
  }, [state.settings.defaultBuyInCents]);

  function commitGameName() {
    if (readOnly) return;
    const trimmed = gameNameInput.trim();
    setGameNameInput(trimmed);
    if (trimmed !== state.settings.gameName.trim() || trimmed !== state.settings.gameName) {
      dispatch({ type: "set_game_name", name: trimmed });
    }
  }

  function setBuyIn(cents: number) {
    setBuyInInput(centsToInputValue(cents));
    dispatch({ type: "set_default_buy_in", amountCents: cents });
    setBuyInError(null);
  }

  function commitBuyIn() {
    const cents = parseMoneyToCents(buyInInput);
    if (!cents || cents <= 0) {
      setBuyInError("Enter a positive buy-in.");
      setBuyInInput(centsToInputValue(state.settings.defaultBuyInCents));
      return;
    }

    setBuyIn(cents);
  }

  const currencyCode = state.settings.currencyCode;

  function changeCurrency(nextCode: string) {
    if (!isSupportedCurrencyCode(nextCode) || nextCode === currencyCode) return;
    // Amounts are stored as cents and only relabeled, so changing is allowed anytime,
    // but recorded amounts would silently mean something else; make that explicit.
    if (
      state.transactions.length > 0 &&
      !window.confirm(
        `This game already has transactions. Switching to ${nextCode} relabels every recorded amount; nothing is converted. Switch anyway?`
      )
    ) {
      return;
    }
    dispatch({ type: "set_currency", currencyCode: nextCode });
  }

  const venmoHidden =
    !venmoSupportsCurrency(currencyCode) &&
    state.players.some((player) => player.isActive && player.venmoHandle);

  return (
    <section className="panel setup-settings-panel" aria-label="Game setup">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Before play</p>
          <h2>Game Setup</h2>
        </div>
        <button
          aria-pressed={readOnly}
          className={`text-button setup-mode-toggle${readOnly ? " is-active" : ""}`}
          disabled={forcedReadOnly}
          type="button"
          onClick={() => setReadOnly(!readOnly)}
          title={
            forcedReadOnly
              ? "Read-only mode is controlled by the shared session right now"
              : "Toggle read-only audit mode"
          }
        >
          {readOnly ? <ShieldCheck size={16} aria-hidden="true" /> : <ShieldOff size={16} aria-hidden="true" />}
          {readOnly ? "Read-only" : "Editable"}
        </button>
      </div>

      <div className="setup-panel">
        <label className="compact-field">
          <span>Game</span>
          <input
            disabled={readOnly}
            type="text"
            value={gameNameInput}
            onFocus={() => setGameNameFocused(true)}
            onBlur={() => {
              setGameNameFocused(false);
              if (skipNextGameNameBlurCommit.current) {
                skipNextGameNameBlurCommit.current = false;
                return;
              }
              commitGameName();
            }}
            onChange={(event) => {
              skipNextGameNameBlurCommit.current = false;
              setGameNameInput(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                skipNextGameNameBlurCommit.current = true;
                commitGameName();
              }
            }}
          />
        </label>

        <label className="compact-field money-field">
          <span>Buy-in</span>
          <input
            disabled={readOnly}
            inputMode="decimal"
            type="text"
            value={buyInInput}
            onBlur={commitBuyIn}
            onChange={(event) => setBuyInInput(event.currentTarget.value)}
          />
        </label>

        {buyInError ? <span className="inline-error setup-field-wide">{buyInError}</span> : null}

        <div className="setup-buy-in-presets" role="group" aria-label="Common buy-in amounts">
          <span>Quick buy-in</span>
          <div>
            {quickBuyInAmountsCents.map((amountCents) => {
              const amountLabel = formatCurrency(amountCents, currencyCode, { trimWholeCents: true });

              return (
                <button
                  aria-label={`Set buy-in to ${amountLabel}`}
                  aria-pressed={state.settings.defaultBuyInCents === amountCents}
                  key={amountCents}
                  disabled={readOnly}
                  type="button"
                  onClick={() => setBuyIn(amountCents)}
                >
                  {amountLabel}
                </button>
              );
            })}
          </div>
        </div>

        <details className="setup-advanced setup-field-wide">
          <summary>
            <span className="setup-advanced-title">
              <ChevronDown size={15} className="setup-advanced-chevron" aria-hidden="true" />
              Advanced
            </span>
            <span className="setup-advanced-meta">{currencyCode}</span>
          </summary>
          <div className="setup-advanced-body">
            <label className="compact-field">
              <span>Currency</span>
              <select
                disabled={readOnly}
                value={currencyCode}
                onChange={(event) => changeCurrency(event.currentTarget.value)}
              >
                {SUPPORTED_CURRENCY_CODES.map((code) => (
                  <option key={code} value={code}>
                    {code} · {CURRENCY_NAMES[code]}
                  </option>
                ))}
              </select>
            </label>
            {venmoHidden ? (
              <span className="inline-hint">
                Venmo pay links are only offered for USD games.
              </span>
            ) : null}
          </div>
        </details>

        <ExportImportControls
          dispatch={dispatch}
          hostingSharedRoom={hostingSharedRoom}
          readOnly={readOnly}
          state={state}
        />
      </div>
    </section>
  );
}
