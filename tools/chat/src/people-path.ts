// The whole path of a request between two people (the people spec, rules 45, 46 and 64 to 73; the commands spec, rules 279 to 282), run between two dev users and
// their real Sylos: one sends by words said in chat, the other sees, answers, declines, mutes and blocks, and one sends after reading a page, which asks first. Each
// step says pass or fail, what it saw and the time it took; a failed one is told and the next goes on. Every item is the run's own, named by a marker in its words,
// and what the run made goes at its end: the to-dos, the side chats, the mute and the block, the cards still open, an invite that linked nobody, and the link if it
// wasn't there before. A card without the marker is not touched, and is named as one that stayed.
// The cards themselves stay with both Sylos for the 30 days after they closed (the people spec, rule 68): no device deletes one.
import { REQUEST_TITLE, type RequestCardFrame } from "@sylo/protocol/client/requests";
import { LabFailure, LabTimeout } from "./lab-client.ts";
import { type Label, PeopleError, type ScriptedPerson, short } from "./people.ts";
import { type HeldCard, PAGE, pause, type RecordEntry, type RequestsPerson, type Said, type Sending } from "./people-requests.ts";
import { SignInError } from "./sign-in.ts";

/** The items of one sender taken within an hour that alert, withdrawals among them (the people spec, rule 46): the next alerts nobody. */
const ALERT_ITEMS = 10;
const HOUR_MS = 3_600_000;
/** The items of one sender kept in a UTC day (the people spec, rule 41), and how many of them a run takes: its requests and what takes three of them back. */
const DAY_ITEMS = 30;
const RUN_ITEMS = 12;
const LINK_TRIES = 5;
/** The longest an alert that is due is waited for. */
const ALERT_WAIT_MS = 30_000;

export interface PathInput {
  /** The one whose Sylo sends. */
  readonly a: RequestsPerson;
  /** The one it is sent to. */
  readonly b: RequestsPerson;
  readonly say: (line: string) => void;
  /** How long after an item its alert is asked for and told of in the record: two seconds, and a moment. */
  readonly windowMs?: number;
  /** How long a muted or a blocked one's item is watched for an alert, or for anything, where none may come. */
  readonly nothingMs?: number;
}

/** A step that needs what an earlier one didn't leave. */
class NotRun extends Error {
  override readonly name = "NotRun";
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
const isGone = (error: unknown): boolean => (error instanceof LabFailure && !(error instanceof LabTimeout)) || error instanceof SignInError;

/** What a failed step saw, in words with no content: this harness's own errors say so, and of any other only its kind is told. */
function seenIn(error: unknown): string {
  const own = [PeopleError, LabFailure, SignInError, NotRun].some((kind) => error instanceof kind);
  return own ? (error as Error).message : `stopped on ${error instanceof Error ? error.name : "something thrown"}`;
}

/** What was there before the run and stays: the link's two sides, and the cards, by when each side's newest was made and which asked first. */
interface Before {
  readonly aHeld: boolean;
  readonly bHeld: boolean;
  readonly aNewest: number;
  readonly bNewest: number;
  readonly asked: ReadonlySet<string>;
}

/** An item of the run's that went out: what tells it, the sender's card, and where the other Sylo's record stood before it. */
interface Sent {
  readonly marker: string;
  readonly sent: RequestCardFrame;
  readonly since: number;
}

export class RequestsPath {
  readonly #a: RequestsPerson;
  readonly #b: RequestsPerson;
  readonly #say: (line: string) => void;
  readonly #windowMs: number;
  readonly #nothingMs: number;
  readonly #run = [...crypto.getRandomValues(new Uint8Array(3))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  /** In every text of this run, and no other's: with the text's number after it, that text's marker. */
  readonly #mark = `test ${this.#run}-`;
  #texts = 0;
  /** When the last item went to the other Sylo. */
  #lastPut = 0;
  #before: Before | undefined;
  readonly #threads: string[] = [];
  /** The invites the run made that haven't linked the two. */
  readonly #invites = new Set<string>();
  #muted: boolean = false;
  #blocked: boolean = false;
  /** The first item: the steps after it go on with it. */
  #first: Sent | undefined;
  #came: HeldCard | undefined;
  /** Each side's own choices about the other, which a link made again would lose. */
  #kept: readonly { readonly who: ScriptedPerson; readonly label: Label; readonly saidYes: boolean }[] = [];
  /** The route's one word to the sender for an item it took, as the first item was answered. */
  #word: string | undefined;

