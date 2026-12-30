// Two people who write to each other (docs/specs/chats/v1.md), run between two dev users on scripted phones (./chats-phone.ts, ./chats-side.ts) through the real
// chat's object and each person's own: the first message and the reply, what is kept while offline, a removal, a real lock-out, an old card, a block, sending as
// fast as the bounds let, and the end of the link. Each step says pass or fail, what it saw and the time it took; a failed one is told and the next goes on. It acts
// toward nobody but its two people. Its words are its own, each with the run's marker, and what it prints is counts, codes and numbers.
//
// What a run leaves: the chat's rows, every message of the run's taken back, since a chat keeps those (rule 24); one lock-out more on the second person's account;
// and the two linked, or not, as they were before.
import { randomBytes } from "node:crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PING, type ChatFrame, type ChatListRow, chatCloseCodes } from "@sylo/protocol/chat";
import type { ChatPhone } from "./chats-phone.ts";
import { type ChatAnswer, type ChatServer, type LiveSocket, SocketRefused } from "./chats-server.ts";
import { ChatRefusedError, ChatSide, type Sent } from "./chats-side.ts";
import { LabFailure } from "./lab-client.ts";
import { PeopleError, type ScriptedPerson } from "./people.ts";

const LINK_TRIES = 5;
/** What the core says of a sealed thing that isn't sealed to the keys it is given. */
const WRONG_RECIPIENT = "wrong_recipient";
const UNKNOWN_KEY = "unauthenticated (unknown_key)";
const WRONG_LINE = "bad_entry (wrong_line)";
/** What a bell may take to be heard: one in 5000 ms is held back at most (rule 31), and what it sets off comes a moment later. */
const BELL_MS = 9000;
/** How long the end of a pass is waited for: the own object tells the chat at once, and again after 1 s and at growing gaps (rule 8). */
const ENDED_MS = 15_000;
/** Messages of one person that are taken at once (rule 33), and what one more waits for. */
const BURST = 30;
const REFILL_MS = 2000;

/** One of the two: the person, and the phone they write on. */
export interface PhoneSide {
  readonly person: ScriptedPerson;
  readonly phone: ChatPhone;
  /** Opens the app for a moment: over its connection the person's own object hears of their contacts and blocks, and of their account's newest head. */
  tells(): Promise<void>;
}

/**
 * What the run can look at beside the routes. A local stack gives all three: its logs, what the push service's stand-in was asked to send, one JSON text a line,
 * and the bytes of every file its databases keep (the edge's objects, the backend's Postgres), each place by name. A deployment gives its edge's events at most,
 * as a tail wrote them.
 */
export interface Watched {
  /** Each log as it stands now, one text for each source, in the same order at every call. */
  logs?(): readonly string[];
  pushes?(): string;
  stored?(): readonly StoredFile[];
}

/** A file a local stack's database keeps, and which database. */
export interface StoredFile {
  readonly place: "edge" | "backend";
  readonly bytes: Buffer;
}

export interface ChatsPathInput {
  /** The one who writes first. */
  readonly a: PhoneSide;
  /** The one who is written to, and locks a phone out. */
  readonly b: PhoneSide;
  readonly server: ChatServer;
  readonly say: (line: string) => void;
  readonly watched?: Watched;
  readonly pause?: (ms: number) => Promise<void>;
}

/** A step that needs what an earlier one didn't leave, or that can't be run where the run is. */
export class NotRun extends Error {
  override readonly name = "NotRun";
}

/** A step that had nothing to look at: it didn't pass, and says what it lacked. */
export class NotChecked extends Error {
  override readonly name = "NotChecked";
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
export const holds = (one: ScriptedPerson, two: ScriptedPerson): boolean => one.state.contacts[two.account] !== undefined;

/** What a failed step saw, in words with no content: this harness's own errors say so, and of any other only its kind is told. */
export function seenIn(error: unknown): string {
  const own = [PeopleError, NotRun, NotChecked, SocketRefused, LabFailure].some((kind) => error instanceof kind);
  return own && error instanceof Error ? error.message || error.name : `stopped on ${error instanceof Error ? error.name : "something thrown"}`;
}

/** A push the stand-in was asked to send. */
interface Pushed {
  readonly kind?: string;
  readonly alert?: string;
}

export class ChatsPath {
  readonly #sides: readonly [PhoneSide, PhoneSide];
  readonly #server: ChatServer;
  readonly #say: (line: string) => void;
  readonly #watched: Watched;
  readonly #pause: (ms: number) => Promise<void>;
  readonly #run = randomBytes(3).toString("hex");
  /** In every text of this run's, and no other's. */
  readonly #mark = `test ${this.#run}-`;
  #texts = 0;
  #a: ChatSide | undefined;
  #b: ChatSide | undefined;
  #linkedBefore: boolean = false;
  /** The registration token the run gave B's phone, where the push service is a stand-in. */
  #token: string | undefined;
  readonly #sent: { readonly by: ChatSide; readonly id: string }[] = [];
  /** B's other phone, which B locks out, and the epoch of the newest key set then. */
  #second: ChatSide | undefined;
  /** Whether that phone's own `biometric` key is trusted, as it is when the first phone approved it with its own. */
  #trusted: boolean = false;
  #epochBefore = 0;
  /** Every side the run made: the passes each was given are searched for. */
  readonly #made: ChatSide[] = [];
  #logsFrom: readonly number[] = [];
  readonly #sockets: LiveSocket<unknown>[] = [];

