// A platform keyholder's background signature: the core prepares and finishes, and the phone's key signs between them, off the JavaScript thread
// wherever the binary can.
import type { BundleChain, DevDevice, PlatformDevice, ProvenActivation } from "@sylo/crypto";
import { describe, expect, it } from "vitest";
import type { PlatformKeys } from "./key-store.ts";
import { devKeyholder, keyAlias, platformKeyholder } from "./keyholder.ts";

const MESSAGE = new Uint8Array([1, 2, 3]);
const BODY = new Uint8Array([4, 5]);
const SIGNATURE = new Uint8Array([9, 9]);

function fakeCore() {
  const calls: string[] = [];
  const device = {
    info: () => ({ id: new Uint8Array(16), identity: new Uint8Array(65), keys: [{ role: "background" }] }),
    prepare: (_type: string, _members: unknown, role: string) => {
      calls.push(`prepare:${role}`);
      return { ok: true, message: MESSAGE, body: BODY };
    },
    finish: (input: { readonly role: string; readonly signature: Uint8Array }) => {
      calls.push(`finish:${input.role}`);
      return { ok: true, signed: input.signature };
    },
  } as unknown as PlatformDevice;
  return { device, calls };
}

function fakeModule(has: { readonly async: boolean }, log: string[]) {
  const aliases: string[] = [];
  const keys = {
    signNow: (alias: string, message: Uint8Array) => {
      log.push("signNow");
      // A binary that can sign off the thread has no business signing on it: the guard that fails when a caller goes back to the synchronous call.
      if (has.async) {
        throw new Error("a synchronous background signature on the JavaScript thread");
      }
      aliases.push(alias);
      expect(message).toEqual(MESSAGE);
      return SIGNATURE;
    },
    ...(has.async
      ? {
          signBackground: async (alias: string, message: Uint8Array) => {
            log.push("signBackground");
            aliases.push(alias);
            expect(message).toEqual(MESSAGE);
            return SIGNATURE;
          },
        }
      : {}),
    biometrics: () => "unavailable",
  } as unknown as PlatformKeys;
  return { keys, aliases };
}

describe("a platform keyholder's background signature", () => {
  it("signs off the thread where the binary can: the core prepares, signBackground signs the background alias, the core finishes, and signNow is never called", async () => {
    const { device, calls } = fakeCore();
    const log: string[] = [];
    const { keys, aliases } = fakeModule({ async: true }, log);
    const holder = platformKeyholder(device, keys, "tag");
    const signed = await holder.backgroundAsync("intent", {});
    expect(signed).toEqual({ ok: true, signed: SIGNATURE });
    expect(log).toEqual(["signBackground"]);
    expect(aliases).toEqual([keyAlias("tag", "background")]);
    expect(calls).toEqual(["prepare:background", "finish:background"]);
  });

  it("signs on the thread only in a binary built before signBackground", async () => {
    const { device } = fakeCore();
    const log: string[] = [];
    const { keys } = fakeModule({ async: false }, log);
    const signed = await platformKeyholder(device, keys, "tag").backgroundAsync("intent", {});
    expect(signed).toEqual({ ok: true, signed: SIGNATURE });
    expect(log).toEqual(["signNow"]);
  });

  it("never fails open: a key that throws, async or not, is key_unavailable and nothing is finished", async () => {
    for (const asyncKey of [true, false]) {
      const { device, calls } = fakeCore();
      const keys = {
        signNow: () => {
          throw new Error("no key");
        },
        ...(asyncKey ? { signBackground: () => Promise.reject(new Error("no key")) } : {}),
        biometrics: () => "unavailable",
      } as unknown as PlatformKeys;
      expect(await platformKeyholder(device, keys, "tag").backgroundAsync("intent", {})).toEqual({ ok: false, code: "key_unavailable" });
      expect(calls).toEqual(["prepare:background"]);
    }
  });

  it("returns the core's refusal to prepare without asking the key at all", async () => {
    const log: string[] = [];
    const { keys } = fakeModule({ async: true }, log);
    const device = {
      info: () => ({ id: new Uint8Array(16), identity: new Uint8Array(65), keys: [] }),
      prepare: () => ({ ok: false, code: "invalid_object" }),
    } as unknown as PlatformDevice;
    expect(await platformKeyholder(device, keys, "tag").backgroundAsync("intent", {})).toEqual({ ok: false, code: "invalid_object" });
    expect(log).toEqual([]);
  });
});

