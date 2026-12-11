// For tests only: a paired Chrome as the key page meets it (client protocol rules 592 and 782): a hands grant the account's device signed for the extension's
// session key, and the one-time fill key the extension signs with that session key for a task. Real objects from the crypto core's own operations, the extension's
// ECDSA from WebCrypto, so `verifyHostFillKey` of the page's chain judges what it would judge of a real Chrome's.
import { webcrypto } from "node:crypto";
import type { FillKey } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninFrame } from "@sylo/protocol/client/frames";
import { NOW, ok, type RealVault } from "./unlocked.fixture.ts";

const subtle = webcrypto.subtle;
const START = encodeBase64url(new Uint8Array(16).fill(9));
const DAY = 86_400_000;

export class Chrome {
  readonly #vault: RealVault;
  readonly #session: webcrypto.CryptoKeyPair;
  readonly browser: Uint8Array;
  readonly grant: Uint8Array;
  readonly id: Uint8Array;

  private constructor(vault: RealVault, session: webcrypto.CryptoKeyPair, browser: Uint8Array, grant: Uint8Array, id: Uint8Array) {
    this.#vault = vault;
    this.#session = session;
    this.browser = browser;
    this.grant = grant;
    this.id = id;
  }

  /** A Chrome the account of `vault` approved for hands, named `label` by its grant. */
  static async make(vault: RealVault, options: { readonly label?: string; readonly nbf?: number; readonly exp?: number } = {}): Promise<Chrome> {
    const session = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as webcrypto.CryptoKeyPair;
    const browser = new Uint8Array(await subtle.exportKey("raw", session.publicKey));
    const members = {
      kind: "hands",
      account: vault.chain.last().account,
      bundle: vault.chain.last().head,
      scopes: [],
      nbf: options.nbf ?? NOW - 1000,
      exp: options.exp ?? NOW + DAY,
      browser,
      ext: { label: options.label ?? "Work laptop" },
    };
    const grant = ok(vault.dev.sign("intent", members as never, "background")).signed;
    const decoded = vault.crypto.decodeObject("intent", grant);
    if (!decoded.ok || !("id" in decoded)) {
      throw new Error("the grant did not decode");
    }
    return new Chrome(vault, session, browser, grant, decoded.id as Uint8Array);
  }

  /** The filler's key for `run`, signed by this Chrome's session key to end at `exp`. */
  async hostKey(run: string, exp = NOW + 600_000): Promise<{ readonly signed: Uint8Array; readonly filler: FillKey }> {
    const { crypto } = this.#vault;
    const filler = ok(crypto.createFillKey({ run, start: START })).fillKey;
    const prepared = ok(filler.prepareHostKey({ account: this.#vault.chain.last().account, grant: this.id, browser: this.browser, exp }));
    const signature = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.#session.privateKey, prepared.message.slice()));
    const { signed } = ok(crypto.finishHostFillKey({ body: prepared.body, browser: this.browser, signature }));
    return { signed, filler };
  }

  /** An open request of this Chrome's: its signed key and grant in place of a plain key. */
  async request(run: string, more: Partial<SigninFrame> = {}, exp?: number): Promise<{ readonly frame: SigninFrame; readonly filler: FillKey }> {
    const { signed, filler } = await this.hostKey(run, exp);
    const { key: _plain, ...rest } = this.#vault.request(filler, more);
    return { frame: { ...rest, signed: encodeBase64url(signed), grant: encodeBase64url(this.grant) }, filler };
  }
}
