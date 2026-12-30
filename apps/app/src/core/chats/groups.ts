// The person's groups on this phone (the chats spec, rules 38 to 53), over the same device, store and talk secrets as their chats with one other person
// (./chats.ts): the list's group rows, asked for with `kinds=group` on a core that knows groups alone; each group open while a screen shows it or one of the
// person's own steps waits there; and the card a lock-out owes every group the person is invited to or a member of (rule 18). An invite from someone who
// isn't the person's contact, or whom they blocked, is never shown (rules 41 and 51).
import type { KnownLine } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PING, CHAT_PONG } from "@sylo/protocol/chat";
import { type ChatAnyListFrameRead, type ChatGroupRowRead, readChatAnyListFrame } from "@sylo/protocol/chat-read";
import type { AppPresence } from "../app-presence.ts";
import type { AlertGroupCandidate } from "../notifications/alert-keys.ts";
import { randomBytes } from "../platform/random.ts";
import { sameBytes } from "./bytes.ts";
import { type ChatsTarget, chatCalls, groupCalls, type OwnGroupCalls } from "./chat-calls.ts";
import type { GroupAlerts, GroupInvitation, GroupLastLine, Groups, GroupsView, ListedGroup, OneGroup, OpenGroupView, PeekedGroupLine } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import type { InvitedContact } from "./group-acts.ts";
import type { CheckedInvite, GroupHead, GroupMessage, GroupPlace } from "./group-kept.ts";
import { adminsOf, b64, type GroupCard, type GroupCore, groupCards, INVITE_MS, newestCardOf, nextAdmin } from "./group-log.ts";
import { goneFor } from "./group-sets.ts";
import type { KeptChats } from "./kept-chats.ts";
import { LiveSocket, type OpenSocket, type Presence } from "./live-socket.ts";
import { OpenGroup, PAGE } from "./open-group.ts";
import { ChatPasses } from "./passes.ts";
import type { OwnCard } from "./sending.ts";
import type { TalkSecrets } from "./talk-secrets.ts";

export interface GroupsInput {
  readonly core: GroupCore;
  readonly me: Uint8Array;
  readonly target: ChatsTarget;
  readonly own: OwnGroupCalls;
  readonly kept: KeptChats;
  readonly secrets: Pick<TalkSecrets, "open" | "read">;
  readonly open: OpenSocket;
  readonly presence: Pick<AppPresence, "isAway" | "isHidden" | "subscribe">;
  /** What the list's socket goes by in place of `presence`: in the desktop app's window, the app as long as it runs (./chats.ts `running`). */
  readonly running?: Presence;
  readonly lines: (accounts: readonly Uint8Array[], logged: readonly (readonly Uint8Array[])[]) => Promise<readonly KnownLine[] | undefined>;
  readonly ownLine: () => readonly Uint8Array[];
  /** Reads the account's own line where this run of the app hasn't yet (./open-group.ts `readOwnLine`). */
  readonly readOwnLine?: (again?: boolean) => Promise<void>;
  readonly ownCard: (fresh?: boolean) => Promise<OwnCard | undefined>;
  readonly contact: (account: Uint8Array) => Promise<InvitedContact | "none" | undefined>;
  /** Whether the person has this account as a contact, by a pin this device keeps. */
  readonly isContact: (account: Uint8Array) => Promise<boolean>;
  /** Whom the person blocked, as base64url ids; empty while unknown. */
  readonly blocked: () => ReadonlySet<string>;
  /** Reads whom the person blocked again. */
  readonly readBlocked?: () => Promise<void>;
  /** Reads the lines of these accounts again from the backend (rule 21). */
  readonly readLines?: (accounts: readonly Uint8Array[]) => Promise<void>;
  readonly onClosed: () => void;
}

/** Where a row says the person is in or invited: only there does a lock-out owe the group a card, and a step go (rule 18). */
/**
 * Where the account's newest card goes after a lock-out (rule 18): every group the person is a member of or invited to, none they are out of. An invited one
 * too, at once: until it is in, the old card is their newest there, and a locked-out device that holds its talk key could sign a join as them.
 */
const IN: ReadonlySet<string> = new Set(["invited", "member"]);
const MOST_PAGES = 60;
/** How long a group is given to be read, and a step to be taken, before the person is told it can't be reached now. */
const READ_MS = 20_000;
const HAND_ON_MS = 30_000;
/** How long a join is held open by the list for, after which it goes when the group is next opened. */
const JOIN_MS = 300_000;
/** How long the invites go before a look at the person's people checks them again even with no block changed, for a contact added or removed. */
const PEOPLE_MS = 600_000;
/**
 * How old an invite's check may be before the next read of the list checks it again: who joined since, and so who is shown and how many others (rule 41), isn't
 * on the invited person's row, which changes only with their own standing.
 */
