// A turn that resets its object every time it is carried on is given up after three, saying so, and never keeps the Sylo offline. The object's writes
// reach the disk only when it next waits on I/O, so a reset in a turn's setting up loses the stall it had just counted unless the host makes it durable
// first (`TurnsHost.durable`). The rig keeps checkpoint writes pending until `durable` settles, and a reset drops what is pending, as the runtime does.
import { defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import { describe, expect, test } from "vitest";
import { Turns } from "./chats.ts";
import { decodeCheckpoint } from "./checkpoint.ts";
import type { CheckpointStore, QueueStore } from "./store.ts";
import { memoryStore, scriptedModel } from "./testing.ts";
import { FRONT_TURN_KEY, type TurnReport, type TurnsHost } from "./turns.ts";

const noteRead = defineCommand(
  {
    namespace: "note",
    action: "read",
    summary: "Read a note.",
    gate: "read",
    flags: [{ name: "id", type: "string", description: "The note.", required: true, maxLength: 20 }],
    output: { maxChars: 200 },
    examples: [{ command: "sylo note read --id n1", description: "Read one." }],
  },
  async () => "A note.",
);
const commandLine = CommandLine.build([defineNamespace<object>({ name: "note", summary: "Notes." }, [noteRead])]);

/** Checkpoints whose writes wait in memory until `flush`, and are lost on `reset`: the object's storage across a reset. */
function gatedCheckpoints(): CheckpointStore & { flush(): void; reset(): void } {
  const disk = new Map<string, Uint8Array | undefined>();
  const pending = new Map<string, Uint8Array | undefined>();
  const read = (key: string): Uint8Array | undefined => (pending.has(key) ? pending.get(key) : disk.get(key));
  return {
    put: async (key, value) => {
      pending.set(key, value);
    },
    get: async (key) => read(key),
    delete: async (key) => {
      pending.set(key, undefined);
    },
    flush: () => {
      for (const [key, value] of pending) {
        disk.set(key, value);
      }
      pending.clear();
    },
    reset: () => pending.clear(),
  };
}

/** The queue's takings, kept back the same way: a message the turn took before a reset is queued again after it. */
function gatedQueue(queue: QueueStore): QueueStore & { flush(): Promise<void>; reset(): void } {
  const taken = new Set<number>();
  return {
    ...queue,
    pending: async () => (await queue.pending()).filter((message) => !taken.has(message.seq)),
    consume: async (seqs) => {
      for (const seq of seqs) {
        taken.add(seq);
      }
    },
    flush: async () => {
      await queue.consume([...taken]);
      taken.clear();
    },
    reset: () => taken.clear(),
  };
}

const stallsOf = async (checkpoints: CheckpointStore): Promise<number | undefined> => {
  const stored = await checkpoints.get(FRONT_TURN_KEY);
  return stored === undefined ? undefined : decodeCheckpoint(stored)?.stalls;
};

describe("a turn that resets its object every time", () => {
  test("is given up after three resets with a line that says so, once its stall counts reach the disk", async () => {
    const store = memoryStore();
    const checkpoints = gatedCheckpoints();
    const reports: TurnReport[] = [];
    let tools = 0;
    let now = 0;
    let nextId = 0;
    let scheduled: number | undefined;
    const instance = (streamFn: ReturnType<typeof scriptedModel>["streamFn"]): Turns<object> => {
      const host: TurnsHost<object> = {
        transcript: store.transcript,
        queue: store.queue,
        checkpoints,
        model: () => streamFn,
        tool: () => {
          tools += 1;
          return { commandLine, ctx: {} };
        },
        send: () => {},
        serialize: (task) => task(),
        turning: () => {},
        now: () => now,
        newId: () => `id-${++nextId}`,
        driveAt: (at) => {
          scheduled = at;
        },
        routeAt: (at) => {
          scheduled = at;
        },
        starved: () => {},
        ended: (report) => {
          reports.push(report);
        },
        durable: async () => checkpoints.flush(),
      };
      return new Turns(host);
    };
    // The first life: the turn runs one step and is saved, then hangs on its next call (the work that pins the object).
    const never = new Promise<void>(() => {});
    const first = instance(scriptedModel([{ commands: ["sylo note read --id n1"] }, { text: ["Still"], hold: never }]).streamFn);
    const stored = await store.transcript.admit({ from: "person", text: "read my note", clientMessageId: "c-1" }, now);
    first.admit(stored.message);
    await expect.poll(() => scheduled).toBeDefined();
    now = Math.max(now, scheduled ?? now);
    void first.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    await expect.poll(async () => (await checkpoints.get(FRONT_TURN_KEY)) !== undefined).toBe(true);
    await expect.poll(() => tools).toBe(1);
    // Its saved step is on disk; then the object resets.
    checkpoints.flush();
    checkpoints.reset();
    // Three lives that each carry it on and reset as it sets up again.
    for (let life = 1; life <= 3; life += 1) {
      const toolsBefore = tools;
      void instance(scriptedModel([{ text: ["Still"], hold: never }]).streamFn).drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
      await expect.poll(() => tools).toBe(toolsBefore + 1);
      checkpoints.reset();
      expect(await stallsOf(checkpoints)).toBe(life);
    }
    // The fourth is not carried on: it ends, told to the person, and nothing is left to resume.
    const toolsBefore = tools;
    await instance(scriptedModel([{ text: ["Never asked."] }]).streamFn).drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    checkpoints.flush();
    expect(tools).toBe(toolsBefore);
    expect(reports.at(-1)?.notice).toBe("lost_thread");
    expect(await checkpoints.get(FRONT_TURN_KEY)).toBeUndefined();
  });

  test("a message turn cut off before its first step every time is begun again three times, then given up with its messages", async () => {
    const store = memoryStore();
    const checkpoints = gatedCheckpoints();
    const queue = gatedQueue(store.queue);
    const reports: TurnReport[] = [];
    const never = new Promise<void>(() => {});
    let tools = 0;
    let now = 0;
    let nextId = 0;
    let scheduled: number | undefined;
    const instance = (): Turns<object> =>
      new Turns<object>({
        transcript: store.transcript,
        queue,
        checkpoints,
        // Every call hangs: the turn never gets through its first step.
        model: () => scriptedModel([{ text: ["Still"], hold: never }]).streamFn,
        tool: () => {
          tools += 1;
          return { commandLine, ctx: {} };
        },
        send: () => {},
        serialize: (task) => task(),
        turning: () => {},
        now: () => now,
        newId: () => `id-${++nextId}`,
        driveAt: (at) => {
          scheduled = at;
        },
        routeAt: (at) => {
          scheduled = at;
        },
        starved: () => {},
        ended: (report) => {
          reports.push(report);
        },
        durable: async () => {
          checkpoints.flush();
          await queue.flush();
        },
      });
    const first = instance();
    const stored = await store.transcript.admit({ from: "person", text: "plan my week", clientMessageId: "c-1" }, now);
    first.admit(stored.message);
    await expect.poll(() => scheduled).toBeDefined();
    now = Math.max(now, scheduled ?? now);
    // Four lives: the first start and three more, each reset as it sets up; the stall each counted is on disk.
    for (let life = 0; life <= 3; life += 1) {
      const toolsBefore = tools;
      void (life === 0 ? first : instance()).drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
      await expect.poll(() => tools).toBe(toolsBefore + 1);
      checkpoints.reset();
      queue.reset();
      expect(await stallsOf(checkpoints)).toBe(life);
    }
    // The next is given up: told to the person, its message taken, and no turn begins again from it.
    const toolsBefore = tools;
    await instance().drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    checkpoints.flush();
    await queue.flush();
    expect(tools).toBe(toolsBefore);
    expect(reports.at(-1)?.notice).toBe("lost_thread");
    expect(await checkpoints.get(FRONT_TURN_KEY)).toBeUndefined();
    expect(await queue.pending()).toEqual([]);
    await instance().drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
    expect(tools).toBe(toolsBefore);
  });
});
