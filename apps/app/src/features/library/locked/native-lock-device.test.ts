// The phone's and the computer's LockDevice: the lock's secret only from the platform's custody after a fresh check, and a statement asked of the device's presence key inside the call that needs
// it, naming the lock the custody gave and the connection's activation. Nothing secret is kept: what the device unsealed is the caller's to wipe, and the packed copy is wiped after keep.
import { type ProvenActivation, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { LockStatementAsk } from "@/core/device/app-device";
import type { PresenceCheck } from "@/core/device/keyholder";
import type { CustodyOpen, LockCustody } from "./lock-custody";
import { NativeLockDevice } from "./native-lock-device";
import { activationOf, nativeLockHost } from "./native-lock-host";

const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const lock = new Uint8Array(16).fill(1);
const kid = new Uint8Array(16).fill(2);
const ls = new Uint8Array(32).fill(3);
const copy = () => Uint8Array.from([...lock, ...kid, ...ls]);

function rigCustody(): LockCustody {
  return {
    available: () => true,
    name: () => "Face ID",
    keep: async () => true,
    open: async () => ({ ok: false, reason: "none" }),
    forget: async () => undefined,
  };
}

function rig(
  options: {
    open?: CustodyOpen;
    keep?: boolean;
    signed?: boolean;
    reason?: string;
    activation?: { id: Uint8Array; pk: Uint8Array } | undefined;
    proven?: ProvenActivation;
  } = {},
) {
  const kept: Uint8Array[] = [];
  const events: string[] = [];
  const asks: { ask: LockStatementAsk; prompt: string }[] = [];
  const custody: LockCustody = {
    available: () => true,
    name: () => "Face ID",
    keep: async (bytes, prompt) => {
      events.push(`keep:${prompt}`);
      kept.push(bytes.slice());
      return options.keep ?? true;
    },
    open: async (prompt) => {
      events.push(`open:${prompt}`);
      return options.open ?? { ok: true, bytes: copy() };
    },
    forget: async () => {
      events.push("forget");
    },
  };
  const activation = "activation" in options ? options.activation : { id: new Uint8Array(32).fill(4), pk: new Uint8Array(32).fill(5) };
  const device = new NativeLockDevice({
    custody,
    sign: async (ask, prompt) => {
      asks.push({ ask, prompt: typeof prompt === "string" ? prompt : prompt.prompt });
      events.push(`sign:${ask.kind}`);
      if (options.signed === false) {
        return { ok: false, reason: options.reason ?? "cancelled" };
      }
      return { ok: true, statement: new Uint8Array([9, 9]), ...(options.proven === undefined ? {} : { proven: options.proven }) };
    },
    activation: () => activation,
  });
  return { device, kept, events, asks, activation };
}

describe("the native LockDevice", () => {
  it("unseals only from the custody, after its check, into the lock's id, key id and secret", async () => {
    const { device, events } = rig();
    const unsealed = await device.unseal("Open Locked");
    expect(unsealed).toMatchObject({ result: "passed" });
    if (unsealed.result !== "passed") throw new Error("not passed");
    expect([...unsealed.held.lock, ...unsealed.held.kid, ...unsealed.held.ls]).toEqual([...copy()]);
    expect(events).toEqual(["open:Open Locked"]);
  });

  it("passes the custody's refusal on, and fails on a copy of the wrong size", async () => {
    for (const reason of ["cancelled", "none", "failed"] as const) {
      expect(await rig({ open: { ok: false, reason } }).device.unseal("Open")).toEqual({ result: reason });
    }
    expect(await rig({ open: { ok: true, bytes: new Uint8Array(10) } }).device.unseal("Open")).toEqual({ result: "failed" });
  });

  it("wipes the bytes the custody gave and the packed copy it kept", async () => {
    const given = copy();
    const { device, kept } = rig({ open: { ok: true, bytes: given } });
    await device.unseal("Open");
    expect(given.every((byte) => byte === 0)).toBe(true);
    await device.keep({ lock: lock.slice(), kid: kid.slice(), ls: ls.slice() });
    expect([...(kept[0] ?? [])]).toEqual([...copy()]);
  });

  it("asks nothing for an opening or a password before it knows the lock, and then names the lock the custody gave", async () => {
    const { device, asks } = rig();
    expect(await device.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "closed" });
    expect(await device.signPassword({ op: "remove", seq: 1, generation: 1, nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "closed" });
    expect(asks).toEqual([]);
    await device.unseal("Open");
    const opened = await device.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 });
    expect(opened).toMatchObject({ ok: true, activation: new Uint8Array(32).fill(5) });
    expect(asks.map((one) => one.ask)).toMatchObject([{ kind: "open", items: ["a"], work: "w", activation: new Uint8Array(32).fill(4), lock, kid }]);
    expect(asks.every((one) => one.prompt.length > 0)).toBe(true);
  });

  it("hands on the proven activation the device signed an opening for, so its releases are sealed to it, and none where it signed for a key", async () => {
    const proven = { proven: true } as unknown as ProvenActivation;
    const onProven = rig({ proven });
    await onProven.device.unseal("Open");
    expect(await onProven.device.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 })).toEqual({
      ok: true,
      statement: new Uint8Array([9, 9]),
      activation: new Uint8Array(32).fill(5),
      proven,
    });
    const onKey = rig();
    await onKey.device.unseal("Open");
    expect(await onKey.device.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 })).toEqual({
      ok: true,
      statement: new Uint8Array([9, 9]),
      activation: new Uint8Array(32).fill(5),
    });
  });

  it("signs a put naming the lock from its input, on an instance that never unsealed or kept anything", async () => {
    const { device, asks } = rig();
    expect(await device.signPut({ lock, kid, items: ["a"], nbf: 1, exp: 2 })).toEqual({ ok: true, statement: new Uint8Array([9, 9]) });
    expect(asks).toMatchObject([{ ask: { kind: "put", items: ["a"], lock, kid }, prompt: "Confirm it's you to put files in Locked" }]);
  });

  it("gives the reason a statement was not signed, never one folded into another, and none for a missing activation", async () => {
    for (const reason of ["cancelled", "failed", "invalidated", "unavailable", "no_hardware"]) {
      const refused = rig({ signed: false, reason });
      await refused.device.unseal("Open");
      expect(await refused.device.signPut({ lock, kid, items: ["a"], nbf: 1, exp: 2 })).toEqual({ ok: false, reason });
      expect(await refused.device.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 })).toEqual({ ok: false, reason });
      expect(await refused.device.signPassword({ op: "set", seq: 1, generation: 1, nbf: 1, exp: 2 })).toEqual({ ok: false, reason });
    }
    const none = rig({ activation: undefined });
    await none.device.unseal("Open");
    expect(await none.device.signOpen({ items: ["a"], work: "w", nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "no_connection" });
    expect(none.asks).toEqual([]);
  });

  it("forgets what it named when the custody is forgotten, and keeps the lock named after a successful keep only", async () => {
    const failed = rig({ keep: false });
    expect(await failed.device.keep({ lock: lock.slice(), kid: kid.slice(), ls: ls.slice() })).toBe(false);
    expect(await failed.device.signPassword({ op: "remove", seq: 1, generation: 1, nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "closed" });
    const kept = rig();
    await kept.device.keep({ lock: lock.slice(), kid: kid.slice(), ls: ls.slice() });
    expect(await kept.device.signPassword({ op: "remove", seq: 1, generation: 1, nbf: 1, exp: 2 })).toMatchObject({ ok: true });
    await kept.device.forget();
    expect(kept.events.at(-1)).toBe("forget");
    expect(await kept.device.signPassword({ op: "remove", seq: 1, generation: 1, nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "closed" });
  });

  it("says why it has no check when the custody has none, and nothing while it has one", () => {
    const has = rig();
    expect(has.device.checkWhy()).toBeUndefined();
    const without = new NativeLockDevice({
      custody: { ...rigCustody(), available: () => false, why: () => "no_hardware" },
      sign: async () => ({ ok: false, reason: "x" }),
      activation: () => undefined,
    });
    expect(without.hasCheck()).toBe(false);
    expect(without.checkWhy()).toBe("no_hardware");
  });
});

