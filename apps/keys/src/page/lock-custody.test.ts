// The web custody against the real core: `ls` is sealed under the `locked` PRF output and opens only under it; the `unlock` output (unlocking the device) opens nothing;
// a cancelled or unverified assertion releases nothing; the PRF output is wiped after use.
import { SyloCrypto } from "@sylo/crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { type HeldLock, type PrfSource, type SealedStore, WebLockCustody } from "./lock-custody.ts";

const crypto = SyloCrypto.instantiate(await loadKeyPageModule(), { environment: "staging" });
const made = crypto.lockMake();
if (!made.ok) {
  throw new Error("no lock");
}
const held = (): HeldLock => ({ lock: made.lock.slice(), kid: made.kid.slice(), ls: made.ls.slice() });
const device = new Uint8Array(16).fill(9);

/** A passkey whose PRF is a fixed function of the salt it is asked over, as a real authenticator's is; records the salts asked and the outputs it handed out. */
function passkey(secret: number) {
  const asked: Uint8Array[] = [];
  const outputs: Uint8Array[] = [];
  let next: "ok" | "cancelled" | "unsupported" = "ok";
  const prf: PrfSource = {
    evaluate: async (salt) => {
      asked.push(salt.slice());
      if (next !== "ok") {
        return next;
      }
      const output = new Uint8Array(32).map((_, i) => (salt[i] ?? 0) ^ secret);
      outputs.push(output);
      return { output };
    },
  };
  return { prf, asked, outputs, answer: (to: typeof next) => (next = to) };
}

function store(): SealedStore & { bytes?: Uint8Array | undefined } {
  const s: SealedStore & { bytes?: Uint8Array | undefined } = {
    read: async () => s.bytes,
    write: async (sealed) => {
      s.bytes = sealed;
    },
    clear: async () => {
      s.bytes = undefined;
    },
  };
  return s;
}

// biome-ignore lint/security/noSecrets: test names, not secrets.
describe("WebLockCustody", () => {
  it("seals under the locked salt only, and opens again under the same passkey", async () => {
    const key = passkey(5);
    const sealed = store();
    const custody = new WebLockCustody(crypto, { prf: key.prf, store: sealed, device });
    expect(await custody.keep(held())).toBe(true);
    const unsealed = await custody.unseal();
    expect(unsealed).toMatchObject({ result: "passed" });
    if (unsealed.result === "passed") {
      expect(unsealed.held.ls).toEqual(made.ls);
      expect(unsealed.held.lock).toEqual(made.lock);
      expect(unsealed.held.kid).toEqual(made.kid);
    }
    const locked = crypto.webPrfSalt("locked");
    expect(key.asked).toHaveLength(2);
    for (const salt of key.asked) {
      expect(salt).toEqual(locked);
    }
    expect(locked).not.toEqual(crypto.webPrfSalt("unlock"));
    // the PRF output was wiped once the key was made
    for (const output of key.outputs) {
      expect([...output].every((byte) => byte === 0)).toBe(true);
    }
    // the sealed bytes hold no plaintext secret
    const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    expect(hex(sealed.bytes ?? new Uint8Array()).includes(hex(made.ls))).toBe(false);
  });

  it("the unlock output of the same passkey opens nothing", async () => {
    const key = passkey(5);
    const sealed = store();
    await new WebLockCustody(crypto, { prf: key.prf, store: sealed, device }).keep(held());
    // the device's unlock key, from the output over the `unlock` salt of the same passkey, is a different key
    const unlockOutput = new Uint8Array(32).map((_, i) => (crypto.webPrfSalt("unlock")[i] ?? 0) ^ 5);
    const asUnlock = crypto.restKey({ prf: unlockOutput, id: device, purpose: "unlock" });
    expect(asUnlock.ok && asUnlock.restKey.open(sealed.bytes ?? new Uint8Array())).toMatchObject({ ok: false, code: "open_failed" });
    // and another passkey (another PRF secret) opens nothing either
    const other = new WebLockCustody(crypto, { prf: passkey(6).prf, store: sealed, device });
    expect(await other.unseal()).toEqual({ result: "failed" });
  });

  it("a cancelled or unsupported assertion releases nothing and seals nothing", async () => {
    const key = passkey(5);
    const sealed = store();
    const custody = new WebLockCustody(crypto, { prf: key.prf, store: sealed, device });
    key.answer("cancelled");
    expect(await custody.keep(held())).toBe(false);
    expect(sealed.bytes).toBeUndefined();
    key.answer("ok");
    await custody.keep(held());
    key.answer("cancelled");
    expect(await custody.unseal()).toEqual({ result: "cancelled" });
    key.answer("unsupported");
    expect(await custody.unseal()).toEqual({ result: "none" });
  });

  it("refuses to seal a secret of the wrong length, before asking the passkey for anything it would use", async () => {
    const key = passkey(5);
    const sealed = store();
    const custody = new WebLockCustody(crypto, { prf: key.prf, store: sealed, device });
    expect(await custody.keep({ ...held(), ls: new Uint8Array(31) })).toBe(false);
    expect(sealed.bytes).toBeUndefined();
    expect(key.asked).toHaveLength(0);
  });

  it("with nothing kept it asks no passkey, and forget clears what was kept", async () => {
    const key = passkey(5);
    const sealed = store();
    const custody = new WebLockCustody(crypto, { prf: key.prf, store: sealed, device });
    expect(await custody.unseal()).toEqual({ result: "none" });
    expect(key.asked).toHaveLength(0);
    await custody.keep(held());
    await custody.forget();
    expect(await custody.unseal()).toEqual({ result: "none" });
  });
});
