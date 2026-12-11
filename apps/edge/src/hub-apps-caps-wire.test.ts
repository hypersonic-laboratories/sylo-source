// What the tasks a Hub app started may make in a day (the apps spec, rule 18), end to end in a dev user's Sylo in workerd: the app's tool starts a task through the
// real sandbox, the task makes pictures through the context the object hands it, and the day's count stops it. `hub-apps/caps.test.ts` proves the caps themselves;
// this proves the object hands every task's context through them by the source its run keeps, and only the tasks an app started. The day's pictures are two here
// (the same caps with a smaller number), so the proof is the pictures that were really asked of the picture engine: two of the app's three, and all three of a chat's.
// The same task, in a sealed account, is also what the Drive's usage attributes to the app: the documents, pictures and files it made are the app's in the
// breakdown (client protocol, rule 780), by the source its run keeps, and what a task a chat started made is the person's.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { FAKE_API, FAKE_PROVIDER, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { COMPUTER_MINOR } from "@sylo/protocol/box/ops";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import type { ServerFrame, SparksFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOARD_SHELL, BOARD_URL, FakeBox } from "./box/fake-box.fixture.ts";
import { INSTANCE_USD_PER_SECOND } from "./box/platform.ts";
import type { BoxReach } from "./box/reach.ts";
import { COMPOSIO_PRICE_USD } from "./connectors/composio/client.ts";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { sparksOf } from "./sparks.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const world = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  requests: 0,
  clips: 0,
  searches: 0,
  composioClients: 0,
  /** Where the cloud box is reached: the test's own fake platform, none in a test that needs no box. */
  reach: undefined as BoxReach | undefined,
}));
// The runtime's container is the fake one a test hands in: the test pool runs none.
vi.mock("./box/reach.ts", async (original) => {
  const real = await original<typeof import("./box/reach.ts")>();
  return { ...real, reachBox: (...args: Parameters<typeof real.reachBox>) => world.reach ?? real.reachBox(...args) };
});
vi.mock("./turn-host.ts", () => ({ turnModel: () => world.streamFn, labelModel: () => undefined }));
// The Hub this build carries: the signed seed of an app that starts a task with the notes it is given.
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return { HUB_SEED_TEXT: JSON.stringify(fixture.tasker) };
});
vi.mock("./images.ts", async (original) => {
  const real = await original<typeof import("./images.ts")>();
  return { ...real, imagesFromEnv: () => real.fakeImages() };
});
// A recorded answer in the shape OpenRouter gives: a PNG of 1024 by 1024 as far as the fake engine reads one.
vi.mock("./model/picture-make.ts", async (original) => {
  const real = await original<typeof import("./model/picture-make.ts")>();
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 1024);
  new DataView(bytes.buffer).setUint32(20, 1024);
  const png = btoa(String.fromCharCode(...bytes));
  return {
    ...real,
    pictureMakerFromEnv: (
      _env: unknown,
      _send: unknown,
      spend?: Parameters<typeof real.pictureMakerFromEnv>[2],
      guard?: Parameters<typeof real.pictureMakerFromEnv>[3],
    ) =>
      real.pictureMakerFromEnv(
        { MODEL_BASE_URL: "https://openrouter.test/api/v1", OPENROUTER_API_KEY: "test-key" },
        async () => {
          world.requests += 1;
          return Response.json({
            choices: [{ message: { role: "assistant", content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] } }],
            usage: { cost: 0.0336 },
          });
        },
        spend,
        guard,
      ),
  };
});
// A recorded clip: the maker answers with a small mp4 and books what it cost on the guard it is handed, as the real maker does once the clip is paid for.
vi.mock("./model/video-make.ts", async (original) => {
  const real = await original<typeof import("./model/video-make.ts")>();
  return {
    ...real,
    videoMakerFromEnv: (_env: unknown, _send: unknown, _spend?: unknown, guard?: { record(usd: number, calls?: number): void }) => ({
      make: async () => {
        world.clips += 1;
        guard?.record(CLIP_USD, 1);
        return { bytes: MP4, costUsd: CLIP_USD, seconds: 5 };
      },
    }),
  };
});
// A search answers one result and books its fee on the guard it is handed, as the real search does.
vi.mock("./model/web-search.ts", async (original) => {
  const real = await original<typeof import("./model/web-search.ts")>();
  return {
    ...real,
    searchFromEnv: (_env: unknown, _send: unknown, _spend?: unknown, guard?: { record(usd: number, calls?: number): void }) => ({
      search: async () => {
        world.searches += 1;
        guard?.record(SEARCH_USD, 1);
        return [{ title: "A result", url: "https://example.com/", snippet: "It says so." }];
      },
    }),
  };
});
// The same caps with a day of two pictures, so the test need not make twenty.
vi.mock("./hub-apps/caps.ts", async (original) => {
  const real = await original<typeof import("./hub-apps/caps.ts")>();
  return {
    ...real,
    // biome-ignore lint/style/useNamingConvention: the export being replaced is named so.
    HubAppCaps: class extends real.HubAppCaps {
      constructor(now: () => number) {
        super(now, { ...real.HUB_APP_LIMITS, images: 2 });
      }
    },
  };
});

