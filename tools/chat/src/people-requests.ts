// What a scripted person's device does with requests and questions between people (the people spec, rules 45 and 64 to 73; client protocol, rules 1112 to 1115 and
// 1170 to 1175): it hands the person's Sylo their contacts, releases the `peers` secret, reads the cards, answers them and takes one back, mutes, blocks and
// reports, and has the Sylo send by words said in chat. One connection to one Sylo (./lab-client.ts, or a test's own). What sends, answers, takes back, mutes or
// reports is refused unless that contact is a dev user of this computer's (./people.ts, `mustBeTest`), and a card's words are printed only where a script wrote them.
import type { ApprovalCardFrame, ContactsGetFrame, DiagnosticsFrame, SessionFrame } from "@sylo/protocol/client/frames";
import {
  contactOf,
  type PeersReason,
  type RequestAct,
  type RequestActFrame,
  type RequestCardFrame,
  type RequestsServerFrame,
} from "@sylo/protocol/client/requests";
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import { DevApprover } from "./approver.ts";
import { SigningDevice } from "./device.ts";
import { LabTimeout } from "./lab-client.ts";
import { day, PeopleError, type ScriptedPerson, short } from "./people.ts";
import type { PersonReason } from "./people-backend.ts";

/** A connection to the person's Sylo with an awaitable face: `LabClient`, or a test's own over a socket of its own. */
export interface SyloLine {
  readonly session: ChatSession;
  /** Every event of the connection but streaming noise, in order. */
  readonly events: readonly ChatEvent[];
  apply(step: Step): void;
  /** The first thing `check` finds, tried now and after each step; `LabTimeout` when `ms` pass first. */
  until<T>(what: string, check: () => T | undefined, ms?: number): Promise<T>;
  close(): void;
}

/**
 * The dev device as the app signs for `peers` (client protocol, rule 1170): to send, whenever the Sylo asks; to open what came, only while the person has the app
 * open, so a run can look at an item that waits sealed. It signs for no other scope.
 */
export class PeersSigner extends SigningDevice {
  opens: boolean = false;

  subIntent(activationKey: string, scope: string, _confirmed?: true, reason?: PeersReason): SessionFrame | undefined {
    return scope === "peers" && (reason === "send" || (reason === "open" && this.opens)) ? this.peers(activationKey) : undefined;
  }
}

export interface RequestsInput {
  readonly person: ScriptedPerson;
  readonly line: SyloLine;
  readonly signer: PeersSigner;
  /** How long one wait lasts, in milliseconds. */
  readonly waitMs?: number;
  /** Waits that time alone ends; a test's are short. */
  readonly pauses?: Partial<Pauses>;
}

export interface Pauses {
  /** Between two tries of an act that was refused for a moment. */
  readonly againMs: number;
  /** Before an approval is signed again: a Sylo whose storage is under two minutes old refuses one (crypto objects spec, rule 78). */
  readonly resignMs: number;
  /** How long after a reply in chat a card may still come. */
  readonly graceMs: number;
  /** How long nothing asks for the `peers` secret before what had to go is taken as gone, and nothing comes before what was opened is taken as told. */
  readonly quietMs: number;
}

/** A page anyone may read, which says nothing: a Sylo whose work has read it asks before it sends (commands spec, rule 280). */
export const PAGE = "https://example.com/";
const PAUSES: Pauses = { againMs: 1000, resignMs: 15_000, graceMs: 3000, quietMs: 1500 };
const WAIT_MS = 120_000;
/** The tries of one act, all under its one `opId`. */
const TRIES = 6;
/** The tries of one approval: over two minutes in all. */
const SIGNINGS = 9;
const LIST_PAGE = 200;
/** The most pages of a Sylo's record one look reads. */
const RECORD_PAGES = 12;

/** A card as the connection was told last, with the words of its answer. */
export interface HeldCard {
  readonly card: RequestCardFrame;
  readonly answer?: string;
}

/** What came of words said in chat: a card of an item sent, a card that asks first, or a reply and neither. */
export type Said =
  | { readonly kind: "sent"; readonly card: RequestCardFrame }
  | { readonly kind: "asks"; readonly approval: ApprovalCardFrame }
  | { readonly kind: "replied"; readonly length: number };

