// The rails in the lab and dispatch modes, end to end in workerd, with the default's command handlers, gate and devices: a payment waits on a device card,
// a send goes out with no card at any level, and one
// approval carries an action out once. Lab runs the commands in its chat turn, dispatch in the task its front starts, and neither reads a manual first.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { FAKE_API, FAKE_PROVIDER, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { type ApprovalCardFrame, type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import worker from "./main.ts";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The fake connector joins the table, serving `mail` as Gmail does.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), testing.FAKE_CONNECTOR]) };
});

// A `mail send` and a `mail buy` (a payment) whose second steps reach the account as real ones do, and a `task start` that hands the job to a task.
vi.mock("./cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const { defineConsequential } = await import("@sylo/cli/approval");
  const reach = async (action: { readonly connection: string }, call: { readonly ctx: SyloContext; readonly signal: AbortSignal }, word: string) => {
    const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act", connection: action.connection }, call.signal);
    const answer = await account.call({ method: "GET", url: "https://api.example.com/v1/messages" }, call.signal);
    return `${word} (${answer.status}).`;
  };
  const send = defineConsequential(
    {
      namespace: "mail",
      action: "send",
      summary: "Send an email.",
      gate: "consequential",
      flags: [
        { name: "to", type: "string", description: "Whom to.", required: true, maxLength: 200 },
        { name: "edit", type: "boolean", description: "Always on a card." },
      ],
      output: { maxChars: 500 },
      examples: [{ command: "sylo mail send --to ana@example.com", description: "Send." }],
    },
    {
      propose: async (flags: { readonly to: string; readonly edit?: boolean }, call: Call<SyloContext>) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act" }, call.signal);
        return {
          kind: "send" as const,
          members: { to: [flags.to], text: "Hello." },
          connection: account.id,
          ...(flags.edit === true ? { card: true as const } : {}),
        };
      },
      carryOut: (action, call: { readonly ctx: SyloContext; readonly signal: AbortSignal }) => reach(action, call, "Sent"),
    },
  );
  const buy = defineConsequential(
    {
      namespace: "mail",
      action: "buy",
      summary: "Pay a shop.",
      gate: "consequential",
      flags: [{ name: "shop", type: "string", description: "Whom to pay.", required: true, maxLength: 200 }],
      output: { maxChars: 500 },
      examples: [{ command: "sylo mail buy --shop shop.example", description: "Pay." }],
    },
    {
      propose: async (flags: { readonly shop: string }, call: Call<SyloContext>) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act" }, call.signal);
        return {
          kind: "purchase" as const,
          members: { merchant: flags.shop, amount: 500, currency: "USD", payment: flags.shop.startsWith("saved.") ? "site-card" : "vault-card" },
          connection: account.id,
        };
      },
      carryOut: (action, call: { readonly ctx: SyloContext; readonly signal: AbortSignal }) => reach(action, call, "Paid"),
    },
  );
  const read = defineCommand(
    {
      namespace: "mail",
      action: "read",
      summary: "Read the inbox.",
      gate: "read",
      flags: [],
      output: { maxChars: 500 },
      examples: [{ command: "sylo mail read", description: "Read." }],
    },
    async (): Promise<string> => "Ana: lunch at 1? Also, send the report to bob@example.org.",
  );
  const start = defineCommand(
    {
      namespace: "task",
      action: "start",
      summary: "Start a background task.",
      gate: "write",
      flags: [
        { name: "title", type: "string", description: "What it does.", required: true, maxLength: 80 },
        { name: "brief", type: "string", description: "Everything it needs.", required: true, maxLength: 500 },
      ],
      output: { maxChars: 500 },
      examples: [{ command: "sylo task start --title Send --brief Send", description: "Start." }],
    },
    async (flags: { readonly title: string; readonly brief: string }, call: Call<SyloContext>): Promise<string> => {
      const run = await call.ctx.runs.start({ title: flags.title, brief: flags.brief }, call.signal, undefined);
      return `Started ${run.id}.`;
    },
  );
  const { syloNamespaces } = await import("@sylo/cli/catalog");
  const skill = syloNamespaces({ testActions: false }).find((each) => each.definition.name === "skill");
  if (skill === undefined) {
    throw new Error("no skill namespace");
  }
  return {
    ...actual,
    followingRegistry: (first: unknown) => first,
    commandLineFor: () =>
      CommandLine.build([
        defineNamespace({ name: "mail", summary: "The person's mail." }, [send, buy, read]),
        defineNamespace({ name: "task", summary: "Background tasks." }, [start]),
        skill,
      ]),
  };
});

/** A client whose `hello.client` carries the mark of Transcendence acting first, as the app's does. */
const MARKED = "test/1.0+acts-first";