  constructor(input: ChatsPathInput) {
    this.#sides = [input.a, input.b];
    this.#server = input.server;
    this.#say = input.say;
    this.#watched = input.watched ?? {};
    this.#pause = input.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Whether every step passed. */
  async run(): Promise<boolean> {
    // What the logs held before: an earlier run's lines are no part of this one's check.
    this.#logsFrom = (this.#watched.logs?.() ?? []).map((log) => log.length);
    const steps: readonly (readonly [string, () => Promise<string>])[] = [
      ["both have a phone with a talk card, and are linked", () => this.#ready()],
      ["the first message goes out while the other is away: one unread, one bell", () => this.#first()],
      ["the other opens the chat and answers: one order for both, live", () => this.#answers()],
      ["three messages kept while offline arrive once, in their order", () => this.#offline()],
      ["a message taken back is heard of after being away, by its number", () => this.#takesBack()],
      ["a second phone of the other's joins their account and reads the chat", () => this.#joins()],
      ["a lock-out: the old phone is let in nowhere, and the other side waits for the new card", () => this.#locksOut()],
      ["the new card goes in and the messages go on; the old keys open nothing sent after", () => this.#goesOn()],
      ["what the old phone still makes under its old card is refused", () => this.#oldCard()],
      ["a block: the sender sees what they always saw, and nothing comes", () => this.#blocks()],
      ["linked again: what came meanwhile isn't shown, and what comes next is", () => this.#linkedAgain()],
      ["sending as fast as it goes stays within the bounds", () => this.#fast()],
      ["no word, name or pass is in a log, and no word or pass in a stored row", () => this.#logs()],
    ];
    const failed: string[] = [];
    for (const [at, [name, step]] of steps.entries()) {
      const passed = await this.#step(`${String(at + 1).padStart(2)} ${name}`, step);
      if (!passed) {
        failed.push(name);
      }
      if (at === 0 && !passed) {
        this.#say(`not run: the ${steps.length - 1} steps after it`);
        failed.push(...steps.slice(1).map(([each]) => each));
        break;
      }
    }
    const count = steps.length + 1;
    const cleaned = await this.#step(`${count} the run's messages are taken back, and no link means no pass`, () => this.#cleans());
    const passed = count - failed.length - (cleaned ? 0 : 1);
    this.#say(`${passed} of ${count} steps passed (run ${this.#run})`);
    return passed === count;
  }

  async #step(name: string, run: () => Promise<string>): Promise<boolean> {
    const from = Date.now();
    try {
      const saw = await run();
      this.#say(`pass ${name} (${seconds(Date.now() - from)}): ${saw}`);
      return true;
    } catch (error) {
      this.#say(`${error instanceof NotChecked ? "NOT CHECKED" : "FAIL"} ${name} (${seconds(Date.now() - from)}): ${seenIn(error)}`);
      return false;
    }
  }

  // What the steps share.

  get #one(): ChatSide {
    if (this.#a === undefined) {
      throw new NotRun("not run: the two aren't ready");
    }
    return this.#a;
  }

  get #two(): ChatSide {
    if (this.#b === undefined) {
      throw new NotRun("not run: the two aren't ready");
    }
    return this.#b;
  }

  get #other(): ChatSide {
    if (this.#second === undefined) {
      throw new NotRun("not run: there is no second phone");
    }
    return this.#second;
  }

  /** One of the two on a phone, kept so that the passes it is given are searched for in the logs. */
  #side(phone: ChatPhone, person: ScriptedPerson, other: string): ChatSide {
    const side = new ChatSide({ phone, person, server: this.#server, other, pause: this.#pause });
    this.#made.push(side);
    return side;
  }

  #text(words: string): string {
    this.#texts += 1;
    return `${words} (${this.#mark}${this.#texts})`;
  }

  async #sends(by: ChatSide, words: string): Promise<Sent> {
    const sent = await by.send(words);
    this.#sent.push({ by, id: sent.id });
    return sent;
  }

  async #opens(side: ChatSide): Promise<LiveSocket<ChatFrame>> {
    const live = await this.#server.live((await side.pass()).pass, side.chat);
    this.#sockets.push(live);
    if ((await live.until(() => (live.frames[0]?.type === "now" ? true : undefined), 5000)) === undefined) {
      throw new PeopleError(`${side.user}'s socket began with ${live.frames[0]?.type ?? "nothing"}, not with where the chat stands`);
    }
    return live;
  }

  /** The side's row in its own list once `check` holds, or as it is when the wait is over. */
  async #rowOnce(side: ChatSide, check: (row: ChatListRow | undefined) => boolean, ms = BELL_MS): Promise<ChatListRow | undefined> {
    const until = Date.now() + ms;
    let row = await side.row();
    while (!check(row) && Date.now() < until) {
      await this.#pause(400);
      row = await side.row();
    }
    return row;
  }

  /** What the stand-in was asked to send to B's phone so far. */
  #pushes(): readonly Pushed[] {
    const token = this.#token;
    const lines = (this.#watched.pushes?.() ?? "").split("\n").filter((line) => line !== "");
    return lines.flatMap((line) => {
      const { message } = JSON.parse(line) as { readonly message?: { readonly token?: string; readonly data?: Pushed } };
      return token !== undefined && message?.token === token ? [message.data ?? {}] : [];
    });
  }

  async #pushesPast(before: number, ms = BELL_MS): Promise<readonly Pushed[]> {
    const until = Date.now() + ms;
    while (this.#pushes().length <= before && Date.now() < until) {
      await this.#pause(200);
    }
    return this.#pushes().slice(before);
  }

  /** The side's person read all their phone has of the chat (rule 30). */
  #readsAll(side: ChatSide): Promise<ChatListRow> {
    return side.set({ chat: side.chat, read: side.newest.seq, count: side.rows.findLast(({ from }) => from !== side.me)?.count ?? 0 });
  }

  /** Refuses where the two sides differ in the order they were given, or in the words shown. */
  #agree(): void {
    const [a, b] = [this.#one, this.#two];
    const order = (side: ChatSide): string => side.rows.map(({ seq, run }) => `${seq} ${run}`).join("\n");
    if (order(a) !== order(b)) {
      throw new PeopleError("the two were given different orders");
    }
    const words = (side: ChatSide): string => JSON.stringify(side.words);
    if (words(a) !== words(b)) {
      throw new PeopleError(`the two don't see the same words: ${a.words.length} and ${b.words.length} shown, ${this.#notShown(a)} and ${this.#notShown(b)}`);
    }
  }

  /** Why messages aren't shown at a side, by their count. */
  #notShown(side: ChatSide): string {
    const why = side.shown.flatMap((shown) => (shown.as === "refused" ? [shown.code] : []));
    return why.length === 0 ? "none refused" : [...new Set(why)].map((code) => `${why.filter((each) => each === code).length} ${code}`).join(", ");
  }

  #refusal(answer: ChatAnswer<unknown>, what: string, due: string): string {
    return dueRefusal(answer, what, due);
  }

  // The steps.

  async #ready(): Promise<string> {
    const [a, b] = this.#sides;
    if (a.person.account === b.person.account) {
      throw new PeopleError("both are one account: name two dev users");
    }
    const cards: string[] = [];
    for (const { person, phone } of [a, b]) {
      await person.setup({ name: person.user, creature: "fox" });
      const { terms, required } = await phone.backend.standing().then((answer) => (answer.ok ? answer.value : { terms: undefined, required: undefined }));
      if (required === undefined) {
        throw new PeopleError("the deployment names no version of the Terms (MULTIPLAYER_TERMS_VERSION), so it lets nobody link");
      }
      if (terms === undefined || terms < required) {
        await person.acceptTerms(required);
      }
      const held = await person.heldBack();
      if (held !== undefined) {
        throw new PeopleError(held);
      }
      cards.push(await phone.readyForChats());
    }
    this.#linkedBefore = holds(a.person, b.person) && holds(b.person, a.person);
    if (!this.#linkedBefore) {
      await this.#link(a.person, b.person);
    }
    await a.tells();
    await b.tells();
    this.#a = this.#side(a.phone, a.person, b.person.account);
    this.#b = this.#side(b.phone, b.person, a.person.account);
    if (this.#watched.pushes !== undefined) {
      // A token only the stand-in is asked to send to: a deployment's backend would hand it to the real push service.
      this.#token = `run-${randomBytes(24).toString("hex")}`;
      const put = await b.phone.backend.putPushToken(b.phone.id(), this.#token);
      if (!put.ok) {
        throw new PeopleError(`${b.person.user}'s push token wasn't stored: ${put.code}`);
      }
    }
    // A run just before this one ended with no link, and an own object may still go by that.
    const passes = [await this.#sendingPass(this.#a), await this.#sendingPass(this.#b)];
    return `${this.#linkedBefore ? "linked before the run" : "linked by the run"}; ${cards.join("; ")}; a pass to send ${passes.join(" and ")}`;
  }

  /** Links the two by an invite of `a`'s, as two people do. Each of them invites once in a run: an account makes 5 invites on its first day (rule 186). */
  async #link(a: ScriptedPerson, b: ScriptedPerson): Promise<void> {
    await linkByInvite(a, b, this.#pause);
  }

  async #first(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    await a.catchUp();
    const old = a.rows.length;
    if (old > 0) {
      // What an earlier run left unread, messages taken back among them, doesn't count here.
      await b.catchUp();
      await Promise.all([this.#readsAll(a), this.#readsAll(b)]);
    }
    const before = this.#pushes().length;
    const text = this.#text("Shall we walk on Friday?");
    const sent = await this.#sends(a, text);
    const at = Date.now();
    const row = await this.#rowOnce(b, (each) => each?.newest?.seq === sent.seq);
    if (row?.newest?.seq !== sent.seq || row.newest.mine || row.unread !== 1) {
      throw new PeopleError(
        `B's list has ${row === undefined ? "no row for the chat" : `message ${row.newest?.seq ?? 0} as the newest and ${row.unread} unread`}`,
      );
    }
    const heard = seconds(Date.now() - at);
    const mine = await this.#rowOnce(a, (each) => each?.newest?.seq === sent.seq);
    if (mine?.newest?.mine !== true || mine.unread !== 0) {
      throw new PeopleError("A's own list doesn't have it as A's newest");
    }
    const alert = await this.#alerted(before, text, sent);
    return `message ${sent.seq}, ${old} before it, with ${a.log.n} log entries and key set ${a.epoch}; ${row.unread} unread at B after ${heard}; ${alert}`;
  }

  /** The one push that is due for a message, and what a phone draws of it. */
  async #alerted(before: number, text: string, sent: Sent): Promise<string> {
    if (this.#watched.pushes === undefined) {
      return "whether a push was asked for is in the logs alone (chats.alert)";
    }
    const [push, ...more] = await this.#pushesPast(before);
    if (push === undefined || more.length > 0) {
      throw new PeopleError(`${push === undefined ? "no push was" : `${more.length + 1} pushes were`} asked for`);
    }
    if (push.kind !== "chat" || push.alert === undefined) {
      throw new PeopleError(`the push is of the kind ${push.kind ?? "none"}, ${push.alert === undefined ? "with no alert" : "with an alert"}`);
    }
    const b = this.#two;
    await b.looksUp();
    const drawn = b.draws(decodeBase64url(push.alert) ?? new Uint8Array());
    if ("code" in drawn) {
      throw new PeopleError(`B's phone can't draw the alert: ${drawn.code}`);
    }
    if (drawn.words !== text || drawn.id !== sent.id || drawn.name !== b.person.nameOf(b.other)) {
      throw new PeopleError("the alert says something else than the message");
    }
    return `one push of the kind chat, and B's phone draws A's name and the words from it; passed on to A's phone it opens nothing (${this.#elsewhere(push.alert)})`;
  }

  /** An alert passed on to a phone it wasn't sealed for: A's phone holds no key of B's notifications, so its own draws "New message" and no name (rule 32). */
  #elsewhere(alert: string): string {
    const drawn = this.#one.draws(decodeBase64url(alert) ?? new Uint8Array());
    if (!("code" in drawn)) {
      throw new PeopleError("the alert opens on a phone it wasn't sealed for");
    }
    if (drawn.code !== WRONG_RECIPIENT) {
      throw new PeopleError(`passed on to A's phone, the alert is refused as ${drawn.code}, and ${WRONG_RECIPIENT} was due`);
    }
    return drawn.code;
  }

  async #answers(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const [hers, his] = [await this.#opens(a), await this.#opens(b)];
    await b.catchUp();
    this.#agree();
    const frames = hers.frames.length;
    const from = Date.now();
    const sent = await this.#sends(b, this.#text("Yes, at ten"));
    const came = await hers.until(() => hers.frames.slice(frames).find((frame) => frame.type === "message" && frame.seq === sent.seq), 5000);
    if (came === undefined) {
      throw new PeopleError("the reply didn't come over A's socket within 5 s");
    }
    const live = Date.now() - from;
    await a.catchUp();
    this.#agree();
    hers.send(CHAT_PING);
    if ((await hers.until(() => (hers.pongs > 0 ? true : undefined), 5000)) === undefined) {
      throw new PeopleError("a ping got no pong");
    }
    const read = await this.#readsAll(b);
    if (read.unread !== 0) {
      throw new PeopleError(`${read.unread} unread at B after B read them all`);
    }
    hers.close();
    his.close();
    return `the reply is message ${sent.seq}, at A's socket ${live} ms after B began to send it; both have ${a.rows.length} in one order, and B has none unread`;
  }

  async #offline(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const from = b.rows.length;
    const texts = ["I'm on the train", "No signal here", "Back again"].map((words) => this.#text(words));
    const seqs: number[] = [];
    for (const [at, text] of texts.entries()) {
      const sent = await this.#sends(a, text);
      seqs.push(sent.seq);
      if (at === 1) {
        // The answer to this one was lost, so the phone sends it again.
        const again = await a.repeats();
        if (again.seq !== sent.seq || again.run !== sent.run || again.at !== sent.at) {
          throw new PeopleError(`sent again, message ${sent.seq} was answered as message ${again.seq}`);
        }
      }
    }
    const row = await this.#rowOnce(b, (each) => each?.unread === texts.length);
    await b.catchUp();
    this.#agree();
    const came = b.words.slice(-texts.length);
    if (b.rows.length !== from + texts.length || JSON.stringify(came) !== JSON.stringify(texts)) {
      throw new PeopleError(`${b.rows.length - from} came, ${came.filter((words) => texts.includes(words)).length} of them the ones kept`);
    }
    if (row?.unread !== texts.length) {
      throw new PeopleError(`they came, and B's list says ${row?.unread ?? "nothing"} unread`);
    }
    return `messages ${seqs.join(", ")}, the second sent twice and answered the same; ${row.unread} unread at B`;
  }

  async #takesBack(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const taken = this.#sent.filter(({ by }) => by === a).at(-2);
    if (taken === undefined) {
      throw new NotRun("not run: there is nothing to take back");
    }
    const [before, shown] = [b.removed, b.words.length];
    await a.takeBack(taken.id);
    await b.catchUp();
    await a.catchUp();
    this.#agree();
    if (b.removed !== before + 1 || b.words.length !== shown - 1) {
      throw new PeopleError(`B went from removal ${before} to ${b.removed}, and from ${shown} messages shown to ${b.words.length}`);
    }
    const seq = b.rows.find(({ id }) => id === taken.id)?.seq ?? 0;
    const { pass } = await b.pass();
    const page = await this.#server.messages(pass, b.chat, { after: seq - 1, limit: 1 });
    const [row] = page.ok ? page.value.messages : [];
    if (row?.seq !== seq || row.envelope !== undefined || row.removal === undefined) {
      throw new PeopleError("the chat still gives its envelope");
    }
    return `removal ${b.removed} takes away message ${seq}; its envelope is gone and its row stays`;
  }

  /** A second phone of B's, in the chat as well: the one that is locked out later. */
  async #joins(): Promise<string> {
    const b = this.#two;
    let refused: unknown;
    const phone = await b.phone.pairs("biometric").catch(async (error: unknown) => {
      refused = error;
      return await b.phone.pairs("passcode");
    });
    this.#trusted = refused === undefined;
    const second = this.#side(phone, b.person, b.other);
    this.#second = second;
    await second.catchUp();
    if (JSON.stringify(second.shown) !== JSON.stringify(b.shown)) {
      throw new PeopleError(`the second phone shows ${second.words.length} messages, with ${this.#notShown(second)}, and the first ${b.words.length}`);
    }
    if (refused !== undefined) {
      throw new PeopleError(`${seenIn(refused)}; approved with the passcode key it joined, and its own key isn't trusted`);
    }
    return `approved with the biometric key, it reads all ${second.rows.length} messages, and shows ${second.words.length} of them as the first does`;
  }

