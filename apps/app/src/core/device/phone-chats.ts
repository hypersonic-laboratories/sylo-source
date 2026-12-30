// A phone's part in its person's chats (core/chats), as an open device gives it: what it keeps of them sealed, its account's own line borne out by its
// chain, the account's talk secrets opened in the crypto core, and the proofs its account's own object asks. No key and no secret leaves the core.
//
// Every call that takes a secret (a seal, an open, a signature, a request proof) answers by a promise. A phone's native core and the desktop's answer at once,
// so theirs are promises already settled; a browser's keys live in the key page, a frame of another origin that answers only by `postMessage`. The checks,
// which take no key of this device's, stay as they are.
import type { AlertGroup, AlertPerson, ChatLogPlace, ChatMessage, ChatRunPlace, GroupHash, GroupName, GroupNames, KnownLine, SyloCrypto } from "@sylo/crypto";
import type { AlertCandidate } from "../notifications/alert-keys.ts";
import type { PinnedLine } from "../people/pin-history.ts";
import type { TalkNumber, TalkPublic } from "../people/talk-keys.ts";
import type { StoredItem } from "../vault/records.ts";

type Answer<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };
/** The core's answer to a call that takes a secret, once it comes. */
type Answered<T> = Promise<Answer<T>>;

/** The core's checks of what a chat gives, none of which takes a key of this device's. */
export type ChatChecks = Pick<
  SyloCrypto,
  "chatCardGood" | "chatRun" | "checkChatKeySet" | "decodeObject" | "directChat" | "verifyChatEntries" | "verifyChatRemoval"
> &
  Partial<Pick<SyloCrypto, "decodeCbor" | "verifyGroupLog" | "verifyPerson">>;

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
  ): Answered<{ readonly set: Uint8Array }>;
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
  ): Answered<{ readonly id: Uint8Array; readonly envelope: Uint8Array; readonly hash: Uint8Array }>;
  makeRemoval(input: Newest & { readonly chat: string; readonly id: Uint8Array; readonly at: number }): Answered<{ readonly removal: Uint8Array }>;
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
  ): Answered<{ readonly entries: readonly Uint8Array[] }>;
  makeAlert(
    input: Newest & { readonly chat: string; readonly id: Uint8Array; readonly words: string; readonly to: Uint8Array; readonly at: number },
  ): Answered<{ readonly alert: Uint8Array }>;
  /**
   * The alert secret of these keys with `people`, sealed to `alertPk`, the key the phone keeps for the code that draws alerts (rules 374 and 382): the one
   * form the secret leaves the core in (core/notifications/alert-keys.ts). `invalid_object` for someone there twice or a name no card has, `too_large` past 1,000.
   */
  sealAlertKeys(
    input: Newest & { readonly alertPk: Uint8Array; readonly people: readonly AlertPerson[]; readonly groups?: readonly AlertGroup[] },
  ): Answered<{ readonly sealed: Uint8Array }>;
}

/** A group's set (rule 386): whom it leaves out, the earlier epochs' secrets it hands on, and the names it carries. */
export interface GroupSetMaking {
  readonly out: readonly { readonly account: Uint8Array; readonly n: number; readonly id: Uint8Array }[];
  readonly missed: readonly { readonly account: Uint8Array; readonly epoch: number }[];
  readonly names: GroupNames;
}

/**
 * What a talk record's secrets do in a group (the crypto objects spec, rules 384 to 388), on a core of change `groups` (version 6) alone. The join key an invite's
 * box gives, and each epoch's secret, stay in the core.
 */