// The fake connector serves `mail`, and the connected apps' Composio client is counted where it is made: one a guard, however many commands ask for it.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), testing.FAKE_CONNECTOR]) };
});
vi.mock("./connectors/composio/client.ts", async (original) => {
  const real = await original<typeof import("./connectors/composio/client.ts")>();
  return {
    ...real,
    composioFromEnv: (...args: Parameters<typeof real.composioFromEnv>) => {
      const client = real.composioFromEnv(...args);
      world.composioClients += client === undefined ? 0 : 1;
      return client;
    },
  };
});
// `sylo probe check` is one call of a connected account, as `sylo mail` makes one: the command line of every run holds it beside the real ones.
vi.mock("@sylo/cli/catalog", async (original) => {
  const real = await original<typeof import("@sylo/cli/catalog")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const check = defineCommand(
    {
      namespace: "probe",
      action: "check",
      summary: "Make one call of the connected mail account.",
      gate: "read",
      output: { maxChars: 2000 },
      examples: [{ command: "sylo probe check", description: "Call." }],
    },
    async (_flags, call: Call<SyloContext>) => {
      const account = await call.ctx.connectors.connection({ namespace: "mail", level: "read" }, call.signal);
      const answer = await account.call({ method: "GET", url: "https://api.example.com/v1/messages" }, call.signal);
      return `${answer.status}`;
    },
  );
  const probe = defineNamespace({ name: "probe", summary: "A call of the connected mail account." }, [check]);
  return {
    ...real,
    syloCommandLine: (options: Parameters<typeof real.syloCommandLine>[0], addable?: Parameters<typeof real.syloCommandLine>[1]) =>
      CommandLine.build([...real.syloNamespaces(options, addable), probe]),
  };
});

const CLIP_USD = 0.4;
const SEARCH_USD = 0.01;
const MP4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3]);
const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const SHOWN = { "meeting-notes": (JSON.parse(seeds.tasker.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "" };
const THREE = ['sylo image make --prompt "a hedgehog"', 'sylo image make --prompt "a fox"', 'sylo image make --prompt "an owl"'];

beforeEach(() => {
  world.requests = 0;
  world.clips = 0;
  world.searches = 0;
  world.composioClients = 0;
  world.reach = undefined;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.tasker.issued + DAY);
});
const woken = new Set<string>();
const sessions = new WeakMap<Device, () => void>();

afterEach(async () => {
  vi.useRealTimers();
  for (const name of woken) {
    await runInDurableObject(syloStub(env, name), async (_instance, state) => {
      await state.storage.deleteAlarm();
      state.abort("test over");
    }).catch(() => undefined);
  }
  woken.clear();
  vi.restoreAllMocks();
});

async function device(userId: string): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
  await current.drain();
  current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
  await current.until((frame) => frame.type === "apps", WAIT_MS);
  return current;
}

/** Asks for `text` and waits for the task it started to end. */
async function started(current: Device, text: string, reply: string): Promise<void> {
  const ended = () => current.arrivals.filter(({ frame }) => frame.type === "run_end").length;
  const before = ended();
  current.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
  await current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === reply, WAIT_MS);
  // The task's own end: a run that ended in an earlier call is not this one.
  await vi.waitFor(() => expect(ended()).toBeGreaterThan(before), { timeout: WAIT_MS });
}

