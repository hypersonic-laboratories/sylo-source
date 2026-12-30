/**
 * The desktop app's own alerts for the chats with people (the chats spec, rule 54.4): no push reaches a computer, so while the app runs, with its window shown
 * or not, the list's socket stays open and a new message from a person or a group shows the system's own notification, as a phone's push would.
 *
 *   - Only for a chat that is shown, not muted, and for a group the person is a member of whose alerts are `all`, or `mentions` and the message mentions them
 *     (rule 50); never for a message from someone they blocked (rule 51), and never for a chat that is open in the main column while the window is in front.
 *   - Folded as a phone's are (rule 31): one at once, then at most one in 5 s for the chat, for its newest message.
 *   - Its title is the person's own name for the contact, or the group's name with the sender in front of the words; the words are the message's, read here
 *     with no socket (core/chats `peek`, so the person's phone still rings), and only while notification previews are on. Otherwise, and wherever a name or
 *     the words aren't there, it names nobody: the app shows "New message" (apps/desktop/src-tauri/src/notify, which reads the previews value again itself).
 *   - It carries no chat's name or id the system hands back: the system gets a number this run made up for the chat, so its notifications group and replace
 *     one another, and a click names only the kind. The page keeps which chats it told of, and the click opens that chat, or the chats when several wait.
 *
 * The words leave the page only for the notification itself: nothing here keeps or logs them.
 */
import { t } from "@lingui/core/macro";

import type { Chats, Groups, ListedGroup, PeekedGroupLine } from "@/core/chats/face";
import type { DesktopNotice } from "@/core/desktop/hands-commands";
import { chatRef } from "./chat-address";
import type { ChatPeople } from "./chat-people";
import { groupRef } from "./group-address";
import { memberFace, memberName } from "./group-people";

/** A chat rings at most once in this long, for its newest message (the chats spec, rule 31). */
export const FOLD_MS = 5_000;

/** Where a click on a chat's alert goes when it can't tell which chat: the chats (core/notifications/notice-link.ts). */
export const CHATS_LINK = "notice?k=chat";

export interface DeskAlertsInput {
  readonly chats: Pick<Chats, "view" | "subscribe" | "watch" | "peek" | "groups">;
  /** The person's contacts, read when an alert is drawn; undefined where they can't be read. */
  readonly people: () => Promise<Pick<ChatPeople, "of"> | undefined>;
  /** What the main column shows of the chats with people (./desk-pane.ts `usePane`): the page and its address's last part. */
  readonly shown: () => { readonly page: string; readonly id: string } | null;
  /** Whether the person is looking at the window: it shows and has the focus. */
  readonly looking: () => boolean;
  /** The notification-previews value, as the app keeps it; undefined where it can't be read, which counts as on, as in the app. */
  readonly previews: () => Promise<boolean | undefined>;
  readonly show: (notice: DesktopNotice) => void;
}

export interface DeskAlerts {
  /** The link a click on a chat's alert opens (core/notifications/notice-link.ts): the one chat told of since the last click, or the chats. */
  clickLink(): string;
  stop(): void;
}

/** A chat by what it is: `p` and the other person's account, or `g` and the group's chat name. */
type Key = `p:${string}` | `g:${string}`;

interface Fold {
  /** When it last rang. */
  at: number;
  /** A ring waits for the fold to end. */
  timer?: ReturnType<typeof setTimeout>;
}

/** What one notification says: a title and words, or none, which the app draws as "New message". */
interface Said {
  readonly title: string;
  readonly body: string;
  readonly seq?: number;
}

const NOBODY: Said = { title: "", body: "" };

/** Links the desktop's alerts to the chats; gives what stops them. */
export function linkDeskAlerts(input: DeskAlertsInput): DeskAlerts {
  return new Alerts(input);
}

class Alerts implements DeskAlerts {
  readonly #input: DeskAlertsInput;
  readonly #unwatch: () => void;
  readonly #unsubscribe: () => void;
  #groups: Groups | undefined;
  #unlisten: (() => void) | undefined;
  /** Each chat's unread count when last looked at, once its list was read: a rise is a new message. */
  readonly #seen = new Map<Key, number>();
  #isChatsBase = false;
  #isGroupsBase = false;
  readonly #folds = new Map<Key, Fold>();
  /** The newest message each chat's alert was for, so a fold that brought nothing new rings nobody. */
  readonly #told = new Map<Key, number>();
  /** The number this run gave each chat, which the system sees in its place. */
  readonly #slots = new Map<Key, string>();
  /** The chats told of since the last click, the newest last. */
  #alerted: Key[] = [];
  #isStopped = false;