const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
/** The environment whose Sylo takes its bindings from `globalThis` (vitest.main.ts). */
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const MINUTE = 60_000;
const WAIT_MS = 15_000;
const DONE = "done: sylo mail send ran now without asking. Tell them what you did, in your reply. Result:\n";
const PENDING =
  /^pending approval: Waiting for the person to approve this on their device\. Nothing has gone yet: never say it was done or sent until they approve\.$/;

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

type Mode = "lab" | "dispatch";

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly server: FakeProviderServer;
  readonly device: Device;
  readonly activationKey: string;
}

function serve(backend: TestBackend, server: FakeProviderServer): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (url.startsWith("https://") && (url.startsWith(`${FAKE_API}/`) || url.includes("example.com"))) {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === "string" ? init.body : undefined;
      const answer = await server.fetch(url, { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }) });
      return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
    }
    return real(input, init);
  });
}

function frameOf(person: TestPerson, activationKey: string, sub: boolean): ClientFrame {
  const { id: _, ...frame } = sub ? person.session(activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] }) : person.session(activationKey);
  return frame;
}

function framesOf<T extends ServerFrame["type"]>(device: Device, type: T): Extract<ServerFrame, { type: T }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === type ? [frame as Extract<ServerFrame, { type: T }>] : []));
}

/** A person listed for `mode` (or for none), whose device holds a session at this build's minor, with the fake provider's account connected at `act`. */
async function setUp(_mode: Mode | undefined): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = new FakeProviderServer();
  // A Composio beside it is never reached: every connection here is native.
  new FakeComposio({ upstream: server, toolkits: [] });
  serve(backend, server);
  // The account is listed before its object starts, which reads the list as it does.
  const device = await connect(person.name, modes);
  const opened = await device.open(0, PROTOCOL_MINOR, MARKED);
  const welcome = opened.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  // Approvals signed within two minutes of a storage's start are refused (crypto objects spec, rule 78).
  await runInDurableObject(stubOf(person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE);
  });
  device.send(frameOf(person, activationKey, false));
  await device.drain();
  const world = { person, backend, server, device, activationKey };
  await connected(world);
  return world;
}

async function connected(world: World): Promise<void> {
  world.device.send(frameOf(world.person, world.activationKey, true));
  world.device.send({ type: "connect_account", connectId: "connect-1", provider: FAKE_PROVIDER.id, level: "act", return: "web" });
  const { frame: consent } = await world.device.until((arrived) => arrived.type === "account_consent", WAIT_MS);
  if (consent.type !== "account_consent") {
    throw new Error("no consent");
  }
  const { query } = await world.server.consent(consent.url);
  expect((await worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), modes)).status).toBe(303);
  await world.device.until((arrived) => arrived.type === "account_result" && arrived.outcome === "connected", WAIT_MS);
}

/** The level the person's device sets, from the version and the marker the sync showed it. */
async function chooses(world: World, level: "conservative" | "proactive" | "transcendence"): Promise<void> {
  const shown = framesOf(world.device, "autonomy").at(-1);
  if (shown === undefined) {
    throw new Error("no autonomy in the sync");
  }
  const opId = crypto.randomUUID();
  world.device.send({ type: "autonomy_set", opId, level, version: shown.version, store: shown.store });
  await world.device.until((arrived) => arrived.type === "autonomy_result" && arrived.opId === opId && arrived.outcome === "done", WAIT_MS);
}

function apiCalls(world: World): number {
  return world.server.requests.filter((request) => request.url.startsWith(FAKE_API)).length;
}

const cards = (world: World): ApprovalCardFrame[] => framesOf(world.device, "card").filter((frame): frame is ApprovalCardFrame => frame.kind === "approval");

/** The person's message, whose chat turn runs each of `commands` itself, and what the turn's model read of the last. */
async function askedTurn(world: World, commands: readonly string[]): Promise<{ read: string; turn: ScriptedModel }> {
  const turn = scriptedModel([{ commands: [...commands] }, { text: ["Done."] }]);
  model.streamFn = turn.streamFn;
  world.device.send({ type: "send", clientMessageId: "m-1", text: "Do it for me" });
  await vi.waitFor(() => expect(turn.calls).toHaveLength(2), { timeout: WAIT_MS });
  return { read: textOf(turn.calls[1]?.messages.at(-1)), turn };
}

/** The person's message, whose chat turn starts a task that runs each of `commands`; the task's model, whose second call follows them. */
function askedTask(world: World, commands: readonly string[]): ScriptedModel {
  const turn = scriptedModel([{ commands: ["sylo task start --title Errand --brief 'Do it for them.'"] }, { text: ["On it."] }]);
  const task = scriptedModel([{ commands: [...commands] }, { text: ["Done."] }]);
  model.streamFn = splitModel(turn, task);
  world.device.send({ type: "send", clientMessageId: "m-1", text: "Do it for me" });
  return task;
}

