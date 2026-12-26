// What the screens see of the person's chats with other people: the list, one chat, and what a person can do in them. Every state here says when it is what,
// and none has a word for the person in it: the screens write those (the ones in quotes are the design's). A person is named by their account id (base64url),
// which is their contact's too, so the name and the photo come from there (core/people/people.ts).
//
// The hooks are in ./use-chats.ts. ./example-chats.ts serves every state from fixed examples, for tests and for looking at the screens.

/** The longest message, in characters as `[...words].length` counts them (crypto objects spec, rule 379). */
export const MOST_WORDS = 4000;

/**
 * How the chats stand on this phone.
 * - `starting`: nothing is known yet, for a moment after the app starts. Draw nothing for it.
 * - `open`: the list is what `ChatsView` says.
 * - `shut`: what this phone keeps of them doesn't open just now, as before the phone was first unlocked. It is tried again by itself.
 * - `update`: this app can't keep chats on this phone. A newer one may.
 * - `closed`: there are no chats where this app is signed in. The list isn't there at all.
 */
export type ChatsStand = "starting" | "open" | "shut" | "update" | "closed";

/**
 * What becomes of a message of the person's own.
 * - `sending`: it is on its way.
 * - `waiting`: it can't go now, and goes by itself when it can: nobody answers, the other person can't get messages, or the person's own chats wait.
 * - `sent`: the chat has it. Said of the newest own message alone, and only while nothing of the person's own comes after it. Nobody is told who read what.
 * - `failed`: it didn't go, and won't by itself: "Not sent." and "Try again" (`OneChat.retry`), the second only while the person may write.
 */
export type OwnState = "sending" | "waiting" | "sent" | "failed";

/**
 * A chat's last line in the list.
 * - `words`: the newest message, with `state` for one of the person's own that hasn't gone yet.
 * - `unread_here`: this phone hasn't read the newest message yet, so there is only who wrote it and when.
 * - `removed`: whoever wrote the newest message took it back.
 * - `update`: only a newer app can show it.
 * - `unchecked`: it couldn't be checked, or not yet.
 */
export type LastLine =
  | { readonly as: "words"; readonly mine: boolean; readonly words: string; readonly state?: Exclude<OwnState, "sent"> }
  | { readonly as: "unread_here" | "removed" | "update" | "unchecked"; readonly mine: boolean };

/** One chat in the list. */
export interface ListedChat {
  /** The other person. There is one chat with each, so it is the row's key too. */
  readonly account: string;
  readonly last: LastLine;
  /** When the last line was written, in ms. */
  readonly at: number;
  /** The other person's messages after the place the person read up to, on whichever of their phones. */
  readonly unread: number;
  /** It rings no bell, and its number is grey and counts for no badge. */
  readonly muted: boolean;
}

export interface ChatsView {
  readonly stand: ChatsStand;
  /** The chats to show, the newest first. Until `isRead` they are as this phone kept them, which is shown all the same. */
  readonly shown: readonly ListedChat[];
  /** The chats the person took off the list, the newest first. Each comes back with `setHidden(account, false)`. */
  readonly hidden: readonly ListedChat[];
  /** The list was read since the app started: with nothing in `shown`, there are no chats yet. */
  readonly isRead: boolean;
  /** What the app's badge counts: the unread messages of every chat shown that isn't muted. */
  readonly unread: number;
  /**
   * How many messages wait to be sent, over all chats, and of the person's own taken back that the chat doesn't have yet. Signing out loses them, so it says so
   * first. Undefined while this phone can't say (`shut`).
   */
  readonly unsent: number | undefined;
}

/** The message another one answers. `words` is left out where that message isn't on this phone, was taken back or can't be shown. */
export interface Answered {
  readonly key: string;
  readonly mine: boolean;
  readonly words?: string;
}

/** A message with its words. */
export interface WordsRow {
  readonly is: "words";
  /** Names the row for as long as it is there, through every state of it. */
  readonly key: string;
  readonly mine: boolean;
  /** When the chat took it, or when it was written for one that hasn't gone, in ms. */
  readonly at: number;
  readonly words: string;
  readonly answers?: Answered;
  /** For the person's own alone, and none for one that is simply there. */
  readonly state?: OwnState;
}

/**
 * What stands in a message's place when its words can't.
 * - `later`: "Can't check this message yet". It is tried again by itself, and becomes one of the others.
 * - `unchecked`: "This message couldn't be checked", for good. `many`: it stands for several that follow one another.
 * - `update`: "Update Sylo to see this message".
 * - `removed`: whoever wrote it took it back.
 */
export interface PlaceRow {
  readonly is: "later" | "unchecked" | "update" | "removed";
  readonly key: string;
  readonly mine: boolean;
  readonly at: number;
  readonly many?: boolean;
}

/**
 * A quiet line between two messages.
 * - `missing`: "A message from Sam is missing". It stands once for all that are missing there. `mine`: they are the person's own.
 * - `differs`: "You and Sam may not see the same messages", under the message that shows it. The chat goes on.
 */
export interface QuietRow {
  readonly is: "missing" | "differs";
  readonly key: string;
  readonly mine: boolean;
}

