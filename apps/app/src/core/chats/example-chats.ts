// The person's chats as the screens see them (./face.ts), served from fixed examples: one contact for each state a chat can be in, for tests and for looking
// at the screens. Nothing here reaches a store, a key or a server, and no code of the app's reaches this.
//
//   const chats = new ExampleChats();                  // every example in one list; `EXAMPLES` says what each shows, and whose it is
//   chats.open(EXAMPLES.missing.account)?.view.rows
//   new ExampleChats({ stand: "shut" }).view           // the other ways the whole list can stand
//
// What a person does works on the examples: a message goes after `takesMs`, a removal and a read mark at once.
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  BEFORE_REPORTED,
  type ChatRow,
  type Chats,
  type ChatsStand,
  type ChatsView,
  type LastLine,
  type ListedChat,
  MOST_WORDS,
  type OneChat,
  type OneChatView,
  type OwnState,
  type PlaceRow,
  type QuietRow,
  type ReportedChat,
  type WordsRow,
  type Writing,
} from "./face.ts";

/** The moment the examples are written for: a Wednesday, a while after the newest message. */
export const EXAMPLE_NOW = Date.UTC(2026, 11, 23, 14, 41);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A row with how long ago it was, and with no key yet. */
type Seed = (Omit<WordsRow, "key" | "at" | "answers"> & { readonly answers?: number } & Ago) | (Omit<PlaceRow, "key" | "at"> & Ago) | Omit<QuietRow, "key">;
interface Ago {
  readonly ago: number;
}

const theirs = (words: string, ago: number, more: { readonly answers?: number } = {}): Seed => ({ is: "words", mine: false, words, ago, ...more });
const mine = (words: string, ago: number, more: { readonly answers?: number; readonly state?: OwnState } = {}): Seed => ({
  is: "words",
  mine: true,
  words,
  ago,
  state: "sent",
  ...more,
});

export interface Example {
  /** The contact's account, and the name their page would have. */
  readonly account: string;
  readonly name: string;
  readonly shows: string;
  readonly rows: readonly Seed[];
  /** What `older` brings. */
  readonly earlier?: readonly Seed[];
  readonly isBeingRead?: boolean;
  readonly isOffline?: boolean;
  readonly writing?: Writing;
  readonly unread?: number;
  readonly muted?: boolean;
  readonly hidden?: boolean;
  /** The list hasn't read the newest message on this phone. */
  readonly isUnreadHere?: boolean;
  /** The contact's app never made keys for chats, or that isn't known. */
  readonly reach?: "not_yet" | "unknown";
}

let made = 0;
/** One contact more, each with an account id of their own. */
function example(name: string, shows: string, rows: readonly Seed[], more: Partial<Example> = {}): Example {
  made += 1;
  return { account: encodeBase64url(new Uint8Array(32).fill(made)), name, shows, rows, ...more };
}

const LONG_AGO: readonly Seed[] = Array.from({ length: 40 }, (_, at) => {
  const ago = 9 * DAY - at * HOUR;
  return at % 3 === 0 ? mine(`Then the ${at + 1}th one, and that was all`, ago) : theirs(`Number ${at + 1} of the old ones`, ago);
});

