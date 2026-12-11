// A browser joining as a vault-only device (crypto objects spec, rules 246, 253, 254, 110 and 111) through the package's API, in whichever runtime
// imports this: the key page's join and its passkey's signature, the phone's check of it, the transfer of the vault's secret and never the account key.
// WebCrypto's P-256 keys stand in for the browser's two keys; the passkey's assertion is made as a key page's authenticator makes one.

import { describe, expect, test } from "vitest";
import { type CompiledModule, type Result, SyloCrypto } from "../../ts/index.ts";

const T0 = 1_790_000_000_000;
const DAY = 86_400_000;
const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

async function p256(): Promise<{ readonly privateKey: CryptoKey; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
  return { privateKey: pair.privateKey, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest("SHA-256", data.slice()));
}

/** What a key page and its authenticator make for `challenge` on staging's key page (rule 249): user present and verified, the origin the page's. */
async function assertion(privateKey: CryptoKey, challenge: string, origin: string, rp: string) {
  const ad = Uint8Array.of(...(await sha256(encoder.encode(rp))), 0x05, 0, 0, 0, 0);
  const cd = encoder.encode(JSON.stringify({ type: "webauthn.get", challenge, origin }));
  const message = Uint8Array.of(...ad, ...(await sha256(cd)));
  const sig = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message));
  return { sig, ad, cd };
}

