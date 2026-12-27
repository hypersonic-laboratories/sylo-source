// The person's groups on this phone (the chats spec, rules 38 to 53), over the same device, store and talk secrets as their chats with one other person
// (./chats.ts): the list's group rows, asked for with `kinds=group` on a core that knows groups alone; each group open while a screen shows it or one of the
// person's own steps waits there; and the card a lock-out owes every group the person is invited to or a member of (rule 18). An invite from someone who
// isn't the person's contact, or whom they blocked, is never shown (rules 41 and 51).
import type { KnownLine } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PING, CHAT_PONG } from "@sylo/protocol/chat";
import { type ChatAnyListFrameRead, type ChatGroupRowRead, readChatAnyListFrame } from "@sylo/protocol/chat-read";
import type { AppPresence } from "../app-presence.ts";
import { randomBytes } from "../platform/random.ts";
import { sameBytes } from "./bytes.ts";
import { type ChatsTarget, chatCalls, groupCalls, type OwnGroupCalls } from "./chat-calls.ts";
import type { GroupAlerts, GroupInvitation, Groups, GroupsView, ListedGroup, OneGroup } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import type { InvitedContact } from "./group-acts.ts";
import type { CheckedInvite } from "./group-kept.ts";
import { adminsOf, b64, type GroupCore, groupCards, INVITE_MS, newestCardOf, nextAdmin } from "./group-log.ts";
import { goneFor } from "./group-sets.ts";
import type { KeptChats } from "./kept-chats.ts";
import { LiveSocket, type OpenSocket } from "./live-socket.ts";
import { OpenGroup } from "./open-group.ts";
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
  readonly lines: (accounts: readonly Uint8Array[], logged: readonly (readonly Uint8Array[])[]) => Promise<readonly KnownLine[] | undefined>;
  readonly ownLine: () => readonly Uint8Array[];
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
const IN: ReadonlySet<string> = new Set(["invited", "member"]);
const MOST_PAGES = 60;
/** How long a group is given to be read, and a step to be taken, before the person is told it can't be reached now. */
const READ_MS = 20_000;
const HAND_ON_MS = 30_000;
/** How long a join is held open by the list for, after which it goes when the group is next opened. */
const JOIN_MS = 300_000;
/** How long the invites go before a look at the person's people checks them again even with no block changed, for a contact added or removed. */
const PEOPLE_MS = 600_000;
const GROUP_NAME = /^g\.[A-Za-z0-9_-]{22}$/;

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
  #isStopped: boolean = false;
  /** When the invites were last checked against the person's contacts. */
  #peopleAt = 0;
  /** The invites being checked now. */
  readonly #checking = new Set<string>();

  constructor(input: GroupsInput) {
    this.#input = input;
    this.#live = new LiveSocket<ChatAnyListFrameRead>({
      ask: () => input.own.live(),
      open: input.open,
      presence: input.presence,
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
      group.close();
    }
    this.#open.clear();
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
    if (this.#watchers === 1) {
      this.#live.start();
    }
    let isWatching = true;
    return () => {
      if (isWatching) {
        isWatching = false;
        this.#watchers -= 1;
        if (this.#watchers === 0) {
          this.#live.stop();
        }
      }
    };
  }

  make(name: string, me: string, invite: readonly string[]): string | undefined {
    const chat = `g.${b64(randomBytes(16))}`;
    // the make is kept before the group opens, so its first request is the make (rule 38)
    if (!this.#input.kept.groupPlace(chat).keepSteps([{ id: b64(randomBytes(12)), kind: "make", name, me }])) {
      return;
    }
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
      send: (words, mentions) => isOpen && group.send(words, mentions),
      remove: (key) => isOpen && group.remove(key),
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
    if (!this.view.invites.some((each) => each.chat === chat)) {
      return false;
    }
    const group = this.#hold(chat);
    const id = group.act({ kind: "join", me });
    // the step is kept: the group stays open while it waits, and lets go once it went
    void group.settled(id ?? "", JOIN_MS).then(() => this.#letGo(chat));
    return id !== undefined;
  }

  /**
   * Rule 47: before the account is deleted, every group where the person is the only admin, with someone else in it, is handed on: `admin` for the member
   * with the oldest join, signed and taken. What comes back names the groups it couldn't reach or hand on after trying; the deletion may go on all the same.
   */
  async handOn(): Promise<{ readonly unreached: readonly string[] }> {
    await this.#readRows();
    const unreached: string[] = [];
    for (const row of [...this.#rows.values()].filter((each) => each.state === "member")) {
      const outcome = await this.#handOnOne(row.chat);
      if (outcome !== "done") {
        unreached.push(row.chat);
      }
    }
    return { unreached };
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
    // an invite that isn't shown may still be declined: one from someone the person blocked among them (rule 51)
    return this.#rows.get(chat)?.state === "invited" && this.#hold(chat).act({ kind: "decline" }) !== undefined;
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

  /** The group open on this device, held one more time; opened and started where it wasn't. */
  #hold(chat: string): OpenGroup {
    const held = this.#open.get(chat);
    if (held !== undefined) {
      held.users += 1;
      return held.group;
    }
    const { input } = { input: this.#input };
    const place = input.kept.groupPlace(chat);
    // a make answered `wrong_time` keeps a head with the object's clock and no log yet: it is still being made
    const isMaking = (): boolean => (place.head()?.log ?? null) === null && place.steps()[0]?.kind === "make";
    const group: OpenGroup = new OpenGroup({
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
      ownCard: input.ownCard,
      contact: input.contact,
      open: input.open,
      presence: input.presence,
      row: () => this.#rows.get(chat),
      onRead: (seq) => void input.own.set({ chat, read: seq, count: 0 }),
      onClosed: input.onClosed,
      onChange: () => this.#tell(),
      blocked: input.blocked,
      ...(input.readLines === undefined ? {} : { readLines: input.readLines }),
      isContact: input.isContact,
    });
    this.#open.set(chat, { group, users: 1 });
    group.subscribe(() => this.#tell());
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
    const checked = this.#input.kept.groupPlace(row.chat).head()?.checked;
    if (row.state === "invited" && checked?.rev !== row.rev && !this.#checking.has(row.chat) && !this.#input.blocked().has(row.by ?? "")) {
      // an invite is read and checked once before it is shown, and again only when its row changes
      void this.#checkInvite(row);
    }
  }

  /**
   * Rule 18 in groups: after a lock-out the account's newest card goes into every group the person is invited to or a member of, and into none they are out of.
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
      await group.wasRead(READ_MS);
      const checked = await this.#inviteOf(group, row);
      if (checked !== undefined) {
        group.keepChecked(checked);
      }
    } finally {
      this.#checking.delete(row.chat);
      this.#letGo(row.chat);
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

  #look(): GroupsView {
    const blocked = this.#input.blocked();
    const groups: ListedGroup[] = [...this.#rows.values()]
      .filter((row) => row.state !== "unknown" && row.state !== "invited")
      .map((row) => {
        const name = this.#input.kept.groupPlace(row.chat).head()?.name?.name;
        return {
          chat: row.chat,
          ...(name === undefined ? {} : { name }),
          state: row.state as ListedGroup["state"],
          at: row.newest?.at ?? 0,
          unread: row.unread,
          alerts: row.alerts,
          hidden: row.hidden,
        };
      })
      .sort((one, two) => two.at - one.at);
    const invites = [...this.#rows.values()]
      .filter((row) => row.state === "invited")
      .flatMap((row): GroupInvitation[] => {
        const checked = this.#input.kept.groupPlace(row.chat).head()?.checked;
        // only what was checked for this row and this invite; never from someone blocked since; and none whose 30 days passed by this device's clock
        const isThis = checked?.rev === row.rev && checked.by === (row.by ?? checked.by);
        if (checked?.shown !== true || !isThis || checked.name === undefined || blocked.has(checked.by) || Date.now() - checked.at >= INVITE_MS) {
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