describe("the tasks a Hub app started, in a person's Sylo", () => {
  it("make only as many pictures as the app's day allows, which a task a chat started is not held to", { timeout: TEST_MS }, async () => {
    const current = await device(`hub-caps-${crypto.randomUUID()}`);
    // The app's tool starts a task, and the task asks for three pictures: the third is past the app's day.
    world.streamFn = splitModel(
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Make three pictures"'] }, { text: ["Started it."] }]),
      scriptedModel([{ commands: THREE }, { text: ["Done."] }]),
    );
    await started(current, "Use my notes app", "Started it.");
    expect(world.requests).toBe(2);
    // A task the conversation started asks for the same three, and all three are made: nothing counts them.
    world.requests = 0;
    world.streamFn = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Pictures' --brief 'Make three pictures'"] }, { text: ["Started the other."] }]),
      scriptedModel([{ commands: THREE }, { text: ["Done too."] }]),
    );
    await started(current, "Make pictures", "Started the other.");
    expect(world.requests).toBe(3);
  });
});

type Usage = Extract<ServerFrame, { type: "usage" }>;

/** An account's Sylo whose device holds a session and has signed for `files`, with the Hub's signed app shown: the files desk and the Drive's usage exist only in it. */
async function sealed(): Promise<{ readonly device: Device; readonly name: string; readonly usage: () => Promise<Usage>; readonly mail: () => void }> {
  const person = new TestPerson(["connectors", "conversation", "core", "files"]);
  const backend = new TestBackend(person);
  const provider = new FakeProviderServer();
  const composio = new FakeComposio({ upstream: provider, toolkits: [{ slug: "example_mail", api: [FAKE_API], managed: false }] });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(request);
    }
    // The board's page is a shell its scripts draw, so a read of it goes on to the box.
    if (request.url === BOARD_URL) {
      return new Response(BOARD_SHELL, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    // Composio's API is the fake, which calls the fake provider as Composio's proxy would.
    if (request.url.startsWith("https://backend.composio.dev/")) {
      const body = typeof init?.body === "string" ? init.body : undefined;
      const answer = await composio.fetch(request.url, {
        method: request.method,
        headers: Object.fromEntries(request.headers.entries()),
        ...(body === undefined ? {} : { body }),
      });
      return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  });
  woken.add(person.name);
  const current = await connect(person.name);
  const opened = await current.open(0, SERVER_MINOR);
  const welcome = opened.find((frame) => frame.type === "welcome");
  const activationKey = welcome?.type === "welcome" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  current.send(session);
  // The device's way to give its session again, as one does when the keys went (the idle tail passed, or a task's end spent them).
  sessions.set(current, () => {
    const { id: again, ...fresh } = person.session(activationKey);
    void again;
    current.send(fresh);
  });
  await current.drain();
  const { id: __, ...files } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "files", epoch: 1 }] });
  current.send(files);
  current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
  await current.until((frame) => frame.type === "apps", WAIT_MS);
  return {
    device: current,
    name: person.name,
    // The person's mail account, connected through Composio, and their device's word that a task may reach it: what `sylo probe check` calls.
    mail: () => {
      const account = { account: "ca_example1", user: "user-example-0001", auth: "ac_example1" };
      const id = "composio-mail-00000001";
      const record = {
        v: 2,
        backend: "composio",
        provider: FAKE_PROVIDER.id,
        connection: id,
        label: "ana@example.com",
        subject: "ana@example.com",
        level: "act",
        connectedAt: Date.now(),
        generation: 1,
        composio: account,
      };
      const ctx = { use: "record", scope: "connectors", kind: "connection", id, version: 1 };
      backend.putRecord(person, { scope: "connectors", kind: "connection", id, version: 1, envelope: person.seal("connectors", ctx, JSON.stringify(record)) });
      composio.authConfig("example_mail", { id: account.auth });
      composio.connect({ id: account.account, user: account.user, authConfig: account.auth, subject: "subject-7", scopes: [] });
      const { id: _a, ...sub } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] });
      current.send(sub);
    },
    usage: async () => {
      const requestId = `u-${current.arrivals.length}`;
      current.send({ type: "usage_get", requestId });
      const answer = await current.until((frame) => frame.type === "usage" && frame.requestId === requestId, WAIT_MS);
      if (answer.frame.type !== "usage" || answer.frame.code !== undefined) {
        throw new Error(`no usage: ${JSON.stringify(answer.frame)}`);
      }
      return answer.frame;
    },
  };
}

/** A task that writes a document, makes a picture and a clip and keeps the document as a file: one of each kind of storage a task makes. */
const makesThree = () =>
  readingModel((results, call) => {
    if (call === 1) {
      return {
        commands: [
          'sylo doc write --title "Meeting notes" --text "Agreed: ship on Friday. Owner: Sam."',
          'sylo image make --prompt "a hedgehog"',
          'sylo video make --prompt "a paper boat"',
        ],
      };
    }
    // "Made #<22 characters>, version 1, ...": the id after the hash.
    const id = (results[0] ?? "").split("#")[1]?.slice(0, 22);
    return call === 2 && id !== undefined ? { commands: [`sylo files save --doc ${id} --path Notes`] } : { text: ["Done."] };
  });

