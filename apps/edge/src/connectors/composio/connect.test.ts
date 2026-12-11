// Connecting, checking, lapsing, reconciling and removing an account through Composio, end to end in workerd: the Connect Link, the edge's
// callback with Composio's parameters, the account checked with Composio before anything is sealed, and each way that check refuses. The key,
// the fake's credentials and the person's Composio user are canaries: none may reach a log, a frame or plaintext storage but where they belong.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { FAKE_API, FAKE_COMPOSIO_KEY, FAKE_COMPOSIO_LINK, FakeComposio, type FakeComposioStatus, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../main.ts";
import { syloStub } from "../../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../../test-backend.ts";
import { connect, type Device } from "../../test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The fake connector joins the table under the id whose new connections the test bindings send through Composio (`CONNECTOR_EXAMPLE_COMPOSIO`,
// and an auth config per level, `COMPOSIO_AUTH_EXAMPLE_COMPOSIO_<LEVEL>`), and once more under one this edge offers nothing for.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  const native = Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-composio" });
  const throughComposio = Object.freeze({ ...testing.FAKE_CONNECTOR, id: native.id, native });
  const unset = Object.freeze({ ...testing.FAKE_CONNECTOR, id: "example-unset", native: Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-unset" }) });
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), throughComposio, unset]) };
});

// A `mail` namespace whose one handler makes one call through the connection, as a real one does.
vi.mock("../../cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const mail = defineNamespace({ name: "mail", summary: "The person's mail." }, [
    defineCommand(
      {
        namespace: "mail",
        action: "check",
        summary: "Look at the inbox.",
        gate: "read",
        output: { maxChars: 2000 },
        examples: [{ command: "sylo mail check", description: "Look." }],
      },
      async (_flags, call: Call<SyloContext>) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "read" }, call.signal);
        const answer = await account.call({ method: "GET", url: `${FAKE_API}/v1/messages` }, call.signal);
        return `${account.label} ${answer.status}`;
      },
    ),
  ]);
  return { ...actual, commandLineFor: () => CommandLine.build([mail]) };
});

const PROVIDER = "example-composio";
const TOOLKIT = "example_mail";
const AUTH = { read: "ac_example_read", draft: "ac_example_draft", act: "ac_example_act" } as const;
const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
const WEB_RETURN = String(Reflect.get(env, "CONNECT_RETURN_WEB"));

let logged: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly server: FakeProviderServer;
  readonly composio: FakeComposio;
  readonly device: Device;
  readonly activationKey: string;
}

/** The fake provider's API: its "who am I" names the account by subject, as Gmail's profile does by address. */
function providerServer(): FakeProviderServer {
  return new FakeProviderServer({
    api: (request) =>
      request.url === `${FAKE_API}/v1/me`
        ? { status: 200, json: { id: request.subject, email: `${request.subject}@example.com` } }
        : { status: 200, json: { subject: request.subject, path: new URL(request.url).pathname } },
  });
}

/** A person whose device has a session with their Sylo, over a connection of `minor`, and a fake Composio holding the three auth configs. */
async function setUp(minor = 3, caps?: readonly string[]): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = providerServer();
  const composio = new FakeComposio({ upstream: server, toolkits: [{ slug: TOOLKIT, api: [FAKE_API], managed: false }] });
  for (const id of Object.values(AUTH)) {
    composio.authConfig(TOOLKIT, { id });
  }
  serve(backend, server, composio);
  const device = await connect(person.name);
  const activationKey = activationKeyOf(await device.open(0, minor, "test/1.0", caps));
  device.send(sessionFor(person, activationKey));
  await device.drain();
  return { person, backend, server, composio, device, activationKey };
}

/** Sends the Worker's requests for the backend, the fake provider and Composio to each, and keeps what the Worker logged. */
function serve(backend: TestBackend, server: FakeProviderServer, composio: FakeComposio): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (url.startsWith("https://backend.composio.dev/")) {
      return handTo(composio, url, init);
    }
    return url.startsWith(`${FAKE_API}/`) ? handTo(server, url, init) : real(input, init);
  });
  logged = [];
  // biome-ignore lint/suspicious/noConsole: the test reads what the Worker logged.
  const log = console.log;
  vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
    logged.push(lines.map(String).join(" "));
    log(...lines);
  });
}

