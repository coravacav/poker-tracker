import type { GameState } from "../domain/pokerTypes";
import type { SessionState } from "../session/sessionState";
import type { useLocalSave } from "../session/useLocalGame";
import { downloadJson } from "../state/backup";
import "./gameStatus.css";

type LocalSave = ReturnType<typeof useLocalSave>;

function lastSave(save: LocalSave) {
  return save.lastSaved === null ? null : new Date(save.lastSaved).toLocaleTimeString();
}

export function gameStatus(session: SessionState, save: LocalSave, guestPending: boolean) {
  if (session.mode === "local") {
    if (save.failed) return "Unsaved";
    if (save.readOnly) return "Read only";
    if (save.saving) return "Saving…";
    return lastSave(save) ? `Local · Saved ${lastSave(save)}` : "Local";
  }
  if (session.mode === "recovery_required" || session.mode === "room_unavailable") return "Recovery needed";
  if (session.mode === "creating_room") return null;
  if (session.mode !== "guest" && session.mode !== "hosting" && session.mode !== "ending") return null;
  if (session.room?.status === "ended" || session.room?.status === "expired") return "Ended";
  if (!session.connected) return "Disconnected";
  if (session.mode !== "guest" && !session.roomReady) return "Connecting…";
  if (session.mode === "guest" ? guestPending : session.pending) return "Submitting…";
  if (session.mode === "hosting" && session.room?.controllerStatus === "duplicate") return "Read only";
  return "Live";
}

export function LocalRecovery({ save, state }: { save: LocalSave; state: GameState }) {
  const canTakeOver = save.blocked === "editor" || save.blocked === "conflict";
  return (
    <div className="notice notice-warning local-recovery" role="alert">
      {save.failed && <>
        {save.blocked === "unreadable" ? (
          <span>The updated local game is unreadable. Editing is paused. Download this tab’s backup before restoring the saved game.</span>
        ) : save.blocked === "storage" ? (
          <span>Cannot verify local storage. Editing is paused. Keep this tab open and retry after restoring storage access or freeing space.</span>
        ) : <span>Autosave failed. Keep this tab open. {save.lastSaved !== null
          ? `Last saved at ${lastSave(save)}.` : "No confirmed save in this tab."}</span>}
        {!canTakeOver && <button type="button" className="primary-button" onClick={save.retry}>Retry save</button>}
        <button type="button" className="text-button" onClick={() => downloadJson("poker-game-backup.json", state)}>
          Download backup
        </button>
      </>}
      {canTakeOver && <>
        <span>{save.blocked === "conflict" ? "The saved game changed while this tab had unsaved edits." : "Another tab controls this local game. This tab is read only."}
          {save.failed && " Download a backup first. Taking control loads the latest saved game and may discard unsaved changes."}
        </span>
        <button type="button" className="primary-button" onClick={save.takeOver}>Take control here</button>
      </>}
    </div>
  );
}
