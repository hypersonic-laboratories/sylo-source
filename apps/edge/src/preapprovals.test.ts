// A connection's pre-approval end to end in workerd (commands spec, rules 159 to 162; client protocol, rules 801 to 808; crypto objects spec,
// rules 220 to 224): a device sets one for an account it connected, signed with its presence key; a send in a turn answering the person's
// message is then held, shown to the devices, and carried out with no card once the hold passes, its use counted; a device's cancel stops one
// before it goes out; past the day's cap, after the permissions change, or in work a card's outcome started, the approval card opens, and
// offers Always approve only where a pre-approval could cover it. A device renews one with its background key and dismisses it with nothing.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { FAKE_API, FAKE_PROVIDER, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { TapeMap } from "@sylo/crypto";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { PreapprovalItem, PreapprovalResultFrame } from "@sylo/protocol/client/preapproval";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import worker from "./main.ts";
import { offersAlways } from "./preapprovals.ts";
import { DEFAULTS_SEEDED_KEY } from "./routines.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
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

// A `mail send` whose second step reaches the account as a real one does and makes one call to the provider's API.
vi.mock("./cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineNamespace } = await import("@sylo/cli/command");
  const { defineConsequential } = await import("@sylo/cli/approval");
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
      carryOut: async (action, call: { readonly ctx: SyloContext; readonly signal: AbortSignal }) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act", connection: action.connection }, call.signal);
        const answer = await account.call({ method: "GET", url: "https://api.example.com/v1/messages" }, call.signal);
        return `Sent (${answer.status}).`;
      },
    },
  );
  // A pencilled note on the account's calendar: an `event` with no guests, which reaches no one and so never opens a card or consults a pre-approval.
  const note = defineConsequential(
    {
      namespace: "mail",
      action: "note",
      summary: "Pencil in a note.",
      gate: "consequential",
      flags: [{ name: "to", type: "string", description: "What for.", required: true, maxLength: 200 }],
      output: { maxChars: 500 },
      examples: [{ command: "sylo mail note --to ana", description: "Note." }],
    },
    {
      propose: async (flags: { readonly to: string }, call: Call<SyloContext>) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act" }, call.signal);
        return { kind: "event" as const, members: { title: flags.to, start: 1_000, end: 2_000 }, connection: account.id };
      },
      carryOut: async (action, call: { readonly ctx: SyloContext; readonly signal: AbortSignal }) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act", connection: action.connection }, call.signal);
        const answer = await account.call({ method: "GET", url: "https://api.example.com/v1/messages" }, call.signal);
        return `Noted (${answer.status}).`;
      },
    },
  );
  return { ...actual, commandLineFor: () => CommandLine.build([defineNamespace({ name: "mail", summary: "The person's mail." }, [send, note])]) };
});

const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WAIT_MS = 15_000;

let logged: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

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
  logged = [];
  // biome-ignore lint/suspicious/noConsole: the test reads what the Worker logged.
  const log = console.log;
  vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
    logged.push(lines.map(String).join(" "));
    log(...lines);
  });
}

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

function frameOf(person: TestPerson, activationKey: string, sub: boolean): ClientFrame {
  const { id: _, ...frame } = sub ? person.session(activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] }) : person.session(activationKey);
  return frame;
}

function framesOf<T extends ServerFrame["type"]>(device: Device, type: T): Extract<ServerFrame, { type: T }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === type ? [frame as Extract<ServerFrame, { type: T }>] : []));
}

/** A person whose device holds a session at this build's minor, with the fake provider's account connected at `act`. */
async function setUp(): Promise<World & { readonly connection: string }> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = new FakeProviderServer();
  // A Composio beside it is never reached: every connection here is native.
  new FakeComposio({ upstream: server, toolkits: [] });
  serve(backend, server);
  const device = await connect(person.name);
  const opened = await device.open(0, SERVER_MINOR);
  const welcome = opened.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  // Approvals signed within two minutes of a storage's start are refused (crypto objects spec, rule 78).
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * MINUTE);
    // The two defaults were seeded long ago, so no card but the ones this test makes reaches the device.
    state.storage.kv.put(DEFAULTS_SEEDED_KEY, ["plan", "headsup"]);
  });
  device.send(frameOf(person, activationKey, false));
  await device.drain();
  const world = { person, backend, server, device, activationKey };
  return { ...world, connection: await connected(world) };
}

async function connected(world: World): Promise<string> {
  world.device.send(frameOf(world.person, world.activationKey, true));
  world.device.send({ type: "connect_account", connectId: "connect-1", provider: FAKE_PROVIDER.id, level: "act", return: "web" });
  const { frame: consent } = await world.device.until((arrived) => arrived.type === "account_consent", WAIT_MS);
  if (consent.type !== "account_consent") {
    throw new Error("no consent");
  }
  const { query } = await world.server.consent(consent.url);
  expect((await worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), env)).status).toBe(303);
  const { frame } = await world.device.until((arrived) => arrived.type === "account_result" && arrived.outcome === "connected", WAIT_MS);
  return frame.type === "account_result" ? (frame.connection ?? "") : "";
}

/** A pre-approval as the app signs one with its presence key (crypto objects spec, rule 220). */
function preapproval(
  world: World,
  connection: string,
  changes: Partial<{ perms: number; perDay: number; days: number; role: "passcode" | "background" }> = {},
): string {
  const now = Date.now();
  const members: TapeMap = {
    account: world.person.account,
    bundle: world.person.chain.last().head,
    connection,
    perms: changes.perms ?? 0,
    perDay: changes.perDay ?? 20,
    nbf: now,
    exp: now + (changes.days ?? 1) * DAY,
  };
  const signed = world.person.device.sign("preapproval", members, changes.role ?? "passcode");
  if (!signed.ok) {
    throw new Error(`not signed: ${signed.code}`);
  }
  return encodeBase64url(signed.signed);
}

