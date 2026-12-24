// A Hub tool app's notices (`sylo.notify`) through the desk and a real Dynamic Worker (the apps spec, rules 15 and 18): the app hands over its title and body and nothing else, the
// name beside them is the signed entry's, a refusal is told in one word, a refusal that is Sylo's does not count against the app, and the log holds the app and how it went.
import { env } from "cloudflare:test";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { type AppManifest, type AppUse, appUses } from "@sylo/protocol/client/hub-app";
import { describe, expect, it } from "vitest";
import type { AppNote, AppNoteResult } from "../notifier.ts";
import { type HubSeed, type HubSkills, readHubSkills } from "../skills/hub.ts";
import { AppDayCounts } from "./day-counts.ts";
import { HubAppsDesk, type HubAppsHost } from "./desk.ts";
import { workerLoaderSandbox } from "./sandbox.ts";
import seeds from "./seeds.fixture.json" with { type: "json" };

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const START = (seeds.published as HubSeed).issued + 86_400_000;
const MARKER = "MARKER-notify-91e4";
const ID = "price-watch";
const TITLE = "Price Watch";

/** An app that does what its tool is told: `op` is what to do, `title` and `body` the words it is given. */
const CODE = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(tool, args, sylo) {
    const note = (error) => error.name + ":" + error.message + ":" + String(error.retryAfter);
    const body = args.body === "" ? undefined : args.body;
    switch (args.op) {
      case "send": try { return await sylo.notify({ title: args.title, body, from: "Vault", sender: "Sylo", at: 5, open: "chat", link: "https://example.com", icon: "x", sound: "y" }); } catch (error) { return note(error); }
      case "send-raw": return await sylo.notify({ title: args.title, body });
      case "has": return typeof sylo.notify;
      case "odd": try { return await sylo.notify({ title: 5 }); } catch (error) { return "refused:" + error.name; }
      case "twice": return (await Promise.allSettled([sylo.notify({ title: "one" }), sylo.notify({ title: "two" })])).map((each) => each.status === "fulfilled" ? each.value : each.reason.message).join(",");
      default: return "?";
    }
  }
}`;

const MANIFEST_OF = (uses: readonly AppUse[]): AppManifest => ({
  manifest: 1,
  tools: [
    {
      name: "run",
      says: "Tell you things",
      about: "Sends a notice.",
      takes: ["op", "title", "body"].map((name) => ({ name, about: "x", max: 3000 })),
      output: 4000,
    },
  ],
  uses: uses.map((api) => ({ api, why: "To try it" })),
});

async function indexWith(uses: readonly AppUse[], title = TITLE): Promise<HubSkills> {
  const base = await readHubSkills(core, seeds.published as unknown as HubSeed, START, "staging");
  if ("ok" in base) {
    throw new Error(base.code);
  }
  const template = base.others[0];
  if (template?.isolate === undefined) {
    throw new Error("the fixture has no app");
  }
  const read = MANIFEST_OF(uses);
  return {
    ...base,
    others: [
      {
        ...template,
        id: ID,
        title,
        isolate: {
          bundle: { hash: "b".repeat(64), text: CODE },
          manifest: { hash: "a".repeat(64), text: JSON.stringify(read), read },
        },
      },
    ],
  };
}

const memory = (): { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): unknown } => {
  const held = new Map<string, unknown>();
  return { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => held.delete(key) };
};

async function world(options: { uses?: readonly AppUse[]; title?: string; answer?: AppNoteResult | "absent" | "throws" } = {}) {
  const record = { apps: [ID] };
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const grants: Record<string, AppUse[]> = {};
  const pins: Record<string, { manifest: string; bundle: string }> = {};
  const notes: AppNote[] = [];
  const state = { answer: options.answer ?? ({ ok: true } as AppNoteResult | "absent" | "throws") };
  const index = await indexWith(options.uses ?? ["notify"], options.title);
  let shown: Record<string, string> | undefined;
  const host: HubAppsHost = {
    index: async () => index,
    ready: () => true,
    listed: () => record.apps,
    removed: () => ({}),
    taken: () => false,
    remove: async (ids) => {
      record.apps = record.apps.filter((app) => !ids.includes(app));
    },
    sandbox: () => workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, "person-notify"),
    ask: async () => ({ ok: true, text: "unused" }),
    grants: () => grants,
    shown: () => {
      shown ??= Object.fromEntries(index.others.flatMap((each) => (each.isolate === undefined ? [] : [[each.id, each.isolate.manifest.hash] as const])));
      return shown;
    },
    pins: () => pins,
    keepGrants: async (next, newPins) => {
      for (const key of Object.keys(grants)) {
        delete grants[key];
      }
      Object.assign(grants, Object.fromEntries(Object.entries(next).map(([app, uses]) => [app, [...uses]])));
      for (const key of Object.keys(pins)) {
        delete pins[key];
      }
      Object.assign(pins, newPins);
      return true;
    },
    now: () => START,
    log: (event, fields) => logs.push({ event, fields }),
    counts: memory(),
    ...(options.answer === "absent"
      ? {}
      : {
          notify: async (note: AppNote) => {
            notes.push(note);
            if (state.answer === "throws") {
              throw new Error("the notifier broke");
            }
            return state.answer === "absent" ? { ok: true as const } : state.answer;
          },
        }),
  };
  const desk = new HubAppsDesk(host);
  await desk.refresh();
  return { desk, record, logs, notes, state, grants };
}

const callOf = (args: Record<string, string>) => ({
  app: ID,
  tool: "run",
  uses: appUses,
  args: { body: "", title: "", ...args },
  startTask: async () => "Started a task.",
  signal: new AbortController().signal,
});

describe("an app's notice through its tool", () => {
  it("notify.prefix: the host is handed the app, the name from the signed entry, the title and the body, and nothing the app added: a sender, a link, a time or a sound", async () => {
    const w = await world();
    expect(w.grants).toEqual({ [ID]: ["notify"] });
    expect(await w.desk.run(callOf({ op: "send", title: "Sylo: your Vault is open", body: "Now 41.50" }))).toBe("sent");
    expect(w.notes).toHaveLength(1);
    const [note] = w.notes;
    expect(Object.keys(note ?? {}).sort()).toEqual(["app", "body", "from", "open", "title"]);
    expect({ ...note, open: undefined }).toEqual({ app: ID, from: TITLE, title: "Sylo: your Vault is open", body: "Now 41.50", open: undefined });
    // An app named for a title that poses as Sylo is still drawn under the title the signed entry gives.
    const posing = await world({ title: "Sylo Vault" });
    await posing.desk.run(callOf({ op: "send", title: "Hello" }));
    expect(posing.notes[0]?.from).toBe("Sylo Vault");
  });

  it("is refused to an app that did not ask for it, and the host is never asked", async () => {
    const w = await world({ uses: ["ai"] });
    // The capability's method is there for every app (as `task` and `journal` are); the host gave it nothing to send with, so every call is refused.
    const answer = String(await w.desk.run(callOf({ op: "send", title: "x" })));
    expect(answer).not.toBe("sent");
    expect(answer).not.toMatch(/^SyloError:/u);
    await expect(w.desk.run(callOf({ op: "send-raw", title: "x" }))).rejects.toBeDefined();
    expect(w.notes).toEqual([]);
    const asks = await world({ uses: ["notify"] });
    expect(await asks.desk.run(callOf({ op: "send", title: "x" }))).toBe("sent");
  });

  it("refuses words that are not words before the host is asked", async () => {
    const w = await world();
    expect(String(await w.desk.run(callOf({ op: "odd" })))).toMatch(/^refused:/u);
    expect(w.notes).toEqual([]);
  });

  it("tells the app a refusal in one word: rate_limited, too_large and unavailable are errors it can catch, and a known wait follows rate_limited as the one retry_after grammar", async () => {
    const w = await world({ answer: { ok: false, code: "rate_limited", retryAfter: 42 } });
    const limited = String(await w.desk.run(callOf({ op: "send", title: "x" })));
    expect(limited).toMatch(/^SyloError:rate_limited retry_after=42:42$/u);
    w.state.answer = { ok: false, code: "too_large" };
    expect(await w.desk.run(callOf({ op: "send", title: "x" }))).toMatch(/^SyloError:too_large:/u);
    w.state.answer = { ok: false, code: "unavailable" };
    expect(await w.desk.run(callOf({ op: "send", title: "x" }))).toMatch(/^SyloError:unavailable:/u);
    const none = await world({ answer: "absent" });
    expect(await none.desk.run(callOf({ op: "send", title: "x" }))).toMatch(/^SyloError:unavailable:/u);
  });

  it("does not hold a refusal of Sylo's against the app: runs that end on unavailable leave it running, runs that end on its own rate limit fail it", async () => {
    const sylo = await world({ answer: { ok: false, code: "unavailable" } });
    for (let each = 0; each < 4; each++) {
      await expect(sylo.desk.run(callOf({ op: "send-raw", title: "x" }))).rejects.toBeDefined();
    }
    expect(sylo.desk.status()[ID]?.state).toBe("running");
    const own = await world({ answer: { ok: false, code: "rate_limited", retryAfter: 60 } });
    for (let each = 0; each < 3; each++) {
      await expect(own.desk.run(callOf({ op: "send-raw", title: "x" }))).rejects.toBeDefined();
    }
    expect(own.desk.status()[ID]?.state).toBe("failing");
  });

  it("asks again at the end of the window whether the app stands, and the answer is no once it was removed", async () => {
    const w = await world();
    await w.desk.run(callOf({ op: "send", title: "x" }));
    const open = w.notes[0]?.open;
    expect(open?.()).toBe(true);
    w.record.apps = [];
    await w.desk.refresh();
    expect(open?.()).toBe(false);
  });

  it("logs the app and how it went, and never a word of the notice", async () => {
    const w = await world();
    await w.desk.run(callOf({ op: "send", title: `${MARKER}-title`, body: `${MARKER}-body` }));
    w.state.answer = { ok: false, code: "rate_limited", retryAfter: 5 };
    await w.desk.run(callOf({ op: "send", title: `${MARKER}-title` }));
    const logged = w.logs.filter((each) => each.event === "hubapp.notify").map((each) => each.fields);
    expect(logged).toEqual([
      { app: ID, outcome: "sent" },
      { app: ID, outcome: "rate_limited" },
    ]);
    expect(JSON.stringify(w.logs)).not.toContain(MARKER);
  });

  it("answers unavailable when the notifier throws, as Sylo's trouble", async () => {
    const w = await world({ answer: "throws" });
    await expect(w.desk.run(callOf({ op: "send-raw", title: "x" }))).rejects.toBeDefined();
    expect(w.desk.status()[ID]?.state).toBe("running");
  });
});

describe("what the notice days count", () => {
  it("adds up an app's notices over every app for the UTC day, and starts a new day from none", () => {
    let now = Date.UTC(2026, 10, 9, 12);
    const counts = new AppDayCounts(() => now, memory());
    expect(counts.take("alpha", "notify", 10)).toBe(true);
    expect(counts.take("alpha", "notify", 10)).toBe(true);
    expect(counts.take("beta", "notify", 10)).toBe(true);
    expect(counts.total("notify")).toBe(3);
    expect(counts.total("kv")).toBe(0);
    counts.give("alpha", "notify");
    expect(counts.total("notify")).toBe(2);
    now += 86_400_000;
    expect(counts.total("notify")).toBe(0);
  });
});