const INVITE_AGAIN_MS = 60_000;
/** How many invites are held open while the list is on the screen, the newest first, so each is checked again as its log moves (rule 41). */
const INVITES_HELD = 10;
const GROUP_NAME = /^g\.[A-Za-z0-9_-]{22}$/;
/** How a group stands when a quiet read brings nothing more. */
const PEEK_ENDS: ReadonlySet<string> = new Set(["out", "broken", "update", "shut", "closed"]);

/**
 * The identity of `card`'s account in the newest line statement the log carries of them, where that statement is on the card's own line (its id the line's at
 * its number, the line's first id the card's) and of the card's count of lock-outs: a statement of a line started over, or past a lock-out whose card hasn't
 * come, gives none.
 */
function identityIn(core: Pick<GroupCore, "decodeObject">, log: GroupHead["log"], card: GroupCard): Uint8Array | undefined {
  const person = log?.accounts.find((each) => sameBytes(each.account, card.account));
  if (person === undefined) {
    return;
  }
  const read = core.decodeObject("peer-line", person.last);
  if ("code" in read || Number(read.object.rotations) !== card.rotations) {
    return;
  }
  const at = Number(read.object.n) * 32;
  const line = person.lines.find(({ ids }) => sameBytes(ids.slice(0, 32), card.line));
  if (line === undefined || line.ids.length < at + 32 || !sameBytes(line.ids.slice(at, at + 32), read.id)) {
    return;
  }
  const { identity } = read.object;
  return identity instanceof Uint8Array && identity.length === 32 ? identity : undefined;
}

/**
 * A group's members as the alert keys take them (rule 388), from what this phone checked of its log: each account, the identity and the number of the newest
 * card the log has of them on a line this phone or the log vouched for, and the name they gave themselves, as it was opened and held to its hash. The person
 * themselves comes by their account alone.
 */
export function alertMembers(core: Pick<GroupCore, "decodeObject">, head: GroupHead | undefined, me: Uint8Array): AlertGroupCandidate["members"] {
  const log = head?.log ?? null;
  const cards = groupCards(core, log);
  return (log?.group?.members ?? []).map(({ account, name: named }) => {
    if (sameBytes(account, me)) {
      return { account };
    }
    const card = newestCardOf(cards, account);
    const identity = card === undefined ? undefined : identityIn(core, log, card);
    // the name of their newest make, join or name entry alone: an older one isn't theirs any more
    const name = head?.names.find((each) => sameBytes(each.account, account) && each.n === named.n)?.name;
    return {
      account,
      ...(card === undefined || identity === undefined ? {} : { known: { identity, rotations: card.rotations, n: card.n } }),
      ...(name === undefined ? {} : { name }),
    };
  });
}
/**
 * How long the whole hand-on before a deletion may take, and how many groups it reaches at once (rule 47). It runs after the person's check and before the
 * deletion's request, whose signed proof the backend takes for 60 s: this must stay well under that, or the request that follows is refused.
 */
const HAND_ON_ALL_MS = 30_000;
const HAND_ON_AT_ONCE = 5;

/** Who is in a group by the log a device holds, none who are gone, with the names they gave themselves; none before it holds the log. */
function peopleHeld(head: GroupHead, me: Uint8Array): ListedGroup["people"] {
  const gone = goneFor(head.marks, Number.POSITIVE_INFINITY);
  return head.log?.group?.members
    .filter(({ account }) => !gone.has(b64(account)))
    .map(({ account, name }) => {
      const own = head.names.find((each) => sameBytes(each.account, account) && each.n === name.n);
      return { account: b64(account), mine: sameBytes(account, me), ...(own === undefined ? {} : { ownName: own.name }) };
    });
}

/** The newest message a device holds of a group, as `shown` makes it: it is on the newest page, or on the one before while the newest isn't held yet. */
function newestHeld<T>(place: GroupPlace, head: GroupHead, shown: (message: GroupMessage) => T): T | undefined {
  const floor = head.floor ?? 0;
  const top = Math.floor(Math.max(0, head.newest.seq - 1) / PAGE);
  for (let page = top; page >= Math.max(0, top - 1); page -= 1) {
    const newest = (place.messages(page) ?? []).filter((message) => message.seq > floor).toSorted((one, two) => two.seq - one.seq)[0];
    if (newest !== undefined) {
      return shown(newest);
    }
  }
  return;
}

/** A group's newest message as its row says it: from someone blocked, taken back, its words, or something else. */
function lastLineOf(message: GroupMessage, me: Uint8Array, blocked: ReadonlySet<string>, removing: readonly { readonly id: Uint8Array }[]): GroupLastLine {
  const from = b64(message.from);
  const mine = sameBytes(message.from, me);
  if (!mine && blocked.has(from)) {
    return { as: "blocked", from, mine };
  }
  if (message.body.kind === "removed" || removing.some(({ id }) => sameBytes(id, message.id))) {
    return { as: "removed", from, mine };
  }
  return message.body.kind === "opened" ? { as: "words", from, mine, words: message.body.words } : { as: "other", from, mine };
}

