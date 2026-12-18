import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { GameState } from "../domain/pokerTypes";
import { gameReducer, type GameAction } from "../state/gameReducer";
import { loadGameState, loadSavedGameState, saveLocalSnapshot, STORAGE_KEY } from "../state/persistence";
import { createId } from "../state/seedGame";
import type { LocalEntry } from "./localEntry";

export const LOCAL_LOCK_KEY = `${STORAGE_KEY}:editor`;
const leaseMs = 60_000;

function readRaw() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return undefined;
  }
}

function editor() {
  const value = localStorage.getItem(LOCAL_LOCK_KEY);
  if (!value) return null;
  try {
    const lease = JSON.parse(value);
    return typeof lease?.id === "string" && Number.isFinite(lease.until) && lease.until > Date.now() ? lease.id : null;
  } catch {
    return null;
  }
}

export function useLocalGame() {
  const [baseline] = useState(() => ({ raw: readRaw() }));
  const [state, setState] = useState(loadGameState);
  const dispatch = useCallback((action: GameAction) => {
    setState(current => gameReducer(current, action));
  }, []);
  return { baseline, state, setState, dispatch };
}

export function useLocalSave(
  game: ReturnType<typeof useLocalGame>,
  local: boolean,
  home: boolean,
  setEntry: Dispatch<SetStateAction<LocalEntry | null>>
) {
  const { state, setState, baseline } = game;
  const [id] = useState(() => createId("editor"));
  const [blocked, setBlocked] = useState<"editor" | "conflict" | "storage" | "unreadable" | null>(null);
  const homeLease = useRef(false);
  const [failed, setFailed] = useState(false);
  const [confirmation, setConfirmation] = useState<{ at: number } | null>(null);
  const saved = useRef<GameState | null>(null);
  const dirty = useRef<GameState | null>(null);
  const previous = useRef({ local, state });
  const active = local && !home;

  // Compare the exact bytes we loaded or wrote, including changes from older builds.
  // A failed write keeps its in-memory copy even when a different editor takes over.
  const check = useCallback((take = false, acquire = active, renew = false) => {
    let refreshed = false;
    try {
      const owner = editor();
      const raw = readRaw();
      if (raw === undefined) throw new Error("Storage unavailable");
      const changed = raw !== baseline.raw;
      if (changed) {
        const latest = loadSavedGameState();
        if (!latest && raw !== null) {
          setBlocked("unreadable");
          return false;
        }
        if (dirty.current && !take) {
          setBlocked("conflict");
          return false;
        }
        refreshed = true;
        baseline.raw = raw;
        const next = latest ?? loadGameState();
        saved.current = next;
        setState(next);
        setEntry(entry => entry && { ...entry, savedGame: latest });
        setConfirmation(null);
        dirty.current = null;
        setFailed(false);
      }
      if (owner && owner !== id && !take) {
        homeLease.current = false;
        setBlocked("editor");
        return false;
      }
      if (take || (acquire && (owner !== id || renew))) {
        localStorage.setItem(LOCAL_LOCK_KEY, JSON.stringify({ id, until: Date.now() + leaseMs }));
        if (editor() !== id) {
          setBlocked("editor");
          return false;
        }
        homeLease.current = !active;
      }
      setBlocked(null);
      // Refresh can acquire the lease, but the action still targets the previous game.
      return take || !changed;
    } catch {
      setBlocked("storage");
      return refreshed ? false : "unavailable";
    }
  }, [active, baseline, id, setEntry, setState]);

  useEffect(() => {
    // Mark accepted edits before any lease checks, including Start new from Home.
    if (local && previous.current.local && state !== previous.current.state && state !== saved.current) {
      dirty.current = state;
      setFailed(true);
    }
    if (local && !previous.current.local && dirty.current && dirty.current !== state) {
      // A room session may have installed its own snapshot while we were away.
      setState(dirty.current);
    }
    previous.current = { local, state };
    if (!local) {
      homeLease.current = false;
      setBlocked(null);
      setConfirmation(null);
      // Keep the old baseline so a changed save is detected on return.
      saved.current = null;
    }
  }, [local, state, setState]);

  const release = useCallback(() => {
    try {
      if (editor() === id) localStorage.removeItem(LOCAL_LOCK_KEY);
    } catch {
      // An inaccessible lease expires on its own.
    }
  }, [id]);

  useEffect(() => {
    if (local && home && !homeLease.current) release();
  }, [local, home, release]);

  useEffect(() => {
    if (!local) return;
    window.addEventListener("pagehide", release);
    return () => {
      window.removeEventListener("pagehide", release);
      release();
    };
  }, [local, release]);

  useEffect(() => {
    if (!local) return;
    function sync(event?: StorageEvent) {
      if (event?.key && event.key !== LOCAL_LOCK_KEY && event.key !== STORAGE_KEY) return;
      check(false, false);
    }
    const refresh = () => check(false, active || homeLease.current, true);
    refresh();
    window.addEventListener("storage", sync);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    const timer = window.setInterval(refresh, leaseMs / 3);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [active, check, local]);

  const retry = useCallback(() => {
    if (!local) return;
    if (check(false, true) !== true) return;
    if (!active && !dirty.current) {
      setFailed(false);
      return;
    }
    const result = saveLocalSnapshot(state, baseline.raw, () => editor() === id);
    if (result.status === "stale") {
      dirty.current = state;
      setFailed(true);
      check(false, false);
      return;
    }
    dirty.current = result.status === "failed" ? state : null;
    setFailed(!!dirty.current);
    if (result.status === "saved") {
      baseline.raw = result.raw;
      saved.current = state;
      setConfirmation({ at: Date.now() });
    }
  }, [active, baseline, check, id, local, state]);

  // A focus/entry check can load a newer snapshot in this same effect flush.
  // Never save the render that preceded that refresh.
  const renderedRaw = baseline.raw;
  useEffect(() => {
    if (!active || state === saved.current || renderedRaw !== baseline.raw) return;
    if (dirty.current && dirty.current !== state) return;
    retry();
  }, [active, baseline, renderedRaw, state, retry]);

  useEffect(() => {
    if (!failed) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [failed]);

  return {
    failed: local && (failed || blocked === "storage" || blocked === "unreadable"),
    blocked, lastSaved: confirmation?.at ?? null, readOnly: !!blocked, retry,
    saving: active && !failed && !blocked && saved.current !== state,
    canEdit: useCallback(() => check(false, true) === true, [check]),
    canDispatch: useCallback(() => {
      if (blocked) return false;
      // Keep the submitted edit in memory if storage fails mid-action.
      return check(false, true) !== false;
    }, [blocked, check]),
    takeOver: () => check(true)
  };
}
