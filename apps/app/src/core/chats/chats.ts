// The person's chats on this phone, for as long as they are signed in to the account (the chats spec), as the screens have them (./face.ts): the list, and
// each chat while a screen shows it. All of it belongs to the phone's device as it is now. A lock-out made on this phone puts another in its place, with an
// id and keys of its own: everything here begins anew over that one and the same store, and what a screen holds goes on over it.
//
// After a lock-out, or a new identity's first card, the account's newest card is owed to every chat of the list (rule 18): ./card-walk.ts puts it in, over
// the device there is now, and each chat opened here puts it in by itself while it is owed.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatListRow } from "@sylo/protocol/chat";
import type { AppPresence } from "../app-presence.ts";
import type { FetchFn } from "../device/enroll.ts";
import type { ChatsSource, PhoneChats } from "../device/phone-chats.ts";
import { type AlertItem, alertMarks, alertPeopleOf, sealLeavingOut } from "../notifications/alert-keys.ts";
import type { PeoplePlace } from "../people/link-context.ts";
import type { PinFollows } from "../people/pin-follows.ts";
import type { TalkNumber } from "../people/talk-keys.ts";
import { CardWalk } from "./card-walk.ts";
import { type ChatSigner, type ChatsTarget, chatCalls, type OwnChatCalls, ownChatCalls } from "./chat-calls.ts";
import { ChatList } from "./chat-list.ts";
import { openKeptChats } from "./chat-shelf.ts";
import type { Chats, ChatsStand, ChatsView, ListedChat, OneChat } from "./face.ts";
import { Gaps, Later } from "./gaps.ts";
import type { KeptChats } from "./kept-chats.ts";
import { KnownLines } from "./known-lines.ts";
import { type LastOf, lastOf, linesKept, linesOpen } from "./last-line.ts";
import type { OpenSocket } from "./live-socket.ts";
import { type ChatStand, OpenChat } from "./open-chat.ts";
import { ChatPasses } from "./passes.ts";
import type { OwnCard, TheirCard } from "./sending.ts";
import { ShownChat } from "./shown-chat.ts";
import { TalkSecrets } from "./talk-secrets.ts";

export interface ChatsInput extends ChatsSource {
  readonly fetch?: FetchFn;
  readonly open: OpenSocket;
  readonly presence: Pick<AppPresence, "isAway" | "isHidden" | "subscribe"> & Partial<Pick<AppPresence, "keep" | "recheck">>;
  readonly follow: PinFollows["follow"];
  /** The contacts whose keys the pin keeper found not to be the ones it knew. */
  readonly mismatched: { has(account: string): boolean; subscribe(listener: () => void): () => void };
}

/** The chats as the session makes them. */
export interface OwnChats extends Chats {
  /** Begins, and gives what ends it all: every socket closes, and the secrets and the store with them. */
  start(): () => void;
  /**
   * Has the account's own object keep the chat with a contact in the list, before that contact is removed at a Sylo on the person's computer (the home spec,
   * rule 79). False while it hasn't answered: the removal waits, and asks again.
   */
  keepListed(account: string): Promise<boolean>;
  /**
   * What the alert keys of the person's chats are made from now (../notifications/alert-keys.ts): `none` while this phone has no part in chats (removed, or a core too
   * old) or its chats were closed, undefined while it can't be told.
   */
  alertItem(): Promise<AlertItem | "none" | undefined>;
}

const ACCOUNT_BYTES = 32;
/** How long a talk card read from the backend is gone by, the account's own and whether a contact has one (the chats spec, rule 21). */
const CARD_READ_MS = 600_000;
/** How long the card held of a contact is gone by: what a link or the pin keeper takes in is sealed to within a minute. */
const THEIR_CARD_MS = 60_000;
/** The answers that say the own object didn't take what it was asked, and may yet. */
const ASKED_AGAIN: readonly string[] = ["network", "no_device", "unauthenticated", "unavailable", "slow_down", "rate_limited"];
const accountBytes = (account: string): Uint8Array | undefined => {
  const bytes = decodeBase64url(account);
  return bytes?.length === ACCOUNT_BYTES ? bytes : undefined;
};

