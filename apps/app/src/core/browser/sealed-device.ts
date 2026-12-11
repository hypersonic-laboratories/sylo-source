// This device's side of a sealed view (see sealed.ts): the one-time key is made in the core, and the offer naming it and the extension's key is
// signed with the device's background key, so watching or taking over the person's own Chrome asks nobody (crypto objects spec, rule 207). The
// extension's key is one this device took from a `hands` grant it verified itself against its own chain, whichever full device signed it, never one
// the cloud says: a grant the server carries in the offer is a document to check, not a key to trust.
import type { Result, SyloCrypto, VerifiedIntent } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Keyholder } from "../device/keyholder.ts";
import type { SealedViewDevice } from "./sealed.ts";

/** How long an offer lives: a minute, well inside the two the core allows and the edge waits for the viewer's connection. */
const OFFER_LIFE_MS = 60_000;
const P256_PUBLIC_BYTES = 65;

/** A `hands` grant this device verified: the computer the person named and the extension's session key (65 bytes). */
export interface HandsComputer {
  readonly label: string;
  readonly browser: Uint8Array;
}

export interface SealedDeviceParts {
  readonly crypto: SyloCrypto;
  readonly keyholder: Keyholder;
  /** The account's id, as the head the device signs under names it. */
  readonly account: Uint8Array;
  /**
   * The computer a host id names, among the `hands` grants this device made and verified (unexpired, not ended); undefined for a host that is
   * none. The cloud says which host a run is on, by the id of the grant that Chrome was paired under, and nothing more: it can name no key.
   */
  readonly computer: (host: string) => HandsComputer | undefined;
  /** Drops the grant of that id from the ones kept (a computer the person removed). */
  readonly forget: (host: string) => void;
  /**
   * This device's check of a `hands` grant an offer carried, as rule 70 checks an intent in the reader role (its signer a key of a full device this
   * device's own chain lists), against the cancel records this device keeps and its clock. A device that cannot say (its chain or its cancel
   * records not read yet) answers a refusal; it never answers yes. Absent, no grant an offer carries is taken.
   */
  readonly verifyHands?: (grant: Uint8Array, now: number) => Result<VerifiedIntent>;
  /** The name the person gave that Chrome, which wins over the one its grant was signed with. */
  readonly named?: (host: string) => string | undefined;
  /** The clock; the system's when absent. */
  readonly now?: () => number;
}

/** What a checked grant is worth: the computer it names, and until when. */
export interface Vouched extends HandsComputer {
  readonly exp: number;
}

/**
 * What a hands grant this device verified is worth for `host`, or nothing: only a hands grant names a Chrome's key, and it is the grant of the host
 * this run works on, never another real Chrome of the same person's.
 */
export function vouchedHands(verified: Result<VerifiedIntent>, host: string, now: number): Vouched | undefined {
  if (!verified.ok) {
    return undefined;
  }
  const intent = verified;
  if (
    intent.kind !== "hands" ||
    intent.browser === null ||
    intent.browser.length !== P256_PUBLIC_BYTES ||
    encodeBase64url(intent.id) !== host ||
    intent.exp <= now
  ) {
    return undefined;
  }
  return { label: intent.label ?? "Chrome", browser: intent.browser, exp: intent.exp };
}

export function sealedViewDevice(parts: SealedDeviceParts): SealedViewDevice {
  // The grants offers carried and this device checked, by the host id they name. Memory only: each offer decides again, and a refused one removes
  // what an earlier offer for the same host left, so a grant cancelled or run out meanwhile is not used on.
  const vouched = new Map<string, Vouched>();
  const clock = parts.now ?? Date.now;
  const computerOf = (host: string): HandsComputer | undefined => {
    const checked = vouched.get(host);
    if (checked !== undefined && checked.exp > clock()) {
      return { label: parts.named?.(host) ?? checked.label, browser: checked.browser };
    }
    return parts.computer(host);
  };
  return {
    accept: (host, hands, now) => {
      vouched.delete(host);
      const grant = hands === undefined ? undefined : decodeBase64url(hands);
      const verified = grant === undefined ? undefined : parts.verifyHands?.(grant, now);
      const vouch = verified === undefined ? undefined : vouchedHands(verified, host, now);
      if (vouch !== undefined) {
        vouched.set(host, vouch);
      }
    },
    begin: async ({ view, run, host, now }) => {
      const computer = computerOf(host);
      // The key the offer is for is the grant's that the host id names: a host that is none of this device's grants gets no offer.
      if (computer === undefined) {
        return undefined;
      }
      const begun = parts.crypto.beginView({ browser: computer.browser });
      if (!begun.ok) {
        return undefined;
      }
      // The background key, which the cloud can't use and the person isn't asked for: the picture stays sealed between this device and the
      // extension all the same.
      const signed = parts.keyholder.background("view-offer", {
        account: parts.account,
        view,
        run,
        browser: begun.browser,
        pk: begun.pk,
        at: now,
        exp: now + OFFER_LIFE_MS,
      });
      if (!signed.ok || !begun.sealedView.offered(signed.signed).ok) {
        begun.sealedView.drop();
        return undefined;
      }
      return { sealed: begun.sealedView, offer: signed.signed };
    },
    computer: computerOf,
    forget: (host) => {
      vouched.delete(host);
      parts.forget(host);
    },
  };
}