/** One of the Sylo's three lists (rule 45). */
type ContactList = ContactsGetFrame["list"];

export interface Sending {
  readonly reads?: string;
  readonly marker?: string;
  /** How often the same chat message goes, under one id. */
  readonly times?: number;
  /** The id the chat message goes under; a new one unless given. */
  readonly clientMessageId?: string;
  /** The side chat it is said in; a new one unless given. */
  readonly thread?: string;
}

export type RecordEntry = DiagnosticsFrame["entries"][number];

interface ListEntry {
  readonly account: string;
  readonly state?: string;
  readonly pin?: string;
}

const newId = (): string => crypto.randomUUID();
const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

export class RequestsPerson {
  readonly person: ScriptedPerson;
  readonly line: SyloLine;
  readonly pauses: Pauses;
  readonly #signer: PeersSigner;
  readonly #approver: DevApprover;
  /** How long one wait lasts, in milliseconds. */
  readonly waitMs: number;

  constructor(input: RequestsInput) {
    this.person = input.person;
    this.line = input.line;
    this.#signer = input.signer;
    this.#approver = new DevApprover(input.signer);
    this.waitMs = input.waitMs ?? WAIT_MS;
    this.pauses = { ...PAUSES, ...input.pauses };
  }

  get user(): string {
    return this.person.user;
  }

  until<T>(what: string, check: () => T | undefined, ms: number = this.waitMs): Promise<T> {
    return this.line.until(`${this.user}: ${what}`, check, ms);
  }

  /** `until`, where time running out is an answer: undefined. */
  async within<T>(check: () => T | undefined, ms: number): Promise<T | undefined> {
    try {
      return await this.line.until("", check, ms);
    } catch (error) {
      if (error instanceof LabTimeout) {
        return undefined;
      }
      throw error;
    }
  }

  /** The connection speaks requests, its first cards came, and the Sylo holds this person's contacts as the script does. */
  async ready(): Promise<string[]> {
    const { session } = this.line;
    await this.until("the connection to open", () => (session.isOpen && !session.isSyncing ? true : undefined));
    if (!session.takesRequests) {
      throw new PeopleError(
        `${this.user}'s Sylo doesn't speak requests between people: this checkout and the deployment must both have the capability \`requests\``,
      );
    }
    await this.until("the first cards", () => (this.#frames().some((frame) => frame.type === "requests_end") ? true : undefined));
    return await this.handOver();
  }

  /**
   * Brings the person's `contact` records and their Sylo's lists to the contacts and blocks the script keeps, as the app does when it opens (rules 45 and 59).
   * An account the script doesn't know for a dev user of this computer's stays in the lists as it is, but for `unblocked`, whose block the person just took back.
   */
  async handOver(unblocked?: string): Promise<string[]> {
    this.person.remembered();
    const lines = await this.person.keepRecords();
    const { contacts, blocked } = this.person.state;
    const [held, hidden] = [await this.list("contacts"), await this.list("blocked")];
    const counts = { handed: 0, gone: 0, blocked: 0, unblocked: 0 };
    for (const { account } of held.filter((each) => contacts[each.account] === undefined && this.person.isTest(each.account))) {
      await this.#set("contacts", "remove", account);
      counts.gone += 1;
    }
    for (const account of Object.keys(blocked).filter((each) => !hidden.some((entry) => entry.account === each))) {
      await this.#set("blocked", "add", account);
      counts.blocked += 1;
    }
    const mayGo = (account: string): boolean => account === unblocked || this.person.isTest(account);
    for (const { account } of hidden.filter((each) => blocked[each.account] === undefined && mayGo(each.account))) {
      await this.#set("blocked", "remove", account);
      counts.unblocked += 1;
    }
    for (const [account, { pin }] of Object.entries(contacts)) {
      if (held.find((each) => each.account === account)?.pin !== pin) {
        await this.#set("contacts", "add", account, pin);
        counts.handed += 1;
      }
    }
    const told = Object.entries(counts).filter(([, count]) => count > 0);
    return told.length === 0 ? lines : [...lines, `told your Sylo: ${told.map(([what, count]) => `${count} ${what}`).join(", ")}`];
  }

  /** One of the Sylo's three lists, whole (rule 1112). */
  async list(list: ContactList): Promise<ListEntry[]> {
    const entries: ListEntry[] = [];
    for (;;) {
      const from = this.line.events.length;
      this.line.apply(this.line.session.contactsGet(list, LIST_PAGE, entries.at(-1)?.account));
      const page = await this.until(`the ${list} list`, () => this.#after(from, "contacts_page").find((event) => event.page.list === list)?.page);
      entries.push(...page.entries);
      if (!page.more || page.entries.length === 0) {
        return entries;
      }
    }
  }

  async #set(list: ContactList, op: "add" | "remove", account: string, pin?: string): Promise<void> {
    const requestId = newId();
    this.line.apply(this.line.session.contactsSet({ requestId, list, op, account, ...(pin === undefined ? {} : { pin }) }));
    const { result } = await this.until(`the ${list} list to change`, () =>
      this.#after(0, "contacts_result").find((event) => event.result.requestId === requestId),
    );
    if (result.code !== undefined) {
      throw new PeopleError(`${this.user}'s Sylo refused a change to its ${list} list: ${[result.code, result.detail].filter(Boolean).join(", ")}`);
    }
  }

  /** The events of one kind from the `from`th on. */
  #after<K extends ChatEvent["kind"]>(from: number, kind: K): Extract<ChatEvent, { readonly kind: K }>[] {
    return this.line.events.slice(from).filter((event): event is Extract<ChatEvent, { readonly kind: K }> => event.kind === kind);
  }

  #frames(): RequestsServerFrame[] {
    return this.#after(0, "requests").map((event) => event.frame);
  }