export const EXAMPLES = {
  talking: example(
    "Sam Lee",
    "Two people talking: an answer to one message, one unread, and Sent under the newest own one",
    [
      theirs("Morning!", 21 * MINUTE + HOUR),
      theirs("Are we still on for dinner?", 20 * MINUTE + HOUR),
      mine("Yes! Is 7 okay?", 18 * MINUTE + HOUR),
      theirs("Perfect", 17 * MINUTE + HOUR),
      mine("Should I bring anything?", 15 * MINUTE + HOUR),
      theirs("Just yourself. And that story about the ferry", 14 * MINUTE + HOUR, { answers: 4 }),
      mine("See you! Ring the blue door", 4 * MINUTE),
      theirs("Ha, deal. See you at 7", 3 * MINUTE),
    ],
    { unread: 1 },
  ),
  mineLast: example("Kim Ortega", "The newest message is the person's own", [theirs("Which train?", DAY + 9 * MINUTE), mine("The 6:40, got it", DAY)]),
  empty: example("Jo Tan", "Nothing in it yet: Say hi to Jo", []),
  notYet: example("Marta Diaz", "Their app never made keys for chats: Marta can't get messages yet", [], { reach: "not_yet" }),
  reachUnknown: example("Ines Moreau", "Whether they can get messages isn't known yet", [], { reach: "unknown" }),
  reading: example("Theo Park", "The chat is being read for the first time: neither rows nor Say hi", [], { isBeingRead: true }),
  older: example("Ada Novak", "More before the first row, which older() brings", [theirs("Back home", 2 * DAY), mine("Good to know", 2 * DAY - MINUTE)], {
    earlier: LONG_AGO,
  }),
  sending: example("Luis Romero", "The newest own message is on its way", [theirs("Did you land?", 5 * MINUTE), mine("Just now", 0, { state: "sending" })]),
  offline: example(
    "Noor Haddad",
    "Nobody answers: what was kept is shown, and what is written waits",
    [theirs("Call me when you can", HOUR), mine("On the train, no signal", 2 * MINUTE, { state: "waiting" })],
    { isOffline: true },
  ),
  theyWait: example(
    "Sam Okafor",
    "Sam can't get messages right now, and what is written goes by itself later",
    [
      theirs("Table's booked for 10", 9 * MINUTE),
      theirs("I'm by the window", 8 * MINUTE),
      mine("On my way", 5 * MINUTE, { state: "waiting" }),
      mine("Running late, ten minutes", 4 * MINUTE, { state: "waiting" }),
    ],
    { writing: { may: true, waits: "for_them" } },
  ),
  paused: example(
    "Kim Silva",
    "The person's Sylo lives on their computer, and their chats wait",
    [theirs("Lunch on Friday?", 9 * MINUTE), mine("Yes please", 7 * MINUTE, { state: "waiting" })],
    { writing: { may: true, waits: "for_computer" } },
  ),
  failed: example("Sam Weber", "One didn't go: Not sent. Try again", [
    theirs("Did you get the tickets?", 21 * MINUTE),
    mine("Yes! Row F", 20 * MINUTE),
    theirs("Amazing", 19 * MINUTE),
    mine("I'll send them to you now", 17 * MINUTE, { state: "failed" }),
  ]),
  missing: example("Sam Ito", "Messages that are missing, of either person, and one that can't be checked yet", [
    theirs("Morning!", 80 * MINUTE),
    mine("Morning! Still on for tonight?", 79 * MINUTE),
    { is: "missing", mine: false },
    theirs("So see you at 7", 60 * MINUTE),
    { is: "missing", mine: true },
    mine("Perfect", 59 * MINUTE),
    { is: "later", mine: false, ago: 2 * MINUTE },
  ]),
  unchecked: example("Dana Fischer", "Words that couldn't be checked: one message, and several in a row", [
    theirs("Hello again", 3 * HOUR),
    { is: "unchecked", mine: false, ago: 2 * HOUR },
    mine("What did you say?", HOUR),
    { is: "unchecked", mine: false, ago: 30 * MINUTE, many: true },
  ]),
  differs: example("Ravi Shah", "The two may not see the same messages, said under the one that shows it", [
    theirs("As I said above", 40 * MINUTE),
    { is: "differs", mine: false },
    mine("I don't see it", 38 * MINUTE),
  ]),
  newer: example("Priya Rao", "A message only a newer app can show", [
    theirs("How's the view?", 21 * MINUTE),
    mine("Wish you were here", 20 * MINUTE),
    { is: "update", mine: false, ago: 19 * MINUTE },
  ]),
  removed: example("Omar Aziz", "Messages that were taken back, one of each, and an answer to one of them", [
    { is: "removed", mine: false, ago: 50 * MINUTE },
    theirs("Never mind that", 49 * MINUTE, { answers: 0 }),
    { is: "removed", mine: true, ago: 48 * MINUTE },
  ]),
  linkAgain: example(
    "Jo Lindqvist",
    "They started over: Link with Jo again to go on",
    [theirs("Thanks for the lift!", 2 * DAY), mine("Any time", 2 * DAY - MINUTE)],
    {
      writing: { may: false, why: "link_again" },
    },
  ),
  notConnected: example(
    "Jo Costa",
    "Jo isn't connected any more, the chat can still be read, and what waited wasn't sent",
    [theirs("Thanks for the lift!", 3 * DAY), mine("Any time", 3 * DAY - MINUTE), mine("Still there?", 2 * DAY, { state: "failed" })],
    { writing: { may: false, why: "not_connected" } },
  ),
  closed: example("Lena Vogel", "This chat was closed", [theirs("Hey", 5 * DAY)], { writing: { may: false, why: "closed" } }),
  broken: example("Pavel Horak", "Something in this chat doesn't match", [theirs("All good here", 4 * HOUR), mine("Same", 3 * HOUR)], {
    writing: { may: false, why: "broken" },
  }),
  update: example("Aiko Mori", "Only a newer app can go on in it", [theirs("Try the new thing", 6 * HOUR)], { writing: { may: false, why: "update" } }),
  shut: example("Ben Adeyemi", "This phone can't open what it keeps of it just now", [], { writing: { may: false, why: "shut" }, isBeingRead: true }),
  elsewhere: example(
    "Rosa Lima",
    "A browser's chat that no phone or computer of the person's began: it is started there",
    [theirs("Are you around later?", 40 * MINUTE)],
    {
      writing: { may: false, why: "elsewhere" },
    },
  ),
  unreadHere: example("Clara Jensen", "The list knows only who wrote the newest one and when", [theirs("Look at this", 12 * MINUTE)], {
    unread: 3,
    isUnreadHere: true,
  }),
  muted: example(
    "Hugo Martin",
    "Muted: its number is grey and counts for no badge",
    [theirs("And another one", 25 * MINUTE), theirs("Last one", 24 * MINUTE)],
    {
      unread: 12,
      muted: true,
    },
  ),
  hidden: example("Ivy Chen", "Taken off the list", [mine("Bye for now", 20 * DAY)], { hidden: true }),
} satisfies Record<string, Example>;

