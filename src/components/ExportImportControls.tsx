import { DatabaseBackup, Download, RotateCcw, Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { Dispatch } from "react";
import type { GameAction } from "../state/gameReducer";
import type { GameState } from "../domain/pokerTypes";
import { validatePersistedState } from "../domain/validation";
import { downloadJson, exportFullBackup, parseBackup } from "../state/backup";
import { archiveGame, mergeArchivedGames } from "../state/gameArchive";
import { mergeStoredPeople } from "../state/peopleStore";

type ExportImportControlsProps = {
  dispatch: Dispatch<GameAction>;
  hostingSharedRoom?: boolean;
  readOnly?: boolean;
  state: GameState;
};

export function ExportImportControls({
  dispatch,
  hostingSharedRoom = false,
  readOnly = false,
  state
}: ExportImportControlsProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const localFileActionsDisabled = readOnly || busy || hostingSharedRoom;

  function exportGame() {
    downloadJson(`${state.settings.gameName || "poker-tracker"}.json`, state);
  }

  /** Archives an in-progress game that an imported game would otherwise replace. */
  async function keepCurrentGame(incomingGameId: string | undefined): Promise<boolean> {
    if (incomingGameId === state.localGameId || state.transactions.length === 0) return true;
    return archiveGame(state);
  }

  async function importGame(file: File | undefined) {
    if (!file) {
      return;
    }

    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const backup = parseBackup(parsed);

      if (backup) {
        setBusy(true);
        if (!(await mergeArchivedGames(backup.archivedGames))) {
          setError("Could not restore Player History on this device.");
          return;
        }
        const peopleRestored = mergeStoredPeople(backup.people);
        if (backup.currentGame) {
          if (!(await keepCurrentGame(backup.currentGame.localGameId))) {
            setError("Player History was restored, but the current game could not be saved to it, so it was kept.");
            return;
          }
          dispatch({ type: "replace_state_from_import", state: backup.currentGame });
        }
        setError(
          peopleRestored
            ? null
            : "Player History was restored, but its people list could not be saved on this device."
        );
        return;
      }

      if (!validatePersistedState(parsed)) {
        setError("That file is not a Poker Tracker game or backup.");
        return;
      }

      setBusy(true);
      // Games saved before schema v6 have no id, so they never match the current game.
      const incomingGameId = "localGameId" in parsed ? parsed.localGameId : undefined;
      if (!(await keepCurrentGame(incomingGameId))) {
        setError("The current game could not be saved to Player History, so it was kept and nothing was imported.");
        return;
      }
      dispatch({ type: "replace_state_from_import", state: parsed });
      setError(null);
    } catch {
      setError("Could not read that file. Choose a game or backup exported from Poker Tracker.");
    } finally {
      setBusy(false);
      if (inputRef.current) {
        inputRef.current.value = "";
      }
    }
  }

  async function resetGame() {
    if (!window.confirm("Archive this poker session and start a new game?")) return;
    setBusy(true);
    try {
      if (state.transactions.length > 0 && !(await archiveGame(state))) {
        setError("Could not save this game to Player History. Your game is still intact.");
        return;
      }
      dispatch({ type: "reset_game" });
      setError(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="export-row setup-field-wide">
      {/* File actions share a row under their label; the red reset sits apart below them. */}
      <div className="export-row-section">
        <span className="export-row-label" aria-hidden="true">Game files</span>
        <div className="export-row-files" role="group" aria-label="Game files">
          <button className="text-button" type="button" onClick={exportGame} title="Export JSON" aria-label="Export JSON">
            <Download size={16} aria-hidden="true" />Export
          </button>
          <button
            className="text-button"
            type="button"
            onClick={() => void exportFullBackup(state)}
            title="Back up all games"
            aria-label="Back up all games"
          >
            <DatabaseBackup size={16} aria-hidden="true" />Back up
          </button>
          <button
            className="text-button"
            type="button"
            disabled={localFileActionsDisabled}
            onClick={() => inputRef.current?.click()}
            title={
              hostingSharedRoom
                ? "Stop sharing before importing a game or backup"
                : "Import JSON or backup"
            }
            aria-label="Import JSON or backup"
          >
            <Upload size={16} aria-hidden="true" />Import
          </button>
        </div>
      </div>
      <button
        className="text-button export-row-reset"
        type="button"
        disabled={localFileActionsDisabled}
        title={
          hostingSharedRoom
            ? "Stop sharing before archiving and starting a new game"
            : undefined
        }
        onClick={() => void resetGame()}
      >
        <RotateCcw size={16} aria-hidden="true" />Archive and start new game
      </button>
      {hostingSharedRoom ? (
        <span className="inline-hint">Stop sharing before importing or starting a new game.</span>
      ) : null}
      <input
        ref={inputRef}
        hidden
        type="file"
        accept=".json,application/json"
        onChange={(event) => void importGame(event.currentTarget.files?.[0])}
      />
      {error ? <span className="inline-error" role="alert">{error}</span> : null}
    </div>
  );
}
