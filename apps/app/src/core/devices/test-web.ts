// For tests only: a browser's key page joining as a web device (crypto objects spec, rules 246, 253 and 254), as the crypto core sees it. WebCrypto's
// P-256 keys stand in for the browser's two keys and a passkey's assertion is made as a key page's authenticator makes one: user present and
// verified, with the backup-eligible and backup-state flags as the caller says (rule 249), on staging's key page origin.
import type { Pairing, SyloCrypto, TapeMap } from "@sylo/crypto";
import { STAGING_KEY_PAGE, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";

const subtle = globalThis.crypto.subtle;
const encoder = new TextEncoder();
export const KEY_PAGE_ORIGIN = STAGING_KEY_PAGE;
export const KEY_PAGE_RP = STAGING_PASSKEY_DOMAIN;
/** Rule 251: a joiner offers its clock plus 29 days. */
export const WEB_UNTIL_MS = 2_505_600_000;

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

export async function p256(): Promise<{ readonly privateKey: CryptoKey; readonly pk: Uint8Array }> {
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair;
  return { privateKey: pair.privateKey, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) };
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest("SHA-256", data.slice()));
}

/** What the authenticator makes for `challenge`: UP and UV set, BE and BS as asked. */
export async function assertion(privateKey: CryptoKey, challenge: string, flags: { readonly be: boolean; readonly bs: boolean }, origin = KEY_PAGE_ORIGIN) {
  const byte = 0x05 | (flags.be ? 0x08 : 0) | (flags.bs ? 0x10 : 0);
  const ad = Uint8Array.of(...(await sha256(encoder.encode(KEY_PAGE_RP))), byte, 0, 0, 0, 0);
  const cd = encoder.encode(JSON.stringify({ type: "webauthn.get", challenge, origin }));
  const message = Uint8Array.of(...ad, ...(await sha256(cd)));
  const sig = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, message));
  return { sig, ad, cd };
}

export interface WebOfferInput {
  readonly label: string;
  readonly scopes: readonly string[];
  readonly now: number;
  readonly be: boolean;
  readonly bs: boolean;
}

/** The browser's join and offer for the pairing `made` (made by `browser.createPairing`, handshake finished): the box to relay and the entry it lists. */
export async function webOffered(made: Pairing, input: WebOfferInput): Promise<{ readonly box: Uint8Array; readonly entry: TapeMap }> {
  const [background, passkey] = [await p256(), await p256()];
  const join = made.webJoin({ background: background.pk, passkey: passkey.pk, scopes: input.scopes, until: input.now + WEB_UNTIL_MS });
  if (!join.ok) {
    throw new Error(`web_join: ${join.code}`);
  }
  const signed = await assertion(passkey.privateKey, join.challenge, input);
  const offered = made.webOffer({ label: input.label, signed });
  if (!offered.ok) {
    throw new Error(`web_offer: ${offered.code}`);
  }
  return { box: offered.box, entry: offered.entry };
}

export function browserOf(crypto: SyloCrypto, exp: number) {
  return crypto.createPairing({ kind: "device", me: "joiner", exp });
}
