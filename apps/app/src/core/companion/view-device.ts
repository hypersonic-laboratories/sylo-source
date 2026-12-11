// A browser's side of a sealed view of a task in the person's own Chrome (crypto objects spec, rules 207 and 287; client protocol, rule 766): the
// browser's web login holds no key of the person's, so its session key signs the offer under the web grant a full device made with `view` true, and
// the extension's key is taken from the `hands` grant the offer carries, after the browser has checked that grant against the chain it read from your
// Sylo and verified from its pin. The cloud can name no key: it can only withhold a grant, or offer the grant of another of the person's real Chromes.
import type { Result, SealedView, SyloCrypto, VerifiedIntent } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { SealedViewDevice } from "../browser/sealed.ts";
import { type HandsComputer, type Vouched, vouchedHands } from "../browser/sealed-device.ts";
import type { CompanionLogin } from "./login.ts";
import type { SessionKey } from "./session-key.ts";

/** How long an offer lives: a minute, well inside the two the core allows and the edge waits for the viewer's connection. */
const OFFER_LIFE_MS = 60_000;

export interface CompanionViewParts {
  /** The crypto core of this browser, or none where it couldn't open. */
  readonly crypto: () => Promise<SyloCrypto | undefined>;
  /** The kept login, whose grant the session key signs offers under. */
  readonly login: () => Promise<CompanionLogin | undefined>;
  /** The browser's session key, which signs the offer and nothing else (rule 206). */
  readonly key: () => Promise<SessionKey | undefined>;
  /**
   * This browser's check of a `hands` grant an offer carried, as rule 70 checks an intent in the reader role against the chain it verified from its pin
   * (reading newer heads from your Sylo when its chain doesn't list the signer yet). It holds no cancel records, so a grant cancelled and not yet run out
   * is not known to it, and the grant's life does not bound that: a `hands` grant lasts 180 days from the approvers of today and up to 3650 days (crypto
   * objects rule 264) from earlier ones. What is left is a server that offers the cancelled grant of a removed Chrome, together with someone who holds
   * that extension's session key; the honest server offers none. A check that can't be made answers a refusal, never a yes.
   */
  readonly verifyHands: (grant: Uint8Array, now: number) => Promise<Result<VerifiedIntent>>;
  readonly now?: () => number;
}

export function companionSealedView(parts: CompanionViewParts): SealedViewDevice {
  // The grants offers carried and this browser checked, by the host id they name. Memory only: each offer decides again.
  const vouched = new Map<string, Vouched>();
  const clock = parts.now ?? Date.now;
  const computerOf = (host: string): HandsComputer | undefined => {
    const checked = vouched.get(host);
    return checked !== undefined && checked.exp > clock() ? { label: checked.label, browser: checked.browser } : undefined;
  };
  return {
    accept: async (host, hands, now) => {
      vouched.delete(host);
      const grant = hands === undefined ? undefined : decodeBase64url(hands);
      if (grant === undefined) {
        return;
      }
      const vouch = vouchedHands(await parts.verifyHands(grant, now), host, now);
      if (vouch !== undefined) {
        vouched.set(host, vouch);
      }
    },
    computer: computerOf,
    forget: (host) => void vouched.delete(host),
    begin: async ({ view, run, host, now }) => {
      const computer = computerOf(host);
      const made = computer === undefined ? undefined : await signer(parts);
      const begun = computer === undefined || made === undefined ? undefined : made.crypto.beginView({ browser: computer.browser });
      if (made === undefined || begun === undefined || !begun.ok) {
        return undefined;
      }
      const offer = await signedOffer(made, begun.sealedView, { view, run, now });
      if (offer === undefined || "lacks" in offer) {
        begun.sealedView.drop();
        return offer;
      }
      return { sealed: begun.sealedView, offer };
    },
  };
}

/**
 * The offer for one view, made by the core and signed by the session key over the message the core returned, which the core checks before it gives the
 * offer out. A web grant made before a browser could watch carries no `view` (rule 287): the person signs in again, on a device that can write one.
 */
async function signedOffer(
  made: Signer,
  sealedView: SealedView,
  at: { readonly view: string; readonly run: string; readonly now: number },
): Promise<Uint8Array | { readonly lacks: "view" } | undefined> {
  const prepared = sealedView.offerPrepare({
    grant: made.grant,
    session: made.key.publicKey,
    account: made.account,
    view: at.view,
    run: at.run,
    at: at.now,
    exp: at.now + OFFER_LIFE_MS,
  });
  if (!prepared.ok) {
    return prepared.code === "wrong_audience" ? { lacks: "view" } : undefined;
  }
  const signature = await made.key.sign(prepared.message).catch(() => undefined);
  const finished = signature === undefined ? undefined : sealedView.offerFinish(signature);
  return finished?.ok === true ? finished.offer : undefined;
}

interface Signer {
  readonly crypto: SyloCrypto;
  readonly key: SessionKey;
  readonly grant: Uint8Array;
  readonly account: Uint8Array;
}

/** What signs and names an offer: the core, the session key, the web grant and the account it is for; none while any is missing. */
async function signer(parts: CompanionViewParts): Promise<Signer | undefined> {
  const [crypto, login, key] = await Promise.all([parts.crypto(), parts.login(), parts.key()]);
  const grant = login === undefined ? undefined : decodeBase64url(login.grant);
  const account = login === undefined ? undefined : decodeBase64url(login.account);
  return crypto === undefined || key === undefined || grant === undefined || account === undefined ? undefined : { crypto, key, grant, account };
}
