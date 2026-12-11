// The calls desk of a Sylo on the person's computer, whose relay runs each call's line (the home spec, rules 55 to 64): the policy and the
// lookup are asked of the relay, a call goes to it only with what placed it, the relay's frames move the call here and tell the devices, an
// ask it opens is said in the thread on the call's run, the person's answer, note and End go back to it, and its ending is kept as the
// person's own record and ends the run. A desk with a host of fakes, over a Durable Object's storage.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { ActionMembers } from "@sylo/cli/approval";
import type { PersonMessage } from "@sylo/loop/store";
import type { CallFrame, CallLineFrame } from "@sylo/protocol/client/call";
import { DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { type CallKeys, type CallProof, CallsDesk, type CallsHost, type RemoteLine, type RemotePlace } from "./calls.ts";
import type { RecordContext } from "./sealed-store.ts";
import { sparksOf } from "./sparks.ts";
import { syloStub } from "./sylo.ts";

const MEMBERS: ActionMembers = {
  to: "+14152000100",
  name: "Bella Pasta",
  topic: "Table for 4",
  purpose: "Book a table for 4 on Friday at 7pm.",
  for: "Sam",
  line: "fixed",
  voice: "aster",
  voicemail: "standard",
  minutes: 10,
  hold: 5,
  record: true,
};

/** Keys that hold every scope and seal as the identity, so the desk's own words read back: the sealing itself is the core's, tested there. */
const KEYS: CallKeys = {
  holds: () => true,
  seal: (_ctx, plaintext) => plaintext.slice(),
  sealToWait: (_ctx, plaintext) => plaintext.slice(),
  sealWaiting: (_ctx, envelope) => ({ ok: true, envelope: envelope.slice() }),
  open: (_ctx, envelope) => envelope.slice(),
  createCallKey: () => {
    throw new Error("no call key at home");
  },
  importCallKey: () => undefined,
  sealCallCheckpoint: () => {
    throw new Error("no checkpoint at home");
  },
  openCallCheckpoint: () => undefined,
};

interface Seen {
  readonly frames: ServerFrame[];
  readonly said: string[];
  readonly runs: string[];
  /** The source each run was opened with. */
  readonly sources: (WorkSource | undefined)[];
  readonly told: string[];
  readonly places: RemotePlace[];
  readonly answers: string[];
  readonly ops: string[];
  readonly copies: string[];
  notified: number;
}

/** A desk at home over `storage`, its relay `remote`, with every call's proof `proof`; what it did, as `seen` shows it. */
function homeDesk(storage: DurableObjectStorage, remote: Partial<RemoteLine>, proof: CallProof | undefined): { readonly desk: CallsDesk; readonly seen: Seen } {
  const seen: Seen = { frames: [], said: [], runs: [], sources: [], told: [], places: [], answers: [], ops: [], copies: [], notified: 0 };
  const line: RemoteLine = {
    offered: () => true,
    records: () => true,
    prepare: async (request) => ({ ok: true, call: "call-1", to: request.to, line: "fixed" }),
    place: async (request) => {
      seen.places.push(request);
      return { outcome: "dialled", run: "run-1" };
    },
    op: async (callId, op) => {
      seen.ops.push(`${op}:${callId}`);
      return undefined;
    },
    answer: (callId, askId, text) => seen.answers.push(`${callId}:${askId}:${text}`),
    ...remote,
  };
  const host: CallsHost = {
    storage,
    keys: KEYS,
    slot: "slot",
    line: undefined,
    rates: { lineUsdPerMin: 0.01, ringUsdPerMin: 0.01, lookupUsd: 0.01, amdUsd: 0.01, fullUsdPerMin: 0.02 } as CallsHost["rates"],
    envelopes: { placedUnder: () => false },
    ops: { take: () => true },
    media: {
      records: () => false,
      setup: async () => false,
      collect: async () => ({ parts: [], refused: 0 }),
      callEnded: async () => undefined,
      forget: async () => [],
    },
    runs: {
      open: async (request) => {
        seen.runs.push(`open:${request.runId}`);
        seen.sources.push(request.source);
        return true;
      },
      end: async (runId, outcome) => {
        seen.runs.push(`end:${runId}:${outcome}`);
      },
      has: () => true,
      hold: async (runId, label) => {
        seen.runs.push(`hold:${runId}:${label ?? "-"}`);
      },
    },
    settings: { current: () => DEFAULT_CALL_SETTINGS, autoDelete: () => 0 },
    voice: { ready: () => false, ownVoice: () => undefined, refresh: () => undefined },
    copies: {
      put: (ctx: RecordContext) => {
        seen.copies.push(ctx.kind);
      },
      drop: () => undefined,
    },
    sent: () => undefined,
    deleteBlob: async () => true,
    say: async (message) => {
      seen.said.push(message.text);
    },
    notifyAsk: () => undefined,
    rekey: () => undefined,
    spend: { allows: () => true, limit: () => undefined, sparks: () => ({ used: 0, limit: 1000 }), record: () => undefined },
    now: () => Date.now(),
    personName: () => "Sam",
    model: () => undefined,
    broadcast: (frame) => seen.frames.push(frame),
    sendTo: (_socket, frame) => seen.frames.push(frame),
    toRun: async (_runId, text) => {
      seen.told.push(text);
      return true;
    },
    toTurns: () => undefined,
    wakeAt: () => undefined,
    notify: () => {
      seen.notified += 1;
    },
    serialize: (task) => task(),
    failed: (error) => {
      throw error;
    },
    remote: line,
    proof: () => proof,
    envelope: () => undefined,
  };
  return { desk: new CallsDesk(host), seen };
}

const WORK = { origin: "run" as const, id: "work-1", thread: () => undefined, source: () => LEGACY_SOURCE };
/** The work that placed a call, with the source it was made with: the call's run says it, as the card carried it. */
const workFrom = (source: WorkSource) => ({ ...WORK, source: () => source });
const PROOF: CallProof = { action: new Uint8Array([1, 2, 3]), approval: new Uint8Array([4, 5, 6]) };

function callFrame(state: CallFrame["state"], extra: Partial<CallFrame> = {}): string {
  const frame: CallFrame = {
    type: "call",
    callId: "call-1",
    state,
    opened: Date.now(),
    name: "Bella Pasta",
    number: "+14152000100",
    topic: "Table for 4",
    voice: "aster",
    recording: true,
    minutes: 10,
    runId: "run-1",
    placed: "approval",
    ...(state === "live" || state === "asking" || state === "hold" ? { answered: Date.now() } : {}),
    ...extra,
  };
  return encodeServerFrame(frame);
}

function inStorage<T>(name: string, work: (storage: DurableObjectStorage) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => work(state.storage));
}

