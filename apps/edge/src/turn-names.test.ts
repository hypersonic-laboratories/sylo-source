// A turn's name over the wire (client protocol, rules 172 and 177), in workerd on a dev user's own Durable Object: a turn's note, each
// delta and each message carry one name, the next turn's another; a run's carry the run's id; a replay names a message as it was named
// live; and a connection of an older minor reads the very frames it read before. And the names kept for the replay, by themselves.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import {
  type DeltaFrame,
  DIAGNOSTICS_MINOR,
  type DiagnosticsFrame,
  type MessageFrame,
  type NoteFrame,
  REPLAY_LIMIT,
  type ServerFrame,
  TURN_NAMES_MINOR,
} from "@sylo/protocol/client/frames";
import { type HeldMessage, replyOf } from "@sylo/protocol/client/turns";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { keptByKeeper } from "./test-kept.ts";
import { type NameStorage, TurnNames } from "./turn-names.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns and runs call scripted models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const OLDER = TURN_NAMES_MINOR - 1;

function use(conversation: ScriptedModel, task?: ScriptedModel): void {
  model.streamFn = task === undefined ? conversation.streamFn : splitModel(conversation, task);
}

async function open(name: string, minor = TURN_NAMES_MINOR, afterSeq = 0): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(name);
  // A reply that may be taken back streams only to a connection that says so (`delta_replace`), which every device here does.
  return { device, sync: await device.open(afterSeq, minor, "test/1.0", ["delta_replace"]) };
}

/** A connection that takes a reply back, as the loop's replies need to be sent their live words (the others are sent the message once it is committed). */
async function openStreaming(name: string): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(name);
  return { device, sync: await device.open(0, CAPS_MINOR, "test/1.0", ["delta_replace"]) };
}

const isReply = (text: string) => (frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text === text;
const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const notesOf = (frames: readonly ServerFrame[]): NoteFrame[] => frames.filter((frame) => frame.type === "note");
const deltasOf = (frames: readonly ServerFrame[]): DeltaFrame[] => frames.filter((frame) => frame.type === "delta");
const repliesOf = (frames: readonly ServerFrame[]): Extract<MessageFrame, { from: "sylo" }>[] =>
  frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));

/** A fake of the object's key-value storage. */
function kept(): NameStorage & { readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return {
    values,
    get: (key) => values.get(key),
    put: (key, value) => void values.set(key, structuredClone(value)),
    delete: (key) => values.delete(key),
    list: ({ prefix }) => [...values].filter(([key]) => key.startsWith(prefix)),
  };
}

/** What the object keeps of the turns' names: each message's seq with its entry, oldest first. */
async function keptNames(name: string): Promise<[number, unknown][]> {
  return runInDurableObject(syloStub(env, name), (_instance, state) =>
    [...state.storage.kv.list({ prefix: "turnName:" })]
      .map(([key, value]): [number, unknown] => [Number(key.slice("turnName:".length)), value])
      .sort(([a], [b]) => a - b),
  );
}