/** The name of a person's chat with `other`; undefined for what is no other person's account. */
function nameOf(phone: PhoneChats, other: Uint8Array | undefined): string | undefined {
  const named = other === undefined ? undefined : phone.core.directChat(phone.account(), other);
  return named?.ok === true ? named.chat : undefined;
}

/** The chats over one device of the phone's. */
class Run {
  readonly phone: PhoneChats;
  readonly kept: KeptChats;
  readonly list: ChatList;
  readonly #input: ChatsInput;
  readonly #own: OwnChatCalls;
  readonly #target: ChatsTarget;
  readonly #lines: KnownLines;
  readonly #secrets: TalkSecrets;
  readonly #onClosed: () => void;
  readonly #onLimited: (waitMs: number | undefined) => void;
  /** The last lines read from the store, each with what of the list's row it goes by. */
  readonly #lasts = new Map<string, { readonly by: string; readonly last: LastOf | undefined }>();
  /** The account's newest talk card as last read and borne out, with when. */
  #ownCard: { readonly card: OwnCard | undefined; readonly at: number } | undefined;
  /** The card held of each contact as last read, with when. */
  readonly #theirs = new Map<string, { readonly card: TheirCard; readonly at: number }>();
  /** The account's newest card while every chat of the list may not have an own entry with it yet (rule 18): each chat opened here puts it in. */
  owed: TalkNumber | undefined;

  constructor(
    input: ChatsInput,
    phone: PhoneChats,
    kept: KeptChats,
    {
      own,
      target,
      onClosed,
      onLimited,
    }: {
      readonly own: OwnChatCalls;
      readonly target: ChatsTarget;
      readonly onClosed: () => void;
      readonly onLimited: (waitMs: number | undefined) => void;
    },
  ) {
    const { open, presence } = input;
    this.#input = input;
    this.phone = phone;
    this.kept = kept;
    this.#own = own;
    this.#target = target;
    this.#onClosed = onClosed;
    this.#onLimited = onLimited;
    this.list = new ChatList({ calls: own, open, presence, kept, onClosed, chatOf: (account) => this.chatOf(account) });
    this.#lines = new KnownLines({ core: phone.core, chain: phone, kept, read: input.line, pins: (contact) => input.pins(phone.account(), contact) });
    this.#secrets = new TalkSecrets({ records: input.talkRecords, openTalk: (record) => phone.openTalk(record) });
  }

  /** The name of the person's chat with an account; undefined for their own, and for what is no account. */
  chatOf(account: string): string | undefined {
    return nameOf(this.phone, accountBytes(account));
  }