describe("the host a platform registers", () => {
  const device = {
    account: () => new Uint8Array(32).fill(7),
    lockCrypto: () => crypto,
    signLock: async () => ({ ok: false as const, reason: "x" }),
    presenceAlias: () => "a",
    locksWithCheck: () => ({ ok: true as const }),
    lockCheck: (prompt: string) => ({ prompt, end: () => undefined }),
  };

  it("stands with no check where the custody has none, so Locked opens with the password and sets nothing up", async () => {
    const host = nativeLockHost({ device, platform: "phone", custody: undefined, activationKey: () => undefined });
    expect(host.device.hasCheck()).toBe(false);
    expect(await host.device.unseal("Open")).toEqual({ result: "none" });
    expect(await host.device.keep({ lock: lock.slice(), kid: kid.slice(), ls: ls.slice() })).toBe(false);
    expect(await host.device.signPut({ lock, kid, items: ["a"], nbf: 1, exp: 2 })).toEqual({ ok: false, reason: "x" });
  });

  it("reads the activation key object a welcome carried into its id and public key", () => {
    const made = crypto.createActivation();
    const text = encodeBase64url(made.keyObject);
    const found = activationOf(crypto, text);
    expect(found?.pk).toHaveLength(32);
    expect(found?.id).toHaveLength(32);
    expect(activationOf(crypto, undefined)).toBeUndefined();
    expect(activationOf(crypto, "AAAA")).toBeUndefined();
    expect(activationOf(crypto, "not base64url!")).toBeUndefined();
  });
});