describe("the names kept for a replay and a page", () => {
  it("answers the turn of each message asked for that is kept, and none for any other", () => {
    const names = new TurnNames(kept());
    expect(names.named([4, 5, 9]).size).toBe(0);
    names.keep(4, "turn-a");
    names.keep(5, "turn-a", "side-1");
    names.keep(9, "turn-b");
    expect([...names.named([4, 5, 6, 9])]).toEqual([
      [4, "turn-a"],
      [5, "turn-a"],
      [9, "turn-b"],
    ]);
    expect(names.named([6]).get(6)).toBeUndefined();
  });

  it("keeps a message's name once, the latest told, one entry each, and holds names and seqs alone", () => {
    const storage = kept();
    const names = new TurnNames(storage);
    names.keep(4, "turn-a");
    names.keep(4, "turn-a");
    names.keep(7, "turn-b", "side-1");
    expect([...storage.values]).toEqual([
      ["turnName:4", ["turn-a"]],
      ["turnName:7", ["turn-b", "side-1"]],
    ]);
  });

  it("keeps the opener of a run's message beside its turn, answers it for the seqs asked, and reads a name kept without one", () => {
    const storage = kept();
    const names = new TurnNames(storage);
    names.keep(4, "turn-a");
    names.keep(5, "turn-a", "side-1");
    names.keep(7, "turn-a", undefined, "ask-ack-1");
    names.keep(8, "turn-b", "side-1", "ask-ack-2");
    expect([...storage.values]).toEqual([
      ["turnName:4", ["turn-a"]],
      ["turnName:5", ["turn-a", "side-1"]],
      ["turnName:7", ["turn-a", null, "ask-ack-1"]],
      ["turnName:8", ["turn-b", "side-1", "ask-ack-2"]],
    ]);
    expect([...names.openers([4, 5, 6, 7, 8])]).toEqual([
      [7, "ask-ack-1"],
      [8, "ask-ack-2"],
    ]);
    expect([...names.named([4, 7, 8])]).toEqual([
      [4, "turn-a"],
      [7, "turn-a"],
      [8, "turn-b"],
    ]);
  });

  it("keeps every message's name, past the latest 200 a replay holds, at a write that does not grow with the history", () => {
    const storage = kept();
    const names = new TurnNames(storage);
    const puts = vi.spyOn(storage, "put");
    for (let seq = 1; seq <= 2 * REPLAY_LIMIT + 5; seq += 1) {
      names.keep(seq, `turn-${seq}`);
    }
    // one write for each commit, however long the history
    expect(puts).toHaveBeenCalledTimes(2 * REPLAY_LIMIT + 5);
    const named = names.named([1, 2, REPLAY_LIMIT, 2 * REPLAY_LIMIT + 5]);
    expect([...named]).toEqual([
      [1, "turn-1"],
      [2, "turn-2"],
      [REPLAY_LIMIT, `turn-${REPLAY_LIMIT}`],
      [2 * REPLAY_LIMIT + 5, `turn-${2 * REPLAY_LIMIT + 5}`],
    ]);
  });

  it("reads only the seqs it is asked for", () => {
    const storage = kept();
    const names = new TurnNames(storage);
    for (let seq = 1; seq <= 50; seq += 1) {
      names.keep(seq, `turn-${seq}`);
    }
    const reads = vi.spyOn(storage, "get");
    const list = vi.spyOn(storage, "list");
    expect([...names.named([7, 8])].length).toBe(2);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(list).not.toHaveBeenCalled();
  });

  it("lets a deleted message's name go, and no other's", () => {
    const names = new TurnNames(kept());
    names.keep(4, "turn-a");
    names.keep(5, "turn-a");
    names.dropped(4);
    names.dropped(99);
    expect([...names.named([4, 5])]).toEqual([[5, "turn-a"]]);
  });

  it("drops the names of an erased side thread's messages, and no other's", () => {
    const storage = kept();
    const names = new TurnNames(storage);
    names.keep(4, "turn-a");
    names.keep(5, "turn-a", "side-1");
    names.keep(6, "turn-b", "side-2");
    names.erased("side-1");
    expect([...names.named([4, 5, 6]).keys()]).toEqual([4, 6]);
    names.erased("side-9");
    expect([...names.named([4, 5, 6]).keys()]).toEqual([4, 6]);
  });

  it("moves the single value an old build kept into entries, once, and deletes it", () => {
    const storage = kept();
    storage.values.set("turnNames", [
      [4, "turn-a"],
      [5, "turn-b", "side-1"],
    ]);
    const names = new TurnNames(storage);
    expect([...names.named([4, 5])]).toEqual([
      [4, "turn-a"],
      [5, "turn-b"],
    ]);
    expect(storage.values.has("turnNames")).toBe(false);
    // the thread it names is still erased with it
    names.erased("side-1");
    expect([...names.named([4, 5]).keys()]).toEqual([4]);
  });

  it("reads what isn't a list of names as none, and writes over it", () => {
    for (const odd of ["text", 7, { 4: "turn-a" }, [[4]], [["4", "turn-a"]], [[4, 5]], [[4, "turn-a", 6]], [[4, "turn-a", "side", "more"]], [null]]) {
      const storage = kept();
      storage.values.set("turnNames", odd);
      const names = new TurnNames(storage);
      expect(names.named([4]).size).toBe(0);
      names.keep(8, "turn-b");
      expect([...names.named([4, 8])]).toEqual([[8, "turn-b"]]);
      expect(storage.values.has("turnNames")).toBe(false);
    }
  });
});

/** Words past what a response's words are held for before it is known to be an answer: they are content, so they stream and stay a message. */
const LONG = "Here is a long and detailed answer. ".repeat(12);