  chatWith(account: string, other: Uint8Array): OpenChat | undefined {
    const chat = nameOf(this.phone, other);
    if (chat === undefined) {
      return;
    }
    const { open, presence, follow, mismatched } = this.#input;
    return new OpenChat({
      core: this.phone.core,
      pair: { chat, me: this.phone.account(), other },
      kept: this.kept,
      calls: chatCalls(this.#target, chat),
      passes: new ChatPasses(chat, async () => {
        const answer = await this.#own.pass(other);
        if (!answer.ok && answer.code === "rate_limited") {
          // the account asked for too many passes: the walk over the list stops opening chats for as long (./card-walk.ts)
          this.#onLimited(answer.waitMs);
        }
        return answer;
      }),
      lines: this.#lines,
      secrets: this.#secrets,
      open,
      presence,
      ownCard: (fresh) => this.ownCard(fresh),
      theirCard: () => this.theirCard(other),
      row: () => this.list.row(chat),
      onRead: (place) => this.list.markRead(chat, place),
      isMismatched: () => mismatched.has(account),
      follow: (reach, says) => follow(account, reach, says),
      onClosed: this.#onClosed,
      cardOwed: () => this.owed,
    });
  }

  /** The last line of a chat of the list, from `open` where a screen shows it. */
  lastOf(row: ChatListRow, open: OpenChat | undefined): LastOf | undefined {
    if (open !== undefined && open.view.newest > 0) {
      this.#lasts.delete(row.chat);
      return lastOf(row, linesOpen(open.view));
    }
    const by = JSON.stringify([row.newest, row.spans]);
    const known = this.#lasts.get(row.chat);
    if (known?.by === by) {
      return known.last;
    }
    try {
      const last = lastOf(row, linesKept(this.kept.place(row.chat)));
      this.#lasts.set(row.chat, { by, last });
      return last;
    } catch {
      // the store doesn't open just now: who wrote it and when is known all the same
      return lastOf(row, { newest: 0, line: () => undefined });
    }
  }

  /**
   * The account's newest talk card from its record, as this device's own chain bears it out (the chats spec, rule 20): what every message, set, entry and
   * removal here is signed under. Read again after 10 minutes, or with `fresh`; undefined while there is none or no answer.
   */
  async ownCard(fresh = false): Promise<OwnCard | undefined> {
    if (!fresh && this.#ownCard !== undefined && this.#ownCard.card !== undefined && Date.now() - this.#ownCard.at < CARD_READ_MS) {
      return this.#ownCard.card;
    }
    const served = await this.#input.talkCard(this.phone.account()).catch(() => undefined);
    const keys = served === undefined || served === "none" ? undefined : this.phone.checkOwnCard(served);
    const card = keys === undefined || served === undefined || served === "none" ? undefined : { card: served, keys };
    this.#ownCard = { card, at: Date.now() };
    return card;
  }

  /**
   * The talk card this device holds of `other`, which passed its check against the pin; none held for someone who is no contact. Each send asks it, so it is
   * read once a minute at most.
   */
  async theirCard(other: Uint8Array): Promise<TheirCard | undefined> {
    const account = encodeBase64url(other);
    const known = this.#theirs.get(account);
    if (known !== undefined && Date.now() - known.at < THEIR_CARD_MS) {
      return known.card;
    }
    const held = await this.#input.contactCard(this.phone.account(), other).catch(() => undefined);
    if (held === undefined) {
      return;
    }
    const card = held === "none" ? { conflict: false } : held;
    this.#theirs.set(account, { card, at: Date.now() });
    return card;
  }

  /**
   * How many messages wait to be sent, which signing out would lose: all that the chat didn't take, and the removals that didn't go; undefined while the store
   * doesn't say.
   */
  unsent(): number | undefined {
    if (!this.kept.isOpen) {
      return;
    }
    try {
      // a removal that waits is lost with them too: what the person took back would stay with the other person
      return this.kept
        .owedChats()
        .reduce((count, { chat }) => count + this.kept.waiting(chat).filter(({ taken }) => taken === undefined).length + this.kept.removing(chat).length, 0);
    } catch {
      return;
    }
  }

  /**
   * The alert keys' inputs (../notifications/alert-keys.ts): the account's newest card, read afresh, the record's secrets of that card, and the contacts as this device holds
   * them, those written with last first (`lastAt`). Undefined while any of it can't be read, or where the build opens no alerts.
   */
  async alertItem(lastAt: ReadonlyMap<string, number>): Promise<AlertItem | undefined> {
    const read = this.#input.alertPeople;
    if (read === undefined) {
      return;
    }
    const [own, held] = await Promise.all([this.ownCard(true), read(this.phone.account()).catch(() => undefined)]);
    if (own === undefined || held === undefined || !(await this.#secrets.read())) {
      return;
    }
    const talk = this.#secrets.open.find(({ keys }) => keys.rotations === own.keys.rotations && keys.n === own.keys.n);
    if (talk === undefined) {
      return;
    }
    const people = alertPeopleOf(held.candidates, held.blocked, lastAt);
    return {
      marks: alertMarks(own.card, people),
      seal: (alertPk) => sealLeavingOut(people, (given) => talk.sealAlertKeys({ newest: own.card, alertPk, people: given })),
    };
  }

  stop(): void {
    this.list.stop();
    this.#secrets.close();
    this.kept.close();
  }
}

/** How a chat stands with no device to open it, by how all of them do. */
const STANDS: Readonly<Record<ChatsStand, ChatStand>> = { starting: "checking", open: "checking", shut: "shut", update: "update", closed: "closed" };

class PhonesChats implements OwnChats {
  readonly #input: ChatsInput;
  readonly #target: ChatsTarget;
  readonly #own: OwnChatCalls;
  readonly #listeners = new Set<() => void>();
  readonly #shown = new Map<string, ShownChat>();
  #run: Run | undefined;
  #stand: ChatsStand = "starting";
  /** What waited to be sent when there was last a store to say it, for where none is any more. */
  #unsent: number | undefined;
  #view: ChatsView | undefined;
  #isOn: boolean = false;
  #isLooking: boolean = false;
  #isAgain: boolean = false;
  #watchers = 0;
  #unwatch: (() => void) | undefined;
  readonly #gaps = new Gaps();
  readonly #next = new Later();
  /** Whether each contact's app made keys for chats, as their record last said, with when; and the reads on their way. */
  readonly #reach = new Map<string, { readonly is: "yes" | "not_yet"; readonly at: number }>();
  readonly #reading = new Set<string>();
  /** The chats held open, with no screen needed, while something of the person's waits to go in them. */
  readonly #drains = new Map<string, OneChat>();
  /** The walk that puts the account's newest card into every chat of the list (rule 18), over the device there is now. */
  #walk: CardWalk | undefined;
  constructor(input: ChatsInput) {
    this.#input = input;
    this.#target = { edgeOrigin: input.edgeOrigin, ...(input.fetch === undefined ? {} : { fetch: input.fetch }) };
    this.#own = ownChatCalls(this.#target, () => this.#signer());
  }

  get view(): ChatsView {
    this.#view ??= this.#look();
    return this.#view;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  start(): () => void {
    const { presence, mismatched } = this.#input;
    this.#isOn = true;
    const stops = [
      presence.subscribe((event) => this.#front(event === "back")),
      mismatched.subscribe(() => {
        for (const { chat } of this.#shown.values()) {
          chat?.look();
        }
        this.#walk?.unpark("link_again");
        this.#tell();
      }),
      this.#input.cardLooked(() => this.#walk?.look()),
    ];
    void this.#take();
    return () => {
      this.#isOn = false;
      for (const stop of stops) {
        stop();
      }
      this.#next.cancel();
      for (const chat of this.#drains.values()) {
        chat.close();
      }
      this.#drains.clear();
      this.#end("starting");
    };
  }

  watch(): () => void {
    this.#watchers += 1;
    this.#unwatch ??= this.#run?.list.watch();
    let isWatching = true;
    return () => {
      if (!isWatching) {
        return;
      }
      isWatching = false;
      this.#watchers -= 1;
      if (this.#watchers === 0) {
        this.#unwatch?.();
        this.#unwatch = undefined;
      }
    };
  }

  open(account: string): OneChat | undefined {
    const other = accountBytes(account);
    const run = this.#run;
    if (other === undefined || (run !== undefined && nameOf(run.phone, other) === undefined)) {
      return;
    }
    let shown = this.#shown.get(account);
    if (shown === undefined) {
      shown = new ShownChat(account, other, STANDS[this.#stand], () => this.#unused(account));
      this.#shown.set(account, shown);
      this.#put(shown);
    }
    return shown.forScreen();
  }

  /**
   * Whether a contact's app made keys for chats, as the talk card in their record says (the chats spec, rule 14): `not_yet` where the record has none. Read when
   * asked, and again once it is 10 minutes old; undefined until it is known.
   */
  reach(account: string): "yes" | "not_yet" | undefined {
    const known = this.#reach.get(account);
    const run = this.#run;
    if ((known === undefined || Date.now() - known.at >= CARD_READ_MS) && run !== undefined && !this.#reading.has(account)) {
      const other = accountBytes(account);
      if (other !== undefined && run.chatOf(account) !== undefined) {
        this.#reading.add(account);
        void this.#readReach(account, other);
      }
    }
    return known?.is;
  }

  async #readReach(account: string, other: Uint8Array): Promise<void> {
    const card = await this.#input.talkCard(other).catch(() => undefined);
    this.#reading.delete(account);
    if (card !== undefined && this.#isOn) {
      this.#reach.set(account, { is: card === "none" ? "not_yet" : "yes", at: Date.now() });
      this.#tell();
    }
  }

  setMuted(account: string, muted: boolean): Promise<boolean> {
    return this.#change(account, (chat) => ({ chat, muted }));
  }

  setHidden(account: string, hidden: boolean): Promise<boolean> {
    return this.#change(account, (chat) => ({ chat, hidden }));
  }

  async #change(account: string, change: (chat: string) => Parameters<ChatList["change"]>[0]): Promise<boolean> {
    const run = this.#run;
    const chat = run === undefined ? undefined : nameOf(run.phone, accountBytes(account));
    return run !== undefined && chat !== undefined && (await run.list.change(change(chat))).ok;
  }

  async keepListed(account: string): Promise<boolean> {
    // whether the Sylo lives on the person's computer is the device's to say: only there is the own object asked, and only that ask needs a signer
    const phone = await this.#input.phone().catch(() => undefined);
    if (phone === "none") {
      // a device with no part in chats, a phone whose core is older than the talk keys among them, still knows where its Sylo lives: one in the cloud tells
      // the own object itself, and only at home does the removal wait for another device of the person's, which finds it whole
      return (await this.#input.livesAtHome().catch(() => undefined)) === false;
    }
    if (phone === undefined) {
      // it doesn't open just now: asked again
      return false;
    }
    const chat = phone.livesAtHome() ? nameOf(phone, accountBytes(account)) : undefined;
    if (chat === undefined) {
      // a Sylo that isn't on the person's computer tells the object itself, and what is no account has no chat
      return true;
    }
    // with no signer this is `no_device`, which is asked again
    const answer = await this.#own.set({ chat, hidden: false });
    // any other refusal is its last word: there is no such chat, or none at all where this app is signed in
    return answer.ok || !ASKED_AGAIN.includes(answer.code);
  }

  async alertItem(): Promise<AlertItem | "none" | undefined> {
    const run = this.#run;
    if (run === undefined) {
      // a phone with no part in chats, or whose chats were closed, has nothing to open an alert with; one that doesn't open just now is asked again later
      return this.#stand === "update" || this.#stand === "closed" ? "none" : undefined;
    }
    const view = this.view;
    const lastAt = new Map([...view.shown, ...view.hidden].map((chat) => [chat.account, chat.at]));
    return run.alertItem(lastAt);
  }

  /** The app came to the front, after its sockets were let go of when `isBack`. */
  #front(isBack: boolean): void {
    if (this.#isBehind()) {
      // the walk's waits run on, and each looks whether the app is behind when it ends
      this.#next.cancel();
      return;
    }
    if (this.#stand !== "closed" && (isBack || this.#run === undefined)) {
      this.#gaps.reset();
      void this.#take();
      this.#owe();
    }
    // after a short trip to the background too, which lets no socket go
    this.#walk?.front();
  }

  #isBehind(): boolean {
    return this.#input.presence.isAway() || this.#input.presence.isHidden();
  }

  /** Holds open each chat where something of the person's waits to go, as long as it does: it goes with the app in front, whether or not a screen shows it. */
  #owe(): void {
    const run = this.#run;
    let owed: readonly { readonly with: string }[] = [];
    try {
      owed = run?.kept.owedChats() ?? [];
    } catch {
      // the store doesn't open just now: what waits goes when it does
    }
    for (const { with: account } of owed) {
      if (!this.#drains.has(account)) {
        const chat = this.open(account);
        if (chat !== undefined) {
          this.#drains.set(account, chat);
        }
      }
    }
    this.#drained();
  }

  /** Lets go of the chats where nothing waits to go by itself any more. */
  #drained(): void {
    for (const [account, chat] of this.#drains) {
      const shown = this.#shown.get(account);
      if (shown?.chat !== undefined && !shown.owes && shown.chat.view.stand !== "checking") {
        this.#drains.delete(account);
        chat.close();
      }
    }
  }

