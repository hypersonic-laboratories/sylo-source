// The shared client session against a dev user's Sylo, in workerd (client protocol, rules 137 to 153): what a device holds of the person's
// notes after pages, changes from other devices and from your Sylo's own turn, and a change it never read, is what your Sylo keeps. The
// frames by themselves are in notes.test.ts, the session by itself in the protocol package's session.test.ts.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel } from "@sylo/loop/testing";
import { decodeServerFrame } from "@sylo/protocol/client/codec";
import type { NoteFrame, NotesFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// A message's batch closes as it lands, not after the inbox's quiet of wall-clock time: nothing here batches, and the wait was most of a turn's time.
vi.mock("@sylo/loop/inbox", async (original) => {
  const inbox = await original<typeof import("@sylo/loop/inbox")>();
  return { ...inbox, DEFAULT_INBOX: { ...inbox.DEFAULT_INBOX, quietMs: 0 } };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;
// A ping the runtime doesn't answer by itself: it goes through the object's queue, so its pong comes after everything sent before it.
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
const PING = /"type":\s*"ping"/;
const PONG = /"type":\s*"pong"/;

function use(scripted: ScriptedModel): void {
  model.streamFn = scripted.streamFn;
}

/** A device that speaks through the shared session, as the app and the terminal client do. */
class Client {
  readonly device: Device;
  readonly session: ChatSession;
  readonly events: ChatEvent[] = [];
  /** Every frame the session was given, in order. */
  readonly read: ServerFrame[] = [];
  #taken = 0;
  #sent = 0;
  #pings = 0;

  constructor(device: Device) {
    this.device = device;
    let next = 0;
    this.session = new ChatSession({
      afterSeq: 0,
      client: "test/1.0",
      newId: () => {
        next += 1;
        return `id-${next}`;
      },
    });
    this.apply(this.session.connected());
  }

  apply(step: Step): void {
    for (const wire of step.frames) {
      this.#send(wire);
    }
    this.events.push(...step.events);
  }

  #send(wire: string): void {
    this.device.sendText(wire);
    this.#sent += 1;
    this.#pings += PING.test(wire) ? 1 : 0;
  }

  /** Waits until your Sylo has answered every ping sent so far: a ping goes through its queue, so all it sent before is here by then. */
  async #answered(): Promise<void> {
    this.device.sendText(QUEUED_PING);
    this.#pings += 1;
    await vi.waitFor(
      () => {
        const pongs = this.device.texts.filter((text) => PONG.test(text)).length;
        if (pongs < this.#pings) {
          throw new Error(`${pongs} of ${this.#pings} pings answered`);
        }
      },
      { timeout: WAIT_MS },
    );
  }

  /**
   * Gives the session everything your Sylo sent, in order, and sends what it answers, until it answers nothing more. `lost` frames never
   * reach the session, as if their telling had failed.
   */
  async settle(lost: (frame: ServerFrame) => boolean = () => false): Promise<void> {
    for (;;) {
      const sent = this.#sent;
      await this.#answered();
      for (; this.#taken < this.device.texts.length; this.#taken++) {
        const text = this.device.texts[this.#taken] ?? "";
        const decoded = decodeServerFrame(text);
        if (!decoded.ok || lost(decoded.frame)) {
          continue;
        }
        this.read.push(decoded.frame);
        this.apply(this.session.received(text));
      }
      if (this.#sent === sent) {
        return;
      }
    }
  }

  /** Pages in every older note. */
  async listAll(): Promise<void> {
    this.apply(this.session.listNotes());
    await this.settle();
    while (this.session.notes.more) {
      this.apply(this.session.moreNotes());
      await this.settle();
    }
  }

  get held(): { readonly note: number; readonly version: number; readonly text: string }[] {
    return this.session.notes.notes.map(({ note, version, text }) => ({ note, version, text }));
  }
}

async function client(name: string): Promise<Client> {
  const made = new Client(await connect(name));
  await made.settle();
  return made;
}

/** Every note your Sylo keeps, newest first, read from its store. */
function kept(name: string): Promise<{ readonly note: number; readonly version: number; readonly text: string }[]> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) =>
    (await new PlainStore(state.storage, "local").notes.list({ limit: 5000 })).map(({ id, version, text }) => ({ note: id, version, text })),
  );
}

