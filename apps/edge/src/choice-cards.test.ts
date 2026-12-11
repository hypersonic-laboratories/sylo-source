// A question your Sylo asks with options to tap (`sylo chat ask`; commands spec, rule 222; client protocol, rules 33 to 37), end to end in workerd on a
// dev user's own Durable Object with a scripted model: the card reaches every device, their picks are the person's next message and start the next
// turn, an answer the card can't take is refused and the card sent back, a sync carries the open cards, and nothing of a card is
// kept in storage outside the sealed checkpoints. And the desk that holds the cards, by itself.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import type { ChoiceQuestion } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { SettledCard } from "@sylo/loop/card-notes";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { type CardFrame, CHOICE_THREAD_MINOR, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { CHOICE_HOLD_MS, type ChoiceAsker, ChoiceCards, MAX_OPEN_CHOICES, MAX_SETTLED_CHOICES } from "./choice-cards.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const ASKED =
  "Asked: they see the card with your reply, and their picks come as their next message. Never say where it sits. End your reply now unless you have more to say. It approves nothing.";
const SHOPS = 'sylo chat ask --question "Which of these shops do you use?" --option Tesco --option Lidl --option Aldi --multiple';
const DAY = 'sylo chat ask --question "Which day suits you for the dentist?" --option Friday --option Saturday';

function use(conversation: ScriptedModel, task?: ScriptedModel): void {
  model.streamFn = task === undefined ? conversation.streamFn : splitModel(conversation, task);
}

function cards(device: Device): CardFrame[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "card" && frame.kind === "choice" ? [frame] : []));
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

/** What the model read as the person's side in call `call`. */
function personTexts(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "user").map(textOf);
}

function toolResults(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

const idle = (device: Device, count: number) => (frame: ServerFrame) => frame.type === "presence" && frame.state === "idle" && replies(device).length >= count;

/** The tables whose rows the real store seals: the checkpoints, where the conversation's work and a settled card's note are kept. */
const SEALED_TABLES: readonly string[] = ["checkpoints"];

/** Every value in the object's storage, its tables' rows and its key-value pairs, as text, but for the rows of the tables in `except`. */
function dumpOf(name: string, except: readonly string[] = []): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name))
      .filter((table) => !except.includes(table));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    return [...values, ...[...state.storage.kv.list()].map(([key, value]) => `${key} ${JSON.stringify(value)}`)].join("\n");
  });
}

/** The keys of the checkpoints that hold `words`, which the real store seals. */
function keptIn(name: string, words: string): Promise<string[]> {
  return runInDurableObject(syloStub(env, name), (_instance, state) =>
    state.storage.sql
      .exec("SELECT key, data FROM checkpoints")
      .toArray()
      .filter((row) => new TextDecoder().decode(row.data as ArrayBuffer).includes(words))
      .map((row) => String(row.key))
      .sort(),
  );
}