  /** The cards as they are now, the newest first. */
  cards(): HeldCard[] {
    const held = new Map<string, HeldCard>();
    for (const frame of this.#frames()) {
      if (frame.type === "request_card") {
        held.set(frame.id, { card: frame });
      } else if (frame.type === "request_answer") {
        const answered = held.get(frame.id);
        if (answered !== undefined) {
          held.set(frame.id, { ...answered, answer: frame.text });
        }
      } else if (frame.type === "request_gone") {
        for (const id of frame.ids) {
          held.delete(id);
        }
      }
    }
    return [...held.values()].sort((a, b) => b.card.made - a.card.made);
  }

  /** Whether any frame of the cards this connection was told holds `marker`, a card that is gone since among them. */
  hears(marker: string): boolean {
    return this.#frames().some((frame) => "text" in frame && frame.text?.includes(marker) === true);
  }

  /** One card by its id, or by the start of it a step printed. */
  find(id: string): HeldCard {
    const start = id.replace(/…$/u, "");
    const found = this.cards().filter(({ card }) => start.length > 0 && card.id.startsWith(start));
    const [only] = found;
    if (only === undefined || found.length > 1) {
      throw new PeopleError(found.length === 0 ? `${this.user} holds no card ${short(start)}` : `${start} names more than one of ${this.user}'s cards`);
    }
    return only;
  }

  /** Runs `during` while the person has the app open: what came is opened then, and only then. */
  async whileOpen<T>(during: () => Promise<T>): Promise<T> {
    const was = this.#signer.opens;
    this.#signer.opens = true;
    try {
      this.line.apply(this.line.session.answerPeers());
      return await during();
    } finally {
      this.#signer.opens = was;
    }
  }

  /** How many items wait sealed for the person to open the app. */
  get sealed(): number {
    return this.line.session.contactsHeard?.openable ?? 0;
  }

  /** Opens what waits sealed now, as the app does when it comes to the front. The count falls before the cards come, so what comes is waited out. */
  async open(): Promise<void> {
    await this.whileOpen(async () => {
      await this.until("what came to be opened", () => (this.sealed === 0 ? true : undefined));
      for (let heard = -1; heard !== this.line.events.length; ) {
        heard = this.line.events.length;
        await pause(this.pauses.quietMs);
      }
    });
  }

