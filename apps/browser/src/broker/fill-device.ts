// A phone's side of a fill, for the box's end-to-end tests: what a full device seals for one fill to the fill key a box's offer named, as the
// crypto core seals it (the crypto objects spec, rules 125 to 127), from the same WebAssembly binding the box's filler opens it with.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { BoxFillOffer } from "@sylo/protocol/box/ops";

/** What the person chose: a login, with or without a username, or a code. */
export type FillContents =
  | { readonly kind: "login"; readonly username?: string; readonly password?: string }
  | { readonly kind: "code"; readonly code: string };

/** How long a seal lets the filler use it: rule 126 allows 10 minutes at most. */
const LIFE_MS = 5 * 60_000;

/** A device's seal for one offer of `run`'s, to the frame and page it named, in base64url as `fill` takes it; the key checked first. */
export async function deviceSeals(run: string): Promise<(offer: BoxFillOffer | undefined, contents: FillContents) => Promise<string>> {
  const device = SyloCrypto.instantiate(await loadModule(), { environment: "production" });
  return async (offer, contents) => {
    const key = decodeBase64url(offer?.key ?? "");
    const fill = decodeBase64url(offer?.fill ?? "");
    if (offer === undefined || key === undefined || fill === undefined) {
      throw new Error("no offer to seal for");
    }
    const checked = device.checkFillKey({ key, run });
    if (!checked.ok) {
      throw new Error(`the offer's key isn't the run's: ${checked.code}`);
    }
    const now = Date.now();
    const sealed = device.sealFill({ key, run, fill, contents: { ...contents, origins: [offer.origin], top: offer.top, exp: now + LIFE_MS }, now });
    if (!sealed.ok) {
      throw new Error(`the device sealed nothing: ${sealed.code}`);
    }
    return encodeBase64url(sealed.sealed);
  };
}