describe("a question your Sylo asks with options to tap", () => {
  it("reaches every device as an open card, and two picks are the person's next message, read by the next turn, with nothing of it kept", {
    timeout: TEST_MS,
  }, async () => {
    const scripted = scriptedModel([{ commands: [SHOPS] }, { text: ["A quick one about your shops."] }, { text: ["Tesco and Aldi it is."] }]);
    use(scripted);
    const phone = await connect("choice-multiple");
    const laptop = await connect("choice-multiple");
    await phone.open(0, PROTOCOL_MINOR);
    await laptop.open(0, PROTOCOL_MINOR);
    phone.send({ type: "send", clientMessageId: "ask-me", text: "Can you remember which shops I use?" });
    const { frame: asked } = await phone.until((frame) => frame.type === "card", WAIT_MS);
    expect(asked).toEqual({
      type: "card",
      cardId: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/),
      kind: "choice",
      state: "open",
      title: "Which of these shops do you use?",
      options: [
        { id: "option-1", label: "Tesco" },
        { id: "option-2", label: "Lidl" },
        { id: "option-3", label: "Aldi" },
      ],
      multiple: true,
      source: { app: "chat", by: "person", seq: expect.any(Number) },
    });
    const cardId = asked.type === "card" ? asked.cardId : "";
    await laptop.until((frame) => frame.type === "card" && frame.cardId === cardId, WAIT_MS);
    await phone.until(idle(phone, 1), WAIT_MS);
    expect(toolResults(scripted, 1)).toEqual([ASKED]);
    // The question and its options are the person's content: outside the sealed checkpoints, none of it is in storage, and the one place it is kept is
    // the conversation's work record there (the command the turn ran and what it returned).
    const before = await dumpOf("choice-multiple", SEALED_TABLES);
    for (const words of ["Which of these shops", "Tesco", "Lidl", "Aldi"]) {
      expect(before, words).not.toContain(words);
      expect(await keptIn("choice-multiple", words), words).toEqual(["work:main"]);
    }

    phone.send({ type: "card_answer", clientMessageId: "picks-1", cardId, chosen: ["option-3", "option-1"] });
    const { frame: ack } = await phone.until((frame) => frame.type === "ack" && frame.clientMessageId === "picks-1", WAIT_MS);
    const { frame: answer } = await laptop.until((frame) => frame.type === "message" && frame.from === "person" && frame.cardId === cardId, WAIT_MS);
    expect(answer).toMatchObject({ from: "person", text: "Tesco, Aldi", clientMessageId: "picks-1", cardId, seq: ack.type === "ack" ? ack.seq : -1 });
    await vi.waitFor(() => expect(cards(laptop).at(-1)).toMatchObject({ cardId, state: "answered", chosen: ["option-1", "option-3"] }), { timeout: WAIT_MS });
    await phone.until(idle(phone, 2), WAIT_MS);
    expect(replies(phone)).toEqual(["A quick one about your shops.", "Tesco and Aldi it is."]);
    expect(personTexts(scripted, 2).at(-1)).toContain("Tesco, Aldi");
    // ... and read, with the reply that came with it, which of the buttons were tapped.
    expect(personTexts(scripted, 2).find((text) => text.includes("The app showed them buttons"))).toContain('They tapped "Tesco", "Aldi".');

    // The same answer sent again is acknowledged as it was stored, and starts nothing; another answer to the answered card is refused, and the card sent back.
    await phone.drain();
    await laptop.drain();
    phone.send({ type: "card_answer", clientMessageId: "picks-1", cardId, chosen: ["option-3", "option-1"] });
    expect(await phone.drain()).toEqual([ack]);
    laptop.send({ type: "card_answer", clientMessageId: "picks-2", cardId, chosen: ["option-2"] });
    expect(await laptop.drain()).toEqual([
      { type: "error", code: "invalid_frame", version: SERVER_VERSION, clientMessageId: "picks-2" },
      { ...asked, state: "answered", chosen: ["option-1", "option-3"] },
    ]);
    expect(scripted.calls).toHaveLength(3);
    // A device that connects now finds no card open.
    const later = await connect("choice-multiple");
    expect((await later.open(0, PROTOCOL_MINOR)).filter((frame) => frame.type === "card")).toEqual([]);
    // Once it settled, its words are kept in the checkpoint store alone, sealed: the note of what became of it and the conversation's work record.
    const after = await dumpOf("choice-multiple", SEALED_TABLES);
    for (const words of ["Which of these shops", "Lidl"]) {
      expect(after, words).not.toContain(words);
      expect(await keptIn("choice-multiple", words), words).toEqual(["cards/main", "work:main"]);
    }
  });

  it("drops two picks to a card that takes one, and an option it doesn't have, sending the card back; then takes one pick", { timeout: TEST_MS }, async () => {
    const scripted = scriptedModel([{ commands: [DAY] }, { text: ["Which suits you?"] }, { text: ["Saturday it is."] }]);
    use(scripted);
    const device = await connect("choice-single");
    await device.open(0, PROTOCOL_MINOR);
    device.send({ type: "send", clientMessageId: "dentist", text: "Book me the dentist this weekend" });
    const { frame: asked } = await device.until((frame) => frame.type === "card", WAIT_MS);
    const cardId = asked.type === "card" ? asked.cardId : "";
    expect(asked).toMatchObject({ multiple: false, state: "open" });
    await device.until(idle(device, 1), WAIT_MS);
    await device.drain();
    const refused = (id: string) => ({ type: "error", code: "invalid_frame", version: SERVER_VERSION, clientMessageId: id });

    device.send({ type: "card_answer", clientMessageId: "both", cardId, chosen: ["option-1", "option-2"] });
    expect(await device.drain()).toEqual([refused("both"), asked]);
    device.send({ type: "card_answer", clientMessageId: "other", cardId, chosen: ["option-9"] });
    expect(await device.drain()).toEqual([refused("other"), asked]);
    // A card it never sent is refused alone: there is none to send back.
    device.send({ type: "card_answer", clientMessageId: "nowhere", cardId: "never-sent", chosen: ["option-1"] });
    expect(await device.drain()).toEqual([refused("nowhere")]);
    expect(scripted.calls).toHaveLength(2);

    // Still open, so a device that connects now has it in its sync.
    const other = await connect("choice-single");
    expect((await other.open(0, PROTOCOL_MINOR)).filter((frame) => frame.type === "card")).toEqual([asked]);
    device.send({ type: "card_answer", clientMessageId: "one", cardId, chosen: ["option-2"] });
    await device.until(idle(device, 2), WAIT_MS);
    expect(personTexts(scripted, 2).at(-1)).toContain("Saturday");
    expect(cards(other).at(-1)).toMatchObject({ cardId, state: "answered", chosen: ["option-2"] });
  });

  it("closes when the person answers in words: every device is told, a tap on it is refused, and their words start the next turn", {
    timeout: TEST_MS,
  }, async () => {
    const scripted = scriptedModel([{ commands: [DAY] }, { text: ["Which suits you?"] }, { text: ["Saturday it is."] }, { text: ["Any time."] }]);
    use(scripted);
    const phone = await connect("choice-typed");
    const laptop = await connect("choice-typed");
    await phone.open(0, PROTOCOL_MINOR);
    await laptop.open(0, PROTOCOL_MINOR);
    phone.send({ type: "send", clientMessageId: "dentist", text: "Book me the dentist this weekend" });
    const { frame: asked } = await phone.until((frame) => frame.type === "card", WAIT_MS);
    const cardId = asked.type === "card" ? asked.cardId : "";
    await phone.until(idle(phone, 1), WAIT_MS);

    phone.send({ type: "send", clientMessageId: "typed", text: "Saturday works" });
    await vi.waitFor(() => expect(cards(laptop).at(-1)).toMatchObject({ cardId, state: "closed" }), { timeout: WAIT_MS });
    await phone.until(idle(phone, 2), WAIT_MS);
    expect(personTexts(scripted, 2).at(-1)).toContain("Saturday works");
    // The turn that answers reads what became of the buttons it showed, so it never says they didn't appear: shown, then left for words.
    const note = personTexts(scripted, 2).find((text) => text.includes("The app showed them buttons"));
    expect(note).toContain('"Which day suits you for the dentist?", with "Friday", "Saturday"');
    expect(note).toContain("answered in their own words instead of tapping, so the buttons are closed");
    expect(note).not.toMatch(/\b(above|below)\b.*sit/);
    // ... written once: the turn after reads the same bytes in the same place, so what a provider cached holds.
    phone.send({ type: "send", clientMessageId: "thanks", text: "thanks" });
    await phone.until(idle(phone, 3), WAIT_MS);
    const wire = (call: number) => (scripted.calls[call]?.wire ?? []).map(textOf);
    expect(wire(3)).toContain(note);
    expect(wire(3).indexOf(note ?? "")).toBe(wire(2).indexOf(note ?? ""));
    await phone.drain();
    phone.send({ type: "card_answer", clientMessageId: "late-tap", cardId, chosen: ["option-2"] });
    expect(await phone.drain()).toEqual([
      { type: "error", code: "invalid_frame", version: SERVER_VERSION, clientMessageId: "late-tap" },
      { ...asked, state: "closed" },
    ]);
    const later = await connect("choice-typed");
    expect((await later.open(0, PROTOCOL_MINOR)).filter((frame) => frame.type === "card")).toEqual([]);
  });

  it("leaves no note behind when a thread is erased with a card open, nor when a later card closes the oldest", { timeout: TEST_MS }, async () => {
    const name = "choice-erase";
    const asks = Array.from({ length: MAX_OPEN_CHOICES }, (_, index) => `sylo chat ask --question "Another question ${index + 1}?" --option Yes --option No`);
    // The side chat asks and ends its turn with the card open; after its erasure, five asks in the main chat fill the desk, so a card left open
    // in the erased thread would be the oldest one the sixth closes (over two steps, since a turn takes only so many commands in one).
    const scripted = scriptedModel([
      { commands: [DAY] },
      { text: ["Which day, in the side chat."] },
      { commands: asks.slice(0, 3) },
      { commands: asks.slice(3) },
      { text: ["A few questions."] },
    ]);
    use(scripted);
    const device = await connect(name);
    await device.open(0, PROTOCOL_MINOR);
    device.send({ type: "send", clientMessageId: "side-ask", text: "Plan the dentist in this chat.", thread: "side-1" });
    await device.until(idle(device, 1), WAIT_MS);
    expect(cards(device).map((card) => card.state)).toEqual(["open"]);

    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased", WAIT_MS);
    // The card the erasure ended is told closed, and nothing of it is in storage: not its note, not its words.
    await vi.waitFor(() => expect(cards(device).map((card) => card.state)).toEqual(["open", "closed"]), { timeout: WAIT_MS });
    for (const words of ["cards/side-1", "Which day suits you", "Friday"]) {
      expect(await dumpOf(name), words).not.toContain(words);
    }

    // A later card closing the oldest open one has none of the erased thread's to close, so it writes nothing there either.
    device.send({ type: "send", clientMessageId: "main-ask", text: "Ask me everything" });
    await device.until(idle(device, 2), WAIT_MS);
    expect(cards(device).filter((card) => card.state === "open")).toHaveLength(1 + MAX_OPEN_CHOICES);
    expect(cards(device).filter((card) => card.state === "closed")).toHaveLength(1);
    const after = await dumpOf(name);
    for (const words of ["cards/side-1", "Which day suits you", "Friday"]) {
      expect(after, words).not.toContain(words);
    }
  });

  it("keeps five open at most: a sixth closes the oldest, and a sync carries the five", { timeout: TEST_MS }, async () => {
    const asks = Array.from({ length: MAX_OPEN_CHOICES + 1 }, (_, index) => `sylo chat ask --question "Question ${index + 1}?" --option Yes --option No`);
    // Over two steps, since a turn takes only so many commands in one.
    use(scriptedModel([{ commands: asks.slice(0, 3) }, { commands: asks.slice(3) }, { text: ["A few questions."] }]));
    const device = await connect("choice-cap");
    await device.open(0, PROTOCOL_MINOR);
    device.send({ type: "send", clientMessageId: "many", text: "Ask me everything" });
    await device.until(idle(device, 1), WAIT_MS);
    // The commands of one reply may run side by side, so which card was asked first is the order they reached the desk in.
    const told = cards(device);
    const opened = told.filter((card) => card.state === "open");
    const closed = told.filter((card) => card.state === "closed");
    expect(opened).toHaveLength(MAX_OPEN_CHOICES + 1);
    expect(closed.map((card) => card.cardId)).toEqual([opened[0]?.cardId]);
    const later = await connect("choice-cap");
    const synced = (await later.open(0, PROTOCOL_MINOR)).flatMap((frame) => (frame.type === "card" ? [frame.cardId] : []));
    expect(synced).toEqual(opened.slice(1).map((card) => card.cardId));
    // The closed card takes no answer, and is sent back as it is.
    later.send({ type: "card_answer", clientMessageId: "late", cardId: closed[0]?.cardId ?? "", chosen: ["option-1"] });
    expect((await later.drain()).map((frame) => (frame.type === "card" ? frame.state : frame.type))).toEqual(["error", "closed"]);
  });
});