describe("a turn's name over the wire", () => {
  it("is on its note, on each delta and on each message, the same throughout, and the next turn's is another", { timeout: TEST_MS }, async () => {
    const { device } = await open("turn-names-live");
    const { device: older } = await open("turn-names-live", OLDER);
    use(scriptedModel([{ text: ["Noted."], commands: ['sylo note add --text "Dentist on Friday at 9"'] }, { text: ["Anything else?"] }]));
    device.send({ type: "send", clientMessageId: "one", text: "Remember this: Dentist on Friday at 9" });
    await device.until(isReply("Anything else?"), WAIT_MS);
    use(scriptedModel([{ text: ["Sure."] }]));
    device.send({ type: "send", clientMessageId: "two", text: "Thanks", thread: "side-1" });
    await device.until(isReply("Sure."), WAIT_MS);
    const frames = framesOf(device);
    const [note] = notesOf(frames);
    const first = note?.turn;
    expect(first).toEqual(expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/));
    expect(note).toMatchObject({ cause: "turn", text: "Dentist on Friday at 9" });
    const replies = repliesOf(frames);
    // ("Noted." beside the command is a step, not a message)
    expect(replies.map((reply) => reply.text)).toEqual(["Anything else?", "Sure."]);
    const second = replies[1]?.turn;
    expect(replies.map((reply) => reply.turn)).toEqual([first, second]);
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(first);
    // every delta names the turn of the message it grows, and no run
    const byMessage = new Map(replies.map((reply) => [reply.messageId, reply.turn]));
    const deltas = deltasOf(frames);
    expect(deltas.length).toBeGreaterThanOrEqual(2);
    for (const delta of deltas) {
      expect(delta.turn).toBe(byMessage.get(delta.messageId));
      expect("runId" in delta).toBe(false);
    }
    // the person's own messages name none
    expect(frames.some((frame) => frame.type === "message" && frame.from === "person" && "turn" in frame)).toBe(false);
    // a connection of the minor before reads the same frames, each without the name
    await older.until(isReply("Sure."), WAIT_MS);
    const read = framesOf(older);
    const named = [...notesOf(read), ...deltasOf(read), ...repliesOf(read)];
    expect(named.length).toBe(notesOf(frames).length + deltas.length + replies.length);
    expect(named.some((frame) => "turn" in frame || (frame.type === "delta" && "runId" in frame))).toBe(false);
    const bare = (frame: ServerFrame): unknown => {
      const { turn: _, ...rest } = frame as ServerFrame & { turn?: string };
      return rest;
    };
    expect(read.filter((frame) => frame.type === "message")).toEqual(frames.filter((frame) => frame.type === "message").map(bare));
  });

  it("names a replayed message as it was named live, for a device that wasn't there, and not for an older one", { timeout: TEST_MS }, async () => {
    const { device } = await open("turn-names-replay");
    use(scriptedModel([{ text: ["One."], commands: ['sylo note add --text "Dentist on Friday at 9"'] }, { text: ["Two."] }]));
    device.send({ type: "send", clientMessageId: "one", text: "Remember this: Dentist on Friday at 9" });
    await device.until(isReply("Two."), WAIT_MS);
    use(scriptedModel([{ text: ["Three."] }]));
    device.send({ type: "send", clientMessageId: "two", text: "Second" });
    await device.until(isReply("Three."), WAIT_MS);
    const live = repliesOf(framesOf(device));
    expect(new Set(live.map((reply) => reply.turn)).size).toBe(2);
    // a device that connects afterwards reads the replay, each message named as it was
    const { sync } = await open("turn-names-replay");
    expect(repliesOf(sync)).toEqual(live);
    expect(sync.filter((frame) => frame.type === "message" && frame.from === "person").every((frame) => !("turn" in frame))).toBe(true);
    // one that holds the first turn's messages is replayed the rest, named too
    const after = live[1]?.seq ?? 0;
    const later = await open("turn-names-replay", TURN_NAMES_MINOR, after);
    expect(repliesOf(later.sync)).toEqual(live.slice(2));
    // and an older connection's replay is the one it always got
    const older = await open("turn-names-replay", OLDER);
    expect(repliesOf(older.sync)).toEqual(live.map(({ turn: _, ...reply }) => reply));
    // what is kept for it is a seq and a name for each message a turn wrote, and nothing else
    const names = await keptNames("turn-names-replay");
    expect(names).toEqual(live.map((reply) => [reply.seq, [reply.turn]]));
  });

  it("names the messages of a page read on the way back for a device that says page_turns, and for none that does not; a deleted message's name goes", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open("turn-names-page");
    // two turns, each with its one reply: a turn's own message is its closing line, and the words beside a command are a step, not a message
    use(scriptedModel([{ text: ["On it."] }, { text: ["Done."] }]));
    device.send({ type: "send", clientMessageId: "one", text: "Remember this: Dentist on Friday at 9" });
    await device.until(isReply("On it."), WAIT_MS);
    device.send({ type: "send", clientMessageId: "two", text: "And the weather?" });
    await device.until(isReply("Done."), WAIT_MS);
    const [opener, answer] = repliesOf(framesOf(device));
    expect(opener?.turn).toEqual(expect.any(String));
    expect(answer?.turn).toEqual(expect.any(String));
    expect(answer?.turn).not.toBe(opener?.turn);
    const around = { type: "messages_around", requestId: "page-1", seq: opener?.seq ?? 0, before: 5, after: 5 } as const;
    const pageOf = (frames: readonly ServerFrame[]) => frames.find((frame) => frame.type === "messages_page");
    // a device that says page_turns reads the turn on each reply, the person's messages and the page's other members as before
    const speaking = await connect("turn-names-page");
    speaking.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["page_turns", "delta_replace"] });
    await speaking.drain();
    speaking.send(around);
    const named = pageOf(await speaking.drain());
    expect(named?.messages.map((message) => [message.from, message.from === "sylo" ? message.turn : undefined])).toEqual([
      ["person", undefined],
      ["sylo", opener?.turn],
      ["person", undefined],
      ["sylo", answer?.turn],
    ]);
    // one that does not read the same page with no member it would refuse
    const silent = await connect("turn-names-page");
    silent.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0" });
    await silent.drain();
    silent.send(around);
    const bare = pageOf(await silent.drain());
    expect(bare?.messages).toHaveLength(4);
    expect(JSON.stringify(bare)).not.toContain("turn");
    // deleting the answer drops its name: the page no longer has it, and a stored name for it is gone
    speaking.send({ type: "delete_message", seq: answer?.seq ?? 0 });
    await speaking.until((frame) => frame.type === "message_deleted", WAIT_MS);
    expect((await keptNames("turn-names-page")).map(([seq]) => seq)).toEqual([opener?.seq]);
  });

  it("names the turn on the delta a sync holds for a message being written", { timeout: TEST_MS }, async () => {
    const holding = Promise.withResolvers<void>();
    use(scriptedModel([{ text: [`${LONG}Half `, "way"], hold: holding.promise }]));
    const { device } = await openStreaming("turn-names-streaming");
    device.send({ type: "send", clientMessageId: "one", text: "Go on" });
    const written = await device.until((frame) => frame.type === "delta", WAIT_MS);
    const turn = written.frame.type === "delta" ? written.frame.turn : undefined;
    expect(turn).toEqual(expect.any(String));
    await vi.waitFor(() => expect(deltasOf(framesOf(device)).length).toBe(2), { timeout: WAIT_MS });
    const { sync } = await openStreaming("turn-names-streaming");
    // a device that opens mid-message holds the words as a live one holds them (a word still being written is held until it is whole)
    const live = deltasOf(framesOf(device))
      .map((delta) => delta.text)
      .join("");
    expect(live).toEqual(expect.stringContaining(LONG.trim()));
    expect(sync.find((frame) => frame.type === "delta")).toEqual({ type: "delta", messageId: expect.any(String), text: live, turn });
    const older = await open("turn-names-streaming", OLDER);
    // a reply that may yet be taken back is sent no words to a connection that cannot take it back (an older minor says no `delta_replace`), so no delta carries or lacks a name there
    expect(older.sync.some((frame) => frame.type === "delta")).toBe(false);
    holding.resolve();
    await device.until(isReply(`${LONG}Half way`), WAIT_MS);
  });

  it("names a run's deltas and messages by the run, and its note by the run, never by a turn", { timeout: TEST_MS }, async () => {
    const brief = "Direct flights from London to Lisbon on 14 November.";
    use(
      scriptedModel([{ commands: [`sylo task start --title "Finding flights" --brief "${brief}"`] }, { text: ["On it."] }]),
      // A task writes no message of its own but its question (the commands spec, rule 82), so it ends on one.
      scriptedModel([{ commands: ['sylo note add --text "Lisbon on the 14th"'] }, { commands: ['sylo task ask --question "Window or aisle?"'] }]),
    );
    const { device } = await open("turn-names-run");
    const { device: older } = await open("turn-names-run", OLDER);
    device.send({ type: "send", clientMessageId: "ask", text: "Find me flights to Lisbon on the 14th" });
    await device.until((frame) => frame.type === "run_update" && frame.state === "waiting", WAIT_MS);
    await device.until(isReply("On it."), WAIT_MS);
    const frames = framesOf(device);
    const started = frames.find((frame) => frame.type === "run_start");
    const runId = started?.type === "run_start" ? started.runId : "";
    const report = repliesOf(frames).find((reply) => reply.text === "Window or aisle?");
    expect(report).toMatchObject({ runId });
    expect(report !== undefined && "turn" in report).toBe(false);
    const reportDeltas = deltasOf(frames).filter((delta) => delta.messageId === report?.messageId);
    expect(reportDeltas.length).toBeGreaterThanOrEqual(1);
    for (const delta of reportDeltas) {
      expect(delta.runId).toBe(runId);
      expect("turn" in delta).toBe(false);
    }
    expect(notesOf(frames)).toMatchObject([{ cause: "run", runId }]);
    expect(notesOf(frames).some((note) => "turn" in note)).toBe(false);
    // the turn that started the run names itself, and its name is not the run's
    const answer = repliesOf(frames).find((reply) => reply.text === "On it.");
    expect(answer?.turn).toEqual(expect.any(String));
    expect(answer?.turn).not.toBe(runId);
    expect(answer !== undefined && "runId" in answer).toBe(false);
    // the replay names the turn's message and never the run's, whose own id it has always carried
    const { sync } = await open("turn-names-run");
    expect(repliesOf(sync).map((reply) => [reply.text, reply.turn, reply.runId])).toEqual(
      repliesOf(frames).map((reply) => [reply.text, reply.turn, reply.runId]),
    );
    // an older connection reads the run's delta without the run, as before, and its message with it, as before
    await older.until((frame) => frame.type === "run_update" && frame.state === "waiting", WAIT_MS);
    const read = framesOf(older);
    expect(deltasOf(read).some((delta) => "runId" in delta || "turn" in delta)).toBe(false);
    expect(repliesOf(read).find((reply) => reply.text === "Window or aisle?")).toEqual(report);
  });

  // What a client's placing rests on (rule 173), held here against the frames this edge really sends: a turn's names never come after
  // a later turn's, a change is told while its own turn is the latest named or before any later turn is, and the shared placing then
  // puts it with that turn's reply. The app's own tests play this on a stand-in Sylo; this is the same case on the edge itself.
  it("tells a turn's change before the next turn names itself, so the shared placing finds that turn's reply and never the next one's", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await open("turn-names-back-to-back");
    const holding = Promise.withResolvers<void>();
    use(
      scriptedModel([
        { text: ["Noted."], commands: ['sylo note add --text "Prefers the aisle seat"'] },
        // the turn ends only once the person has written again: the next turn starts straight after it
        { text: ["Anything else?"], hold: holding.promise },
        { text: ["Sunny."] },
      ]),
    );
    device.send({ type: "send", clientMessageId: "one", text: "Remember this: Prefers the aisle seat" });
    await device.until((frame) => frame.type === "note", WAIT_MS);
    device.send({ type: "send", clientMessageId: "two", text: "And the weather?" });
    await device.until((frame) => frame.type === "message" && frame.from === "person" && frame.text === "And the weather?", WAIT_MS);
    holding.resolve();
    await device.until(isReply("Sunny."), WAIT_MS);
    const frames = framesOf(device);
    const [note] = notesOf(frames);
    const replies = repliesOf(frames);
    expect(replies.map((reply) => reply.text)).toEqual(["Anything else?", "Sunny."]);
    const first = replies[0]?.turn ?? "";
    const second = replies[1]?.turn ?? "";
    expect(first).not.toBe("");
    expect(second).not.toBe("");
    expect(replies.map((reply) => reply.turn)).toEqual([first, second]);
    expect(note?.turn).toBe(first);
    expect(second).not.toBe(first);
    // the names as a device first hears them, frame by frame: the first turn's, then the second's, and never the first's again
    const names = frames.flatMap((frame) =>
      (frame.type === "note" || frame.type === "delta" || frame.type === "message") && "turn" in frame && frame.turn !== undefined ? [frame.turn] : [],
    );
    expect(names.lastIndexOf(first)).toBeLessThan(names.indexOf(second));
    expect(frames.indexOf(note as ServerFrame)).toBeLessThan(frames.findIndex((frame) => "turn" in frame && frame.turn === second));
    // the thread as a device holds it once all of it has landed, and the names in the order it heard them
    const held: HeldMessage[] = frames.flatMap((frame): HeldMessage[] => {
      if (frame.type !== "message") {
        return [];
      }
      if (frame.from === "person") {
        return [{ id: `seq-${frame.seq}`, from: "person", whole: true }];
      }
      return [{ id: frame.text, from: "sylo", whole: true, ...(frame.turn === undefined ? {} : { turn: frame.turn }) }];
    });
    expect(held.map((message) => message.id)).toEqual(["seq-1", "seq-2", "Anything else?", "Sunny."]);
    const heard = [...new Set(names)];
    const change = { turn: first };
    expect(replyOf(change, held, heard, true)).toEqual({ place: "under", id: "Anything else?", whole: true });
    // and while the second turn is still writing, with your Sylo never having rested as far as a device can tell
    const writing: HeldMessage[] = [...held.slice(0, -1), { id: "Sunny.", from: "sylo", whole: false, turn: second }];
    expect(replyOf(change, writing, heard, false)).toEqual({ place: "under", id: "Anything else?", whole: true });
    // before the second turn was heard of, the change waits for its own turn: it is never given to whatever else is on its way
    expect(replyOf(change, held.slice(0, 3), heard.slice(0, 1), false)).toEqual({ place: "waiting" });
  });

  it("names what a turn's command step does by that turn, and sends no unnamed message for a command typed as text", {
    timeout: TEST_MS,
  }, async () => {
    const { device } = await openStreaming("turn-names-nudged");
    const command = 'sylo note add --text "Prefers the aisle seat"';
    // a reply that carries no promise is never sent back: the model calls the command, and then answers
    const nudged = scriptedModel([{ commands: [command] }, { text: ["Noted."] }]);
    use(nudged);
    device.send({ type: "send", clientMessageId: "one", text: "Remember this: Prefers the aisle seat" });
    await device.until(isReply("Noted."), WAIT_MS);
    expect(nudged.calls.length).toBe(2);
    const first = framesOf(device);
    const [note] = notesOf(first);
    expect(note).toMatchObject({ cause: "turn", text: "Prefers the aisle seat" });
    const turn = note?.turn;
    expect(turn).toEqual(expect.any(String));
    // the change the command made and the reply after it name the one turn
    const written = [...deltasOf(first), ...repliesOf(first)];
    expect(repliesOf(first).map((reply) => reply.text)).toEqual(["Noted."]);
    expect(written.map((frame) => frame.turn)).toEqual(written.map(() => turn));
    // a reply that is only a command typed as text reaches nobody: the turn's one message is its closing line, named for that turn
    // (a command the transcript shows this run did is a report of it, not a lost call: the typed one is a command it did not run)
    use(scriptedModel([{ text: ['sylo note add --text "Prefers the window seat"'] }]));
    device.send({ type: "send", clientMessageId: "two", text: "And the window?" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.seq > (repliesOf(first).at(-1)?.seq ?? 0), WAIT_MS);
    await device.drain();
    const later = framesOf(device).slice(first.length);
    const typed = [...deltasOf(later), ...repliesOf(later)];
    expect(typed.length).toBeGreaterThanOrEqual(2);
    // a reply that streams as written and may be taken back is taken back before it is committed: no device is left holding the command, and no message carries it
    expect(repliesOf(later).some((reply) => reply.text.includes("sylo note add"))).toBe(false);
    for (const shown of deltasOf(later).filter((delta) => delta.text.includes("sylo note add"))) {
      expect(deltasOf(later).some((delta) => delta.messageId === shown.messageId && delta.replace === true)).toBe(true);
    }
    const second = typed[0]?.turn;
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(turn);
    expect(typed.map((frame) => frame.turn)).toEqual(typed.map(() => second));
    expect(notesOf(later)).toEqual([]);
    // and a replay names each message as it was named live
    const { sync } = await open("turn-names-nudged");
    expect(repliesOf(sync).map((reply) => reply.turn)).toEqual([turn, second]);
  });

  it("drops what it kept of an erased side thread's turns", { timeout: TEST_MS }, async () => {
    const { device } = await open("turn-names-erase");
    use(scriptedModel([{ text: ["In the main thread."] }]));
    device.send({ type: "send", clientMessageId: "one", text: "First" });
    await device.until(isReply("In the main thread."), WAIT_MS);
    use(scriptedModel([{ text: ["In the side thread."] }]));
    device.send({ type: "send", clientMessageId: "two", text: "Second", thread: "side-1" });
    await device.until(isReply("In the side thread."), WAIT_MS);
    const main = repliesOf(framesOf(device)).find((reply) => reply.thread === undefined);
    const side = repliesOf(framesOf(device)).find((reply) => reply.thread === "side-1");
    expect(await keptNames("turn-names-erase")).toEqual([
      [main?.seq, [main?.turn]],
      [side?.seq, [side?.turn, "side-1"]],
    ]);
    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased", WAIT_MS);
    expect(await keptNames("turn-names-erase")).toEqual([[main?.seq, [main?.turn]]]);
  });
});

