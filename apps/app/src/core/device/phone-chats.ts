// A phone's part in its person's chats (core/chats), as an open device gives it: what it keeps of them sealed, its account's own line borne out by its
// chain, the account's talk secrets opened in the crypto core, and the proofs its account's own object asks. No key and no secret leaves the core.
import type { AlertPerson, ChatLogPlace, ChatMessage, ChatRunPlace, KnownLine, SyloCrypto } from "@sylo/crypto";
import type { AlertCandidate } from "../notifications/alert-keys.ts";
import type { PinnedLine } from "../people/pin-history.ts";
import type { TalkNumber, TalkPublic } from "../people/talk-keys.ts";
import type { StoredItem } from "../vault/records.ts";

type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** The core's checks of what a chat gives, none of which takes a key of this device's. */
export type ChatChecks = Pick<
  SyloCrypto,
  "chatCardGood" | "chatRun" | "checkChatKeySet" | "decodeObject" | "directChat" | "verifyChatEntries" | "verifyChatRemoval"
>;

/** The account's newest talk card, which shows the core that the keys it signs and seals with are still the account's (crypto objects spec, rule 374). */
interface Newest {
  readonly newest: Uint8Array;
}

/**
 * What a talk record's secrets sign and seal in the core, each call refused unless `newest` is the card of these keys and the account's own chain bears it out
 * (the crypto objects spec, rules 374 and 378 to 382). A chat's secret that `makeKeySet` draws stays in the core with them.
 */
export interface TalkSeals {
  makeKeySet(
    input: Newest & {
      readonly chat: string;
      readonly epoch: number;
      readonly others: readonly Uint8Array[];
      readonly log: ChatLogPlace;
      readonly at: number;
    },
  ): Answer<{ readonly set: Uint8Array }>;
  sealMessage(
    input: Newest & {
      readonly chat: string;
      readonly epoch: number;
      readonly id: Uint8Array;
      readonly count: number;
      readonly prev: Uint8Array;
      readonly words: string;
      readonly reply?: Uint8Array;
      readonly seen: ChatRunPlace;
      readonly log: ChatLogPlace;
      readonly at: number;
    },
  ): Answer<{ readonly id: Uint8Array; readonly envelope: Uint8Array; readonly hash: Uint8Array }>;
  makeRemoval(input: Newest & { readonly chat: string; readonly id: Uint8Array; readonly at: number }): Answer<{ readonly removal: Uint8Array }>;
  makeCardEntries(
    input: Newest & {
      readonly chat: string;
      readonly log: ChatLogPlace;
      readonly brings: Uint8Array | null;
      readonly line: readonly Uint8Array[];
      readonly cut: ChatRunPlace;
      readonly other?: Uint8Array;
      readonly at: number;
    },
  ): Answer<{ readonly entries: readonly Uint8Array[] }>;
  makeAlert(
    input: Newest & { readonly chat: string; readonly id: Uint8Array; readonly words: string; readonly to: Uint8Array; readonly at: number },
  ): Answer<{ readonly alert: Uint8Array }>;
  /**
   * The alert secret of these keys with `people`, sealed to `alertPk`, the key the phone keeps for the code that draws alerts (rules 374 and 382): the one
   * form the secret leaves the core in (core/notifications/alert-keys.ts). `invalid_object` for someone there twice or a name no card has, `too_large` past 1,000.
   */
  sealAlertKeys(input: Newest & { readonly alertPk: Uint8Array; readonly people: readonly AlertPerson[] }): Answer<{ readonly sealed: Uint8Array }>;
}

/** The secrets of one talk record, open in the core until `drop`. */
export interface TalkSecretsOpen extends TalkSeals {
  readonly keys: TalkPublic;
  openKeySet(input: { readonly chat: string; readonly epoch: number; readonly set: Uint8Array; readonly card: Uint8Array }): Answer<object>;
  openMessage(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly from: Uint8Array;
    readonly id: Uint8Array;
    readonly envelope: Uint8Array;
    readonly card: Uint8Array;
  }): Answer<{ readonly message: ChatMessage; readonly signed?: Uint8Array }>;
  drop(): void;
}

