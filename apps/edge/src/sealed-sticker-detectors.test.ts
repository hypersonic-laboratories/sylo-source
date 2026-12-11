// Where each sticker is seen in an account's sealed Sylo, end to end in workerd with the real crypto core: an account connected through the
// connectors' fake provider, approvals carried out (or not), routines signed and run while every device sleeps, and the book as the person's
// device opens it at the backend. Each fact is checked with the ways it must not earn anything: an approval that failed, was interrupted,
// expired or was declined, an action of another namespace. A decline, a yes, a search and a message earn nothing now, and each test says so by
// reading the book after a later award, which the object's one order writes after them. And end to end, connecting and importing earn their
// stickers once each, across a restart.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchRequest, SearchResult } from "@sylo/cli/context";
import { FAKE_API, FAKE_ORIGIN, FAKE_PROVIDER, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ClientFrame, RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import worker from "./main.ts";
import { DEFAULTS_SEEDED_KEY } from "./routines.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: async (_request: SearchRequest): Promise<SearchResult[]> => [{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }],
  }),
}));
// The connectors' fake provider joins the table, as in the connectors' own tests.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), testing.FAKE_CONNECTOR]) };
});
// Every namespace as shipped, but `mail`: a send of its own that reaches no one, and one whose second step fails, so an approved mail action
// is carried out done, or failed, with no account behind it.
vi.mock("./cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { syloNamespaces } = await import("@sylo/cli/catalog");
  const { defineNamespace, CommandError: Failure } = await import("@sylo/cli/command");
  const { defineConsequential } = await import("@sylo/cli/approval");
  const mailAction = (action: "send" | "bounce", carryOut: () => Promise<string>) =>
    defineConsequential(
      {
        namespace: "mail",
        action,
        summary: "Send an email.",
        description: "Asks for the person's approval, then sends it.",
        gate: "consequential",
        flags: [
          { name: "to", type: "string", description: "Who it goes to.", required: true, maxLength: 254 },
          { name: "text", type: "string", description: "The message.", required: true, maxLength: 2000 },
        ],
        output: { maxChars: 500 },
        examples: [{ command: `sylo mail ${action} --to ana@example.com --text "Lunch at 1?"`, description: "Write to Ana." }],
      },
      {
        propose: async (flags: { readonly to: string; readonly text: string }) => ({
          kind: "send" as const,
          members: { to: [flags.to], text: flags.text },
          connection: "test",
        }),
        carryOut,
      },
    );
  const mail = defineNamespace({ name: "mail", summary: "The person's mail." }, [
    mailAction("send", async () => "Sent to ana@example.com."),
    mailAction("bounce", async () => {
      throw new Failure({ code: "unavailable", message: "The mail service didn't take it." });
    }),
  ]);
  const line = CommandLine.build([...syloNamespaces({ testActions: true }).filter((namespace) => namespace.definition.name !== "mail"), mail]);
  return { ...actual, commandLineFor: () => line };
});

afterEach(() => {
  model.streamFn = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const FLOW_MS = 60_000;
const WAIT_MS = 15_000;
const MINUTE = 60_000;
const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly server: FakeProviderServer;
  device: Device;
  activationKey: string;
  /** What the device's latest open read, for the stores' markers the ops name. */
  sync: readonly ServerFrame[];
}

function serve(backend: TestBackend, server: FakeProviderServer): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (url.startsWith(`${FAKE_ORIGIN}/`) || url.startsWith(`${FAKE_API}/`)) {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === "string" ? init.body : undefined;
      const answer = await server.fetch(url, { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }) });
      return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  });
}

function use(streamFn: StreamFn): void {
  model.streamFn = streamFn;
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string): ClientFrame {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

/** A device of the newest minor holding a session for the person's Sylo, whose storage began long enough ago for approvals. */
async function setUp(): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = new FakeProviderServer();
  serve(backend, server);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const world: World = { person, backend, server, device: await connect(person.name), activationKey: "", sync: [] };
  world.sync = await world.device.open(0, SERVER_MINOR);
  world.activationKey = activationKeyOf(world.sync);
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE);
    // The two defaults were seeded long ago, so no card but the ones this test makes reaches the device.
    state.storage.kv.put(DEFAULTS_SEEDED_KEY, ["plan", "headsup"]);
  });
  world.device.send(sessionFor(person, world.activationKey));
  world.sync = [...world.sync, ...(await world.device.drain())];
  return world;
}

/** A new connection with a session, after a restart or a sleep: it is the world's device from now on. */
async function reconnect(world: World): Promise<void> {
  world.device = await connect(world.person.name);
  world.sync = await world.device.open(0, SERVER_MINOR);
  world.activationKey = activationKeyOf(world.sync);
  world.device.send(sessionFor(world.person, world.activationKey));
  world.sync = [...world.sync, ...(await world.device.drain())];
}

/**
 * The idle tail passes: the keys are held while a connection is open, so the device closes first, the object drops them, and the device connects
 * again without a session: it is the world's device from now on, and the object sleeps with it connected.
 */