export type ChatRow = WordsRow | PlaceRow | QuietRow;

/**
 * Why nothing may be written.
 * - `link_again`: "Link with Sam again to go on", with a new invite: they started over, or their keys aren't the ones known.
 * - `not_connected`: "Sam isn't connected any more", after a removal or a block by either, or when their account is gone. What is there can be read.
 * - `closed`: "This chat was closed".
 * - `broken`: "Something in this chat doesn't match. Don't trust what's new.", with Report. It stays so.
 * - `update`: only a newer app can go on in it.
 * - `shut`: the phone can't open what it keeps of it just now. It is tried again by itself.
 */
export type WhyNot = "link_again" | "not_connected" | "closed" | "broken" | "update" | "shut";

/**
 * Whether the person may write. With `waits` they may, and what they write goes by itself later.
 * - `for_them`: "Sam can't get messages right now".
 * - `for_computer`: "Your chats wait while your Sylo lives on your computer".
 */
export type Writing = { readonly may: true; readonly waits?: "for_them" | "for_computer" } | { readonly may: false; readonly why: WhyNot };

export interface OneChatView {
  /** What is on the screen, the oldest first. It begins with the newest messages, and grows at the start with `older`. */
  readonly rows: readonly ChatRow[];
  /** The chat is known to have nothing in it: "Say hi to Jo". While that isn't known, `rows` is empty and this is false. */
  readonly isEmpty: boolean;
  /** What is before the first row: `none`, nothing; `more`, what `older` brings; or `reading`, it is being brought. */
  readonly before: "none" | "more" | "reading";
  /** Nobody answers just now. What was kept is shown, and what is written waits. */
  readonly isOffline: boolean;
  readonly writing: Writing;
}

/** How many messages before the reported one a report may carry (the people spec, rule 49; the chats spec, rule 35). */
export const BEFORE_REPORTED = 20;

/** A message as a report would carry it, and as the person is shown it first: whose, when the chat took it, its words, and the signed message that goes. */
export interface ReportedMessage {
  readonly seq: number;
  readonly mine: boolean;
  readonly at: number;
  readonly words: string;
  readonly signed: Uint8Array;
}

/**
 * What a report from a chat may carry with the person's okay (the chats spec, rule 35; the backend API spec, rule 240): the chat's name, the reported message
 * and up to 20 before it, oldest first, each one this phone shows with its words and holds signed, and the talk cards that signed them, each once. A message
 * taken back, one that couldn't be checked, one that came while the two weren't linked and one this phone doesn't hold aren't among them: `short` says some
 * of the 20 before were left out so.
 */
export interface ReportedChat {
  readonly name: string;
  readonly messages: readonly ReportedMessage[];
  readonly cards: readonly Uint8Array[];
  readonly short: boolean;
}

/** One chat, as a screen that shows it holds it. */
export interface OneChat {
  /** The same object until something in it changes, as `Chats.view` is. */
  readonly view: OneChatView;
  subscribe(listener: () => void): () => void;
  /**
   * Sends `words`, in answer to the row `answers` where one is given. True once this phone keeps them: they are a row then, outlive the app, and go once and
   * in order. False when it took nothing (blank, too long, or nothing may be written), and the words stay in the box.
   */
  send(words: string, answers?: string): boolean;
  /** Sends a `failed` one again. */
  retry(key: string): void;
  /**
   * Takes back a message of the person's own, whatever `writing` says. One the chat has goes for everyone, and leaves `removed` in its place at once; one that
   * hasn't gone never will, and leaves nothing.
   */
  remove(key: string): void;
  /** Brings what is before the first row. */
  older(): void;
  /**
   * What a report of the other person's message `key` may carry, or with no key, of the person, from their newest message on the screen. Undefined where there
   * is nothing to carry: a key that is no message of theirs with words here, one this phone can't send (it opened before this build kept it), none of theirs at
   * all. Nothing leaves the phone by this: the report sheet shows it, and sends it only with the person's okay.
   */
  reported(key?: string): ReportedChat | undefined;
  /** The person saw everything up to this row. It only ever moves on, and the person's other phones follow. */
  read(key: string): void;
  /** The screen is gone. */
  close(): void;
}

/** The person's chats with other people. There is none (undefined) where this app has no chats: on the web, in the desktop app, and while they are off. */
export interface Chats {
  readonly view: ChatsView;
  subscribe(listener: () => void): () => void;
  /** The list is on the screen, until what this gives is called: it is kept up to the second then. */
  watch(): () => void;
  /** Opens the chat with an account, which may have nothing in it yet; undefined for what is no account's id, or the person's own. */
  open(account: string): OneChat | undefined;
  /** Whether the person can write to a contact at all: `not_yet`, "Kim can't get messages yet", since their app never made keys for it; undefined while unknown. */
  reach(account: string): "yes" | "not_yet" | undefined;
  /** False when nobody answered, and everything stays as it was. So it is for `setHidden`. */
  setMuted(account: string, muted: boolean): Promise<boolean>;
  /** Takes a chat off the list on all of the person's phones, or puts it back. What is in it stays. */
  setHidden(account: string, hidden: boolean): Promise<boolean>;
}