/** Hands a request to a fake, as the platform's fetch would. */
async function handTo(fake: FakeComposio | FakeProviderServer, url: string, init: RequestInit | undefined): Promise<Response> {
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const body = typeof init?.body === "string" ? init.body : undefined;
  const signal = init?.signal ?? undefined;
  const request = { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }), ...(signal === undefined ? {} : { signal }) };
  const answer = await fake.fetch(url, request);
  return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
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

function subIntentFor(person: TestPerson, activationKey: string): ClientFrame {
  const { id: _, ...frame } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] });
  return frame;
}

function framesOf<T extends ServerFrame["type"]>(device: Device, type: T): Extract<ServerFrame, { type: T }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === type ? [frame as Extract<ServerFrame, { type: T }>] : []));
}

async function consentFor(device: Device, connectId: string): Promise<string> {
  const { frame } = await device.until((arrived) => arrived.type === "account_consent" && arrived.connectId === connectId);
  if (frame.type !== "account_consent") {
    throw new Error("no consent");
  }
  return frame.url;
}

async function resultFor(device: Device, connectId: string): Promise<Extract<ServerFrame, { type: "account_result" }>> {
  const { frame } = await device.until((arrived) => arrived.type === "account_result" && arrived.connectId === connectId, 8000);
  if (frame.type !== "account_result") {
    throw new Error("no result");
  }
  return frame;
}

/** The browser following where Composio sends it: the edge's callback with Composio's parameters on the query. */
function follow(location: string): Promise<Response> {
  return worker.fetch(new Request(location, { redirect: "manual" }), env);
}

/** The account the flow's Connect Link made at the fake, as the link's request answered it. */
function linkedAccount(composio: FakeComposio): string {
  const made = [...composio.accounts.values()].filter((account) => account.callback !== undefined);
  const last = made.at(-1);
  if (last === undefined) {
    throw new Error("no link made");
  }
  return last.id;
}

/** Starts connecting through Composio at `level`, a sub-intent sent first as the app does, and gives the account the link made. */
async function started(world: World, level: "read" | "draft" | "act" = "draft", connectId = "connect-1"): Promise<string> {
  world.device.send(subIntentFor(world.person, world.activationKey));
  world.device.send({ type: "connect_account", connectId, provider: PROVIDER, level, return: "web" });
  const url = await consentFor(world.device, connectId);
  expect(url.startsWith(`${FAKE_COMPOSIO_LINK}/link/`)).toBe(true);
  return linkedAccount(world.composio);
}

/** Connects the fake provider's account `subject` through Composio, and gives its connection's id. */
async function connected(world: World, subject = "ana", connectId = "connect-1"): Promise<string> {
  const account = await started(world, "draft", connectId);
  const answer = await follow(world.composio.finish(account, { subject, scopes: ["mail.read", "mail.draft"] }));
  expect(answer.status).toBe(303);
  const result = await resultFor(world.device, connectId);
  expect(result).toMatchObject({ outcome: "connected", level: "draft" });
  return result.connection ?? "";
}

/** The connection records the backend keeps, opened as the person's device reads them. */
function recordsAt(world: World): Record<string, unknown>[] {
  return world.backend
    .recordsOf(world.person)
    .filter((record) => record.scope === "connectors" && record.deleted !== true)
    .map((record) => {
      const ctx = { use: "record", scope: record.scope, kind: record.kind, id: record.id, version: record.version };
      return { ...JSON.parse(world.person.open(record.scope, ctx, record.envelope)), version: record.version };
    });
}

/** Everything a Sylo's storage holds, its tables and key-value entries, as text. */
function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    const values = tables.flatMap((table) =>
      state.storage.sql
        .exec(`SELECT * FROM ${table}`)
        .toArray()
        .flatMap((row) => Object.values(row).map((value) => (value instanceof ArrayBuffer ? new TextDecoder().decode(value) : String(value)))),
    );
    const entries = [...state.storage.kv.list()].flatMap(([key, value]) => [key, JSON.stringify(value)]);
    return [...values, ...entries].join("\n");
  });
}