describe("a turn's changes to notes", () => {
  /** A desk over a plaintext store in `name`'s storage, with everything it sends collected. */
  function withDesk<T>(name: string, run: (desk: NotesDesk, sent: ServerFrame[]) => Promise<T>): Promise<T> {
    return runInDurableObject(syloStub(env, name), async (_instance, state) => {
      const sent: ServerFrame[] = [];
      const host: NotesHost = {
        storage: state.storage,
        notes: new PlainStore(state.storage, "local").notes,
        keeping: async () => ({ state: "default" }),
        now: () => Date.now(),
        ready: () => true,
        broadcast: (frame) => sent.push(frame),
        sendTo: (_socket, frame) => sent.push(frame),
        rekey: () => undefined,
        serialize: (task) => task(),
        changed: () => undefined,
        failed: () => undefined,
      };
      return run(keptByKeeper(new NotesDesk(host)), sent);
    });
  }

  it("each name the turn: a note kept, corrected, removed and put back", async () => {
    await withDesk("turn-names-changes", async (desk, sent) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const turn = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn: "turn-a", thread: () => "side-1", seq: () => 4 });
      await turn.add("The spare key is with Ana", at, { outside: false });
      await turn.edit(1, 1, { text: "The spare key is with Ben" }, at + 1, "sylo");
      await turn.remove({ ids: [1] }, at + 2);
      await turn.restore(1, { text: "The spare key is with Ben" }, at + 3);
      await turn.removeSeen([{ id: 1, version: 4 }], at + 4);
      const told = notesOf(sent);
      expect(told.map((note) => [note.version, note.gone !== undefined, note.turn, note.thread])).toEqual([
        [1, false, "turn-a", "side-1"],
        [2, false, "turn-a", "side-1"],
        [3, true, "turn-a", "side-1"],
        [4, false, "turn-a", "side-1"],
        [5, true, "turn-a", "side-1"],
      ]);
      // a removal holds its id, its version, when, what made it and the words before: the turn's name adds no word to it
      expect(told[2]).toEqual({
        type: "note",
        note: 1,
        version: 3,
        gone: at + 2,
        cause: "turn",
        thread: "side-1",
        turn: "turn-a",
        was: { text: "The spare key is with Ben" },
      });
    });
  });

  it("name no turn when a run made them, whatever the work was handed, nor when a device did", async () => {
    await withDesk("turn-names-not-a-turn", async (desk, sent) => {
      const at = Date.UTC(2026, 9, 6, 12, 0, 0);
      const run = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-1", turn: "turn-a", thread: () => undefined });
      await run.add("Lisbon on the 14th", at, { outside: false });
      const unnamed = desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", thread: () => undefined });
      await unnamed.add("Porto on the 15th", at, { outside: false });
      expect(notesOf(sent)).toEqual([
        {
          type: "note",
          note: 1,
          version: 1,
          at,
          by: "sylo",
          text: "Lisbon on the 14th",
          cause: "run",
          runId: "run-1",
          confidence: 70,
          importance: 50,
          sources: [{ source: expect.any(String) }],
        },
        {
          type: "note",
          note: 2,
          version: 1,
          at,
          by: "sylo",
          text: "Porto on the 15th",
          cause: "turn",
          confidence: 70,
          importance: 50,
          sources: [{ source: expect.any(String) }],
        },
      ]);
    });
  });
});

