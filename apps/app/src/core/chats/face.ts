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
 * - `shut`: what this phone keeps of them doesn't open just now, as before the phone was first unlocked. It is tried again by itself. In a browser
 *   (`Chats.isBrowser`) it is also how they stand while its key page is locked (the chats spec, rule 55.2): they open again at its unlock.
 * - `update`: this app can't keep chats on this phone. A newer one may. In a browser: its key page doesn't give it chats just now (an older or rolled-back
 *   key page, or chats never given to this browser, or taken back; rule 55.1).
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
  /**
   * What the app's badge counts: the unread messages of every chat shown that isn't muted, and of every group shown that the person is in: all of them with
   * alerts on all, the unread mentions of the person with alerts on mentions, none with alerts off.
   */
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
 * - `elsewhere`: a browser's chat that the person's phone or computer hasn't begun: a browser makes no chat's first entries (the chats spec, rule 55.4),
 *   so it is started there, and can be written in here after.
 */
export type WhyNot = "link_again" | "not_connected" | "closed" | "broken" | "update" | "shut" | "elsewhere";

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
   * in order. False when it took nothing (blank, too long, or nothing may be written), and the words stay in the box. `onLost` is called, once, where the
   * store then refused to keep them after all (its write was turned back, and nothing later holds them): the row is gone, and the screen gives the words
   * back to the box.
   */
  send(words: string, answers?: string, onLost?: () => void): boolean;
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

/**
 * The newest message of the other person's in a chat, as a read with no socket found it for the desktop app's alert (the chats spec, rule 54): its words only
 * where this device opened, checked and shows them.
 */
export interface PeekedLine {
  readonly seq: number;
  readonly words?: string;
}

/**
 * The person's chats with other people. There is none (undefined) where this app has no chats: in a browser or the desktop app whose switch is off, in a
 * browser that holds no web device, and while they are off.
 */
export interface Chats {
  readonly view: ChatsView;
  /**
   * These are a browser's chats (the chats spec, rule 55): its keys lock in its key page, it starts no chat, makes no group, invites nobody and joins
   * nothing (rule 55.4), and your Sylo is not fenced from it as from a phone or the desktop app (rule 55.9). False or not there anywhere else.
   */
  readonly isBrowser?: boolean;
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
  /**
   * The newest message in the chat with `account` where it is the other person's, read with no socket where no screen holds the chat: the chat's object counts
   * it open on no device, so the person's phone still rings. For the desktop app's alerts (rule 54); undefined where nothing came of it.
   */
  peek?(account: string): Promise<PeekedLine | undefined>;
  /** The person's groups, where this phone's core knows them and chats are open; undefined otherwise. */
  readonly groups?: Groups | undefined;
}

// Groups (the chats spec, rules 38 to 53), on a phone whose crypto core knows them. A group is named by its chat's name (`g.` and 22 characters); a member by
// their account id, and the names come from the person's contacts. A name a member gave themselves is only their own word (rule 48): a screen shows it marked
// as such, and never for one of the person's own contacts.

/**
 * How the group stands on this device: `checking` until it was read; `making` while its `make` hasn't been answered; `invited`, `member` or `out` by its log;
 * `broken`, its log or a set doesn't add up, for good (rule 23); `update`, a newer build reads it; `shut`, the store doesn't open; `closed`, chats are closed here.
 */
export type GroupStand = "checking" | "making" | "invited" | "member" | "out" | "broken" | "update" | "shut" | "closed";

export interface GroupMemberView {
  readonly account: string;
  /** The person themselves. */
  readonly mine: boolean;
  readonly admin: boolean;
  /** The log number of their `join`, or of `make`: the lowest has been in it longest, and is proposed as the next admin (rule 47). */
  readonly since: number;
  /** The name the member gave themselves, as this device opened and checked it; the screens mark it as their own word (rule 48). */
  readonly ownName?: string;
  /** The object marked their account gone (rule 46). */
  readonly gone: boolean;
  /** Left out of the keys on a line note: "Sam can't get messages right now" (rule 44). */
  readonly leftOut: boolean;
}

/** A message of the group, as a screen shows it. */
export interface GroupLine {
  readonly seq: number;
  readonly key: string;
  readonly from: string;
  readonly mine: boolean;
  readonly at: number;
  /** The number of the log entry it was signed after: a member event of that number or lower stands before it. */
  readonly log: number;
  /** From someone the person blocked: kept, and folded by the screen to "Message from someone you blocked", with no alert (rule 51). */
  readonly blocked?: true;
  /** Its words, or what stands in their place. */
  readonly shown:
    | { readonly as: "words"; readonly words: string; readonly reply?: Uint8Array; readonly mentions: readonly string[] }
    | { readonly as: "unopened" | "unchecked" | "later" | "unknown" | "removed" | "gone" };
}

