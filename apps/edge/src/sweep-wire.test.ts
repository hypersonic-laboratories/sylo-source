// The memory sweep on the object, in workerd, with fake models: the starts the object itself gives it (a client connecting with messages
// waiting, the last client leaving), the note it tells with the cause `sweep` and nothing else, a connection of an older minor told `run`, and a
// turn that starts while a sweep goes, which cuts the sweep's call off and leaves what it read for the next.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { CLAIMED_INSTRUCTION } from "@sylo/loop/claimed";
import { OWN_STATE_INSTRUCTION } from "@sylo/loop/note-own-state";
import { scriptedModel } from "@sylo/loop/testing";
import { type NoteFrame, SOURCE_IMPORT_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { OutsideReplies } from "./outside-met.ts";
import { PlainStore } from "./plain-store.ts";
import { type Sylo, syloStub } from "./sylo.ts";
import { connect, drainTasks } from "./test-device.ts";

const wire = vi.hoisted(() => ({ turn: undefined as StreamFn | undefined, label: undefined as LabelModel | undefined, purposes: [] as string[] }));
// The turns and the sweep call pretend models; the purpose each asked for is kept.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => wire.turn,
  labelModel: (_env: unknown, _log: unknown, purpose?: string) => {
    wire.purposes.push(purpose ?? "turn");
    return purpose === "background" ? wire.label : undefined;
  },
}));

afterEach(() => {
  wire.turn = undefined;
  wire.label = undefined;
  wire.purposes = [];
});

const BEER = "Honestly my favourite beer is Guinness, always has been.";
/** The fact as a writer gives it: the person is the token, never "you" (`isUnvoiced`); the store reads it back with no name held as "the person". */
const FACT = "{user}'s favourite beer is Guinness.";
/** The fact as the person says it, in the second person: no token to read, so the turn's note is their own words. */
const IN_VOICE = "Your favourite beer is Guinness.";
const AS_KEPT = expect.stringMatching(/^the person's favourite beer is Guinness\.$/iu);

/** A model that says the beer fact for the message with it, whichever seq it has. */
function beerModel(fact = FACT): { readonly model: LabelModel; readonly calls: number[] } {
  const calls: number[] = [];
  return {
    calls,
    model: async ({ system, user }): Promise<LabelAnswer> => {
      // The check of whether a note is about Sylo's own working state, made when a turn adds one, is no sweep.
      if (system === OWN_STATE_INSTRUCTION) {
        return { text: JSON.stringify({ notes: [{ n: 1, own: false }] }), costUsd: 0 };
      }
      // The check of whether a reply tells of a change the turn's commands do not show is asked of every reply; it is no sweep.
      if (system === CLAIMED_INSTRUCTION) {
        return { text: JSON.stringify({ unbacked: false }), costUsd: 0 };
      }
      const messages = JSON.parse(user.match(/<messages>\n(.*?)\n<\/messages>/su)?.[1] ?? "[]") as { seq: number; person_said: string }[];
      calls.push(messages.length);
      const beer = messages.find((message) => message.person_said.includes("Guinness"));
      const ops =
        beer === undefined
          ? [{ op: "none" }]
          : [
              {
                op: "add",
                seq: beer.seq,
                text: fact,
                about: [],
                sensitive: false,
                importance: 0.5,
                confidence: 0.9,
                quote: "my favourite beer is Guinness",
              },
            ];
      return { text: JSON.stringify({ ops }), costUsd: 0.0001 };
    },
  };
}

function stored<T>(userId: string, read: (store: PlainStore) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, userId), (_instance, state) => read(new PlainStore(state.storage, "local")));
}

