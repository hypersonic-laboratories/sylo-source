// A Hub tool app's own files (`sylo.files`) through the desk and the person's real Files (the apps spec, rules 15, 17, 18, 19 and 21): the app is bound to its own folder
// by the desk, cannot reach the person's files or another app's, is handed only the files a flag names for one call, keeps what a call puts only when the call answers
// and the app still stands, is told a refusal it can answer in one word, and leaves nothing behind when it is removed. The Files are the real desk over a real sealed store
// and the test backend (`../files/test-files-world.ts`); the sandbox is the tests' own except for one suite that runs a real Dynamic Worker.
import { env } from "cloudflare:test";
import type { FileEntry, FileSave, HubAppCall } from "@sylo/cli/context";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { MAX_FILE_BYTES } from "@sylo/protocol/client/files";
import { type AppManifest, type AppUse, appUses } from "@sylo/protocol/client/hub-app";
import { describe, expect, it, vi } from "vitest";
import { fileBlobContext } from "../files/file-record.ts";
import { newFileId } from "../files/files-desk.ts";
import { refusalOf } from "../files/storage-refusal.ts";
import { type World as FilesWorld, inWorld } from "../files/test-files-world.ts";
import { type HubSeed, type HubSkills, readHubSkills } from "../skills/hub.ts";
import type { TestBackend } from "../test-backend.ts";
import { APP_FILES_BYTES, APP_FILES_MAX } from "./caps.ts";
import { HubAppsDesk, type HubAppsHost } from "./desk.ts";
import { AppFaults } from "./faults.ts";
import { AppFilesDesk, type AppFilesStore, mediaOf, type StoredPut, type StoredRead } from "./files.ts";
import { type AppApi, AppFailed, type AppSandbox, Capability, MAX_FILE_PUTS, MAX_FILE_READ_BYTES, SyloError, workerLoaderSandbox } from "./sandbox.ts";
import seeds from "./seeds.fixture.json" with { type: "json" };

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const START = (seeds.published as HubSeed).issued + 86_400_000;
const MARKER = "MARKER-files-7c1d";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** An app that does what its tool is told: `op` is what to do, and `name`, `text`, `id`, `n` the words it is given. A refusal it can answer is answered as `Name:message`. */
const CODE = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(tool, args, sylo) {
    const files = sylo.files;
    const note = (error) => error.name + ":" + error.message;
    if (args.op === "put-then-throw") { await files.put(new TextEncoder().encode(args.text), { name: args.name }); throw new Error("boom"); }
    if (args.op === "put-then-hang") { await files.put(new TextEncoder().encode(args.text), { name: args.name }); await new Promise(() => {}); return "never"; }
    try {
      switch (args.op) {
        case "put": return await files.put(new TextEncoder().encode(args.text), { name: args.name, type: args.type });
        case "put-buffer": return await files.put(new TextEncoder().encode(args.text).buffer, { name: args.name });
        case "read": { const r = await files.read(args.id); return JSON.stringify({ name: r.name, type: r.type, size: r.size, text: new TextDecoder().decode(r.bytes), at: typeof r.at }); }
        case "list": return JSON.stringify((await files.list()).map((f) => [f.name, f.type, f.size]));
        case "remove": await files.remove(args.id); return "removed";
        case "given": return JSON.stringify(await files.given());
        default: return "?";
      }
    } catch (error) { return note(error); }
  }
}`;

const MANIFEST_OF = (uses: readonly AppUse[]): AppManifest => ({
  manifest: 1,
  tools: [
    {
      name: "run",
      says: "Keep files",
      about: "Keeps what it is told.",
      takes: [
        ...["op", "name", "text", "type", "id", "n"].map((name) => ({ name, about: "x", max: 100 })),
        ...(uses.includes("files") ? [{ name: "doc", about: "A file id", max: 40, file: true }] : []),
      ],
      output: 4000,
    },
  ],
  uses: uses.map((api) => ({ api, why: "To try it" })),
});

async function published(): Promise<HubSkills> {
  const read = await readHubSkills(core, seeds.published as unknown as HubSeed, START, "staging");
  if ("ok" in read) {
    throw new Error(read.code);
  }
  return read;
}

let versions = 0;
/** The Hub's index with apps of the tests' own in it: each id, the code it runs (a number apart makes it a new version) and what its manifest uses. */
async function indexWith(apps: Record<string, { code?: string; uses?: readonly AppUse[] }>): Promise<HubSkills> {
  const base = await published();
  const template = base.others[0];
  if (template?.isolate === undefined) {
    throw new Error("the fixture has no app");
  }
  versions += 1;
  return {
    ...base,
    others: Object.entries(apps).map(([id, each], index) => {
      const read = MANIFEST_OF(each.uses ?? ["files"]);
      const bundle = `${"b".repeat(60)}${String(versions).padStart(2, "0")}${index}`.slice(0, 64).padEnd(64, "b");
      const manifest = `${"a".repeat(60)}${String(versions).padStart(2, "0")}${index}`.slice(0, 64).padEnd(64, "a");
      return {
        ...template,
        id,
        title: id,
        isolate: { bundle: { hash: bundle, text: each.code ?? CODE }, manifest: { hash: manifest, text: JSON.stringify(read), read } },
      };
    }),
  };
}

interface World {
  readonly desk: HubAppsDesk;
  readonly record: { apps: string[] };
  readonly logs: { event: string; fields: Record<string, unknown> }[];
  readonly grants: Record<string, AppUse[]>;
  readonly counts: ReturnType<typeof memory>;
  shown: Record<string, string> | undefined;
  index: HubSkills;
  now: number;
  /** The apps the person removed, by the day: what the Hub apps desk is told they took out. */
  removed: Record<string, number>;
  /** A second desk over the same record, counts and files: the object after it woke again. */
  reopen(): Promise<HubAppsDesk>;
}

function memory(): { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): unknown } {
  const held = new Map<string, unknown>();
  return { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => held.delete(key) };
}

const ZERO = { aiCalls: 0, tasks: 0, journal: 0, todos: 0, facts: 0 };

/** A sandbox that hands the app the real capability object, so what the isolate would see is what the script sees; `script` is the app's code. */
function sandboxOf(script: (sylo: Capability, args: Readonly<Partial<Record<string, string>>>) => Promise<string>): AppSandbox {
  return {
    async run(_app, _tool, args, api: AppApi, signal: AbortSignal) {
      const sylo = new Capability(api);
      const stopped = new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new AppFailed("timeout")), { once: true });
      });
      try {
        return { text: await Promise.race([script(sylo, args), stopped]), report: ZERO };
      } finally {
        sylo.close();
      }
    },
  };
}

const note = (error: unknown): string => (error instanceof Error ? `${error.name}:${error.message}` : String(error));

async function worldIn(
  files: FilesWorld | undefined,
  options: {
    apps: Record<string, { code?: string; uses?: readonly AppUse[] }>;
    sandbox?: AppSandbox;
    counts?: ReturnType<typeof memory>;
    sandboxMs?: number;
    person?: string;
    faults?: AppFaults;
  },
): Promise<World> {
  const w: World = {
    desk: undefined as unknown as HubAppsDesk,
    record: { apps: Object.keys(options.apps) },
    logs: [],
    grants: {},
    counts: options.counts ?? memory(),
    shown: undefined,
    index: await indexWith(options.apps),
    now: START,
    removed: {},
    reopen: async () => {
      const desk = new HubAppsDesk(host());
      await desk.refresh();
      return desk;
    },
  };
  const pins: Record<string, { manifest: string; bundle: string }> = {};
  const host = (): HubAppsHost => ({
    index: async () => w.index,
    ready: () => true,
    listed: () => w.record.apps,
    removed: () => w.removed,
    taken: () => false,
    remove: async (ids) => {
      w.record.apps = w.record.apps.filter((app) => !ids.includes(app));
    },
    sandbox: () =>
      options.sandbox ?? workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, options.person ?? "person-a", options.sandboxMs ?? 60_000),
    ask: async () => ({ ok: true, text: "unused" }),
    grants: () => w.grants,
    shown: () => {
      w.shown ??= Object.fromEntries(w.index.others.flatMap((each) => (each.isolate === undefined ? [] : [[each.id, each.isolate.manifest.hash] as const])));
      return w.shown;
    },
    pins: () => pins,
    keepGrants: async (grants, newPins, spent) => {
      w.shown = Object.fromEntries(Object.entries(w.shown ?? {}).filter(([app]) => !spent.includes(app)));
      for (const key of Object.keys(w.grants)) {
        delete w.grants[key];
      }
      Object.assign(w.grants, Object.fromEntries(Object.entries(grants).map(([app, uses]) => [app, [...uses]])));
      for (const key of Object.keys(pins)) {
        delete pins[key];
      }
      Object.assign(pins, newPins);
      return true;
    },
    now: () => w.now,
    log: (event, fields) => w.logs.push({ event, fields }),
    counts: w.counts,
    ...(files === undefined ? {} : { files: { store: (app: string) => files.desk.filesForApp(app), owners: () => files.desk.appsWithFiles() } }),
    ...(files?.appSeal === undefined ? {} : { sealedApps: () => files.appSeal?.apps() ?? [] }),
    ...(files?.appKv === undefined ? {} : { kv: { store: files.appKv } }),
    ...(options.faults === undefined ? {} : { faults: options.faults }),
  });
  (w as { desk: HubAppsDesk }).desk = new HubAppsDesk(host());
  await w.desk.refresh();
  return w;
}

const callOf = (app: string, args: Record<string, string>, extra: { given?: NonNullable<HubAppCall["given"]>; signal?: AbortSignal } = {}) => ({
  app,
  tool: "run",
  uses: appUses,
  args,
  startTask: async () => "Started a task.",
  ...(extra.given === undefined ? {} : { given: extra.given }),
  signal: extra.signal ?? new AbortController().signal,
});

/** The rows of the Files table kept under a work key. */
const rowsOf = (fw: FilesWorld, work: string) => fw.rows.ownedBy(work);
const blobsOf = (backend: TestBackend): number => [...backend.blobs.values()].filter((blob) => blob.scope === "files").length;

const person = (fw: FilesWorld, text = "the person's tax return"): Promise<string> =>
  fw
    .files("turn:person")
    .save({ bytes: encoder.encode(text), name: "return.txt", media: "text/plain", source: { kind: "device" } } satisfies FileSave)
    .then((saved) => {
      if (!saved.ok) {
        throw new Error(saved.why);
      }
      return saved.entry.id;
    });

const usageOf = async (fw: FilesWorld, app: string) => (await fw.desk.driveUsage()).apps.find((line) => line.app === app);

describe("an app's own files through its tool", () => {
  it("puts, reads back in a second call, lists newest first, removes, and is left with nothing when it is removed and added again", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      expect(w.grants).toEqual({ alpha: ["files"] });
      const id = await w.desk.run(callOf("alpha", { op: "put", name: "first.txt", text: "hello there", type: "text/plain" }));
      expect(id).toMatch(/^f[A-Za-z0-9_-]{21}$/);
      w.now += 1000;
      await w.desk.run(callOf("alpha", { op: "put", name: "second.csv", text: "a,b\n1,2", type: "text/csv" }));
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "read", id })))).toEqual({
        name: "first.txt",
        type: "text/plain",
        size: 11,
        text: "hello there",
        at: "number",
      });
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "list" })))).toEqual([
        ["second.csv", "text/csv", 7],
        ["first.txt", "text/plain", 11],
      ]);
      expect(await w.desk.run(callOf("alpha", { op: "remove", id }))).toBe("removed");
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "list" })))).toEqual([["second.csv", "text/csv", 7]]);
      // Remove the app, then add it again: empty.
      w.record.apps = [];
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      w.record.apps = ["alpha"];
      await w.desk.refresh();
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "list" })))).toEqual([]);
    });
  });

  it("counts in the person's Drive as the app's, grows with a put and goes to nothing with Remove", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, beta: {} }, sandbox: scripted() });
      expect(await usageOf(fw, "alpha")).toBeUndefined();
      await w.desk.run(callOf("alpha", { op: "put", name: "a.txt", text: "x".repeat(300) }));
      await w.desk.run(callOf("beta", { op: "put", name: "b.txt", text: "y".repeat(50) }));
      expect(await usageOf(fw, "alpha")).toMatchObject({ app: "alpha", files: 300, count: 1 });
      await w.desk.run(callOf("alpha", { op: "put", name: "c.txt", text: "z".repeat(200) }));
      expect(await usageOf(fw, "alpha")).toMatchObject({ files: 500, count: 2 });
      w.record.apps = ["beta"];
      await w.desk.refresh();
      expect(await usageOf(fw, "alpha")).toBeUndefined();
      expect(await usageOf(fw, "beta")).toMatchObject({ files: 50, count: 1 });
    });
  });

  it("files.cross-app: another app's id and a random id are both not_found, by one lookup each, and malformed ids too", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, beta: {} }, sandbox: scripted() });
      const alphas = await w.desk.run(callOf("alpha", { op: "put", name: "secret.txt", text: MARKER }));
      const spy = vi.spyOn(fw.rows, "get");
      const reads = async (id: string): Promise<{ answer: string; lookups: number }> => {
        spy.mockClear();
        const answer = await w.desk.run(callOf("beta", { op: "read", id }));
        return { answer, lookups: spy.mock.calls.length };
      };
      const other = await reads(alphas);
      const random = await reads(newFileId());
      const malformed = await reads("not an id");
      const long = await reads("f".repeat(5000));
      expect(other.answer).toBe("SyloError:not_found");
      expect(random.answer).toBe("SyloError:not_found");
      expect(malformed.answer).toBe("SyloError:not_found");
      expect(long.answer).toBe("SyloError:not_found");
      expect(other.lookups).toBeGreaterThan(0);
      expect(random.lookups).toBe(other.lookups);
      expect(malformed.lookups).toBe(other.lookups);
      expect(long.lookups).toBe(other.lookups);
      // Remove answers the same way, and removes nothing of the other's.
      spy.mockClear();
      expect(await w.desk.run(callOf("beta", { op: "remove", id: alphas }))).toBe("SyloError:not_found");
      const removeLookups = spy.mock.calls.length;
      spy.mockClear();
      expect(await w.desk.run(callOf("beta", { op: "remove", id: newFileId() }))).toBe("SyloError:not_found");
      expect(spy.mock.calls.length).toBe(removeLookups);
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "read", id: alphas }))).text).toBe(MARKER);
      expect(JSON.parse(await w.desk.run(callOf("beta", { op: "list" })))).toEqual([]);
      spy.mockRestore();
    });
  });

  it("files.person-unreachable: an app cannot read, list or remove the person's file, and the person's own work does not list the app's", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const theirs = await person(fw);
      expect(await w.desk.run(callOf("alpha", { op: "read", id: theirs }))).toBe("SyloError:not_found");
      expect(await w.desk.run(callOf("alpha", { op: "remove", id: theirs }))).toBe("SyloError:not_found");
      expect(await w.desk.run(callOf("alpha", { op: "list" }))).toBe("[]");
      const mine = await w.desk.run(callOf("alpha", { op: "put", name: "mine.txt", text: "app's own" }));
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "list" })))).toEqual([["mine.txt", "text/plain", 9]]);
      // The person's turn lists, finds, digs and opens the files they keep, never the app's own.
      const turn = fw.files("turn:person", true);
      expect((await turn.list({ limit: 50 })).map((each) => each.name)).toEqual(["return.txt"]);
      expect(await turn.info(mine)).toBeUndefined();
      expect(await turn.open(mine)).toBeUndefined();
      expect(await turn.read(mine, 0, 10)).toBeUndefined();
      expect(await turn.byDigest(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode("app's own"))), 9)).toBeUndefined();
      // The person's file is still there, and the Drive's own wire list shows both.
      expect(await turn.info(theirs)).toBeDefined();
      expect(fw.rows.get(theirs)?.work).toBe("turn:person");
    });
  });

  it("files.work-key-guard: no work of the person's can be given an app's key, and an app's id must be a Hub id", async () => {
    await inWorld(async (fw) => {
      expect(() => fw.desk.filesFor({ key: "app:x", owners: () => true })).toThrow();
      expect(() => fw.desk.filesFor({ key: "app:alpha", owners: () => false })).toThrow();
      expect(() => fw.desk.filesFor({ key: "turn:1", owners: () => true, caps: { files: 9999, bytes: 1 } })).toThrow();
      expect(() => fw.desk.filesForApp("Not An App!")).toThrow();
      expect(() => fw.desk.filesForApp("")).toThrow();
      expect(() => fw.desk.filesFor({ key: "turn:1", owners: () => true })).not.toThrow();
    });
  });
});

describe("what a call is handed", () => {
  it("files.given-only: a flag that says file hands one file to that call, which reads it; a second call is handed nothing and cannot read it", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const theirs = await person(fw, MARKER);
      const given = (id: string) => fw.files("turn:person", true).open(id);
      const handed = JSON.parse(await w.desk.run(callOf("alpha", { op: "given", doc: theirs }, { given })));
      expect(handed).toEqual([{ id: theirs, name: "return.txt", type: "text/plain", size: MARKER.length }]);
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "read", id: theirs, doc: theirs }, { given }))).text).toBe(MARKER);
      // The same id in a later call without the flag: nothing is handed, and it is not the app's.
      expect(await w.desk.run(callOf("alpha", { op: "given" }, { given }))).toBe("[]");
      expect(await w.desk.run(callOf("alpha", { op: "read", id: theirs }, { given }))).toBe("SyloError:not_found");
      // Nothing of it was kept in the app's folder.
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });

  it("files.given-calling-work: a file the calling work cannot read fails the call as a bad flag before the app runs", async () => {
    await inWorld(async (fw) => {
      let ran = 0;
      const sandbox = sandboxOf(async () => {
        ran += 1;
        return "ran";
      });
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox });
      const theirs = await person(fw);
      // A task that kept nothing of its own reads nothing of the person's: its work is not an owner.
      const task = fw.files("run:task-1", false);
      const given = async (id: string) => {
        try {
          return (await task.info(id)) === undefined ? undefined : await task.open(id);
        } catch {
          return undefined;
        }
      };
      await expect(w.desk.run(callOf("alpha", { doc: theirs }, { given }))).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
      await expect(w.desk.run(callOf("alpha", { doc: "no such file" }, { given }))).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
      // A host with no files hands nothing either.
      await expect(w.desk.run(callOf("alpha", { doc: theirs }))).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
      expect(ran).toBe(0);
      // The task's own file is handed to it.
      const own = await task.save({ bytes: encoder.encode("task's"), name: "t.txt", media: "text/plain", source: { kind: "output" } });
      expect(own.ok).toBe(true);
      expect(await w.desk.run(callOf("alpha", { doc: own.ok ? own.entry.id : "" }, { given }))).toBe("ran");
      expect(ran).toBe(1);
    });
  });

  it("an app's own file is never handed to another app through the person's work", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, beta: {} }, sandbox: scripted() });
      const alphas = await w.desk.run(callOf("alpha", { op: "put", name: "a.txt", text: MARKER }));
      const turn = fw.files("turn:person", true);
      const given = async (id: string) => (await turn.info(id)) && turn.open(id);
      await expect(w.desk.run(callOf("beta", { op: "given", doc: alphas }, { given }))).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
    });
  });

  it("counts what it is handed against the bytes a call may read", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const entry: FileEntry = {
        id: "f".padEnd(22, "a"),
        name: "big.bin",
        media: "application/octet-stream",
        size: MAX_FILE_READ_BYTES + 1,
        sha256: new Uint8Array(32),
        source: { kind: "device" },
        at: 1,
        waiting: false,
        words: false,
      };
      const given = async () => ({ entry, bytes: new Uint8Array(MAX_FILE_READ_BYTES + 1) });
      await expect(w.desk.run(callOf("alpha", { op: "given", doc: "x" }, { given }))).rejects.toMatchObject({ error: { code: "invalid_flag_value" } });
    });
  });
});

describe("what a call keeps", () => {
  it("files.commit-on-success: a call that throws, times out or is stopped leaves no row and no blob; one that answers keeps its file", async () => {
    await inWorld(async (fw) => {
      let script: (sylo: Capability) => Promise<string> = async () => "";
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: sandboxOf((sylo) => script(sylo)), sandboxMs: 10_000 });
      const baseline = blobsOf(fw.backend);
      script = async (sylo) => {
        await sylo.files?.put(encoder.encode("lost"), { name: "thrown.txt" });
        throw new Error("boom");
      };
      await expect(w.desk.run(callOf("alpha", {}))).rejects.toBeDefined();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(blobsOf(fw.backend)).toBe(baseline);
      // The person stopped the call.
      const stop = new AbortController();
      script = async (sylo) => {
        await sylo.files?.put(encoder.encode("stopped"), { name: "stopped.txt" });
        return new Promise<string>(() => undefined);
      };
      const stopped = w.desk.run(callOf("alpha", {}, { signal: stop.signal }));
      await vi.waitFor(() => expect(fw.rows.ownedBy("app:alpha").length).toBe(1));
      stop.abort();
      await expect(stopped).rejects.toBeDefined();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(blobsOf(fw.backend)).toBe(baseline);
      // The two puts that were not kept leave no trace, and a put that answers is kept.
      script = async (sylo) => (await sylo.files?.put(encoder.encode("kept"), { name: "kept.txt" })) ?? "";
      await w.desk.run(callOf("alpha", {}));
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
      expect(blobsOf(fw.backend)).toBe(baseline + 1);
    });
  });

  it("files.commit-on-success: a put that races Remove leaves nothing", async () => {
    await inWorld(async (fw) => {
      const gate: { release: () => void } = { release: () => undefined };
      const held = new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      let started = 0;
      const sandbox = sandboxOf(async (sylo) => {
        await sylo.files?.put(encoder.encode("racing"), { name: "racing.txt" });
        started += 1;
        await held;
        // The app was removed while the call was held: its late put is refused too.
        await sylo.files?.put(encoder.encode("late"), { name: "late.txt" }).catch(() => undefined);
        return "answered";
      });
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox });
      const baseline = blobsOf(fw.backend);
      const call = w.desk.run(callOf("alpha", {}));
      await vi.waitFor(() => expect(started).toBe(1));
      w.record.apps = [];
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      gate.release();
      expect(await call).toBe("answered");
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(blobsOf(fw.backend)).toBe(baseline);
      expect(await usageOf(fw, "alpha")).toBeUndefined();
    });
  });

  it("an update of the app while the call runs keeps none of the call's files", async () => {
    await inWorld(async (fw) => {
      const gate: { release: () => void } = { release: () => undefined };
      const held = new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      let started = 0;
      const sandbox = sandboxOf(async (sylo) => {
        await sylo.files?.put(encoder.encode("old version"), { name: "old.txt" });
        started += 1;
        await held;
        return "answered";
      });
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox });
      const call = w.desk.run(callOf("alpha", {}));
      await vi.waitFor(() => expect(started).toBe(1));
      w.index = await indexWith({ alpha: { code: `${CODE}\n// a new version` } });
      // The new version asks for the same, so it takes the pin: the call that began before runs the old code.
      await w.desk.refresh();
      gate.release();
      expect(await call).toBe("answered");
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });

  it("files.uninstall-wipes: Remove deletes every row and blob of the app and none of another's, and the Drive's line goes to nothing", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, beta: {} }, sandbox: scripted() });
      const theirs = await person(fw);
      await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      await w.desk.run(callOf("alpha", { op: "put", name: "a2.txt", text: "two" }));
      const betas = await w.desk.run(callOf("beta", { op: "put", name: "b1.txt", text: "three" }));
      const blobs = blobsOf(fw.backend);
      w.record.apps = ["beta"];
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(rowsOf(fw, "app:beta")).toHaveLength(1);
      expect(fw.rows.get(theirs)).toBeDefined();
      expect(blobsOf(fw.backend)).toBe(blobs - 2);
      expect(await usageOf(fw, "alpha")).toBeUndefined();
      expect(JSON.parse(await w.desk.run(callOf("beta", { op: "read", id: betas }))).text).toBe("three");
      expect(w.logs.some((each) => each.event === "hubapp.files" && each.fields.outcome === "wiped" && each.fields.app === "alpha")).toBe(true);
    });
  });

  it("finds files an earlier wipe could not delete (no key) and deletes them on a later pass", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      fw.granted = false;
      w.record.apps = [];
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
      expect(w.logs.some((each) => each.event === "hubapp.files" && each.fields.left === 1)).toBe(true);
      fw.granted = true;
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });

  it("a withdrawn app's files go with it", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      w.index = { ...w.index, others: [], withdrawn: [{ entry: "alpha", why: "security", hash: "a".repeat(64) } as never] };
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(w.record.apps).toEqual([]);
    });
  });
});