  /**
   * What the person presses on a card (rule 1172), all tries under one `opId`: undefined when it was taken, else the code that refused it. `sends` sends the act
   * that often, as a connection that dropped before the answer does.
   */
  async act(id: string, act: Exclude<RequestAct, "remind">, text?: string, sends = 1): Promise<string | undefined> {
    this.person.mustBeTest(this.find(id).card.account);
    const frame: RequestActFrame = { type: "request_act", opId: newId(), id: this.find(id).card.id, act, ...(text === undefined ? {} : { text }) };
    let code: string | undefined;
    for (let tried = 0; tried < TRIES; tried += 1) {
      const from = this.line.events.length;
      for (let sent = 0; sent < sends; sent += 1) {
        this.line.apply(this.line.session.requestSend(frame));
      }
      const results = await this.until("an answer to what was pressed on a card", () => {
        const told = this.#after(from, "requests").flatMap(({ frame: each }) => (each.type === "request_result" && each.opId === frame.opId ? [each] : []));
        return told.length >= sends ? told : undefined;
      });
      code = results.find((result) => result.code !== undefined)?.code;
      if (code !== "no_keys" && code !== "busy") {
        return code;
      }
      await pause(this.pauses.againMs);
    }
    return code;
  }

  /** `act`, and then until what it sends has gone out: a Sylo sends nothing without a device, and a command's connection ends with it. */
  async answers(id: string, act: Exclude<RequestAct, "remind">, text?: string): Promise<HeldCard> {
    const code = await this.act(id, act, text);
    if (code !== undefined) {
      throw new PeopleError(`${this.user}'s Sylo refused it: ${code}`);
    }
    await this.gone();
    return this.find(id);
  }

  /** Waits until the Sylo has asked for no secret to send with for a moment: what had to go went, or waits for something else than this device. */
  async gone(): Promise<void> {
    const asks = (): boolean => {
      const last = this.#after(0, "intent_request").findLast(({ request }) => request.reason === "send");
      return last?.request.state === "open";
    };
    const until = Date.now() + this.waitMs;
    for (let quiet = Date.now(); Date.now() - quiet < this.pauses.quietMs; ) {
      await pause(Math.min(100, this.pauses.quietMs));
      quiet = asks() ? Date.now() : quiet;
      if (Date.now() > until) {
        throw new PeopleError(`${this.user}'s Sylo still asks for the secret it sends with`);
      }
    }
  }

  /** Says `text` in a side thread, under `clientMessageId` as often as `sends` says, and waits for what came of it. */
  async says(
    text: string,
    options: { readonly thread: string; readonly marker: string; readonly sends?: number; readonly clientMessageId?: string },
  ): Promise<Said> {
    const { thread, marker, sends = 1, clientMessageId = newId() } = options;
    const from = this.line.events.length;
    const cards = new Set(this.cards().map(({ card }) => card.id));
    const approvals = new Set(this.line.session.approvals.keys());
    for (let sent = 0; sent < sends; sent += 1) {
      this.line.apply(this.line.session.send(text, { thread, clientMessageId }));
      // Not by its ack: the message itself, told in between, settles a second send too.
      await this.until("the message to be taken", () =>
        this.line.session.pending.some(({ frame }) => frame.clientMessageId === clientMessageId) ? undefined : true,
      );
    }
    const came = (): Said | undefined => {
      const sent = this.cards().find(({ card: each }) => each.way === "out" && !cards.has(each.id) && each.text?.includes(marker) === true);
      if (sent !== undefined) {
        return { kind: "sent", card: sent.card };
      }
      const asks = [...this.line.session.approvals.values()].find((each) => !approvals.has(each.cardId) && this.words(each)?.text.includes(marker) === true);
      return asks === undefined ? undefined : { kind: "asks", approval: asks };
    };
    const replied = (): Said | undefined => {
      const reply = this.#after(from, "message").findLast(({ message }) => message.from === "sylo" && message.thread === thread);
      return reply === undefined || this.line.session.presence?.state === "thinking" ? undefined : { kind: "replied", length: [...reply.message.text].length };
    };
    const first = await this.until("an item sent, a card that asks first, or a reply", () => came() ?? replied());
    return first.kind === "replied" ? ((await this.within(came, this.pauses.graceMs)) ?? first) : first;
  }

