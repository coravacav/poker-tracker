import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { SharedNotifications } from "../components/SharedNotifications";
import { backdropCloseProps, useDialogFocus } from "../components/useDialogFocus";

function Dialog({ label, onClose, children }: { label: string; onClose: () => void; children?: React.ReactNode }) {
  const ref = useDialogFocus<HTMLElement>(true, onClose);
  return (
    <section ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label={label}>
      <button type="button" onClick={onClose}>Close {label}</button>
      <input aria-label={`${label} field`} />
      {children}
    </section>
  );
}

function Page() {
  const [outer, setOuter] = useState(false);
  const [inner, setInner] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOuter(true)}>Open</button>
      <button type="button">Behind</button>
      {outer ? (
        <Dialog label="Outer" onClose={() => setOuter(false)}>
          <button type="button" onClick={() => setInner(true)}>Open inner</button>
          {inner ? <Dialog label="Inner" onClose={() => setInner(false)} /> : null}
        </Dialog>
      ) : null}
    </>
  );
}

const tab = (shiftKey = false) => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab", shiftKey });

describe("modal dialog keyboard focus", () => {
  it("moves focus in, keeps Tab inside, closes on Escape, and restores focus", () => {
    render(<Page />);
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole("dialog", { name: "Outer" });
    expect(document.activeElement).toBe(dialog);
    // Shift+Tab from the dialog wraps to its last control, Tab from there to its first.
    tab(true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open inner" }));
    tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close Outer" }));

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });

  it("lets only the innermost dialog handle Escape", () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const openInner = screen.getByRole("button", { name: "Open inner" });
    openInner.focus();
    fireEvent.click(openInner);
    expect(document.activeElement).toBe(screen.getByRole("dialog", { name: "Inner" }));

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Inner" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
    expect(document.activeElement).toBe(openInner);
  });

  it("includes a <details> summary in Tab wrapping", () => {
    function DrawerWithDetails() {
      const ref = useDialogFocus<HTMLElement>(true, () => undefined);
      return (
        <section ref={ref} tabIndex={-1} role="dialog" aria-label="Drawer">
          <button type="button">First</button>
          <details>
            <summary>More</summary>
          </details>
        </section>
      );
    }
    render(<DrawerWithDetails />);
    const summary = screen.getByText("More");
    screen.getByRole("button", { name: "First" }).focus();
    tab(true);
    expect(document.activeElement).toBe(summary);
    tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "First" }));
  });

  it("keeps the outer dialog handling keys after an inner one closes and reopens", () => {
    render(<Page />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const openInner = screen.getByRole("button", { name: "Open inner" });
    fireEvent.click(openInner);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.click(openInner);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Inner" })).not.toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes a backdrop only when the press and click both land on the backdrop itself", () => {
    function Modal() {
      const [open, setOpen] = useState(true);
      return open ? (
        <div data-testid="backdrop" {...backdropCloseProps(() => setOpen(false))}>
          <Dialog label="Modal" onClose={() => setOpen(false)} />
        </div>
      ) : null;
    }
    render(<Modal />);
    const backdrop = screen.getByTestId("backdrop");
    const field = screen.getByRole("textbox", { name: "Modal field" });

    // A click inside the dialog bubbles to the backdrop but does not close it.
    fireEvent.pointerDown(field);
    fireEvent.click(field);
    expect(screen.getByRole("dialog", { name: "Modal" })).toBeInTheDocument();
    // Nor does a drag that starts inside and ends on the backdrop.
    fireEvent.pointerDown(field);
    fireEvent.click(backdrop);
    expect(screen.getByRole("dialog", { name: "Modal" })).toBeInTheDocument();

    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("shared notifications panel", () => {
  const activity = {
    events: [],
    notifications: [
      { id: "n1", eventId: "e1", title: "Transfer", summary: "Alex gave Blair $5", playerIds: [], createdAt: 0, version: 1, read: false }
    ],
    unreadNotificationCount: 1
  };

  it("takes focus, closes on Escape, and returns focus to its button", () => {
    render(<SharedNotifications activity={activity} players={[]} onMarkRead={() => undefined} />);
    const button = screen.getByRole("button", { name: "1 unread shared notifications" });
    button.focus();
    fireEvent.click(button);
    const panel = screen.getByRole("dialog", { name: "Shared notifications" });
    expect(document.activeElement).toBe(panel);

    fireEvent.keyDown(panel, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(button);
  });

  it("closes on a press outside, but not on one inside", () => {
    render(
      <>
        <SharedNotifications activity={activity} players={[]} onMarkRead={() => undefined} />
        <p>Elsewhere</p>
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: "1 unread shared notifications" }));
    fireEvent.pointerDown(screen.getByText("Alex gave Blair $5"));
    expect(screen.getByRole("dialog", { name: "Shared notifications" })).toBeInTheDocument();

    fireEvent.pointerDown(screen.getByText("Elsewhere"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