// A platform's hold of one check (iOS's LAContext, the desktop's presence key): its first use asks, its second goes through, and it never grants a third.
function holdPlatform() {
  const prompts = { asked: 0, ended: 0 };
  const events: string[] = [];
  const check = (prompt: string): PresenceCheck => {
    let left = 2;
    let passed = false;
    const use = async (): Promise<boolean> => {
      if (left === 0) {
        passed = false;
        left = 2;
      }
      left -= 1;
      if (!passed) {
        prompts.asked += 1;
        passed = true;
      }
      return true;
    };
    return {
      prompt,
      openLock: async () => {
        events.push("hold:open");
        await use();
        return { ok: true, bytes: copy() };
      },
      end: () => {
        prompts.ended += 1;
      },
    };
  };
  const custody: LockCustody = {
    available: () => true,
    name: () => "Face ID",
    keep: async () => true,
    open: async (_prompt, held) => {
      if (held?.openLock !== undefined) return held.openLock(undefined, "x");
      prompts.asked += 1;
      return { ok: true, bytes: copy() };
    },
    forget: async () => undefined,
  };
  return { prompts, events, check, custody };
}

describe("one check for an opening", () => {
  const sign =
    (platform: ReturnType<typeof holdPlatform>, shares: boolean) =>
    // a statement signed under a hold rides its check; one signed alone asks
    async (_ask: LockStatementAsk, asked: string | PresenceCheck) => {
      if (!shares || typeof asked === "string") platform.prompts.asked += 1;
      return { ok: true as const, statement: new Uint8Array([9]) };
    };
  const input = { items: ["a"], work: "w", nbf: 1, exp: 2 };

  it("asks once where the platform's hold carries the copy's check and the statement signs under it", async () => {
    const platform = holdPlatform();
    const device = new NativeLockDevice({
      custody: platform.custody,
      sign: sign(platform, true),
      check: platform.check,
      activation: () => ({ id: new Uint8Array(32), pk: new Uint8Array(32) }),
    });
    const answering = device.answering("Open");
    expect((await answering.unseal("Open")).result).toBe("passed");
    expect(await answering.signOpen(input)).toBeDefined();
    answering.end();
    expect(platform.prompts).toEqual({ asked: 1, ended: 1 });
    // the next answer is a new check: one opening's check is no leave to open another
    const next = device.answering("Open");
    await next.unseal("Open");
    await next.signOpen(input);
    next.end();
    expect(platform.prompts.asked).toBe(2);
  });

  it("asks twice where the check cannot be shared (Android's per-use keys), and once more for an unshared device", async () => {
    const platform = holdPlatform();
    // a check with no `openLock`: the copy asks on its own
    const bare = (prompt: string): PresenceCheck => ({ prompt, end: () => undefined });
    const device = new NativeLockDevice({
      custody: platform.custody,
      sign: sign(platform, false),
      check: bare,
      activation: () => ({ id: new Uint8Array(32), pk: new Uint8Array(32) }),
    });
    const answering = device.answering("Open");
    await answering.unseal("Open");
    await answering.signOpen(input);
    answering.end();
    expect(platform.prompts.asked).toBe(2);
  });

  it("gives nothing and ends the check when the person cancels the first step", async () => {
    const platform = holdPlatform();
    const refused: LockCustody = { ...platform.custody, open: async () => ({ ok: false, reason: "cancelled" }) };
    const device = new NativeLockDevice({
      custody: refused,
      sign: sign(platform, true),
      check: platform.check,
      activation: () => ({ id: new Uint8Array(32), pk: new Uint8Array(32) }),
    });
    const answering = device.answering("Open");
    expect(await answering.unseal("Open")).toEqual({ result: "cancelled" });
    answering.end();
    expect(platform.prompts.ended).toBe(1);
  });
});
