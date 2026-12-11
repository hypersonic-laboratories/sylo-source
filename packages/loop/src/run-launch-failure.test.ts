// One run failing to launch in a drive: the runs launched before it are still followed and closed, the drive fails once they have, and the
// alarm's retry launches the one that failed.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { expect, test } from "vitest";
import { decodeRunCheckpoint } from "./checkpoint.ts";
import { Runs, type RunsHost, type RunsOptions, runCheckpointKey } from "./runs.ts";
import type { CheckpointStore } from "./store.ts";
import { type MemoryStore, memoryStore, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const NOW = Date.UTC(2026, 9, 7, 9, 0);

interface Ended {
  readonly runId: string;
  readonly ended: string;
  readonly notice: string | undefined;
}

/** One life of the object on `store`: its runs, with `overrides` on the host. Ids go on from `ids`, which every life shares, as the store's do. */
function lifeOn(
  store: MemoryStore,
  ended: Ended[],
  ids: { next: number },
  overrides: Partial<RunsHost<SyloContext>> = {},
  options: RunsOptions = {},
): Runs<SyloContext> {
  const model = scriptedModel([{ text: ["Found the flights."] }]);
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now: NOW, runs: access }).ctx }),
    send: () => {},
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => NOW,
    newId: () => `id${++ids.next}aaaaaaaa`,
    driveAt: () => {},
    ended: (report, runId) => ended.push({ runId, ended: report.ended, notice: report.notice }),
    ...overrides,
  };
  return new Runs(host, options);
}

/** The store's checkpoints, where `stall` stands in for the write that counts a launch's stall (a run's checkpoint not yet ended, past its first launch). */
function stallWrites(store: MemoryStore, stall: () => Promise<void>): CheckpointStore {
  return {
    get: (key) => store.checkpoints.get(key),
    delete: (key) => store.checkpoints.delete(key),
    put: async (key, bytes) => {
      const saved = key === runCheckpointKey("id1aaaaa") ? decodeRunCheckpoint(bytes) : undefined;
      if (saved !== undefined && saved.end === undefined && saved.stalls > 0) {
        await stall();
      }
      await store.checkpoints.put(key, bytes);
    },
  };
}

const GIVEN_UP: Ended = { runId: "id1aaaaa", ended: "failed", notice: "lost_thread" };

test("a run launched beside one whose launch threw still ends, and the retry launches the other", async () => {
  const store = memoryStore();
  const model = scriptedModel([{ text: ["Found the flights."] }, { text: ["Found the hotel."] }]);
  let now = Date.UTC(2026, 9, 7, 9, 0);
  let ids = 0;
  let tools = 0;
  const ended: string[] = [];
  const failures: unknown[] = [];
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access) => {
      tools += 1;
      if (tools === 2) {
        throw new Error("transient: context couldn't be built");
      }
      return { commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now, runs: access }).ctx };
    },
    send: () => {},
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => now,
    newId: () => `id${++ids}aaaaaaaa`,
    driveAt: () => {},
    failed: (error) => failures.push(error),
    ended: (_report, runId) => ended.push(runId),
  };
  const runs = new Runs(host);
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Hotel", brief: "Find a hotel." }, SIGNAL, undefined);

  await expect(runs.drive({ endsAt: now + 600_000, retryCount: 0 })).rejects.toThrow("transient");
  expect(ended).toHaveLength(1);
  expect(runs.live()).toHaveLength(1);

  now += 2_000;
  await runs.drive({ endsAt: now + 600_000, retryCount: 1 });
  expect(ended).toHaveLength(2);
  expect(runs.live()).toHaveLength(0);
  expect(model.calls).toHaveLength(2);
  expect(failures).toEqual([]);
});

test("an alarm retried for a run whose launch keeps throwing gives up that run alone: a task beside it with work goes on", async () => {
  const store = memoryStore();
  // The healthy task takes a step in every slice and yields, so each retried alarm finds it with work.
  const step = { commands: ["sylo time now"] };
  const model = scriptedModel([step, step, step, step, step, { text: ["Found the flights."] }]);
  let now = Date.UTC(2026, 9, 7, 9, 0);
  let ids = 0;
  const ended: { readonly runId: string; readonly ended: string; readonly notice: string | undefined }[] = [];
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access, work) => {
      if (work.runId === "id2aaaaa") {
        throw new Error("broken: this task's context can't be built");
      }
      return { commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now, runs: access }).ctx };
    },
    send: () => {},
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => now,
    newId: () => `id${++ids}aaaaaaaa`,
    driveAt: () => {},
    ended: (report, runId) => ended.push({ runId, ended: report.ended, notice: report.notice }),
  };
  const runs = new Runs(host, { steppingMs: 0, stepReserveMs: 120_000 });
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Hotel", brief: "Find a hotel." }, SIGNAL, undefined);
  // The alarm fails for the broken task's launch, and the runtime retries it.
  for (const retryCount of [0, 1, 2]) {
    await expect(runs.drive({ endsAt: now + 60_000, retryCount })).rejects.toThrow("broken");
    now += 2_000;
  }
  await runs.drive({ endsAt: now + 60_000, retryCount: 3 });
  expect(ended).toEqual([{ runId: "id2aaaaa", ended: "failed", notice: "lost_thread" }]);
  expect(runs.live().map((run) => run.runId)).toEqual(["id1aaaaa"]);
  // The next alarm is a new one: the healthy task carries on to its end.
  for (let alarm = 0; alarm < 4 && runs.live().length > 0; alarm += 1) {
    now += 2_000;
    await runs.drive({ endsAt: now + 60_000, retryCount: 0 });
  }
  expect(ended).toEqual([
    { runId: "id2aaaaa", ended: "failed", notice: "lost_thread" },
    { runId: "id1aaaaa", ended: "done", notice: undefined },
  ]);
});