/** The messages after the read mark `read` that aren't the person's own, the newest first, as a quiet read found them (`peek`). */
function peekedOf(view: OpenGroupView, read: number, me: string): readonly PeekedGroupLine[] {
  const names = new Map(view.members.map((member) => [member.account, member.ownName]));
  return view.lines
    .filter((line) => line.seq > read && !line.mine)
    .map((line): PeekedGroupLine => {
      const ownName = names.get(line.from);
      const { shown } = line;
      return {
        seq: line.seq,
        from: line.from,
        ...(ownName === undefined ? {} : { ownName }),
        ...(shown.as === "words" ? { words: shown.words } : {}),
        mentioned: shown.as === "words" && shown.mentions.includes(me),
        blocked: line.blocked === true,
      };
    })
    .reverse();
}

/**
 * What the person's groups add to the badge, as each rings (rule 50): of each shown that they are in, every unread message with alerts on all, the unread
 * mentions of the person with alerts on mentions, and none with alerts off.
 */
export function unreadOfGroups(groups: readonly ListedGroup[]): number {
  return groups.reduce((sum, each) => {
    if (each.state !== "member" || each.hidden || each.alerts === "off") {
      return sum;
    }
    return sum + (each.alerts === "mentions" ? Math.min(each.unread, each.unreadMentions ?? 0) : each.unread);
  }, 0);
}

/** The messages after `read` a device holds of a group that mention the person, from nobody they blocked. */
function mentionsAfter(
  place: GroupPlace,
  head: GroupHead,
  facts: { readonly read: number; readonly me: Uint8Array; readonly blocked: ReadonlySet<string>; readonly removing: readonly { readonly id: Uint8Array }[] },
): number {
  const { read, me, blocked, removing } = facts;
  const top = Math.floor(Math.max(0, head.newest.seq - 1) / PAGE);
  let count = 0;
  for (let page = Math.floor(Math.max(read, head.floor ?? 0) / PAGE); page <= top; page += 1) {
    for (const message of place.messages(page) ?? []) {
      const isTakenBack = message.body.kind === "removed" || removing.some(({ id }) => sameBytes(id, message.id));
      const isNew = message.seq > read && !isTakenBack && !sameBytes(message.from, me) && !blocked.has(b64(message.from));
      if (isNew && (message.mentions ?? []).some((account) => sameBytes(account, me))) {
        count += 1;
      }
    }
  }
  return count;
}

export class PhoneGroups implements Groups {
  readonly #input: GroupsInput;
  readonly #rows = new Map<string, ChatGroupRowRead>();
  readonly #open = new Map<string, { readonly group: OpenGroup; users: number }>();
  readonly #listeners = new Set<() => void>();
  readonly #live: LiveSocket<ChatAnyListFrameRead>;
  readonly #gaps = new Gaps();
  readonly #next = new Later();
  #view: GroupsView | undefined;
  #isRead: boolean = false;
  #watchers = 0;
  /** What keeps the list's socket open with no screen on it (`listen`). */
  #listening = 0;
  #isStopped: boolean = false;
  /** When the invites were last checked against the person's contacts. */
  #peopleAt = 0;
  /** The invites being checked now. */
  readonly #checking = new Set<string>();
  /** How many times a group was opened over each place: only the newest writes to it. */
  readonly #generations = new Map<string, number>();
  /** The invites held open while the list is watched: their sockets give the log's frames, and a check follows each newer entry. */
  readonly #invitesHeld = new Set<string>();
  /** What the alert keys take of each group's head, by its chat (`alertMarks`). */
  readonly #alertMarks = new Map<string, string>();
  /** What each row last showed of its group as this device holds it, by what it was read from, so a list read again reads no page it read before. */
  readonly #held = new Map<string, { readonly from: string; readonly held: Pick<ListedGroup, "last" | "people" | "unreadMentions"> }>();