const part = (usage: Usage, name: string): number => usage.parts?.find((each) => each.class === name)?.bytes ?? 0;

describe("what the tasks a Hub app started keep, in the Drive's usage", () => {
  it("is the app's, every kind of it, and a task a chat started keeps its own as the person's", { timeout: TEST_MS }, async () => {
    const { device: current, usage } = await sealed();
    world.streamFn = splitModel(scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Write it up"'] }, { text: ["Started it."] }]), makesThree());
    await started(current, "Use my notes app", "Started it.");
    // The document, the picture, the clip and the file its task kept are the app's: four items, bytes in Apps, and none in the person's Files or Photos.
    const apps = await vi.waitFor(
      async () => {
        const now = await usage();
        expect(now.apps).toMatchObject([{ app: "meeting-notes", count: 4 }]);
        return now;
      },
      { timeout: WAIT_MS, interval: 500 },
    );
    expect(apps.apps?.[0]?.files).toBeGreaterThan(0);
    expect(part(apps, "apps")).toBe(apps.apps?.[0]?.files);
    expect(part(apps, "files")).toBe(0);
    expect(part(apps, "photos")).toBe(0);
    expect(apps.parts?.reduce((total, each) => total + each.bytes, 0)).toBe(apps.used);

    // A task the conversation started keeps the same four kinds, and they are the person's: the app's line does not move.
    world.streamFn = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Notes' --brief 'Write it up'"] }, { text: ["Started the other."] }]),
      makesThree(),
    );
    await started(current, "Write it up", "Started the other.");
    const both = await vi.waitFor(
      async () => {
        const now = await usage();
        expect(part(now, "photos")).toBeGreaterThan(0);
        expect(part(now, "files")).toBeGreaterThan(0);
        return now;
      },
      { timeout: WAIT_MS, interval: 500 },
    );
    expect(both.apps).toEqual(apps.apps);
    expect(part(both, "apps")).toBe(part(apps, "apps"));
    expect(both.parts?.reduce((total, each) => total + each.bytes, 0)).toBe(both.used);
  });
});

let meters = 0;
/** The person's week of Sparks as their device asks for it, with what it went on. */
async function week(current: Device): Promise<SparksFrame> {
  meters += 1;
  const requestId = `meter-${meters}`;
  current.send({ type: "sparks_get", requestId, breakdown: true });
  const { frame } = await current.until((each) => each.type === "sparks" && each.requestId === requestId, WAIT_MS);
  if (frame.type !== "sparks") {
    throw new Error("not a sparks frame");
  }
  return frame;
}

/** The Sparks the devices are told the app's work cost, from an `apps` frame. */
const figureOf = (frame: ServerFrame): { readonly today: number; readonly week: number } | undefined =>
  frame.type === "apps" ? frame.hub?.["meeting-notes"]?.sparks : undefined;

const PAYS = ['sylo image make --prompt "a hedgehog"', 'sylo video make --prompt "a paper boat"', 'sylo web search --query "hedgehogs"'];