describe("Save its files to Drive and Clear (the apps spec, rules 17 and 18)", () => {
  it("keepFiles hands the app's rows to the person with no bytes sent, and the Remove that follows finds nothing to wipe", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, beta: {} }, sandbox: scripted() });
      const mine = await person(fw);
      const one = await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      await w.desk.run(callOf("alpha", { op: "put", name: "a2.txt", text: "two" }));
      const betas = await w.desk.run(callOf("beta", { op: "put", name: "b1.txt", text: "three" }));
      const blobs = blobsOf(fw.backend);
      expect(await w.desk.keepFiles("alpha")).toBe("done");
      expect(blobsOf(fw.backend)).toBe(blobs);
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(fw.rows.get(one)).toMatchObject({ work: undefined, app: undefined, fromApp: "alpha" });
      expect(fw.rows.get(mine)?.fromApp).toBeUndefined();
      expect(rowsOf(fw, "app:beta")).toHaveLength(1);
      expect(fw.rows.get(betas)?.fromApp).toBeUndefined();
      expect(await usageOf(fw, "alpha")).toBeUndefined();
      expect(w.logs.some((each) => each.event === "hubapp.files" && each.fields.outcome === "kept" && each.fields.files === 2)).toBe(true);
      // The removal that follows deletes nothing the person was given.
      w.record.apps = ["beta"];
      await w.desk.refresh();
      expect(fw.rows.get(one)).toBeDefined();
      expect(blobsOf(fw.backend)).toBe(blobs);
    });
  });

  it("keepFiles answers unavailable, not done, when the copy of an app-sealed file fails, and the app's file and key stay", async () => {
    await inWorld(
      async (fw) => {
        const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
        await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
        const upload = fw.host.backend.putBlob;
        (fw.host.backend as { putBlob: typeof upload }).putBlob = () => Promise.resolve({ ok: false, status: 503, code: "unavailable" });
        expect(await w.desk.keepFiles("alpha")).toBe("unavailable");
        expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
        expect(fw.appSeal?.hasKey("alpha")).toBe(true);
        // Once the backend answers, the same call hands the file over.
        (fw.host.backend as { putBlob: typeof upload }).putBlob = upload;
        expect(await w.desk.keepFiles("alpha")).toBe("done");
        expect(rowsOf(fw, "app:alpha")).toEqual([]);
      },
      { appSealed: true },
    );
  });

  it("an app's key record whose app has no rows left and is not listed is retired by the next pass, though nothing else of it stands", async () => {
    await inWorld(
      async (fw) => {
        // Only beta runs now; alpha was removed in an earlier life of the object, which left its key (a Clear that was cut short, say) and no row of any kind.
        const w = await worldIn(fw, { apps: { beta: {} }, sandbox: scripted() });
        const seal = fw.appSeal as NonNullable<typeof fw.appSeal>;
        for (const app of ["alpha", "beta"]) {
          seal.seal(app, fileBlobContext("blob-of-the-key-test"), encoder.encode("x"));
        }
        expect(seal.apps()).toEqual(["alpha", "beta"]);
        await w.desk.refresh();
        expect(seal.apps()).toEqual(["beta"]);
      },
      { appSealed: true },
    );
  });

  it("keepFiles of a withdrawn app is not_found and the withdrawal wipes every row", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const id = await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      // Not listed, and removed by the person: each is not_found, and nothing moves.
      expect(await w.desk.keepFiles("nope")).toBe("not_found");
      w.removed = { alpha: w.now };
      expect(await w.desk.keepFiles("alpha")).toBe("not_found");
      expect(fw.rows.get(id)).toMatchObject({ work: "app:alpha" });
    });
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { gone: {} }, sandbox: scripted() });
      const id = await w.desk.run(callOf("gone", { op: "put", name: "g1.txt", text: "two" }));
      w.index = { ...w.index, others: [], withdrawn: [{ entry: "gone", why: "security", hash: "a".repeat(64) } as never] };
      expect(await w.desk.keepFiles("gone")).toBe("not_found");
      expect(fw.rows.get(id)).toMatchObject({ work: "app:gone" });
      await w.desk.refresh();
      expect(fw.rows.get(id)).toBeUndefined();
      expect(rowsOf(fw, "app:gone")).toEqual([]);
    });
  });

  it("#withdraw never moves a row to the person", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      await w.desk.run(callOf("alpha", { op: "put", name: "a2.txt", text: "two" }));
      w.index = { ...w.index, others: [], withdrawn: [{ entry: "alpha", why: "security", hash: "a".repeat(64) } as never] };
      await w.desk.refresh();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(fw.storage.sql.exec("SELECT count(*) AS n FROM files").one().n).toBe(0);
      expect(w.logs.some((each) => each.event === "hubapp.files" && each.fields.outcome === "kept")).toBe(false);
    });
  });

  it("clear deletes the app's kv items, file rows and piece blobs, and the app stays listed", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, beta: {} }, sandbox: scripted() });
      const mine = await person(fw);
      await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      await w.desk.run(callOf("alpha", { op: "put", name: "a2.txt", text: "two" }));
      await w.desk.run(callOf("beta", { op: "put", name: "b1.txt", text: "three" }));
      const blobs = blobsOf(fw.backend);
      expect(await w.desk.clear("nope")).toBe("not_found");
      expect(await w.desk.clear("alpha")).toBe("done");
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(blobsOf(fw.backend)).toBe(blobs - 2);
      expect(rowsOf(fw, "app:beta")).toHaveLength(1);
      expect(fw.rows.get(mine)).toBeDefined();
      expect(await usageOf(fw, "alpha")).toBeUndefined();
      // The app stays listed and starts empty: it can keep a file again.
      expect(w.record.apps).toEqual(["alpha", "beta"]);
      expect(w.desk.installed().map((each) => each.id)).toContain("alpha");
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "again.txt", text: "x" }))).toMatch(/^f/);
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
    });
  });

  it("clear says unavailable when a file could not be deleted now, and a later clear finishes it", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      await w.desk.run(callOf("alpha", { op: "put", name: "a1.txt", text: "one" }));
      fw.granted = false;
      expect(await w.desk.clear("alpha")).toBe("unavailable");
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
      fw.granted = true;
      expect(await w.desk.clear("alpha")).toBe("done");
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });
});