test("a task whose stall can't be written (its checkpoint too large to keep) is given up after three drives its launch failed", async () => {
  const store = memoryStore();
  const ended: Ended[] = [];
  const ids = { next: 0 };
  const checkpoints = stallWrites(store, () => Promise.reject(new Error("too large to keep")));
  const runs = lifeOn(store, ended, ids, { checkpoints });
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  // The stall is never on disk, so only the count of its failed launches can give it up.
  for (const retryCount of [0, 1, 2]) {
    await expect(runs.drive({ endsAt: NOW + 60_000, retryCount })).rejects.toThrow("too large to keep");
  }
  expect(ended).toEqual([]);
  await runs.drive({ endsAt: NOW + 60_000, retryCount: 3 });
  expect(ended).toEqual([GIVEN_UP]);
});

test("a task whose stall can't be written, retried by the alarm, is given up alone: a task beside it with work goes on", async () => {
  const store = memoryStore();
  const ended: Ended[] = [];
  const ids = { next: 0 };
  // The healthy task takes a step in every slice and yields, so each retried alarm finds it with work.
  const step = { commands: ["sylo time now"] };
  const model = scriptedModel([step, step, step, step, step, { text: ["Found the hotel."] }]);
  let now = NOW;
  const runs = lifeOn(
    store,
    ended,
    ids,
    {
      checkpoints: stallWrites(store, () => Promise.reject(new Error("too large to keep"))),
      model: () => model.streamFn,
      tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now, runs: access }).ctx }),
      now: () => now,
    },
    { steppingMs: 0, stepReserveMs: 120_000 },
  );
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Hotel", brief: "Find a hotel." }, SIGNAL, undefined);
  // The alarm fails for the broken task's launch, and the runtime retries it: its stall is never on disk, so only its own count of failed launches gives it up.
  for (const retryCount of [0, 1, 2]) {
    await expect(runs.drive({ endsAt: now + 60_000, retryCount })).rejects.toThrow("too large to keep");
    now += 2_000;
  }
  await runs.drive({ endsAt: now + 60_000, retryCount: 3 });
  expect(ended).toEqual([GIVEN_UP]);
  expect(runs.live().map((run) => run.runId)).toEqual(["id2aaaaa"]);
  // The next alarm is a new one: the healthy task carries on to its end.
  for (let alarm = 0; alarm < 4 && runs.live().length > 0; alarm += 1) {
    now += 2_000;
    await runs.drive({ endsAt: now + 60_000, retryCount: 0 });
  }
  expect(ended).toEqual([GIVEN_UP, { runId: "id2aaaaa", ended: "done", notice: undefined }]);
});

test("a task whose launch resets the object as its stall is written is given up after three lives of the object", async () => {
  const store = memoryStore();
  const ended: Ended[] = [];
  const ids = { next: 0 };
  await lifeOn(store, ended, ids)
    .conversation({ source: () => LEGACY_SOURCE })
    .start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  let reached = 0;
  // The write never ends: the object is reset in it, and the next one starts from what storage holds.
  const checkpoints = stallWrites(store, () => {
    reached += 1;
    return new Promise<never>(() => undefined);
  });
  for (let life = 1; life <= 3; life += 1) {
    const runs = lifeOn(store, ended, ids, { checkpoints });
    await runs.load();
    void runs.drive({ endsAt: NOW + 60_000, retryCount: life });
    await expect.poll(() => reached).toBe(life);
  }
  const runs = lifeOn(store, ended, ids, { checkpoints });
  await runs.load();
  // A launch here would never end either: given up, it is not launched.
  void runs.drive({ endsAt: NOW + 60_000, retryCount: 4 });
  await expect.poll(() => ended, { timeout: 5000 }).toEqual([GIVEN_UP]);
  expect(reached).toBe(3);
});

test("a task whose launch throws before its stall is written, on an object reset between drives, is given up after three", async () => {
  const store = memoryStore();
  const ended: Ended[] = [];
  const ids = { next: 0 };
  await lifeOn(store, ended, ids)
    .conversation({ source: () => LEGACY_SOURCE })
    .start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  const model = (): never => {
    throw new Error("no model for it");
  };
  for (const retryCount of [0, 1, 2]) {
    const runs = lifeOn(store, ended, ids, { model });
    await runs.load();
    await expect(runs.drive({ endsAt: NOW + 60_000, retryCount })).rejects.toThrow("no model for it");
  }
  const runs = lifeOn(store, ended, ids, { model });
  await runs.load();
  await runs.drive({ endsAt: NOW + 60_000, retryCount: 3 });
  expect(ended).toEqual([GIVEN_UP]);
});