describe("what the tasks a Hub app started cost, as the app's Sparks", () => {
  it("is every paid layer of the task, its pictures, its clip and its searches, the same Sparks the person is charged, and a task a chat started is the person's alone", {
    timeout: TEST_MS,
  }, async () => {
    const { device: current } = await sealed();
    world.streamFn = splitModel(
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Make a picture, a clip and look something up"'] }, { text: ["Started it."] }]),
      scriptedModel([{ commands: PAYS }, { text: ["Done."] }]),
    );
    await started(current, "Use my notes app", "Started it.");
    expect([world.requests, world.clips, world.searches]).toEqual([1, 1, 1]);
    const charged = await week(current);
    // The picture, the clip and the search are all in the person's week, as the Hub apps' work, whatever its kind: one row, made of this app.
    expect(charged.breakdown?.map((row) => row.category)).toEqual(["apps"]);
    expect(charged.byApp).toEqual([{ app: "meeting-notes", sparks: charged.used }]);
    // The app's figure is all of it: not the task's model alone, which the mocked model here does not book.
    const told = await current.until((frame) => figureOf(frame)?.week === charged.used, WAIT_MS);
    expect(figureOf(told.frame)).toEqual({ today: charged.used, week: charged.used });
    expect(charged.used).toBeGreaterThanOrEqual(sparksOf(CLIP_USD));

    // A task the conversation started makes the same three, which are the person's: their week grows and the app's figure does not.
    world.streamFn = splitModel(
      scriptedModel([
        { commands: ["sylo task start --title 'Paid' --brief 'Make a picture, a clip and look something up'"] },
        { text: ["Started the other."] },
      ]),
      scriptedModel([{ commands: PAYS }, { text: ["Done too."] }]),
    );
    await started(current, "Do it yourself", "Started the other.");
    const both = await week(current);
    expect(both.used).toBeGreaterThan(charged.used);
    const from = current.arrivals.length;
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    const again = await vi.waitFor(
      () => {
        const found = current.arrivals.slice(from).find((arrival) => figureOf(arrival.frame) !== undefined);
        if (found === undefined) {
          throw new Error("not arrived yet");
        }
        return found;
      },
      { timeout: WAIT_MS },
    );
    expect(figureOf(again.frame)).toEqual({ today: charged.used, week: charged.used });
  });
});

const PROBES = ["sylo probe check", "sylo probe check", "sylo probe check"];

describe("what the connected apps a Hub app's task calls cost, as the app's Sparks", () => {
  it("is the app's call, booked through the run's own guard, with one Composio client for the app however many calls the task makes, and a task a chat started is the person's alone", {
    timeout: TEST_MS,
  }, async () => {
    const { device: current, mail } = await sealed();
    mail();
    world.streamFn = splitModel(
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Look at my mail three times"'] }, { text: ["Started it."] }]),
      scriptedModel([{ commands: PROBES }, { text: ["Done."] }]),
    );
    await started(current, "Use my notes app", "Started it.");
    const charged = await week(current);
    // The app's three calls are its row, whole; the person's own fourth read of their mail stays the person's, under connected apps.
    expect(charged.breakdown).toEqual([
      { category: "apps", sparks: sparksOf(3 * COMPOSIO_PRICE_USD) },
      { category: "connectors", sparks: charged.used - sparksOf(3 * COMPOSIO_PRICE_USD) },
    ]);
    expect(charged.byApp).toEqual([{ app: "meeting-notes", sparks: sparksOf(3 * COMPOSIO_PRICE_USD) }]);
    // Each of the task's three calls is in the app's figure, with the person's: the figure is what the calls booked, and not less than their fee.
    const told = await current.until((frame) => (figureOf(frame)?.week ?? 0) >= sparksOf(3 * COMPOSIO_PRICE_USD), WAIT_MS);
    const app = figureOf(told.frame);
    expect(app?.week).toBeLessThanOrEqual(charged.used);
    // One client is the person's own, one the app's: three commands of one task do not make three, which would each read the catalogue afresh.
    expect(world.composioClients).toBe(2);

    // The same three calls from a task a chat started are the person's: their week grows and the app's figure does not.
    world.streamFn = splitModel(
      scriptedModel([{ commands: ["sylo task start --title 'Mail' --brief 'Look at my mail three times'"] }, { text: ["Started the other."] }]),
      scriptedModel([{ commands: PROBES }, { text: ["Done too."] }]),
    );
    await started(current, "Look at my mail", "Started the other.");
    const both = await week(current);
    expect(both.used).toBeGreaterThan(charged.used);
    const from = current.arrivals.length;
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    const again = await vi.waitFor(
      () => {
        const found = current.arrivals.slice(from).find((arrival) => figureOf(arrival.frame) !== undefined);
        if (found === undefined) {
          throw new Error("not arrived yet");
        }
        return found;
      },
      { timeout: WAIT_MS },
    );
    expect(figureOf(again.frame)).toEqual(app);
    // The person's task asked through the person's own client, which every task of theirs shares: no third client.
    expect(world.composioClients).toBe(2);
  });
});

/** The Sparks the devices are told the app's work cost now, asked for as the app's screen does. */
async function appFigure(current: Device): Promise<{ readonly today: number; readonly week: number }> {
  const from = current.arrivals.length;
  // A client sends the set again when no answer came (rule 838), with its session if the keys went meanwhile: the record is the same, and the answer is the figure as it stands now.
  const found = await vi.waitFor(
    () => {
      const arrived = current.arrivals.slice(from).find((arrival) => arrival.frame.type === "apps");
      if (arrived === undefined) {
        sessions.get(current)?.();
        current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
        throw new Error("not arrived yet");
      }
      return arrived;
    },
    { timeout: WAIT_MS, interval: 1_000 },
  );
  return figureOf(found.frame) ?? { today: 0, week: 0 };
}

