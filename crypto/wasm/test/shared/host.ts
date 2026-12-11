// A host's proof and the approvals it signs through the package's API, in whichever runtime imports this: a device's background key
// proving its host, the person's Sylo taking each proof once and keeping its host one device's, and an approval signed on the device that
// acts, which only the host's check takes.

import { describe, expect, test } from "vitest";
import { type BundleChain, type CompiledModule, type DevDevice, type Result, SyloCrypto, type TapeMap } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;
const NOW = T0 + HOUR;
const HOST = "host-mac-Qx81";
const RUN = "run_mac_1";
const ACTIVATION = new Uint8Array(32).fill(5);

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

export function defineHostTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a host's proof and approvals in ${runtime}`, () => {
    test("the background key proves the host once, and the host stays the device's", async () => {
      const { device, chain, account, head } = await newAccount(load);
      const members: TapeMap = { account, bundle: head, host: HOST, aud: ACTIVATION, at: NOW };
      const proof = ok(device.sign("host-proof", members, "background")).signed;
      const hello = { proof, host: HOST, activation: ACTIVATION, now: NOW + 1, last: null, device: null };
      const verified = ok(chain.verifyHostProof(hello));
      expect(verified).toMatchObject({ role: "background", at: NOW });
      expect(chain.verifyHostProof({ ...hello, last: NOW })).toEqual({ ok: false, code: "expired" });
      expect(chain.verifyHostProof({ ...hello, now: NOW + 300_000 })).toEqual({ ok: false, code: "expired" });
      expect(ok(chain.verifyHostProof({ ...hello, last: NOW - 1, device: verified.device })).at).toBe(NOW);
      expect(chain.verifyHostProof({ ...hello, device: new Uint8Array(16) })).toEqual({ ok: false, code: "wrong_device" });
      expect(chain.verifyHostProof({ ...hello, host: "host-mac-other" })).toEqual({ ok: false, code: "wrong_host" });
      expect(chain.verifyHostProof({ ...hello, activation: new Uint8Array(32) })).toEqual({ ok: false, code: "wrong_audience" });
      const presence = ok(device.sign("host-proof", members, "passcode")).signed;
      expect(chain.verifyHostProof({ ...hello, proof: presence })).toEqual({ ok: false, code: "wrong_key_role" });
      expect(device.sign("host-proof", { ...members, host: "host mac" }, "background")).toEqual({ ok: false, code: "invalid_object" });
    });

    test("an approval marked as signed on the acting host passes only the host's check", async () => {
      const { crypto, device, chain, account, head } = await newAccount(load);
      const action = ok(
        crypto.encodeObject("action", {
          kind: "send",
          account,
          run: RUN,
          idem: new Uint8Array(16).fill(7),
          connection: HOST,
          to: ["+34600111222"],
          text: "On my way",
          ext: { "!host-op": "messages_send" },
        }),
      ).bytes;
      const approve = (role: "background" | "passcode", ext: TapeMap | null): Uint8Array => {
        const members: TapeMap = { account, bundle: head, action: ok(crypto.decodeObject("action", action)).id, count: 1, nbf: NOW - 60_000, exp: NOW + HOUR };
        return ok(device.sign("approval", ext === null ? members : { ...members, ext }, role)).signed;
      };
      const proof = ok(device.sign("host-proof", { account, bundle: head, host: HOST, aud: ACTIVATION, at: NOW }, "background")).signed;
      const mac = ok(chain.verifyHostProof({ proof, host: HOST, activation: ACTIVATION, now: NOW, last: null, device: null })).device;
      const input = { action, kind: "send", host: HOST, device: mac, run: RUN, now: NOW, used: 0, since: T0 };
      const marked = approve("passcode", { "!acting": HOST });
      expect(ok(chain.verifyHostApproval({ ...input, approval: marked }))).toMatchObject({ role: "passcode", count: 1 });
      expect(chain.verifyApproval({ approval: marked, action, kind: "send", connection: HOST, run: RUN, now: NOW, used: 0, since: T0 })).toEqual({
        ok: false,
        code: "wrong_action",
      });
      // From 1.42 the host's background key signs the Ask's yes as well, but only marked `!acting` and only here (rule 243).
      const background = approve("background", { "!acting": HOST });
      expect(ok(chain.verifyHostApproval({ ...input, approval: background }))).toMatchObject({ role: "background", count: 1 });
      expect(chain.verifyHostApproval({ ...input, approval: approve("background", null) })).toEqual({ ok: false, code: "wrong_host" });
      expect(chain.verifyHostApproval({ ...input, approval: background, device: new Uint8Array(16) })).toEqual({ ok: false, code: "wrong_device" });
      expect(chain.verifyApproval({ approval: background, action, kind: "send", connection: HOST, run: RUN, now: NOW, used: 0, since: T0 })).toEqual({
        ok: false,
        code: "wrong_key_role",
      });
      expect(chain.verifyHostApproval({ ...input, approval: approve("passcode", null) })).toEqual({ ok: false, code: "wrong_host" });
      expect(chain.verifyHostApproval({ ...input, approval: marked, device: new Uint8Array(16) })).toEqual({ ok: false, code: "wrong_device" });
    });
  });
}