  async #locksOut(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const old = this.#other;
    const { phone } = old;
    const { pass } = await old.pass();
    const [live, hers] = [await this.#opens(old), await this.#opens(a)];
    this.#epochBefore = old.epoch;
    // Only a phone whose key is trusted can sign a turn that a line would take.
    const alone = this.#trusted ? phone.turnsAlone() : undefined;
    await b.phone.lockOut();
    // The backend has it, and the phone that did it said nothing to the edge yet.
    const early = alone && this.#refusal(await old.putsAloneTurned(alone, pass), "a turn of the old phone's own, before the edge knew", WRONG_LINE);
    const between = this.#between(await this.#server.messages(pass, old.chat, { limit: 1 }));
    const [next, ended] = await Promise.all([b.asksPass(), live.ends(ENDED_MS)]);
    if (!next.ok) {
      throw new ChatRefusedError("the phone that is left a pass", next);
    }
    const shut = await this.#shutOut(old, pass);
    if (ended === undefined || (live.closedWith ?? chatCloseCodes.passEnded) !== chatCloseCodes.passEnded) {
      throw new PeopleError(`the old phone's socket ${ended === undefined ? "stayed open" : `closed with ${live.closedWith}`}`);
    }
    const late = alone && this.#refusal(await b.putsAloneTurned(alone), "a turn of the old phone's own", WRONG_LINE);
    const waits = await this.#waitsForCard(hers);
    return [
      `the old phone's socket was closed after ${ended} ms; ${shut}`,
      alone === undefined
        ? "a turn of its own wasn't tried, since its key isn't trusted"
        : `an entry with a turn of its own is ${early} before the edge knew and ${late} after`,
      waits,
      `until B's phone first spoke to the edge, the old pass ${between}`,
    ].join("; ");
  }