describe("what an app is told when it is refused", () => {
  it("files.quota: a file over 10 MiB is too_large, the 9th put of a call is rate_limited, and the call goes on", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, {
        apps: { alpha: {} },
        sandbox: sandboxOf(async (sylo) => {
          const files = sylo.files;
          const out: string[] = [];
          const tried = async (bytes: Uint8Array) => {
            try {
              await files?.put(bytes, { name: "f.bin" });
              out.push("ok");
            } catch (error) {
              out.push(note(error));
            }
          };
          await tried(new Uint8Array(MAX_FILE_BYTES + 1));
          await tried(new Uint8Array(1000));
          for (let n = 0; n < MAX_FILE_PUTS; n++) {
            await tried(encoder.encode(`small ${n}`));
          }
          return out.join(" ");
        }),
      });
      const answer = (await w.desk.run(callOf("alpha", {}))).split(" ");
      expect(answer.slice(0, 2)).toEqual(["SyloError:too_large", "ok"]);
      expect(answer.slice(2)).toEqual([...Array(MAX_FILE_PUTS - 1).fill("ok"), "SyloError:rate_limited"]);
      expect(w.logs.filter((each) => each.event === "hubapp.run").every((each) => each.fields.ok === true)).toBe(true);
    });
  });

  it("files.quota: the 1001st file and the byte past 1 GiB are drive_full", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      // 999 rows the table counts, then the real puts: the 1000th fits and the 1001st does not.
      for (let n = 0; n < APP_FILES_MAX - 1; n++) {
        fw.rows.putStored(
          { id: `fill${String(n).padStart(17, "0")}`, at: 1, bytes: 1, sealed: new Uint8Array(1), work: "app:alpha", class: "files", app: "alpha" },
          [],
        );
      }
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "last.txt", text: "fits" }))).toMatch(/^f/);
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "over.txt", text: "no room" }))).toBe("SyloError:drive_full");
      for (const row of fw.rows.ownedBy("app:alpha")) {
        fw.rows.remove(row.id);
      }
      // The bytes: one row that holds all but 10 bytes of a GiB.
      fw.rows.putStored(
        { id: "bigfill".padEnd(22, "0"), at: 1, bytes: APP_FILES_BYTES - 10, sealed: new Uint8Array(1), work: "app:alpha", class: "files", app: "alpha" },
        [],
      );
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "ten.txt", text: "1234567890" }))).toMatch(/^f/);
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "one.txt", text: "1" }))).toBe("SyloError:drive_full");
    });
  });

  it("task-cap.rate-limited: a call's count is rate_limited (above) and never the app's room: a full app room is drive_full of the app, a full Drive is drive_full of the Drive, a big file is too_large with the file's limit", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const detail = async (name: string, text: string): Promise<unknown> => JSON.parse(await w.desk.run(callOf("alpha", { op: "detail", name, text })));
      // The app's own room: all of its 1000 files are there.
      for (let n = 0; n < APP_FILES_MAX; n++) {
        fw.rows.putStored(
          { id: `fill${String(n).padStart(17, "0")}`, at: 1, bytes: 1, sealed: new Uint8Array(1), work: "app:alpha", class: "files", app: "alpha" },
          [],
        );
      }
      expect(await detail("over.txt", "no room")).toEqual({ message: "drive_full", code: "drive_full", where: "app", limit: null });
      for (const row of fw.rows.ownedBy("app:alpha")) {
        fw.rows.remove(row.id);
      }
      // The Drive's: the person's storage has no room for it.
      fw.backend.blobQuota = [...fw.backend.blobs.values()].reduce((sum, blob) => sum + blob.envelope.length, 0) + 100;
      expect(await detail("big.bin", "x".repeat(5000))).toEqual({ message: "drive_full", code: "drive_full", where: "drive", limit: null });
      fw.backend.blobQuota = undefined;
      // One item past its limit says the item's limit and nothing of the Drive.
      expect(await detail("huge.bin", "x".repeat(MAX_FILE_BYTES + 1))).toEqual({ message: "too_large", code: "too_large", where: null, limit: MAX_FILE_BYTES });
    });
  });

  it("files.fault-injected: a queued staging fault is answered by the desk before the files path is touched, nothing is kept, and the next put goes on", async () => {
    await inWorld(async (fw) => {
      const faults = new AppFaults();
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted(), faults });
      faults.arm("alpha", refusalOf("full"), 1);
      const detail = async (name: string): Promise<unknown> => JSON.parse(await w.desk.run(callOf("alpha", { op: "detail", name, text: "notes" })));
      expect(await detail("one.txt")).toEqual({ message: "drive_full", code: "drive_full", where: "drive", limit: null });
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
      expect(faults.pending("alpha")).toBe(0);
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "two.txt", text: "notes" }))).toMatch(/^f/);
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
    });
  });

  it("files.quota: the person's full Drive is drive_full, and nothing of the refused put stays", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const baseline = blobsOf(fw.backend);
      fw.backend.blobQuota = [...fw.backend.blobs.values()].reduce((sum, blob) => sum + blob.envelope.length, 0) + 100;
      expect(await w.desk.run(callOf("alpha", { op: "put", name: "big.bin", text: "x".repeat(5000) }))).toBe("SyloError:drive_full");
      expect(blobsOf(fw.backend)).toBe(baseline);
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });

  it("files.no-keys: without a files key every call is unavailable and nothing is written; an app that did not ask for files has no sylo.files", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {}, plain: { uses: ["kv"] } }, sandbox: scripted() });
      const id = await w.desk.run(callOf("alpha", { op: "put", name: "a.txt", text: "kept" }));
      // No sub-intent of `files` is held: what needs the backend (a put, the bytes of a file, a removal) is unavailable, and nothing is written.
      fw.granted = false;
      for (const op of ["put", "read", "remove"]) {
        expect(await w.desk.run(callOf("alpha", { op, id, name: "b.txt", text: "no" }))).toBe("SyloError:unavailable");
      }
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
      // The app did not ask for files: the capability has none.
      fw.granted = true;
      expect(await w.desk.run(callOf("plain", { op: "has" }))).toBe("false");
      expect(await w.desk.run(callOf("alpha", { op: "has" }))).toBe("true");
    });
  });

  it("is unavailable where this Sylo keeps no Files, and the run does not count against the app", async () => {
    const w = await worldIn(undefined, { apps: { alpha: {} }, sandbox: scripted() });
    expect(await w.desk.run(callOf("alpha", { op: "put", name: "a.txt", text: "x" }))).toBe("SyloError:unavailable");
    expect(await w.desk.run(callOf("alpha", { op: "list" }))).toBe("SyloError:unavailable");
    expect(w.desk.status().alpha?.state).toBe("running");
  });

  it("keeps a text kind the app names for text, and anything a browser would run or draw as a download", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      const listed = async (name: string, text: string, type: string) => {
        await w.desk.run(callOf("alpha", { op: "put", name, text, type }));
        return (JSON.parse(await w.desk.run(callOf("alpha", { op: "list" }))) as [string, string, number][]).find((each) => each[0] === name)?.[1];
      };
      expect(await listed("a.md", "# title", "text/markdown")).toBe("text/markdown");
      expect(await listed("a.json", '{"a":1}', "application/json")).toBe("application/json");
      expect(await listed("page.html", ["<html>", "<body>page</body>", "</html>"].join(""), "text/html")).toBe("application/octet-stream");
      expect(await listed("pic.svg", '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', "image/svg+xml")).toBe("application/octet-stream");
      expect(await listed("liar.txt", "<!DOCTYPE html><html></html>", "text/plain")).toBe("application/octet-stream");
      expect(await listed("any.bin", "plain words", "application/x-evil")).toBe("text/plain");
    });
  });

  it("takes a buffer as well as an array, and refuses what is neither or a name that is no name, as a bug in the app", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandbox: scripted() });
      expect(await w.desk.run(callOf("alpha", { op: "buffer" }))).toMatch(/^f/);
      for (const op of ["string", "noname", "badtype"]) {
        await expect(w.desk.run(callOf("alpha", { op }))).rejects.toBeDefined();
      }
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
    });
  });
});

