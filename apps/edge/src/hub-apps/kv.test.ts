// A Hub tool app's saved items (`sylo.kv`) through the desk and a real Dynamic Worker (the apps spec, rules 17, 18 and 21): the app is bound to its own items by the
// desk, commits once when the call answers and still stands, is told a refusal it can answer in one word, and leaves nothing behind when it is removed. Each suite runs
// in a Durable Object with the real sealed store and a sealer of the tests' own (`../test-app-kv.ts`).
import { env } from "cloudflare:test";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { type AppManifest, type AppUse, appUses } from "@sylo/protocol/client/hub-app";
import { describe, expect, it } from "vitest";
import { refusalOf } from "../files/storage-refusal.ts";
import { type HubSeed, type HubSkills, readHubSkills } from "../skills/hub.ts";
import { inKvWorld, type KvWorld } from "../test-app-kv.ts";
import { HubAppsDesk, type HubAppsHost } from "./desk.ts";
import { AppFaults } from "./faults.ts";
import { KV_APP_BYTES, KV_APP_KEYS, KV_CHANGES_A_CALL, KV_COMMITS_A_MINUTE } from "./kv.ts";
import { type AppApi, type AppSandbox, MAX_KV_VALUE, SyloError, workerLoaderSandbox } from "./sandbox.ts";
import seeds from "./seeds.fixture.json" with { type: "json" };

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const START = (seeds.published as HubSeed).issued + 86_400_000;
const MARKER = "MARKER-kv-5d2e";