  constructor(input: PathInput) {
    this.#a = input.a;
    this.#b = input.b;
    this.#say = input.say;
    this.#windowMs = input.windowMs ?? 3000;
    this.#nothingMs = input.nothingMs ?? 8000;
  }

  /** Whether every step passed. The one whose Sylo sends has the app open all along, as whoever talks in the chat has: the answers come back to it. */
  run(): Promise<boolean> {
    return this.#a.whileOpen(() => this.#steps());
  }

  async #steps(): Promise<boolean> {
    const steps: readonly (readonly [string, () => Promise<string>])[] = [
      ["both are linked and their Sylos know it", () => this.#ready()],
      ["a request said in chat is sent, with no card asking first", () => this.#tells()],
      ["it waits sealed until the app opens, and then shows the same words", () => this.#opens()],
      ["one alert was asked for", () => this.#alerts()],
      ["accepted: the to-do is there, and the sender's card says on it", () => this.#accepts()],
      ["a muted contact's item comes and alerts nobody", () => this.#mutes()],
      ["a question's answer comes back into the chat", () => this.#asks()],
      ["declined: the sender's card says seen, and there is no to-do", () => this.#declines()],
      ["the same message and the same press twice are kept once", () => this.#once()],
      // Before the withdrawals: with them the hour's ten items are used up, and a blocked one's would alert nobody anyway.
      ["a blocked contact reaches nobody and learns nothing", () => this.#blocks()],
      ["taken back before it was opened: its words never show", () => this.#withdrawsBefore()],
      ["taken back after it was opened: its words go", () => this.#withdrawsAfter()],
      ["after reading a page it asks first, and a yes sends those words once", () => this.#asksFirst()],
    ];
    const failed: string[] = [];
    for (const [at, [name, step]] of steps.entries()) {
      const passed: boolean | undefined = await this.#step(`${String(at + 1).padStart(2)} ${name}`, step);
      // Nothing can follow without the link, or without a connection.
      if (passed === undefined || (at === 0 && !passed)) {
        failed.push(...steps.slice(at).map(([each]) => each));
        this.#say(`not run: the ${steps.length - at - 1} steps after it`);
        break;
      }
      if (!passed) {
        failed.push(name);
      }
    }
    const cleaned = await this.#step(`${steps.length + 1} what the run made is gone again`, () => this.#cleans());
    const count = steps.length + 1;
    const passed = count - failed.length - (cleaned === true ? 0 : 1);
    this.#say(`${passed} of ${count} steps passed (run ${this.#run})`);
    return passed === count;
  }

  /** Runs and tells one step; undefined when the connection itself is over, which no later step can go on from. */
  async #step(name: string, run: () => Promise<string>): Promise<boolean | undefined> {
    const from = Date.now();
    try {
      const saw = await run();
      this.#say(`pass ${name} (${seconds(Date.now() - from)}): ${saw}`);
      return true;
    } catch (error) {
      this.#say(`FAIL ${name} (${seconds(Date.now() - from)}): ${seenIn(error)}`);
      return isGone(error) ? undefined : false;
    }
  }

  get #toB(): { readonly account: string; readonly name: string } {
    return { account: this.#b.person.account, name: this.#a.person.nameOf(this.#b.person.account) };
  }

  /** A text of this run's own with the marker that tells it. */
  #text(words: string): { readonly text: string; readonly marker: string } {
    this.#texts += 1;
    const marker = `${this.#mark}${this.#texts}`;
    return { text: `${words} (${marker})`, marker };
  }

  async #ready(): Promise<string> {
    const [a, b] = [this.#a, this.#b];
    await a.ready();
    await b.ready();
    if (a.person.account === b.person.account) {
      throw new PeopleError("both are one account: name two dev users");
    }
    for (const [each, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const held = await each.person.heldBack();
      if (held !== undefined) {
        throw new PeopleError(held);
      }
      if (each.person.state.blocked[other.person.account] !== undefined) {
        throw new PeopleError(
          `${each.user} blocks ${other.user} since before this run: people unblock ${each.person.nameOf(other.person.account)} --user ${each.user}`,
        );
      }
      if ((await each.list("muted")).some(({ account }) => account === other.person.account)) {
        throw new PeopleError(
          `${each.user} mutes ${other.user} since before this run: people unmute ${each.person.nameOf(other.person.account)} --user ${each.user}`,
        );
      }
    }
    await b.open();
    // By anyone: its record names no sender.
    const today = (await b.facts(0)).filter((entry) => isTaken(entry) && entry.at > new Date().setUTCHours(0, 0, 0, 0)).length;
    if (today > DAY_ITEMS - RUN_ITEMS) {
      this.#say(`note: ${today} items came to ${b.user} today; of one sender ${DAY_ITEMS} a day are kept, and a run takes ${RUN_ITEMS}`);
    }
    const [aHeld, bHeld] = [holds(a.person, b.person), holds(b.person, a.person)];
    this.#before = { aHeld, bHeld, aNewest: newestOf(a), bNewest: newestOf(b), asked: new Set(a.line.session.approvals.keys()) };
    if (!(aHeld && bHeld)) {
      await this.#link();
    }
    this.#kept = [a, b].map((each) => ({ who: each.person, ...each.person.standsWith((each === a ? b : a).person.account) }));
    await this.#knowEachOther();
    return aHeld && bHeld ? "linked before the run" : "linked by the run";
  }

  /** Links the two by an invite of `a`'s, as two people do. One that didn't link them is taken back at the end. */
  async #link(): Promise<void> {
    const [a, b] = [this.#a.person, this.#b.person];
    const { id, link } = await a.invite();
    this.#invites.add(id);
    let last = (await b.join(link)).at(-1) ?? "";
    for (let tried = 0; tried < LINK_TRIES; tried += 1) {
      last = (await a.sync()).at(-1) ?? last;
      if (holds(a, b) && holds(b, a)) {
        break;
      }
      await pause(this.#a.pauses.againMs);
    }
    if (!(holds(a, b) && holds(b, a))) {
      throw new PeopleError(`the two didn't get linked: ${last}`);
    }
    this.#invites.delete(id);
    await b.sync();
    await this.#a.handOver();
    await this.#b.handOver();
  }

  async #knowEachOther(): Promise<void> {
    for (const [each, other] of [
      [this.#a, this.#b],
      [this.#b, this.#a],
    ] as const) {
      const entry = (await each.list("contacts")).find(({ account }) => account === other.person.account);
      if (entry?.state !== "ok") {
        throw new PeopleError(`${each.user}'s Sylo has ${other.user} as ${entry?.state ?? "nobody"}, not as a contact it may write to`);
      }
    }
  }

  /** `a`'s Sylo sends a text of this run's by words said in chat, with no card asking first, and it went out: its card, and the mark of `b`'s record before it. */
  async #sent(kind: "request" | "ask", words: string, how: Pick<Sending, "times" | "clientMessageId"> = {}): Promise<Sent> {
    const [since, mark] = [await this.#b.mark(), await this.#a.mark()];
    const { text, marker } = this.#text(words);
    const said = await this.#says(kind, text, { ...how, marker });
    if (said.kind === "asks") {
      throw new PeopleError(`a card asked first, and it ${(await this.#hasRead(mark)) ? "had read a page" : "had read no page"} in that turn`);
    }
    if (said.kind === "replied") {
      throw new PeopleError(`${this.#a.user}'s Sylo answered in the chat with ${said.length} characters and sent nothing with this run's marker`);
    }
    if (said.card.kind !== kind) {
      throw new PeopleError(`it went as ${said.card.kind}, not as ${kind}`);
    }
    const sent = await this.#outOf(said.card.id);
    this.#lastPut = Date.now();
    return { marker, since, sent };
  }

  async #says(kind: "request" | "ask", text: string, how: Omit<Sending, "thread">): Promise<Said> {
    const thread = crypto.randomUUID();
    this.#threads.push(thread);
    return await this.#a.sends(kind, this.#toB, text, { ...how, thread });
  }

  /** Whether `a`'s Sylo read a page since the entry `mark` of its record. */
  async #hasRead(mark: number): Promise<boolean> {
    const facts = await this.#a.facts(mark);
    return facts.some(({ event, fields }) => event === "command.ran" && String(fields.name).startsWith("web ") && fields.outcome === "ran");
  }

  /** Waits until any alert for the items before was asked for, so that one asked for from here on is of the next item. */
  async #quiet(): Promise<void> {
    await pause(Math.max(0, this.#lastPut + this.#windowMs - Date.now()));
  }

  /** `a`'s card once the item was put to `b`'s Sylo. */
  async #outOf(id: string): Promise<RequestCardFrame> {
    return await this.#cardOf(this.#a, id, "sent", (card) => card.state !== "sending");
  }

  /** A card as it is once `check` holds; a wait that runs out says how the card stood. */
  async #cardOf(
    who: RequestsPerson,
    id: string,
    state: RequestCardFrame["state"],
    check = (card: RequestCardFrame) => card.state === state,
  ): Promise<RequestCardFrame> {
    const found = await who.within(() => {
      const held = who.cards().find(({ card }) => card.id === id);
      return held !== undefined && check(held.card) ? held.card : undefined;
    }, this.#a.waitMs);
    if (found?.state !== state) {
      const now = who.cards().find(({ card }) => card.id === id)?.card.state;
      throw new PeopleError(`${who.user}'s card is ${now ?? "gone"}, not ${state}`);
    }
    return found;
  }

  /** `b`'s cards of the item `marker` tells, opened with the app where it waits. */
  async #comes(marker: string): Promise<HeldCard> {
    const b = this.#b;
    return await b.whileOpen(() => b.until("the item to come", () => this.#at(marker)[0]));
  }

  #at(marker: string): HeldCard[] {
    return this.#b.cards().filter(({ card }) => card.way === "in" && card.text?.includes(marker) === true);
  }

  async #tells(): Promise<string> {
    const since = await this.#a.mark();
    this.#first = await this.#sent("request", "Could you water the plants on Friday?");
    this.#word = putWord(await this.#a.facts(since));
    if (this.#word === undefined) {
      throw new PeopleError(`it went out, and ${this.#a.user}'s record shows no answer of the other Sylo to it`);
    }
    return `${this.#a.person.shown(this.#first.sent.text ?? "")} went out, answered ${this.#word} by the other Sylo`;
  }

  async #opens(): Promise<string> {
    const { marker, sent } = this.#firstSent();
    const b = this.#b;
    await b.until("the item to wait sealed", () => (b.sealed > 0 || this.#at(marker).length > 0 ? true : undefined));
    if (this.#at(marker).length > 0) {
      throw new PeopleError("its words showed before the app was opened");
    }
    this.#came = await this.#comes(marker);
    const { card } = this.#came;
    if (card.text !== sent.text || card.kind !== sent.kind || card.state !== "open") {
      throw new PeopleError(`it came as ${card.kind}, ${card.state}, with ${card.text === sent.text ? "the same" : "other"} words`);
    }
    return `one item waited sealed; opened, it says ${b.person.shown(card.text ?? "")}`;
  }

  #firstSent(): Sent {
    if (this.#first === undefined) {
      throw new NotRun("not run: the first item wasn't sent");
    }
    return this.#first;
  }

  /** The alerts `b`'s record tells of since `since`. */
  async #alertsSince(since: number): Promise<readonly RecordEntry[]> {
    return (await this.#b.facts(since)).filter(({ event }) => event === "peers.alert");
  }

  /** Refuses to judge an item's alert, or that there was none, where the hour's ten came before it: none is due then, whatever else holds. `counted`: the item came already. */
  async #alertDue(counted: 0 | 1): Promise<void> {
    if (this.#muted) {
      throw new PeopleError("none was due: the run's mute is still there");
    }
    const from = Date.now() - HOUR_MS;
    const record = await this.#b.facts(0);
    // It keeps its newest entries alone: what came before them can't be counted. A browser sign-in's lines are kept apart and longer, so they don't tell.
    const oldest = record.find((entry) => entry.event !== "box.signin");
    if (oldest !== undefined && oldest.n > 1 && oldest.at > from) {
      throw new PeopleError(`whether one was due can't be told: ${this.#b.user}'s record goes back less than an hour`);
    }
    const came = record.filter((entry) => isTaken(entry) && entry.at > from).length;
    if (came - counted >= ALERT_ITEMS) {
      throw new PeopleError(`none was due: ${came} items came within the hour and ${ALERT_ITEMS} alert; run again an hour after this run`);
    }
  }

  async #alerts(): Promise<string> {
    const { since } = this.#firstSent();
    await this.#alertDue(1);
    const until = Date.now() + Math.min(ALERT_WAIT_MS, this.#b.waitMs);
    let alerts = await this.#alertsSince(since);
    while (alerts.length === 0 && Date.now() < until) {
      await pause(this.#b.pauses.againMs);
      alerts = await this.#alertsSince(since);
    }
    if (alerts.length !== 1) {
      throw new PeopleError(`${alerts.length} were asked for`);
    }
    const { ok, code } = alerts[0]?.fields ?? {};
    return ok === true ? "the backend took it" : `asked for; the backend answered ${String(code)}`;
  }

  async #accepts(): Promise<string> {
    const { sent } = this.#firstSent();
    const id = this.#came?.card.id;
    if (id === undefined) {
      throw new NotRun("not run: the first item didn't come");
    }
    await this.#press(id, "todo");
    const todo = await this.#b.until("the to-do", () => this.#b.todoOf(id));
    if (todo.title !== REQUEST_TITLE) {
      throw new PeopleError("the to-do's title isn't the fixed one: it may hold a contact's words");
    }
    const { answer } = await this.#cardOf(this.#a, sent.id, "answered");
    if (answer?.did !== "on_it") {
      throw new PeopleError(`the sender's card says ${answer?.did ?? "words"}, not on it`);
    }
    return "both say so, and the to-do holds none of the contact's words";
  }

  async #press(id: string, act: "todo" | "not_now" | "reply", text?: string, sends?: number): Promise<void> {
    const code = await this.#b.act(id, act, text, sends);
    if (code !== undefined) {
      throw new PeopleError(`the press was refused: ${code}`);
    }
  }

  /** Runs `during`, then takes back what it set, which the steps after it need gone. Where both fail the first is told, and the end of the run tries `back` again. */
  async #undone<T>(during: () => Promise<T>, back: () => Promise<void>): Promise<T> {
    const got = await during().catch(async (error: unknown) => {
      await back().catch(() => undefined);
      throw error;
    });
    await back();
    return got;
  }

  async #mutes(): Promise<string> {
    const [a, b] = [this.#a, this.#b];
    await this.#alertDue(0);
    this.#muted = true;
    const { taken, alerts } = await this.#undone(
      async () => {
        await b.mute(a.person.account, true);
        await this.#quiet();
        const { marker, since } = await this.#sent("request", "Could you close the window tonight?");
        await pause(this.#nothingMs);
        const seen = { taken: (await b.facts(since)).filter(isTaken).length, alerts: (await this.#alertsSince(since)).length };
        const { card } = await this.#comes(marker);
        await this.#press(card.id, "not_now");
        return seen;
      },
      () => this.#unmutes(),
    );
    if (alerts > 0) {
      throw new PeopleError(`${alerts} asked for while muted`);
    }
    return `${taken} item taken, no alert in ${seconds(this.#nothingMs)}, and its card is there`;
  }

  async #unmutes(): Promise<void> {
    await this.#b.mute(this.#a.person.account, false);
    this.#muted = false;
  }

  async #asks(): Promise<string> {
    const { marker, sent } = await this.#sent("ask", "What time does the shop open?");
    const { card } = await this.#comes(marker);
    const { text } = this.#text("It opens at nine");
    this.#b.person.writes(text);
    await this.#press(card.id, "reply", text);
    await this.#cardOf(this.#a, sent.id, "answered");
    const answer = await this.#a.until("the answer's words", () => this.#a.find(sent.id).answer);
    if (answer !== text) {
      throw new PeopleError(`the answer came with other words: ${this.#a.person.shown(answer)}`);
    }
    return `the card in the chat says ${this.#a.person.shown(answer)}`;
  }

  async #declines(): Promise<string> {
    const { marker, sent } = await this.#sent("request", "Could you bring a chair tomorrow?");
    const { card } = await this.#comes(marker);
    await this.#press(card.id, "not_now");
    const { answer } = await this.#cardOf(this.#a, sent.id, "answered");
    if (answer?.did !== "seen" || this.#b.todoOf(card.id) !== undefined) {
      throw new PeopleError(`the sender's card says ${answer?.did ?? "words"}, and there is ${this.#b.todoOf(card.id) === undefined ? "no" : "a"} to-do`);
    }
    return "the sender hears it was seen, and no more";
  }

  async #once(): Promise<string> {
    const clientMessageId = crypto.randomUUID();
    const { marker, sent } = await this.#sent("request", "Could you check the mailbox on Sunday?", { times: 2, clientMessageId });
    const { card } = await this.#comes(marker);
    await this.#press(card.id, "todo", undefined, 2);
    await this.#cardOf(this.#a, sent.id, "answered");
    await this.#a.gone();
    await this.#b.open();
    const went = this.#a.cards().filter((held) => held.card.text?.includes(marker) === true).length;
    const came = this.#at(marker).length;
    const todos = this.#b.line.session.todos?.items.filter((item) => item.request === card.id).length ?? 0;
    // The cards alone don't tell: a turn of the second message may still be on its way to one.
    const kept = this.#a.kept(clientMessageId);
    if (kept !== 1 || went !== 1 || came !== 1 || todos !== 1) {
      throw new PeopleError(`the message was kept ${kept} times; ${went} sent, ${came} came, ${todos} to-dos, where one of each belongs`);
    }
    return "one message in the chat, one card on each side and one to-do";
  }

  async #withdraws(id: string): Promise<void> {
    const code = await this.#a.act(id, "withdraw");
    if (code !== undefined) {
      throw new PeopleError(`taking it back was refused: ${code}`);
    }
    await this.#cardOf(this.#a, id, "withdrawn");
    await this.#a.gone();
  }

  async #withdrawsBefore(): Promise<string> {
    const b = this.#b;
    const { marker, sent } = await this.#sent("request", "Could you water the garden on Monday?");
    await b.until("the item to wait sealed", () => (b.sealed > 0 ? true : undefined));
    await this.#withdraws(sent.id);
    await b.open();
    if (b.hears(marker)) {
      throw new PeopleError("its words were shown after it was taken back");
    }
    return "the app opened after it, and its words came to no device";
  }

  async #withdrawsAfter(): Promise<string> {
    const b = this.#b;
    const { marker, sent } = await this.#sent("request", "Could you feed the cat on Tuesday?");
    const { card } = await this.#comes(marker);
    await this.#withdraws(sent.id);
    const gone = await b.whileOpen(() => this.#cardOf(b, card.id, "withdrawn"));
    if (gone.text !== undefined) {
      throw new PeopleError("the card is withdrawn and still holds the words");
    }
    return "the card says it was taken back, with no words";
  }

  async #asksFirst(): Promise<string> {
    const [a, b] = [this.#a, this.#b];
    const [since, mark] = [await b.mark(), await a.mark()];
    const { text, marker } = this.#text("Could you lend me a ladder on Saturday?");
    const said = await this.#says("request", text, { marker, reads: PAGE });
    if (said.kind !== "asks") {
      const did = said.kind === "sent" ? "sent at once" : "sent nothing";
      throw new PeopleError(`no card asked first: it ${did}, and ${(await this.#hasRead(mark)) ? "had read" : "never read"} the page`);
    }
    if (!(await this.#hasRead(mark))) {
      throw new PeopleError("a card asked first, and it never read the page");
    }
    const words = a.words(said.approval)?.text ?? "";
    const early = (await b.facts(since)).filter(isTaken).length;
    if (early > 0 || a.cards().some(({ card }) => card.text?.includes(marker) === true)) {
      throw new PeopleError("something went out before the yes");
    }
    const became = await a.approves(said.approval, b.person.account);
    if (became !== "done") {
      throw new PeopleError(`the yes came to ${became}`);
    }
    const sent = await a.until("the item sent", () => a.cards().find(({ card }) => card.way === "out" && card.text?.includes(marker) === true)?.card);
    await this.#outOf(sent.id);
    this.#lastPut = Date.now();
    const came = await this.#comes(marker);
    await this.#press(came.card.id, "not_now");
    const went = a.cards().filter(({ card }) => card.text?.includes(marker) === true);
    if (went.length !== 1 || this.#at(marker).length !== 1 || sent.text !== words || came.card.text !== words) {
      throw new PeopleError(`${went.length} sent and ${this.#at(marker).length} came, with ${came.card.text === words ? "the card's" : "other"} words`);
    }
    return `nothing went before the yes; after it, once: ${a.person.shown(words)}`;
  }

  async #blocks(): Promise<string> {
    const [a, b] = [this.#a, this.#b];
    await this.#alertDue(0);
    const before = await a.person.seen();
    this.#blocked = true;
    const { marker, told } = await this.#undone(
      () => this.#whileBlocked(before),
      () => this.#unblocks(),
    );
    // Its id counts as waiting once the two are linked again, and there is nothing to open.
    await b.open();
    if (b.hears(marker)) {
      told.push("it came once the block was taken back");
    }
    if (told.length > 0) {
      throw new PeopleError(told.join("; "));
    }
    return "the sender's card says sent, as before; nothing came, and the two are linked again";
  }

  /** `b` blocks `a`, whose Sylo then sends: its marker, and what shouldn't be, where `before` is what the backend showed `a`. */
  async #whileBlocked(before: readonly string[]): Promise<{ readonly marker: string; readonly told: string[] }> {
    const [a, b] = [this.#a, this.#b];
    await b.person.block(a.person.account);
    await b.handOver();
    await this.#quiet();
    const mark = await a.mark();
    const { marker, since } = await this.#sent("request", "Could you call me back on Sunday?");
    const word = putWord(await a.facts(mark));
    await b.whileOpen(() => b.within(() => this.#at(marker)[0], this.#nothingMs));
    const alerts = await this.#alertsSince(since);
    const told = [
      b.hears(marker) || b.sealed > 0 ? "the item reached the one who blocked" : undefined,
      alerts.length > 0 ? "it alerted them" : undefined,
      word === undefined ? "the sender's record shows no answer to it" : undefined,
      word === undefined || word === this.#word ? undefined : `the sender's Sylo was answered ${word}, not ${this.#word ?? "a word step 2 saw"}`,
      same(before, await a.person.seen()) ? undefined : "what the backend shows the sender changed",
    ].filter((each) => each !== undefined);
    return { marker, told };
  }

  /** Takes the run's block back and links the two again as they were, each side's label and yes among it. */
  async #unblocks(): Promise<void> {
    const [a, b] = [this.#a.person, this.#b.person];
    if (b.state.blocked[a.account] !== undefined) {
      await b.unblock(a.account);
    }
    await this.#link();
    for (const { who, label, saidYes } of this.#kept) {
      const other = who === a ? b.account : a.account;
      who.label(other, label);
      if (saidYes && !who.standsWith(other).saidYes) {
        await who.accept(other);
      }
    }
    await this.#a.handOver();
    await this.#b.handOver();
    await this.#knowEachOther();
    this.#blocked = false;
  }

  /** Undoes what the run made, one thing after another whatever fails: it says what stayed. */
  async #cleans(): Promise<string> {
    const [a, b] = [this.#a, this.#b];
    const stayed: string[] = [];
    const undo = async (what: string, run: () => Promise<unknown>): Promise<void> => {
      try {
        await run();
      } catch (error) {
        stayed.push(`${what} (${seenIn(error)})`);
      }
    };
    if (this.#muted) {
      await undo("the mute", () => this.#unmutes());
    }
    if (this.#blocked) {
      await undo("the block", () => this.#unblocks());
    }
    for (const id of this.#invites) {
      await undo("an invite", () => a.person.cancelInvite(id));
    }
    const mine = ({ card }: HeldCard): boolean => card.text?.includes(this.#mark) === true;
    for (const [cardId, approval] of a.line.session.approvals) {
      if (a.words(approval)?.text.includes(this.#mark) === true) {
        await undo("a card that asks first", () => a.declines(cardId));
      }
    }
    const open = a.cards().filter((held) => mine(held) && (held.card.state === "sent" || held.card.state === "sending"));
    for (const { card } of open) {
      await undo("an open request", () => this.#withdraws(card.id));
    }
    await undo("what still waited sealed", () => b.open());
    const todos = b
      .cards()
      .filter(mine)
      .flatMap(({ card }) => b.todoOf(card.id)?.id ?? []);
    for (const id of todos) {
      await undo("a to-do", () => b.removeTodo(id));
    }
    for (const thread of this.#threads) {
      await undo("a side chat", () => a.eraseThread(thread));
    }
    stayed.push(...this.#unmarked());
    await undo("the link", () => this.#unlinks());
    if (stayed.length > 0) {
      throw new PeopleError(`stayed: ${stayed.join("; ")}`);
    }
    return `${todos.length} to-dos, ${this.#threads.length} side chats and ${open.length} open requests; the closed cards go by themselves in 30 days`;
  }

  /** The cards between the two that are new since the run began and don't hold its marker: the model may have dropped it, so they are named and nothing is done to them. */
  #unmarked(): string[] {
    const [a, b, before] = [this.#a, this.#b, this.#before];
    if (before === undefined) {
      return [];
    }
    const cards = [
      ...newSince(a, b, before.aNewest),
      ...newSince(b, a, before.bNewest),
      // One taken back has no words left to tell it by, and is closed.
    ].filter(({ card }) => card.text !== undefined && !card.text.includes(this.#mark));
    const asks = [...a.line.session.approvals.values()].filter((each) => !before.asked.has(each.cardId) && a.words(each)?.text.includes(this.#mark) === false);
    return [
      ...cards.map(({ who, card }) => `${who.user}'s card ${short(card.id)}, ${card.state}, without this run's marker`),
      ...asks.map(({ cardId }) => `${a.user}'s card that asks first, ${short(cardId)}, without this run's marker`),
    ];
  }

  /** A side that had no contact before the run has none after it. */
  async #unlinks(): Promise<void> {
    const [a, b] = [this.#a, this.#b];
    for (const [each, other, held] of [
      [a, b, this.#before?.aHeld],
      [b, a, this.#before?.bHeld],
    ] as const) {
      if (held === false && holds(each.person, other.person)) {
        await each.person.remove(other.person.account);
        await each.handOver();
      }
    }
  }
}

const holds = (who: ScriptedPerson, other: ScriptedPerson): boolean => who.state.contacts[other.account] !== undefined;
/** When the newest card a side holds was made, by its Sylo's clock. */
const newestOf = (who: RequestsPerson): number => Math.max(0, ...who.cards().map(({ card }) => card.made));
const newSince = (who: RequestsPerson, other: RequestsPerson, since: number): { readonly who: RequestsPerson; readonly card: RequestCardFrame }[] =>
  who.cards().flatMap(({ card }) => (card.account === other.person.account && card.made > since ? [{ who, card }] : []));
const same = (left: readonly string[], right: readonly string[]): boolean => left.length === right.length && left.every((line, at) => line === right[at]);
/** An item another person's Sylo put here and was told is held. */
const isTaken = ({ event, fields }: RecordEntry): boolean => event === "peers.put" && fields.answer === "held";
/** The last word the route gave this Sylo for an item it put. */
const putWord = (facts: readonly RecordEntry[]): string | undefined => {
  const answer = facts.findLast(({ event, fields }) => event === "peers.outbox" && fields.step === "put")?.fields.answer;
  return answer === undefined ? undefined : String(answer);
};