/** The store's checkpoints, counting the writes of the runs' launch counts (`run-launches:`) and, beside them, the host's syncs. */
function countedWrites(store: MemoryStore): {
  readonly checkpoints: CheckpointStore;
  readonly durable: () => Promise<void>;
  readonly counts: { puts: number; deletes: number; syncs: number };
} {
  const counts = { puts: 0, deletes: 0, syncs: 0 };
  return {
    counts,
    checkpoints: {
      get: (key) => store.checkpoints.get(key),
      delete: (key) => {
        counts.deletes += key.startsWith("run-launches:") ? 1 : 0;
        return store.checkpoints.delete(key);
      },
      put: (key, bytes) => {
        counts.puts += key.startsWith("run-launches:") ? 1 : 0;
        return store.checkpoints.put(key, bytes);
      },
    },
    durable: () => {
      counts.syncs += 1;
      return Promise.resolve();
    },
  };
}

test("tasks whose launches go through write their launch counts on the first drive of the object alone", async () => {
  const store = memoryStore();
  const ended: Ended[] = [];
  const ids = { next: 0 };
  // Each task takes a step in every slice and yields, so every drive launches all three again.
  const step = { commands: ["sylo time now"] };
  const model = scriptedModel(Array.from({ length: 40 }, () => step));
  const counted = countedWrites(store);
  let now = NOW;
  const runs = lifeOn(
    store,
    ended,
    ids,
    {
      checkpoints: counted.checkpoints,
      durable: counted.durable,
      model: () => model.streamFn,
      tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now, runs: access }).ctx }),
      now: () => now,
    },
    { steppingMs: 0, stepReserveMs: 120_000 },
  );
  for (const title of ["Flights", "Hotel", "Car"]) {
    await runs.conversation({ source: () => LEGACY_SOURCE }).start({ title, brief: `Find the ${title.toLowerCase()}.` }, SIGNAL, undefined);
  }
  const drives: { puts: number; deletes: number; syncs: number }[] = [];
  for (let drive = 0; drive < 4; drive += 1) {
    Object.assign(counted.counts, { puts: 0, deletes: 0, syncs: 0 });
    await runs.drive({ endsAt: now + 60_000, retryCount: 0 });
    drives.push({ ...counted.counts });
    now += 2_000;
  }
  expect(runs.live()).toHaveLength(3);
  // The first launch of each task in this life is written, and synced, before it runs; each launch's stall is synced, as it always was.
  expect(drives[0]).toEqual({ puts: 3, deletes: 3, syncs: 6 });
  // After one went through here, a launch counts in memory: nothing more than each stall's sync.
  expect(drives.slice(1)).toEqual([
    { puts: 0, deletes: 0, syncs: 3 },
    { puts: 0, deletes: 0, syncs: 3 },
    { puts: 0, deletes: 0, syncs: 3 },
  ]);
  expect(ended).toEqual([]);
});

test("a task whose launch resets the object as its stall is written, after one launch went through, is given up after one reset more", async () => {
  const store = memoryStore();
  const ended: Ended[] = [];
  const ids = { next: 0 };
  const step = { commands: ["sylo time now"] };
  const resetting: { on: boolean } = { on: false };
  let reached = 0;
  const checkpoints = stallWrites(store, () => {
    if (!resetting.on) {
      return Promise.resolve();
    }
    reached += 1;
    return new Promise<never>(() => undefined);
  });
  const life = (): Runs<SyloContext> => {
    const model = scriptedModel(Array.from({ length: 10 }, () => step));
    return lifeOn(store, ended, ids, { checkpoints, model: () => model.streamFn }, { steppingMs: 0, stepReserveMs: 120_000 });
  };
  const first = life();
  await first.conversation({ source: () => LEGACY_SOURCE }).start({ title: "Flights", brief: "Find flights." }, SIGNAL, undefined);
  // Seen through here: it took a step and yielded.
  await first.drive({ endsAt: NOW + 60_000, retryCount: 0 });
  expect(ended).toEqual([]);
  resetting.on = true;
  // Its next launch, counted in memory alone, resets the object.
  void first.drive({ endsAt: NOW + 60_000, retryCount: 0 });
  await expect.poll(() => reached).toBe(1);
  // Each later life writes its first launch: three more resets, and the fourth life gives it up without launching it.
  for (let reset = 2; reset <= 4; reset += 1) {
    const runs = life();
    await runs.load();
    void runs.drive({ endsAt: NOW + 60_000, retryCount: 0 });
    await expect.poll(() => reached).toBe(reset);
  }
  const runs = life();
  await runs.load();
  void runs.drive({ endsAt: NOW + 60_000, retryCount: 0 });
  await expect.poll(() => ended, { timeout: 5000 }).toEqual([GIVEN_UP]);
  expect(reached).toBe(4);
});
