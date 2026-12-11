// What the card store asks of this device's keys (crypto objects spec, rules 148 to 161): the crypto core's card operations and the phone's
// biometric key, behind one seam that core/device/app-device.ts implements and the tests stand in for. The core seals, opens, makes the
// purchase's action object, holds the card's code and sends the card; TypeScript hands over what the person typed once and moves bytes.
import type { CardAddress, CardBrand, CardContents, CardItem, CardLabels, CardPaid, PausedRequest, PaymentRequest } from "@sylo/crypto";
import type { Recogniser } from "@sylo/protocol/box/recognisers";
import type { Answer, BiometricCheck, PresenceClass, ProvenRequest } from "./keys.ts";

export type { CardAddress, CardBrand, CardContents, CardItem, CardLabels, CardPaid, PausedRequest, PaymentRequest };

/** A card's `vault` record: its id and the version it is sealed as (rules 121 and 148). */
export interface CardRecord {
  readonly id: string;
  readonly version: number;
}

/** The code the person typed for one purchase, held in the core (rule 161): the one send uses it up; dropping it before then wipes it. */
export interface HeldCode {
  drop(): void;
}

/**
 * How the purchase's approval went (rule 154): signed with the presence key, or why not: the person dismissed the check, this device has no
 * check now, or the core refused, with its code.
 */
export type PurchaseSigned =
  | { readonly ok: true; readonly approval: Uint8Array }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" }
  | { readonly ok: false; readonly reason: "refused"; readonly code: string };

/** What sending the card takes besides its record (rules 158 and 161): the approval, its action, the code held, the recogniser, the request. */
export interface CardSend {
  readonly action: Uint8Array;
  readonly approval: Uint8Array;
  readonly code: HeldCode;
  readonly recogniser: Recogniser;
  readonly request: PausedRequest;
  readonly now: number;
}

export interface CardKeys {
  /** A version of a card's record sealed as a vault item of the kind `card` (rule 148); `id` null for a new record, whose id the core makes. */
  sealCard(input: {
    readonly id: string | null;
    readonly version: number;
    readonly contents: CardContents;
    readonly now: number;
  }): Answer<{ readonly envelope: Uint8Array; readonly id: string }>;
  /** A card's labels alone (rule 150): its number and address wiped in the core. What the card list and the payment card are built from. */
  openCardLabels(record: CardRecord, seen: number | undefined, envelope: Uint8Array): Answer<{ readonly labels: CardLabels }>;
  /** A card opened whole, for the person to see it on this device alone (rule 150). */
  openCard(record: CardRecord, seen: number | undefined, envelope: Uint8Array): Answer<{ readonly item: CardItem }>;
  /** The purchase's action object, made on the device from the request and the card picked (its record's id), with its id (rule 154). */
  cardAction(input: {
    readonly request: PaymentRequest;
    readonly card: string;
    readonly exp: number;
  }): Answer<{ readonly action: Uint8Array; readonly id: Uint8Array }>;
  /** An approval of the action whose id is `id`, for one payment until `exp`, signed with the presence key after its check (rule 154). */
  approvePurchase(input: { readonly id: Uint8Array; readonly exp: number; readonly prompt: string }): Promise<PurchaseSigned>;
  /** The code the person typed, taken into the core at their yes (rule 161). Throws where this device's core holds none. */
  holdCode(code: string): HeldCode;
  /** The card sent from the core's own HTTPS client to the approval's host (rules 158 to 161), off the JavaScript thread: the code used up as
   * the call is made, whatever it settles to. */
  payWithCard(input: CardSend & { readonly record: CardRecord; readonly seen: number | undefined; readonly envelope: Uint8Array }): Promise<Answer<CardPaid>>;
  /** Whether this device's core can send a card: a phone's platform device, never a dev device or the web's module. */
  sendsCards(): boolean;
  requestProof(request: ProvenRequest): Uint8Array;
  account(): Uint8Array;
  /** Who holds this device's signing keys: the phone's hardware (`platform`) or the core, in software (`dev`): software keys ask nobody. */
  family(): "platform" | "dev";
  presence(): PresenceClass;
  checkBiometric(prompt: string): Promise<BiometricCheck>;
  /** The phone's own check through the passcode key, for showing a number on the person's screen; see VaultKeys. */
  checkCredential?(prompt: string): Promise<BiometricCheck>;
}