  /** Whether the phone's device is the one all this is over: begins where there is none, and anew where another took its place. */
  async #take(): Promise<void> {
    if (this.#isLooking) {
      this.#isAgain = true;
      return;
    }
    this.#isLooking = true;
    this.#next.cancel();
    do {
      this.#isAgain = false;
      const phone = await this.#input.phone().catch(() => undefined);
      if (this.#isOn && this.#stand !== "closed") {
        this.#begin(phone);
      }
    } while (this.#isAgain && this.#isOn);
    this.#isLooking = false;
  }

  #begin(phone: PhoneChats | "none" | undefined): void {
    if (phone === "none") {
      this.#end("update");
      return;
    }
    if (phone === undefined) {
      // a device that doesn't open just now takes nothing from what is on the screen
      if (this.#run === undefined) {
        this.#end("shut");
      }
      this.#later();
      return;
    }
    if (this.#run?.phone === phone && this.#run.kept.isOpen) {
      this.#gaps.reset();
      return;
    }
    this.#end("starting");
    let kept: KeptChats | undefined;
    try {
      kept = openKeptChats(phone);
    } catch {
      this.#end("shut");
      this.#later();
      return;
    }
    if (kept === undefined) {
      this.#end("update");
      return;
    }
    this.#over(phone, kept);
  }

  #over(phone: PhoneChats, kept: KeptChats): void {
    this.#gaps.reset();
    const run = new Run(this.#input, phone, kept, {
      own: this.#own,
      target: this.#target,
      onClosed: () => this.#end("closed"),
      onLimited: (waitMs) => this.#walk?.limited(waitMs),
    });
    this.#run = run;
    this.#stand = "open";
    const walk = new CardWalk({
      cardOwed: () => this.#input.cardOwed(phone.account()),
      cardInChats: (number) => this.#input.cardInChats(phone.account(), number),
      isBehind: () => this.#isBehind(),
      list: run.list,
      open: (account) => this.open(account),
      openChat: (account) => this.#shown.get(account)?.chat,
      kept,
      onOwed: (number) => {
        run.owed = number;
        for (const { chat } of this.#shown.values()) {
          chat?.lookForCard();
        }
      },
    });
    this.#walk = walk;
    run.list.subscribe(() => {
      this.#tell();
      walk.step();
    });
    this.#unwatch = this.#watchers > 0 ? run.list.watch() : undefined;
    for (const shown of this.#shown.values()) {
      this.#put(shown);
    }
    this.#owe();
    this.#tell();
    walk.look();
  }

  /** What signs for the account's own object now. When that is another device than all this is over, everything begins anew. */
  async #signer(): Promise<ChatSigner | undefined> {
    const signer = await this.#input.signer();
    if (signer !== undefined && this.#run !== undefined && signer !== this.#run.phone) {
      void this.#take();
    }
    return signer === undefined ? undefined : { account: () => signer.account(), requestProof: async (request) => signer.requestProof(request) };
  }

  #end(stand: ChatsStand): void {
    const run = this.#run;
    if (run !== undefined) {
      this.#unsent = run.unsent();
    }
    this.#run = undefined;
    this.#unwatch?.();
    this.#unwatch = undefined;
    this.#stand = stand;
    this.#walk?.stop();
    this.#walk = undefined;
    for (const shown of this.#shown.values()) {
      shown.over(undefined, STANDS[stand]);
    }
    run?.stop();
    this.#tell();
  }

  /** Opens the chat of a screen over the device there is now. */
  #put(shown: ShownChat): void {
    const chat = this.#run?.chatWith(shown.account, shown.other);
    shown.over(chat, STANDS[this.#stand], () => {
      if (chat?.view.stand === "shut") {
        // the store opens by its device's keys: another device may have taken its place
        this.#later();
      }
      this.#drained();
      this.#walk?.step();
      this.#tell();
    });
  }

  #unused(account: string): void {
    const shown = this.#shown.get(account);
    if (shown?.owes === true && this.#isOn && !this.#drains.has(account)) {
      // the last screen is gone and something of the person's still waits to go: the chat stays open for it, with the app in front
      this.#drains.set(account, shown.forScreen());
      return;
    }
    shown?.end();
    this.#shown.delete(account);
    this.#tell();
  }

  #later(): void {
    if (this.#isOn && !this.#next.isSet && !this.#input.presence.isAway() && !this.#input.presence.isHidden()) {
      this.#next.in(this.#gaps.next(), () => void this.#take());
    }
  }

  #look(): ChatsView {
    const run = this.#run;
    if (run === undefined) {
      // where there is no store nothing can wait in one, but what waited when chats ended is still kept
      const unsent = this.#stand === "update" || this.#stand === "closed" ? (this.#unsent ?? 0) : undefined;
      return { stand: this.#stand, shown: [], hidden: [], isRead: false, unread: 0, unsent };
    }
    const { rows, hidden, isRead } = run.list.view;
    const shown = this.#listed(run, rows);
    const unread = shown.reduce((sum, each) => sum + (each.muted ? 0 : each.unread), 0);
    return { stand: this.#stand, shown, hidden: this.#listed(run, hidden), isRead, unread, unsent: run.unsent() };
  }

  /**
   * The chats of rows as the list shows them: one for each account, and only where the row's chat is the one with the account it names, as the list takes
   * them. The words of a contact whose keys the pin keeper found not to be the ones it knew aren't shown: the chat says to link again (rule 21).
   */
  #listed(run: Run, rows: readonly ChatListRow[]): readonly ListedChat[] {
    const seen = new Set<string>();
    return rows
      .flatMap((row) => {
        if (seen.has(row.with) || run.chatOf(row.with) !== row.chat) {
          return [];
        }
        seen.add(row.with);
        const found = run.lastOf(row, this.#shown.get(row.with)?.chat);
        if (found === undefined) {
          return [];
        }
        const { last, at } = found;
        const shows = last.as === "words" && this.#input.mismatched.has(row.with) ? { as: "unchecked" as const, mine: last.mine } : last;
        return [{ account: row.with, last: shows, at, unread: row.unread, muted: row.muted }];
      })
      .sort((one, two) => two.at - one.at);
  }

  #tell(): void {
    this.#view = undefined;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

export function createChats(input: ChatsInput): OwnChats {
  return new PhonesChats(input);
}

/**
 * A session's chats. There are none, and nothing of the device's is asked for them, while they are off, and anywhere but on a phone: a browser's socket takes
 * no header, which the desktop app's web view is too (./phone-socket.ts), and neither has a store that no backup holds.
 */
export function chatsHere({
  enabled,
  place,
  source,
  ...rest
}: Omit<ChatsInput, keyof ChatsSource> & {
  readonly enabled: boolean;
  readonly place: PeoplePlace;
  readonly source: () => ChatsSource | undefined;
}): OwnChats | undefined {
  const given = enabled && place === "phone" ? source() : undefined;
  return given === undefined ? undefined : createChats({ ...rest, ...given });
}