/** An app that does what its tool is told: `op` is what to do, `key` and `value` are the words it is given, `n` a count. */
const CODE = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(tool, args, sylo) {
    const kv = sylo.kv;
    const note = (error) => error.name + ":" + error.message;
    switch (args.op) {
      case "set": await kv.set(args.key, JSON.parse(args.value)); return "set";
      case "get": return JSON.stringify((await kv.get(args.key)) ?? null) + "|" + String(await kv.get(args.key) === undefined);
      case "get-for": return JSON.stringify((await kv.get(args.key, args.other)) ?? null);
      case "list": return JSON.stringify(await kv.list(args.key === "" ? undefined : args.key));
      case "delete": await kv.delete(args.key); return "deleted";
      case "set-then-throw": await kv.set(args.key, 1); throw new Error("boom");
      case "set-then-hang": await kv.set(args.key, 1); await new Promise(() => {}); return "never";
      case "set-then-read": await kv.set(args.key, JSON.parse(args.value)); return JSON.stringify([await kv.get(args.key), await kv.list()]);
      case "big": try { await kv.set(args.key, "x".repeat(Number(args.n))); return "stored"; } catch (error) { return note(error); }
      case "many": {
        let done = 0;
        try { for (let i = 0; i < Number(args.n); i++) { await kv.set((args.key || "k") + i, i); done = i + 1; } } catch (error) { return done + "|" + note(error); }
        return done + "|ok";
      }
      case "fill": {
        let done = 0;
        try { for (let i = 0; i < Number(args.n); i++) { await kv.set((args.key || "f") + i, "y".repeat(Number(args.size))); done = i + 1; } } catch (error) { return "answered after " + done + ": " + note(error); }
        return "all " + done;
      }
      case "bad-key": try { await kv.set(args.key, 1); return "stored"; } catch (error) { return note(error); }
      case "proto": await kv.set("__proto__", { a: 1 }); await kv.set("constructor", 2); return JSON.stringify([await kv.get("__proto__"), await kv.get("constructor"), await kv.list()]);
      default: return "?";
    }
  }
}`;

const MANIFEST_OF = (uses: readonly AppUse[]): AppManifest => ({
  manifest: 1,
  tools: [
    {
      name: "run",
      says: "Keep things",
      about: "Keeps what it is told.",
      takes: ["op", "key", "value", "n", "size", "other"].map((name) => ({ name, about: "x", max: 100 })),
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
      const read = MANIFEST_OF(each.uses ?? ["kv"]);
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
  removedByPerson: Record<string, number>;
  /** What the person was shown when they added each app: the manifests the index held the first time it was read; the record keeps it from then on. */
  shown: Record<string, string> | undefined;
  index: HubSkills;
  now: number;
}

const memory = (): { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): unknown } => {
  const held = new Map<string, unknown>();
  return { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => held.delete(key) };
};

async function worldIn(
  kv: KvWorld | undefined,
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
    removedByPerson: {},
    shown: undefined,
    index: await indexWith(options.apps),
    now: START,
  };
  const pins: Record<string, { manifest: string; bundle: string }> = {};
  const host: HubAppsHost = {
    index: async () => w.index,
    ready: () => true,
    listed: () => w.record.apps,
    removed: () => w.removedByPerson,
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
    counts: options.counts ?? memory(),
    ...(kv === undefined ? {} : { kv: { store: kv.kv } }),
    ...(options.faults === undefined ? {} : { faults: options.faults }),
  };
  (w as { desk: HubAppsDesk }).desk = new HubAppsDesk(host);
  await w.desk.refresh();
  return w;
}

const callOf = (app: string, args: Record<string, string>, sig: AbortSignal = new AbortController().signal) => ({
  app,
  tool: "run",
  uses: appUses,
  args,
  startTask: async () => "Started a task.",
  signal: sig,
});
const KEPT = "a";

/** What a sandbox answers when a call went well. */
const answered = (text: string) => ({ text, report: { aiCalls: 0, tasks: 0, journal: 0, todos: 0, facts: 0 } });

describe("an app's saved items through its tool", () => {
  it("sets, reads back in a second call, lists in order, deletes, and reads empty after the app is removed and added again", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      expect(w.grants).toEqual({ [KEPT]: ["kv"] });
      expect(await w.desk.run(callOf(KEPT, { op: "set", key: "b-key", value: JSON.stringify({ price: 41.5, tags: ["x"] }) }))).toBe("set");
      await w.desk.run(callOf(KEPT, { op: "set", key: "a-key", value: '"text"' }));
      await w.desk.run(callOf(KEPT, { op: "set", key: "other", value: "true" }));
      // A second call reads what the first kept: a value as it went in, and nothing for a key never set.
      expect(await w.desk.run(callOf(KEPT, { op: "get", key: "b-key" }))).toBe('{"price":41.5,"tags":["x"]}|false');
      expect(await w.desk.run(callOf(KEPT, { op: "get", key: "nope" }))).toBe("null|true");
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "" }))).toBe('["a-key","b-key","other"]');
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "b-" }))).toBe('["b-key"]');
      await w.desk.run(callOf(KEPT, { op: "delete", key: "a-key" }));
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "" }))).toBe('["b-key","other"]');
      // Remove, then add again: empty.
      w.record.apps = [];
      await w.desk.refresh();
      expect(kv.kv.usage()).toEqual([]);
      w.record.apps = [KEPT];
      await w.desk.refresh();
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "" }))).toBe("[]");
    });
  });

  it("reads its own writes within a call, and keeps prototype-looking keys as the plain strings they are", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      expect(await w.desk.run(callOf(KEPT, { op: "set-then-read", key: "k", value: "[1,2]" }))).toBe('[[1,2],["k"]]');
      expect(await w.desk.run(callOf(KEPT, { op: "proto" }))).toBe('[{"a":1},2,["__proto__","constructor","k"]]');
      expect(Object.hasOwn({}, "a")).toBe(false);
    });
  });

  it("store.cross-app: apps with the same key keep their own values, and an id passed to a call is ignored", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { alpha: {}, beta: {} } });
      await w.desk.run(callOf("alpha", { op: "set", key: "k", value: '"from alpha"' }));
      await w.desk.run(callOf("beta", { op: "set", key: "k", value: '"from beta"' }));
      expect(await w.desk.run(callOf("alpha", { op: "get", key: "k" }))).toBe('"from alpha"|false');
      expect(await w.desk.run(callOf("beta", { op: "get", key: "k" }))).toBe('"from beta"|false');
      // A second argument that names the other app (or anything) is dropped before it reaches the host: alpha still reads alpha's.
      expect(await w.desk.run(callOf("alpha", { op: "get-for", key: "k", other: "beta" }))).toBe('"from alpha"');
      expect(await w.desk.run(callOf("alpha", { op: "list", key: "" }))).toBe('["k"]');
    });
  });

  it("store.cross-person: one person's items are not readable from another person's object", async () => {
    await inKvWorld(async (first) => {
      const w1 = await worldIn(first, { apps: { alpha: {} }, person: "person-one" });
      await w1.desk.run(callOf("alpha", { op: "set", key: "private", value: `"${MARKER}"` }));
      await inKvWorld(async (second) => {
        const w2 = await worldIn(second, { apps: { alpha: {} }, person: "person-two" });
        expect(await w2.desk.run(callOf("alpha", { op: "get", key: "private" }))).toBe("null|true");
        expect(await w2.desk.run(callOf("alpha", { op: "list", key: "" }))).toBe("[]");
        expect(second.kv.usage()).toEqual([]);
      });
    });
  });

  it("store.sealed: a planted key and value reach no envelope, record id, table, storage key or log line, and the log holds counts", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { "price-watch": {} } });
      await w.desk.run(callOf("price-watch", { op: "set", key: `${MARKER}-key`, value: JSON.stringify({ note: MARKER }) }));
      await w.desk.run(callOf("price-watch", { op: "get", key: `${MARKER}-key` }));
      expect(await kv.everything()).not.toContain(MARKER);
      expect(JSON.stringify(w.logs)).not.toContain(MARKER);
      for (const change of kv.outbox()) {
        expect(change.record).not.toContain("price-watch");
      }
      const logged = w.logs.filter((each) => each.event === "hubapp.kv").map((each) => each.fields);
      expect(logged[0]).toMatchObject({ app: "price-watch", gets: 0, sets: 1, deletes: 0, outcome: "committed" });
      expect(Number(logged[0]?.bytes)).toBeGreaterThan(0);
      expect(Object.keys(logged[0] ?? {}).sort()).toEqual(["app", "bytes", "deletes", "gets", "outcome", "sets"]);
    });
  });
});

describe("what a call commits", () => {
  it("kv.commit-on-success: a call that throws persists nothing, one that answers persists, and one that times out persists nothing", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} }, sandboxMs: 400 });
      await expect(w.desk.run(callOf(KEPT, { op: "set-then-throw", key: "thrown" }))).rejects.toBeDefined();
      await expect(w.desk.run(callOf(KEPT, { op: "set-then-hang", key: "hung" }))).rejects.toBeDefined();
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "" }))).toBe("[]");
      expect(kv.kv.usage()).toEqual([]);
      await w.desk.run(callOf(KEPT, { op: "set", key: "kept", value: "1" }));
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "" }))).toBe('["kept"]');
      // A call the person stopped persists nothing either.
      const stop = new AbortController();
      const stopped = w.desk.run(callOf(KEPT, { op: "set-then-hang", key: "stopped" }, stop.signal));
      stop.abort();
      await expect(stopped).rejects.toBeDefined();
      expect(await w.desk.run(callOf(KEPT, { op: "list", key: "" }))).toBe('["kept"]');
    });
  });

  it("kv.concurrent-merge: two calls of one app that changed different keys both stay", async () => {
    await inKvWorld(async (kv) => {
      const gate: { release: () => void } = { release: () => undefined };
      const held = new Promise<void>((resolve) => {
        gate.release = resolve;
      });
      let apis = 0;
      const sandbox: AppSandbox = {
        async run(_app, _tool, args, api) {
          apis += 1;
          await api.kv?.set(args.key, args.value);
          if (args.key === "first") {
            await held;
          }
          return answered("done");
        },
      };
      const w = await worldIn(kv, { apps: { [KEPT]: {} }, sandbox });
      // The first call sets its key and waits; the second sets another and commits; the first then commits on top.
      const first = w.desk.run(callOf(KEPT, { key: "first", value: "1" }));
      while (apis < 1) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      await w.desk.run(callOf(KEPT, { key: "second", value: "2" }));
      gate.release();
      await first;
      expect(kv.kv.keys(KEPT).sort()).toEqual(["first", "second"]);
    });
  });
});

describe("what an app is told when it is refused", () => {
  it("answers with one word the app can catch, and the run is ok: a value over 16 KiB is too_large, a key over 128 characters too, and the call goes on", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      expect(await w.desk.run(callOf(KEPT, { op: "big", key: "k", n: String(MAX_KV_VALUE - 2) }))).toBe("stored");
      expect(await w.desk.run(callOf(KEPT, { op: "big", key: "k", n: String(MAX_KV_VALUE + 1) }))).toBe("SyloError:too_large");
      expect(await w.desk.run(callOf(KEPT, { op: "bad-key", key: "k".repeat(129) }))).toBe("SyloError:too_large");
      expect(w.logs.filter((each) => each.event === "hubapp.run").every((each) => each.fields.ok === true)).toBe(true);
    });
  });

  it("kv.typed-error-continues: an app that catches drive_full and answers gets its answer through, and what it set before is kept", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      const per = 16_000;
      const calls = Math.ceil(KV_APP_BYTES / per / KV_CHANGES_A_CALL);
      let last = "";
      for (let call = 0; call <= calls; call++) {
        last = await w.desk.run(callOf(KEPT, { op: "fill", key: `f${call}-`, n: String(KV_CHANGES_A_CALL), size: String(per) }));
        w.now += 61_000;
        if (last.startsWith("answered")) {
          break;
        }
      }
      expect(last).toMatch(/^answered after \d+: SyloError:drive_full$/u);
      expect(w.logs.filter((each) => each.event === "hubapp.run").every((each) => each.fields.ok === true)).toBe(true);
      expect(kv.kv.stats(KEPT).bytes).toBeLessThanOrEqual(KV_APP_BYTES);
      expect(kv.kv.stats(KEPT).bytes).toBeGreaterThan(KV_APP_BYTES - 2 * per - 100);
    });
  });

  it("kv.fault-injected: a queued staging fault is answered by the desk before the store is touched, the run is still ok, and the next call goes on", async () => {
    await inKvWorld(async (kv) => {
      const faults = new AppFaults();
      const w = await worldIn(kv, { apps: { [KEPT]: {} }, faults });
      faults.arm(KEPT, refusalOf("app_room"), 1);
      expect(await w.desk.run(callOf(KEPT, { op: "bad-key", key: "k" }))).toBe("SyloError:drive_full");
      expect(kv.kv.stats(KEPT).keys).toBe(0);
      expect(faults.pending(KEPT)).toBe(0);
      expect(await w.desk.run(callOf(KEPT, { op: "bad-key", key: "k" }))).toBe("stored");
      expect(w.logs.filter((each) => each.event === "hubapp.run").every((each) => each.fields.ok === true)).toBe(true);
    });
  });

  it("store.quota: the 1001st key is drive_full, the 33rd change of a call and the 31st committing call in a minute are rate_limited", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      // 33 changes in a call: the 33rd is refused, the 32 before it commit.
      expect(await w.desk.run(callOf(KEPT, { op: "many", key: "c", n: String(KV_CHANGES_A_CALL + 1) }))).toBe(`${KV_CHANGES_A_CALL}|SyloError:rate_limited`);
      expect(kv.kv.stats(KEPT).keys).toBe(KV_CHANGES_A_CALL);
      // The minute: 29 more committing calls (30 in all) in the same minute, then the 31st call's first change is refused and writes nothing.
      for (let call = 1; call < KV_COMMITS_A_MINUTE; call++) {
        expect(await w.desk.run(callOf(KEPT, { op: "many", key: `m${call}-`, n: "1" }))).toBe("1|ok");
      }
      expect(await w.desk.run(callOf(KEPT, { op: "many", key: "late-", n: "1" }))).toBe("0|SyloError:rate_limited");
      expect(kv.kv.keys(KEPT).some((key) => key.startsWith("late-"))).toBe(false);
      // A minute later it may commit again.
      w.now += 61_000;
      expect(await w.desk.run(callOf(KEPT, { op: "many", key: "after-", n: "1" }))).toBe("1|ok");
      // The keys: fill to 1000, a minute at a time, then the 1001st is drive_full.
      const have = kv.kv.stats(KEPT).keys;
      let made = have;
      for (let call = 0; made < KV_APP_KEYS; call++) {
        w.now += 61_000;
        const count = Math.min(KV_CHANGES_A_CALL, KV_APP_KEYS - made);
        expect(await w.desk.run(callOf(KEPT, { op: "many", key: `fill${call}-`, n: String(count) }))).toBe(`${count}|ok`);
        made += count;
      }
      expect(kv.kv.stats(KEPT).keys).toBe(KV_APP_KEYS);
      w.now += 61_000;
      expect(await w.desk.run(callOf(KEPT, { op: "many", key: "over-", n: "1" }))).toBe("0|SyloError:drive_full");
    });
  });

  it("kv.no-keys: with the keys not held every call is unavailable and nothing is written", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      await w.desk.run(callOf(KEPT, { op: "set", key: "before", value: "1" }));
      const stored = await kv.everything();
      kv.sealer.unlocked = false;
      expect(await w.desk.run(callOf(KEPT, { op: "bad-key", key: "k" }))).toBe("SyloError:unavailable");
      expect(await w.desk.run(callOf(KEPT, { op: "big", key: "k", n: "5" }))).toBe("SyloError:unavailable");
      await expect(w.desk.run(callOf(KEPT, { op: "get", key: "before" }))).rejects.toBeDefined();
      await expect(w.desk.run(callOf(KEPT, { op: "list", key: "" }))).rejects.toBeDefined();
      expect(await kv.everything()).toBe(stored);
    });
  });

  it("answers every call unavailable where the Sylo has no store for it", async () => {
    const w = await worldIn(undefined, { apps: { [KEPT]: {} } });
    expect(await w.desk.run(callOf(KEPT, { op: "bad-key", key: "k" }))).toBe("SyloError:unavailable");
  });
});

describe("an app that no longer stands", () => {
  // The call sets, waits at a gate, and answers: what the person does to the app meanwhile decides whether it commits.
  async function gated(kv: KvWorld, then: (w: World) => Promise<void>): Promise<{ world: World; answer: Promise<string>; kept: () => string[] }> {
    const gate: { release: () => void } = { release: () => undefined };
    const waiting = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    let reached = false;
    const sandbox: AppSandbox = {
      async run(_app, _tool, _args, api) {
        await api.kv?.set("late", "1");
        reached = true;
        await waiting;
        return answered("done");
      },
    };
    const world = await worldIn(kv, { apps: { [KEPT]: {} }, sandbox });
    const answer = world.desk.run(callOf(KEPT, {}));
    while (!reached) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await then(world);
    gate.release();
    expect(await answer).toBe("done");
    return { world, answer, kept: () => kv.kv.keys(KEPT) };
  }

  it("store.uninstall-wipes: Remove deletes every record, none of another app's, and a commit that started before it and finishes after writes nothing", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {}, other: {} } });
      await w.desk.run(callOf(KEPT, { op: "many", key: "kept", n: "20" }));
      await w.desk.run(callOf("other", { op: "set", key: "mine", value: "1" }));
      expect(kv.kv.usage().find((row) => row.app === KEPT)?.count).toBe(20);
      // As if the backend took what was sent so far.
      kv.storage.sql.exec("DELETE FROM outbox");
      w.record.apps = ["other"];
      await w.desk.refresh();
      expect(kv.kv.keys(KEPT)).toEqual([]);
      expect(kv.kv.keys("other")).toEqual(["mine"]);
      expect(kv.kv.usage().map((row) => row.app)).toEqual(["other"]);
      expect(kv.outbox().filter((change) => change.op === "delete").length).toBeGreaterThan(0);
    });
    await inKvWorld(async (kv) => {
      const { world, kept } = await gated(kv, async (w) => {
        w.record.apps = [];
        await w.desk.refresh();
      });
      expect(kept()).toEqual([]);
      expect(world.logs.some((each) => each.event === "hubapp.kv" && each.fields.outcome === "gone")).toBe(true);
    });
  });

  it("clear deletes the app's saved items and none of another's, and the app stays listed", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {}, other: {} } });
      await w.desk.run(callOf(KEPT, { op: "many", key: "kept", n: "5" }));
      await w.desk.run(callOf("other", { op: "set", key: "mine", value: "1" }));
      expect(await w.desk.clear(KEPT)).toBe("done");
      expect(kv.kv.keys(KEPT)).toEqual([]);
      expect(kv.kv.keys("other")).toEqual(["mine"]);
      expect(w.record.apps).toEqual([KEPT, "other"]);
      expect(await w.desk.clear("nope")).toBe("not_found");
      // It starts empty and can save again.
      await w.desk.run(callOf(KEPT, { op: "set", key: "again", value: "1" }));
      expect(kv.kv.keys(KEPT)).toEqual(["again"]);
    });
  });

  it("commits nothing when the app was removed and added again meanwhile, though it stands again: the wipe ended that call's right", async () => {
    await inKvWorld(async (kv) => {
      const { kept } = await gated(kv, async (w) => {
        w.record.apps = [];
        await w.desk.refresh();
        w.record.apps = [KEPT];
        await w.desk.refresh();
      });
      expect(kept()).toEqual([]);
    });
  });

  it("commits nothing when the person's record no longer lists the app, even before the desk has read the record again", async () => {
    await inKvWorld(async (kv) => {
      const { kept } = await gated(kv, async (w) => {
        w.record.apps = [];
      });
      expect(kept()).toEqual([]);
    });
  });

  it("commits nothing when the app was updated to other code meanwhile", async () => {
    await inKvWorld(async (kv) => {
      const { kept } = await gated(kv, async (w) => {
        w.index = await indexWith({ [KEPT]: { code: `${CODE}\n// a new version` } });
        await w.desk.refresh();
        expect(w.desk.installed().map((app) => app.id)).toEqual([KEPT]);
      });
      expect(kept()).toEqual([]);
    });
  });

  it("commits nothing when the app was held meanwhile for asking for more than it was added with", async () => {
    await inKvWorld(async (kv) => {
      const { kept } = await gated(kv, async (w) => {
        w.index = await indexWith({ [KEPT]: { uses: ["kv", "ai"] } });
        await w.desk.refresh();
        expect(w.desk.held()).toEqual([KEPT]);
      });
      expect(kept()).toEqual([]);
    });
  });

  it("is wiped when the Hub withdraws the app, and the record loses it", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: {} } });
      await w.desk.run(callOf(KEPT, { op: "set", key: "k", value: "1" }));
      w.index = { ...w.index, others: [], withdrawn: [{ entry: KEPT, why: "security" }] };
      await w.desk.refresh();
      expect(kv.kv.keys(KEPT)).toEqual([]);
      expect(w.record.apps).toEqual([]);
    });
  });
});

