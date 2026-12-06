import { act, render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostControllerLockName, useHostControllerLock } from "../session/hostControllerLock";

type FakeLockRequestOptions = {
  mode?: "exclusive" | "shared";
  ifAvailable?: boolean;
  signal?: AbortSignal;
};

type FakeLockEntry = {
  release: () => void;
};

function createFakeLockManager() {
  const held = new Map<string, FakeLockEntry>();
  const waiters = new Map<string, Array<() => void>>();

  function acquire(name: string): Promise<FakeLockEntry> {
    if (!held.has(name)) {
      const entry: FakeLockEntry = {
        release: () => {
          if (held.get(name) === entry) {
            held.delete(name);
            const next = waiters.get(name)?.shift();
            next?.();
          }
        }
      };
      held.set(name, entry);
      return Promise.resolve(entry);
    }
    return new Promise((resolve) => {
      const queue = waiters.get(name) ?? [];
      queue.push(() => {
        void acquire(name).then(resolve);
      });
      waiters.set(name, queue);
    });
  }

  const request = vi.fn(
    async (
      name: string,
      optionsOrCallback: FakeLockRequestOptions | ((lock: Lock | null) => unknown),
      maybeCallback?: (lock: Lock | null) => unknown
    ) => {
      const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
      const callback = typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback!;

      if (options.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      if (options.ifAvailable) {
        if (held.has(name)) {
          return await callback(null);
        }
        const entry = await acquire(name);
        try {
          return await callback({ name, mode: options.mode ?? "exclusive" } as Lock);
        } finally {
          entry.release();
        }
      }

      const entry = await acquire(name);
      if (options.signal?.aborted) {
        entry.release();
        throw new DOMException("Aborted", "AbortError");
      }
      try {
        return await callback({ name, mode: options.mode ?? "exclusive" } as Lock);
      } finally {
        entry.release();
      }
    }
  );

  return {
    held,
    request,
    holdExternal(name: string) {
      let done!: () => void;
      const ready = new Promise<void>((resolveReady) => {
        void request(name, { mode: "exclusive" }, () => {
          resolveReady();
          return new Promise<void>((resolveDone) => {
            done = resolveDone;
          });
        });
      });
      return { ready, release: () => done() };
    }
  };
}

function Harness(props: Parameters<typeof useHostControllerLock>[0]) {
  useHostControllerLock(props);
  return null;
}

describe("useHostControllerLock", () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");

  function installLocks(locks: ReturnType<typeof createFakeLockManager> | undefined) {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: locks ? { request: locks.request } : undefined
    });
  }

  afterEach(() => {
    if (originalLocks) {
      Object.defineProperty(navigator, "locks", originalLocks);
    } else {
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("auto-reclaims an orphaned host session when no other live tab holds the lock (even in StrictMode)", async () => {
    const locks = createFakeLockManager();
    installLocks(locks);
    const onAutoClaim = vi.fn(async () => undefined);

    render(
      <StrictMode>
        <Harness
          roomKey="room_1:hostdev_phone"
          ready={true}
          controllerStatus="duplicate"
          onAutoClaim={onAutoClaim}
        />
      </StrictMode>
    );

    await waitFor(() => expect(onAutoClaim).toHaveBeenCalledTimes(1));
  });

  it("does not steal control when another live tab holds the Web Lock", async () => {
    const locks = createFakeLockManager();
    installLocks(locks);
    const lockName = hostControllerLockName("room_1:hostdev_phone");
    const otherTab = locks.holdExternal(lockName);
    await otherTab.ready;

    const onAutoClaim = vi.fn(async () => undefined);
    render(
      <Harness
        roomKey="room_1:hostdev_phone"
        ready={true}
        controllerStatus="duplicate"
        onAutoClaim={onAutoClaim}
      />
    );

    await waitFor(() =>
      expect(locks.request).toHaveBeenCalledWith(
        lockName,
        expect.objectContaining({ ifAvailable: true }),
        expect.any(Function)
      )
    );
    expect(onAutoClaim).not.toHaveBeenCalled();

    otherTab.release();
  });

  it("holds the lock while active, releases it on displacement, and does not auto-claim back", async () => {
    const locks = createFakeLockManager();
    installLocks(locks);
    const lockName = hostControllerLockName("room_1:primary");
    const onAutoClaim = vi.fn(async () => undefined);

    const { rerender, unmount } = render(
      <Harness
        roomKey="room_1:primary"
        ready={true}
        controllerStatus="active"
        onAutoClaim={onAutoClaim}
      />
    );

    await waitFor(() => expect(locks.held.has(lockName)).toBe(true));

    // Another tab explicitly took control; this tab becomes duplicate, releases its lock,
    // and must NOT auto-claim back.
    rerender(
      <Harness
        roomKey="room_1:primary"
        ready={true}
        controllerStatus="duplicate"
        onAutoClaim={onAutoClaim}
      />
    );

    await waitFor(() => expect(locks.held.has(lockName)).toBe(false));
    await act(async () => {
      await Promise.resolve();
    });
    expect(onAutoClaim).not.toHaveBeenCalled();

    unmount();
  });
});