/** The person's Composio user id, as their Sylo keeps it. */
function composioUser(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => String(state.storage.kv.get("composioUser")));
}

/** The checks of a flow's account: lists naming the account, which the reconcile's lists of the whole user never do. */
function checksOf(composio: FakeComposio): number {
  return composio.requests.filter((asked) => asked.op === "list" && asked.query.some(([name]) => name === "connected_account_ids")).length;
}

/** Lets the reconcile run again at the next sub-intent, as six hours on would. */
function forgetReconcile(name: string): Promise<void> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    state.storage.kv.delete("composioReconciledAt");
  });
}

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

describe("connecting through Composio", () => {
  it("makes a Connect Link for the person's own Composio user, checks the account with Composio, and seals a record holding no token", async () => {
    const world = await setUp();
    const account = await started(world, "draft");
    const user = await composioUser(world.person.name);
    expect(user).toMatch(/^[\w-]{22}$/);
    const [link] = world.composio.requests.filter((asked) => asked.op === "link");
    const sent = link?.body as { readonly callback_url?: unknown } | undefined;
    const callbackUrl = String(sent?.callback_url);
    expect(link?.body).toEqual({
      auth_config_id: AUTH.draft,
      user_id: user,
      callback_url: expect.stringMatching(/^http.*\/oauth\/callback\?state=[\w-]+\.[\w-]{43}$/),
    });
    expect(callbackUrl.startsWith(`${CALLBACK}?state=`)).toBe(true);
    const location = world.composio.finish(account, { subject: "ana", scopes: ["mail.read", "mail.draft"] });
    const answer = await follow(location);
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(`${WEB_RETURN}?connect=connect-1`);
    const result = await resultFor(world.device, "connect-1");
    expect(result).toEqual({
      type: "account_result",
      connectId: "connect-1",
      outcome: "connected",
      connection: expect.stringMatching(/^[\w-]{22}$/),
      level: "draft",
    });
    // Composio was asked, under the person's user, for the account the link made; then the provider named it through the proxy.
    expect(world.composio.requests.filter((asked) => asked.op !== "list").map((asked) => asked.op)).toEqual(["link", "proxy"]);
    expect(checksOf(world.composio)).toBe(1);
    const list = world.composio.requests.find((asked) => asked.op === "list" && asked.query.some(([name]) => name === "connected_account_ids"));
    expect(list?.query).toEqual(
      expect.arrayContaining([
        ["user_ids", user],
        ["connected_account_ids", account],
      ]),
    );
    expect(recordsAt(world)).toEqual([
      {
        v: 2,
        backend: "composio",
        provider: PROVIDER,
        connection: result.connection,
        label: "ana@example.com",
        subject: "ana",
        level: "draft",
        connectedAt: expect.any(Number),
        generation: 1,
        composio: { account, user, auth: AUTH.draft },
        version: 1,
      },
    ]);
    // No key, credential or Composio id in a log or a frame; storage keeps only the content-free user id in the clear.
    const frames = world.device.arrivals.map(({ frame }) => JSON.stringify(frame)).join("\n");
    const stored = await dumpOf(world.person.name);
    for (const canary of [FAKE_COMPOSIO_KEY, ...world.composio.credentials()]) {
      expect([...logged, frames, stored].join("\n")).not.toContain(canary);
    }
    for (const id of [account, user]) {
      expect([...logged, frames].join("\n")).not.toContain(id);
    }
    // The same callback again finds no flow waiting: the nonce was taken once.
    expect((await follow(location)).status).toBe(400);
    expect(world.composio.deleted).toEqual([]);
  });

  it("connects the same account again under its id, and deletes the earlier grant at Composio without revoking it", async () => {
    const world = await setUp();
    const first = await connected(world, "ana", "connect-1");
    const [earlier] = recordsAt(world).map((record) => (record.composio as { account: string }).account);
    const second = await connected(world, "ana", "connect-2");
    expect(second).toBe(first);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: first, generation: 2, version: 2 })]);
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: earlier, revoke: false }]));
  });

  it("ends consent_failed for Composio's failed, and deletes the account the link made", async () => {
    const world = await setUp();
    const account = await started(world);
    expect((await follow(world.composio.finish(account, "failed"))).status).toBe(303);
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "consent_failed" });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
    expect(recordsAt(world)).toEqual([]);
  });

  it("refuses a callback naming another account than the link made, checking nothing, and deletes the link's account", async () => {
    const world = await setUp();
    const account = await started(world);
    const location = world.composio.finish(account, { subject: "ana", scopes: ["mail.read"] }).replace(account, "ca_someone_else");
    expect((await follow(location)).status).toBe(303);
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "account_unknown" });
    expect(checksOf(world.composio)).toBe(0);
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
  });

  it("refuses an account Composio doesn't list under the person's user, and leaves it alone", async () => {
    const world = await setUp();
    const account = await started(world);
    const location = world.composio.finish(account, { subject: "ana", scopes: ["mail.read"] });
    const held = world.composio.accounts.get(account);
    if (held === undefined) {
      throw new Error("no account");
    }
    world.composio.accounts.set(account, { ...held, user: "someone-else-entirely" });
    expect((await follow(location)).status).toBe(303);
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "account_unknown" });
    expect(world.composio.requests.map((asked) => asked.op)).not.toContain("proxy");
    expect(world.composio.deleted).toEqual([]);
    expect(recordsAt(world)).toEqual([]);
  });

  it("refuses an account on another auth config than the level's, and deletes it", async () => {
    const world = await setUp();
    const account = await started(world, "read");
    const location = world.composio.finish(account, { subject: "ana", scopes: ["mail.read"] });
    const held = world.composio.accounts.get(account);
    if (held === undefined) {
      throw new Error("no account");
    }
    world.composio.accounts.set(account, { ...held, authConfig: AUTH.act });
    expect((await follow(location)).status).toBe(303);
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "account_unknown" });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
  });

  it("waits for a sub-intent to check the account, asking the devices for one, and checks nothing at Composio before it comes", async () => {
    const world = await setUp();
    world.device.send({ type: "connect_account", connectId: "connect-1", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(world.device, "connect-1");
    const account = linkedAccount(world.composio);
    expect((await follow(world.composio.finish(account, { subject: "ana", scopes: ["mail.read"] }))).status).toBe(303);
    const { frame } = await world.device.until((arrived) => arrived.type === "intent_request" && arrived.state === "open");
    expect(frame).toMatchObject({ scope: "connectors", reason: "connect" });
    expect(world.composio.requests.map((asked) => asked.op)).toEqual(["link"]);
    world.device.send(subIntentFor(world.person, world.activationKey));
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "connected", level: "read" });
  });

  it("offers a level only where its auth config is set, and nothing for a connector this edge sends nowhere", async () => {
    const world = await setUp();
    world.device.send({ type: "connect_account", connectId: "connect-1", provider: "example-unset", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "unknown_provider" });
    world.composio.fail("link", { kind: "status", status: 503 });
    world.device.send({ type: "connect_account", connectId: "connect-2", provider: PROVIDER, level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-2")).toMatchObject({ outcome: "failed", code: "unavailable" });
    expect(framesOf(world.device, "account_consent")).toEqual([]);
  });
});