describe("the log and the store", () => {
  it("files.sealed: a planted name, type and bytes reach no log line, and the log holds counts", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { "price-watch": {} }, sandbox: scripted() });
      const id = await w.desk.run(callOf("price-watch", { op: "put", name: `${MARKER}.txt`, text: MARKER, type: "text/plain" }));
      await w.desk.run(callOf("price-watch", { op: "read", id }));
      expect(JSON.stringify(w.logs)).not.toContain(MARKER);
      expect(JSON.stringify(w.logs)).not.toContain(id);
      expect(JSON.stringify(fw.logged)).not.toContain(MARKER);
      const logged = w.logs.filter((each) => each.event === "hubapp.files").map((each) => each.fields);
      expect(logged[0]).toEqual({ app: "price-watch", puts: 1, reads: 0, removes: 0, bytesIn: MARKER.length, bytesOut: 0, outcome: "committed" });
      expect(logged[1]).toMatchObject({ app: "price-watch", puts: 0, reads: 1, bytesOut: MARKER.length });
    });
  });
});

describe("one tool call's files, against a store of its own", () => {
  /** A store held in memory, with a put the test can hold open. */
  function fakeStore(): AppFilesStore & { puts: string[]; removed: string[]; moved: number; hold: Promise<void> | undefined } {
    const kept = new Map<string, { name: string; media: string; bytes: Uint8Array }>();
    const store = {
      puts: [] as string[],
      removed: [] as string[],
      moved: 0,
      hold: undefined as Promise<void> | undefined,
      async put(bytes: Uint8Array, name: string, media: string): Promise<StoredPut> {
        await store.hold;
        const id = `f${String(store.puts.length).padStart(21, "0")}`;
        store.puts.push(id);
        kept.set(id, { name, media, bytes });
        return { ok: true, file: { id, name, media, size: bytes.length, at: 1 } };
      },
      async read(id: string, room: number): Promise<StoredRead> {
        const held = kept.get(id);
        if (held === undefined) {
          return { ok: false, why: "not_found" };
        }
        return held.bytes.length > room
          ? { ok: false, why: "too_large" }
          : { ok: true, file: { id, name: held.name, media: held.media, size: held.bytes.length, at: 1 }, bytes: held.bytes };
      },
      async list() {
        return { ok: true as const, files: [] };
      },
      async remove(id: string) {
        store.removed.push(id);
        return kept.delete(id) ? ("removed" as const) : ("not_found" as const);
      },
      async wipe() {
        const gone = kept.size;
        kept.clear();
        return { gone, left: 0 };
      },
      async keep() {
        const moved = kept.size;
        kept.clear();
        store.moved += moved;
        return moved;
      },
    };
    return store;
  }

  function deskOver(store: AppFilesStore) {
    let given = 0;
    const chain = new Map<string, Promise<unknown>>();
    const locked = async <T>(app: string, task: () => Promise<T> | T): Promise<T> => {
      const run = (chain.get(app) ?? Promise.resolve()).then(task, task);
      chain.set(
        app,
        run.catch(() => undefined),
      );
      return run;
    };
    const desk = new AppFilesDesk(
      {
        store: () => store,
        owners: () => [],
        now: () => 0,
        log: () => undefined,
        take: () => true,
        give: (_app, count) => {
          given += count;
        },
      },
      locked,
    );
    return { desk, given: () => given };
  }

  it("a put whose file lands after a wipe began is deleted by the call, and the app is told unavailable", async () => {
    const store = fakeStore();
    const { desk } = deskOver(store);
    let release: () => void = () => undefined;
    store.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = desk.forCall("alpha", () => true, new Map());
    const put = call.put(encoder.encode("late"), { name: "late.txt" }).catch((error: unknown) => error);
    await desk.wipe("alpha");
    release();
    const result = await put;
    expect(result).toBeInstanceOf(SyloError);
    expect((result as SyloError).code).toBe("unavailable");
    expect(store.removed).toEqual(store.puts);
  });

  it("a put begun before keep commits nothing", async () => {
    const store = fakeStore();
    const { desk } = deskOver(store);
    let release: () => void = () => undefined;
    store.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = desk.forCall("alpha", () => true, new Map());
    const put = call.put(encoder.encode("late"), { name: "late.txt" }).catch((error: unknown) => error);
    expect(await desk.keep("alpha")).toBe(0);
    release();
    const result = await put;
    expect(result).toBeInstanceOf(SyloError);
    expect((result as SyloError).code).toBe("unavailable");
    // The file that landed after the hand-over is deleted by the call, not kept and not handed to the person.
    expect(store.removed).toEqual(store.puts);
    expect(store.moved).toBe(0);
  });

  it("a put begun before clear commits nothing", async () => {
    const store = fakeStore();
    const { desk } = deskOver(store);
    let release: () => void = () => undefined;
    store.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = desk.forCall("alpha", () => true, new Map());
    const put = call.put(encoder.encode("late"), { name: "late.txt" }).catch((error: unknown) => error);
    await desk.wipe("alpha");
    release();
    expect((await put) as SyloError).toMatchObject({ code: "unavailable" });
    expect(store.removed).toEqual(store.puts);
  });

  it("keep hands over what the app holds, once, and logs the count and no name", async () => {
    const store = fakeStore();
    const logs: { event: string; fields: Record<string, unknown> }[] = [];
    const chain = new Map<string, Promise<unknown>>();
    const desk = new AppFilesDesk(
      { store: () => store, owners: () => [], now: () => 0, log: (event, fields) => logs.push({ event, fields }), take: () => true, give: () => undefined },
      async (app, task) => {
        const run = (chain.get(app) ?? Promise.resolve()).then(task, task);
        chain.set(
          app,
          run.catch(() => undefined),
        );
        return run;
      },
    );
    const call = desk.forCall("alpha", () => true, new Map());
    await call.put(encoder.encode("one"), { name: "secret-name.txt" });
    await call.put(encoder.encode("two"), { name: "other.txt" });
    await call.commit();
    expect(await desk.keep("alpha")).toBe(2);
    expect(logs.filter((each) => each.event === "hubapp.files").some((each) => each.fields.outcome === "kept" && each.fields.files === 2)).toBe(true);
    expect(JSON.stringify(logs)).not.toContain("secret-name");
  });

  it("a put that lands after the call ended is deleted by itself", async () => {
    const store = fakeStore();
    const { desk, given } = deskOver(store);
    let release: () => void = () => undefined;
    store.hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = desk.forCall("alpha", () => true, new Map());
    const put = call.put(encoder.encode("late"), { name: "late.txt" }).catch((error: unknown) => error);
    await call.commit();
    release();
    expect(await put).toBeInstanceOf(SyloError);
    expect(store.removed).toEqual(store.puts);
    expect(given()).toBe(1);
  });

  it("reads of one call take turns and stop at the bytes a call may read", async () => {
    const store = fakeStore();
    const { desk } = deskOver(store);
    const big = new Uint8Array(MAX_FILE_BYTES);
    const ids: string[] = [];
    const putter = desk.forCall("alpha", () => true, new Map());
    for (let n = 0; n < 4; n++) {
      ids.push(await putter.put(big, { name: `big${n}.bin` }));
    }
    const call = desk.forCall("alpha", () => true, new Map());
    const results = await Promise.allSettled(ids.map((id) => call.read(id)));
    expect(results.filter((each) => each.status === "fulfilled")).toHaveLength(3);
    const refused = results.find((each) => each.status === "rejected");
    expect((refused as PromiseRejectedResult).reason).toMatchObject({ code: "too_large" });
  });
});