/** Keeps `count` notes in the store without a frame, as the notes a person already had. */
function seed(name: string, count: number): Promise<void> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const notes = new PlainStore(state.storage, "local").notes;
    for (let index = 1; index <= count; index++) {
      await notes.add(`note ${index}`, Date.now(), { outside: false });
    }
  });
}

function changes(frames: readonly ServerFrame[]): NoteFrame[] {
  return frames.filter((frame): frame is NoteFrame => frame.type === "note" && frame.cause !== undefined);
}

function tellings(frames: readonly ServerFrame[]): NotesFrame[] {
  return frames.filter((frame): frame is NotesFrame => frame.type === "notes" && frame.after !== undefined);
}

function results(made: Client): { readonly opId: string; readonly outcome: string; readonly code?: string }[] {
  return made.events.flatMap((event) =>
    event.kind === "note_result" ? [{ opId: event.opId, outcome: event.outcome, ...(event.code === undefined ? {} : { code: event.code }) }] : [],
  );
}

describe("the shared session and your Sylo's notes", () => {
  it("pages in every note once, none skipped or repeated, while notes are added, corrected, removed and put back between its pages", async () => {
    const name = "notes-session-pages";
    await seed(name, 120);
    const reader = await client(name);
    const other = await client(name);
    reader.apply(reader.session.listNotes());
    await reader.settle();
    const { store } = reader.session.notes;
    expect(reader.held.map((each) => each.note)).toEqual(Array.from({ length: 50 }, (_, index) => 120 - index));
    expect(store).toBeDefined();
    const marker = store ?? "";
    // Between the pages another device changes notes on both sides of what the reader holds, the lowest it holds among them.
    other.apply(other.session.removeNotes("op-1", marker, { notes: [71, 70, 40].map((note) => ({ note, version: 1 })) }));
    other.apply(other.session.addNote("op-2", "kept while the reader paged"));
    other.apply(other.session.editNote("op-3", marker, 69, 1, { text: "corrected below the page" }));
    other.apply(other.session.editNote("op-4", marker, 100, 1, { text: "corrected within the page" }));
    other.apply(other.session.restoreNote("op-5", marker, 40, { text: "put back below the page" }));
    await other.settle();
    expect(results(other)).toEqual(["op-1", "op-2", "op-3", "op-4", "op-5"].map((opId) => ({ opId, outcome: "done" })));
    await reader.settle();
    // The note it would have asked below is gone: it asks below the lowest it holds now, and the page it gets starts right under it.
    while (reader.session.notes.more) {
      reader.apply(reader.session.moreNotes());
      await reader.settle();
      // More changes while it pages: one in the page on its way, one far below, one new.
      if (reader.held.length < 110) {
        other.apply(other.session.removeNotes(`op-r${reader.held.length}`, marker, { notes: [{ note: 5, version: 1 }] }));
        other.apply(other.session.addNote(`op-a${reader.held.length}`, `kept at ${reader.held.length}`));
        await other.settle();
        await reader.settle();
      }
    }
    const truth = await kept(name);
    expect(reader.held).toEqual(truth);
    expect(new Set(reader.held.map((each) => each.note)).size).toBe(reader.held.length);
    expect(reader.session.notes).toMatchObject({ status: "ready", count: truth.length, more: false });
    // The device that made the changes lists afterwards and holds the same.
    await other.listAll();
    expect(other.held).toEqual(truth);
  });

  it("lists again when a change's frames never reached it, and holds what your Sylo keeps afterwards", async () => {
    const name = "notes-session-missed";
    await seed(name, 3);
    const reader = await client(name);
    const other = await client(name);
    await reader.listAll();
    const marker = reader.session.notes.store ?? "";
    other.apply(other.session.editNote("op-1", marker, 2, 1, { text: "corrected, and never told to the reader" }));
    other.apply(other.session.removeNotes("op-2", marker, { notes: [{ note: 1, version: 1 }] }));
    await other.settle();
    // Neither change's `note` nor its `notes` reaches the reader: it goes on holding what it listed, and can't know.
    const asked = (): number => reader.read.filter((frame) => frame.type === "notes_page").length;
    await reader.settle((frame) => frame.type === "note" || frame.type === "notes");
    expect(reader.held).toEqual([3, 2, 1].map((note) => ({ note, version: 1, text: `note ${note}` })));
    expect(asked()).toBe(1);
    // The next change it does read doesn't follow the one it holds: it lists again, once, and is current.
    other.apply(other.session.addNote("op-3", "the change it reads"));
    await other.settle();
    await reader.settle();
    expect(asked()).toBe(2);
    expect(reader.held).toEqual(await kept(name));
    expect(reader.held).toEqual([
      { note: 4, version: 1, text: "the change it reads" },
      { note: 3, version: 1, text: "note 3" },
      { note: 2, version: 2, text: "corrected, and never told to the reader" },
    ]);
    expect(reader.session.notes.status).toBe("ready");
    // And a change after that follows: no third list.
    other.apply(other.session.addNote("op-4", "one more"));
    await other.settle();
    await reader.settle();
    expect(asked()).toBe(2);
    expect(reader.held).toEqual(await kept(name));
  });

  it("gives one of two devices that correct the same copy the change, and the other the note as it is beside a refusal", async () => {
    const name = "notes-session-both";
    await seed(name, 1);
    const first = await client(name);
    const second = await client(name);
    await first.listAll();
    await second.listAll();
    const marker = first.session.notes.store ?? "";
    // Both corrected version 1, and both ops are on their way before either is answered.
    first.apply(first.session.editNote("op-first", marker, 1, 1, { text: "the first device's words" }));
    second.apply(second.session.editNote("op-second", marker, 1, 1, { text: "the second device's words" }));
    await first.settle();
    await second.settle();
    const won = (await kept(name))[0];
    expect(won?.version).toBe(2);
    expect([first, second].map((each) => results(each).map((result) => result.outcome))).toEqual(
      won?.text === "the first device's words" ? [["done"], ["refused"]] : [["refused"], ["done"]],
    );
    const loser = won?.text === "the first device's words" ? second : first;
    expect(results(loser)).toEqual([{ opId: expect.any(String), outcome: "refused", code: "changed" }]);
    // The one refused read the change as every device did, then the note as it is, to it alone and with no cause, then its answer.
    const tail = loser.read
      .filter((frame) => frame.type === "note" || frame.type === "note_result")
      .map((frame) => (frame.type === "note" ? frame.cause : "result"));
    expect(tail).toEqual(["device", undefined, "result"]);
    expect(first.held).toEqual([won]);
    expect(second.held).toEqual([won]);
    // Its draft is its own to send again, from the version it was shown.
    loser.apply(loser.session.editNote("op-again", marker, 1, 2, { text: "both, merged" }));
    await loser.settle();
    await first.settle();
    await second.settle();
    expect(first.held).toEqual([{ note: 1, version: 3, text: "both, merged" }]);
    expect(second.held).toEqual(first.held);
  });

  // The turn's facts go through the one writer, whose repeat check reads them against the live notes: "turn 1" is no repeat of the device's
  // "note 1, corrected by a device mid-turn", so the turn keeps six notes.
  it("tells both devices the changes of a turn and of a device in one order, each following the one before, however they fall among each other", async () => {
    const name = "notes-session-turn";
    await seed(name, 2);
    const first = await client(name);
    const second = await client(name);
    await first.listAll();
    await second.listAll();
    const marker = first.session.notes.store ?? "";
    // The turn keeps six notes over three steps, each step held until the test lets it go, so a device's ops fall before, between and
    // among them.
    const [one, two, three] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const scripted = scriptedModel([
      { commands: ['sylo note add --text "turn 1"', 'sylo note add --text "turn 2"'], hold: one.promise },
      { commands: ['sylo note add --text "turn 3"', 'sylo note add --text "turn 4"'], hold: two.promise },
      { commands: ['sylo note add --text "turn 5"', 'sylo note add --text "turn 6"'], hold: three.promise },
      { text: ["Kept."] },
    ]);
    use(scripted);
    first.apply(first.session.send("Remember these: turn 1, turn 2, turn 3, turn 4, turn 5, turn 6"));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: WAIT_MS });
    // Before the turn's first command: a device keeps two notes and corrects one.
    second.apply(second.session.addNote("op-add-1", "device 1"));
    second.apply(second.session.addNote("op-add-2", "device 2"));
    second.apply(second.session.editNote("op-edit", marker, 1, 1, { text: "note 1, corrected by a device mid-turn" }));
    await second.settle();
    one.resolve();
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: WAIT_MS });
    // Between two of the turn's steps: a removal and another note.
    second.apply(second.session.removeNotes("op-remove", marker, { notes: [{ note: 2, version: 1 }] }));
    second.apply(second.session.addNote("op-add-3", "device 3"));
    await second.settle();
    two.resolve();
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(3), { timeout: WAIT_MS });
    // At the same moment as the turn's last commands: neither waits for the other to be let go, and your Sylo's queue decides.
    three.resolve();
    for (let index = 4; index <= 9; index++) {
      second.apply(second.session.addNote(`op-add-${index}`, `device ${index}`));
    }
    await first.device.until((frame) => frame.type === "message" && frame.from === "sylo", WAIT_MS);
    await second.settle();
    await first.settle();
    await second.settle();
    expect(results(second).map((result) => result.outcome)).toEqual(Array(11).fill("done"));
    const told = [first, second].map((each) => changes(each.read).map((frame) => `${frame.cause}:${frame.note}@${frame.version}`));
    expect(told[0]).toEqual(told[1]);
    expect(told[0]?.filter((each) => each.startsWith("turn:"))).toHaveLength(6);
    expect(told[0]?.filter((each) => each.startsWith("device:"))).toHaveLength(11);
    // The order they were made in, where the test fixed it: the device's, the turn's first step, the device's again, the turn's second.
    expect(told[0]?.slice(0, 10)).toEqual([
      "device:3@1",
      "device:4@1",
      "device:1@2",
      "turn:5@1",
      "turn:6@1",
      "device:2@2",
      "device:7@1",
      "turn:8@1",
      "turn:9@1",
      "turn:10@1",
    ]);
    // Every change's `notes` names the one before it, on both connections, so neither device was ever told to list again.
    for (const each of [first, second]) {
      const chain = tellings(each.read);
      expect(chain).toHaveLength(17);
      expect(chain.slice(1).map((frame) => frame.after)).toEqual(chain.slice(0, -1).map((frame) => frame.changed));
      expect(each.read.filter((frame) => frame.type === "notes_page")).toHaveLength(1);
      // Each `note` is followed at once by the `notes` of its change: no other change's frame comes between them.
      const order = each.read.filter((frame) => (frame.type === "note" && frame.cause !== undefined) || (frame.type === "notes" && frame.after !== undefined));
      expect(order.map((frame) => frame.type)).toEqual(Array.from({ length: 34 }, (_, index) => (index % 2 === 0 ? "note" : "notes")));
    }
    // A turn's note names the message it answered and no run; a device's names neither.
    const byTurn = changes(first.read).filter((frame) => frame.cause === "turn");
    // the turn's first fact took the place of a note the device had changed, which is told as that note's next version with no message of its own
    expect(new Set(byTurn.filter((frame) => frame.note !== 1).map((frame) => frame.seq))).toEqual(new Set([1]));
    expect(changes(first.read).filter((frame) => frame.cause === "device" && (frame.seq !== undefined || frame.was !== undefined))).toEqual([]);
    const truth = await kept(name);
    expect(truth).toHaveLength(16);
    expect(first.held).toEqual(truth);
    expect(second.held).toEqual(truth);
  });
});
