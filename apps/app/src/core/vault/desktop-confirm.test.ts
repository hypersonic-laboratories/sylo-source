// The desktop window's confirm step: it waits for the vault to link, asks the vault's check, and says `unable` where there is none.
import { afterEach, describe, expect, it, vi } from "vitest";

import { type ConfirmLink, type DeviceConfirm, desktopCanConfirm, desktopConfirm, deviceConfirmOf, linkedConfirm } from "./desktop-confirm.ts";

function link(initial: DeviceConfirm | null = null) {
  let current = initial;
  const listeners = new Set<() => void>();
  const store: ConfirmLink = {
    current: () => current,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    store,
    listeners,
    set: (next: DeviceConfirm | null) => {
      current = next;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

function check(answer: "ok" | "failed" | "cancelled" | "unable", can = true) {
  const asked: string[] = [];
  const confirm: DeviceConfirm = {
    available: async () => can,
    confirm: async (reason) => {
      asked.push(reason);
      return answer;
    },
  };
  return { confirm, asked };
}

afterEach(() => vi.useRealTimers());

describe("the desktop window's confirm step", () => {
  it("asks the vault's check with the reason and returns what the person did", async () => {
    for (const answer of ["ok", "failed", "cancelled"] as const) {
      const { confirm, asked } = check(answer);
      expect(await desktopConfirm(link(confirm).store, "Save your example.com login")).toBe(answer);
      expect(asked).toEqual(["Save your example.com login"]);
    }
  });

  it("is unable, and asks nothing, where the device's keys give no check", async () => {
    const { confirm, asked } = check("ok", false);
    const linked = link(confirm);
    expect(await desktopCanConfirm(linked.store)).toBe(false);
    expect(await desktopConfirm(linked.store, "Save your example.com login")).toBe("unable");
    expect(asked).toEqual([]);
  });

  it("waits for a vault that links a moment late, and lets go of the store once it has", async () => {
    vi.useFakeTimers();
    const linked = link();
    const { confirm } = check("ok");
    const waiting = desktopConfirm(linked.store, "Save your example.com login");
    await vi.advanceTimersByTimeAsync(2000);
    expect(linked.listeners.size).toBe(1);
    linked.set(confirm);
    expect(await waiting).toBe("ok");
    expect(linked.listeners.size).toBe(0);
  });

  it("is unable once the wait is over with no vault, and leaves nothing listening", async () => {
    vi.useFakeTimers();
    const linked = link();
    const waiting = desktopConfirm(linked.store, "Save your example.com login", 500);
    await vi.advanceTimersByTimeAsync(600);
    expect(await waiting).toBe("unable");
    const other = linkedConfirm(link().store, 0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await other).toBeNull();
    expect(linked.listeners.size).toBe(0);
  });

  it("calls a check that ran and failed a failure to try again, never unable, which would leave the request to other devices", async () => {
    const answers = [{ ok: true }, { ok: false, code: "cancelled" }, { ok: false, code: "no_check" }, { ok: false, code: "passcode" }] as const;
    const asked = [...answers];
    const confirm = deviceConfirmOf({ canConfirm: async () => true, confirm: async () => asked.shift() ?? { ok: false, code: "no_check" } });
    expect(await desktopConfirm(link(confirm).store, "Save")).toBe("ok");
    expect(await desktopConfirm(link(confirm).store, "Save")).toBe("cancelled");
    expect(await desktopConfirm(link(confirm).store, "Save")).toBe("failed");
    expect(await desktopConfirm(link(confirm).store, "Save")).toBe("failed");
  });
});
