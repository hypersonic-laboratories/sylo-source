// Two people who write to each other while one of them, A, keeps their Sylo on their own computer (docs/specs/chats/v1.md from 1.6, the home spec from 1.55): A's
// own object is then the edge's relay, and serves A's chats whole with the computer on or off. Run between two dev users on scripted phones (./chats-phone.ts,
// ./chats-side.ts) through the real chat's object and each person's own, with A's computer scripted as a device of A's that opens the relay's tunnel and answers
// its hello, with no runtime behind it (./chats-computer.ts). Each step says pass, FAIL or NOT RUN, what it saw and its time; a failed one is told and the next goes
// on. It acts toward nobody but its two people, and prints counts, codes and numbers.
//
// What a run leaves: the chat's rows, every message of the run's taken back (rule 24); A's Sylo in the cloud, A's account on one phone after a lock-out (which
// removes A's computer and the other phones the run added); and the two linked, or not, as they were before.
import { randomBytes } from "node:crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type ChatFrame, type ChatListRow, chatCloseCodes } from "@sylo/protocol/chat";
import { HomeComputer, movesBack, type Tunnel, type TunnelAnswer } from "./chats-computer.ts";
import { dueRefusal, holds, linkByInvite, lookedAt, NotChecked, NotRun, type PhoneSide, type Sought, seenIn, type Watched } from "./chats-path.ts";
import type { ChatPhone } from "./chats-phone.ts";
import type { ChatAnswer, ChatServer, LiveSocket } from "./chats-server.ts";
import { ChatRefusedError, ChatSide, type Sent } from "./chats-side.ts";
import { PeopleError, type ScriptedPerson } from "./people.ts";

/** What a bell may take to be heard: one in 5000 ms is held back at most (rule 31), and what it sets off comes a moment later. */
const BELL_MS = 9000;
const BELL_GAP_MS = 5000;
/** How long the end of a pass is waited for: the own object tells the chat at once, and again after 1 s and at growing gaps (rule 8). */
const ENDED_MS = 15_000;
/** A nudge has the own object ask the backend at once, or 10 s after its last ask (rule 25); what the run allows it. */
const NUDGE_MS = 11_000;
/** The age past which an own object reads the backend again before a bell's alert (rule 32, from 1.6), and what the run waits past it. */
const SELF_FRESH_MS = 600_000;
const BOUND_SLACK_MS = 30_000;
/** How long the object may take to start again as the other kind once it pinned a head that moves the Sylo, and the gap between looks. */
const SWITCH_MS = 60_000;
const LOOK_MS = 1000;
const UNREAD_ROW_MS = 9000;
/** The states a chat shows that the move home used to bring, and that the relay must no longer show (rules 15 and 17). */
const PAUSE_STATES: ReadonlySet<string> = new Set(["paused", "waiting"]);
const UNKNOWN_KEY = "unauthenticated (unknown_key)";
/** How long a closing socket's code is waited for. */
const CODE_MS = 30_000;

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** The name each of the two gives themselves: never the dev user's own, so a search for it is a search for the name alone. */
export function nameFor(user: string): string {
  return `Home ${user.slice(-1).toUpperCase()}`;
}

/**
 * Refuses a chat socket that stayed open, or closed for another reason than its pass's end (rule 8). Node's socket gives the code only once the connection
 * under it ended, which may come a while after it began to close: the code is waited for, and a close with none heard fails too. How long the code took.
 */
async function passEnded(live: LiveSocket<ChatFrame>, ended: number | undefined, what: string): Promise<number> {
  if (ended === undefined) {
    throw new PeopleError(`${what} stayed open`);
  }
  const from = Date.now();
  while (live.closedWith === undefined && Date.now() - from < CODE_MS) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (live.closedWith !== chatCloseCodes.passEnded) {
    const heard = live.closedWith === undefined ? `no code in ${seconds(CODE_MS)}` : String(live.closedWith);
    throw new PeopleError(`${what} closed with ${heard}, and ${chatCloseCodes.passEnded} was due`);
  }
  return Date.now() - from;
}

/** How a step that didn't pass is told. */
function kindOf(error: unknown): string {
  if (error instanceof NotRun) {
    return "NOT RUN";
  }
  return error instanceof NotChecked ? "NOT CHECKED" : "FAIL";
}

export interface HomePathInput {
  /** The one whose Sylo moves to their computer. */
  readonly a: PhoneSide;
  /** The one who writes to them from a Sylo in the cloud. */
  readonly b: PhoneSide;
  readonly server: ChatServer;
  /** The edge's origin, for the computer's tunnel. */
  readonly edge: string;
  readonly say: (line: string) => void;
  readonly watched?: Watched;
  /** Whether to wait out the 10 minutes of rule 32 for real, for the bell with no nudge. */
  readonly bound?: boolean;
  readonly pause?: (ms: number) => Promise<void>;
}

type Outcome = "pass" | "fail" | "not run";

export class HomePath {
  readonly #sides: readonly [PhoneSide, PhoneSide];
  readonly #server: ChatServer;
  readonly #edge: string;
  readonly #say: (line: string) => void;
  readonly #watched: Watched;
  readonly #bound: boolean;
  readonly #pause: (ms: number) => Promise<void>;
  readonly #run = randomBytes(3).toString("hex");
  readonly #mark = `test ${this.#run}-`;
  #texts = 0;
  #a: ChatSide | undefined;
  #b: ChatSide | undefined;
  /** A's two other phones: one removed with a plain head at the relay, one that goes with A's lock-out. */
  #removed: ChatSide | undefined;
  #spare: ChatSide | undefined;
  #computer: HomeComputer | undefined;
  #tunnel: Tunnel | undefined;
  #linkedBefore: boolean = false;
  /** The push tokens the run gave each phone, where the push service is a stand-in. */
  readonly #tokens = new Map<ChatSide, string>();
  readonly #sent: { readonly by: ChatSide; readonly id: string }[] = [];
  readonly #made: ChatSide[] = [];
  readonly #sockets: LiveSocket<unknown>[] = [];
  #logsFrom: readonly number[] = [];