export interface TalkGroupSeals {
  makeGroup(
    input: Newest & { readonly chat: string; readonly line: readonly Uint8Array[]; readonly name: string; readonly me: string; readonly at: number },
  ): Answered<{ readonly entries: readonly Uint8Array[]; readonly set: Uint8Array; readonly salt: Uint8Array; readonly meSalt: Uint8Array }>;
  makeMemberEntry(
    input: Newest & {
      readonly chat: string;
      readonly log: ChatLogPlace;
      readonly kind: "invite" | "join" | "decline" | "leave" | "remove" | "admin" | "rename" | "name";
      readonly of: Uint8Array;
      readonly epoch?: number;
      readonly first?: Uint8Array;
      readonly card?: Uint8Array;
      readonly group?: { readonly name: string; readonly salt?: Uint8Array; readonly n: number };
      readonly me?: string;
      readonly invite?: number;
      readonly at: number;
    },
  ): Answered<{ readonly entry: Uint8Array; readonly salt: Uint8Array | null }>;
  makeGroupKeySet(
    input: Newest & {
      readonly chat: string;
      readonly epoch: number;
      readonly others: readonly Uint8Array[];
      readonly log: ChatLogPlace;
      readonly at: number;
      readonly group: GroupSetMaking;
    },
  ): Answered<{ readonly set: Uint8Array }>;
  openGroupKeySet(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly set: Uint8Array;
    readonly card: Uint8Array;
    readonly checks: readonly { readonly epoch: number; readonly check: Uint8Array }[];
  }): Answered<object>;
  sealGroupMessage(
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
      readonly mentions?: readonly Uint8Array[];
    },
  ): Answered<{ readonly id: Uint8Array; readonly envelope: Uint8Array; readonly hash: Uint8Array }>;
  /** A group's alert (crypto objects rule 388; the chats spec, rule 50): the body once, and a part for each of `to`, in its order. */
  makeGroupAlert(
    input: Newest & {
      readonly chat: string;
      readonly id: Uint8Array;
      readonly words: string;
      readonly to: readonly Uint8Array[];
      readonly at: number;
    },
  ): Answered<{ readonly body: Uint8Array; readonly parts: readonly { readonly account: Uint8Array; readonly part: Uint8Array }[] }>;
  openInvite(input: { readonly chat: string; readonly invite: number; readonly box: Uint8Array; readonly named: GroupHash }): Answered<GroupName>;
  openGroupName(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly set: Uint8Array;
    readonly card: Uint8Array;
    readonly named: GroupHash;
    readonly people: readonly { readonly account: Uint8Array; readonly name: GroupHash }[];
  }): Answered<GroupNames>;
  openMemberName(input: {
    readonly chat: string;
    readonly account: Uint8Array;
    readonly n: number;
    readonly sealed: Uint8Array;
    readonly me: Uint8Array;
    readonly epoch: number;
    readonly invite?: number;
  }): Answered<{ readonly name: string; readonly salt: Uint8Array }>;
}

/** The secrets of one talk record, open in the core until `drop`. */
export interface TalkSecretsOpen extends TalkSeals {
  readonly keys: TalkPublic;
  openKeySet(input: { readonly chat: string; readonly epoch: number; readonly set: Uint8Array; readonly card: Uint8Array }): Answered<object>;
  openMessage(input: {
    readonly chat: string;
    readonly epoch: number;
    readonly from: Uint8Array;
    readonly id: Uint8Array;
    readonly envelope: Uint8Array;
    readonly card: Uint8Array;
  }): Answered<{ readonly message: ChatMessage; readonly signed?: Uint8Array }>;
  /** A group's calls, where the core knows groups. */
  readonly group?: TalkGroupSeals;
  drop(): void;
}

export interface PhoneChats {
  /** This device's id: one that a lock-out made here put in its place has another. */
  readonly id: Uint8Array;
  readonly core: ChatChecks;
  account(): Uint8Array;
  sealChats(name: string, slot: string, plaintext: Uint8Array): Promise<Uint8Array | undefined>;
  openChats(name: string, slot: string, envelope: Uint8Array): Promise<Uint8Array | undefined>;
  /** How many lock-outs the account's own chain has. */
  rotations(): number;
  /**
   * The public keys of a talk card of the account's own, where its own chain bears the card out (`verify_own_talk_card`, rule 376). A browser's keys have no
   * `apk` (crypto objects rule 390): its talk handles' `apk` is empty, and they match a card by its number, `pk` and `spk` (core/chats/key-ring.ts `sameKeys`).
   */
  checkOwnCard(card: Uint8Array): TalkPublic | undefined;
  /**
   * Whether the keys refused a make for a card older than the account's newest since this was last asked: a browser's key page fetches the newest card itself
   * (client protocol rule 1176), and the card is then read again. A phone's and the desktop's core sign under the card they are given, and have none.
   */
  cardMoved?(): boolean;
  /** Whether the core knows groups (the crypto objects spec, change `groups`): a device lists them only then (the chats spec, rule 53). */
  readonly groups?: boolean;
  /** Whether the account's own chain says that its Sylo lives on a computer of the person's. */
  livesAtHome(): boolean;
  /** How far the account's own chain bears `statements` out, a line from its statement 0 (./borne-out.ts). */
  bornOut(statements: readonly Uint8Array[]): KnownLine | undefined;
  /** The secrets of one of the vault's `talk` records; undefined for one that doesn't open here. */
  openTalk(record: StoredItem): Promise<TalkSecretsOpen | undefined>;
  requestProof(request: { readonly method: string; readonly target: string; readonly body: Uint8Array; readonly account: Uint8Array }): Promise<Uint8Array>;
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
  /**
   * Where this device's keys are held apart from the app and can lock (a browser's key page, client protocol rule 917): whether they are locked now, and word
   * of each change. At a lock the chats drop all they opened and show none; at an unlock they begin again (the chats spec, rule 55.2). None on a phone.
   */
  readonly keys?: { isLocked(): boolean; subscribe(listener: () => void): () => void };
  /**
   * False on a device that starts no chat, makes no group, invites nobody and joins nothing (a browser: the chats spec, rule 55.4): it reads, sends, takes
   * back, marks read, mutes and hides in chats whose log already has its person's entry, and the engine refuses the rest.
   */
  readonly startsChats?: false;
  readonly edgeOrigin: string;
}
