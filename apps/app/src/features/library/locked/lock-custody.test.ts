// The adapters from each platform's custody to one shape: a dismissed sheet, a missing copy and a failed seal stay apart, a binary built before the module has none, and the desktop's
// commands are asked under the presence key whose check guards the copy.
import { describe, expect, it, vi } from "vitest";
import type { DeviceCommand } from "@/core/desktop/native-door";
import type { LockSigner } from "@/core/device/app-device";
import { custodyBeside, desktopLockCustody, type PhoneLockNative, phoneLockCustody } from "./lock-custody";
import { type LockAppDevice, nativeLockHost } from "./native-lock-host";

const SIGNS: () => LockSigner = () => ({ ok: true });
const refused = (code: string) => Object.assign(new Error(code), { code });

describe("the phone's custody", () => {
  it("has none in a binary built before the module, or one without every call", () => {
    expect(phoneLockCustody(null, "Face ID", SIGNS)).toBeUndefined();
    expect(phoneLockCustody({ lockAvailable: () => true }, "Face ID", SIGNS)).toBeUndefined();
  });

  it("passes the prompt to every keep and open, and separates a cancelled sheet, no copy and a failure", async () => {
    const prompts: string[] = [];
    let next: () => Promise<Uint8Array> = async () => new Uint8Array([1, 2, 3]);
    const custody = phoneLockCustody(
      {
        lockAvailable: () => true,
        lockKeep: async (_secret, prompt) => {
          prompts.push(`keep:${prompt}`);
        },
        lockOpen: async (prompt) => {
          prompts.push(`open:${prompt}`);
          return next();
        },
        lockForget: () => undefined,
      },
      "Face ID or your passcode",
      SIGNS,
    );
    expect(custody?.available()).toBe(true);
    expect(custody?.name()).toBe("Face ID or your passcode");
    expect(await custody?.keep(new Uint8Array(64), "Set up")).toBe(true);
    expect(await custody?.open("Open")).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) });
    next = async () => Promise.reject(refused("ERR_CANCELLED"));
    expect(await custody?.open("Open")).toEqual({ ok: false, reason: "cancelled" });
    next = async () => Promise.reject(refused("ERR_NO_KEY"));
    expect(await custody?.open("Open")).toEqual({ ok: false, reason: "none" });
    next = async () => Promise.reject(refused("ERR_KEY_FAILURE"));
    expect(await custody?.open("Open")).toEqual({ ok: false, reason: "failed" });
    expect(prompts).toEqual(["keep:Set up", "open:Open", "open:Open", "open:Open", "open:Open"]);
  });

  it("is unavailable, and keeps nothing, where the platform has a check but the device's keys can't sign for Locked", async () => {
    const lockKeep = vi.fn(async () => undefined);
    const lockOpen = async () => new Uint8Array();
    const custody = (locks: () => LockSigner, platform = true) =>
      phoneLockCustody({ lockAvailable: () => platform, lockKeep, lockOpen, lockForget: () => undefined }, "Face ID", locks);
    for (const why of ["no_hardware", "asks_nobody", "invalidated", "keys_moving"] as const) {
      const failing = custody(() => ({ ok: false, why }));
      expect(failing?.available()).toBe(false);
      expect(failing?.why?.()).toBe(why);
      expect(await failing?.keep(new Uint8Array(64), "Set up")).toBe(false);
    }
    expect(lockKeep).not.toHaveBeenCalled();
    // the platform with no check says so first; the same device with a check keeps
    expect(custody(() => ({ ok: false, why: "no_hardware" }), false)?.why?.()).toBe("no_lock");
    const fine = custody(SIGNS);
    expect(fine?.available()).toBe(true);
    expect(fine?.why?.()).toBeUndefined();
    expect(await fine?.keep(new Uint8Array(64), "Set up")).toBe(true);
    expect(lockKeep).toHaveBeenCalledTimes(1);
  });

  it("says a keep failed when the person cancelled the check set-up asks, and never throws from forget", async () => {
    const custody = phoneLockCustody(
      {
        lockAvailable: () => false,
        lockKeep: async () => Promise.reject(refused("ERR_CANCELLED")),
        lockOpen: async () => new Uint8Array(),
        lockForget: () => {
          throw new Error("nothing kept");
        },
      },
      "Face ID",
      SIGNS,
    );
    expect(custody?.available()).toBe(false);
    expect(await custody?.keep(new Uint8Array(64), "Set up")).toBe(false);
    await expect(custody?.forget()).resolves.toBeUndefined();
  });
});