export interface ExampleInput {
  /** The examples to serve, every one of them when left out. */
  readonly of?: readonly Example[];
  /** Any but `open` serves no list, as the app wouldn't. */
  readonly stand?: ChatsStand;
  /** The list wasn't read since the app started. */
  readonly isKept?: boolean;
  /** When it is, for the times of the messages. */
  readonly now?: number;
  /** How long a message, and what is older, takes to come. */
  readonly takesMs?: number;
  /** Nobody answers what the list is asked. */
  readonly isUnanswered?: boolean;
  /** They are a browser's chats (`Chats.isBrowser`). */
  readonly isBrowser?: boolean;
  /** The store turns back each message it took, after `takesMs`: its row goes, and the screen is told to give the words back (`send`'s `onLost`). */
  readonly losesWrites?: boolean;
}

const isMessage = (row: ChatRow): row is WordsRow | PlaceRow => "at" in row;

/** A report from the examples, as ./reported.ts makes one from a phone's store: the words rows up to the reported one of theirs, 20 before it at most. */
function reportedOf(rows: readonly ChatRow[], key: string | undefined): ReportedChat | undefined {
  const said = rows.filter((row): row is WordsRow => row.is === "words" && (row.state === undefined || row.state === "sent"));
  const at = key === undefined ? said.findLastIndex((row) => !row.mine) : said.findIndex((row) => row.key === key && !row.mine);
  if (at < 0) {
    return;
  }
  const carried = said.slice(Math.max(0, at - BEFORE_REPORTED), at + 1);
  const messages = carried.map((row, index) => ({
    seq: index + 1,
    mine: row.mine,
    at: row.at,
    words: row.words,
    signed: new TextEncoder().encode(row.words),
  }));
  return { name: `d.${"e".repeat(43)}`, messages, cards: [new TextEncoder().encode("example card")], short: false };
}
const isUnsent = (row: ChatRow): boolean => row.is === "words" && (row.state === "sending" || row.state === "waiting");

/** The rows as a screen has them: `sent` stands under the newest own message alone. */
function shownRows(rows: readonly ChatRow[]): readonly ChatRow[] {
  const newest = rows.findLastIndex((row) => row.is === "words" && row.mine);
  return rows.map((row, at) => {
    if (row.is !== "words" || row.state !== "sent" || at === newest) {
      return row;
    }
    const { state: _, ...rest } = row;
    return rest;
  });
}

function lineOf(row: WordsRow | PlaceRow): LastLine {
  if (row.is === "words") {
    const state = row.state === "sent" ? undefined : row.state;
    return { as: "words", mine: row.mine, words: row.words, ...(state === undefined ? {} : { state }) };
  }
  return { as: row.is === "later" ? "unchecked" : row.is, mine: row.mine };
}

const answerTo = (row: ChatRow): NonNullable<WordsRow["answers"]> => ({ key: row.key, mine: row.mine, ...(row.is === "words" ? { words: row.words } : {}) });