  /** While B's new card is held back: A's socket hears `waiting`, A's message is refused `waiting`, and B is told `card_needed` (rule 16). */
  async #waitsForCard(hers: LiveSocket<ChatFrame>): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const frame = await hers.until(() => hers.frames.find((each) => each.type === "state" && each.state !== null), ENDED_MS);
    const heard = frame?.type === "state" ? frame.state : null;
    if (heard !== "waiting") {
      throw new PeopleError(`A's socket heard ${heard ?? "of no state"}, and waiting was due`);
    }
    const waits = await this.#refusedSend(a, this.#text("Did you find your phone?"));
    if (waits !== "waiting") {
      throw new PeopleError(`with the new card held back, A's message was ${waits === undefined ? "taken" : `refused as ${waits}`}`);
    }
    const mine = await b.standing();
    if (mine !== "card_needed") {
      throw new PeopleError(`B is told ${mine}, and card_needed was due`);
    }
    return `A's socket heard ${heard}, and A's message is refused as ${waits}; B is told ${mine}`;
  }

  /** The old phone's proof and pass once the lock-out is known: each refused as rule 8 has it. */
  async #shutOut(old: ChatSide, pass: string): Promise<string> {
    const listed = this.#refusal(await this.#server.list(old.prove, old.me), "the old phone's proof", UNKNOWN_KEY);
    const asked = this.#refusal(await this.#server.pass(old.prove, old.me, old.other), "the old phone's ask for a pass", UNKNOWN_KEY);
    const read = this.#refusal(await this.#server.messages(pass, old.chat), "the old phone's pass", "no_pass");
    return `its proof is ${listed} for the list and ${asked} for a pass, and its pass ${read}`;
  }

  /**
   * The old pass between the lock-out and the moment the edge heard of it: it may still read (rule 8 lets a pass end late), or be ended. An outage, a 5xx or
   * another refusal says nothing either way, and fails.
   */
  #between(answer: ChatAnswer<unknown>): string {
    return answer.ok ? "still read" : `was ${this.#refusal(answer, "the old pass before the edge knew", "no_pass")}`;
  }

  /** The code a message was refused with; undefined where it was taken. */
  async #refusedSend(side: ChatSide, words: string): Promise<string | undefined> {
    return await side.send(words).then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof ChatRefusedError) {
          return error.code;
        }
        throw error;
      },
    );
  }

  async #goesOn(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const [epoch, log] = [a.epoch, a.log.n];
    await b.phone.finishLockOut();
    const entries = await b.putCards();
    const sent = await this.#sends(a, this.#text("Good that you're back"));
    await b.catchUp();
    await this.#sends(b, this.#text("New phone, same me"));
    await a.catchUp();
    this.#agree();
    if (a.epoch !== epoch + 1 || sent.seq === 0) {
      throw new PeopleError(`the key set is ${a.epoch}, and ${epoch + 1} was due`);
    }
    const old = this.#oldKeysOpenNothing(sent);
    // B's phone reads the whole chat again from nothing, as after a new start: what was sealed to the old card still opens by its kept secrets.
    const again = this.#side(b.phone, b.person, b.other);
    await again.catchUp();
    if (JSON.stringify(again.shown) !== JSON.stringify(b.shown)) {
      throw new PeopleError(
        `read again from nothing, B's phone shows ${again.words.length} messages, with ${this.#notShown(again)}, and ${b.words.length} before`,
      );
    }
    return [
      `B's phone put ${entries} card entr${entries === 1 ? "y" : "ies"} in (${log} to ${a.log.n}), and key set ${a.epoch} is for the new card`,
      `the old keys get ${old}; all ${a.words.length} from before and after are shown at both`,
      `read again from nothing, B's phone opens the same ${again.words.length}, those sealed to its old card among them`,
    ].join("; ");
  }

  /** The locked-out phone's saved keys against the newest key set and a message sent under it: each is `wrong_recipient`, and nothing opens. */
  #oldKeysOpenNothing(sent: Sent): string {
    const [a, b] = [this.#one, this.#two];
    const { talk } = this.#other.phone.talk;
    const set = a.setOf(a.epoch);
    const maker = a.phone.talk.card;
    if (set === undefined) {
      throw new PeopleError("A holds no key set");
    }
    const opened = talk.openKeySet({ chat: a.chat, epoch: a.epoch, set, card: maker });
    if (opened.ok || opened.code !== WRONG_RECIPIENT) {
      throw new PeopleError(`the old phone's keys ${opened.ok ? "open" : `get ${opened.code} for`} the new key set, and ${WRONG_RECIPIENT} was due`);
    }
    const envelope = decodeBase64url(b.rows.find((row) => row.id === sent.id)?.envelope ?? "") ?? new Uint8Array();
    const id = decodeBase64url(sent.id) ?? new Uint8Array();
    const from = decodeBase64url(a.me) ?? new Uint8Array();
    const words = talk.openMessage({ chat: a.chat, epoch: a.epoch, from, id, envelope, card: maker });
    if (words.ok || words.code !== WRONG_RECIPIENT) {
      throw new PeopleError(`the old phone's keys ${words.ok ? "open" : `get ${words.code} for`} a message sent after, and ${WRONG_RECIPIENT} was due`);
    }
    return `${opened.code} for it and ${words.code} for the message`;
  }

  async #oldCard(): Promise<string> {
    const [b, old] = [this.#two, this.#other];
    await b.catchUp();
    const { entry, message } = await b.putsForOld(old.phone, this.#epochBefore, this.#text("This isn't me"));
    const put = this.#refusal(entry, "a card entry under the old card", "bad_entry (stale_card)");
    const sent = this.#refusal(message, "a message under the old card", "old_card");
    await b.catchUp();
    await this.#one.catchUp();
    this.#agree();
    return `its card entry is refused as ${put}, its message as ${sent}`;
  }

  async #blocks(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    await this.#readsAll(b);
    // What rang before has rung.
    await this.#pause(BELL_MS);
    const [before, was, shown] = [this.#pushes().length, await a.asksPass(), await b.row()];
    if (!was.ok) {
      throw new ChatRefusedError("A a pass", was);
    }
    await b.person.block(b.other);
    await this.#sides[1].tells();
    const row = await this.#rowOnce(b, (each) => each === undefined || each.hidden);
    const sent = await this.#sends(a, this.#text("Are you there?"));
    const theirs = await a.row();
    const pass = await a.asksPass();
    await a.catchUp();
    await this.#pause(BELL_MS);
    const pushed = this.#pushes().length - before;
    const told = [
      ...(pushed > 0 ? [`${pushed} pushes were asked for`] : []),
      ...this.#stillShown(await b.row(), shown?.unread ?? 0),
      ...(pass.ok && pass.value.can === was.value.can ? [] : ["A's next pass is another than before"]),
      ...(a.now?.state === null ? [] : [`A is told ${a.now?.state ?? "nothing"}`]),
      ...(theirs?.newest?.seq === sent.seq && !theirs.hidden ? [] : ["A's own list doesn't have it as before"]),
    ];
    if (told.length > 0) {
      throw new PeopleError(told.join("; "));
    }
    const can = await this.#readsOnly(b);
    return `A's message ${sent.seq} was taken with ${sent.refused.length} refusals, and A's pass, state and list are as before; B's row is ${row === undefined ? "gone" : "hidden"}, with nothing unread${this.#watched.pushes === undefined ? "" : " and no push"}; B's own pass is to ${can}`;
  }

  /** A pass that only reads, for a person who blocked the other (rules 7 and 8). */
  async #readsOnly(side: ChatSide): Promise<string> {
    const can = await side.asksPass();
    if (!can.ok || can.value.can !== "read") {
      throw new PeopleError(
        `${side.user}'s own pass is ${can.ok ? `to ${can.value.can}` : `refused as ${can.code} (HTTP ${can.status})`}, and one to read was due`,
      );
    }
    return can.value.can;
  }

  /** What B's list still says of a chat with someone B blocked, of which it had `unread` unread before. */
  #stillShown(row: ChatListRow | undefined, unread: number): readonly string[] {
    if (row === undefined) {
      return [];
    }
    return [...(row.hidden ? [] : ["the chat is still in B's list"]), ...(row.unread > unread ? [`B's list counts ${row.unread} unread`] : [])];
  }

  async #linkedAgain(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const hidden = a.newest.seq;
    await b.person.unblock(b.other);
    await this.#link(b.person, a.person);
    await this.#sides[0].tells();
    await this.#sides[1].tells();
    const pass = await this.#sendingPass(b);
    const row = await this.#rowOnce(b, (each) => each !== undefined && !each.hidden && each.spans.length > 0);
    const last = row?.spans.at(-1);
    if (row === undefined || row.hidden || last === undefined || last[1] !== hidden) {
      throw new PeopleError(
        `B's row is ${row === undefined ? "gone" : `${row.hidden ? "hidden" : "shown"}, with ${JSON.stringify(row.spans)} left out, and message ${hidden} came meanwhile`}`,
      );
    }
    const sent = await this.#sends(a, this.#text("Hello again"));
    const next = await this.#rowOnce(b, (each) => each?.newest?.seq === sent.seq);
    await b.catchUp();
    b.hides(row.spans);
    const seen = b.shown.at(-1);
    if (seen?.as !== "words" || b.shown[hidden - 1]?.as !== "hidden" || next?.unread !== 1) {
      throw new PeopleError(
        `the message after is ${seen?.as ?? "missing"}, the one meanwhile ${b.shown[hidden - 1]?.as ?? "missing"}, and ${next?.unread ?? "none"} unread`,
      );
    }
    return `messages ${last[0] + 1} to ${last[1]} stay out of B's sight, message ${sent.seq} is shown and is the one unread; B got a pass to send ${pass}`;
  }

  /** The own object goes by an answer of the backend's for 10 s: a link of a moment ago counts by then (rule 7). */
  async #sendingPass(side: ChatSide): Promise<string> {
    const from = Date.now();
    while (Date.now() - from < 70_000) {
      const answer = await side.asksPass();
      if (answer.ok && answer.value.can === "send") {
        return `after ${seconds(Date.now() - from)}`;
      }
      await this.#pause(2000);
    }
    throw new PeopleError(`${side.user} gets no pass to send, 70 s after the two were linked`);
  }

  async #fast(): Promise<string> {
    const a = this.#one;
    await a.catchUp();
    const before = this.#pushes().length;
    // What was sent just before counts among the first ones, and so does what a run before this one sent in its last minute.
    await this.#pause(REFILL_MS + 500);
    const first = await this.#untilHeldBack(a);
    if (first.taken < BURST) {
      await this.#pause(BURST * REFILL_MS + 500);
    }
    const { taken, took, wait } = first.taken < BURST ? await this.#untilHeldBack(a) : first;
    if (wait === 0) {
      throw new PeopleError(`${taken} were taken in ${seconds(took)}, and none was held back`);
    }
    if (wait < 0 || wait > REFILL_MS) {
      throw new PeopleError(`held back after ${taken}, ${wait < 0 ? "with no word of when to try again" : `for ${wait} ms`}`);
    }
    await this.#pause(wait);
    await this.#sends(a, this.#text("and one more"));
    const most = BURST + Math.floor(took / REFILL_MS) + 1;
    if (taken < BURST || taken > most) {
      throw new PeopleError(`${taken} were taken in ${seconds(took)}, and ${BURST} to ${most} may be`);
    }
    await this.#pause(BELL_MS);
    const pushed = this.#pushes().length - before;
    const since = Date.now() - first.from;
    const bells = Math.floor(since / 5000) + 1;
    if (pushed > bells) {
      throw new PeopleError(`${pushed} pushes were asked for in ${seconds(since)}, and at most ${bells} may be`);
    }
    await this.#two.catchUp();
    this.#agreeOnOrder();
    return `${taken} taken in ${seconds(took)}, then ${wait} ms to wait and the next one is taken${this.#watched.pushes === undefined ? "" : `; ${pushed} push${pushed === 1 ? "" : "es"} for them all`}`;
  }

  /** Sends one after the other until one is held back: how many were taken, and the wait that one was told in ms (0 where none was held back, -1 for no wait said). */
  async #untilHeldBack(by: ChatSide): Promise<{ readonly from: number; readonly taken: number; readonly took: number; readonly wait: number }> {
    const from = Date.now();
    for (let taken = 0; taken < 2 * BURST; taken += 1) {
      try {
        await this.#sends(by, this.#text("quick"));
      } catch (error) {
        if (error instanceof ChatRefusedError && error.code === "slow_down") {
          return { from, taken, took: Date.now() - from, wait: error.retryMs ?? -1 };
        }
        throw error;
      }
    }
    return { from, taken: 2 * BURST, took: Date.now() - from, wait: 0 };
  }

  #agreeOnOrder(): void {
    const [a, b] = [this.#one.newest, this.#two.newest];
    if (a.seq !== b.seq || Buffer.compare(a.run, b.run) !== 0) {
      throw new PeopleError("the two were given different orders");
    }
  }

  async #logs(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    for (const side of [a, b]) {
      await side.pass();
    }
    const sought: Sought = {
      mark: this.#mark,
      passes: this.#made.flatMap(({ given }) => given),
      chat: a.chat,
      accounts: [a.me, b.me],
      ids: this.#sent.map(({ id }) => id),
      token: this.#token,
    };
    return lookedAt(this.#watched, this.#logsFrom, sought);
  }

  async #cleans(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const stayed: string[] = [];
    let back = 0;
    for (const { by, id } of this.#sent) {
      try {
        await by.takeBack(id);
        back += 1;
      } catch (error) {
        stayed.push(seenIn(error));
      }
    }
    for (const socket of this.#sockets) {
      socket.close();
    }
    if (this.#token !== undefined) {
      await b.phone.backend.deletePushToken(b.phone.id());
    }
    if (stayed.length > 0) {
      throw new PeopleError(`${stayed.length} messages weren't taken back: ${[...new Set(stayed)].join("; ")}`);
    }
    const isLinked = holds(a.person, b.person) && holds(b.person, a.person);
    if (this.#linkedBefore) {
      if (!isLinked) {
        throw new PeopleError(`${back} messages taken back; the two were linked before the run and aren't now: the next run links them`);
      }
      return `${back} messages taken back; the two were linked before the run and stay so`;
    }
    const { pass } = await a.pass();
    for (const { person, other } of [a, b]) {
      if (person.state.blocked[other] !== undefined) {
        await person.unblock(other);
      }
      if (person.state.contacts[other] !== undefined) {
        await person.remove(other);
      }
    }
    await this.#sides[0].tells();
    await this.#sides[1].tells();
    return `${back} messages taken back; ${await this.#afterTheLink(a, pass)}`;
  }

  /** Without a link a person gets no pass to send; the chat they are in stays readable (rule 7). */
  async #afterTheLink(side: ChatSide, pass: string): Promise<string> {
    const from = Date.now();
    let answer = await side.asksPass();
    while (answer.ok && answer.value.can === "send" && Date.now() - from < 70_000) {
      await this.#pause(3000);
      answer = await side.asksPass();
    }
    if (answer.ok && answer.value.can === "send") {
      throw new PeopleError("a pass to send is still given 70 s after the link went");
    }
    // A pass to read, or a refusal the own object names; an outage, a 5xx or a refusal it doesn't name proves nothing.
    if (!answer.ok && (answer.status < 400 || answer.status >= 500 || answer.code === "unexpected")) {
      throw new PeopleError(`with no link the ask for a pass got HTTP ${answer.status} (${answer.code}), and a pass to read or a named refusal was due`);
    }
    if (answer.ok && answer.value.can !== "read") {
      throw new PeopleError(`with no link a pass is to ${answer.value.can}, and one to read was due`);
    }
    const old = await this.#server.messages(pass, side.chat);
    const before = old.ok ? "still reads" : `is ${this.#refusal(old, "the pass from before the link went", "no_pass")}`;
    return `after ${seconds(Date.now() - from)} with no link a pass is ${answer.ok ? `to ${answer.value.can}` : answer.code}, and the one from before ${before}`;
  }
}