// The minor before this one brought your Sylo's record (rules 166 to 171), which keeps every event this object logs and shows it to the
// person's devices. Nothing this change adds may put a turn's name, the store's marker or a word of a note there: an entry is content-free.
describe("beside your Sylo's record", () => {
  const Note = "Dentist on Friday at 9";
  const off = { remember: false, say: true, leaveOut: [] };

  /** A page of the record, as the device that asked reads it. */
  async function record(device: Device, requestId: string): Promise<DiagnosticsFrame> {
    device.send({ type: "diagnostics_list", requestId });
    const answer = (await device.drain()).find((frame): frame is DiagnosticsFrame => frame.type === "diagnostics" && frame.requestId === requestId);
    if (answer === undefined) {
      throw new Error("no diagnostics");
    }
    return answer;
  }

  it("records a turn's change and a change of the setting as names, codes and counts: no turn's name, no marker, no word of a note", {
    timeout: TEST_MS,
  }, async () => {
    const name = "turn-names-record";
    const { device, sync } = await open(name);
    const setting = sync.find((frame) => frame.type === "keeping");
    const store = setting?.type === "keeping" ? (setting.store ?? "") : "";
    expect(store).not.toBe("");
    use(scriptedModel([{ commands: [`sylo note add --text "${Note}"`] }, { text: ["Noted."] }]));
    device.send({ type: "send", clientMessageId: "one", text: "Remember this: Dentist on Friday at 9" });
    await device.until(isReply("Noted."), WAIT_MS);
    const turn = notesOf(framesOf(device))[0]?.turn ?? "";
    expect(turn).not.toBe("");
    // the setting, set under the marker and then under another: done, and refused as stale
    device.send({ type: "keeping_set", opId: "op-1", keeping: off, version: 0, store });
    device.send({ type: "keeping_set", opId: "op-2", keeping: off, version: 1, store: "another-store" });
    const answers = (await device.drain()).flatMap((frame) => (frame.type === "keeping_result" ? [[frame.opId, frame.outcome, frame.code]] : []));
    expect(answers).toEqual([
      ["op-1", "done", undefined],
      ["op-2", "refused", "stale"],
    ]);
    const answer = await record(device, "diag-1");
    expect(answer.more).toBe(false);
    // what this change's doings left in the record, newest first: the setting's two answers, and the command that kept the note
    const fieldsOf = (event: string): unknown[] => answer.entries.filter((entry) => entry.event === event).map((entry) => entry.fields);
    expect(fieldsOf("keeping.set")).toEqual([{ outcome: "refused", code: "stale" }, { outcome: "done" }]);
    expect(fieldsOf("command.ran")).toEqual([{ name: "note add", outcome: "ran", duration_ms: expect.any(Number) }]);
    expect(fieldsOf("turn.end")).toEqual([expect.objectContaining({ outcome: "done", commands_ran: 1, messages: 1 })]);
    // and nothing of the turn's name, of the marker or of the note's words is in any entry, as sent or as kept
    const raw = await runInDurableObject(syloStub(env, name), (_instance, state) =>
      JSON.stringify(state.storage.sql.exec("SELECT event, fields FROM diagnostics").toArray()),
    );
    for (const text of [JSON.stringify(answer), raw]) {
      expect(text).not.toContain(turn);
      expect(text).not.toContain(store);
      expect(text).not.toContain("Dentist");
      expect(text).not.toContain("another-store");
    }
    // the one place this object keeps a turn's name beside the transcript is the names for a replay
    expect(JSON.stringify(await keptNames(name))).toContain(turn);
  });

  it("answers a device of the minor before with its record and its highest minor, and with none of this minor's members", { timeout: TEST_MS }, async () => {
    expect(OLDER).toBeGreaterThanOrEqual(DIAGNOSTICS_MINOR);
    const name = "turn-names-older-device";
    const { device: older, sync } = await open(name, OLDER);
    expect(sync[0]).toEqual({ type: "welcome", minor: OLDER, latestSeq: 0, serverMinor: SERVER_MINOR });
    const setting = sync.find((frame) => frame.type === "keeping");
    expect(setting).toEqual({ type: "keeping", version: 0, remember: true, say: true, leaveOut: [] });
    use(scriptedModel([{ commands: [`sylo note add --text "${Note}"`] }, { text: ["Noted."] }]));
    older.send({ type: "send", clientMessageId: "one", text: "Remember this: Dentist on Friday at 9" });
    await older.until(isReply("Noted."), WAIT_MS);
    const frames = framesOf(older);
    const named = [...notesOf(frames), ...deltasOf(frames), ...repliesOf(frames)];
    expect(named.length).toBeGreaterThanOrEqual(3);
    expect(named.some((frame) => "turn" in frame || (frame.type === "delta" && "runId" in frame))).toBe(false);
    // its record is answered as the minor before answers it, and says how far this Sylo goes
    const answer = await record(older, "diag-1");
    expect(answer.serverMinor).toBe(SERVER_MINOR);
    expect(answer.entries.map((entry) => entry.event)).toContain("turn.end");
    // and it sets the setting by its version alone: a marker is a member its minor doesn't define
    older.send({ type: "keeping_set", opId: "op-1", keeping: off, version: 0, store: "store-a" });
    expect((await older.drain()).map((frame) => (frame.type === "error" ? frame.code : frame.type))).toEqual(["invalid_frame"]);
    older.send({ type: "keeping_set", opId: "op-2", keeping: off, version: 0 });
    const told = await older.drain();
    expect(told.find((frame) => frame.type === "keeping")).toEqual({ type: "keeping", version: 1, ...off, at: expect.any(Number) });
    expect(told.find((frame) => frame.type === "keeping_result")).toEqual({ type: "keeping_result", opId: "op-2", outcome: "done" });
  });
});