describe("how long a question lives", () => {
  it("holds the keys only while a question is open and younger than its hold", async () => {
    const told: CardFrame[] = [];
    const choices = new ChoiceCards({ broadcast: (frame) => void told.push(frame) });
    expect(choices.holdsKeys(Date.now())).toBe(false);
    const card = await choices.forTurn({ source: () => LEGACY_SOURCE, turn: "turn-1", thread: () => undefined, limited: () => false }).ask(
      {
        title: "Which day?",
        options: [
          { id: "option-1", label: "Friday" },
          { id: "option-2", label: "Saturday" },
        ],
        multiple: false,
      },
      new AbortController().signal,
    );
    const asked = Date.now();
    expect(choices.holdsKeys(asked)).toBe(true);
    expect(choices.holdsKeys(asked + CHOICE_HOLD_MS - 1000)).toBe(true);
    expect(choices.holdsKeys(asked + CHOICE_HOLD_MS + 1000)).toBe(false);
    choices.take({ type: "card_answer", clientMessageId: "a", cardId: card.cardId, chosen: ["option-1"] });
    expect(choices.holdsKeys(asked)).toBe(false);
  });
});

describe("the chat a question was asked in", () => {
  it("is on its card for a side chat's turn and absent for the main chat's, in the live card, the answer and the sync, and an older connection gets the card without it", {
    timeout: TEST_MS,
  }, async () => {
    const scripted = scriptedModel([
      { commands: [DAY] },
      { text: ["Which day, in the side chat."] },
      { commands: [SHOPS] },
      { text: ["And the shops, in the main chat."] },
    ]);
    use(scripted);
    const name = "choice-thread";
    const phone = await connect(name);
    const old = await connect(name);
    await phone.open(0, PROTOCOL_MINOR);
    await old.open(0, CHOICE_THREAD_MINOR - 1);
    phone.send({ type: "send", clientMessageId: "side-ask", text: "Plan the dentist in this chat.", thread: "side-1" });
    await phone.until(idle(phone, 1), WAIT_MS);
    phone.send({ type: "send", clientMessageId: "main-ask", text: "And my shops?" });
    await phone.until(idle(phone, 2), WAIT_MS);
    const [side, main] = cards(phone);
    expect(side).toMatchObject({ title: "Which day suits you for the dentist?", thread: "side-1" });
    expect(main?.title).toBe("Which of these shops do you use?");
    expect(main).not.toHaveProperty("thread");
    // A connection of the minor before it is sent both without the member, which its schema refuses, so they sit in the main chat as they did.
    await vi.waitFor(() => expect(cards(old)).toHaveLength(2), { timeout: WAIT_MS });
    for (const card of cards(old)) {
      expect(card).not.toHaveProperty("thread");
    }
    expect(cards(old).map((card) => card.cardId)).toEqual([side?.cardId, main?.cardId]);

    // A sync carries each open card with its chat, to the connection that takes it, and without it to the one that does not.
    const synced = await connect(name);
    const fresh = (await synced.open(0, PROTOCOL_MINOR)).filter((frame) => frame.type === "card");
    expect(fresh.map((frame) => (frame.type === "card" && frame.kind === "choice" ? (frame.thread ?? null) : "other"))).toEqual(["side-1", null]);
    const older = await connect(name);
    const stripped = (await older.open(0, CHOICE_THREAD_MINOR - 1)).filter((frame) => frame.type === "card");
    expect(stripped).toHaveLength(2);
    for (const frame of stripped) {
      expect(frame).not.toHaveProperty("thread");
    }

    // The answer lands in the card's chat, and the answered card keeps its chat on the wire.
    phone.send({ type: "card_answer", clientMessageId: "pick-day", cardId: side?.cardId ?? "", chosen: ["option-2"] });
    const { frame: answer } = await phone.until((frame) => frame.type === "message" && frame.from === "person" && frame.cardId === side?.cardId, WAIT_MS);
    expect(answer).toMatchObject({ text: "Saturday", thread: "side-1" });
    await vi.waitFor(() => expect(cards(phone).at(-1)).toMatchObject({ cardId: side?.cardId, state: "answered", thread: "side-1" }), { timeout: WAIT_MS });
  });
});