describe("a platform keyholder's Unlock Log entry", () => {
  const pin = { seq: 3, hash: new Uint8Array(32) };
  const inputOn = (logPinMessage: () => Uint8Array) => ({ chain: () => ({ logPinMessage }) as unknown as BundleChain, intent: BODY, at: 1, now: () => 2 });
  const input = inputOn(() => MESSAGE);
  const logging = (made: unknown[]) =>
    ({
      info: () => ({ id: new Uint8Array(16), identity: new Uint8Array(65), keys: [{ role: "background" }] }),
      logEntry: (entry: { readonly pin?: unknown }) => {
        made.push(entry.pin);
        return { ok: true, envelope: BODY };
      },
    }) as unknown as PlatformDevice;

  it("carries the log pin with the background key's signature, off the thread where the binary can", async () => {
    const made: unknown[] = [];
    const { keys, aliases } = fakeModule({ async: true }, []);
    expect(await platformKeyholder(logging(made), keys, "tag").logEntry(input, pin)).toEqual({ ok: true, envelope: BODY });
    expect(made).toEqual([{ ...pin, signature: SIGNATURE }]);
    expect(aliases).toEqual([keyAlias("tag", "background")]);
  });

  it("logs the entry without a pin when it has none, when the key won't sign, and on a binary whose core can't make the message", async () => {
    const made: unknown[] = [];
    const { keys } = fakeModule({ async: true }, []);
    const broken = { ...keys, signBackground: () => Promise.reject(new Error("no key")) } as unknown as PlatformKeys;
    const older = () => {
      throw new Error("no operation `chain.log_pin_message`");
    };
    await platformKeyholder(logging(made), keys, "tag").logEntry(input, undefined);
    await platformKeyholder(logging(made), broken, "tag").logEntry(input, pin);
    await platformKeyholder(logging(made), keys, "tag").logEntry(inputOn(older), pin);
    expect(made).toEqual([undefined, undefined, undefined]);
  });
});

describe("a platform keyholder's check", () => {
  it("carries the Locked copy where the platform's hold can, and offers none where it has no hold", async () => {
    const { device } = fakeCore();
    const opened: (string | undefined)[] = [];
    const hold = {
      sign: async () => ({ ok: true as const, signature: SIGNATURE }),
      openLock: async (alias: string | undefined) => {
        opened.push(alias);
        return { ok: true as const, bytes: BODY };
      },
      end: () => undefined,
    };
    const held = platformKeyholder(device, { biometrics: () => "unavailable", hold: () => hold } as unknown as PlatformKeys, "tag").check(
      "Open",
      "locked-answer",
    );
    expect(await held.openLock?.("alias", "Open")).toEqual({ ok: true, bytes: BODY });
    expect(opened).toEqual(["alias"]);
    // Android has no hold (its keys open for one operation per check), and a hold without the call carries nothing
    expect(
      platformKeyholder(device, { biometrics: () => "unavailable" } as unknown as PlatformKeys, "tag").check("Open", "locked-answer").openLock,
    ).toBeUndefined();
    const plain = { sign: hold.sign, end: hold.end };
    expect(
      platformKeyholder(device, { biometrics: () => "unavailable", hold: () => plain } as unknown as PlatformKeys, "tag").check("Open", "locked-answer")
        .openLock,
    ).toBeUndefined();
  });

  it("opens the Locked copy only under a check made for a Locked answer that nothing else used", async () => {
    const { device } = fakeCore();
    const asked: (string | undefined)[] = [];
    const made: (string | undefined)[] = [];
    const keys = {
      biometrics: () => "unavailable",
      hold: (_prompt: string, purpose?: string) => {
        made.push(purpose);
        return {
          sign: async () => ({ ok: true as const, signature: SIGNATURE }),
          openLock: async (alias: string | undefined) => {
            asked.push(alias);
            return { ok: true as const, bytes: BODY };
          },
          end: () => undefined,
        };
      },
    } as unknown as PlatformKeys;
    const holder = platformKeyholder(device, keys, "tag");
    // a check made for nothing in particular carries no copy, and the purpose reached the platform's hold
    expect(holder.check("Open").openLock).toBeUndefined();
    const answer = holder.check("Open", "locked-answer");
    expect(made).toEqual([undefined, "locked-answer"]);
    // once an approval's signature used it, the copy is refused and nothing was asked
    await holder.presence("intent", {}, answer);
    expect(await answer.openLock?.("alias", "Open")).toEqual({ ok: false, reason: "failed" });
    expect(asked).toEqual([]);
    // an unused one opens the copy once
    const fresh = holder.check("Open", "locked-answer");
    expect(await fresh.openLock?.("alias", "Open")).toEqual({ ok: true, bytes: BODY });
    expect(await fresh.openLock?.("alias", "Open")).toEqual({ ok: false, reason: "failed" });
    expect(asked).toEqual(["alias"]);
  });
});