  constructor(input: HomePathInput) {
    this.#sides = [input.a, input.b];
    this.#server = input.server;
    this.#edge = input.edge;
    this.#say = input.say;
    this.#watched = input.watched ?? {};
    this.#bound = input.bound === true;
    this.#pause = input.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** Whether every step that ran passed. A step that can't run where the run is says NOT RUN and why, and fails nothing. */
  async run(): Promise<boolean> {
    this.#logsFrom = (this.#watched.logs?.() ?? []).map((log) => log.length);
    const steps: readonly (readonly [string, () => Promise<string>])[] = [
      ["both have a phone with a talk card and are linked; A has a computer and two more phones, the Sylo in the cloud", () => this.#ready()],
      ["A moves their Sylo home mid-chat: messages go on both ways, no pause is shown, and the computer's tunnel is taken", () => this.#movesHome()],
      ["with the computer off, B writes: A's phone gets the alert and a pass to send, and A answers", () => this.#computerOff()],
      ["with the computer off, A blocks B: the nudge goes out, and B's next message rings nothing on A's phone", () => this.#blocks()],
      ["linked again with the computer off: A gets a pass to send, and B's next message rings A's phone once", () => this.#linkedAgain()],
      ["with no nudge, a block counts at the first bell past the 10-minute bound", () => this.#bell()],
      ["with the computer off, A removes a phone: its pass, given at the relay, ends there", () => this.#removes()],
      ["the computer comes back on: nothing is lost or doubled, and no alert comes twice", () => this.#computerOn()],
      ["a lock-out from the phone with the computer off: back to the cloud first, the other phone shut out, the new card in", () => this.#locksOut()],
      ["no word, name or pass is in a log, the relay's lines among them, and no word, name or pass in a stored row", () => this.#logs()],
    ];
    const outcomes: Outcome[] = [];
    for (const [at, [name, step]] of steps.entries()) {
      const outcome = await this.#step(`${String(at + 1).padStart(2)} ${name}`, step);
      outcomes.push(outcome);
      if (at === 0 && outcome !== "pass") {
        this.#say(`not run: the ${steps.length - 1} steps after it`);
        outcomes.push(...steps.slice(1).map((): Outcome => "fail"));
        break;
      }
    }
    outcomes.push(await this.#step(`${steps.length + 1} the run's messages are taken back, and A's Sylo is in the cloud`, () => this.#cleans()));
    const count = (kind: Outcome): number => outcomes.filter((each) => each === kind).length;
    const notRun = count("not run");
    this.#say(
      `${count("pass")} of ${outcomes.length} steps passed${notRun === 0 ? "" : `, ${notRun} not run`}${count("fail") === 0 ? "" : `, ${count("fail")} failed`} (run ${this.#run})`,
    );
    return count("fail") === 0;
  }

  async #step(name: string, run: () => Promise<string>): Promise<Outcome> {
    const from = Date.now();
    try {
      const saw = await run();
      this.#say(`pass ${name} (${seconds(Date.now() - from)}): ${saw}`);
      return "pass";
    } catch (error) {
      this.#say(`${kindOf(error)} ${name} (${seconds(Date.now() - from)}): ${seenIn(error)}`);
      return error instanceof NotRun ? "not run" : "fail";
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

  get #home(): HomeComputer {
    if (this.#computer === undefined) {
      throw new NotRun("not run: A has no computer");
    }
    return this.#computer;
  }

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
    const paused = sent.refused.filter((code) => PAUSE_STATES.has(code));
    if (paused.length > 0) {
      throw new PeopleError(`${by.user}'s message was refused as ${paused.join(", ")} before it was taken`);
    }
    return sent;
  }

  async #opens(side: ChatSide): Promise<LiveSocket<ChatFrame>> {
    const { pass } = await side.pass();
    const live = await this.#server.live(pass, side.chat).catch(async (error: unknown) => {
      // Node's socket says no more than that it was refused: a read under the same pass says why.
      const read = await this.#server.messages(pass, side.chat, { limit: 1 });
      throw new PeopleError(
        `${side.user}'s socket was refused (${seenIn(error)}), and a read under its pass ${read.ok ? "was answered" : `was refused as ${read.code} (HTTP ${read.status})`}`,
      );
    });
    this.#sockets.push(live);
    if ((await live.until(() => (live.frames[0]?.type === "now" ? true : undefined), 5000)) === undefined) {
      throw new PeopleError(`${side.user}'s socket began with ${live.frames[0]?.type ?? "nothing"}, not with where the chat stands`);
    }
    return live;
  }

  /** A state a socket heard that the move used to bring. */
  #pausesHeard(live: LiveSocket<ChatFrame>, from = 0): readonly string[] {
    return live.frames.slice(from).flatMap((frame) => (frame.type === "state" && frame.state !== null && PAUSE_STATES.has(frame.state) ? [frame.state] : []));
  }

  async #rowOnce(side: ChatSide, check: (row: ChatListRow | undefined) => boolean, ms = UNREAD_ROW_MS): Promise<ChatListRow | undefined> {
    const until = Date.now() + ms;
    let row = await side.row();
    while (!check(row) && Date.now() < until) {
      await this.#pause(400);
      row = await side.row();
    }
    return row;
  }

  #readsAll(side: ChatSide): Promise<ChatListRow> {
    return side.set({ chat: side.chat, read: side.newest.seq, count: side.rows.findLast(({ from }) => from !== side.me)?.count ?? 0 });
  }

  #agree(): void {
    const [a, b] = [this.#one, this.#two];
    const order = (side: ChatSide): string => side.rows.map(({ seq, run }) => `${seq} ${run}`).join("\n");
    if (order(a) !== order(b)) {
      throw new PeopleError("the two were given different orders");
    }
    if (JSON.stringify(a.words) !== JSON.stringify(b.words)) {
      throw new PeopleError(`the two don't see the same words: ${a.words.length} and ${b.words.length} shown`);
    }
  }

  /** The alerts the stand-in was asked to send to `side`'s phone so far, each its kind and sealed alert. */
  #pushes(side: ChatSide): readonly { readonly kind?: string; readonly alert?: string }[] {
    const token = this.#tokens.get(side);
    const lines = (this.#watched.pushes?.() ?? "").split("\n").filter((line) => line !== "");
    return lines.flatMap((line) => {
      const { message } = JSON.parse(line) as {
        readonly message?: { readonly token?: string; readonly data?: { readonly kind?: string; readonly alert?: string } };
      };
      return token !== undefined && message?.token === token ? [message.data ?? {}] : [];
    });
  }

  async #pushesPast(side: ChatSide, before: number, ms = BELL_MS): Promise<readonly { readonly kind?: string; readonly alert?: string }[]> {
    const until = Date.now() + ms;
    while (this.#pushes(side).length <= before && Date.now() < until) {
      await this.#pause(200);
    }
    return this.#pushes(side).slice(before);
  }

  /** The one push due at `side` for a message: of the kind chat, and drawn by its phone as the sender's name and the words. */
  async #alerted(side: ChatSide, before: number, text: string, sent: Sent): Promise<string> {
    if (this.#watched.pushes === undefined) {
      return "the alert is checked on a local stack and on a phone";
    }
    const [push, ...more] = await this.#pushesPast(side, before);
    if (push === undefined || more.length > 0) {
      throw new PeopleError(`${push === undefined ? "no push was" : `${more.length + 1} pushes were`} asked for ${side.user}'s phone`);
    }
    if (push.kind !== "chat" || push.alert === undefined) {
      throw new PeopleError(`the push is of the kind ${push.kind ?? "none"}, ${push.alert === undefined ? "with no alert" : "with an alert"}`);
    }
    await side.looksUp();
    const drawn = side.draws(decodeBase64url(push.alert) ?? new Uint8Array());
    if ("code" in drawn) {
      throw new PeopleError(`${side.user}'s phone can't draw the alert: ${drawn.code}`);
    }
    if (drawn.words !== text || drawn.id !== sent.id || drawn.name !== side.person.nameOf(side.other)) {
      throw new PeopleError("the alert says something else than the message");
    }
    return "one push of the kind chat, drawn as the sender's name and the words";
  }

  /** The push count of `side`'s phone once what rang has rung, `ms` after the last message. */
  async #pushedSince(side: ChatSide, before: number, ms = BELL_MS): Promise<number> {
    await this.#pause(ms);
    return this.#pushes(side).length - before;
  }

  /** Asks again and again until `side`'s own object answers with a pass: across the restart a head that moves the Sylo sets off. */
  async #passOnce(side: ChatSide, ms = SWITCH_MS): Promise<{ readonly can: string; readonly tries: readonly string[]; readonly took: number }> {
    const from = Date.now();
    const tries: string[] = [];
    while (Date.now() - from < ms) {
      const answer = await side.asksPass();
      if (answer.ok) {
        return { can: answer.value.can, tries, took: Date.now() - from };
      }
      tries.push(answer.status === 0 ? answer.code : `${answer.code} (HTTP ${answer.status})`);
      await this.#pause(LOOK_MS);
    }
    throw new PeopleError(`${side.user}'s own object gave no pass in ${seconds(ms)}: ${[...new Set(tries)].join(", ")}`);
  }

