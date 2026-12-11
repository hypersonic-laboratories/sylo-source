// A Remote grant through the package's API, in whichever runtime imports this: the person's yes made on a device, read by a relay with no
// check, and checked by a computer against its own chain, the account it is linked to and the newest grant it took.

import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type DevDevice, type Result, SyloCrypto } from "../../ts/index.ts";

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const NOW = T0 + HOUR;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

interface Account {
  readonly crypto: SyloCrypto;
  readonly device: DevDevice;
  readonly chain: BundleChain;
  readonly account: Uint8Array;
  readonly head: Uint8Array;
}

async function newAccount(load: () => Promise<CompiledModule>): Promise<Account> {
  const crypto = SyloCrypto.instantiate(await load(), { environment: "local" });
  const device = crypto.createDevDevice();
  const genesis = ok(device.genesis({ at: T0, epochs: ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 })) })).head;
  const opened = ok(crypto.openChain({ heads: [genesis], pinned: null }));
  return { crypto, device, chain: opened.chain, account: opened.account, head: opened.head };
}

export function defineRemoteGrantTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a Remote grant in ${runtime}`, () => {
    test("a presence key's grant is read by a relay and taken by a computer once, in order", async () => {
      const { crypto, device, chain, account, head } = await newAccount(load);
      const members = (on: boolean, seq: number, nbf = T0) => ({ account, bundle: head, on, seq, nbf });
      const yes = ok(device.sign("remote-grant", members(true, 1), "passcode")).signed;
      const decoded = ok(crypto.decodeRemoteGrant(yes));
      expect(decoded).toMatchObject({ on: true, seq: 1, nbf: T0 });
      expect(decoded.account).toEqual(account);
      const taken = ok(chain.verifyRemoteGrant({ grant: yes, account, lastSeq: 0, now: NOW }));
      expect(taken).toMatchObject({ role: "passcode", on: true, seq: 1, nbf: T0 });
      expect(decoded.id).toEqual(taken.id);
      expect(chain.verifyRemoteGrant({ grant: yes, account, lastSeq: 1, now: NOW })).toEqual({ ok: false, code: "stale_item" });
      expect(chain.verifyRemoteGrant({ grant: yes, account: new Uint8Array(32), lastSeq: 0, now: NOW })).toEqual({ ok: false, code: "wrong_account" });
      expect(chain.verifyRemoteGrant({ grant: yes, account, lastSeq: 0, now: T0 - 120_001 })).toEqual({ ok: false, code: "not_yet_valid" });
      const off = ok(device.sign("remote-grant", members(false, 2), "background")).signed;
      expect(ok(chain.verifyRemoteGrant({ grant: off, account, lastSeq: 1, now: NOW }))).toMatchObject({ role: "background", on: false, seq: 2 });
    });

    test("a background key's yes is refused, and a stranger's key has no grant", async () => {
      const { device, chain, account, head } = await newAccount(load);
      const background = ok(device.sign("remote-grant", { account, bundle: head, on: true, seq: 1, nbf: T0 }, "background")).signed;
      expect(chain.verifyRemoteGrant({ grant: background, account, lastSeq: 0, now: NOW })).toEqual({ ok: false, code: "wrong_key_role" });
      const other = SyloCrypto.instantiate(await load(), { environment: "local" }).createDevDevice();
      const stranger = ok(other.sign("remote-grant", { account, bundle: head, on: true, seq: 1, nbf: T0 }, "passcode")).signed;
      expect(chain.verifyRemoteGrant({ grant: stranger, account, lastSeq: 0, now: NOW })).toEqual({ ok: false, code: "unknown_key" });
    });

    test("a platform device signs a yes only with a presence key, and its background key only an off", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "local" });
      const publicKey = async (): Promise<Uint8Array> => {
        const pair = (await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
        return new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey));
      };
      const phone = ok(
        crypto.createDevice({
          keys: [
            { role: "background", pk: await publicKey() },
            { role: "biometric", pk: await publicKey() },
          ],
        }),
      ).device;
      const id = new Uint8Array(32).fill(1);
      const members = (on: boolean) => ({ account: id, bundle: id, on, seq: 1, nbf: T0 });
      expect(phone.signRemoteGrantBackground(members(true))).toEqual({ ok: false, code: "wrong_key_role" });
      expect(phone.signRemoteGrantBackground(members(false)).ok).toBe(true);
      expect(phone.signRemoteGrantPresence({ ...members(true), role: "biometric" }).ok).toBe(true);
      expect(phone.signRemoteGrantPresence({ ...members(false), role: "biometric" }).ok).toBe(true);
      expect(phone.signRemoteGrantPresence({ ...members(true), role: "background" as "biometric" })).toEqual({ ok: false, code: "wrong_key_role" });
      expect(phone.signRemoteGrantBackground({ ...members(false), seq: 0 })).toEqual({ ok: false, code: "invalid_object" });
    });
  });
}
