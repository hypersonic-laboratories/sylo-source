// The Codes tab's one check: asked once on entering, and every way out (leaving, the app in the background, the cap, Lock) locks the Vault too.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));

import { CODES_UNLOCK_MS as CORE_CAP } from "@/core/vault/vault-core";
import { CODES_UNLOCK_MS, type CodesLock, CodesUnlock, type CodesUnlocked } from "./codes-unlock";

const NOW = 1_000_000;
const CAP = 300_000;

function rig(answers: CodesUnlocked[] = [], askOnEnter = true) {
  const clock = { now: NOW };
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const asked: string[] = [];
  let locks = 0;
  const pending: ((answer: CodesUnlocked) => void)[] = [];
  const lock: CodesLock = {
    unlockCodes: (reason) => {
      asked.push(reason);
      const answer = answers.shift();
      return answer === undefined ? new Promise((resolve) => pending.push(resolve)) : Promise.resolve(answer);
    },
    lockCodes: () => {
      locks += 1;
    },
  };
  const unlock = new CodesUnlock(lock, {
    reason: "Show your authenticator codes",
    now: () => clock.now,
    later: (run, ms) => {
      const timer = { at: clock.now + ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    changed: () => undefined,
    askOnEnter,
  });
  const advance = (ms: number) => {
    clock.now += ms;
    for (const timer of timers) {
      if (timer.live && timer.at <= clock.now) {
        timer.live = false;
        timer.run();
      }
    }
  };
  return { unlock, asked, locks: () => locks, pending, advance };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const OPEN: CodesUnlocked = { ok: true, until: NOW + CAP };

describe("the Codes tab's unlock", () => {
  it("holds the Vault's own cap", () => {
    expect(CODES_UNLOCK_MS).toBe(CORE_CAP);
  });

  it("asks once on entering the tab, and opens", async () => {
    const { unlock, asked } = rig([OPEN]);
    unlock.enter();
    expect(unlock.phase).toBe("checking");
    await settle();
    expect(unlock.phase).toBe("open");
    unlock.enter();
    expect(asked).toEqual(["Show your authenticator codes"]);
  });

  it("locks, the Vault too, when the tab is left", async () => {
    const { unlock, locks } = rig([OPEN]);
    unlock.enter();
    await settle();
    unlock.leave();
    expect(unlock.phase).toBe("locked");
    expect(locks()).toBe(1);
  });

  it.each(["background", "inactive"])("locks, the Vault too, when the app goes %s, and asks again on coming back", async (state) => {
    const { unlock, locks, asked } = rig([OPEN, OPEN]);
    unlock.enter();
    await settle();
    unlock.appState(state);
    expect(unlock.phase).toBe("locked");
    expect(locks()).toBe(1);
    unlock.appState("active");
    await settle();
    expect(asked).toHaveLength(2);
    expect(unlock.phase).toBe("open");
  });

  it("locks at the Vault's end time", async () => {
    const { unlock, locks, advance } = rig([OPEN]);
    unlock.enter();
    await settle();
    advance(CAP - 1);
    expect(unlock.phase).toBe("open");
    advance(1);
    expect(unlock.phase).toBe("locked");
    expect(locks()).toBe(1);
  });

  it("locks on the person's Lock, and opens again only through Unlock", async () => {
    const { unlock, locks, asked } = rig([OPEN, OPEN]);
    unlock.enter();
    await settle();
    unlock.lock();
    expect(unlock.phase).toBe("locked");
    expect(locks()).toBe(1);
    unlock.appState("active");
    expect(asked).toHaveLength(1);
    await unlock.unlock();
    expect(unlock.phase).toBe("open");
  });

  it("does not lock while its own check's sheet has the app out of the foreground", async () => {
    const { unlock, pending, locks } = rig();
    unlock.enter();
    unlock.appState("inactive");
    unlock.appState("background");
    expect(unlock.phase).toBe("checking");
    pending[0]?.(OPEN);
    await settle();
    // the sheet closing brings the app back, and the codes with it
    unlock.appState("active");
    expect(unlock.phase).toBe("open");
    expect(locks()).toBe(0);
  });

  it("shows nothing when the check passes while the app is away, and opens once it is back", async () => {
    const { unlock, pending } = rig();
    unlock.enter();
    unlock.appState("background");
    pending[0]?.(OPEN);
    await settle();
    expect(unlock.phase).toBe("checking");
    unlock.appState("active");
    expect(unlock.phase).toBe("open");
  });

  it("holds the codes no longer than the cap even when the end time it is given is later", async () => {
    const { unlock, advance } = rig([{ ok: true, until: NOW + 10 * CAP }]);
    unlock.enter();
    await settle();
    advance(CAP);
    expect(unlock.phase).toBe("locked");
  });

  it("opens nothing when the check comes back after the tab was left", async () => {
    const { unlock, pending, locks } = rig();
    unlock.enter();
    unlock.leave();
    pending[0]?.(OPEN);
    await settle();
    expect(unlock.phase).toBe("locked");
    expect(locks()).toBeGreaterThanOrEqual(1);
  });

  it("stays locked after a dismissed check, and asks again only when Unlock is pressed", async () => {
    const { unlock, asked } = rig([{ ok: false, reason: "cancelled" }, OPEN]);
    unlock.enter();
    await settle();
    expect(unlock.phase).toBe("locked");
    expect(unlock.refused).toBe("cancelled");
    unlock.appState("active");
    expect(asked).toHaveLength(1);
    await unlock.unlock();
    expect(unlock.phase).toBe("open");
  });

  it("on a login's own page, asks only when Unlock is pressed, coming back included", async () => {
    const { unlock, asked } = rig([OPEN, OPEN], false);
    unlock.enter();
    expect(asked).toEqual([]);
    await unlock.unlock();
    expect(unlock.phase).toBe("open");
    unlock.appState("background");
    unlock.appState("active");
    expect(asked).toHaveLength(1);
    expect(unlock.phase).toBe("locked");
  });

  it("does nothing on Unlock when the tab is not in front", async () => {
    const { unlock, asked } = rig([OPEN]);
    await unlock.unlock();
    expect(asked).toEqual([]);
    expect(unlock.phase).toBe("locked");
  });
});

describe("the Logins page's Codes tab", () => {
  it("is in front only while the Codes tab is chosen and its page focused, and its rows show codes only while it is open", async () => {
    // the app's tests have no Node types: the one call this makes, typed here
    const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
    const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
    const page = fs.readFileSync(new URL("./VaultScreen.tsx", import.meta.url), "utf8");
    expect(page).toMatch(/useCodesUnlock\(CODES_LOCK, tab === "codes" && focused && codes\.length > 0,/u);
    expect(page).toMatch(/const focused = useIsFocused\(\);/u);
    expect(page).toMatch(/<CodeRow key=\{code\.id\} code=\{code\} open=\{codesOpen\}/u);
    expect(page).toMatch(/const codesOpen = unlock\.phase === "open";/u);
  });
});