describe("a connection through Composio, once made", () => {
  it("keeps its record while Composio can't delete the account, and removes both once it can", async () => {
    const world = await setUp();
    const id = await connected(world);
    const [account] = recordsAt(world).map((record) => (record.composio as { account: string }).account);
    world.composio.fail("delete", { kind: "status", status: 503 });
    world.device.send({ type: "disconnect_account", connectId: "remove-1", connection: id });
    expect(await resultFor(world.device, "remove-1")).toMatchObject({ outcome: "failed", code: "unavailable" });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: id })]);
    world.device.send({ type: "disconnect_account", connectId: "remove-2", connection: id });
    expect(await resultFor(world.device, "remove-2")).toEqual({ type: "account_result", connectId: "remove-2", outcome: "disconnected", connection: id });
    // Our own app inside Composio: the grant isn't revoked at the provider, where our native client may share it.
    expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([]));
  });

  it("lapses when the provider refuses Composio's credential and Composio says the account expired", async () => {
    const world = await setUp();
    const id = await connected(world);
    const [account] = recordsAt(world).map((record) => (record.composio as { account: string }).account);
    world.composio.setStatus(account ?? "", "EXPIRED");
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["It needs connecting again."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(textOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error not_connected: The account isn't connected any more/);
    await vi.waitFor(() =>
      expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: id, lapsed: true, generation: 2, composio: expect.any(Object) })]),
    );
    expect(world.server.requests.filter((asked) => asked.url.endsWith("/v1/messages"))).toEqual([]);
  });

  it("reconciles under a sub-intent: an expired account lapses its connection, and stuck and orphaned accounts are deleted", async () => {
    const world = await setUp();
    const id = await connected(world);
    const user = await composioUser(world.person.name);
    const [account] = recordsAt(world).map((record) => (record.composio as { account: string }).account);
    const at = (status: FakeComposioStatus) => world.composio.connect({ user, authConfig: AUTH.read, subject: "bo", scopes: [], status });
    const stuck = at("INITIATED");
    const orphan = at("ACTIVE");
    const elsewhere = world.composio.connect({ user: "another-person-user", authConfig: AUTH.read, subject: "cy", scopes: [] });
    world.composio.setStatus(account ?? "", "EXPIRED");
    await forgetReconcile(world.person.name);
    world.device.send(subIntentFor(world.person, world.activationKey));
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: id, lapsed: true, generation: 2 })]));
    await vi.waitFor(() =>
      expect(world.composio.deleted).toEqual(
        expect.arrayContaining([
          { id: stuck, revoke: false },
          { id: orphan, revoke: false },
        ]),
      ),
    );
    expect(world.composio.deleted.map((deleted) => deleted.id)).not.toContain(account);
    expect(world.composio.accounts.has(elsewhere)).toBe(true);
    // Once done, it waits its hours before listing again.
    const lists = world.composio.requests.filter((asked) => asked.op === "list").length;
    world.device.send(subIntentFor(world.person, world.activationKey));
    await world.device.drain();
    expect(world.composio.requests.filter((asked) => asked.op === "list")).toHaveLength(lists);
  });

  it("lapses a connection whose account was deleted at Composio behind its back", async () => {
    const world = await setUp();
    const id = await connected(world);
    const [account] = recordsAt(world).map((record) => (record.composio as { account: string }).account);
    world.composio.forget(account ?? "");
    await forgetReconcile(world.person.name);
    world.device.send(subIntentFor(world.person, world.activationKey));
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: id, lapsed: true })]));
  });
});

