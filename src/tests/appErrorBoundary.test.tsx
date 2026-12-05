import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppErrorBoundary } from "../components/AppErrorBoundary";
import * as backupModule from "../state/backup";
import { STORAGE_KEY } from "../state/persistence";
import { createDefaultGameState } from "../state/seedGame";

function BrokenScreen(): null {
  throw new Error("boom");
}

describe("AppErrorBoundary", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders a recovery card with reload and backup actions on uncaught render errors", async () => {
    const saved = createDefaultGameState();
    saved.settings.gameName = "Saved Friday Game";
    localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
    const onReload = vi.fn();
    const exportSpy = vi.spyOn(backupModule, "exportFullBackup").mockResolvedValueOnce(undefined);

    render(
      <AppErrorBoundary onReload={onReload}>
        <BrokenScreen />
      </AppErrorBoundary>
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Something went wrong displaying Poker Tracker. Your saved games on this device were not deleted."
    );

    fireEvent.click(screen.getByRole("button", { name: "Reload page" }));
    expect(onReload).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "Download backup" }));
    await waitFor(() =>
      expect(exportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          localGameId: saved.localGameId,
          settings: expect.objectContaining({ gameName: "Saved Friday Game" })
        })
      )
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Backup downloaded.");
  });

  it("handles backup failures without throwing", async () => {
    vi.spyOn(backupModule, "exportFullBackup").mockRejectedValueOnce(new Error("storage blocked"));

    render(
      <AppErrorBoundary onReload={() => undefined}>
        <BrokenScreen />
      </AppErrorBoundary>
    );

    fireEvent.click(screen.getByRole("button", { name: "Download backup" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Could not create a backup file on this device."
    );
  });
});