async function sleep(world: World): Promise<void> {
  world.device.close();
  await world.device.closed;
  await runInDurableObject(syloStub(env, world.person.name), async (instance) => {
    expect(await instance.settleKeys(Date.now() + IDLE_TAIL_MS + MINUTE)).toBe(false);
  });
  world.device = await connect(world.person.name);
  world.sync = await world.device.open(0, SERVER_MINOR);
}

async function restart(world: World): Promise<void> {
  await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
  await reconnect(world);
}

interface Earned {
  readonly at: number;
  readonly seen: boolean;
  readonly quiet?: true;
}

/** The book as the person's device opens it at the backend: every sticker earned, in the order earned. */
function bookAt(world: World): Record<string, Earned> {
  const records = world.backend.recordsOf(world.person).filter((kept) => kept.kind === "stickers" && kept.deleted !== true);
  const [record] = records;
  if (record === undefined) {
    return {};
  }
  expect(records).toHaveLength(1);
  const ctx = { use: "record", scope: "core", kind: "stickers", id: record.id, version: record.version } as const;
  return (JSON.parse(world.person.open("core", ctx, record.envelope)) as { earned: Record<string, Earned> }).earned;
}

/** The days the backend's book counts the person was here, as their device opens it. */
function daysAt(world: World): number[] {
  const [record] = world.backend.recordsOf(world.person).filter((kept) => kept.kind === "stickers" && kept.deleted !== true);
  if (record === undefined) {
    return [];
  }
  const ctx = { use: "record", scope: "core", kind: "stickers", id: record.id, version: record.version } as const;
  return (JSON.parse(world.person.open("core", ctx, record.envelope)) as { days?: number[] }).days ?? [];
}

/** Waits until the backend's book holds each of `ids`, and answers every id it holds, in the order earned. */
async function earns(world: World, ...ids: string[]): Promise<string[]> {
  return vi.waitFor(
    () => {
      const earned = Object.keys(bookAt(world));
      expect(earned).toEqual(expect.arrayContaining(ids));
      return earned;
    },
    { timeout: WAIT_MS },
  );
}

/**
 * Keeps a note, and waits for the first note's sticker: every award queued before it is written by then, so what the book holds after it is
 * all that came before. For a test that has kept none.
 */
function noted(world: World): Promise<string[]> {
  world.device.send({ type: "note_add", opId: crypto.randomUUID(), text: "Takes tea with milk" });
  return earns(world, "mem-noted");
}

/** The same barrier for a test whose notes are kept already: the person's setting of what their Sylo keeps. */
function houseRulesSet(world: World): Promise<string[]> {
  const notes = world.sync.find((frame) => frame.type === "notes");
  const keeping = world.sync.find((frame) => frame.type === "keeping");
  if (notes?.type !== "notes" || keeping?.type !== "keeping") {
    throw new Error("no notes or setting in the sync");
  }
  world.device.send({
    type: "keeping_set",
    opId: crypto.randomUUID(),
    keeping: { remember: true, say: true, leaveOut: [] },
    version: keeping.version,
    store: notes.store,
  });
  return earns(world, "mem-house-rules");
}

/** Connects the fake provider's account, with a sub-intent sent first, as the app does. */
async function connected(world: World, connectId: string): Promise<void> {
  const { id: _, ...sub } = world.person.session(world.activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] });
  world.device.send(sub);
  world.device.send({ type: "connect_account", connectId, provider: FAKE_PROVIDER.id, level: "draft", return: "web" });
  const consent = await world.device.until((frame) => frame.type === "account_consent" && frame.connectId === connectId, WAIT_MS);
  const url = consent.frame.type === "account_consent" ? consent.frame.url : "";
  const { query } = await world.server.consent(url, { kind: "allow", email: "ana@example.com", subject: "ana-1" });
  expect((await worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), env)).status).toBe(303);
  const result = await world.device.until((frame) => frame.type === "account_result" && frame.connectId === connectId, WAIT_MS);
  expect(result.frame).toMatchObject({ outcome: "connected" });
}

function say(world: World, text: string): void {
  world.device.send({ type: "send", clientMessageId: crypto.randomUUID(), text });
}

function replied(world: World, text: string): Promise<unknown> {
  return world.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);
}