describe("the connectors frame", () => {
  it("tells a connection of minor 74 what each connector offers here, and an older one nothing", async () => {
    const world = await setUp(74);
    const [frame] = framesOf(world.device, "connectors");
    expect(frame?.connectors).toEqual(
      expect.arrayContaining([
        { id: PROVIDER, offered: true, backend: "composio", levels: ["read", "draft", "act"], move: "off" },
        { id: "gmail", offered: true, backend: "native", levels: ["read", "draft", "act"], move: "off" },
        { id: "example-unset", offered: false, move: "off" },
      ]),
    );
    const older = await connect(world.person.name);
    expect((await older.open(0, 73)).filter((synced) => synced.type === "connectors")).toEqual([]);
  });

  it("names each connector to a connection that says connector_names", async () => {
    const world = await setUp(CAPS_MINOR, ["connector_names"]);
    expect(framesOf(world.device, "connectors")[0]?.connectors).toEqual(
      expect.arrayContaining([
        { id: "gmail", offered: true, backend: "native", levels: ["read", "draft", "act"], move: "off", name: "Gmail" },
        { id: "example-unset", offered: false, move: "off", name: expect.any(String) },
      ]),
    );
  });

  it("names none to a connection that does not say connector_names", async () => {
    const world = await setUp(CAPS_MINOR, ["catalogue_connect"]);
    const [frame] = framesOf(world.device, "connectors");
    expect(frame?.connectors.length).toBeGreaterThan(0);
    expect(frame?.connectors.every((connector) => connector.name === undefined)).toBe(true);
  });
});