describe("the desk of choice cards", () => {
  const signal = new AbortController().signal;
  const day: ChoiceQuestion = {
    title: "Which day?",
    options: [
      { id: "option-1", label: "Friday" },
      { id: "option-2", label: "Saturday" },
    ],
    multiple: false,
  };

  function desk(): { readonly desk: ChoiceCards; readonly told: CardFrame[] } {
    const told: CardFrame[] = [];
    return { desk: new ChoiceCards({ broadcast: (frame) => void told.push(frame) }), told };
  }

  function asker(turn: string, thread?: string, limited = false): ChoiceAsker {
    return { source: () => LEGACY_SOURCE, turn, thread: () => thread, limited: () => limited };
  }

  it("says a tap is the person's own word only for a card that a turn clear of outside content asked, and for no card it does not hold", async () => {
    const { desk: choices } = desk();
    const clean = await choices.forTurn(asker("turn-1")).ask(day, signal);
    const limited = await choices.forTurn(asker("turn-2", undefined, true)).ask(day, signal);
    expect(choices.own(clean.cardId)).toBe(true);
    expect(choices.own(limited.cardId)).toBe(false);
    expect(choices.own("never-sent")).toBe(false);
    choices.forget();
    expect(choices.own(clean.cardId)).toBe(false);
  });

  it("opens a card once for a turn that asks the same question twice, and another for a new question or another turn", async () => {
    const { desk: choices, told } = desk();
    const turn = choices.forTurn(asker("turn-1"));
    const first = await turn.ask(day, signal);
    expect(await turn.ask(day, signal)).toEqual(first);
    expect(told).toHaveLength(1);
    expect((await turn.ask({ ...day, multiple: true }, signal)).cardId).not.toBe(first.cardId);
    expect((await choices.forTurn(asker("turn-2")).ask(day, signal)).cardId).not.toBe(first.cardId);
    expect(told.map((card) => card.state)).toEqual(["open", "open", "open"]);
    expect(choices.syncFrames()).toEqual(told);
  });

  it("tells its card where the asking work came from, read as the card opens, and keeps it when the card is answered (client protocol, rule 1031)", async () => {
    const { desk: choices, told } = desk();
    const source = { app: "chat", by: "person", thread: "side-1", seq: 7 } as const;
    const card = await choices.forTurn({ ...asker("turn-1", "side-1"), source: () => source }).ask(day, signal);
    const bare = await choices.forTurn(asker("turn-2")).ask(day, signal);
    expect(told[0]).toMatchObject({ cardId: card.cardId, state: "open", source });
    expect(told[1]).toMatchObject({ source: LEGACY_SOURCE });
    expect(bare.cardId).not.toBe(card.cardId);
    expect(choices.syncFrames()[0]).toMatchObject({ source });
    expect(choices.take({ type: "card_answer", clientMessageId: "pick", cardId: card.cardId, chosen: ["option-1"] })).toMatchObject({
      kind: "taken",
      card: { state: "answered", source },
    });
  });

  it("takes the picks of the card's options alone, one unless it takes several, written in the card's order", async () => {
    const { desk: choices } = desk();
    const shops = await choices.forTurn(asker("turn-1", "side-1")).ask(
      {
        title: "Which shops?",
        note: "For your list.",
        options: [
          { id: "option-1", label: "Tesco" },
          { id: "option-2", label: "Lidl" },
          { id: "option-3", label: "Aldi" },
        ],
        multiple: true,
      },
      signal,
    );
    const one = await choices.forTurn(asker("turn-1")).ask(day, signal);
    expect(choices.take({ type: "card_answer", clientMessageId: "a", cardId: "unknown", chosen: ["option-1"] })).toEqual({ kind: "unknown" });
    expect(choices.take({ type: "card_answer", clientMessageId: "b", cardId: one.cardId, chosen: ["option-1", "option-2"] })).toMatchObject({
      kind: "refused",
      card: { state: "open" },
    });
    expect(choices.take({ type: "card_answer", clientMessageId: "c", cardId: one.cardId, chosen: ["option-3"] })).toMatchObject({ kind: "refused" });
    const taken = choices.take({ type: "card_answer", clientMessageId: "d", cardId: shops.cardId, chosen: ["option-3", "option-1"] });
    expect(taken).toMatchObject({
      kind: "taken",
      text: "Tesco, Aldi",
      thread: "side-1",
      card: { cardId: shops.cardId, state: "answered", chosen: ["option-1", "option-3"], note: "For your list." },
    });
    // Its own answer again is taken as it was, any other is refused with the card as answered.
    expect(choices.take({ type: "card_answer", clientMessageId: "d", cardId: shops.cardId, chosen: ["option-3", "option-1"] })).toEqual(taken);
    expect(choices.take({ type: "card_answer", clientMessageId: "e", cardId: shops.cardId, chosen: ["option-2"] })).toMatchObject({
      kind: "refused",
      card: { state: "answered" },
    });
    const main = choices.take({ type: "card_answer", clientMessageId: "f", cardId: one.cardId, chosen: ["option-2"] });
    expect(main).toMatchObject({ kind: "taken", text: "Saturday" });
    expect(main.kind === "taken" && "thread" in main).toBe(false);
    expect(choices.syncFrames()).toEqual([]);
  });

  it("closes the oldest open card past the most it keeps, and forgets the oldest settled ones", async () => {
    const { desk: choices, told } = desk();
    const ids: string[] = [];
    for (let index = 0; index < MAX_OPEN_CHOICES + MAX_SETTLED_CHOICES + 1; index += 1) {
      ids.push((await choices.forTurn(asker(`turn-${index}`)).ask({ ...day, title: `Question ${index}?` }, signal)).cardId);
    }
    expect(choices.syncFrames().map((card) => card.title)).toEqual(
      ids.slice(-MAX_OPEN_CHOICES).map((_, index) => `Question ${index + MAX_SETTLED_CHOICES + 1}?`),
    );
    expect(told.filter((card) => card.state === "closed").map((card) => card.cardId)).toEqual(ids.slice(0, MAX_SETTLED_CHOICES + 1));
    // The first closed is forgotten, as the newest settled are kept: an answer to it is now an answer to no card.
    expect(choices.take({ type: "card_answer", clientMessageId: "a", cardId: ids[0] ?? "", chosen: ["option-1"] })).toEqual({ kind: "unknown" });
    expect(choices.take({ type: "card_answer", clientMessageId: "b", cardId: ids[1] ?? "", chosen: ["option-1"] })).toMatchObject({
      kind: "refused",
      card: { state: "closed" },
    });
  });

  it("carries the chat it was asked in on the card, the answered card and the closed one, and none for the main chat", async () => {
    const { desk: choices, told } = desk();
    const side = await choices.forTurn(asker("turn-1", "side-1")).ask(day, signal);
    const main = await choices.forTurn(asker("turn-2")).ask({ ...day, title: "Which hour?" }, signal);
    expect(told[0]).toMatchObject({ cardId: side.cardId, thread: "side-1" });
    expect(told[1]).not.toHaveProperty("thread");
    const answer = choices.take({ type: "card_answer", clientMessageId: "a", cardId: side.cardId, chosen: ["option-1"] });
    expect(answer).toMatchObject({ kind: "taken", thread: "side-1", card: { state: "answered", thread: "side-1" } });
    choices.closeThread(undefined);
    expect(told.at(-1)).toMatchObject({ cardId: main.cardId, state: "closed" });
    expect(told.at(-1)).not.toHaveProperty("thread");
  });

  it("tells the host once as each card settles (tapped, left for words, ended), with the turn that asked and the message it follows", async () => {
    const settled: SettledCard[] = [];
    const held = new ChoiceCards({ broadcast: () => undefined, settled: (card) => void settled.push(card) });
    const asking = (turn: string, after: number | undefined, thread?: string): ChoiceAsker => ({
      source: () => LEGACY_SOURCE,
      turn,
      thread: () => thread,
      limited: () => false,
      after: () => after,
    });
    await held.forTurn(asking("t0", 3, "side")).ask(day, signal);
    const first = (await held.forTurn(asking("t1", 7)).ask(day, signal)).cardId;
    // a card still waiting is told of to a turn that begins, and has nothing kept
    expect(held.waiting(undefined)).toEqual([{ question: "Which day?", options: ["Friday", "Saturday"], multiple: false, state: "open", chosen: [] }]);
    expect(settled).toEqual([]);
    held.take({ type: "card_answer", clientMessageId: "m1", cardId: first, chosen: ["option-2"] });
    // its own answer sent again settles nothing twice
    held.take({ type: "card_answer", clientMessageId: "m1", cardId: first, chosen: ["option-2"] });
    expect(settled.map((card) => [card.turn, card.after, card.state, card.chosen])).toEqual([["t1", 7, "answered", ["Saturday"]]]);
    expect(held.waiting(undefined)).toEqual([]);
    await held.forTurn(asking("t2", 9)).ask({ ...day, title: "Which hour?" }, signal);
    held.closeThread(undefined, "typed");
    await held.forTurn(asking("t3", undefined)).ask({ ...day, title: "Which month?" }, signal);
    held.closeThread(undefined);
    expect(settled.slice(1).map((card) => [card.question, card.turn, card.state, card.after])).toEqual([
      ["Which hour?", "t2", "typed", 9],
      ["Which month?", "t3", "ended", undefined],
    ]);
    expect(settled.every((card) => card.thread === undefined && card.cardId !== "")).toBe(true);
    // another chat's cards are its own
    expect(held.waiting("side")).toHaveLength(1);
    // and when the keys go, nothing settles: every card is forgotten
    await held.forTurn(asking("t4", 11)).ask({ ...day, title: "Which year?" }, signal);
    held.forget();
    expect(settled).toHaveLength(3);
  });

  it("closes a thread's open cards alone, and forgets every card when the keys go", async () => {
    const { desk: choices, told } = desk();
    const side = await choices.forTurn(asker("turn-1", "side-1")).ask(day, signal);
    const main = await choices.forTurn(asker("turn-2")).ask(day, signal);
    choices.closeThread("side-1");
    expect(told.at(-1)).toMatchObject({ cardId: side.cardId, state: "closed" });
    expect(choices.syncFrames().map((card) => card.cardId)).toEqual([main.cardId]);
    choices.closeThread(undefined);
    expect(choices.syncFrames()).toEqual([]);
    const again = await choices.forTurn(asker("turn-3")).ask(day, signal);
    choices.forget();
    expect(told.at(-1)).toMatchObject({ cardId: again.cardId, state: "closed" });
    for (const cardId of [side.cardId, main.cardId, again.cardId]) {
      expect(choices.take({ type: "card_answer", clientMessageId: "a", cardId, chosen: ["option-1"] })).toEqual({ kind: "unknown" });
    }
  });

  it("refuses a question the wire can't carry, holds a long one in emoji, and asks nothing for a stopped turn", async () => {
    const { desk: choices, told } = desk();
    const turn = choices.forTurn(asker("turn-1"));
    // A lone surrogate, which a model's JSON can hold, makes a frame no connection takes.
    const broken = turn.ask({ ...day, title: `Which day?${String.fromCharCode(0xd800)}` }, signal);
    await expect(broken).rejects.toBeInstanceOf(CommandError);
    await expect(broken).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
    expect(told).toEqual([]);
    // 300 code points, as the command line counts them, are what a card's title holds, whatever their UTF-16 length.
    await turn.ask({ ...day, title: "🦔".repeat(300) }, signal);
    expect(told).toHaveLength(1);
    told.length = 0;
    const stopped = new AbortController();
    stopped.abort();
    await expect(turn.ask(day, stopped.signal)).rejects.toBeDefined();
    expect(told).toEqual([]);
  });
});