describe("the sweep on the object", () => {
  it("starts when a client connects with messages waiting, and tells every connection the fact with the cause sweep and nothing else", async () => {
    const { model, calls } = beerModel();
    wire.label = model;
    // The message is answered first: a turn waiting to run keeps work due, and a sweep gives way to it.
    wire.turn = scriptedModel([{ text: ["Noted."] }]).streamFn;
    const first = await connect("sweep-connect");
    await first.open(0, SOURCE_IMPORT_MINOR);
    first.send({ type: "send", clientMessageId: "m-1", text: BEER });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo");
    // A second device joins: the backlog is swept once it has its sync.
    const second = await connect("sweep-connect");
    await second.open(0, SOURCE_IMPORT_MINOR);
    const told = await second.until((frame) => frame.type === "note");
    expect(told.frame).toMatchObject({
      type: "note",
      cause: "sweep",
      text: AS_KEPT,
      by: "sylo",
      sources: [{ quote: "my favourite beer is Guinness" }],
    });
    expect(told.frame).not.toHaveProperty("turn");
    expect(told.frame).not.toHaveProperty("runId");
    await first.until((frame) => frame.type === "note");
    // a later pass finds nothing waiting and reads no message
    expect(calls.filter((count) => count > 0)).toEqual([1]);
    expect(wire.purposes).toContain("background");
    // Nothing of it is in the chat: no message and no card but the person's own and the turn's one answer.
    for (const client of [first, second]) {
      const frames = client.arrivals.map((each) => each.frame);
      const said = frames.filter((frame) => frame.type === "message" && frame.from === "sylo").map((frame) => (frame.type === "message" ? frame.text : ""));
      expect(said.every((text) => text === "Noted.")).toBe(true);
      expect(frames.some((frame) => frame.type === "card")).toBe(false);
    }
    expect(await stored("sweep-connect", (store) => store.transcript.latestSeq())).toBe(2);
  });

  it("starts when the last client leaves, and not while another is still there", async () => {
    const { model, calls } = beerModel();
    wire.label = model;
    wire.turn = scriptedModel([{ text: ["Noted."] }]).streamFn;
    const first = await connect("sweep-left");
    const second = await connect("sweep-left");
    await first.open();
    await second.open();
    first.send({ type: "send", clientMessageId: "m-1", text: BEER });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo");
    first.close();
    await first.closed;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toEqual([]);
    second.close();
    await second.closed;
    await vi.waitFor(async () => expect((await stored("sweep-left", (store) => store.notes.list({ limit: 10 }))).map((note) => note.text)).toEqual([AS_KEPT]));
    // a later pass finds nothing waiting and reads no message
    expect(calls.filter((count) => count > 0)).toEqual([1]);
  });

  it("tells a connection below minor 34 the note as a run's, with no run", async () => {
    const { model } = beerModel();
    wire.label = model;
    wire.turn = scriptedModel([{ text: ["Noted."] }]).streamFn;
    const first = await connect("sweep-old");
    await first.open(0, SOURCE_IMPORT_MINOR);
    first.send({ type: "send", clientMessageId: "m-1", text: BEER });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo");
    const second = await connect("sweep-old");
    await second.open(0, SOURCE_IMPORT_MINOR - 1);
    const told = (await first.until((frame) => frame.type === "note")).frame as NoteFrame;
    expect(told.cause).toBe("sweep");
    const old = (await second.until((frame) => frame.type === "note")).frame as NoteFrame;
    expect(old.cause).toBe("run");
    expect(old).not.toHaveProperty("runId");
  });

  it("never keeps again what the turn kept for 'remember that': the note carries the message source and is the person's words, and the sweep that reads the same message changes nothing", async () => {
    // The turn writes the fact in the voice the message is in ("Your ..."): every word of it is the person's, with no name held to read a token by.
    const { model, calls } = beerModel(IN_VOICE);
    wire.label = model;
    // Other objects of this file share the mocked model: only a turn that holds this person's message gets the script.
    const mine = scriptedModel([{ commands: [`sylo note add --text "${IN_VOICE}"`] }, { text: ["Noted."] }]).streamFn;
    const others = scriptedModel([]).streamFn;
    wire.turn = (modelInfo, context, options) =>
      (JSON.stringify(context.messages).includes("Please remember this") ? mine : others)(modelInfo, context, options);
    const first = await connect("sweep-remember");
    await first.open(0, SOURCE_IMPORT_MINOR);
    first.send({ type: "send", clientMessageId: "m-1", text: `Please remember this: ${BEER}` });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo");
    const read = () =>
      stored("sweep-remember", async (store) => ({ notes: await store.notes.list({ limit: 10 }), sources: await store.sources.list({ limit: 10 }) }));
    await vi.waitFor(async () => expect((await read()).notes).toHaveLength(1));
    const kept = await read();
    expect(kept.notes).toHaveLength(1);
    expect(kept.sources).toMatchObject([{ kind: "message", anchor: { seq: 1 } }]);
    expect(kept.notes[0]?.sources?.[0]?.source).toBe(kept.sources[0]?.source);
    // It says no more than the message does, so it is the person's own words as the turn keeps it: the next chat recalls it, with no sweep yet.
    expect(kept.notes[0]).toMatchObject({ version: 1, said: true });

    const second = await connect("sweep-remember");
    await second.open(0, SOURCE_IMPORT_MINOR);
    await vi.waitFor(() => expect(calls.filter((count) => count > 0)).toEqual([1]));
    await vi.waitFor(async () => expect(await stored("sweep-remember", (store) => store.checkpoints.get("sweep"))).not.toBeUndefined());
    const after = await stored("sweep-remember", (store) => store.notes.list({ limit: 10 }));
    expect(after).toHaveLength(1);
    // Nothing was added, and nothing changed: the sweep that read the message the turn answered finds the note already cites it and is already said.
    expect(after[0]).toMatchObject({ id: kept.notes[0]?.id, version: 1, said: true });
  });

  it("drops a side thread's checkpoint when the thread is erased, and the fact it noted stays without its quote", async () => {
    const { model } = beerModel();
    wire.label = model;
    wire.turn = scriptedModel([{ text: ["Noted."] }]).streamFn;
    const device = await connect("sweep-erase");
    await device.open(0, SOURCE_IMPORT_MINOR);
    device.send({ type: "send", clientMessageId: "m-1", text: BEER, thread: "side-1" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo");
    const other = await connect("sweep-erase");
    await other.open(0, SOURCE_IMPORT_MINOR);
    await device.until((frame) => frame.type === "note");
    expect((await stored("sweep-erase", (store) => store.checkpoints.get("sweep"))) !== undefined).toBe(true);

    device.send({ type: "erase_thread", thread: "side-1" });
    await device.until((frame) => frame.type === "thread_erased");
    const kept = await stored("sweep-erase", async (store) => ({
      notes: await store.notes.list({ limit: 10 }),
      checkpoint: JSON.parse(new TextDecoder().decode(await store.checkpoints.get("sweep"))) as unknown,
    }));
    expect(kept.checkpoint).toEqual({ main: 0, threads: {} });
    expect(kept.notes.map((note) => note.text)).toEqual([AS_KEPT]);
    expect(kept.notes[0]?.sources?.[0]?.quote).toBeUndefined();
  });

  it("cuts the call off within two seconds of a turn starting, and keeps what it read for the next sweep", async () => {
    // What happens to the signal is recorded inside the object, where the signal lives.
    const started: number[] = [];
    const aborted: number[] = [];
    const calls: number[] = [];
    wire.label = ({ user, signal }) => {
      calls.push(JSON.parse(user.match(/<messages>\n(.*?)\n<\/messages>/su)?.[1] ?? "[]").length);
      started.push(performance.now());
      return new Promise<LabelAnswer>((resolve) => {
        signal?.addEventListener(
          "abort",
          () => {
            aborted.push(performance.now());
            resolve({ costUsd: 0 });
          },
          { once: true },
        );
      });
    };
    wire.turn = scriptedModel([{ text: ["Noted."] }, { text: ["Heard."] }]).streamFn;
    const first = await connect("sweep-turn");
    await first.open();
    const second = await connect("sweep-turn");
    // The first message waits for its turn... which has none to read it until the model exists: here it exists, so let it end first.
    first.send({ type: "send", clientMessageId: "m-1", text: BEER });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo");
    await second.open();
    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(aborted).toEqual([]);
    const sentAt = performance.now();
    first.send({ type: "send", clientMessageId: "m-2", text: "And another thing I wanted to say to you" });
    await vi.waitFor(() => expect(aborted).toHaveLength(1), { timeout: 2000 });
    expect(aborted[0] ?? Number.POSITIVE_INFINITY).toBeLessThan(sentAt + 2000);
    // a later pass finds nothing waiting and reads no message
    expect(calls.filter((count) => count > 0)).toEqual([1]);
    expect(await stored("sweep-turn", (store) => store.checkpoints.get("sweep"))).toBeUndefined();
    expect(await stored("sweep-turn", (store) => store.notes.list({ limit: 10 }))).toEqual([]);
    // The second message's turn ends inside this test, so it never runs on the next test's model.
    await first.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "Heard.");
  });
});

describe("the sweep and the history floor (docs/architecture/loop-history.md)", () => {
  const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

  /** What the sweep's model is shown after a reply and a floor above it. */
  async function shownAfterFloor(name: string, how: "floor" | "noted" = "floor"): Promise<string> {
    const prompts: string[] = [];
    wire.label = async ({ user }): Promise<LabelAnswer> => {
      prompts.push(user);
      return { text: JSON.stringify({ ops: [{ op: "none" }] }), costUsd: 0.0001 };
    };
    wire.turn = scriptedModel([{ text: ["Heard, SECRETREPLY."] }]).streamFn;
    const first = await connect(name, modes);
    await first.open(0, SOURCE_IMPORT_MINOR);
    first.send({ type: "send", clientMessageId: "m-1", text: BEER });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo");
    // A note turned sensitive after the reply: everything up to now is at or below the floor.
    const stub: DurableObjectStub<Sylo> = modes.SYLO.get(modes.SYLO.idFromName(name));
    await runInDurableObject(stub, (_instance, state) => {
      if (how === "floor") {
        state.storage.kv.put("history.floor", 100);
      } else {
        // The reply is noted as one of work that read private data, with the floor still below it.
        new OutsideReplies(state.storage.kv, "history.sensitive-replies").note(2);
      }
    });
    first.send({ type: "send", clientMessageId: "m-2", text: "Yes, and my favourite food is paella." });
    await first.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text !== "Heard, SECRETREPLY.");
    // The sweep gives way to a turn's tasks still going: connect once they are done, as a person would after a pause.
    await drainTasks(name, modes);
    const second = await connect(name, modes);
    await second.open(0, SOURCE_IMPORT_MINOR);
    await vi.waitFor(() => expect(prompts.length).toBeGreaterThan(0), { timeout: 10_000 });
    return prompts.join("\n");
  }

  it("never shows the sweep a reply at or below the floor in lab", async () => {
    expect(await shownAfterFloor("sweep-floor-lab")).not.toContain("SECRETREPLY");
  }, 60_000);

  it("never shows the sweep a reply noted as private work, above the floor, in lab", async () => {
    expect(await shownAfterFloor("sweep-noted-lab", "noted")).not.toContain("SECRETREPLY");
  }, 60_000);
});

describe("lab's hourly memory upkeep (docs/architecture/mepedia.md)", () => {
  const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

  async function runsUpkeep(name: string, over: { MEPEDIA_WRITER?: string; SYLO_ENV?: string }): Promise<boolean> {
    const stub: DurableObjectStub<Sylo> = modes.SYLO.get(modes.SYLO.idFromName(name));
    return await runInDurableObject(stub, (instance) => {
      // The object reads its deployment and writer from its env as each call asks, so a copy with these set is what a deployment would give it.
      (instance as unknown as { env: object }).env = { ...(instance as unknown as { env: object }).env, ...over };
      return instance.hourlyUpkeepOn();
    });
  }

  it("runs with the second writer, and a deployment without the writer never runs it", async () => {
    expect(await runsUpkeep("upkeep-lab", { MEPEDIA_WRITER: "2" })).toBe(true);
    expect(await runsUpkeep("upkeep-no-writer", {})).toBe(false);
  });
});