/**
 * Who came, went or changed something, by the log this device checked: `join`, `leave`, `remove` (`by` took `of` out), `rename` (by `by`), `admin` (`by` made
 * `of` one). From the person's newest invite on. `n` is its log number, so it stands before the messages signed after it.
 */
export interface GroupEvent {
  readonly n: number;
  readonly kind: "join" | "leave" | "remove" | "rename" | "admin";
  readonly by: string;
  readonly of: string;
  readonly at: number;
}

export interface OpenGroupView {
  readonly stand: GroupStand;
  readonly name?: string;
  readonly members: readonly GroupMemberView[];
  /** Open invites: who, and which admin invited them. */
  readonly invited: readonly { readonly account: string; readonly by: string; readonly at: number }[];
  readonly admin: boolean;
  /** No admin is left who isn't gone (rule 47). */
  readonly noAdmin: boolean;
  readonly closed: boolean;
  /** Messages from the person's newest invite on, oldest first. */
  readonly lines: readonly GroupLine[];
  /** Who came, went or changed something, from the person's newest invite on, oldest first. */
  readonly events: readonly GroupEvent[];
  /** What waits of the person's own: messages, and steps. */
  readonly waiting: readonly {
    readonly key: string;
    readonly words: string;
    readonly at: number;
    readonly failed?: string;
    readonly mentions: readonly string[];
  }[];
  readonly steps: readonly { readonly id: string; readonly kind: GroupStepKind; readonly failed?: string }[];
  /** Why nothing may be sent, where nothing may (rule 49's table): `note` is "Can't send here yet". */
  readonly sendsNot?: "note" | "closed" | "out" | "broken" | "update" | "line" | "waits";
  /** Nobody answers just now. */
  readonly isOffline: boolean;
}

/** The person's own acts in a group (rule 39): each is a step that goes once, by itself. */
export type GroupStepKind = "make" | "invite" | "join" | "decline" | "leave" | "remove" | "admin" | "rename" | "name" | "card";

/** Where the person stands in a group, by its row: `ended` is an invite whose 30 days passed (rule 40). */
export type GroupState = "invited" | "member" | "left" | "removed" | "declined" | "ended";
/** A group's alerts, the person's own (rule 50). */
export type GroupAlerts = "all" | "mentions" | "off";

/** A group's newest message as its row shows it: who wrote it, and its words where this phone shows them. `blocked`: from someone the person blocked. */
export type GroupLastLine =
  | { readonly as: "words"; readonly from: string; readonly mine: boolean; readonly words: string }
  | { readonly as: "removed" | "blocked" | "other"; readonly from: string; readonly mine: boolean };

/** One group in the list. */
export interface ListedGroup {
  readonly chat: string;
  /** Its name as this phone opened it; none until it did. */
  readonly name?: string;
  readonly state: GroupState;
  /** When its newest message came, or 0 with none. */
  readonly at: number;
  readonly unread: number;
  readonly alerts: GroupAlerts;
  readonly hidden: boolean;
  /** The person joined and the join is on its way: `state` is still `invited`, and the row says it is joining. */
  readonly joining?: true;
  /** Its newest message this phone holds; none before it holds one. */
  readonly last?: GroupLastLine;
  /** The messages after the read mark this phone holds that mention the person, from nobody they blocked: what a group on `mentions` counts toward the badge. */
  readonly unreadMentions?: number;
  /** Who is in it by the log this phone holds, the person among them and none who are gone, with the names they gave themselves; none before it holds the log. */
  readonly people?: readonly { readonly account: string; readonly mine: boolean; readonly ownName?: string }[];
}

/**
 * What the person sees of an invite before joining (rule 41), exactly: the group's name from the invite and checked against the log, who invited them, the
 * members who are their contacts, and how many others there are. None for an invite from someone who isn't their contact, or whom they blocked.
 */
export interface GroupInvitation {
  readonly chat: string;
  readonly name: string;
  readonly by: string;
  readonly contacts: readonly string[];
  readonly others: number;
  readonly at: number;
}