describe("mediaOf", () => {
  it("finds a type from the bytes, and takes the app's word only for plain text kinds", () => {
    expect(mediaOf(encoder.encode("%PDF-1.7 x"), "text/html")).toBe("application/pdf");
    expect(mediaOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]), undefined)).toBe("image/png");
    expect(mediaOf(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "text/plain")).toBe("image/jpeg");
    expect(mediaOf(new Uint8Array([0, 1, 2, 3]), "text/plain")).toBe("application/octet-stream");
    expect(mediaOf(encoder.encode("a,b"), "text/csv; charset=utf-8")).toBe("text/csv");
    expect(mediaOf(encoder.encode("a,b"), "text/html")).toBe("text/plain");
    expect(mediaOf(encoder.encode("  <SVG/>"), "text/plain")).toBe("application/octet-stream");
    expect(mediaOf(encoder.encode(""), undefined)).toBe("text/plain");
  });
});

describe("with a real isolate", () => {
  it("carries bytes over the RPC both ways: a put, a read back in a second call, a list, a removal, and a buffer", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} } });
      const id = await w.desk.run(callOf("alpha", { op: "put", name: "note.txt", text: "héllo wörld", type: "text/plain" }));
      expect(id).toMatch(/^f/);
      const read = JSON.parse(await w.desk.run(callOf("alpha", { op: "read", id })));
      expect(read).toEqual({ name: "note.txt", type: "text/plain", size: encoder.encode("héllo wörld").length, text: "héllo wörld", at: "number" });
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "list" })))).toEqual([["note.txt", "text/plain", read.size]]);
      const buffered = await w.desk.run(callOf("alpha", { op: "put-buffer", name: "buf.txt", text: "from a buffer" }));
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "read", id: buffered }))).text).toBe("from a buffer");
      expect(await w.desk.run(callOf("alpha", { op: "remove", id }))).toBe("removed");
      expect(await w.desk.run(callOf("alpha", { op: "read", id }))).toBe("SyloError:not_found");
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
      expect(rowsOf(fw, "app:alpha")).toHaveLength(1);
    });
  });

  it("a call that hangs after a put is stopped and keeps nothing of it", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} }, sandboxMs: 400 });
      await expect(w.desk.run(callOf("alpha", { op: "put-then-hang", name: "hung.txt", text: "lost" }))).rejects.toBeDefined();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });

  it("is handed a person's file by a flag over the RPC, and put-then-throw keeps nothing", async () => {
    await inWorld(async (fw) => {
      const w = await worldIn(fw, { apps: { alpha: {} } });
      const theirs = await person(fw, "handed over");
      const given = (id: string) => fw.files("turn:person", true).open(id);
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "given", doc: theirs }, { given })))).toEqual([
        { id: theirs, name: "return.txt", type: "text/plain", size: 11 },
      ]);
      expect(JSON.parse(await w.desk.run(callOf("alpha", { op: "read", id: theirs, doc: theirs }, { given }))).text).toBe("handed over");
      expect(await w.desk.run(callOf("alpha", { op: "read", id: theirs }))).toBe("SyloError:not_found");
      await expect(w.desk.run(callOf("alpha", { op: "put-then-throw", name: "t.txt", text: "gone" }))).rejects.toBeDefined();
      expect(rowsOf(fw, "app:alpha")).toEqual([]);
    });
  });
});