/** Links two people by an invite of `a`'s, as two people do: a block or a link either had before goes first. */
export async function linkByInvite(a: ScriptedPerson, b: ScriptedPerson, pause: (ms: number) => Promise<void>): Promise<void> {
  for (const [each, other] of [
    [a, b],
    [b, a],
  ] as const) {
    if (each.state.blocked[other.account] !== undefined) {
      await each.unblock(other.account);
    }
    if (holds(each, other)) {
      await each.remove(other.account);
    }
  }
  const { id, link } = await a.invite();
  let isLinked = false;
  try {
    let last = (await b.join(link)).at(-1) ?? "";
    for (let tried = 0; tried < LINK_TRIES && !isLinked; tried += 1) {
      last = (await a.sync()).at(-1) ?? last;
      isLinked = holds(a, b) && holds(b, a);
      if (!isLinked) {
        await pause(500);
      }
    }
    if (!isLinked) {
      throw new PeopleError(`the two didn't get linked: ${last}`);
    }
    await b.sync();
  } finally {
    // An invite that linked nobody, the join refused or thrown, is no use to anyone: it goes.
    if (!isLinked) {
      await a.cancelInvite(id);
    }
  }
}

/** What no log or stored row of a run may hold, and what shows that a search reached the rows. */
export interface Sought {
  /** In every text of the run's. */
  readonly mark: string;
  /** Every pass the run was given. */
  readonly passes: readonly string[];
  readonly chat: string;
  readonly accounts: readonly string[];
  /** The ids of the run's messages, the newest last. */
  readonly ids: readonly string[];
  /** The push token of the run's, where the push service is a stand-in. */
  readonly token: string | undefined;
}