export function defineWebJoinTests(runtime: string, load: () => Promise<CompiledModule>): void {
  describe(`a browser joining as a vault-only device in ${runtime}`, () => {
    test("the offer is checked as a web join and the transfer carries the vault's secret, never the account key", async () => {
      const module = await load();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const device = phone.createDevDevice();
      const epochs = ["conversation", "core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 }));
      const { head: genesis } = ok(device.genesis({ at: T0, epochs }));
      const { chain, account } = ok(phone.openChain({ heads: [genesis], pinned: null }));

      const browser = SyloCrypto.instantiate(module, { environment: "staging" });
      const exp = T0 + 60_000;
      const made = browser.createPairing({ kind: "device", me: "joiner", exp });
      const scanned = phone.joinPairing({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      ok(made.pairing.finish({ peer: scanned.share, now: T0 }));
      ok(scanned.pairing.finish({ peer: made.share, now: T0 }));

      // The key page makes the entry's two keys and has the passkey sign the join: the background key signs, the passkey asserts.
      const [background, passkey] = [await p256(), await p256()];
      const join = ok(made.pairing.webJoin({ background: background.pk, passkey: passkey.pk, scopes: ["vault"], until: T0 + DAY }));
      expect(join.entry).toMatchObject({ web: true, until: T0 + DAY });
      const signed = await assertion(passkey.privateKey, join.challenge, "https://keys.staging.sylo.im", "keys.staging.sylo.im");
      const offered = ok(made.pairing.webOffer({ label: "Firefox on Linux", signed }));
      expect(offered.entry).toEqual(join.entry);

      // The phone opens it against its chain, whose environment is staging's: the person is asked for the vault, and says whether the passkey syncs.
      const opened = ok(scanned.pairing.openOffer({ chain, box: offered.box }));
      expect(opened.web).toEqual({ scopes: ["vault"], be: false, bs: false, until: T0 + DAY });

      const members = ok(chain.changeMembers({ add: opened.device ?? {}, at: T0 + 1 })).members;
      const statement = ok(device.sign("device-change", members, "passcode")).signed;
      const { head } = ok(device.signChangeHead({ chain, statement, entry: opened.device ?? {}, at: T0 + 1 }));
      const transfer = ok(scanned.pairing.transferWeb({ chain, head, device })).box;

      const joined = ok(made.pairing.openTransfer({ box: transfer, heads: [genesis] }));
      if (joined.joined !== "web") {
        throw new Error("a web entry's transfer gives a web device");
      }
      expect(joined.scopes).toEqual([{ scope: "vault", epoch: 1 }]);
      expect(joined.summary).toMatchObject({ account, seq: 1 });
      expect(joined.head).toEqual(head);
      expect(JSON.stringify(joined, (_, value) => (value instanceof Uint8Array ? Array.from(value) : value))).not.toContain("secret");
    });

    test("a lapsed or retired web entry is dropped by a head of its own, and only when one lapsed", async () => {
      const module = await load();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const device = phone.createDevDevice();
      const epochs = ["conversation", "core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 }));
      const { head: genesis } = ok(device.genesis({ at: T0, epochs }));
      const { chain } = ok(phone.openChain({ heads: [genesis], pinned: null }));
      const browser = SyloCrypto.instantiate(module, { environment: "staging" });
      const exp = T0 + 60_000;
      const made = browser.createPairing({ kind: "device", me: "joiner", exp });
      const scanned = phone.joinPairing({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      ok(made.pairing.finish({ peer: scanned.share, now: T0 }));
      ok(scanned.pairing.finish({ peer: made.share, now: T0 }));
      const [background, passkey] = [await p256(), await p256()];
      const join = ok(made.pairing.webJoin({ background: background.pk, passkey: passkey.pk, scopes: ["vault"], until: T0 + DAY }));
      const signed = await assertion(passkey.privateKey, join.challenge, "https://keys.staging.sylo.im", "keys.staging.sylo.im");
      const offered = ok(made.pairing.webOffer({ label: "Firefox on Linux", signed }));
      const opened = ok(scanned.pairing.openOffer({ chain, box: offered.box }));
      const members = ok(chain.changeMembers({ add: opened.device ?? {}, at: T0 + 1 })).members;
      const statement = ok(device.sign("device-change", members, "passcode")).signed;
      ok(chain.extend(ok(device.signChangeHead({ chain, statement, entry: opened.device ?? {}, at: T0 + 1 })).head));
      expect(chain.last().devices).toHaveLength(2);

      // One ms before its `until` nothing lapsed: no head is signed. At it, the entry is dropped, every scope it could hold turned (rule 257), and
      // the head after it is no longer refused for the entry.
      expect(ok(device.signLapsedHead({ chain, retired: [], at: T0 + DAY - 1 })).head).toBeNull();
      expect(ok(device.signLapsedHead({ chain, retired: [new Uint8Array(16)], at: T0 + DAY - 1 })).head).toBeNull();
      const lapsed = ok(device.signLapsedHead({ chain, retired: [], at: T0 + DAY })).head;
      expect(lapsed).not.toBeNull();
      // a retired entry that hasn't lapsed is dropped too
      const webId = chain.last().devices.find((entry) => entry.keys.some((key) => key.role === "passkey"))?.id ?? new Uint8Array(0);
      const retired = ok(device.signLapsedHead({ chain, retired: [webId], at: T0 + 2 })).head;
      expect(retired).not.toBeNull();
      ok(chain.extend(lapsed ?? new Uint8Array(0)));
      expect(chain.last().devices).toHaveLength(1);
      expect(
        chain
          .last()
          .scopes.filter((entry) => entry.epoch === 2)
          .map((entry) => entry.scope),
      ).toEqual(["conversation", "core", "vault"]);
      expect(ok(device.signLapsedHead({ chain, retired: [], at: T0 + 2 * DAY })).head).toBeNull();
    });

    test("a passkey's assertion from the app's origin, or for another body, is the approver's to refuse", async () => {
      const module = await load();
      const phone = SyloCrypto.instantiate(module, { environment: "staging" });
      const device = phone.createDevDevice();
      const { head: genesis } = ok(device.genesis({ at: T0, epochs: ["core", "vault"].map((scope) => ({ scope, epoch: 1, from: T0 })) }));
      const { chain } = ok(phone.openChain({ heads: [genesis], pinned: null }));
      const browser = SyloCrypto.instantiate(module, { environment: "staging" });
      const exp = T0 + 60_000;
      const made = browser.createPairing({ kind: "device", me: "joiner", exp });
      const scanned = phone.joinPairing({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
      ok(made.pairing.finish({ peer: scanned.share, now: T0 }));
      ok(scanned.pairing.finish({ peer: made.share, now: T0 }));
      const [background, passkey] = [await p256(), await p256()];
      const join = ok(made.pairing.webJoin({ background: background.pk, passkey: passkey.pk, scopes: ["vault"], until: T0 + DAY }));
      // An assertion made on the app's own origin instead of the key page's (rule 249).
      const signed = await assertion(passkey.privateKey, join.challenge, "https://app.staging.sylo.im", "keys.staging.sylo.im");
      const offered = ok(made.pairing.webOffer({ label: "Firefox on Linux", signed }));
      expect(scanned.pairing.openOffer({ chain, box: offered.box })).toEqual({ ok: false, code: "wrong_origin" });
    });
  });
}
