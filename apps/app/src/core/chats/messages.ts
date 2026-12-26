// What a device holds of a chat's messages, and what becomes of each on the screen (the chats spec, rules 21, 23 and 25).
import type { ChatRunPlace } from "@sylo/crypto";
import type { TalkNumber } from "../people/talk-keys.ts";

/** What this device made of a message's envelope. */
export type MessageBody =
  /** It opened, its signature is that of the card it names, and it names the log entry its row does. */
  | {
      readonly kind: "opened";
      readonly words: string;
      readonly reply?: Uint8Array;
      /** When it was written, by its sender's clock. */
      readonly said: number;
      readonly count: number;
      readonly prev: Uint8Array;
      readonly seen: ChatRunPlace;
      /**
       * The signed message as it opened: what a report carries, with the person's okay (the chats spec, rule 35). Kept here only, in the sealed store with
       * its words, and gone with them when it is taken back. None for one an older build opened, which can't be sent.
       */
      readonly signed?: Uint8Array;
    }
  /** It wasn't opened yet: the log entry it names isn't here, or its key set isn't; or the set there is didn't open (`shut`). */
  | { readonly kind: "closed"; readonly envelope: Uint8Array; readonly shut: boolean }
  /** It never counts. `over`: a reading for a cut goes on past it (rule 18), as its signature failed or it names another log entry than its row. */
  | { readonly kind: "failed"; readonly over: boolean }
  /** It opened, in a form a later build reads. */
  | { readonly kind: "unknown"; readonly envelope: Uint8Array }
  /** Its sender took it back, with a removal that passed. */
  | { readonly kind: "removed" }
  /** Its envelope is gone. */
  | { readonly kind: "gone" };

/** One message of the chat, in its place on the device's own chain of running hashes. */
export interface HeldMessage extends ChatRunPlace {
  readonly id: Uint8Array;
  /** When the chat took it, by the chat's clock. */
  readonly at: number;
  /** The SHA-256 of its envelope. */
  readonly hash: Uint8Array;
  readonly mine: boolean;
  readonly card: TalkNumber;
  /** The sender's count and the epoch and the log entry, as its row says them. */
  readonly count: number;
  readonly epoch: number;
  readonly log: number;
  readonly body: MessageBody;
  /** A removal that didn't pass by the log as it is: it takes nothing away, and is tried again with each entry that comes. */
  readonly removal?: Uint8Array;
}

/**
 * What stands in a message's place (rule 23). With its words: `gap`, a message of the same person's is missing before it, and `differs`, what its sender
 * had seen isn't what this device has. `later`: this device can't check it yet. `unchecked`: it couldn't be checked, `line` when its person's line can't
 * be borne out here, which is said once for all that follow one another. `gone`: a message this device doesn't have, of an account that is deleted.
 * `hidden`: it came while the two weren't linked, and nothing stands there.
 */
export type Shown =
  | { readonly as: "words"; readonly words: string; readonly reply?: Uint8Array; readonly gap: boolean; readonly differs: boolean }
  | { readonly as: "unchecked"; readonly line: boolean }
  | { readonly as: "later" | "missing" | "unknown" | "removed" | "gone" | "hidden" };

/** A row as a chat's object gives it, its bytes read. */
export interface MessageRow extends Omit<HeldMessage, "body"> {
  readonly envelope?: Uint8Array;
}