describe("the desktop app's custody", () => {
  const presence = (alias: string | undefined, asks = true) => ({ alias: () => alias, asksPerson: () => asks });

  it("asks each command under the presence key's alias and prompt, and reads the copy back", async () => {
    const calls: { command: DeviceCommand | string; args: Record<string, unknown> }[] = [];
    const custody = desktopLockCustody(
      async (command, args) => {
        calls.push({ command, args });
        return command === "lock_open" ? { ok: true, bytes: [9, 8, 7] } : { ok: true };
      },
      presence("sylo.t.passcode"),
      "Touch ID",
    );
    expect(custody.available()).toBe(true);
    expect(await custody.keep(new Uint8Array([4, 5]), "Set up")).toBe(true);
    expect(await custody.open("Open")).toEqual({ ok: true, bytes: new Uint8Array([9, 8, 7]) });
    await custody.forget();
    expect(calls).toEqual([
      { command: "lock_keep", args: { alias: "sylo.t.passcode", prompt: "Set up", bytes: [4, 5] } },
      { command: "lock_open", args: { alias: "sylo.t.passcode", prompt: "Open" } },
      { command: "lock_forget", args: {} },
    ]);
  });

  it("has no check where the key asks nobody or there is no presence key, and gives no bytes for a refusal or an odd answer", async () => {
    expect(desktopLockCustody(async () => ({ ok: true }), presence("sylo.t.passcode", false), "x").available()).toBe(false);
    const none = desktopLockCustody(async () => ({ ok: true }), presence(undefined), "x");
    expect(none.available()).toBe(false);
    expect(await none.open("Open")).toEqual({ ok: false, reason: "none" });
    expect(await none.keep(new Uint8Array(1), "Set")).toBe(false);
    const answers: unknown[] = [{ ok: false, code: "ERR_CANCELLED" }, { ok: false, code: "ERR_NO_KEY" }, { ok: true, bytes: [1, 300] }, "text", { ok: true }];
    const reasons = ["cancelled", "none", "failed", "failed", "failed"];
    for (const [at, answer] of answers.entries()) {
      const custody = desktopLockCustody(async () => answer, presence("sylo.t.passcode"), "x");
      expect(await custody.open("Open")).toEqual({ ok: false, reason: reasons[at] });
    }
    const throwing = desktopLockCustody(async () => Promise.reject(new Error("no window")), presence("sylo.t.passcode"), "x");
    expect(await throwing.open("Open")).toEqual({ ok: false, reason: "failed" });
  });
});

describe("an open under a held check", () => {
  it("is carried by the hold where it can, never by a second call of the custody, and asks on its own where it cannot", async () => {
    const opens: string[] = [];
    const phone = phoneLockCustody(
      {
        lockAvailable: () => true,
        lockKeep: async () => undefined,
        lockOpen: async (prompt) => (opens.push(prompt), new Uint8Array([1])),
        lockForget: () => undefined,
      },
      "Face ID",
      SIGNS,
    );
    const held = { prompt: "Open", openLock: async () => ({ ok: true as const, bytes: new Uint8Array([7]) }), end: () => undefined };
    expect(await phone?.open("Open", held)).toEqual({ ok: true, bytes: new Uint8Array([7]) });
    expect(opens).toEqual([]);
    // Android's check has no hold to carry it: the copy asks as ever
    expect(await phone?.open("Open", { prompt: "Open", end: () => undefined })).toEqual({ ok: true, bytes: new Uint8Array([1]) });
    expect(opens).toEqual(["Open"]);
    const invoked: string[] = [];
    const desktop = desktopLockCustody(
      async (command) => (invoked.push(command), { ok: true, bytes: [2] }),
      { alias: () => "sylo.t.passcode", asksPerson: () => true },
      "Touch ID",
    );
    const seen: (string | undefined)[] = [];
    await desktop.open("Open", {
      prompt: "Open",
      openLock: async (alias) => (seen.push(alias), { ok: true, bytes: new Uint8Array([3]) }),
      end: () => undefined,
    });
    expect(seen).toEqual(["sylo.t.passcode"]);
    expect(invoked).toEqual([]);
  });
});

describe("a phone that holds another environment's state", () => {
  /** The phone's one native copy, as the other environment's build left it, and every call that reached it. */
  function slot() {
    const reached: string[] = [];
    const native: PhoneLockNative = {
      lockAvailable: () => true,
      lockKeep: async () => void reached.push("keep"),
      lockOpen: async () => (reached.push("open"), new Uint8Array(64)),
      lockForget: () => void reached.push("forget"),
    };
    return { native, reached };
  }
  const HELD = { lock: new Uint8Array(16), kid: new Uint8Array(16), ls: new Uint8Array(32) };
  /** A check whose hold could carry the copy, as an iPhone's does. */
  const check = { prompt: "Open", openLock: vi.fn(async () => ({ ok: true as const, bytes: new Uint8Array(64) })), end: () => undefined };
  const device = { account: () => new Uint8Array(32), lockCrypto: () => ({}), signLock: vi.fn(), lockCheck: () => check } as unknown as LockAppDevice;
  const hostOn = (native: PhoneLockNative, sharesPhone: boolean) =>
    nativeLockHost({
      device,
      ...custodyBeside({ platform: "phone" as const, custody: phoneLockCustody(native, "Face ID", SIGNS) }, sharesPhone),
      activationKey: () => undefined,
    });

  it("is given no custody: set-up keeps nothing, an open finds none, and a forget, asked for or the app's own, erases nothing", async () => {
    const { native, reached } = slot();
    const host = hostOn(native, true);
    expect(host.device.hasCheck()).toBe(false);
    // no reason of the phone's own, so the world's unasked forget of a copy it can't sign for never starts (real-world.ts)
    expect(host.device.checkWhy?.()).toBeUndefined();
    expect(await host.device.keep(HELD)).toBe(false);
    expect(await host.device.unseal("Open")).toEqual({ result: "none" });
    expect(await host.device.answering?.("Open").unseal("Open")).toEqual({ result: "none" });
    expect(check.openLock).not.toHaveBeenCalled();
    await host.device.forget();
    expect(reached).toEqual([]);
  });

  it("a phone whose state is this build's own keeps, opens and forgets its copy as before", async () => {
    const { native, reached } = slot();
    const host = hostOn(native, false);
    expect(host.device.hasCheck()).toBe(true);
    expect(await host.device.keep(HELD)).toBe(true);
    expect((await host.device.unseal("Open")).result).toBe("passed");
    await host.device.forget();
    expect(reached).toEqual(["keep", "open", "forget"]);
  });

  it("leaves the desktop's and a phone's own custody as they are", () => {
    const { native } = slot();
    const own = { platform: "phone" as const, custody: phoneLockCustody(native, "Face ID", SIGNS) };
    expect(custodyBeside(own, false)).toBe(own);
    expect(custodyBeside(own, true)).toEqual({ platform: "phone", custody: undefined });
  });
});