describe("a platform keyholder's presence signature keeps why a key did not sign (spec 2.3.9)", () => {
  // a device with both presence keys, whose keys answer in turn with the reasons the test gives
  const rigged = (answers: readonly ("cancelled" | "unavailable" | "failed" | "invalidated" | "pass")[]) => {
    const device = {
      info: () => ({ id: new Uint8Array(16), identity: new Uint8Array(65), keys: [{ role: "biometric" }, { role: "passcode" }] }),
      prepare: () => ({ ok: true, message: MESSAGE, body: BODY }),
      finish: (input: { readonly signature: Uint8Array }) => ({ ok: true, signed: input.signature }),
    } as unknown as PlatformDevice;
    const asked: string[] = [];
    const turns = [...answers];
    const keys = {
      biometrics: () => "available",
      sign: async (alias: string) => {
        asked.push(alias);
        const next = turns.shift() ?? "pass";
        return next === "pass" ? { ok: true, signature: SIGNATURE } : { ok: false, reason: next };
      },
    } as unknown as PlatformKeys;
    return { holder: platformKeyholder(device, keys, "tag"), asked };
  };

  it("a biometric key that failed and a passcode key that stopped opening end as invalidated, never as unavailable", async () => {
    const { holder, asked } = rigged(["failed", "invalidated"]);
    expect(await holder.presence("intent", {}, "Confirm")).toEqual({ ok: false, reason: "invalidated" });
    expect(asked).toEqual([keyAlias("tag", "biometric"), keyAlias("tag", "passcode")]);
  });

  it("keeps the last reason a key gave: a failed key then one with no check set up is unavailable, a lone failure is failed", async () => {
    expect(await rigged(["invalidated", "unavailable"]).holder.presence("intent", {}, "Confirm")).toEqual({ ok: false, reason: "unavailable" });
    expect(await rigged(["unavailable", "failed"]).holder.presence("intent", {}, "Confirm")).toEqual({ ok: false, reason: "failed" });
  });

  it("a cancel on the first key ends it at once, and the next key signs when the first did not open", async () => {
    const cancelled = rigged(["cancelled"]);
    expect(await cancelled.holder.presence("intent", {}, "Confirm")).toEqual({ ok: false, reason: "cancelled" });
    expect(cancelled.asked).toEqual([keyAlias("tag", "biometric")]);
    expect(await rigged(["invalidated"]).holder.presence("intent", {}, "Confirm")).toEqual({ ok: true, signed: SIGNATURE });
  });
});

describe("a keyholder names the proven activation it is given (crypto objects spec, rule 369)", () => {
  const proven = { proven: true } as unknown as ProvenActivation;

  it("hands it to the core in every signature, background or presence, on a phone's device and a dev device", async () => {
    const named: unknown[] = [];
    const platform = {
      info: () => ({ id: new Uint8Array(16), identity: new Uint8Array(65), keys: [{ role: "background" }, { role: "passcode" }] }),
      prepare: (_type: string, _members: unknown, _role: string, options: unknown) => {
        named.push(options);
        return { ok: true, message: MESSAGE, body: BODY };
      },
      finish: (input: { readonly signature: Uint8Array }) => ({ ok: true, signed: input.signature }),
    } as unknown as PlatformDevice;
    const keys = {
      signNow: () => SIGNATURE,
      sign: async () => ({ ok: true, signature: SIGNATURE }),
      biometrics: () => "unavailable",
    } as unknown as PlatformKeys;
    const phone = platformKeyholder(platform, keys, "tag");
    expect(phone.background("intent", {}, { proven }).ok).toBe(true);
    expect((await phone.presence("lock-open", {}, "Open", { proven })).ok).toBe(true);
    const dev = devKeyholder({
      info: () => ({ id: new Uint8Array(16), identity: new Uint8Array(65) }),
      sign: (_type: string, _members: unknown, _role: string, options: unknown) => {
        named.push(options);
        return { ok: true, signed: SIGNATURE };
      },
    } as unknown as DevDevice);
    expect(dev.background("intent", {}, { proven }).ok).toBe(true);
    expect((await dev.presence("lock-open", {}, "Open", { proven })).ok).toBe(true);
    expect(named).toEqual([{ proven }, { proven }, { proven }, { proven }]);
  });
});