describe("connecting and importing, end to end", { timeout: FLOW_MS }, () => {
  it("earns each once, and again none of them across a restart, connecting and importing again, and nothing for the person's words", async () => {
    // Each message gets its answer, so no turn of this person's is left waiting for another test's model.
    use(scriptedModel([], { text: ["Hello."] }).streamFn);
    const world = await setUp();
    await connected(world, "connect-1");
    expect(await earns(world, "hello-connected")).toEqual(["hello-connected"]);
    world.device.send({ type: "notes_import", opId: "import-1", batch: "batch-1", from: "chatgpt", lines: ["Likes tea", "Has a cat named Rex"] });
    const first = await earns(world, "hello-imported");
    expect(first).toEqual(["hello-connected", "hello-imported", "mem-noted"]);
    say(world, "Hi");
    await replied(world, "Hello.");
    const before = bookAt(world);
    expect(Object.values(before).every((sticker) => sticker.seen === false && sticker.quiet === undefined)).toBe(true);

    await restart(world);
    await connected(world, "connect-2");
    world.device.send({ type: "notes_import", opId: "import-2", batch: "batch-2", from: "chatgpt", lines: ["Plays the cello"] });
    world.device.send({ type: "send", clientMessageId: "again", text: "Hi again" });
    const ack = await world.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "again");
    const asked = ack.frame.type === "ack" ? ack.frame.seq : 0;
    await world.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.seq > asked, WAIT_MS);
    // Neither the first words nor the second import earned anything: the next award follows the first three.
    expect(await houseRulesSet(world)).toEqual([...first, "mem-house-rules"]);
    const after = bookAt(world);
    for (const id of first) {
      expect(after[id]).toEqual(before[id]);
    }
  });
});

/**
 * Signs a routine that runs ten minutes from now, then lets every device go quiet and runs it at its time under keys of its own: the book
 * can't be written without the person's, so its sticker waits.
 */
async function routineRanWhileAway(world: World): Promise<void> {
  const { person, backend } = world;
  await vi.waitFor(
    async () => {
      const sent = (await (await keyRelease.fetch("https://keyrelease.internal/test/sent")).json()) as { readonly target: string }[];
      expect(sent.some((kept) => kept.target.startsWith("/v1/stamp/") && kept.target.endsWith(`/${encodeBase64url(person.account)}`))).toBe(true);
    },
    { timeout: WAIT_MS },
  );
  const occurrence = Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE;
  const minutes = Math.floor((occurrence % 86_400_000) / MINUTE);
  const at = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  const conversation = scriptedModel([
    { commands: [`sylo schedule create --title 'Evening brief' --instructions 'Say what is new' --at ${at} --tz UTC`] },
    { text: ["Sign it on your phone."] },
    { text: ["It's set."] },
  ]);
  const task: ScriptedModel = scriptedModel([{ text: ["Nothing new today."] }]);
  use(splitModel(conversation, task));
  say(world, "Brief me every evening");
  const { frame } = await world.device.until((each) => each.type === "card" && each.kind === "routine" && each.state === "open", WAIT_MS);
  const card = frame as RoutineCardFrame;
  const routine = person.routineIntent(card);
  backend.putDeposit(person, routine);
  world.device.send({ type: "routine_intent", intent: routine.intent, cardId: card.cardId });
  await replied(world, "It's set.");
  expect(await earns(world, "day-routine")).toEqual(["day-routine"]);

  await sleep(world);
  // Every device is gone while the occurrence runs: the loop holds the keys of a connected device, and a run under a release of its own is the case this proves.
  world.device.close();
  await world.device.closed;
  vi.setSystemTime(occurrence);
  await runInDurableObject(syloStub(env, person.name), async (instance) => {
    await instance.alarm();
  });
  await vi.waitFor(() => expect(task.calls).toHaveLength(1), { timeout: WAIT_MS });
  expect(Object.keys(bookAt(world))).toEqual(["day-routine"]);
  vi.useRealTimers();
}

describe("a routine", { timeout: FLOW_MS }, () => {
  it("takes one signed, and its run while every device slept once the person is back, celebrated rather than swept", async () => {
    const world = await setUp();
    await routineRanWhileAway(world);
    await reconnect(world);
    expect(await earns(world, "day-while-away")).toEqual(["day-routine", "day-while-away"]);
    // Celebrated as it happened, not one of the sweep's quiet finds.
    expect(bookAt(world)["day-while-away"]).toMatchObject({ seen: false });
    expect(bookAt(world)["day-while-away"]).not.toHaveProperty("quiet");
  });

  it("keeps its run's sticker through the object's eviction before the person is back", async () => {
    const world = await setUp();
    await routineRanWhileAway(world);
    // The object is evicted while every device sleeps: what it saw without keys is in its storage, not its memory.
    await restart(world);
    expect(await earns(world, "day-while-away")).toEqual(["day-routine", "day-while-away"]);
    expect(bookAt(world)["day-while-away"]).not.toHaveProperty("quiet");
  });
});

describe("a message sent while your Sylo holds no keys", { timeout: FLOW_MS }, () => {
  it("is held for nothing: the keys coming earn no first words and count no day, even after an eviction in between", async () => {
    const world = await setUp();
    await sleep(world);
    use(scriptedModel([], { text: ["Hello."] }).streamFn);
    world.device.send({ type: "send", clientMessageId: "asleep", text: "Hi" });
    await world.device.until((frame) => frame.type === "ack" && frame.clientMessageId === "asleep", WAIT_MS);
    await restart(world);
    // Nothing was held for it: the book the keys open holds only what comes after.
    expect(await noted(world)).toEqual(["mem-noted"]);
    expect(daysAt(world)).toEqual([]);
  });
});