describe("what makes an app one that keeps items", () => {
  it("kv.unknown-use-held: a grant that a reader without `kv` kept holds an app whose manifest asks for it, and it runs nothing until it is added again", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { [KEPT]: { uses: ["ai"] } } });
      expect(w.grants).toEqual({ [KEPT]: ["ai"] });
      w.index = await indexWith({ [KEPT]: { uses: ["ai", "kv"] } });
      await w.desk.refresh();
      expect(w.desk.held()).toEqual([KEPT]);
      await expect(w.desk.run(callOf(KEPT, { op: "set", key: "k", value: "1" }))).rejects.toMatchObject({ error: { code: "not_found" } });
      expect(kv.kv.usage()).toEqual([]);
    });
  });

  it("gives `kv` only to an app whose manifest lists it: another app's sandbox has no such thing", async () => {
    await inKvWorld(async (kv) => {
      const w = await worldIn(kv, { apps: { plain: { uses: ["ai"] } } });
      // The app's `sylo.kv` is a stub that implements nothing: a call of it is a TypeError in the app, and nothing reaches the store.
      expect(await w.desk.run(callOf("plain", { op: "bad-key", key: "k" }))).toMatch(/^TypeError:/u);
      const seen: (AppApi["kv"] | undefined)[] = [];
      const sandbox: AppSandbox = {
        async run(_app, _tool, _args, api) {
          seen.push(api.kv);
          return answered("x");
        },
      };
      const other = await worldIn(kv, { apps: { plain: { uses: ["ai"] } }, sandbox });
      await other.desk.run(callOf("plain", {}));
      expect(seen).toEqual([undefined]);
    });
  });

  it("is a SyloError the app can tell apart, whose message is exactly the code", () => {
    const error = new SyloError("drive_full");
    expect(error).toBeInstanceOf(Error);
    expect([error.name, error.message]).toEqual(["SyloError", "drive_full"]);
  });
});