/** The scripted app: what `CODE` does, written against the real capability so the tests need no isolate. */
/** A put's refusal as the app can read it: its message and the own properties beside it. */
async function putDetailed(files: NonNullable<Capability["files"]>, text: Uint8Array, name: string | undefined): Promise<string> {
  try {
    return await files.put(text, { name });
  } catch (error) {
    if (error instanceof SyloError) {
      return JSON.stringify({ message: error.message, code: error.code, where: error.where ?? null, limit: error.limit ?? null });
    }
    throw error;
  }
}

function scripted(): AppSandbox {
  return sandboxOf(async (sylo, args) => {
    const files = sylo.files;
    if (args.op === "has") {
      return String(files !== undefined);
    }
    if (files === undefined) {
      throw new Error("the app did not ask for files");
    }
    const text = encoder.encode(args.text ?? "");
    try {
      switch (args.op) {
        case "put":
          return await files.put(text, { name: args.name, type: args.type });
        case "detail":
          return await putDetailed(files, text, args.name);
        case "buffer":
          return await files.put(encoder.encode("from a buffer").buffer, { name: "b.txt" });
        case "string":
          return await files.put("text" as unknown as Uint8Array, { name: "ok.txt" });
        case "noname":
          return await files.put(text, { name: "   " });
        case "badtype":
          return await files.put(text, { name: "ok.txt", type: 7 as never });
        case "read": {
          const read = await files.read(args.id);
          return JSON.stringify({ name: read.name, type: read.type, size: read.size, text: decoder.decode(read.bytes), at: typeof read.at });
        }
        case "list":
          return JSON.stringify((await files.list()).map((each) => [each.name, each.type, each.size]));
        case "remove":
          await files.remove(args.id);
          return "removed";
        case "given":
          return JSON.stringify(await files.given());
        case "put-then-hang":
          await files.put(text, { name: args.name });
          return await new Promise<string>(() => undefined);
        case "put-then-throw":
          await files.put(text, { name: args.name });
          throw new Error("boom");
        default:
          return "ran";
      }
    } catch (error) {
      if (error instanceof SyloError) {
        return note(error);
      }
      throw error;
    }
  });
}