/**
 * The run's look at the logs, and at what the databases keep where it can see them. Logs it can't read are no pass: the step wasn't checked. Only what each
 * log gained after `from` (its length when the run began) is this run's.
 */
export function lookedAt(watched: Watched, from: readonly number[], sought: Sought): string {
  if (watched.logs === undefined) {
    throw new NotChecked("no log to look at: give --tail a file the edge's events go to (pnpm edge:tail), or run on a local stack with --watch");
  }
  const lines = logsHoldNothing(
    watched.logs().map((log, at) => log.slice(from[at] ?? 0)),
    sought,
  );
  return watched.stored === undefined
    ? `${lines}; what the deployment stores is not looked at from here`
    : `${lines}; ${storedHoldsNothing(watched.stored(), sought)}`;
}

/** Refuses logs that hold anything sought, or no answer of the chat's routes, which every run's logs hold; what they held. */
export function logsHoldNothing(sources: readonly string[], sought: Sought): string {
  // Beside the edge's own lines, `wrangler dev` prints one for each request, with its address. No deployment has those (`invocation_logs` in wrangler.jsonc).
  const lines = sources.flatMap((log) => log.split("\n")).filter((line) => line !== "" && !line.startsWith("[wrangler:info]"));
  const logs = lines.join("\n");
  const found = (
    [
      ["the run's words", [sought.mark]],
      ["a pass", sought.passes],
      ["a chat's name", [sought.chat]],
      ["an account", sought.accounts],
      ["a message's id", sought.ids],
      ["the push token", sought.token === undefined ? [] : [sought.token]],
    ] as const
  ).flatMap(([what, texts]) => (texts.some((text) => logs.includes(text)) ? [what] : []));
  if (found.length > 0) {
    throw new PeopleError(`in the logs: ${found.join(", ")}`);
  }
  // The chat's routes log each answer: without one, these are the logs of something else, or of nothing.
  const routes = lines.filter((line) => line.includes('"chat.route"')).length;
  if (routes === 0) {
    throw new PeopleError("the logs since the run began hold no answer of the chat's routes, so they aren't this run's");
  }
  return `${lines.length} lines since the run began, ${routes} of them the chat's routes, and none has a word, a pass, the chat's name, an account, a message's id or the push token`;
}