const BOX_MS = 10 * 60_000;
const READS_THE_BOARD = `sylo web read --url ${BOARD_URL}`;

describe("what the cloud box a Hub app's task reads in costs, as the app's Sparks", () => {
  it("is the app's when its task's `sylo web read` brought the box up and nothing else holds it, the same Sparks the person is charged, and a read from a chat is the person's alone", {
    timeout: TEST_MS,
  }, async () => {
    const { device: current, name } = await sealed();
    const box = new FakeBox();
    world.reach = { platform: box };
    world.streamFn = splitModel(
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "Read the board"'] }, { text: ["Started it."] }]),
      scriptedModel([{ commands: [READS_THE_BOARD] }, { text: ["Done."] }]),
    );
    await started(current, "Use my notes app", "Started it.");
    // The read cold-started the box, which then ran ten minutes on its tail with nothing holding it before it stopped: those seconds are the read's.
    expect(box.starts).toHaveLength(1);
    vi.setSystemTime(Date.now() + BOX_MS);
    expect(await syloStub(env, name).boxForDev(name, "stop")).toMatchObject({ box: { state: "none" } });
    const charged = await week(current);
    expect(charged.breakdown?.map((row) => row.category)).toEqual(["apps"]);
    expect(charged.used).toBeGreaterThanOrEqual(sparksOf(BOX_MS * (INSTANCE_USD_PER_SECOND / 1000)));
    // All of the person's charge is the app's: the box's seconds were the only thing the task paid for (its model here books none).
    expect(await appFigure(current)).toEqual({ today: charged.used, week: charged.used });

    // The same read from the conversation's own turn starts a box of its own, and its seconds are the person's: their week grows and the app's figure does not.
    world.streamFn = scriptedModel([{ commands: [READS_THE_BOARD] }, { text: ["Three hedgehogs."] }]).streamFn;
    current.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "What does my board say?" });
    await current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Three hedgehogs."), WAIT_MS);
    expect(box.starts).toHaveLength(2);
    vi.setSystemTime(Date.now() + BOX_MS);
    await syloStub(env, name).boxForDev(name, "stop");
    const both = await week(current);
    expect(both.used).toBeGreaterThan(charged.used);
    expect(await appFigure(current)).toEqual({ today: charged.used, week: charged.used });
  });

  it("is the app's when its task's `sylo computer` call brought the box up: the call's hold and the tail it leaves are the app's, a conversation's own call is the person's", {
    timeout: TEST_MS,
  }, async () => {
    const { device: current, name } = await sealed();
    const box = new FakeBox();
    box.minor = COMPUTER_MINOR;
    world.reach = { platform: box };
    world.streamFn = splitModel(
      scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "List the folder"'] }, { text: ["Started it."] }]),
      scriptedModel([{ commands: ["sylo computer files"] }, { text: ["Done."] }]),
    );
    await started(current, "Use my notes app", "Started it.");
    expect(box.brokers[0]?.ops()).toContain("computer_files");
    vi.setSystemTime(Date.now() + BOX_MS);
    expect(await syloStub(env, name).boxForDev(name, "stop")).toMatchObject({ box: { state: "none" } });
    const charged = await week(current);
    expect(charged.breakdown?.map((row) => row.category)).toEqual(["apps"]);
    expect(charged.used).toBeGreaterThanOrEqual(sparksOf(BOX_MS * (INSTANCE_USD_PER_SECOND / 1000)));
    // The call held the box, and the tail it left ran the ten minutes: all of it the app's, as it is all of what the person was charged.
    expect(await appFigure(current)).toEqual({ today: charged.used, week: charged.used });

    // The same call from the conversation's own turn is the person's: their week grows and the app's figure does not.
    world.streamFn = scriptedModel([{ commands: ["sylo computer files"] }, { text: ["One file."] }]).streamFn;
    current.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "What is in my folder?" });
    await current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "One file.", WAIT_MS);
    vi.setSystemTime(Date.now() + BOX_MS);
    await syloStub(env, name).boxForDev(name, "stop");
    const both = await week(current);
    expect(both.used).toBeGreaterThan(charged.used);
    expect(await appFigure(current)).toEqual({ today: charged.used, week: charged.used });
  });
});
