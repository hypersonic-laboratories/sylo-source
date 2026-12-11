// The fill key of a paired extension's task, signed by its session key before it leaves the extension (crypto objects spec, rules 205 and 206).
// The person's phone seals a login to a key only when it checks, against the hands grant it signed, that the extension's own key signed it for
// this task, so nothing between the extension and the phone, the edge included, can put another key in its place. The core makes the bytes the
// session key signs and finishes the signed key; nothing here signs or checks anything itself.
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { Filler } from "../../browser/src/broker/filler.ts";
import { ACCOUNT_KEY, type LinkStore, readStoredLink } from "./link.ts";
import type { OwnAddress } from "./pair-build.ts";
import type { HostKeyMaker } from "./runtime.ts";

/**
 * How long a signed key stands: as long as a sign-in request may wait for its task, which is not a clock of ten minutes but the person's time away (a day
 * at most). The phone refuses one that ends past the grant or more than a day ahead, so it stands an hour short of that, for the two clocks.
 */
export const SIGNED_KEY_MS = 23 * 3_600_000;

/** The session key as signing needs it: its public key (65 bytes) and WebCrypto's ECDSA signature over a message. */
export interface Signing {
  readonly publicKey: Uint8Array;
  sign(message: Uint8Array): Promise<Uint8Array>;
}

export function hostKeyMaker(input: {
  readonly store: LinkStore;
  readonly own: readonly OwnAddress[];
  sessionKey(): Promise<Signing | undefined>;
  now(): number;
}): HostKeyMaker {
  return async (run, filler: Pick<Filler<never>, "signedKey">) => {
    // A link another build made is none: its grant is not signed for.
    const link = await readStoredLink(input.store, input.own);
    if (link?.grant === undefined) {
      // A development link holds no grant: its keys go as the box makes them.
      return undefined;
    }
    const stored = (await input.store.get([ACCOUNT_KEY]))[ACCOUNT_KEY];
    const account = typeof stored === "string" ? decodeBase64url(stored) : undefined;
    const grant = decodeBase64url(link.hostId);
    const key = await input.sessionKey();
    if (account === undefined || grant === undefined || key === undefined) {
      throw new Error("no_grant");
    }
    const exp = Math.min(input.now() + SIGNED_KEY_MS, link.exp ?? Number.POSITIVE_INFINITY);
    const signed = await filler.signedKey(run, { account, grant, browser: key.publicKey, exp }, (message) => key.sign(message));
    if (signed === undefined || !signed.ok) {
      throw new Error(signed?.code ?? "no_key");
    }
    return { signed: signed.signed, grant: link.grant };
  };
}