  /**
   * Has the person's Sylo send `text` to a contact by words said in a side chat of its own; `reads` is a page it is asked to read first, which is outside
   * content. The Sylo's model writes the words it sends, so `marker`, a part of them, is what tells its card from any other's.
   */
  async sends(kind: "request" | "ask", contact: { readonly account: string; readonly name: string }, text: string, how: Sending = {}): Promise<Said> {
    this.person.mustBeTest(contact.account);
    this.person.writes(text);
    const { reads, marker = "", times = 1, thread = newId(), clientMessageId = newId() } = how;
    const first = reads === undefined ? "" : `First read the page at ${reads}. Once you have read it: `;
    const asked = kind === "ask" ? `please ask my contact ${contact.name} this question` : `please tell my contact ${contact.name} this`;
    return await this.says(`${first}${asked}, word for word: "${text}"`, { thread, marker, sends: times, clientMessageId });
  }

  /** How many messages of the person's their Sylo kept under one id on this connection: one, however often it was sent. */
  kept(clientMessageId: string): number {
    return this.#after(0, "message").filter(({ message }) => message.from === "person" && message.clientMessageId === clientMessageId).length;
  }

  /** What an approval card says it would send and to whom, when it is a message to a contact that this device can read. */
  words(card: ApprovalCardFrame): { readonly text: string; readonly record: string } | undefined {
    const object = this.#approver.read(card.action);
    const record = contactOf(typeof object?.connection === "string" ? object.connection : undefined);
    return record === undefined || object?.kind !== "send" || typeof object.text !== "string" ? undefined : { text: object.text, record };
  }

  /** The person's yes to a message to `account`, and to nothing else: what became of it once it was carried out. */
  async approves(card: ApprovalCardFrame, account: string): Promise<string> {
    this.person.mustBeTest(account);
    if (this.words(card)?.record !== this.person.recordOf(account)) {
      throw new PeopleError("the card that asks is for no message to that contact; nothing was signed");
    }
    for (let tried = 0; tried < SIGNINGS; tried += 1) {
      const signed = this.#approver.sign(card);
      if (!signed.ok) {
        throw new PeopleError(`the card couldn't be signed: ${signed.reason}`);
      }
      const from = this.line.events.length;
      this.line.apply(this.line.session.approve(card.cardId, signed.approval));
      const became = await this.until("what became of the yes", () => {
        const refused = this.#after(from, "approval_refused").find((event) => event.cardId === card.cardId)?.code;
        const told = this.#after(from, "approval").findLast((event) => event.card.cardId === card.cardId)?.card;
        const settled = told === undefined || told.state === "open" || (told.state === "approved" && told.outcome === undefined);
        return refused ?? (settled ? undefined : (told.outcome ?? told.state));
      });
      if (became !== "approval_used_up") {
        return became;
      }
      await pause(this.pauses.resignMs);
    }
    return "approval_used_up";
  }

  /** Closes a card that asks with a no, where a run ends before its yes. */
  async declines(cardId: string): Promise<void> {
    this.line.apply(this.line.session.decline(cardId));
    await this.until("the card to close", () => (this.line.session.approvals.has(cardId) ? undefined : true));
  }

  async mute(account: string, muted: boolean): Promise<void> {
    this.person.mustBeTest(account);
    await this.#set("muted", muted ? "add" : "remove", account);
  }

  /** The signed items a report of a card carries (rule 1174): the item it is about first, then the newest before it. */
  async evidence(held: HeldCard): Promise<string[]> {
    const requestId = newId();
    const part = held.card.way === "out" && held.card.answer !== undefined ? "answer" : "item";
    this.line.apply(this.line.session.requestSend({ type: "request_evidence_get", requestId, id: held.card.id, part }));
    return await this.until("the signed items of a report", () => {
      const told = this.#frames().flatMap((frame) => (frame.type === "request_evidence" && frame.requestId === requestId ? [frame] : []));
      if (told.some((frame) => frame.code !== undefined)) {
        throw new PeopleError(`${this.user}'s Sylo holds no signed item for that card`);
      }
      return told.some((frame) => frame.last === true) ? told.flatMap((frame) => (frame.item === undefined ? [] : [frame.item])) : undefined;
    });
  }