/** A renewal as the app signs one with its background key when a session opens (rule 221). */
function renewal(world: World, item: PreapprovalItem, nbf: number, exp: number): string {
  const members: TapeMap = {
    account: world.person.account,
    bundle: world.person.chain.last().head,
    parent: decodeBase64url(item.id) ?? new Uint8Array(),
    nbf,
    exp,
  };
  const signed = world.person.device.sign("preapproval-renewal", members, "background");
  if (!signed.ok) {
    throw new Error(`not signed: ${signed.code}`);
  }
  return encodeBase64url(signed.signed);
}

async function result(device: Device, requestId: string): Promise<PreapprovalResultFrame> {
  const { frame } = await device.until((arrived) => arrived.type === "preapproval_result" && arrived.requestId === requestId, WAIT_MS);
  if (frame.type !== "preapproval_result") {
    throw new Error("no result");
  }
  return frame;
}

async function set(world: World & { readonly connection: string }, requestId: string, signed: string): Promise<PreapprovalResultFrame> {
  world.device.send(frameOf(world.person, world.activationKey, true));
  world.device.send({ type: "preapproval_set", requestId, connection: world.connection, preapproval: signed });
  return result(world.device, requestId);
}

/** The latest `preapprovals` the device read. */
function listed(device: Device): readonly PreapprovalItem[] {
  return framesOf(device, "preapprovals").at(-1)?.items ?? [];
}

function apiCalls(world: World): number {
  return world.server.requests.filter((request) => request.url.startsWith(FAKE_API)).length;
}

describe("Always approve on a card", () => {
  const appAction = { namespace: "hq", action: "snooze", kind: "app" as const, members: { app: "hq" }, connection: "hq" };

  // Breaks if a card that is never held under a pre-approval (a change in HQ, an edit card) offers one: it would open settings for nothing it covers.
  it("is offered for none of the actions that hold their card whatever covers them", () => {
    expect(offersAlways({ ...appAction, card: true }, "person", false)).toBe(false);
    expect(
      offersAlways({ namespace: "mail", action: "send", kind: "send", members: { to: ["a@example.com"] }, connection: "c", card: true }, "person", false),
    ).toBe(false);
  });

  it("is offered as before for an action a pre-approval could cover, in work the person started, on a connection holding none", () => {
    const tool = { ...appAction, members: { app: "github" }, connection: "conn-1", waits: true as const };
    expect(offersAlways(tool, "person", false)).toBe(true);
    expect(offersAlways(tool, "person", true)).toBe(false);
    expect(offersAlways(tool, "outside", false)).toBe(false);
  });
});

describe("a connection's pre-approval", () => {
  it("is never consulted for an action that reaches no one and pays nothing: an event runs at once, holds nothing and uses none of the day's count", async () => {
    const world = await setUp();
    await set(world, "pre-1", preapproval(world, world.connection));
    const scripted = use(scriptedModel([{ commands: ["sylo help mail note", "sylo mail note --to lunch"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Note lunch" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: WAIT_MS });
    expect(textOf(scripted.calls[1]?.messages.at(-1))).toBe("Noted (200).");
    expect(framesOf(world.device, "held")).toEqual([]);
    expect(framesOf(world.device, "card")).toEqual([]);
    expect(apiCalls(world)).toBe(1);
    expect(listed(world.device)).toEqual([expect.objectContaining({ used: 0 })]);
  });

  it("refuses one for another version of the permissions, another connection, or a background key", async () => {
    const world = await setUp();
    expect(await set(world, "pre-1", preapproval(world, world.connection, { perms: 4 }))).toMatchObject({ outcome: "failed", code: "stale" });
    world.device.send({ type: "preapproval_set", requestId: "pre-2", connection: "other-connection", preapproval: preapproval(world, world.connection) });
    expect(await result(world.device, "pre-2")).toMatchObject({ outcome: "failed", code: "wrong_connection" });
    expect(await set(world, "pre-3", preapproval(world, world.connection, { role: "background" }))).toMatchObject({
      outcome: "failed",
      code: "wrong_key_role",
    });
    expect(listed(world.device)).toEqual([]);
  });

  it("is renewed with a device's background key while it holds, never past 30 days, and dismissed with nothing signed", async () => {
    const world = await setUp();
    await set(world, "pre-1", preapproval(world, world.connection, { days: 3 }));
    const [item] = listed(world.device);
    if (item === undefined) {
      throw new Error("none listed");
    }
    const now = Date.now();
    world.device.send({ type: "preapproval_renew", requestId: "renew-1", connection: world.connection, renewal: renewal(world, item, now, now + item.period) });
    expect(await result(world.device, "renew-1")).toMatchObject({ outcome: "renewed" });
    expect(listed(world.device)[0]?.exp).toBe(now + item.period);
    const past = renewal(world, item, item.first + 28 * DAY, item.ceiling + 1);
    world.device.send({ type: "preapproval_renew", requestId: "renew-2", connection: world.connection, renewal: past });
    expect(await result(world.device, "renew-2")).toMatchObject({ outcome: "failed", code: "wrong_parent" });
    world.device.send({ type: "preapproval_dismiss", requestId: "dismiss-1", connection: world.connection });
    expect(await result(world.device, "dismiss-1")).toMatchObject({ outcome: "dismissed" });
    expect(listed(world.device)).toEqual([]);
    world.device.send({ type: "preapproval_renew", requestId: "renew-3", connection: world.connection, renewal: renewal(world, item, now, now + DAY) });
    expect(await result(world.device, "renew-3")).toMatchObject({ outcome: "failed", code: "not_found" });
  });
});