/**
 * Refuses a word or a pass in what the databases keep, freed pages and write-ahead logs among them. A chat's object keeps sealed messages and a pass's hash
 * alone (rules 4 and 6), and the backend never sees either. That the search reaches the rows is shown by what each must hold: the newest message's id at the
 * edge, and the run's push token at the backend; without either there is nothing to show it, and that fails too.
 */
export function storedHoldsNothing(files: readonly StoredFile[], sought: Sought): string {
  const keeps = (place: StoredFile["place"], text: string): boolean => files.some((file) => file.place === place && file.bytes.includes(text));
  const id = sought.ids.at(-1);
  const reached = [
    ...(id !== undefined && keeps("edge", id) ? [] : [id === undefined ? "no message of the run's to look for" : "the edge's store has no message id"]),
    ...(sought.token !== undefined && keeps("backend", sought.token)
      ? []
      : [sought.token === undefined ? "no push token of the run's to look for" : "the backend's database has no push token"]),
  ];
  if (reached.length > 0) {
    throw new PeopleError(`the search doesn't reach the rows: ${reached.join(", ")}`);
  }
  const found = (["edge", "backend"] as const).flatMap((place) => [
    ...(keeps(place, sought.mark) ? [`the run's words at the ${place}`] : []),
    ...(sought.passes.some((pass) => keeps(place, pass)) ? [`a pass at the ${place}`] : []),
  ]);
  if (found.length > 0) {
    throw new PeopleError(`stored: ${found.join(", ")}`);
  }
  const size = files.reduce((sum, { bytes }) => sum + bytes.length, 0);
  return `${files.length} stored files (${Math.round(size / 1_000_000)} MB) hold message ids and the push token, and no word or pass`;
}

/**
 * What a request was refused with, which must be the refusal due: a 4xx with that code, and the detail where one is named (`code (detail)`). An answer, an
 * outage, a 5xx or another refusal is a finding: a check that an outage meets proves nothing.
 */
export function dueRefusal(answer: ChatAnswer<unknown>, what: string, due: string): string {
  if (answer.ok) {
    throw new PeopleError(`${what} was taken, and ${due} was due`);
  }
  const said = answer.said.detail === undefined ? answer.code : `${answer.code} (${answer.said.detail})`;
  if (answer.status < 400 || answer.status >= 500 || said !== due) {
    throw new PeopleError(`${what} was refused as ${said} (HTTP ${answer.status}), and ${due} was due`);
  }
  return said;
}