/** A message of the person's as a reader is handed it: what a store keeps of it, seen as the reader sees it. */
const heard = (record: {
  readonly text: string;
  readonly runId?: string;
  readonly tapped?: "own" | "outside";
  readonly importSource?: string;
  readonly cardId?: string;
}): PersonMessage => ({
  from: "person",
  clientMessageId: "c-1",
  ...record,
});

describe("a call at home", () => {
  it("is prepared and placed at the relay with what placed it, and its run opens under the relay's id", async () => {
    await inStorage("remote-place", async (storage) => {
      const asked: { allowed: boolean }[] = [];
      const { desk, seen } = homeDesk(
        storage,
        {
          prepare: async (request) => {
            asked.push({ allowed: request.allowed });
            return { ok: true, call: "call-1", to: request.to, line: "fixed" };
          },
        },
        PROOF,
      );
      const phone = desk.phoneFor(WORK);
      const prepared = await phone.prepare({ to: "+1 415 200 0100", name: "Bella Pasta" }, AbortSignal.timeout(1000));
      expect(prepared).toMatchObject({ ok: true, call: "call-1", to: "+14152000100", line: "fixed", settings: { voice: "aster", record: true } });
      expect(asked).toEqual([{ allowed: false }]);
      const dialled = await phone.dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000));
      expect(dialled).toEqual({ outcome: "dialled" });
      expect(seen.places).toEqual([{ call: "call-1", origin: "run", askWait: 2, action: PROOF.action, approval: PROOF.approval }]);
      expect(seen.runs).toEqual(["open:run-1"]);
      // Asked again, nothing goes to the relay twice.
      expect(await phone.dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000))).toEqual({ outcome: "interrupted" });
      expect(seen.places).toHaveLength(1);
    });
  });

  it("opens its run as a call from the place the work that placed it came from: the chat and the task, never a command's word (client protocol, rule 1029)", async () => {
    await inStorage("remote-source", async (storage) => {
      const from: WorkSource = { app: "chat", by: "person", thread: "side-1", seq: 5, run: "work-1" };
      const { desk, seen } = homeDesk(storage, {}, PROOF);
      const phone = desk.phoneFor(workFrom(from));
      await phone.prepare({ to: "+1 415 200 0100", name: "Bella Pasta" }, AbortSignal.timeout(1000));
      await phone.dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000));
      // A call, started by the person, in the side chat and by the task that placed it; the ask's message is the chat's, not the call's.
      expect(seen.sources).toEqual([{ app: "call", by: "person", thread: "side-1", run: "work-1" }]);
    });
  });

  it("opens its run as a call started by your Sylo when the work that placed it was your Sylo's own (client protocol, rule 1029)", async () => {
    await inStorage("remote-source-sylo", async (storage) => {
      const from: WorkSource = { app: "chat", by: "sylo", thread: "side-2", run: "work-1" };
      const { desk, seen } = homeDesk(storage, {}, PROOF);
      const phone = desk.phoneFor(workFrom(from));
      await phone.prepare({ to: "+1 415 200 0100", name: "Bella Pasta" }, AbortSignal.timeout(1000));
      await phone.dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000));
      expect(seen.sources).toEqual([{ app: "call", by: "sylo", thread: "side-2", run: "work-1" }]);
    });
  });

  it("opens its run as a call started by your Sylo, never the person, when a hub app's task or a Remote session placed it: an app's work is not the person's own (client protocol, rule 1029)", async () => {
    for (const [name, from] of [
      ["hub-app", { app: "a-weather", by: "app", action: "forecast", run: "work-1" }],
      ["remote", { app: "remote", by: "app", computer: "c-mac", session: "s-12", run: "work-1" }],
    ] as const satisfies readonly (readonly [string, WorkSource])[]) {
      await inStorage(`remote-source-${name}`, async (storage) => {
        const { desk, seen } = homeDesk(storage, {}, PROOF);
        const phone = desk.phoneFor(workFrom(from));
        await phone.prepare({ to: "+1 415 200 0100", name: "Bella Pasta" }, AbortSignal.timeout(1000));
        await phone.dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000));
        // A call by your Sylo that keeps the task that placed it; nothing of the app's own members (its action, the computer) is carried over.
        expect(seen.sources, name).toEqual([{ app: "call", by: "sylo", run: "work-1" }]);
      });
    }
  });

  it("opens its run as a call by the person when the work that placed it says only what an old record says", async () => {
    await inStorage("remote-source-none", async (storage) => {
      const { desk, seen } = homeDesk(storage, {}, PROOF);
      const phone = desk.phoneFor(WORK);
      await phone.prepare({ to: "+1 415 200 0100", name: "Bella Pasta" }, AbortSignal.timeout(1000));
      await phone.dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000));
      expect(seen.sources).toEqual([{ app: "call", by: "person" }]);
    });
  });

  it("goes nowhere without what placed it, and says the relay's refusal", async () => {
    await inStorage("remote-refused", async (storage) => {
      const none = homeDesk(storage, {}, undefined);
      await expect(none.desk.phoneFor(WORK).dial({ id: "call-a", run: "work-1", members: MEMBERS }, "key-a", AbortSignal.timeout(1000))).rejects.toThrow();
      expect(none.seen.places).toHaveLength(0);
      const refusing = homeDesk(storage, { place: async () => ({ outcome: "refused", refusal: "hours" }) }, PROOF);
      expect(await refusing.desk.phoneFor(WORK).dial({ id: "call-b", run: "work-1", members: MEMBERS }, "key-b", AbortSignal.timeout(1000))).toEqual({
        outcome: "refused",
        refusal: "hours",
      });
    });
  });

  it("moves with the relay's frames, asks in the thread, passes answers and Ends on, and keeps its ending as the person's own record", async () => {
    await inStorage("remote-flow", async (storage) => {
      const { desk, seen } = homeDesk(storage, {}, PROOF);
      await desk.phoneFor(WORK).dial({ id: "call-1", run: "work-1", members: MEMBERS }, "key-1", AbortSignal.timeout(1000));
      await desk.remoteFrame(callFrame("live"));
      expect(seen.frames.at(-1)).toMatchObject({ type: "call", callId: "call-1", state: "live", runId: "run-1" });
      const line: CallLineFrame = {
        type: "call_line",
        callId: "call-1",
        id: 1,
        speaker: "them",
        kind: "said",
        text: "Bella Pasta, hello?",
        at: 1000,
        final: true,
      };
      await desk.remoteFrame(encodeServerFrame(line));
      expect(seen.frames.at(-1)).toEqual(line);
      expect(desk.syncFrames(200).filter((frame) => frame.type === "call_line")).toEqual([line]);

      // The relay's ask: the question in the thread on the call's run, its card, the run waiting on the person.
      const until = Date.now() + 120_000;
      await desk.remoteFrame(callFrame("asking", { ask: { id: 1, cardId: "card-1", question: "Is 7:30 all right?", options: ["Yes", "No"], until } }));
      expect(seen.said).toEqual(["Is 7:30 all right?"]);
      expect(seen.runs).toContain("hold:run-1:Waiting for your answer");
      expect(seen.frames.some((frame) => frame.type === "card" && frame.cardId === "card-1" && frame.state === "open")).toBe(true);
      // The same ask sent again opens nothing twice.
      await desk.remoteFrame(callFrame("asking", { ask: { id: 1, cardId: "card-1", question: "Is 7:30 all right?", options: ["Yes", "No"], until } }));
      expect(seen.said).toHaveLength(1);
      // a tap on a quick reply is a label your Sylo wrote, never the person's words, whoever offered it; a paste is not an answer either
      for (const origin of [{ tapped: "own" as const }, { tapped: "outside" as const }, { importSource: "chatgpt" }, { cardId: "card-2" }]) {
        expect(desk.askFor(heard({ text: "Yes, 7:30 works", runId: "run-1", ...origin }))).toBeUndefined();
      }
      const target = desk.askFor(heard({ text: "Yes, 7:30 works", runId: "run-1" }));
      expect(target).toEqual({ callId: "call-1", askId: 1, runId: "run-1" });
      await desk.answered({ callId: "call-1", askId: 1 }, "Yes, 7:30 works");
      expect(seen.answers).toEqual(["call-1:1:Yes, 7:30 works"]);
      expect(seen.runs.at(-1)).toBe("hold:run-1:-");

      const results: string[] = [];
      await desk.endCall((frame) => results.push(frame.outcome), { type: "call_end", opId: "op-1", callId: "call-1" });
      expect(seen.ops).toEqual(["end:call-1"]);
      expect(results).toEqual(["done"]);

      const record = new TextEncoder().encode(JSON.stringify({ name: "Bella Pasta", outcome: "booked", seconds: 61, lines: [], parts: [] }));
      const words = new TextEncoder().encode(
        JSON.stringify({ name: "Bella Pasta", number: "+14152000100", topic: "Table for 4", voice: "aster", recording: true, summary: "Booked for 7:30." }),
      );
      const ending = {
        callId: "call-1",
        outcome: "booked" as const,
        seconds: 61,
        endedAt: Date.now(),
        leftVoicemail: false,
        usd: 0.05,
        version: 3,
        words,
        record,
        audio: false,
      };
      expect(await desk.remoteEnded(ending)).toBe("kept");
      expect(seen.frames.at(-1)).toMatchObject({
        type: "call",
        state: "ended",
        outcome: "booked",
        seconds: 61,
        summary: "Booked for 7:30.",
        sparks: sparksOf(0.05),
      });
      expect(seen.runs.at(-1)).toBe("end:run-1:done");
      expect(seen.told).toHaveLength(1);
      expect(seen.notified).toBe(1);
      // Sealed again under the person's keys and copied, as any kept call's record is.
      expect(seen.copies).toContain("call-record");
      expect(storage.sql.exec("SELECT waiting FROM call_records WHERE call_id = 'call-1'").one().waiting).toBe(0);
      // Handed again, it changes nothing.
      expect(await desk.remoteEnded(ending)).toBe("kept");
      expect(seen.told).toHaveLength(1);
    });
  });
});