  constructor(input: DeskAlertsInput) {
    this.#input = input;
    this.#unwatch = input.chats.watch();
    this.#unsubscribe = input.chats.subscribe(() => this.#look());
    this.#look();
  }

  stop(): void {
    this.#isStopped = true;
    this.#unsubscribe();
    this.#unwatch();
    this.#unlisten?.();
    for (const fold of this.#folds.values()) {
      clearTimeout(fold.timer);
    }
    this.#folds.clear();
  }

  clickLink(): string {
    const waiting = this.#alerted.filter((key) => this.#unread(key) > 0);
    this.#alerted = [];
    const only = waiting.length === 1 ? waiting[0] : undefined;
    if (only === undefined) {
      return CHATS_LINK;
    }
    if (only.startsWith("p:")) {
      return `${CHATS_LINK}&p=${only.slice(2)}`;
    }
    const ref = groupRef(only.slice(2));
    return ref === undefined ? CHATS_LINK : `${CHATS_LINK}&g=${ref}`;
  }

  #look(): void {
    if (this.#isStopped) {
      return;
    }
    const { view } = this.#input.chats;
    const chatsBase = this.#isChatsBase;
    if (view.isRead) {
      for (const chat of view.shown) {
        this.#heard(`p:${chat.account}`, chat.unread, chatsBase && !chat.muted);
      }
      this.#isChatsBase = true;
    }
    const groups = this.#input.chats.groups;
    if (groups !== this.#groups) {
      // a lock-out made here, or chats begun anew: the groups are another object, read again from their list
      this.#unlisten?.();
      this.#groups = groups;
      this.#unlisten = groups?.listen?.();
      this.#isGroupsBase = false;
    }
    if (groups?.view.isRead === true) {
      const groupsBase = this.#isGroupsBase;
      for (const group of groups.view.groups) {
        this.#heard(`g:${group.chat}`, group.unread, groupsBase && rings(group));
      }
      this.#isGroupsBase = true;
    }
  }

  /** A chat's unread count now: a rise since it was last seen rings, where it may. The first read of a list only sets where each stands. */
  #heard(key: Key, unread: number, may: boolean): void {
    const before = this.#seen.get(key) ?? 0;
    this.#seen.set(key, unread);
    if (may && unread > before) {
      this.#ring(key);
    }
  }

  #ring(key: Key): void {
    const fold = this.#folds.get(key);
    if (fold?.timer !== undefined) {
      // a ring waits already, and takes the newest message when it goes
      return;
    }
    const wait = fold === undefined ? 0 : fold.at + FOLD_MS - Date.now();
    if (wait <= 0) {
      this.#folds.set(key, { at: Date.now() });
      void this.#alert(key);
      return;
    }
    const waiting: Fold = { at: fold?.at ?? 0 };
    waiting.timer = setTimeout(() => {
      this.#folds.set(key, { at: Date.now() });
      void this.#alert(key);
    }, wait);
    this.#folds.set(key, waiting);
  }

  async #alert(key: Key): Promise<void> {
    const people = await this.#input.people().catch(() => undefined);
    if (this.#isStopped || this.#inFront(key, people)) {
      return;
    }
    const previews = (await this.#input.previews().catch(() => undefined)) !== false;
    const said = key.startsWith("p:") ? await this.#person(key.slice(2), previews, people) : await this.#group(key.slice(2), previews, people);
    // the person may have opened it meanwhile, or the app stopped
    if (said === undefined || this.#isStopped || this.#inFront(key, people)) {
      return;
    }
    if (said.seq !== undefined) {
      this.#told.set(key, said.seq);
    }
    this.#input.show({ kind: "chat", title: said.title, body: said.body, chat: this.#slot(key) });
    this.#alerted = [...this.#alerted.filter((each) => each !== key), key];
  }

  /** A direct chat's alert: the person's own name for the contact, and the words with previews on. */
  async #person(account: string, previews: boolean, people: Pick<ChatPeople, "of"> | undefined): Promise<Said | undefined> {
    const listed = this.#input.chats.view.shown.find((each) => each.account === account);
    if (listed === undefined || listed.muted || listed.unread === 0) {
      return;
    }
    if (!previews) {
      return NOBODY;
    }
    const peeked = await this.#input.chats.peek?.(account).catch(() => undefined);
    if (peeked !== undefined && peeked.seq <= (this.#told.get(`p:${account}`) ?? 0)) {
      // the fold brought nothing newer than what was told
      return;
    }
    const name = people?.of(account)?.name?.trim();
    if (name === undefined || name === "") {
      return { ...NOBODY, ...(peeked === undefined ? {} : { seq: peeked.seq }) };
    }
    return { title: name, body: peeked?.words ?? "", ...(peeked === undefined ? {} : { seq: peeked.seq }) };
  }

  /**
   * A group's alert: as its `alerts` say, `mentions` only for a message that mentions the person, and none for a message from someone they blocked, which
   * only a read of the message can tell, so it is read with previews off too, and none rings where it couldn't be. With previews on, the group's name and
   * the sender in front of the words; a group's name is never shown without them, since any member may set it ("Mom") and it would pass for a direct
   * chat's (rule 50).
   */
  async #group(chat: string, previews: boolean, people: Pick<ChatPeople, "of"> | undefined): Promise<Said | undefined> {
    const groups = this.#groups;
    const listed = groups?.view.groups.find((each) => each.chat === chat);
    if (groups === undefined || listed === undefined || !rings(listed) || listed.unread === 0) {
      return;
    }
    const isMentions = listed.alerts === "mentions";
    // read whatever previews say: only the message tells whether its sender is one the person blocked (rule 51), and on mentions whether it names them;
    // with previews off nothing of it but that and its number is used
    const lines = await groups.peek?.(chat).catch(() => undefined);
    if (lines === undefined) {
      // what can't be read can't be told from a blocked sender's: it rings nobody, on all as on mentions
      return;
    }
    const after = this.#told.get(`g:${chat}`) ?? 0;
    const line = lines.find((each) => each.seq > after && !each.blocked && (!isMentions || each.mentioned));
    if (line === undefined) {
      return;
    }
    const sender = senderOf(line, people);
    const name = listed.name?.trim();
    if (!previews || line.words === undefined || sender === undefined || name === undefined || name === "") {
      return { ...NOBODY, seq: line.seq };
    }
    const words = line.words;
    return { title: name, body: t`${sender}: ${words}`, seq: line.seq };
  }

  /** Whether the chat is the one open in the main column while the person looks at the window. */
  #inFront(key: Key, people: Pick<ChatPeople, "of"> | undefined): boolean {
    const shown = this.#input.shown();
    if (shown === null || !this.#input.looking()) {
      return false;
    }
    if (key.startsWith("g:")) {
      return shown.page === "group" && shown.id === groupRef(key.slice(2));
    }
    const account = key.slice(2);
    const ref = people === undefined ? undefined : chatRef(this.#input.chats as Chats, account, { of: (each) => people.of(each) });
    return shown.page === "person" && (shown.id === ref || shown.id === people?.of(account)?.id);
  }

  #unread(key: Key): number {
    if (key.startsWith("p:")) {
      return this.#input.chats.view.shown.find((each) => each.account === key.slice(2))?.unread ?? 0;
    }
    return this.#groups?.view.groups.find((each) => each.chat === key.slice(2))?.unread ?? 0;
  }

  #slot(key: Key): string {
    let slot = this.#slots.get(key);
    if (slot === undefined) {
      slot = `people-${this.#slots.size + 1}`;
      this.#slots.set(key, slot);
    }
    return slot;
  }
}

/** Whether a group may ring at all: the person is in it, it is shown, and its alerts aren't off (rule 50). */
function rings(group: ListedGroup): boolean {
  return group.state === "member" && !group.hidden && group.alerts !== "off";
}

/** The sender as the group's screens name them: a contact by the person's own name for them, anyone else by their own word, marked; none for neither. */
function senderOf(line: PeekedGroupLine, people: Pick<ChatPeople, "of"> | undefined): string | undefined {
  const face = memberFace(line.from, line.ownName, { of: (account) => people?.of(account) });
  return face.name === undefined || face.name.trim() === "" ? undefined : memberName(face);
}