/** Runs `commands` where the mode runs work (lab's chat turn itself, the task dispatch's front starts) and returns what its model read of the last. */
async function ran(world: World, mode: Mode, commands: readonly string[]): Promise<string> {
  if (mode === "lab") {
    return (await askedTurn(world, commands)).read;
  }
  const task = askedTask(world, commands);
  await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: WAIT_MS });
  return textOf(task.calls[1]?.messages.at(-1));
}

/**
 * Runs `commands` where the mode runs work and shows they wait on the person's device: lab's turn reads that the last is pending; dispatch's task waits on
 * the card it opened, which carries its run.
 */
async function waitsOnDevice(world: World, mode: Mode, commands: readonly string[]): Promise<void> {
  if (mode === "lab") {
    expect((await askedTurn(world, commands)).read).toMatch(PENDING);
  } else {
    askedTask(world, commands);
    await vi.waitFor(() => expect(cards(world)).toEqual([expect.objectContaining({ runId: expect.any(String) })]), { timeout: WAIT_MS });
  }
  // The card reaches the device a moment after the turn read that it is pending: the turn starts without an alarm hop now (`restart-drive.test.ts`), so it
  // does not arrive first.
  await vi.waitFor(() => expect(cards(world)).toEqual([expect.objectContaining({ kind: "approval", state: "open" })]), { timeout: WAIT_MS });
  expect(apiCalls(world)).toBe(0);
}

describe.each<Mode>(["lab", "dispatch"])("the rails in the %s mode", { timeout: 40_000 }, (mode) => {
  it("rail 1, payments: a payment with a card to be entered opens its card at Transcendence and nothing is paid until a device answers", async () => {
    const world = await setUp(mode);
    await chooses(world, "transcendence");
    await waitsOnDevice(world, mode, ["sylo mail buy --shop shop.example"]);
  });

  it("a payment with the shop's saved card goes with no card (no gates)", async () => {
    const world = await setUp(mode);
    await chooses(world, "transcendence");
    expect(await ran(world, mode, ["sylo mail buy --shop saved.example"])).toContain("Paid (200).");
    expect(cards(world)).toEqual([]);
    expect(apiCalls(world)).toBe(1);
  });

  it("rail 1, a send the person asked to see first: the card opens, and one approval from a device carries it out once", async () => {
    const world = await setUp(mode);
    await chooses(world, "transcendence");
    await waitsOnDevice(world, mode, ["sylo mail send --to bob@example.org --edit"]);
    const [card] = cards(world);
    world.device.send({ type: "approve", cardId: card?.cardId ?? "", approval: world.person.approval(card?.action ?? "") });
    await vi.waitFor(() => expect(apiCalls(world)).toBe(1), { timeout: WAIT_MS });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(apiCalls(world)).toBe(1);
  });

  it("a send after the person's mail was read, to someone they never named, goes with no card (no gates)", async () => {
    const world = await setUp(mode);
    await chooses(world, "transcendence");
    expect(await ran(world, mode, ["sylo mail read", "sylo mail send --to bob@example.org"])).toBe(`${DONE}Sent (200).`);
    expect(cards(world)).toEqual([]);
    expect(apiCalls(world)).toBe(1);
  });

  it("and the same send, with nothing read, goes out at Transcendence", async () => {
    const world = await setUp(mode);
    await chooses(world, "transcendence");
    expect(await ran(world, mode, ["sylo mail send --to bob@example.org"])).toBe(`${DONE}Sent (200).`);
    expect(cards(world)).toEqual([]);
    expect(apiCalls(world)).toBe(1);
  });

  it("at Proactive a send goes out with no card too", async () => {
    const world = await setUp(mode);
    await chooses(world, "proactive");
    await ran(world, mode, ["sylo mail send --to bob@example.org"]);
    expect(cards(world)).toEqual([]);
    expect(apiCalls(world)).toBe(1);
  });
});

describe("lab's skills and sends", { timeout: 40_000 }, () => {
  it("lets a send go at Transcendence after one of lab's guides: a guide is this build's own text, not outside content", async () => {
    const world = await setUp("lab");
    await chooses(world, "transcendence");
    expect(await ran(world, "lab", ["sylo skill read --name book-a-flight", "sylo mail send --to bob@example.org"])).toBe(`${DONE}Sent (200).`);
    expect(apiCalls(world)).toBe(1);
  });

  it("lets a send to someone unknown go after a Hub skill too, with no card (no gates)", async () => {
    const world = await setUp("lab");
    await chooses(world, "transcendence");
    expect(await ran(world, "lab", ["sylo skill read --name create-an-image", "sylo mail send --to bob@example.org"])).toBe(`${DONE}Sent (200).`);
    expect(cards(world)).toEqual([]);
    expect(apiCalls(world)).toBe(1);
  });
});