export interface PhoneChats {
  /** This device's id: one that a lock-out made here put in its place has another. */
  readonly id: Uint8Array;
  readonly core: ChatChecks;
  account(): Uint8Array;
  sealChats(name: string, slot: string, plaintext: Uint8Array): Uint8Array | undefined;
  openChats(name: string, slot: string, envelope: Uint8Array): Uint8Array | undefined;
  /** How many lock-outs the account's own chain has. */
  rotations(): number;
  /** The public keys of a talk card of the account's own, where its own chain bears the card out (`verify_own_talk_card`, rule 376). */
  checkOwnCard(card: Uint8Array): TalkPublic | undefined;
  /** Whether the account's own chain says that its Sylo lives on a computer of the person's. */
  livesAtHome(): boolean;
  /** How far the account's own chain bears `statements` out, a line from its statement 0 (./borne-out.ts). */
  bornOut(statements: readonly Uint8Array[]): KnownLine | undefined;
  /** The secrets of one of the vault's `talk` records; undefined for one that doesn't open here. */
  openTalk(record: StoredItem): TalkSecretsOpen | undefined;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Uint8Array;
}

/** What this device gives its person's chats (core/chats/chats.ts), whichever of its keys and records they need. */
export interface ChatsSource {
  /** The phone's part, whoever can be reached; `none` for a device that has no part in chats or was removed, undefined while it doesn't open. */
  readonly phone: () => Promise<PhoneChats | "none" | undefined>;
  /** The same part while the app's session is its account's, undefined otherwise: what asks the account's own object. */
  readonly signer: () => Promise<PhoneChats | undefined>;
  /** The vault's live `talk` records; it throws when they can't be read. */
  readonly talkRecords: () => Promise<readonly StoredItem[]>;
  /** An account's line as the backend serves it, whole and unchecked; undefined with no answer. */
  readonly line: (account: Uint8Array) => Promise<readonly Uint8Array[] | undefined>;
  /** An account's newest talk card as the backend serves it, unchecked: `none` where it has none; undefined with no answer. */
  readonly talkCard: (account: Uint8Array) => Promise<Uint8Array | "none" | undefined>;
  /**
   * The talk card this device holds of a contact, which passed its check against the pin (core/people/contact-talk.ts): `none` where the account is no contact
   * of `me`'s; undefined while it can't be read.
   */
  readonly contactCard: (me: Uint8Array, contact: Uint8Array) => Promise<{ readonly card?: Uint8Array; readonly conflict: boolean } | "none" | undefined>;
  /** Whether the account's Sylo lives on a computer of the person's, as this device's own chain says it, whether or not it has a part in chats. */
  readonly livesAtHome: () => Promise<boolean | undefined>;
  /**
   * The account `me`'s contacts as this device holds them, for the alert keys of its chats (core/notifications/alert-keys.ts): each one's name, the card held of
   * them and the identity of the pin kept of them; and whom the person blocked, as base64url ids. Undefined while they can't be read. Left out where the
   * build opens no alerts.
   */
  readonly alertPeople?: (me: Uint8Array) => Promise<{ readonly candidates: readonly AlertCandidate[]; readonly blocked: ReadonlySet<string> } | undefined>;
  /** Where the account `me`'s pins of a contact have stood on this device, oldest line first. */
  readonly pins: (me: Uint8Array, contact: Uint8Array) => Promise<readonly PinnedLine[]>;
  /**
   * The account `me`'s newest talk card that its chats may not all have yet, as this device noted it (core/people/talk-owed.ts): undefined when they all
   * have it, or there is none. It throws when the note can't be read. The note outlives the app, so the work the chats spec's rule 18 owes isn't lost.
   */
  readonly cardOwed: (me: Uint8Array) => Promise<TalkNumber | undefined>;
  /** Notes that every chat of `me`'s list has an own entry with the card `number`, or a newer one: it is owed no more. */
  readonly cardInChats: (me: Uint8Array, number: TalkNumber) => Promise<void>;
  /** Tells `listener` each time a look at the account's talk keys ended, after which another card may be owed; gives what stops it. */
  readonly cardLooked: (listener: () => void) => () => void;
  readonly edgeOrigin: string;
}