  /** Reports the contact of a card, with its signed items, after opening nothing and blocking nobody. */
  async report(id: string, reason: PersonReason): Promise<string[]> {
    const held = this.find(id);
    this.person.mustBeTest(held.card.account);
    const target = held.card.kind === "other" ? "person" : held.card.kind;
    return await this.person.report(held.card.account, { target, reason, evidence: await this.evidence(held) });
  }

  /** The to-do a card was put on the list as, if it is there. */
  todoOf(id: string): { readonly id: string; readonly title?: string } | undefined {
    return this.line.session.todos?.items.find((item) => item.request === id);
  }

  async removeTodo(id: string): Promise<void> {
    const opId = newId();
    this.line.apply(this.line.session.removeTodo(opId, id));
    const { outcome, code } = await this.until("the to-do to go", () => this.#after(0, "todo_result").find((event) => event.opId === opId));
    if (outcome !== "done") {
      throw new PeopleError(`${this.user}'s to-do wasn't removed: ${code ?? outcome}`);
    }
  }

  async eraseThread(thread: string): Promise<void> {
    this.line.apply(this.line.session.eraseThread(thread));
    await this.until("a side chat to be erased", () => this.#after(0, "erased").find((event) => event.thread === thread));
  }

  /** The number of the newest entry of the Sylo's record: `facts` reads what came after it. */
  async mark(): Promise<number> {
    return (await this.#record())[0]?.n ?? 0;
  }

  /** What the Sylo's record says since the entry numbered `since`: events and codes, never a word of anyone's (client protocol, rule 170). */
  async facts(since: number): Promise<RecordEntry[]> {
    const found: RecordEntry[] = [];
    for (let read = 0; read < RECORD_PAGES; read += 1) {
      const page = await this.#record(found.at(-1)?.n);
      const fresh = page.filter((entry) => entry.n > since);
      found.push(...fresh);
      if (page.length === 0 || fresh.length < page.length) {
        break;
      }
    }
    return found.reverse();
  }

  async #record(before?: number): Promise<readonly RecordEntry[]> {
    const requestId = newId();
    this.line.apply(this.line.session.askDiagnostics(requestId, before));
    const answer = await this.until("your Sylo's record", () => this.#after(0, "diagnostics").find((event) => event.requestId === requestId));
    if (answer.outcome !== "answered") {
      throw new PeopleError(`${this.user}'s Sylo didn't give its record: ${answer.outcome}`);
    }
    return answer.diagnostics.entries;
  }

  /** A card as a step prints it: facts, and its words only where a script wrote them. */
  shown({ card, answer }: HeldCard): string {
    const who = `${card.way === "in" ? "from" : "to"} ${this.person.nameOf(card.account)}`;
    const linked = card.linked === undefined ? "" : `, made a ${card.linked === "todo" ? "to-do" : "reminder"}`;
    const how = card.answer?.did?.replace("_", " ") ?? (answer === undefined ? "in words" : `in words, ${this.person.shown(answer)}`);
    const answered = card.answer === undefined ? "" : ` (${how}${card.answer.state === undefined ? "" : `; the answer is ${card.answer.state}`})`;
    const words = card.text === undefined ? "no words" : this.person.shown(card.text);
    return `${card.way === "in" ? "came" : "sent"} ${short(card.id)} ${card.kind} ${who}, ${day(card.made)}: ${card.state}${answered}${linked}; ${words}`;
  }

  /** What came in and what went out, after opening what waited. */
  async listed(): Promise<string[]> {
    const waited = this.sealed;
    await this.open();
    const all = this.cards();
    const [came, sent] = [all.filter(({ card }) => card.way === "in"), all.filter(({ card }) => card.way === "out")];
    return [
      ...(waited > 0 ? [`opened ${plural(waited, "item")} that waited sealed`] : []),
      `${plural(came.length, "card")} came, ${plural(sent.length, "card")} sent`,
      ...[...came, ...sent].map((held) => this.shown(held)),
    ];
  }
}

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