  /** A pass to send, waited for as the own object goes by an answer of the backend's for 10 s (rule 7). */
  async #sendingPass(side: ChatSide): Promise<string> {
    const from = Date.now();
    while (Date.now() - from < 70_000) {
      const answer = await side.asksPass();
      if (answer.ok && answer.value.can === "send") {
        return `after ${seconds(Date.now() - from)}`;
      }
      await this.#pause(2000);
    }
    throw new PeopleError(`${side.user} gets no pass to send in 70 s`);
  }

  /** The computer on: a tunnel the relay welcomes, tried again while the object hasn't started as the relay yet (`not_home`). */
  async #on(ms = SWITCH_MS): Promise<{ readonly answer: Extract<TunnelAnswer, { ok: true }>; readonly refused: readonly string[] }> {
    const from = Date.now();
    const refused: string[] = [];
    while (Date.now() - from < ms) {
      const { tunnel, answer } = await this.#home.on(this.#edge);
      if (answer.ok) {
        this.#tunnel = tunnel;
        return { answer, refused };
      }
      refused.push(answer.code);
      await this.#pause(LOOK_MS);
    }
    throw new PeopleError(`the relay took no tunnel in ${seconds(ms)}: ${[...new Set(refused)].join(", ")}`);
  }

  #off(): void {
    this.#tunnel?.close();
    this.#tunnel = undefined;
  }

  /** The edge's `home.mode` lines since the run began, by where each said the object starts again; undefined where no log is read. */
  #restarts(): { readonly relay: number; readonly cloud: number } | undefined {
    const logs = this.#watched.logs?.();
    if (logs === undefined) {
      return undefined;
    }
    const lines = logs.flatMap((log, at) => log.slice(this.#logsFrom[at] ?? 0).split("\n")).filter((line) => line.includes('"home.mode"'));
    const to = (where: string): number => lines.filter((line) => line.includes('"restarting"') && line.includes(`"to":"${where}"`)).length;
    return { relay: to("relay"), cloud: to("cloud") };
  }

  /** Locks every other device of the account out from `phone`, its new card stored, where its last head lists any: how many were. */
  async #onePhone(phone: ChatPhone): Promise<number> {
    const others = phone.device.chain.last().devices.length - 1;
    if (others > 0) {
      await phone.lockOut();
      await phone.finishLockOut();
    }
    return others;
  }

  async #nudge(side: ChatSide): Promise<void> {
    await side.nudges();
  }

  // The steps.

  async #ready(): Promise<string> {
    const [a, b] = this.#sides;
    if (a.person.account === b.person.account) {
      throw new PeopleError("both are one account: name two dev users");
    }
    if (b.phone.device.chain.home() !== null) {
      throw new PeopleError("B's Sylo lives on a computer: the run needs B's in the cloud");
    }
    const left = await this.#leftBefore(a.phone);
    const cards = [await this.#setsUp(a), await this.#setsUp(b)];
    this.#linkedBefore = holds(a.person, b.person) && holds(b.person, a.person);
    if (!this.#linkedBefore) {
      await linkByInvite(a.person, b.person, this.#pause);
    }
    await a.tells();
    await b.tells();
    const [one, two] = [this.#side(a.phone, a.person, b.person.account), this.#side(b.phone, b.person, a.person.account)];
    this.#a = one;
    this.#b = two;
    for (const side of [one, two]) {
      await this.#givesToken(side);
    }
    const passes = [await this.#sendingPass(one), await this.#sendingPass(two)];
    const listed = await this.#pairsMore(a, b.person.account);
    await one.catchUp();
    await two.catchUp();
    return `${left}${this.#linkedBefore ? "linked before the run" : "linked by the run"}; ${cards.join("; ")}; a pass to send ${passes.join(" and ")}; A's last head lists ${listed} devices`;
  }

  /** What an earlier run cut off left of A's, put right first: what it says of that. */
  async #leftBefore(phone: ChatPhone): Promise<string> {
    // The Sylo on a computer whose keys went with that run: the phone brings it back, as any full device may.
    const home = phone.device.chain.home() !== null;
    if (home) {
      await movesBack(phone);
    }
    // A's other devices still listed, and an account lists 16 at most: the phone locks them out.
    const spared = await this.#onePhone(phone);
    return `${home ? "A's Sylo brought back from a computer an earlier run left it on; " : ""}${spared === 0 ? "" : `${spared} devices an earlier run left locked out; `}`;
  }

  /** A person's record, the Terms where asked, and their talk card: what the phone said of the card. */
  async #setsUp({ person, phone }: PhoneSide): Promise<string> {
    await person.setup({ name: nameFor(person.user), creature: "fox" });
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
    return await phone.readyForChats();
  }

  /** A token only the stand-in is asked to send to, where the run reads its pushes: a deployment's backend would hand it to the real push service. */
  async #givesToken(side: ChatSide): Promise<void> {
    if (this.#watched.pushes === undefined) {
      return;
    }
    const token = `run-${randomBytes(24).toString("hex")}`;
    const put = await side.phone.backend.putPushToken(side.phone.id(), token);
    if (!put.ok) {
      throw new PeopleError(`${side.user}'s push token wasn't stored: ${put.code}`);
    }
    this.#tokens.set(side, token);
  }

  /** A's two other phones, approved with the biometric key, and the computer, approved as a phone is, all in the cloud: how many devices A's last head lists. */
  async #pairsMore({ phone, person }: PhoneSide, other: string): Promise<number> {
    const removed = this.#side(await phone.pairs("biometric"), person, other);
    const spare = this.#side(await phone.pairs("biometric"), person, other);
    this.#removed = removed;
    this.#spare = spare;
    this.#computer = await HomeComputer.paired(phone);
    for (const each of [removed, spare]) {
      // What was paired after it, as a device reads it at its next start: its own line's check needs the heads that go with it.
      each.phone.caughtUpWith(phone);
      await each.catchUp();
    }
    return phone.device.chain.last().devices.length;
  }

  async #movesHome(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const computer = this.#home;
    const [hers, his] = [await this.#opens(a), await this.#opens(b)];
    const given = a.given.length;
    await this.#sends(b, this.#text("Are you coming tonight?"));
    await computer.movesIn();
    // The pass A holds was given in the cloud: under it A writes on at once, and the chat's object takes it.
    const right = await this.#sends(a, this.#text("Yes, I'll bring the cake"));
    const askedFor = a.given.length - given;
    // A's phone asks its own object for the first time since the head: the proof names it, the object pins it and starts again as the relay.
    const asked = await this.#passOnce(a);
    if (asked.can !== "send") {
      throw new PeopleError(`after the move A's pass is to ${asked.can}, and one to send was due`);
    }
    const { answer, refused } = await this.#on();
    const later = await this.#sends(b, this.#text("Great, see you at eight"));
    const again = await this.#sends(a, this.#text("See you"));
    await a.catchUp();
    await b.catchUp();
    this.#agree();
    const heard = [...this.#pausesHeard(hers), ...this.#pausesHeard(his)];
    const shown = [await a.standing(), await b.standing()].filter((state) => state !== "nothing");
    const theirs = await b.asksPass();
    const told = [
      ...(heard.length > 0 ? [`the sockets heard ${[...new Set(heard)].join(", ")}`] : []),
      ...(shown.length > 0 ? [`the chat says ${shown.join(", ")}`] : []),
      ...(theirs.ok && theirs.value.can === "send" ? [] : ["B's pass isn't to send"]),
    ];
    if (told.length > 0) {
      throw new PeopleError(told.join("; "));
    }
    hers.close();
    his.close();
    const restarts = this.#restarts();
    const log =
      restarts === undefined ? "" : `; the edge's log says the object started again as the relay ${restarts.relay} time${restarts.relay === 1 ? "" : "s"}`;
    if (restarts !== undefined && restarts.relay !== 1) {
      throw new PeopleError(`the edge's log says the object started again as the relay ${restarts.relay} times, and once was due`);
    }
    return [
      `A's message ${right.seq} went right after the head under the pass from the cloud${askedFor === 0 ? ", no other asked for" : `, with ${askedFor} more asked for`}`,
      `A's next ask got a pass to send after ${seconds(asked.took)}${asked.tries.length === 0 ? "" : `, ${asked.tries.length} cut off by the restart (${[...new Set(asked.tries)].join(", ")})`}`,
      `the tunnel was welcomed (${answer.state}, ${answer.mailbox} in the mailbox)${refused.length === 0 ? "" : ` after ${refused.length} refused (${[...new Set(refused)].join(", ")})`}`,
      `messages ${later.seq} and ${again.seq} went both ways with no refusal, and no pause was heard or shown${log}`,
    ].join("; ");
  }

  async #computerOff(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    this.#off();
    await this.#readsAll(a);
    await this.#readsAll(b);
    // What rang before has rung.
    await this.#pause(BELL_MS);
    const [toA, toB] = [this.#pushes(a).length, this.#pushes(b).length];
    const text = this.#text("Did you get home all right?");
    const sent = await this.#sends(b, text);
    const row = await this.#rowOnce(a, (each) => each?.newest?.seq === sent.seq);
    if (row?.newest?.seq !== sent.seq || row.unread !== 1) {
      throw new PeopleError(`A's list has ${row === undefined ? "no row" : `message ${row.newest?.seq ?? 0} as the newest and ${row.unread} unread`}`);
    }
    const alert = await this.#alerted(a, toA, text, sent);
    const pass = await a.asksPass();
    if (!pass.ok || pass.value.can !== "send") {
      throw new PeopleError(`with the computer off A's pass is ${pass.ok ? `to ${pass.value.can}` : `refused as ${pass.code}`}, and one to send was due`);
    }
    await this.#pause(BELL_GAP_MS);
    const reply = this.#text("Yes, safe and sound");
    const answered = await this.#sends(a, reply);
    const bAlert = await this.#alerted(b, toB, reply, answered);
    await a.catchUp();
    await b.catchUp();
    this.#agree();
    const pushed = [this.#pushes(a).length - toA, this.#pushes(b).length - toB];
    return `B's message ${sent.seq}: 1 unread at A and ${alert}; A's pass is to send; A's answer ${answered.seq} rang B's phone (${bAlert}); pushes: A's phone ${pushed[0]}, B's ${pushed[1]}`;
  }

  async #blocks(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    await this.#readsAll(a);
    await this.#pause(BELL_MS);
    const was = await b.asksPass();
    if (!was.ok) {
      throw new ChatRefusedError("B a pass", was);
    }
    await a.person.block(a.other);
    const control = await this.#ringsBeforeNudge(a, b);
    const [before, shown] = [this.#pushes(a).length, await a.row()];
    const nudged = Date.now();
    await this.#nudge(a);
    // The own object asks at once, or 10 s after its last ask; the run gives it that.
    await this.#pause(NUDGE_MS);
    const sent = await this.#sends(b, this.#text("Shall we talk?"));
    const pushed = await this.#pushedSince(a, before);
    const row = await a.row();
    const told = [
      ...(this.#watched.pushes !== undefined && pushed > 0 ? [`${pushed} pushes were asked for A's phone`] : []),
      ...(row === undefined || row.hidden ? [] : ["the chat is still in A's list"]),
      ...(row !== undefined && row.unread > (shown?.unread ?? 0) ? [`A's list counts ${row.unread} unread`] : []),
      ...(await this.#senderAsBefore(b, sent, was.value.can)),
    ];
    if (told.length > 0) {
      throw new PeopleError(told.join("; "));
    }
    const can = await a.asksPass();
    if (!can.ok || can.value.can !== "read") {
      throw new PeopleError(`A's own pass is ${can.ok ? `to ${can.value.can}` : `refused as ${can.code}`}, and one to read was due`);
    }
    const checked = this.#watched.pushes === undefined ? "whether a push was asked for is in the logs alone" : "no push for A's phone";
    return `${control}; the nudge was taken, and B's message ${sent.seq} came ${seconds(Date.now() - nudged)} after it: ${checked}, A's row is ${row === undefined ? "gone" : "hidden"}; B's pass, state and list are as before; A's own pass is to read`;
  }

  /**
   * The control: the block stored at the backend and no nudge sent, B writes at once. Within the bound of rule 32 the relay goes by the answer it holds, which
   * still names B, so A's phone is rung once: the silence after the nudge is then the nudge's doing, not a read the bell set off. A's phone asks its own
   * object nothing in between.
   */
  async #ringsBeforeNudge(a: ChatSide, b: ChatSide): Promise<string> {
    const before = this.#pushes(a).length;
    const sent = await this.#sends(b, this.#text("Hello?"));
    if (this.#watched.pushes === undefined) {
      return `B's message ${sent.seq} came after the block, before the nudge; whether it rang is in the logs alone, so the nudge's part isn't told apart here`;
    }
    const pushed = (await this.#pushesPast(a, before)).length;
    if (pushed !== 1) {
      throw new PeopleError(
        `with the block stored and no nudge yet, B's message rang A's phone ${pushed} times, and once was due (the relay's answer still names B)`,
      );
    }
    // A bell rings at most once in 5000 ms for each receiver (rule 31): the next one is never held back by this one.
    await this.#pause(BELL_GAP_MS);
    return `with the block stored and no nudge yet, B's message ${sent.seq} rang A's phone once, as the relay's answer was fresh`;
  }

  /** What the blocked sender sees that differs from before the block, of their pass, the chat's state and their own list (rule 25): nothing, as due. */
  async #senderAsBefore(b: ChatSide, sent: Sent, can: string): Promise<readonly string[]> {
    const theirs = await b.row();
    const pass = await b.asksPass();
    await b.catchUp();
    const state = b.now?.state ?? null;
    return [
      ...(pass.ok && pass.value.can === can ? [] : ["B's next pass is another than before"]),
      ...(state === null ? [] : [`B is told ${state}`]),
      ...(theirs?.newest?.seq === sent.seq && !theirs.hidden ? [] : ["B's own list doesn't have it as before"]),
    ];
  }

  /** B invites and A joins, as after a block; with the Sylo on the computer A's phone nudges its own object, and tells it nothing over a connection. */
  async #relinks(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    await linkByInvite(b.person, a.person, this.#pause);
    await this.#nudge(a);
    return await this.#sendingPass(a);
  }

  async #linkedAgain(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const pass = await this.#relinks();
    await a.catchUp();
    await this.#readsAll(a);
    const before = this.#pushes(a).length;
    const text = this.#text("Sorry, my mistake");
    const sent = await this.#sends(b, text);
    const alert = await this.#alerted(a, before, text, sent);
    const row = await this.#rowOnce(a, (each) => each?.newest?.seq === sent.seq && !each.hidden);
    if (row === undefined || row.hidden || row.newest?.seq !== sent.seq) {
      throw new PeopleError(`A's row is ${row === undefined ? "gone" : `at message ${row.newest?.seq ?? 0}${row.hidden ? ", hidden" : ""}`}`);
    }
    return `A got a pass to send ${pass}; B's message ${sent.seq} is A's newest, and ${alert}`;
  }

  async #bell(): Promise<string> {
    if (!this.#bound) {
      throw new NotRun(
        "not run: it waits 10 minutes, as a local stack's edge runs on the real clock and its time can't be put forward; --bound waits them out",
      );
    }
    const [a, b] = [this.#one, this.#two];
    await this.#readsAll(a);
    await this.#pause(BELL_MS);
    // A blocks and doesn't nudge, and A's phone asks its own object nothing until the bell: the answer the relay holds is older than the bound by then.
    const asked = Date.now();
    await a.person.block(a.other);
    const before = this.#pushes(a).length;
    await this.#pause(SELF_FRESH_MS + BOUND_SLACK_MS);
    const sent = await this.#sends(b, this.#text("Are you still there?"));
    const pushed = await this.#pushedSince(a, before);
    if (this.#watched.pushes !== undefined && pushed > 0) {
      throw new PeopleError(`${seconds(Date.now() - asked)} after the block, with no nudge, ${pushed} pushes were asked for A's phone`);
    }
    const linked = await this.#relinks();
    return `B's message ${sent.seq}, ${seconds(Date.now() - asked)} after a block with no nudge: ${this.#watched.pushes === undefined ? "the push isn't looked at" : "no push for A's phone"}; linked again, a pass to send ${linked}`;
  }

  async #removes(): Promise<string> {
    const a = this.#one;
    const old = this.#removed;
    if (old === undefined) {
      throw new NotRun("not run: A has no other phone");
    }
    // A pass the relay gives now: one from before the block ended with it (rule 8).
    const given = await this.#passOnce(old, 10_000);
    const pass = old.heldPass?.pass ?? "";
    const live = await this.#opens(old);
    await a.phone.removes(old.phone);
    // A's phone asks its own object, the relay, with the computer off: the proof names the head, which the relay pins.
    const [next, ended] = await Promise.all([this.#passOnce(a), live.ends(ENDED_MS)]);
    if (next.can !== "send") {
      throw new PeopleError(`after the removal A's pass is to ${next.can}`);
    }
    const coded = await passEnded(live, ended, "the removed phone's socket");
    const shut = await this.#shutOut(old, pass);
    if (a.phone.device.chain.home() === null) {
      throw new PeopleError("A's chain names no home after the removal");
    }
    const restarts = this.#restarts();
    if (restarts !== undefined && restarts.cloud > 0) {
      throw new PeopleError("the edge's log says the object started again as the cloud's");
    }
    return `the other phone's pass from the relay was to ${given.can}; once removed, its socket was closed after ${ended} ms, with ${chatCloseCodes.passEnded} heard ${coded} ms later; ${shut}; the Sylo stays on the computer`;
  }

  /** The proof and pass of a phone that is gone: each refused as rule 8 has it. */
  async #shutOut(old: ChatSide, pass: string): Promise<string> {
    const listed = this.#refusal(await this.#server.list(old.prove, old.me), "the old phone's proof", UNKNOWN_KEY);
    const asked = this.#refusal(await this.#server.pass(old.prove, old.me, old.other), "the old phone's ask for a pass", UNKNOWN_KEY);
    const read = this.#refusal(await this.#server.messages(pass, old.chat), "the old phone's pass", "no_pass");
    return `its proof is ${listed} for the list and ${asked} for a pass, and its pass ${read}`;
  }

  #refusal(answer: ChatAnswer<unknown>, what: string, due: string): string {
    return dueRefusal(answer, what, due);
  }

  /** What a phone that read the chat from nothing lacks, holds twice or holds out of place, beside what the same phone held before. */
  #lostOrDoubled(fresh: ChatSide | undefined, held: ChatSide): readonly string[] {
    if (fresh === undefined) {
      return ["a phone read nothing"];
    }
    const ids = fresh.rows.map(({ id }) => id);
    const missing = this.#sent.filter(({ id }) => !ids.includes(id)).length;
    const twice = ids.length - new Set(ids).size;
    const gaps = fresh.rows.filter(({ seq }, index) => seq !== index + 1).length;
    return [
      ...(missing > 0 ? [`${missing} of the run's messages missing at ${fresh.user}'s`] : []),
      ...(twice > 0 ? [`${twice} messages twice at ${fresh.user}'s`] : []),
      ...(gaps > 0 ? [`${gaps} out of their place at ${fresh.user}'s`] : []),
      ...(JSON.stringify(fresh.shown) === JSON.stringify(held.shown) ? [] : [`${fresh.user}'s phone shows another chat when read from nothing`]),
    ];
  }

  async #computerOn(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const sentBefore = this.#sent.length;
    await this.#readsAll(a);
    await this.#pause(BELL_MS);
    const before = this.#pushes(a).length;
    const { answer } = await this.#on(10_000);
    const sent = await this.#sends(b, this.#text("Your computer's back?"));
    const answered = await this.#sends(a, this.#text("It is"));
    const pushed = await this.#pushedSince(a, before);
    await a.catchUp();
    await b.catchUp();
    this.#agree();
    // Both phones read the whole chat again from nothing, as after a new start: every message of the run's once, in one order with no gap.
    const fresh = [this.#side(a.phone, a.person, a.other), this.#side(b.phone, b.person, b.other)];
    for (const side of fresh) {
      await side.catchUp();
    }
    const told = [...this.#lostOrDoubled(fresh[0], a), ...this.#lostOrDoubled(fresh[1], b)];
    if (this.#watched.pushes !== undefined && pushed !== 1) {
      told.push(`${pushed} pushes for A's phone, for one message of B's`);
    }
    if (told.length > 0) {
      throw new PeopleError(told.join("; "));
    }
    return [
      `the tunnel was welcomed (${answer.state}, ${answer.mailbox} in the mailbox)`,
      `B's message ${sent.seq} and A's ${answered.seq} went${this.#watched.pushes === undefined ? "" : `, with 1 push for A's phone`}`,
      `read again from nothing, both phones have all ${fresh[0]?.rows.length ?? 0} messages once and in order, the ${this.#sent.length} of the run's among them (${this.#sent.length - sentBefore} since the computer came on)`,
    ].join("; ");
  }

  /**
   * Rule 340, step 3: a phone signs no rotation while another device is the home, and the app names the computer or brings the Sylo back first. The refusal,
   * then the move back from the phone with the computer off, and A's next ask, which has the relay pin it and start again as the cloud's.
   */
  async #backFirst(a: ChatSide): Promise<{ readonly tries: readonly string[]; readonly took: number }> {
    const refused = await a.phone.lockOut().then(
      () => "taken",
      (error: unknown) => seenIn(error),
    );
    if (!refused.endsWith("home_mismatch")) {
      throw new PeopleError(`with the Sylo on the computer, the phone's lock-out was ${refused}, and refused as home_mismatch (rule 340) was due`);
    }
    await movesBack(a.phone);
    return await this.#passOnce(a);
  }

  /** While A's new card is held back: B's socket hears `waiting`, and A is told `card_needed` (rule 16). */
  async #waitsForCard(his: LiveSocket<ChatFrame>): Promise<string> {
    const frame = await his.until(() => his.frames.find((each) => each.type === "state" && each.state !== null), ENDED_MS);
    const heard = frame?.type === "state" ? frame.state : null;
    if (heard !== "waiting") {
      throw new PeopleError(`B's socket heard ${heard ?? "of no state"}, and waiting was due`);
    }
    const mine = await this.#one.standing();
    if (mine !== "card_needed") {
      throw new PeopleError(`A is told ${mine}, and card_needed was due`);
    }
    return `B's socket heard ${heard} and A was told ${mine}`;
  }

  /** Refuses an account that isn't on one device with no home after its lock-out; what the edge's log says of the object's restart. */
  #aloneInCloud(phone: ChatPhone): string {
    const devices = phone.device.chain.last().devices.length;
    const home = phone.device.chain.home() !== null;
    if (home || devices !== 1) {
      throw new PeopleError(`after the lock-out A's last head lists ${devices} devices and ${home ? "a home" : "no home"}`);
    }
    const restarts = this.#restarts();
    return restarts === undefined
      ? ""
      : `; the edge's log says the object started again as the cloud's ${restarts.cloud} time${restarts.cloud === 1 ? "" : "s"}`;
  }

  async #locksOut(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    const old = this.#spare;
    if (old === undefined) {
      throw new NotRun("not run: A has no other phone");
    }
    this.#off();
    // A pass the relay gives now, with the computer off: one from before the block ended with it (rule 8).
    await this.#passOnce(old, 10_000);
    const pass = old.heldPass?.pass ?? "";
    const [live, his] = [await this.#opens(old), await this.#opens(b)];
    const back = await this.#backFirst(a);
    // A move ends no pass (rules 7 and 8 from 1.6): the pass the relay gave still reads in the cloud, until the lock-out.
    const between = await this.#server.messages(pass, old.chat, { limit: 1 });
    if (!between.ok) {
      throw new PeopleError(`after the move back to the cloud, the other phone's pass from the relay was refused as ${between.code} (HTTP ${between.status})`);
    }
    const stillReads = "still reads";
    await a.phone.lockOut();
    const [next, ended] = await Promise.all([a.asksPass(), live.ends(ENDED_MS)]);
    if (!next.ok) {
      throw new ChatRefusedError("the phone that is left a pass", next);
    }
    const coded = await passEnded(live, ended, "the other phone's socket");
    const shut = await this.#shutOut(old, pass);
    const waits = await this.#waitsForCard(his);
    await a.phone.finishLockOut();
    const entries = await a.putCards();
    const sent = await this.#sends(b, this.#text("Welcome back"));
    await a.catchUp();
    await this.#sends(a, this.#text("Thanks"));
    await b.catchUp();
    this.#agree();
    his.close();
    const log = this.#aloneInCloud(a.phone);
    return [
      `the phone's lock-out at home was refused (home_mismatch, rule 340)`,
      `brought back to the cloud, A's next ask got a pass after ${seconds(back.took)}${back.tries.length === 0 ? "" : ` (${back.tries.length} cut off)`}, and the other phone's pass from the relay ${stillReads}`,
      `after the lock-out its socket was closed after ${ended} ms, with ${chatCloseCodes.passEnded} heard ${coded} ms later; ${shut}`,
      `${waits}; A's phone put ${entries} card entr${entries === 1 ? "y" : "ies"} in, and B's message ${sent.seq} and A's answer went`,
      `A's account is on 1 device with no home${log}`,
    ].join("; ");
  }

  async #logs(): Promise<string> {
    const [a, b] = [this.#one, this.#two];
    for (const side of [a, b]) {
      await side.pass();
    }
    const token = this.#tokens.get(a);
    const sought: Sought = {
      mark: this.#mark,
      passes: this.#made.flatMap(({ given }) => given),
      chat: a.chat,
      accounts: [a.me, b.me],
      ids: this.#sent.map(({ id }) => id),
      token,
    };
    const looked = lookedAt(this.#watched, this.#logsFrom, sought);
    const logs = (this.#watched.logs?.() ?? []).map((log, at) => log.slice(this.#logsFrom[at] ?? 0));
    const relay = logs.flatMap((log) => log.split("\n")).filter((line) => line.includes('"event":"home.') || line.includes('"event":"relay.')).length;
    const found = this.#namedOrTokened(logs, [nameFor(a.user), nameFor(b.user)], this.#tokens.get(b));
    if (found.length > 0) {
      throw new PeopleError(found.join(", "));
    }
    if (relay === 0) {
      throw new PeopleError("the logs since the run began hold none of the relay's lines");
    }
    const tokened = this.#tokens.has(b) ? ", nor B's push token" : "";
    return `${looked}; ${relay} of the lines are the relay's and the move's, and neither name is in a log or the edge's store${tokened}`;
  }

  /**
   * What `logs` and the edge's store hold of the two names, and of B's push token beside A's, which `lookedAt` seeks: B's is the backend's to keep (it sends
   * the pushes), and no log's or edge's.
   */
  #namedOrTokened(logs: readonly string[], names: readonly string[], token: string | undefined): readonly string[] {
    const edge = (this.#watched.stored?.() ?? []).filter(({ place }) => place === "edge");
    const sought = [...names, ...(token === undefined ? [] : [token])];
    const what = (text: string): string => (names.includes(text) ? "a name" : "B's push token");
    return sought.flatMap((text) => [
      ...(logs.some((log) => log.includes(text)) ? [`${what(text)} in the logs`] : []),
      ...(edge.some(({ bytes }) => bytes.includes(text)) ? [`${what(text)} in the edge's store`] : []),
    ]);
  }

  /** The card of a lock-out that stopped before it went in, stored and put in A's chat: what it says of that. */
  async #cardIn(): Promise<string> {
    const a = this.#a;
    if (a === undefined) {
      return "";
    }
    const before = a.phone.talk.card;
    try {
      await a.phone.finishLockOut();
      const entries = await a.putCards();
      return a.phone.talk.card === before ? "" : ` (A's new card stored after the step stopped, ${entries} entr${entries === 1 ? "y" : "ies"} put in)`;
    } catch (error) {
      return ` (A's new card not put in: ${seenIn(error)})`;
    }
  }

  /** Every message of the run's taken back by who sent it: how many were, and why each of the rest wasn't. */
  async #takesBackAll(): Promise<{ readonly back: number; readonly stayed: readonly string[] }> {
    const stayed: string[] = [];
    for (const { by, id } of this.#sent) {
      await by.takeBack(id).catch((error: unknown) => stayed.push(seenIn(error)));
    }
    return { back: this.#sent.length - stayed.length, stayed };
  }

  /** The link the run made undone, a block among it, and each one's own object told, as both Sylos are in the cloud by now. */
  async #unlinks(a: ChatSide, b: ChatSide): Promise<void> {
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
  }

  async #cleans(): Promise<string> {
    this.#off();
    for (const socket of this.#sockets) {
      socket.close();
    }
    // A lock-out step 9 left before its card went in: the card goes in now, or A's removals are signed with a card of the identity it replaced.
    const carded = await this.#cardIn();
    const { back, stayed } = await this.#takesBackAll();
    for (const side of this.#tokens.keys()) {
      await side.phone.backend.deletePushToken(side.phone.id());
    }
    // Whatever step stopped, A's Sylo goes back to the cloud and the devices the run added go: the next run starts from one phone again.
    const { phone } = this.#sides[0];
    const moved = phone.device.chain.home() === null ? "" : "; A's Sylo brought back to the cloud from the phone";
    if (moved !== "") {
      await movesBack(phone);
      if (this.#a !== undefined) {
        await this.#passOnce(this.#a);
      }
    }
    const spared = await this.#onePhone(phone);
    const left = `${back} messages taken back${carded}${moved}${spared === 0 ? "" : `; ${spared} devices of A's locked out`}`;
    if (stayed.length > 0) {
      throw new PeopleError(`${stayed.length} messages weren't taken back: ${[...new Set(stayed)].join("; ")}; ${left}`);
    }
    if (this.#a === undefined || this.#b === undefined) {
      return `${left}; the two weren't made ready, so their link is as it was`;
    }
    const [a, b] = [this.#a, this.#b];
    if (!this.#linkedBefore) {
      await this.#unlinks(a, b);
      return `${left}; the two are unlinked, as before the run`;
    }
    if (!(holds(a.person, b.person) && holds(b.person, a.person))) {
      throw new PeopleError(`${left}; the two were linked before the run and aren't now: the next run links them`);
    }
    return `${left}; the two stay linked, as before the run`;
  }
}