export interface GroupsView {
  readonly groups: readonly ListedGroup[];
  /** The open invites to show, the newest first. */
  readonly invites: readonly GroupInvitation[];
  /** The list was read since the app started. */
  readonly isRead: boolean;
}

/**
 * What a report of a group member's message may carry with the person's okay (the chats spec, rule 51; the backend API spec, rule 243): the reported message
 * and up to 20 before it of the reporter's and the reported person's alone, never another member's, each one this phone shows with its words and holds
 * signed, and the talk cards that signed them, each once. `account` is whom it reports.
 */
export interface GroupReported extends ReportedChat {
  readonly account: string;
  /** The name they gave themselves in the group, as this phone checked it: only their own word (rule 48). */
  readonly ownName?: string;
}

/** A group's message after the person's read mark, as a read with no socket found it for the desktop app's alert (rules 50, 51 and 54). */
export interface PeekedGroupLine {
  readonly seq: number;
  readonly from: string;
  /** The name the sender gave themselves in the group, as this device checked it: only their own word (rule 48). */
  readonly ownName?: string;
  /** Its words, where this device opened and checked them. */
  readonly words?: string;
  /** Its signed `mentions` name the person. */
  readonly mentioned: boolean;
  /** From someone the person blocked: it alerts nobody (rule 51). */
  readonly blocked: boolean;
}

/** One group, as a screen that shows it holds it. Each act is kept and goes once, by itself, also after the app restarts; its outcome shows in `steps`. */
export interface OneGroup {
  readonly view: OpenGroupView;
  subscribe(listener: () => void): () => void;
  /**
   * Sends `words`, mentioning those of `mentions` who are members (rule 50), in answer to the message whose key is `answers`. False when it took nothing.
   * `onLost`, as a chat's `send` has it: called once where the store turned the write back after this said true.
   */
  send(words: string, mentions?: readonly string[], answers?: string, onLost?: () => void): boolean;
  /** Takes back a message of the person's own for everyone; one that hasn't gone never will (rule 24). False for no such message. */
  remove(key: string): boolean;
  /** Sends one of the person's own that didn't go again. */
  retry(key: string): void;
  /** What a report of the message `key` of another member may carry; undefined for one that isn't theirs with words and a signed copy here. Nothing leaves the phone by this. */
  reported(key: string): GroupReported | undefined;
  invite(account: string): boolean;
  /** Takes someone out, or takes back an invite (rule 43). */
  takeOut(account: string): boolean;
  makeAdmin(account: string): boolean;
  rename(name: string): boolean;
  /** The name the person gives themselves in this group (rule 48). */
  setOwnName(name: string): boolean;
  /** Leaves; the last admin names the next, `next` or the member with the oldest join (rule 47). */
  leave(next?: string): boolean;
  /** Lets go of a step that failed. */
  dismiss(step: string): void;
  read(seq: number): void;
  close(): void;
}

export interface Groups {
  readonly view: GroupsView;
  subscribe(listener: () => void): () => void;
  /** The list is on the screen, until what this gives is called. */
  watch(): () => void;
  /**
   * The list's socket is kept open with no screen on it, until what this gives is called: the desktop app's alerts hear each new message by it (rule 54). Unlike
   * `watch`, it holds no invite open.
   */
  listen?(): () => void;
  /**
   * The group's messages after the person's read mark that aren't their own, the newest first, read with no socket where no screen holds the group, so the
   * person's phone still rings: for the desktop app's alerts (rule 54). Undefined where the person isn't a member, or nothing came of it in time.
   */
  peek?(chat: string): Promise<readonly PeekedGroupLine[] | undefined>;
  /** Makes a group named `name`, in which the person is `me`, and invites those of `invite` who are their contacts: its chat's name, or none. */
  make(name: string, me: string, invite: readonly string[]): string | undefined;
  open(chat: string): OneGroup | undefined;
  join(chat: string, me: string): boolean;
  decline(chat: string): boolean;
  setAlerts(chat: string, alerts: GroupAlerts): Promise<boolean>;
  setHidden(chat: string, hidden: boolean): Promise<boolean>;
  /**
   * Before the account is deleted (rule 47): hands on every group where the person is the only admin, making the member with the oldest join an admin, signed.
   * `unreached` names the groups that couldn't be reached or handed on after trying: the deletion screen names them, and the person may delete all the same.
   */
  handOn(): Promise<{ readonly unreached: readonly string[] }>;
  /** The person blocked or unblocked someone, or their contacts changed: invites shown and messages marked follow, with no restart. */
  refreshPeople(): Promise<void>;
}
