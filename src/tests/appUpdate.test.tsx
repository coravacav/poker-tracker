import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryScript, UPDATE_IDLE_MS, useAppUpdate } from "../pwa/appUpdate";

const page = (hash: string) => `<script type="module" crossorigin src="/assets/index-${hash}.js"></script>`;

describe("keeping open pages on the current build", () => {
  let deployed = "OLD";

  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    deployed = "OLD";
    const script = document.createElement("script");
    script.type = "text/plain";
    script.setAttribute("src", "/assets/index-OLD.js");
    document.head.append(script);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page(deployed))));
  });

  afterEach(() => {
    for (const script of document.head.querySelectorAll("script")) script.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const returnToPage = () =>
    act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });

  it("reads the entry script from a built page and nothing from a development one", () => {
    expect(entryScript(page("a-B_9"))).toBe("/assets/index-a-B_9.js");
    expect(entryScript('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
  });

  it("stays put while the deployed build is the running one", async () => {
    const reload = vi.fn();
    const { result } = renderHook(() => useAppUpdate(true, reload));
    await act(() => vi.advanceTimersByTimeAsync(UPDATE_IDLE_MS * 3));
    expect(result.current).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("offers a new build while in use, then reloads once left alone", async () => {
    const reload = vi.fn();
    const { result } = renderHook(() => useAppUpdate(true, reload));
    fireEvent.pointerDown(window);
    deployed = "NEW";
    await returnToPage();
    expect(result.current).toBe(true);
    expect(reload).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(UPDATE_IDLE_MS * 3));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("never reloads while something would be interrupted", async () => {
    const reload = vi.fn();
    renderHook(() => useAppUpdate(false, reload));
    deployed = "NEW";
    await act(() => vi.advanceTimersByTimeAsync(UPDATE_IDLE_MS * 3));
    expect(reload).not.toHaveBeenCalled();
  });
});