/** The row a seed becomes, after the rows `before` it. */
function rowOf(seed: Seed, key: string, now: number, before: readonly ChatRow[]): ChatRow {
  if (!("ago" in seed)) {
    return { ...seed, key };
  }
  const { ago, ...rest } = seed;
  if (rest.is !== "words") {
    return { ...rest, key, at: now - ago };
  }
  const { answers, ...words } = rest;
  const to = answers === undefined ? undefined : before[answers];
  return { ...words, key, at: now - ago, ...(to === undefined ? {} : { answers: answerTo(to) }) };
}

class ExampleChat {
  readonly example: Example;
  readonly #now: number;
  #rows: readonly ChatRow[];
  #before: OneChatView["before"];
  #made = 0;
  unread: number;
  muted: boolean;
  hidden: boolean;
  view: OneChatView;
  readonly #listeners = new Set<() => void>();
  readonly #onChange: () => void;

  constructor(of: Example, now: number, onChange: () => void) {
    this.example = of;
    this.#now = now;
    this.#onChange = onChange;
    this.#rows = this.#rowsOf(of.rows);
    this.#before = of.earlier === undefined ? "none" : "more";
    this.unread = of.unread ?? 0;
    this.muted = of.muted ?? false;
    this.hidden = of.hidden ?? false;
    this.view = this.#look();
  }

  get rows(): readonly ChatRow[] {
    return this.#rows;
  }

  get before(): OneChatView["before"] {
    return this.#before;
  }

  get writing(): Writing {
    return this.example.writing ?? { may: true };
  }

