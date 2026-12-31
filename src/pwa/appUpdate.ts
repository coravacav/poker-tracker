import { useEffect, useRef, useState } from "react";

/** Short id of the build this page is running, to compare devices by eye. */
export const APP_BUILD = (import.meta.env.VITE_APP_BUILD ?? "dev").slice(0, 7);

const CHECK_INTERVAL_MS = 5 * 60_000;
/** Untouched this long, the page reloads into a new build by itself; sooner, it asks. */
export const UPDATE_IDLE_MS = 5 * 60_000;
const IDLE_CHECK_MS = 30_000;
const RELOADED_FOR_KEY = "poker-tracker:v1:reloaded-for-build";

const ENTRY_SCRIPT = /\/assets\/index-[A-Za-z0-9_-]+\.js/;

/** The hashed entry script an index.html loads, which changes with every build. */
export function entryScript(html: string): string | null {
  return html.match(ENTRY_SCRIPT)?.[0] ?? null;
}

function runningEntryScript(): string | null {
  for (const script of document.querySelectorAll<HTMLScriptElement>("script[src]")) {
    const entry = entryScript(script.src);
    if (entry) return entry;
  }
  return null;
}

/** The entry script the site serves now, or null when it can't be reached. */
async function deployedEntryScript(): Promise<string | null> {
  try {
    // The query keeps the service worker from answering with its precached index.html.
    const response = await fetch(`/?build-check=${Date.now()}`, { cache: "no-store" });
    return response.ok ? entryScript(await response.text()) : null;
  } catch {
    return null;
  }
}

/** Reloads at most once per new build, so a half-finished rollout can't loop. */
function claimAutoReload(entry: string): boolean {
  try {
    if (sessionStorage.getItem(RELOADED_FOR_KEY) === entry) return false;
    sessionStorage.setItem(RELOADED_FOR_KEY, entry);
    return true;
  } catch {
    return false;
  }
}

/**
 * Keeps long-open pages on the current build. A page left untouched reloads by itself;
 * one in use gets `true` back, to offer the update. `canReload` is false while a reload
 * would interrupt something (joining, ending, an unsaved game). Does nothing in development.
 */
export function useAppUpdate(canReload: boolean, reload: () => void = () => window.location.reload()): boolean {
  const [available, setAvailable] = useState<string | null>(null);
  const canReloadRef = useRef(canReload);
  const reloadRef = useRef(reload);
  canReloadRef.current = canReload;
  reloadRef.current = reload;
  const lastTouchRef = useRef(Date.now());

  useEffect(() => {
    const running = runningEntryScript();
    if (!running) return;
    let stopped = false;
    const check = async () => {
      if (document.visibilityState === "hidden") return;
      const deployed = await deployedEntryScript();
      if (!stopped && deployed) setAvailable(deployed === running ? null : deployed);
    };
    const onVisible = () => void check();
    const onTouch = () => {
      lastTouchRef.current = Date.now();
    };
    const interval = window.setInterval(onVisible, CHECK_INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", onVisible);
    window.addEventListener("pointerdown", onTouch, true);
    window.addEventListener("keydown", onTouch, true);
    return () => {
      stopped = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", onVisible);
      window.removeEventListener("pointerdown", onTouch, true);
      window.removeEventListener("keydown", onTouch, true);
    };
  }, []);

  useEffect(() => {
    if (!available) return;
    const reloadWhenIdle = () => {
      if (document.visibilityState === "hidden" || !canReloadRef.current) return;
      if (Date.now() - lastTouchRef.current < UPDATE_IDLE_MS || !claimAutoReload(available)) return;
      reloadRef.current();
    };
    reloadWhenIdle();
    const interval = window.setInterval(reloadWhenIdle, IDLE_CHECK_MS);
    return () => window.clearInterval(interval);
  }, [available]);

  return available !== null;
}
