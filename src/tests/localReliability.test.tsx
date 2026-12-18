import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gameStatus } from "../components/GameStatus";
import { App } from "../App";
import { useGameSession } from "../session/useGameSession";
import { LOCAL_LOCK_KEY, useLocalGame, useLocalSave } from "../session/useLocalGame";
import * as backup from "../state/backup";
import { loadSavedGameState, saveGameState, saveLocalSnapshot, STORAGE_KEY } from "../state/persistence";
import { createDefaultGameState } from "../state/seedGame";

function failWrites() {
  const write = localStorage.setItem;
  return vi.spyOn(localStorage, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (key === STORAGE_KEY) throw new DOMException("Full", "QuotaExceededError");
    write.call(this, key, value);
  });
}

function openGame() {
  const hook = renderHook(() => useGameSession());
  act(() => hook.result.current.continueLocalGame());
  return hook;
}

function notify() {
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key: STORAGE_KEY })); });
}

describe("local game reliability", () => {
  beforeEach(() => {
    localStorage.clear();
    saveGameState(createDefaultGameState());
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it("checks the owner and exact previous snapshot immediately before committing", () => {
    const raw = localStorage.getItem(STORAGE_KEY);
    const next = createDefaultGameState();
    expect(saveLocalSnapshot(next, raw, () => false).status).toBe("stale");
    expect(saveLocalSnapshot(next, null, () => true).status).toBe("stale");
    expect(localStorage.getItem(STORAGE_KEY)).toBe(raw);
  });

  it("prioritizes recovery and disconnection over pending and live status", () => {
    const { result } = openGame();
    const save = result.current.localSave;
    const host = {
      mode: "hosting" as const, room: null, recovery: null, connected: true,
      roomReady: true, pending: false, error: null
    };
    expect(gameStatus({ mode: "local", notice: null }, { ...save, saving: true }, false)).toBe("Saving…");
    expect(gameStatus(host, save, false)).toBe("Live");
    expect(gameStatus({ ...host, pending: true }, save, false)).toBe("Submitting…");
    expect(gameStatus({ ...host, pending: true, connected: false }, save, false)).toBe("Disconnected");
    expect(gameStatus({ ...host, mode: "recovery_required", connected: false }, save, false)).toBe("Recovery needed");
  });

  it("offers a current backup, guards unload and clears the alert after retry", async () => {
    const write = failWrites();
    const download = vi.spyOn(backup, "downloadJson").mockImplementation(() => {});
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /^Continue / }));
    expect(await screen.findByText(/Autosave failed/)).toBeVisible();
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByText("Download backup"));
    expect(download).toHaveBeenCalledWith("poker-game-backup.json", expect.objectContaining({
      localGameId: loadSavedGameState()?.localGameId
    }));
    write.mockRestore();
    fireEvent.click(screen.getByText("Retry save"));
    expect(screen.queryByText(/Autosave failed/)).toBeNull();
    expect(screen.getByText(/Local · Saved/)).toBeVisible();
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  });

  it("retains the last successful save and retries the newest unsaved game", () => {
    const { result } = openGame();
    const previous = result.current.localSave.lastSaved;
    const write = failWrites();
    act(() => result.current.dispatch({ type: "set_game_name", name: "Unsaved" }));
    expect(result.current.localSave).toMatchObject({ failed: true, lastSaved: previous });
    expect(loadSavedGameState()?.settings.gameName).not.toBe("Unsaved");
    write.mockRestore();
    act(() => result.current.localSave.retry());
    expect(loadSavedGameState()?.settings.gameName).toBe("Unsaved");
  });

  it("requires takeover, syncs readers and rejects stale edits even before the storage event", () => {
    const first = openGame();
    const second = openGame();
    expect(second.result.current.forcedReadOnly).toBe(true);
    act(() => first.result.current.dispatch({ type: "set_game_name", name: "First" }));
    notify();
    expect(second.result.current.state.settings.gameName).toBe("First");
    act(() => second.result.current.localSave.takeOver());
    expect(second.result.current.forcedReadOnly).toBe(false);
    act(() => second.result.current.dispatch({ type: "set_game_name", name: "Second" }));
    act(() => first.result.current.dispatch({ type: "set_game_name", name: "Stale" }));
    expect(first.result.current.forcedReadOnly).toBe(true);
    expect(first.result.current.state.settings.gameName).toBe("Second");
    expect(loadSavedGameState()?.settings.gameName).toBe("Second");
    first.unmount();
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).not.toBeNull();
    second.unmount();
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).toBeNull();
  });

  it("does not overwrite a newer save from an older client without a lease", () => {
    const { result } = openGame();
    const newer = createDefaultGameState();
    saveGameState(newer);
    act(() => result.current.dispatch({ type: "reset_game" }));
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).not.toBeNull();
    expect(result.current.state.localGameId).toBe(newer.localGameId);
    expect(loadSavedGameState()?.localGameId).toBe(newer.localGameId);
  });

  it("reloads changes made while Home was open before trying to autosave", () => {
    const { result } = renderHook(() => useGameSession());
    const newer = createDefaultGameState();
    saveGameState(newer);
    act(() => result.current.continueLocalGame());
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).not.toBeNull();
    expect(result.current.state.localGameId).toBe(newer.localGameId);
    expect(loadSavedGameState()?.localGameId).toBe(newer.localGameId);
  });

  it("recovers a crashed editor's expired lease and rechecks ownership on pageshow", () => {
    localStorage.setItem(LOCAL_LOCK_KEY, JSON.stringify({ id: "gone", until: Date.now() - 1 }));
    const { result } = openGame();
    expect(result.current.forcedReadOnly).toBe(false);
    act(() => { window.dispatchEvent(new Event("pagehide")); });
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).toBeNull();
    localStorage.setItem(LOCAL_LOCK_KEY, JSON.stringify({ id: "other", until: Date.now() + 60_000 }));
    act(() => { window.dispatchEvent(new Event("pageshow")); });
    expect(result.current.forcedReadOnly).toBe(true);
  });

  it("protects a failed save from a competing update until explicit takeover", () => {
    const { result } = openGame();
    const write = failWrites();
    act(() => result.current.dispatch({ type: "set_game_name", name: "Keep this" }));
    write.mockRestore();
    const other = createDefaultGameState();
    saveGameState(other);
    notify();
    expect(result.current.state.settings.gameName).toBe("Keep this");
    expect(result.current.forcedReadOnly).toBe(true);
    act(() => result.current.localSave.retry());
    expect(loadSavedGameState()?.localGameId).toBe(other.localGameId);
    act(() => result.current.localSave.takeOver());
    expect(result.current.localSave.failed).toBe(false);
    expect(result.current.state.localGameId).toBe(other.localGameId);
  });

  it("pauses editing on lease quota failure and offers retry and backup", () => {
    const write = localStorage.setItem;
    const spy = vi.spyOn(localStorage, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === LOCAL_LOCK_KEY) throw new DOMException("Full", "QuotaExceededError");
      write.call(this, key, value);
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /^Continue / }));
    expect(screen.getByText(/Cannot verify local storage/)).toBeVisible();
    expect(screen.getByText("Download backup")).toBeVisible();
    expect(screen.queryByText("Take control here")).toBeNull();
    spy.mockRestore();
    fireEvent.click(screen.getByText("Retry save"));
    expect(screen.getByText(/Local · Saved/)).toBeVisible();
  });

  it.each([STORAGE_KEY, LOCAL_LOCK_KEY])("protects an edit when reading %s fails", key => {
    const { result } = openGame();
    const read = localStorage.getItem;
    const spy = vi.spyOn(localStorage, "getItem").mockImplementation(function (this: Storage, name) {
      if (key === name) throw new Error("Storage inaccessible");
      return read.call(this, name);
    });
    act(() => result.current.dispatch({ type: "set_game_name", name: "Protected" }));
    expect(result.current.localSave).toMatchObject({ blocked: "storage", failed: true });
    expect(result.current.forcedReadOnly).toBe(true);
    spy.mockRestore();
    saveGameState(createDefaultGameState());
    notify();
    expect(result.current.localSave.blocked).toBe("conflict");
    expect(result.current.state.settings.gameName).toBe("Protected");
  });

  it("keeps an unreadable cross-tab save intact and offers recovery without takeover", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: /^Continue / }));
    const raw = localStorage.getItem(STORAGE_KEY)!;
    localStorage.setItem(STORAGE_KEY, "{");
    notify();
    expect(screen.getByText(/updated local game is unreadable/)).toBeVisible();
    expect(screen.getByText("Download backup")).toBeVisible();
    expect(screen.queryByText("Take control here")).toBeNull();
    fireEvent.click(screen.getByText("Retry save"));
    expect(localStorage.getItem(STORAGE_KEY)).toBe("{");
    localStorage.setItem(STORAGE_KEY, raw);
    fireEvent.click(screen.getByText("Retry save"));
    expect(screen.queryByText(/updated local game is unreadable/)).toBeNull();
  });

  it("disables Start new under a lock and renews a Home takeover through Continue", () => {
    vi.useFakeTimers();
    localStorage.setItem(LOCAL_LOCK_KEY, JSON.stringify({ id: "other", until: Date.now() + 60000 }));
    render(<App />);
    const start = screen.getByRole("button", { name: "Start new game" });
    expect(start).toBeDisabled();
    fireEvent.click(screen.getByText("Take control here"));
    expect(start).toBeEnabled();
    const lease = () => JSON.parse(localStorage.getItem(LOCAL_LOCK_KEY)!);
    const owner = lease().id;
    act(() => vi.advanceTimersByTime(65000));
    expect(lease().until).toBeGreaterThan(Date.now());
    fireEvent.click(screen.getByRole("button", { name: /^Continue / }));
    expect(lease().id).toBe(owner);
    expect(screen.queryByText("Take control here")).toBeNull();
  });

  it("releases a regular editing lease when returning Home", () => {
    const { result } = openGame();
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).not.toBeNull();
    act(() => result.current.openHome());
    expect(localStorage.getItem(LOCAL_LOCK_KEY)).toBeNull();
  });

  it("ignores a nonnumeric lease expiration", () => {
    localStorage.setItem(LOCAL_LOCK_KEY, JSON.stringify({ id: "other", until: String(Date.now() + 60000) }));
    expect(openGame().result.current.forcedReadOnly).toBe(false);
  });

  it("retains dirty data and its baseline across nonlocal sessions without stale notices", () => {
    const setEntry = vi.fn();
    const { result, rerender } = renderHook((local: boolean) => {
      const game = useLocalGame();
      return { game, save: useLocalSave(game, local, false, setEntry) };
    }, { initialProps: true });
    const write = failWrites();
    act(() => result.current.game.dispatch({ type: "set_game_name", name: "Keep me" }));
    write.mockRestore();
    const newer = createDefaultGameState();
    saveGameState(newer);
    rerender(false);
    act(() => result.current.game.setState(newer));
    expect(result.current.save).toMatchObject({ failed: false, readOnly: false, lastSaved: null });
    expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
    rerender(true);
    expect(result.current.save.blocked).toBe("conflict");
    expect(result.current.game.state.settings.gameName).toBe("Keep me");
    expect(loadSavedGameState()?.localGameId).toBe(newer.localGameId);
  });
});