  constructor(input: GroupsInput) {
    this.#input = input;
    this.#live = new LiveSocket<ChatAnyListFrameRead>({
      ask: () => input.own.live(),
      open: input.open,
      presence: input.running ?? input.presence,
      ping: CHAT_PING,
      pong: CHAT_PONG,
      read: readChatAnyListFrame,
      onFrame: (frame) => {
        if ("kind" in frame && frame.kind === "group") {
          this.#put(frame);
          this.#tell();
        }
      },
      onOpen: () => void this.#readRows(),
      onDown: (_, code) => {
        if (code === "not_available") {
          input.onClosed();
        }
      },
    });
  }

  /** Reads the list, opens each group where a step of the person's waits, and walks the card a lock-out owes. */
  start(): void {
    void this.#readRows();
    for (const chat of this.#input.kept.groups()) {
      if (
        this.#input.kept
          .groupPlace(chat)
          .steps()
          .some((step) => step.failed === undefined)
      ) {
        this.#hold(chat);
      }
    }
  }

  stop(): void {
    this.#isStopped = true;
    this.#live.stop();
    this.#next.cancel();
    for (const { group } of this.#open.values()) {
      group.close(true);
    }
    this.#open.clear();
    this.#invitesHeld.clear();
  }

  /**
   * What the alert keys take of each of the person's groups (../notifications/alert-keys.ts, rule 388): the row's standing, setting and time, and the name and
   * members this phone opened and checked. Nothing a push or an alert brought.
   */
  alertCandidates(): readonly AlertGroupCandidate[] {
    return [...this.#rows.values()].map((row) => {
      const head = this.#input.kept.groupPlace(row.chat).head();
      const { chat, state, alerts, hidden } = row;
      return { chat, state, name: head?.name?.name, at: row.newest?.at ?? 0, alerts, hidden, members: alertMembers(this.#input.core, head, this.#input.me) };
    });
  }

  /**
   * Stands for what the alert keys take of the groups, but their times: cheap enough to work out at every change, so the item is looked at again only when a
   * group's standing, setting, name, log or members' names moved.
   */
  alertMarks(): string {
    const marks = [...this.#rows.values()].map((row) => [row.chat, row.state, row.alerts, row.hidden, this.#headMarks(row.chat)]);
    return JSON.stringify(marks.sort((one, two) => String(one[0]).localeCompare(String(two[0]))));
  }

  /** What the alert keys take of a group's head (its name, its log's number, its members' names), held in memory: read from the store once, then from the open group as it changes. */
  #headMarks(chat: string): string {
    const held = this.#alertMarks.get(chat);
    if (held !== undefined) {
      return held;
    }
    return this.#markHead(chat, this.#input.kept.groupPlace(chat).head());
  }

  #markHead(chat: string, head: GroupHead | undefined): string {
    const names = (head?.names ?? []).map(({ account, name, n }) => `${b64(account)}:${n}:${name}`);
    const marks = JSON.stringify([head?.name?.name ?? null, head?.log?.n ?? 0, names]);
    this.#alertMarks.set(chat, marks);
    return marks;
  }

  /** How many groups are open on this device now: those a screen shows, or where a step of the person's waits. */
  get held(): number {
    return this.#open.size;
  }

  get view(): GroupsView {
    this.#view ??= this.#look();
    return this.#view;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  watch(): () => void {
    this.#watchers += 1;
    this.#live.start();
    let isWatching = true;
    return () => {
      if (isWatching) {
        isWatching = false;
        this.#watchers -= 1;
        if (this.#watchers === 0) {
          this.#liveLess();
          for (const chat of [...this.#invitesHeld]) {
            this.#letInviteGo(chat);
          }
        }
      }
    };
  }

  listen(): () => void {
    this.#listening += 1;
    this.#live.start();
    let isListening = true;
    return () => {
      if (isListening) {
        isListening = false;
        this.#listening -= 1;
        this.#liveLess();
      }
    };
  }

  /** One less holds the list's socket: it closes once nobody does. */
  #liveLess(): void {
    if (this.#watchers === 0 && this.#listening === 0) {
      this.#live.stop();
    }
  }

  async peek(chat: string): Promise<readonly PeekedGroupLine[] | undefined> {
    const row = GROUP_NAME.test(chat) ? this.#rows.get(chat) : undefined;
    const newest = row?.newest;
    if (row === undefined || row.state !== "member" || this.#isStopped || newest === undefined || newest === null) {
      return;
    }
    const group = this.#hold(chat, true);
    try {
      return await new Promise<readonly PeekedGroupLine[] | undefined>((resolve) => {
        let stop = (): void => undefined;
        const done = (): void => {
          clearTimeout(timer);
          stop();
          resolve(peekedOf(group.view, row.read, b64(this.#input.me)));
        };
        const timer = setTimeout(done, READ_MS);
        const look = (): void => {
          const { view } = group;
          const line = view.lines.find((each) => each.seq >= newest.seq);
          if (PEEK_ENDS.has(view.stand) || (line !== undefined && line.shown.as !== "later")) {
            done();
          }
        };
        stop = group.subscribe(look);
        look();
      });
    } finally {
      this.#letGo(chat);
    }
  }

  make(name: string, me: string, invite: readonly string[]): string | undefined {
    const chat = `g.${b64(randomBytes(16))}`;
    // the make is kept before the group opens, so its first request is the make (rule 38): the store reads it back at once, and says later whether the shelf
    // kept it; one it refused leaves the group with no step, which reads nothing
    const place = this.#input.kept.groupPlace(chat);
    const written = place.keepSteps([{ id: b64(randomBytes(12)), kind: "make", name, me }]);
    if (place.steps()[0]?.kind !== "make") {
      return;
    }
    void written.then((isKept) => isKept || this.#tell());
    const group = this.#hold(chat);
    void this.#inviteContacts(group, invite);
    return chat;
  }

  /** Invites those of `accounts` who are the person's contacts, each once: an admin invites only their own contacts (rule 40). */
  async #inviteContacts(group: OpenGroup, accounts: readonly string[]): Promise<void> {
    const seen = new Set<string>();
    for (const account of accounts) {
      const bytes = decodeBase64url(account);
      if (bytes?.length !== 32 || sameBytes(bytes, this.#input.me) || seen.has(account) || !(await this.#input.isContact(bytes))) {
        continue;
      }
      seen.add(account);
      group.act({ kind: "invite", account: bytes });
    }
  }

  /** Reads again whom the person blocked and who their contacts are, after a block or a change of their people: invites shown and messages marked follow. */
  /** Puts the account's newest card into every group it is owed in (rule 18), after a look at the account's talk keys, which a new card may have come from. */
  walkCards(): void {
    void this.#walk();
  }

  async refreshPeople(): Promise<void> {
    const before = [...this.#input.blocked()].sort().join(",");
    await this.#input.readBlocked?.();
    const isChanged = [...this.#input.blocked()].sort().join(",") !== before || Date.now() - this.#peopleAt >= PEOPLE_MS;
    if (!isChanged) {
      // nothing the invites were checked by changed: they aren't checked again
      return;
    }
    this.#peopleAt = Date.now();
    for (const row of this.#rows.values()) {
      if (row.state === "invited" && !this.#checking.has(row.chat)) {
        void this.#checkInvite(row);
      }
    }
    for (const { group } of this.#open.values()) {
      group.touch();
    }
    this.#tell();
  }

  open(chat: string): OneGroup | undefined {
    if (!GROUP_NAME.test(chat)) {
      return;
    }
    const group = this.#hold(chat);
    let isOpen = true;
    const act = (step: Parameters<OpenGroup["act"]>[0]): boolean => isOpen && group.act(step) !== undefined;
    const account = (text: string): Uint8Array | undefined => {
      const bytes = decodeBase64url(text);
      return bytes?.length === 32 ? bytes : undefined;
    };
    const about = (kind: "invite" | "remove" | "admin", text: string): boolean => {
      const bytes = account(text);
      return bytes !== undefined && act({ kind, account: bytes });
    };
    return {
      get view() {
        return group.view;
      },
      subscribe: (listener) => group.subscribe(listener),
      send: (words, mentions, answers, onLost) => {
        // an answer names its message by the id its key is, and nothing that is no message's id
        const reply = answers === undefined ? undefined : decodeBase64url(answers);
        return isOpen && group.send(words, mentions, reply?.length === 16 ? reply : undefined, onLost);
      },
      remove: (key) => isOpen && group.remove(key),
      retry: (key) => {
        if (isOpen) {
          group.retry(key);
        }
      },
      reported: (key) => (isOpen ? group.reported(key) : undefined),
      invite: (text) => about("invite", text),
      takeOut: (text) => about("remove", text),
      makeAdmin: (text) => about("admin", text),
      rename: (name) => act({ kind: "rename", name }),
      setOwnName: (me) => act({ kind: "name", me }),
      leave: (next) => {
        const bytes = next === undefined ? undefined : account(next);
        return act({ kind: "leave", ...(bytes === undefined ? {} : { next: bytes }) });
      },
      dismiss: (step) => group.dismiss(step),
      read: (seq) => group.read(seq),
      close: () => {
        if (isOpen) {
          isOpen = false;
          this.#letGo(chat);
        }
      },
    };
  }

  join(chat: string, me: string): boolean {
    // an invite answered already, on its way, is answered once
    if (!this.view.invites.some((each) => each.chat === chat) || this.#answers(chat)) {
      return false;
    }
    return this.#answer(chat, { kind: "join", me });
  }

  /** Whether a join or a not-now of the person's waits in this group: its invite is answered, and shows no more. */
  #answers(chat: string): boolean {
    return this.#input.kept
      .groupPlace(chat)
      .steps()
      .some((step) => (step.kind === "join" || step.kind === "decline") && step.failed === undefined);
  }

  /** Whether a join of the person's waits in this group: its row says it is joining. */
  #joins(chat: string): boolean {
    return this.#input.kept
      .groupPlace(chat)
      .steps()
      .some((step) => step.kind === "join" && step.failed === undefined);
  }

  #answer(chat: string, step: { readonly kind: "join"; readonly me: string } | { readonly kind: "decline" }): boolean {
    const group = this.#hold(chat);
    // an answer that failed before is let go of as a new one is taken: what it said is no longer so
    for (const failed of this.#input.kept.groupPlace(chat).steps()) {
      if ((failed.kind === "join" || failed.kind === "decline") && failed.failed !== undefined) {
        group.dismiss(failed.id);
      }
    }
    const id = group.act(step);
    // the step is kept: the group stays open while it waits, and lets go once it went
    void group.settled(id ?? "", JOIN_MS).then(() => this.#letGo(chat));
    this.#tell();
    return id !== undefined;
  }

  /**
   * Rule 47: before the account is deleted, every group where the person is the only admin, with someone else in it, is handed on: `admin` for the member
   * with the oldest join, signed and taken. What comes back names the groups it couldn't reach or hand on after trying; the deletion may go on all the same.
   */
  async handOn(): Promise<{ readonly unreached: readonly string[] }> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, HAND_ON_ALL_MS);
    });
    try {
      // the whole of it, from reading the rows on, takes 30 s at most: what isn't done by then is named
      await Promise.race([this.#readRows(), late]);
      const chats = [...this.#rows.values()].filter((each) => each.state === "member").map((each) => each.chat);
      const done = new Set<string>();
      let next = 0;
      const reach = async (): Promise<void> => {
        while (next < chats.length) {
          const chat = chats[next] as string;
          next += 1;
          if ((await this.#handOnOne(chat)) === "done") {
            done.add(chat);
          }
        }
      };
      await Promise.race([Promise.all(Array.from({ length: Math.min(HAND_ON_AT_ONCE, chats.length) }, reach)), late]);
      return { unreached: chats.filter((chat) => !done.has(chat)) };
    } finally {
      clearTimeout(timer);
    }
  }

  async #handOnOne(chat: string): Promise<"done" | "failed" | "waits"> {
    const group = this.#hold(chat);
    try {
      if (!(await group.refresh(READ_MS)) || group.view.stand !== "member") {
        return group.view.stand === "out" ? "done" : "waits";
      }
      const gone = goneFor(group.head.marks, Number.POSITIVE_INFINITY);
      const admins = adminsOf(group.group, gone);
      const next = nextAdmin(group.group, this.#input.me, gone);
      if (admins.length !== 1 || !sameBytes(admins[0] as Uint8Array, this.#input.me) || next === undefined) {
        return "done";
      }
      const id = group.act({ kind: "admin", account: next });
      return id === undefined ? "failed" : await group.settled(id, HAND_ON_MS);
    } finally {
      this.#letGo(chat);
    }
  }

  decline(chat: string): boolean {
    // an invite that isn't shown may still be declined: one from someone the person blocked among them (rule 51); one answered already isn't again
    return this.#rows.get(chat)?.state === "invited" && !this.#answers(chat) && this.#answer(chat, { kind: "decline" });
  }

  async setAlerts(chat: string, alerts: GroupAlerts): Promise<boolean> {
    return await this.#set({ chat, alerts });
  }

  async setHidden(chat: string, hidden: boolean): Promise<boolean> {
    return await this.#set({ chat, hidden });
  }

  async #set(change: Parameters<OwnGroupCalls["set"]>[0]): Promise<boolean> {
    const answer = await this.#input.own.set(change);
    if (answer.ok && "kind" in answer.value && answer.value.kind === "group") {
      this.#put(answer.value);
      this.#tell();
    }
    return answer.ok;
  }

  /**
   * The group open on this device, held one more time; opened and started where it wasn't. `quiet`, for a read with no socket (`peek`), opens none; anything
   * else that holds it opens its socket (./open-group.ts `wake`).
   */
  #hold(chat: string, quiet = false): OpenGroup {
    const held = this.#open.get(chat);
    if (held !== undefined) {
      held.users += 1;
      if (!quiet) {
        held.group.wake();
      }
      return held.group;
    }
    const { input } = { input: this.#input };
    const place = input.kept.groupPlace(chat);
    // one group writes over a place at a time: an older one let go of, its run still on its way, would put back what it held over the newer one's
    const generation = (this.#generations.get(chat) ?? 0) + 1;
    this.#generations.set(chat, generation);
    // a make answered `wrong_time` keeps a head with the object's clock and no log yet: it is still being made
    const isMaking = (): boolean => (place.head()?.log ?? null) === null && place.steps()[0]?.kind === "make";
    const group: OpenGroup = new OpenGroup({
      ...(quiet ? { quiet } : {}),
      core: input.core,
      chat,
      me: input.me,
      place,
      kept: input.kept,
      calls: chatCalls(input.target, chat),
      group: groupCalls(input.target, chat),
      passes: new ChatPasses(chat, () => input.own.pass(chat, isMaking())),
      secrets: input.secrets,
      lines: input.lines,
      ownLine: input.ownLine,
      ...(input.readOwnLine === undefined ? {} : { readOwnLine: input.readOwnLine }),
      ownCard: input.ownCard,
      contact: input.contact,
      open: input.open,
      presence: input.presence,
      row: () => this.#rows.get(chat),
      onRead: (seq) => void input.own.set({ chat, read: seq, count: 0 }),
      onClosed: input.onClosed,
      onChange: () => this.#tell(),
      // the head as it is kept: the alert keys' marks follow it with no read of the store
      onHead: (head) => {
        const before = this.#alertMarks.get(chat);
        if (this.#markHead(chat, head) !== before) {
          this.#tell();
        }
      },
      blocked: input.blocked,
      ...(input.readLines === undefined ? {} : { readLines: input.readLines }),
      isContact: input.isContact,
      isCurrent: () => this.#generations.get(chat) === generation,
    });
    this.#open.set(chat, { group, users: 1 });
    group.subscribe(() => {
      this.#tell();
      this.#checkMoved(chat, group);
    });
    group.start();
    return group;
  }

  #letGo(chat: string): void {
    const held = this.#open.get(chat);
    if (held === undefined) {
      return;
    }
    held.users -= 1;
    const waits =
      this.#input.kept
        .groupPlace(chat)
        .steps()
        .some((step) => step.failed === undefined) || held.group.view.waiting.some((each) => each.failed === undefined);
    if (held.users <= 0 && !waits) {
      held.group.close();
      this.#open.delete(chat);
    }
  }

  /** An invite held open whose log moved past the entry it was checked at is checked again from what the group holds now, with nothing more read (rule 41). */
  #checkMoved(chat: string, group: OpenGroup): void {
    const row = this.#rows.get(chat);
    const checked = this.#input.kept.groupPlace(chat).head()?.checked;
    const n = group.head.log?.n;
    if (!this.#invitesHeld.has(chat) || row?.state !== "invited" || checked === undefined || n === undefined || checked.log === n || this.#checking.has(chat)) {
      return;
    }
    this.#checking.add(chat);
    void this.#inviteOf(group, row)
      .then((again) => {
        if (again !== undefined) {
          return group.keepChecked({ ...again, checked: Date.now(), log: n });
        }
        return undefined;
      })
      .finally(() => {
        this.#checking.delete(chat);
        this.#tell();
      });
  }

  #letInviteGo(chat: string): void {
    if (this.#invitesHeld.delete(chat)) {
      this.#letGo(chat);
    }
  }

  async #readRows(): Promise<void> {
    const rows: ChatGroupRowRead[] = [];
    let after: string | undefined;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const answer = await this.#input.own.list(after);
      if (!answer.ok) {
        if (answer.code === "not_available") {
          this.#input.onClosed();
          return;
        }
        if (!this.#isStopped) {
          this.#next.in(this.#gaps.next(answer.waitMs), () => void this.#readRows());
        }
        return;
      }
      rows.push(...answer.value.chats.flatMap((row) => ("kind" in row && row.kind === "group" ? [row] : [])));
      after = answer.value.next;
      if (after === undefined) {
        break;
      }
    }
    // a row a whole read no longer has went with no frame: out of the group 30 days, or an invite past the hundredth (rule 53)
    for (const chat of [...this.#rows.keys()]) {
      if (!rows.some((row) => row.chat === chat)) {
        this.#rows.delete(chat);
      }
    }
    for (const row of rows) {
      this.#put(row);
    }
    this.#isRead = true;
    this.#gaps.reset();
    await this.#walk();
    this.#tell();
  }

  #put(row: ChatGroupRowRead): void {
    const held = this.#rows.get(row.chat);
    if (held === undefined || held.rev <= row.rev) {
      this.#rows.set(row.chat, row);
    }
    if (row.state !== "invited") {
      this.#letInviteGo(row.chat);
    }
    const checked = this.#input.kept.groupPlace(row.chat).head()?.checked;
    const isOld = checked !== undefined && Date.now() - (checked.checked ?? 0) >= INVITE_AGAIN_MS;
    if (row.state === "invited" && (checked?.rev !== row.rev || isOld) && !this.#checking.has(row.chat) && !this.#input.blocked().has(row.by ?? "")) {
      // an invite is read and checked before it is shown, and again when its row changes or the group may have moved since
      void this.#checkInvite(row);
    }
  }

  /**
   * Rule 18 in groups: after a lock-out the account's newest card goes into every group the person is invited to or a member of (`IN`), and into none they are
   * out of.
   * Each group's log says whether it has it, so nothing is noted elsewhere.
   */
  async #walk(): Promise<void> {
    const own = await this.#input.ownCard();
    if (own === undefined) {
      return;
    }
    for (const row of this.#rows.values()) {
      if (!IN.has(row.state)) {
        continue;
      }
      const head = this.#input.kept.groupPlace(row.chat).head();
      const mine = newestCardOf(groupCards(this.#input.core, head?.log ?? null), this.#input.me);
      const owed = mine !== undefined && (mine.rotations < own.keys.rotations || (mine.rotations === own.keys.rotations && mine.n < own.keys.n));
      const steps = this.#input.kept.groupPlace(row.chat).steps();
      if (owed && !steps.some((step) => step.kind === "card" && step.failed === undefined)) {
        const group = this.#hold(row.chat);
        group.act({ kind: "card" });
        this.#letGo(row.chat);
      }
    }
  }

  /**
   * Checks an invite once (rule 41): its log passed and its box opened, and the admin who signed it is someone the person's own pin names and didn't block. What
   * was found is kept on the shelf for this row, and the group is let go of.
   */
  async #checkInvite(row: ChatGroupRowRead): Promise<void> {
    this.#checking.add(row.chat);
    const group = this.#hold(row.chat);
    try {
      // read again, not taken as the store or an open group holds it: either may stand as it did before this invite, as for someone who was in the group
      // before, or before others joined
      await group.refresh(READ_MS);
      const checked = await this.#inviteOf(group, row);
      if (checked !== undefined) {
        await group.keepChecked({ ...checked, checked: Date.now(), ...(group.head.log === null ? {} : { log: group.head.log.n }) });
      }
    } finally {
      this.#checking.delete(row.chat);
      // while the list is on the screen an invite stays open, up to a few, so its log's frames check it again; otherwise it is let go of
      if (this.#watchers > 0 && !this.#invitesHeld.has(row.chat) && this.#invitesHeld.size < INVITES_HELD && this.#rows.get(row.chat)?.state === "invited") {
        this.#invitesHeld.add(row.chat);
      } else {
        this.#letGo(row.chat);
      }
      this.#tell();
    }
  }

  async #inviteOf(group: OpenGroup, row: ChatGroupRowRead): Promise<CheckedInvite | undefined> {
    const invite = group.head.invite;
    if (group.view.stand === "checking") {
      // not read yet: it is checked again with the row's next change, or the next read of the list
      return;
    }
    const nothing = { rev: row.rev, invite: invite?.n ?? 0, shown: false, by: row.by ?? "", contacts: [], others: 0, at: invite?.at ?? 0 };
    if (group.view.stand !== "invited" || invite?.name === undefined) {
      return nothing;
    }
    const by = b64(invite.by);
    if (this.#input.blocked().has(by) || !(await this.#input.isContact(invite.by))) {
      return { ...nothing, by };
    }
    const contacts: string[] = [];
    let others = 0;
    for (const member of (group.group?.members ?? []).filter((each) => !sameBytes(each.account, invite.by))) {
      if (await this.#input.isContact(member.account)) {
        contacts.push(b64(member.account));
      } else {
        others += 1;
      }
    }
    return { rev: row.rev, invite: invite.n, shown: true, name: invite.name.name, by, contacts, others, at: invite.at };
  }

  /**
   * What a row shows of the group as this device holds it, with no group opened: its newest message, its unread mentions of the person, and who is in it by
   * the log it checked. Read again only when something it is read from moved.
   */
  #heldOf(row: ChatGroupRowRead, blocked: ReadonlySet<string>, blockedKey: string): Pick<ListedGroup, "last" | "people" | "unreadMentions"> {
    const { chat } = row;
    const place = this.#input.kept.groupPlace(chat);
    const head = place.head();
    if (head === undefined) {
      return {};
    }
    const removing = this.#input.kept.removing(chat);
    const from = [
      head.newest.seq,
      head.floor ?? 0,
      head.removals ?? 0,
      removing.length,
      row.read,
      row.alerts,
      head.log?.n ?? 0,
      head.names.length,
      head.marks.length,
      blockedKey,
    ].join("|");
    const was = this.#held.get(chat);
    if (was?.from === from) {
      return was.held;
    }
    const people = peopleHeld(head, this.#input.me);
    const last = newestHeld(place, head, (newest) => lastLineOf(newest, this.#input.me, blocked, removing));
    const mentions = row.alerts === "mentions" ? mentionsAfter(place, head, { read: row.read, me: this.#input.me, blocked, removing }) : undefined;
    const held = {
      ...(last === undefined ? {} : { last }),
      ...(people === undefined ? {} : { people }),
      ...(mentions === undefined ? {} : { unreadMentions: mentions }),
    };
    this.#held.set(chat, { from, held });
    return held;
  }

  #look(): GroupsView {
    const blocked = this.#input.blocked();
    const blockedKey = [...blocked].sort().join(",");
    const groups: ListedGroup[] = [...this.#rows.values()]
      // an invite the person joined stays on the list while its join is on its way, as joining
      .filter((row) => row.state !== "unknown" && (row.state !== "invited" || this.#joins(row.chat)))
      .map((row) => {
        const head = this.#input.kept.groupPlace(row.chat).head();
        const name = head?.name?.name ?? (row.state === "invited" ? head?.checked?.name : undefined);
        return {
          chat: row.chat,
          ...(name === undefined ? {} : { name }),
          state: row.state as ListedGroup["state"],
          ...(row.state === "invited" ? { joining: true as const } : {}),
          at: row.newest?.at ?? head?.checked?.at ?? 0,
          unread: row.unread,
          alerts: row.alerts,
          hidden: row.hidden,
          ...this.#heldOf(row, blocked, blockedKey),
        };
      })
      .sort((one, two) => two.at - one.at);
    const invites = [...this.#rows.values()]
      .filter((row) => row.state === "invited")
      .flatMap((row): GroupInvitation[] => {
        const checked = this.#input.kept.groupPlace(row.chat).head()?.checked;
        // only what was checked for this row and this invite; never from someone blocked since; and none whose 30 days passed by this device's clock
        const isThis = checked?.rev === row.rev && checked.by === (row.by ?? checked.by);
        if (
          checked?.shown !== true ||
          !isThis ||
          checked.name === undefined ||
          blocked.has(checked.by) ||
          Date.now() - checked.at >= INVITE_MS ||
          this.#answers(row.chat)
        ) {
          return [];
        }
        const { name, by, contacts, others, at } = checked;
        return [{ chat: row.chat, name, by, contacts, others, at }];
      })
      .sort((one, two) => two.at - one.at);
    return { groups, invites, isRead: this.#isRead };
  }

  #tell(): void {
    this.#view = undefined;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}