  /** The list's row of it; undefined while nothing was ever written in it. */
  get listed(): ListedChat | undefined {
    const row = this.#rows.findLast(isMessage);
    if (row === undefined) {
      return undefined;
    }
    const last: LastLine = this.example.isUnreadHere === true ? { as: "unread_here", mine: row.mine } : lineOf(row);
    return { account: this.example.account, last, at: row.at, unread: this.unread, muted: this.muted };
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  put(rows: readonly ChatRow[], before = this.#before): void {
    this.#rows = rows;
    this.#before = before;
    this.told();
  }

  /** Puts another row in the place of the one with this key, or none. */
  change(key: string, to: (row: ChatRow) => ChatRow | undefined): void {
    this.put(this.#rows.flatMap((row) => (row.key === key ? (to(row) ?? []) : [row])));
  }

  /** Puts the example's earlier rows before the others. */
  earlier(): void {
    this.put([...this.#rowsOf(this.example.earlier ?? []), ...this.#rows], "none");
  }

  told(): void {
    this.view = this.#look();
    for (const listener of [...this.#listeners]) {
      listener();
    }
    this.#onChange();
  }

  newKey(): string {
    this.#made += 1;
    return `${this.example.account}:${this.#made}`;
  }

  #rowsOf(seeds: readonly Seed[]): readonly ChatRow[] {
    const rows: ChatRow[] = [];
    for (const seed of seeds) {
      rows.push(rowOf(seed, this.newKey(), this.#now, rows));
    }
    return rows;
  }

  #look(): OneChatView {
    const { isBeingRead, isOffline } = this.example;
    const isEmpty = this.#rows.length === 0 && isBeingRead !== true && this.#before === "none";
    return { rows: shownRows(this.#rows), isEmpty, before: this.#before, isOffline: isOffline ?? false, writing: this.writing };
  }
}

export class ExampleChats implements Chats {
  readonly #input: ExampleInput;
  readonly #chats: ReadonlyMap<string, ExampleChat>;
  readonly #listeners = new Set<() => void>();
  readonly #takesMs: number;
  /** How many screens show the list now. */
  watchers = 0;
  view: ChatsView;

  get isBrowser(): boolean {
    return this.#input.isBrowser === true;
  }

  constructor(input: ExampleInput = {}) {
    this.#input = input;
    this.#takesMs = input.takesMs ?? 600;
    const of: readonly Example[] = input.of ?? Object.values(EXAMPLES);
    this.#chats = new Map(of.map((each) => [each.account, new ExampleChat(each, input.now ?? EXAMPLE_NOW, () => this.#told())]));
    this.view = this.#look();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  watch(): () => void {
    this.watchers += 1;
    return () => {
      this.watchers -= 1;
    };
  }

  open(account: string): OneChat | undefined {
    const chat = this.#chats.get(account);
    if (chat === undefined) {
      return;
    }
    const stops = new Set<() => void>();
    return {
      get view() {
        return chat.view;
      },
      subscribe: (listener) => {
        const stop = chat.subscribe(listener);
        stops.add(stop);
        return stop;
      },
      send: (words, answers, onLost) => this.#send(chat, words, answers, onLost),
      retry: (key) => {
        if (chat.writing.may) {
          chat.change(key, (row) => (row.is === "words" && row.state === "failed" ? { ...row, state: this.#leaves(chat, key) } : row));
        }
      },
      remove: (key) => chat.change(key, (row) => taken(row)),
      reported: (key) => reportedOf(chat.rows, key),
      older: () => {
        if (chat.before === "more") {
          chat.put(chat.rows, "reading");
          setTimeout(() => chat.earlier(), this.#takesMs);
        }
      },
      read: (key) => {
        const after = chat.rows.slice(chat.rows.findIndex((row) => row.key === key) + 1);
        const left = after.filter((row) => !row.mine && isMessage(row)).length;
        if (chat.rows.some((row) => row.key === key) && left < chat.unread) {
          chat.unread = left;
          chat.told();
        }
      },
      close: () => {
        for (const stop of stops) {
          stop();
        }
      },
    };
  }

  reach(account: string): "yes" | "not_yet" | undefined {
    const reach = this.#chats.get(account)?.example.reach ?? (this.#chats.has(account) ? "yes" : "unknown");
    return reach === "unknown" ? undefined : reach;
  }

  setMuted(account: string, muted: boolean): Promise<boolean> {
    return this.#set(account, (chat) => {
      chat.muted = muted;
    });
  }

  setHidden(account: string, hidden: boolean): Promise<boolean> {
    return this.#set(account, (chat) => {
      chat.hidden = hidden;
    });
  }

  #set(account: string, change: (chat: ExampleChat) => void): Promise<boolean> {
    const chat = this.#chats.get(account);
    if (chat === undefined || this.#input.isUnanswered === true) {
      return Promise.resolve(false);
    }
    change(chat);
    chat.told();
    return Promise.resolve(true);
  }

  #send(chat: ExampleChat, words: string, answers: string | undefined, onLost: (() => void) | undefined): boolean {
    if (!chat.writing.may || words.trim() === "" || [...words].length > MOST_WORDS) {
      return false;
    }
    const to = chat.rows.find((row) => row.key === answers);
    const key = chat.newKey();
    if (this.#input.losesWrites === true) {
      // the store took it, then turned the write back: the row goes before it is ever sent
      const written: WordsRow = { is: "words", key, mine: true, at: this.#input.now ?? EXAMPLE_NOW, words, state: "sending" };
      chat.put([...chat.rows, to === undefined ? written : { ...written, answers: answerTo(to) }]);
      setTimeout(() => {
        chat.put(chat.rows.filter((row) => row.key !== key));
        onLost?.();
      }, this.#takesMs);
      return true;
    }
    const written: WordsRow = { is: "words", key, mine: true, at: this.#input.now ?? EXAMPLE_NOW, words, state: this.#leaves(chat, key) };
    chat.put([...chat.rows, to === undefined ? written : { ...written, answers: answerTo(to) }]);
    return true;
  }

  /** How a message stands that is to go now: one that can is sent in a while. */
  #leaves(chat: ExampleChat, key: string): OwnState {
    if (chat.view.isOffline || (chat.writing.may && chat.writing.waits !== undefined)) {
      return "waiting";
    }
    setTimeout(() => chat.change(key, (row) => (isUnsent(row) ? { ...row, state: "sent" } : row)), this.#takesMs);
    return "sending";
  }

  #look(): ChatsView {
    const stand = this.#input.stand ?? "open";
    const chats = stand === "open" ? [...this.#chats.values()] : [];
    const listed = (isHidden: boolean): readonly ListedChat[] =>
      chats
        .filter(({ hidden }) => hidden === isHidden)
        .flatMap((chat) => chat.listed ?? [])
        .sort((one, two) => two.at - one.at);
    const shown = listed(false);
    return {
      stand,
      shown,
      hidden: listed(true),
      isRead: stand === "open" && this.#input.isKept !== true,
      unread: shown.reduce((sum, { unread, muted }) => sum + (muted ? 0 : unread), 0),
      unsent: stand === "shut" ? undefined : chats.reduce((sum, { rows }) => sum + rows.filter(isUnsent).length, 0),
    };
  }

  #told(): void {
    this.view = this.#look();
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/** What is left of a message of the person's own that they took back. */
function taken(row: ChatRow): ChatRow | undefined {
  if (row.is !== "words" || !row.mine) {
    return row;
  }
  return row.state === "sent" || row.state === undefined ? { is: "removed", key: row.key, mine: true, at: row.at } : undefined;
}
