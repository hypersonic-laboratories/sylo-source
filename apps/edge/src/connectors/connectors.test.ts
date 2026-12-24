// Connecting and using an account end to end in workerd, against the connectors' fake provider and a backend that checks every request: the flow,
// the edge's callback, the exchange and the sealed record; a handler's calls, renewals and a lapse; removing an account; and the sub-intents all
// of it waits for. Tokens are canaries: none may show up in the model's context, a result, an error, a log or plaintext storage.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { checkConsent } from "@sylo/connectors/consent";
import { FAKE_API, FAKE_CLIENT, FAKE_COMPOSIO_KEY, FAKE_ORIGIN, FAKE_PROVIDER, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { TapeMap } from "@sylo/crypto";
import type { StreamFn } from "@sylo/loop/agent-run";
import { withoutKept } from "@sylo/loop/on-file";
import { LAB_ANSWER_LINE } from "@sylo/loop/recall";
import { outcomesRead, readingModel, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { PERMISSIONS_MINOR, type PermissionsResultFrame } from "@sylo/protocol/client/connector-permissions";
import { type ClientFrame, type ServerFrame, STICKERS_MINOR } from "@sylo/protocol/client/frames";
import { DIGEST_HEADER } from "@sylo/protocol/work-ledger-text";
import { afterEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { IssuedTokens, type TokenKeyEnv } from "../home/issued.ts";
import worker from "../main.ts";
import { SEALED_TABLES } from "../sealed-store.ts";
import { Sylo, syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../test-backend.ts";
import { connect, connectCompanion, type Device } from "../test-device.ts";
import { appsHeld, INTENT_RECONNECT_MS, INTENT_TURN_WAIT_MS, INTENT_WAIT_MS } from "./connectors.ts";
import { levelOnText } from "./refused.ts";
import { CONNECTOR_TABLES, ConnectorStore } from "./store.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The fake connector joins the table, serving `mail` as Gmail does through either backend; a copy whose client this edge doesn't have; and a
// copy whose new connections this edge sends through Composio (`CONNECTOR_EXAMPLE_COMPOSIO` in the test bindings).
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  const { nativeEntry } = await import("@sylo/connectors/entry");
  const unset = nativeEntry(Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-unset" }));
  const native = Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-composio" });
  const throughComposio = Object.freeze({ ...testing.FAKE_CONNECTOR, id: native.id, native });
  // Two of one family, which the provider ends the grant of at once, and one that rotates its refresh tokens with a grace for them.
  const kin = (suffix: string) => nativeEntry(Object.freeze({ ...testing.FAKE_PROVIDER, id: `example-kin-${suffix}`, family: "example-kin" }));
  const rotating = nativeEntry(Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-rotating", refresh: "rotating", refreshGraceMs: 60_000 }));
  const rotatingBare = nativeEntry(Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-bare-rotating", refresh: "rotating" }));
  // A copy with both backends whose native connection replaces the person's connections through Composio (rule 115), as Notion's does.
  const superseding = Object.freeze({
    ...testing.FAKE_CONNECTOR,
    id: "example-supersede",
    native: Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-supersede" }),
    supersedes: "composio" as const,
  });
  return {
    ...actual,
    ...actual.connectorTable([
      ...actual.CONNECTORS.values(),
      testing.FAKE_CONNECTOR,
      unset,
      throughComposio,
      kin("a"),
      kin("b"),
      rotating,
      rotatingBare,
      superseding,
    ]),
  };
});

// A `mail` namespace whose handlers reach the connection the way a real one will: `check` makes one call, `twice` two at once; `apps` lists
// the live connections serving `mail`, and `elsewhere` asks for a connection of a provider the person has none of.
vi.mock("../cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const commands = [
    ["check", 1],
    ["twice", 2],
  ] as const;
  const look = (action: string) => ({
    namespace: "mail",
    action,
    summary: "Look at the inbox.",
    gate: "read" as const,
    output: { maxChars: 2000 },
    examples: [{ command: `sylo mail ${action}`, description: "Look." }],
  });
  const apps = defineCommand(look("apps"), async (_flags, call: Call<SyloContext>) => {
    const listed = (await call.ctx.connectors.connected?.("mail", call.signal)) ?? [];
    return listed.length === 0 ? "none" : listed.map((app) => `${app.provider} ${app.level}`).join(", ");
  });
  const every = defineCommand(look("every"), async (_flags, call: Call<SyloContext>) => {
    const held = (await call.ctx.connectors.accounts?.("mail", "read", call.signal)) ?? [];
    return held.length === 0 ? "none" : held.map((choice) => `${choice.provider} ${choice.state}`).join(", ");
  });
  const elsewhere = defineCommand(look("elsewhere"), async (_flags, call: Call<SyloContext>) => {
    const account = await call.ctx.connectors.connection({ namespace: "mail", provider: "example-elsewhere", level: "read" }, call.signal);
    return account.label;
  });
  // A send as far as the account goes: it needs the act level, and makes one call that changes something.
  const send = defineCommand(look("send"), async (_flags, call: Call<SyloContext>) => {
    const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act" }, call.signal);
    const sent = await account.call({ method: "POST", url: "https://api.example.com/v1/messages/send" }, call.signal);
    return `${account.label} ${sent.status}`;
  });
  const mail = defineNamespace({ name: "mail", summary: "The person's mail." }, [
    apps,
    every,
    elsewhere,
    send,
    ...commands.map(([action, calls]) =>
      defineCommand(
        {
          namespace: "mail",
          action,
          summary: "Look at the inbox.",
          gate: "read",
          output: { maxChars: 2000 },
          examples: [{ command: `sylo mail ${action}`, description: "Look." }],
        },
        async (_flags, call: Call<SyloContext>) => {
          const account = await call.ctx.connectors.connection({ namespace: "mail", level: "read" }, call.signal);
          const answers = await Promise.all(
            Array.from({ length: calls }, () => account.call({ method: "GET", url: `https://api.example.com/v1/messages` }, call.signal)),
          );
          return `${account.label} ${answers.map((answer) => `${answer.status} ${answer.text}`).join(" ")}`;
        },
      ),
    ),
  ]);
  // `sylo task` as everyone has it, so a task's command is refused and its end is seen as in a person's chat.
  const { syloNamespaces } = await import("@sylo/cli/catalog");
  const task = syloNamespaces({ testActions: false }).filter((namespace) => namespace.definition.name === "task");
  return { ...actual, commandLineFor: () => CommandLine.build([mail, ...task]) };
});

const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
const WEB_RETURN = String(Reflect.get(env, "CONNECT_RETURN_WEB"));
/** How long after a person's latest message their batch closes and a turn may start: the loop's inbox's quiet window, and a little more. */
const INBOX_QUIET_MS = 1000;

/** Every line the Worker logged in the test. */
let logged: string[] = [];

/**
 * While set, the provider's token endpoint holds the next renewal until it is released: a renewal under way while something else happens. A flag
 * and a timer, as a promise made here can't be waited on from a person's object.
 */
let renewalGate: { arrived: boolean; released: boolean } | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  renewalGate = undefined;
});

/** Holds renewals at the provider's token endpoint from now on, until `release`; `reached` waits for the first one to be there. */
function holdRenewals() {
  const gate = { arrived: false, released: false };
  renewalGate = gate;
  return {
    reached: () => vi.waitFor(() => expect(gate.arrived).toBe(true), { timeout: 8000 }),
    release: () => {
      gate.released = true;
    },
  };
}

/** Sends the Worker's requests for the backend to `backend`, for the fake provider to `server`, and for Composio to `composio`. */
function serve(backend: TestBackend, server: FakeProviderServer, composio: FakeComposio): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (url.startsWith("https://backend.composio.dev/")) {
      return toComposio(composio, url, init);
    }
    if (url.startsWith(`${FAKE_ORIGIN}/`) || url.startsWith(`${FAKE_API}/`)) {
      return toProvider(server, url, init);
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

/** Hands a request for the fake provider to it, as the platform's fetch would. */
async function toProvider(server: FakeProviderServer, url: string, init: RequestInit | undefined): Promise<Response> {
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const body = typeof init?.body === "string" ? init.body : undefined;
  const answer = await server.fetch(url, { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }) });
  // A renewal the provider has answered is held on its way back, so that what the person does meanwhile lands with the answer under way.
  if (renewalGate !== undefined && url === FAKE_PROVIDER.token && String(body).includes("grant_type=refresh_token")) {
    renewalGate.arrived = true;
    while (!renewalGate.released) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
}

/** Hands a request for Composio's API to the fake, as the platform's fetch would. */
async function toComposio(composio: FakeComposio, url: string, init: RequestInit | undefined): Promise<Response> {
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const body = typeof init?.body === "string" ? init.body : undefined;
  const signal = init?.signal ?? undefined;
  const answer = await composio.fetch(url, {
    method: init?.method ?? "GET",
    headers,
    ...(body === undefined ? {} : { body }),
    ...(signal === undefined ? {} : { signal }),
  });
  return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
}

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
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

/**
 * Your Sylo speaks minor 2 until approvals land with minor 3, so connections are moved to 3 here, as a `hello` of 3 will settle them then: every
 * frame of 1.3 is then taken and sent.
 */
async function speakMinorThree(person: TestPerson): Promise<void> {
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    for (const socket of state.getWebSockets()) {
      socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), minor: 3 });
    }
  });
}

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly server: FakeProviderServer;
  readonly composio: FakeComposio;
  readonly device: Device;
  readonly activationKey: string;
}

/** A person whose device has a session with their Sylo, over a connection of minor 3. */
async function setUp(options: { readonly rotating?: boolean; readonly zone?: string } = {}): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = new FakeProviderServer();
  server.rotateRefresh = options.rotating === true;
  server.graceMs = options.rotating === true ? 60_000 : 0;
  const composio = new FakeComposio({ upstream: server, toolkits: [{ slug: "example_mail", api: [FAKE_API], managed: false }] });
  serve(backend, server, composio);
  const device = await connect(person.name);
  // A hello that names the person's zone is of a later minor than 3, which takes every frame of 1.3 as well.
  if (options.zone !== undefined) {
    device.send({ type: "hello", minor: STICKERS_MINOR, afterSeq: 0, client: "test/1.0", zone: options.zone });
  }
  const activationKey = activationKeyOf(options.zone === undefined ? await device.open(0, 3) : await device.drain());
  device.send(sessionFor(person, activationKey));
  await device.drain();
  if (options.zone === undefined) {
    await speakMinorThree(person);
  }
  return { person, backend, server, composio, device, activationKey };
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

function callback(query: string): Promise<Response> {
  return worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), env);
}

/** Connects the fake provider's account at `level`, with a sub-intent sent first, as the app does. */
async function connected(
  world: World,
  level: "read" | "draft" | "act" = "draft",
  connectId = "connect-1",
  provider = FAKE_PROVIDER.id,
  subject = "subject-1",
  email = "ana@example.com",
): Promise<string> {
  world.device.send(subIntentFor(world.person, world.activationKey));
  world.device.send({ type: "connect_account", connectId, provider, level, return: "web" });
  const url = await consentFor(world.device, connectId);
  const { query } = await world.server.consent(url, { kind: "allow", subject, email });
  const answer = await callback(query);
  expect(answer.status).toBe(303);
  const result = await resultFor(world.device, connectId);
  expect(result).toMatchObject({ outcome: "connected" });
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

/** Everything a Sylo's storage holds, its tables and key-value entries, as text a canary could be found in. */
function dumpOf(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    const tables = state.storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'")
      .toArray()
      .map((row) => String(row.name));
    expect(tables).toEqual(expect.arrayContaining([...SEALED_TABLES, ...CONNECTOR_TABLES]));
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

/** Asserts that no token the provider issued, no code, and the client's secret show in `texts`. */
function expectNoSecrets(server: FakeProviderServer, texts: readonly string[]): void {
  expect(server.issued.length).toBeGreaterThan(0);
  for (const secret of [...server.issued, FAKE_CLIENT.clientSecret]) {
    for (const text of texts) {
      expect(text).not.toContain(secret);
    }
  }
}

/** The connections as kept in the clear, each envelope left out: all that storage says of them without keys. */
function plainRows(name: string): Promise<Record<string, unknown>[]> {
  return runInDurableObject(syloStub(env, name), (_instance, state) =>
    state.storage.sql
      .exec("SELECT * FROM connections ORDER BY id")
      .toArray()
      .map(({ envelope: _, ...row }) => row),
  );
}

/** The loop fences what a command brought from an app (`fence-outside.ts`); these tests are about the text inside, so the two marker lines are taken off. */
const resultOf = (message: Parameters<typeof textOf>[0]): string =>
  textOf(message)
    .replace(/^\[outside content [0-9a-f]+ from [^\n]*\]\n/u, "")
    .replace(/\n\[end of outside content [0-9a-f]+\]$/u, "");

/** The line a recall block ends with on every message (`LAB_ANSWER_LINE`) is not what these tests are about: it is taken off. */
const withoutAnswerLine = (text: string): string => text.replace(`\n\n${LAB_ANSWER_LINE}`, "").replace(LAB_ANSWER_LINE, "");

/** The work ledger's board follows the person's words and the apps line on every message: these tests are about the apps line, so the board is taken off. */
const withoutLedger = (text: string): string => {
  const at = text.indexOf(DIGEST_HEADER);
  return at === -1 ? text : text.slice(0, at).replace(/\n+$/u, "");
};

/** The person's message as the model reads it in the turn `text` starts: their words, and the connected apps' line when there is one. */
async function seenWith(world: World, clientMessageId: string, text: string): Promise<string> {
  const scripted = use(scriptedModel([{ text: ["Noted."] }]));
  world.device.send({ type: "send", clientMessageId, text });
  await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: 8000 });
  return withoutLedger(withoutAnswerLine(withoutKept(textOf(scripted.calls[0]?.messages.at(-1)))));
}

async function restart(name: string): Promise<void> {
  await runInDurableObject(syloStub(env, name), (_instance, state) => state.abort("deploy")).catch(() => undefined);
}

describe("connecting an account", () => {
  it("sends a consent URL the device can check, takes the callback once, exchanges the code, and seals the record", async () => {
    const world = await setUp();
    const { person, backend, server, device, activationKey } = world;
    device.send(subIntentFor(person, activationKey));
    device.send({ type: "connect_account", connectId: "connect-1", provider: FAKE_PROVIDER.id, level: "draft", return: "web" });
    const url = await consentFor(device, "connect-1");
    expect(checkConsent({ authorize: FAKE_PROVIDER.authorize, callback: CALLBACK, url })).toEqual({ ok: true });
    const { query } = await server.consent(url, { kind: "allow", email: "ana@example.com", subject: "ana-1" });
    const answer = await callback(query);
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(`${WEB_RETURN}?connect=connect-1`);
    const result = await resultFor(device, "connect-1");
    expect(result).toEqual({
      type: "account_result",
      connectId: "connect-1",
      outcome: "connected",
      connection: expect.stringMatching(/^[\w-]{22}$/),
      level: "draft",
    });
    // The code went to the token endpoint once, with the verifier and the client's secret.
    expect(server.requests.filter((asked) => asked.grant === "authorization_code")).toEqual([
      expect.objectContaining({ names: ["grant_type", "code", "redirect_uri", "client_id", "code_verifier", "client_secret"] }),
    ]);
    // The backend holds the record sealed, which the person's device opens: the tokens, the level, the account.
    const [record] = recordsAt(world);
    expect(record).toMatchObject({
      v: 1,
      provider: FAKE_PROVIDER.id,
      connection: result.connection,
      label: "ana@example.com",
      subject: "ana-1",
      level: "draft",
      generation: 1,
      access: server.issued.find((token) => token.startsWith("fake-access-")),
      refresh: server.issued.find((token) => token.startsWith("fake-refresh-")),
      version: 1,
    });
    expect(
      backend
        .recordsOf(person)
        .map((kept) => new TextDecoder().decode(kept.envelope))
        .join("\n"),
    ).not.toContain("fake-");
    expectNoSecrets(server, [await dumpOf(person.name), ...logged]);
    // A callback sent again finds no flow waiting for it.
    expect((await callback(query)).status).toBe(400);
  });

  it("answers the browser 400 for a state that names no flow, or comes twice", async () => {
    const world = await setUp();
    world.device.send({ type: "connect_account", connectId: "connect-1", provider: FAKE_PROVIDER.id, level: "read", return: "native" });
    const url = await consentFor(world.device, "connect-1");
    const state = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("state") ?? "";
    const [route] = state.split(".");
    for (const query of [
      "code=abc",
      `state=${route}.${"A".repeat(43)}&code=abc`,
      `state=${"a".repeat(64)}.${"A".repeat(43)}&code=abc`,
      `state=${state}&state=${state}&code=abc`,
      `state=${route}&code=abc`,
    ]) {
      const answer = await callback(query);
      expect(answer.status).toBe(400);
      expect(answer.headers.get("location")).toBeNull();
      expect(await answer.text()).toContain("can’t be used");
    }
    // The flow still waits: the right state goes back to the native apps' address.
    const { query } = await world.server.consent(url);
    const answer = await callback(query);
    expect(answer.headers.get("location")).toBe(`${String(Reflect.get(env, "CONNECT_RETURN_NATIVE"))}?connect=connect-1`);
    expect(logged.filter((line) => line.includes("oauth.callback"))).toEqual(
      Array.from({ length: 6 }, (_, index) => expect.stringContaining(index < 5 ? "400" : "303")),
    );
    expect(logged.join("\n")).not.toContain(state);
  });

  it("returns a build whose hello named its own scheme in it, only where the deployment lists the scheme, and in the deployment's own otherwise", async () => {
    const world = await setUp();
    const native = String(Reflect.get(env, "CONNECT_RETURN_NATIVE"));
    expect([native, Reflect.get(env, "CONNECT_RETURN_SCHEMES")]).toEqual(["sylo://connected", "sylo-staging,sylo-dev"]);
    /** Makes the connection one whose hello named `scheme`, as `markClient` keeps it, or none. */
    const saidScheme = async (scheme: string | undefined): Promise<void> => {
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        for (const socket of state.getWebSockets()) {
          const { scheme: _, ...kept } = socket.deserializeAttachment() as { scheme?: string };
          socket.serializeAttachment(scheme === undefined ? kept : { ...kept, scheme });
        }
      });
    };
    const returned = async (connectId: string, to: "web" | "native", scheme: string | undefined, tamper = (state: string) => state) => {
      await saidScheme(scheme);
      world.device.send(subIntentFor(world.person, world.activationKey));
      world.device.send({ type: "connect_account", connectId, provider: FAKE_PROVIDER.id, level: "read", return: to });
      const url = await consentFor(world.device, connectId);
      const state = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("state") ?? "";
      const { query } = await world.server.consent(url);
      const sent = new URLSearchParams(query);
      sent.set("state", tamper(sent.get("state") ?? ""));
      const answer = await callback(sent.toString());
      return { parts: state.split(".").length, scheme: state.split(".")[2], status: answer.status, location: answer.headers.get("location") };
    };
    // Named and listed: the state carries it, and the return is the deployment's own address in that scheme.
    expect(await returned("connect-1", "native", "sylo-staging")).toEqual({
      parts: 3,
      scheme: "sylo-staging",
      status: 303,
      location: "sylo-staging://connected?connect=connect-1",
    });
    // None named: the state and the return are as they always were.
    expect(await returned("connect-2", "native", undefined)).toEqual({ parts: 2, scheme: undefined, status: 303, location: `${native}?connect=connect-2` });
    // One of the app's schemes the deployment does not list: the deployment's own.
    expect((await returned("connect-3", "native", "sylo-other")).location).toBe(`${native}?connect=connect-3`);
    // A web return never reads one, from the connection or from a state someone changed on the way.
    const web = `${String(Reflect.get(env, "CONNECT_RETURN_WEB"))}?connect=`;
    expect(await returned("connect-5", "web", "sylo-staging")).toMatchObject({ parts: 2, location: `${web}connect-5` });
    expect((await returned("connect-6", "web", undefined, (state) => `${state}.sylo-staging`)).location).toBe(`${web}connect-6`);
    // A state changed on the way picks only among the deployment's own: a listed scheme, or nothing; never an address of the changer's.
    expect((await returned("connect-7", "native", undefined, (state) => `${state}.sylo-dev`)).location).toBe("sylo-dev://connected?connect=connect-7");
    const swapped = await returned("connect-8", "native", "sylo-staging", (state) => state.replace(/\.sylo-staging$/, ".sylo-evil"));
    expect(swapped.location).toBe(`${native}?connect=connect-8`);
    for (const [index, scheme] of ["https", "javascript", "sylo-staging://evil.example/", "SYLO-STAGING", ""].entries()) {
      const refused = await returned(`connect-9${index}`, "native", undefined, (state) => `${state}.${scheme}`);
      expect([scheme, refused.status, refused.location]).toEqual([scheme, 400, null]);
    }
  });

  it("ends declined when the person refuses at the provider, and failed for a provider it can't connect", async () => {
    const world = await setUp();
    world.device.send({ type: "connect_account", connectId: "connect-1", provider: FAKE_PROVIDER.id, level: "read", return: "web" });
    const { query } = await world.server.consent(await consentFor(world.device, "connect-1"), { kind: "deny" });
    expect((await callback(query)).status).toBe(303);
    expect(await resultFor(world.device, "connect-1")).toEqual({ type: "account_result", connectId: "connect-1", outcome: "declined" });
    world.device.send({ type: "connect_account", connectId: "connect-2", provider: "unknown-mail", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-2")).toMatchObject({ outcome: "failed", code: "unknown_provider" });
    // The provider is in the table, but this edge has no client for it.
    world.device.send({ type: "connect_account", connectId: "connect-3", provider: "example-unset", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-3")).toMatchObject({ outcome: "failed", code: "unknown_provider" });
    expect(world.server.requests.filter((asked) => asked.grant !== undefined)).toEqual([]);
  });

  it("keeps the code sealed through a restart, asks for a sub-intent, and exchanges once one comes", async () => {
    const world = await setUp();
    const { person, server, device } = world;
    device.send({ type: "connect_account", connectId: "connect-1", provider: FAKE_PROVIDER.id, level: "act", return: "web" });
    const url = await consentFor(device, "connect-1");
    await restart(person.name);
    const { query } = await server.consent(url);
    expect((await callback(query)).status).toBe(303);
    // No session and no sub-intent since the restart: the code waits, sealed, and nothing went to the token endpoint.
    expect(server.requests.filter((asked) => asked.grant !== undefined)).toEqual([]);
    expectNoSecrets(server, [await dumpOf(person.name)]);
    // A connection opened since waits for keys: moved to minor 3 first, its sync then holds the open request.
    const again = await connect(person.name);
    const activationKey = activationKeyOf(await again.open(0, 3));
    await speakMinorThree(person);
    again.send(sessionFor(person, activationKey));
    const synced = await again.drain();
    const request = synced.find((frame) => frame.type === "intent_request");
    expect(request).toMatchObject({ state: "open", scope: "connectors", reason: "connect" });
    again.send(subIntentFor(person, activationKey));
    expect(await resultFor(again, "connect-1")).toMatchObject({ outcome: "connected", level: "act" });
    await vi.waitFor(() =>
      expect(framesOf(again, "intent_request").at(-1)).toMatchObject({
        requestId: request?.type === "intent_request" ? request.requestId : "",
        state: "closed",
      }),
    );
  });

  it("connects the same account again under its id, with the next generation", async () => {
    const world = await setUp();
    const first = await connected(world, "read", "connect-1");
    const second = await connected(world, "act", "connect-2");
    expect(second).toBe(first);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: first, level: "act", generation: 2, version: 2 })]);
  });
});

describe("a connection through Composio", () => {
  const composioAccount = { account: "ca_example1", user: "user-example-0001", auth: "ac_example1" };
  const composioId = "composio-mail-00000001";

  /** A Composio record of the fake connector's, sealed as a device writes one and kept at the backend: no token anywhere in it. */
  function composioRecord(world: World): void {
    const record = {
      v: 2,
      backend: "composio",
      provider: FAKE_PROVIDER.id,
      connection: composioId,
      label: "ana@example.com",
      subject: "ana@example.com",
      level: "act",
      connectedAt: Date.now(),
      generation: 1,
      composio: composioAccount,
    };
    const ctx = { use: "record", scope: "connectors", kind: "connection", id: composioId, version: 1 };
    world.backend.putRecord(world.person, {
      scope: "connectors",
      kind: "connection",
      id: composioId,
      version: 1,
      envelope: world.person.seal("connectors", ctx, JSON.stringify(record)),
    });
  }

  it("serves a handler from its record through Composio's proxy, and neither the key nor an id reaches the model or a log", async () => {
    const world = await setUp();
    composioRecord(world);
    world.composio.authConfig("example_mail", { id: composioAccount.auth });
    world.composio.connect({ id: composioAccount.account, user: composioAccount.user, authConfig: composioAccount.auth, subject: "subject-7", scopes: [] });
    world.device.send(subIntentFor(world.person, world.activationKey));
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Nothing new."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new in my mail?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    // The record's backend, not the connector's setting, picked Composio, which called the provider with a credential of its own.
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toContain('ana@example.com 200 {"subject":"subject-7","path":"/v1/messages"');
    // The reconcile may list the person's accounts beside the call (connectors spec, rule 78): only the proxy call is the handler's.
    expect(world.composio.requests.filter((asked) => asked.op !== "list")).toEqual([expect.objectContaining({ op: "proxy", key: true })]);
    expect(world.server.requests).toEqual([expect.objectContaining({ url: `${FAKE_API}/v1/messages`, method: "GET" })]);
    const audit = logged
      .filter((line) => line.startsWith('{"event":"composio.call"') && !line.includes('"op":"list"'))
      .map((line) => JSON.parse(line) as unknown);
    expect(audit).toEqual([expect.objectContaining({ op: "proxy", toolkit: "example_mail", connection: composioId, code: "ok", status: 200, upstream: 200 })]);
    const seen = scripted.calls.flatMap((call) => call.messages.map((message) => JSON.stringify(message))).join("\n");
    for (const canary of [...Object.values(composioAccount), FAKE_COMPOSIO_KEY, ...world.composio.credentials()]) {
      expect([seen, ...logged].join("\n")).not.toContain(canary);
    }
  });

  it("fails a call Composio says the account can't make as not connected, sending nothing to the provider", async () => {
    const world = await setUp();
    composioRecord(world);
    world.device.send(subIntentFor(world.person, world.activationKey));
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Not now."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new in my mail?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    // The fake Composio has no such account, as when it was deleted behind our back.
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toBe(
      "error not_connected: The account isn't connected any more; the person can connect it again in the app.",
    );
    expect(world.server.requests).toEqual([]);
  });
});

describe("a connector that supersedes its Composio connections", () => {
  const composioAccount = { account: "ca_example9", user: "user-example-0009", auth: "ac_example9" };
  const composioId = "composio-super-0000001";

  /** A Composio record of the superseding connector, sealed as a device writes one and kept at the backend. */
  function plant(world: World, provider: string): void {
    const record = {
      v: 2,
      backend: "composio",
      provider,
      connection: composioId,
      label: "Notion",
      subject: composioAccount.account,
      level: "read",
      connectedAt: Date.now(),
      generation: 1,
      composio: composioAccount,
    };
    const ctx = { use: "record", scope: "connectors", kind: "connection", id: composioId, version: 1 };
    world.backend.putRecord(world.person, {
      scope: "connectors",
      kind: "connection",
      id: composioId,
      version: 1,
      envelope: world.person.seal("connectors", ctx, JSON.stringify(record)),
    });
    world.composio.authConfig("example_mail", { id: composioAccount.auth });
    world.composio.connect({ id: composioAccount.account, user: composioAccount.user, authConfig: composioAccount.auth, subject: "subject-9", scopes: [] });
  }

  it("deletes the person's connection through Composio once the native one is sealed, and leaves only the native one", async () => {
    const world = await setUp();
    plant(world, "example-supersede");
    const id = await connected(world, "read", "connect-1", "example-supersede");
    await vi.waitFor(() => expect(world.composio.deleted.map((each) => each.id)).toEqual([composioAccount.account]), { timeout: 8000 });
    await vi.waitFor(() => expect(recordsAt(world).map((record) => record.connection)).toEqual([id]), { timeout: 8000 });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ provider: "example-supersede", level: "read" })]);
  });

  it("keeps the Composio record when Composio refuses the delete, and still seals the native one beside it (rule 115)", async () => {
    const world = await setUp();
    plant(world, "example-supersede");
    world.composio.fail("delete", { kind: "status", status: 503 }, 8);
    const id = await connected(world, "read", "connect-1", "example-supersede");
    await vi.waitFor(() => expect(world.composio.requests.filter((asked) => asked.op === "delete").length).toBeGreaterThan(0), { timeout: 8000 });
    await vi.waitFor(
      () =>
        expect(
          recordsAt(world)
            .map((record) => record.connection)
            .sort(),
        ).toEqual([composioId, id].sort()),
      { timeout: 8000 },
    );
    // nothing was deleted at Composio, so the old account is still there for the person to remove in the app
    expect(world.composio.deleted).toEqual([]);
    expect(world.composio.accounts.has(composioAccount.account)).toBe(true);
  });

  it("leaves a Composio connection of a connector that doesn't supersede, where a native one is connected beside it", async () => {
    const world = await setUp();
    plant(world, FAKE_PROVIDER.id);
    await connected(world, "read", "connect-1");
    expect(world.composio.deleted).toEqual([]);
    expect(recordsAt(world).map((record) => record.connection)).toContain(composioId);
  });
});

describe("using a connection", () => {
  it("calls the provider for a handler, renews an expired token, and no token reaches the model, a result, a log or storage", async () => {
    const world = await setUp();
    const { person, server, device } = world;
    await connected(world);
    server.expireAccess();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Your inbox has one message."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "Anything new in my mail?" });
    await vi.waitFor(() => expect(framesOf(device, "message").some((message) => message.from === "sylo")).toBe(true), { timeout: 8000 });
    const result = resultOf(scripted.calls[1]?.messages.at(-1));
    expect(result).toContain("ana@example.com 200");
    expect(result).toContain("Lunch on Friday");
    expect(server.requests.filter((asked) => asked.grant === "refresh_token")).toHaveLength(1);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 2, version: 2 })]));
    const context = scripted.calls.flatMap((call) => call.messages.map((message) => JSON.stringify(message)));
    expectNoSecrets(server, [...context, await dumpOf(person.name), ...logged, ...device.arrivals.map(({ frame }) => JSON.stringify(frame))]);
  });

  it("renews once for two calls that need it at once", async () => {
    const world = await setUp();
    await connected(world);
    world.server.expireAccess();
    const scripted = use(scriptedModel([{ commands: ["sylo mail twice"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Check twice" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^ana@example\.com 200 .* 200 /);
    expect(world.server.requests.filter((asked) => asked.grant === "refresh_token")).toHaveLength(1);
  });

  it("lapses the connection when the provider refuses the refresh token, and says not_connected", async () => {
    const world = await setUp();
    const id = await connected(world);
    world.server.expireAccess();
    world.server.revokeAll();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { commands: ["sylo mail check"] }, { text: ["It needs connecting again."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(3), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error not_connected: The account isn't connected any more/);
    expect(resultOf(scripted.calls[2]?.messages.at(-1))).toMatch(/^error not_connected: No connected account serves this/);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: id, lapsed: true, generation: 2 })]));
    const [lapsed] = recordsAt(world);
    expect(lapsed).not.toHaveProperty("access");
    expectNoSecrets(
      world.server,
      scripted.calls.flatMap((call) => call.messages.map((message) => JSON.stringify(message))),
    );
  });

  it("asks the devices for a sub-intent when none is live, and fails declined when the person says no", async () => {
    const world = await setUp();
    await connected(world);
    await restart(world.person.name);
    const device = await connect(world.person.name);
    const activationKey = activationKeyOf(await device.open(0, 3));
    device.send(sessionFor(world.person, activationKey));
    await device.drain();
    await speakMinorThree(world.person);
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Fine."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await device.drain();
    // The turn would start once the message's batch closes, the inbox's quiet window later by the real clock: the clock moves past it and
    // the alarm runs now, while the turn it starts waits on the devices' answer below.
    vi.setSystemTime(Date.now() + INBOX_QUIET_MS);
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    const { frame } = await device.until((arrived) => arrived.type === "intent_request");
    expect(frame).toMatchObject({ state: "open", scope: "connectors", reason: "use" });
    device.send({ type: "intent_decline", requestId: frame.type === "intent_request" ? frame.requestId : "" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(await driven).toBe(true);
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error declined: /);
    expect(framesOf(device, "intent_request").at(-1)).toMatchObject({ state: "closed" });
  });
});

describe("a device that is slow, silent or away", { timeout: 30_000 }, () => {
  /** A person with one account connected, whose Sylo restarted since: no sub-intent is live, and a device is connected again with its session. */
  async function afterRestart(): Promise<{ world: World; device: Device; activationKey: string }> {
    const world = await setUp();
    await connected(world);
    await restart(world.person.name);
    const device = await connect(world.person.name);
    const activationKey = activationKeyOf(await device.open(0, 3));
    device.send(sessionFor(world.person, activationKey));
    await device.drain();
    await speakMinorThree(world.person);
    return { world, device, activationKey };
  }

  /**
   * The waits for a device a command began, by the timer each sets: the tests' `Date` stands still between two settings of it, so a turn's wait is
   * `INTENT_TURN_WAIT_MS` to the millisecond. Read from the timers, as the time a turn takes on a busy machine can pass the wait itself.
   */
  function waitsIn(timers: MockInstance<typeof setTimeout>): (number | undefined)[] {
    return timers.mock.calls.map(([, delay]) => delay).filter((delay) => delay === INTENT_TURN_WAIT_MS || delay === INTENT_WAIT_MS);
  }

  /**
   * Closes the person's only device and waits until the object has handled it, which is when it notes the time the device left. The object's list of
   * connections is empty a moment before that: on a busy machine a test that waits for the list can move the clock first, and the device then left "just now".
   */
  async function leave(device: Device): Promise<void> {
    const handled = vi.spyOn(Sylo.prototype, "webSocketClose");
    device.close();
    await vi.waitFor(() => expect(handled).toHaveBeenCalledTimes(1), { timeout: 8000 });
    handled.mockRestore();
  }

  /** Sends a message and runs the alarm that starts its turn, as the test above does. */
  async function startTurn(world: World, device: Device, text: string): Promise<boolean> {
    device.send({ type: "send", clientMessageId: "m-1", text });
    await device.drain();
    vi.setSystemTime(Date.now() + INBOX_QUIET_MS);
    return runDurableObjectAlarm(syloStub(env, world.person.name));
  }

  it("asks the devices for the sub-intent as the turn starts, even when no command of it needs the accounts", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(scriptedModel([{ text: ["Hello."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "Hi" });
    await device.drain();
    vi.setSystemTime(Date.now() + INBOX_QUIET_MS);
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    const { frame } = await device.until((arrived) => arrived.type === "intent_request");
    expect(frame).toMatchObject({ state: "open", scope: "connectors", reason: "use" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: 8000 });
    expect(await driven).toBe(true);
  });

  it("opens the accounts for a command at once when the sub-intent the turn asked for has come", async () => {
    const { world, device, activationKey } = await afterRestart();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Nothing new."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await device.drain();
    vi.setSystemTime(Date.now() + INBOX_QUIET_MS);
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    await device.until((arrived) => arrived.type === "intent_request");
    device.send(subIntentFor(world.person, activationKey));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(await driven).toBe(true);
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^ana@example\.com 200 /);
  });

  it("answers a command at once that the phone is needed when no device is connected, and tells the conversation when the phone answers", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(
      scriptedModel([
        { commands: ["sylo mail check"] },
        { text: ["I need your phone for that."] },
        { commands: ["sylo mail check"] },
        { text: ["Nothing new."] },
      ]),
    );
    device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await device.drain();
    // The only device went away more than a minute before the turn starts: it is not on its way back, so nothing is waited for.
    await leave(device);
    vi.setSystemTime(Date.now() + Math.max(INBOX_QUIET_MS, INTENT_RECONNECT_MS + 1_000));
    const timers = vi.spyOn(globalThis, "setTimeout");
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 20_000 });
    expect(waitsIn(timers)).toEqual([]);
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(
      /^error unavailable: This needs the person's phone to open their connected accounts, and it has not answered\. Nothing ran\.\nhint: /,
    );
    expect(await driven).toBe(true);
    // The phone comes back: the ask is in its sync, it answers, and the conversation hears it.
    const back = await connect(world.person.name);
    const activationKey = activationKeyOf(await back.open(0, 3));
    expect(framesOf(back, "intent_request").at(-1)).toMatchObject({ state: "open", scope: "connectors", reason: "use" });
    back.send(sessionFor(world.person, activationKey));
    back.send(subIntentFor(world.person, activationKey));
    await back.drain();
    // The outcome waits for its batch to close, as a message does: the alarm that starts the turn for it.
    vi.setSystemTime(Date.now() + INBOX_QUIET_MS);
    const second = runDurableObjectAlarm(syloStub(env, world.person.name));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(4), { timeout: 8000 });
    expect(await second).toBe(true);
    expect(resultOf(scripted.calls[2]?.messages.at(-1))).toMatch(/^Their phone has answered, and their connected accounts are open now\./);
    expect(resultOf(scripted.calls[2]?.messages.at(-1))).toContain("sylo mail");
    expect(resultOf(scripted.calls[3]?.messages.at(-1))).toMatch(/^ana@example\.com 200 /);
  });

  /** Sends a message, then lets the only device go and waits until the object has heard it close. */
  async function sendThenLeave(device: Device, text: string): Promise<void> {
    device.send({ type: "send", clientMessageId: "m-1", text });
    await device.drain();
    await leave(device);
  }

  /** A phone connecting while a command waits: its hello and sync, its session and the sub-intent the turn asked for. */
  async function phoneAnswers(world: World, phone: Device): Promise<void> {
    const activationKey = activationKeyOf(await phone.open(0, 3));
    phone.send(sessionFor(world.person, activationKey));
    phone.send(subIntentFor(world.person, activationKey));
  }

  it("waits for a phone that left just before the turn, and runs the command when it comes back", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Nothing new."] }]));
    await sendThenLeave(device, "Anything new?");
    vi.setSystemTime(Date.now() + INBOX_QUIET_MS);
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await phoneAnswers(world, await connect(world.person.name));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: INTENT_TURN_WAIT_MS + 6000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^ana@example\.com 200 /);
    expect(await driven).toBe(true);
  });

  it("counts a phone whose connection is open but has not said hello as connected, and waits for it", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Nothing new."] }]));
    await sendThenLeave(device, "Anything new?");
    // The phone left long enough ago not to be on its way back: only the connection now opening, before its hello, makes the turn wait.
    vi.setSystemTime(Date.now() + Math.max(INBOX_QUIET_MS, INTENT_RECONNECT_MS + 1_000));
    const phone = await connect(world.person.name);
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(1), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 300));
    await phoneAnswers(world, phone);
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: INTENT_TURN_WAIT_MS + 6000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^ana@example\.com 200 /);
    expect(await driven).toBe(true);
  });

  it("does not wait for a phone when only a browser left just before the turn", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["I need your phone for that."] }]));
    await sendThenLeave(device, "Anything new?");
    // The object answers the browser's upgrade after the phone's close event, which `getWebSockets` stops listing before it is handled: the phone's
    // departure is stamped before the clock moves, and the browser's close after it, where a stamp of its own would make the turn wait.
    const browser = await connectCompanion(world.person.name, encodeBase64url(new Uint8Array(32).fill(7)));
    vi.setSystemTime(Date.now() + Math.max(INBOX_QUIET_MS, INTENT_RECONNECT_MS + 1_000));
    browser.close();
    await vi.waitFor(async () => expect(await runInDurableObject(syloStub(env, world.person.name), (_i, state) => state.getWebSockets().length)).toBe(0), {
      timeout: 8000,
    });
    const timers = vi.spyOn(globalThis, "setTimeout");
    const driven = runDurableObjectAlarm(syloStub(env, world.person.name));
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 20_000 });
    expect(waitsIn(timers)).toEqual([]);
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error unavailable: This needs the person's phone to open their connected accounts/);
    expect(await driven).toBe(true);
  });

  it("waits only a moment for a device that is connected and does not answer, then answers that the phone is needed and keeps the ask open", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["I need your phone for that."] }]));
    const timers = vi.spyOn(globalThis, "setTimeout");
    const driven = startTurn(world, device, "Anything new?");
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 20_000 });
    expect(waitsIn(timers)).toEqual([INTENT_TURN_WAIT_MS]);
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error unavailable: This needs the person's phone to open their connected accounts/);
    expect(await driven).toBe(true);
    expect(framesOf(device, "intent_request").at(-1)).toMatchObject({ state: "open", scope: "connectors", reason: "use" });
  });

  it("tells the conversation nothing when the person says no on their phone", async () => {
    const { world, device } = await afterRestart();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["I need your phone for that."] }]));
    const driven = startTurn(world, device, "Anything new?");
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    await driven;
    const { frame } = await device.until((arrived) => arrived.type === "intent_request" && arrived.state === "open");
    device.send({ type: "intent_decline", requestId: frame.type === "intent_request" ? frame.requestId : "" });
    await device.until((arrived) => arrived.type === "intent_request" && arrived.state === "closed");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(scripted.calls).toHaveLength(2);
  });
});

describe("a command once the backend's list holds no account", () => {
  it("is answered not connected at once, without asking a device", async () => {
    const world = await setUp();
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.put("connectionsListed", true));
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Nothing is connected."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error not_connected: No connected account serves this/);
    expect(framesOf(world.device, "intent_request")).toEqual([]);
  });
});

describe("listing the connections serving a namespace", () => {
  it("names each live one's provider and level under a sub-intent, never its account, and asks a device for nothing once none is held", async () => {
    const world = await setUp();
    await connected(world, "draft");
    const scripted = use(scriptedModel([{ commands: ["sylo mail apps"] }, { text: ["Connected."] }, { commands: ["sylo mail elsewhere"] }, { text: ["No."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "What's connected?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toBe(`${FAKE_PROVIDER.id} draft`);
    // A provider the person has no connection of is not connected, whatever else serves the namespace.
    world.device.send({ type: "send", clientMessageId: "m-2", text: "And elsewhere?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(4), { timeout: 8000 });
    expect(resultOf(scripted.calls[3]?.messages.at(-1))).toMatch(/^error not_connected: /);
    expect(world.server.requests.filter((asked) => asked.url.startsWith(FAKE_API))).toEqual([]);
  });

  it("lists none without asking a device once the backend's list has been read and holds no account", async () => {
    const world = await setUp();
    // As after a first read of the backend's list that found no record: the flag the object keeps in its plain storage.
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.put("connectionsListed", true));
    const scripted = use(scriptedModel([{ commands: ["sylo mail apps"] }, { text: ["None."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "What's connected?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toBe("none");
    expect(framesOf(world.device, "intent_request")).toEqual([]);
  });
});

describe("listing every account for a handler", () => {
  it("lists none without asking a device once the backend's list has been read and holds no account", async () => {
    const world = await setUp();
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.put("connectionsListed", true));
    const scripted = use(scriptedModel([{ commands: ["sylo mail every"] }, { text: ["None."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Every account?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toBe("none");
    expect(framesOf(world.device, "intent_request")).toEqual([]);
  });
});

describe("disconnecting an account", () => {
  it("revokes the grant at the provider and deletes the record", async () => {
    const world = await setUp();
    const id = await connected(world);
    const refresh = world.server.issued.find((token) => token.startsWith("fake-refresh-"));
    world.device.send({ type: "disconnect_account", connectId: "remove-1", connection: id });
    expect(await resultFor(world.device, "remove-1")).toEqual({ type: "account_result", connectId: "remove-1", outcome: "disconnected", connection: id });
    expect(world.server.revoked).toEqual([refresh]);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([]));
    expect(world.backend.recordsOf(world.person).filter((record) => record.scope === "connectors")).toEqual([
      expect.objectContaining({ deleted: true, version: 2 }),
    ]);
    world.device.send({ type: "disconnect_account", connectId: "remove-2", connection: id });
    expect(await resultFor(world.device, "remove-2")).toMatchObject({ outcome: "failed", code: "not_found" });
  });
});

describe("a provider's family of connectors", () => {
  /** The refresh token of the grant `connection` holds, as the person's records say. */
  const refreshOf = (world: World, connection: string): string => String(recordsAt(world).find((record) => record.connection === connection)?.refresh);

  it("revokes the grant only when the person's last connection of the family goes", async () => {
    const world = await setUp();
    const first = await connected(world, "read", "connect-a", "example-kin-a", "kin-1");
    const second = await connected(world, "read", "connect-b", "example-kin-b", "kin-1");
    const last = refreshOf(world, second);
    world.device.send({ type: "disconnect_account", connectId: "remove-a", connection: first });
    expect(await resultFor(world.device, "remove-a")).toMatchObject({ outcome: "disconnected", connection: first });
    // The provider ends every scope of the project with the revocation, so the connection that is left would have gone with it.
    expect(world.server.revoked).toEqual([]);
    world.device.send({ type: "disconnect_account", connectId: "remove-b", connection: second });
    expect(await resultFor(world.device, "remove-b")).toMatchObject({ outcome: "disconnected", connection: second });
    expect(world.server.revoked).toEqual([last]);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([]));
  });

  it("revokes a provider outside any family at each disconnection", async () => {
    const world = await setUp();
    const first = await connected(world, "read", "connect-a", "example-mail", "one");
    const second = await connected(world, "read", "connect-b", "example-rotating", "two");
    const both = [refreshOf(world, first), refreshOf(world, second)];
    world.device.send({ type: "disconnect_account", connectId: "remove-a", connection: first });
    await resultFor(world.device, "remove-a");
    world.device.send({ type: "disconnect_account", connectId: "remove-b", connection: second });
    await resultFor(world.device, "remove-b");
    expect(world.server.revoked).toEqual(both);
  });

  it("leaves the family's grant alone when a flow of one ends in failure after its exchange, and revokes the tokens of one with no family", async () => {
    const world = await setUp();
    await connected(world, "read", "connect-a", "example-kin-a", "kin-1");
    world.device.send({ type: "connect_account", connectId: "connect-b", provider: "example-kin-b", level: "read", return: "web" });
    const { query } = await world.server.consent(await consentFor(world.device, "connect-b"), { kind: "allow", subject: "kin-2", grant: ["openid"] });
    await callback(query);
    expect(await resultFor(world.device, "connect-b")).toMatchObject({ outcome: "failed", code: "scopes_missing" });
    expect(world.server.revoked).toEqual([]);
    // The same failure outside a family ends what was issued.
    world.device.send({ type: "connect_account", connectId: "connect-c", provider: "example-mail", level: "read", return: "web" });
    const other = await world.server.consent(await consentFor(world.device, "connect-c"), { kind: "allow", subject: "one", grant: ["openid"] });
    await callback(other.query);
    expect(await resultFor(world.device, "connect-c")).toMatchObject({ outcome: "failed", code: "scopes_missing" });
    expect(world.server.revoked).toHaveLength(1);
  });

  it("revokes the grant of each account of the family: the provider ends a grant per account", async () => {
    const world = await setUp();
    const mine = await connected(world, "read", "connect-a", "example-kin-a", "kin-1", "ana@example.com");
    const theirs = await connected(world, "read", "connect-b", "example-kin-b", "kin-2", "bo@example.com");
    const both = [refreshOf(world, mine), refreshOf(world, theirs)];
    world.device.send({ type: "disconnect_account", connectId: "remove-a", connection: mine });
    await resultFor(world.device, "remove-a");
    expect(world.server.revoked).toEqual([both[0]]);
    world.device.send({ type: "disconnect_account", connectId: "remove-b", connection: theirs });
    await resultFor(world.device, "remove-b");
    expect(world.server.revoked).toEqual(both);
  });

  it("revokes the tokens of a flow that fails for an account the family has no other connection of", async () => {
    const world = await setUp();
    await connected(world, "read", "connect-a", "example-kin-a", "kin-1", "ana@example.com");
    world.device.send({ type: "connect_account", connectId: "connect-b", provider: "example-kin-b", level: "read", return: "web" });
    const { query } = await world.server.consent(await consentFor(world.device, "connect-b"), {
      kind: "allow",
      subject: "kin-2",
      email: "bo@example.com",
      grant: ["openid"],
    });
    await callback(query);
    expect(await resultFor(world.device, "connect-b")).toMatchObject({ outcome: "failed", code: "scopes_missing" });
    expect(world.server.revoked).toHaveLength(1);
  });

  it("revokes once when the last two connections of an account are removed together, not twice and not never", async () => {
    const world = await setUp();
    const first = await connected(world, "read", "connect-a", "example-kin-a", "kin-1");
    const second = await connected(world, "read", "connect-b", "example-kin-b", "kin-2");
    world.device.send({ type: "disconnect_account", connectId: "remove-a", connection: first });
    world.device.send({ type: "disconnect_account", connectId: "remove-b", connection: second });
    await resultFor(world.device, "remove-a");
    await resultFor(world.device, "remove-b");
    expect(world.server.revoked).toHaveLength(1);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([]));
  });

  it("uses the family's one client for each of its connectors", async () => {
    const world = await setUp();
    await connected(world, "read", "connect-a", "example-kin-a", "kin-1");
    await connected(world, "read", "connect-b", "example-kin-b", "kin-2");
    expect(world.server.requests.filter((asked) => asked.grant === "authorization_code")).toHaveLength(2);
  });
});

describe("a refresh token that rotates", () => {
  /** The calls of `sylo mail check` the model makes, with the access token expired before them. */
  async function callOnce(world: World, id: string): Promise<string> {
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: id, text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    return resultOf(scripted.calls[1]?.messages.at(-1));
  }

  it("keeps the new refresh token sealed and renews with it next", async () => {
    const world = await setUp({ rotating: true });
    await connected(world, "read", "connect-a", "example-rotating");
    const [before] = recordsAt(world);
    world.server.expireAccess();
    expect(await callOnce(world, "m-1")).toMatch(/ 200 /);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 2 })]));
    const [after] = recordsAt(world);
    expect(after?.refresh).toMatch(/^fake-refresh-/);
    expect(after?.refresh).not.toBe(before?.refresh);
    world.server.expireAccess();
    expect(await callOnce(world, "m-2")).toMatch(/ 200 /);
    expect(world.server.requests.filter((asked) => asked.grant === "refresh_token")).toHaveLength(2);
  });

  it("tells each refresh token our client issued to the account's HMACs, so its relay's gateway renews it once the Sylo moves home", async () => {
    const world = await setUp({ rotating: true });
    await connected(world, "read", "connect-a", "example-rotating");
    const [before] = recordsAt(world);
    world.server.expireAccess();
    expect(await callOnce(world, "m-1")).toMatch(/ 200 /);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 2 })]));
    const [after] = recordsAt(world);
    const issued = (token: unknown, provider = "example-rotating") =>
      runInDurableObject(syloStub(env, world.person.name), (_instance, state) =>
        new IssuedTokens(state.storage.kv, env as unknown as TokenKeyEnv, Date.now).refreshIssued(provider, String(token)),
      );
    // The exchange's and the renewal's, the first good for a day once rotated; never one for another provider, and never in the clear.
    expect(await issued(before?.refresh)).toBe(true);
    expect(await issued(after?.refresh)).toBe(true);
    expect(await issued(after?.refresh, "example-mail")).toBe(false);
    expect(await issued("never-issued")).toBe(false);
    const dump = await dumpOf(world.person.name);
    expect(dump).not.toContain(String(before?.refresh));
    expect(dump).not.toContain(String(after?.refresh));
  });

  it("sends the same refresh token again once when the answer was lost and the provider has a grace, and goes on", async () => {
    const world = await setUp({ rotating: true });
    await connected(world, "read", "connect-a", "example-rotating");
    world.server.expireAccess();
    world.server.dropAnswers = 1;
    expect(await callOnce(world, "m-1")).toMatch(/ 200 /);
    const asked = world.server.requests.filter((request) => request.grant === "refresh_token");
    expect(asked).toHaveLength(2);
    const [record] = recordsAt(world);
    expect(record).toMatchObject({ generation: 2 });
    expect(record).not.toHaveProperty("lapsed");
  });

  it("does not send it again with no grace to cover it, changes nothing, and lapses the connection only once the provider says the token is spent", async () => {
    const world = await setUp({ rotating: true });
    world.server.graceMs = 0;
    await connected(world, "read", "connect-a", "example-bare-rotating");
    world.server.expireAccess();
    world.server.dropAnswers = 1;
    expect(await callOnce(world, "m-1")).toMatch(/^error /);
    expect(world.server.requests.filter((request) => request.grant === "refresh_token")).toHaveLength(1);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 1 })]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    // The provider spent the token the lost answer carried the successor of: the next call finds out, and the connection lapses for the person to mend.
    expect(await callOnce(world, "m-2")).toMatch(/^error not_connected/);
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ lapsed: true })]));
  });
});

describe("a client the provider refuses", () => {
  it("lapses nothing, logs that the client was refused, and leaves the connection as it was", async () => {
    const world = await setUp();
    await connected(world, "read", "connect-a", "example-mail");
    world.server.expireAccess();
    world.server.refuseClient = true;
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Could not."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error /);
    expect(logged.some((line) => line.includes("connection.client_refused"))).toBe(true);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 1 })]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
  });
});

describe("naming the connected apps without keys", () => {
  const plain = (id: string, more: Record<string, unknown> = {}) => ({
    id,
    version: expect.any(Number),
    pending: expect.any(Number),
    connector: FAKE_PROVIDER.id,
    backend: "native",
    lapsed: 0,
    ...more,
  });

  it("keeps only the connector, backend and lapse of a connection in the clear, names it after connecting, and drops it after removing it", async () => {
    const world = await setUp();
    const id = await connected(world);
    // Exactly these columns: no label, subject, level, token or Composio id beside the envelope.
    expect(await plainRows(world.person.name)).toEqual([plain(id)]);
    const dump = await dumpOf(world.person.name);
    expect(dump).not.toContain("ana@example.com");
    expect(dump).not.toContain("subject-");
    expect(await seenWith(world, "m-1", "hi")).toBe(`hi

Connected apps: ${FAKE_PROVIDER.name}.`);
    world.device.send({ type: "disconnect_account", connectId: "remove-1", connection: id });
    expect(await resultFor(world.device, "remove-1")).toMatchObject({ outcome: "disconnected" });
    await vi.waitFor(async () => expect(await plainRows(world.person.name)).toEqual([]));
    expect(await seenWith(world, "m-2", "and now?")).toBe("and now?");
  });

  it("keeps a lapsed connection's lapse in the clear and leaves it out of the apps named", async () => {
    const world = await setUp();
    const id = await connected(world);
    world.server.expireAccess();
    world.server.revokeAll();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["It needs connecting again."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    await vi.waitFor(async () => expect(await plainRows(world.person.name)).toEqual([plain(id, { lapsed: 1 })]));
    expect(await seenWith(world, "m-2", "hi")).toBe("hi");
  });

  it("fills the app of a record kept before apps were the next time it is opened under a sub-intent, and only then", async () => {
    const world = await setUp();
    const id = await connected(world);
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE connections SET connector = NULL, backend = NULL, lapsed = NULL");
    });
    await restart(world.person.name);
    // Nothing opens it without keys: the count alone names no app while more than one connector is on.
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      const records = new ConnectorStore(state.storage).records();
      expect(records).toEqual([expect.objectContaining({ id, app: undefined })]);
      expect(
        appsHeld(
          records,
          new Map([
            ["one", { name: "One" }],
            ["two", { name: "Two" }],
          ]),
        ),
      ).toEqual([]);
    });
    expect(await plainRows(world.person.name)).toEqual([plain(id, { connector: null, backend: null, lapsed: null })]);
    const device = await connect(world.person.name);
    const activationKey = activationKeyOf(await device.open(0, 3));
    device.send(sessionFor(world.person, activationKey));
    await device.drain();
    await speakMinorThree(world.person);
    device.send(subIntentFor(world.person, activationKey));
    await device.drain();
    const again = { ...world, device, activationKey };
    const scripted = use(scriptedModel([{ commands: ["sylo mail apps"] }, { text: ["Connected."] }]));
    device.send({ type: "send", clientMessageId: "m-1", text: "What's connected?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(await plainRows(world.person.name)).toEqual([plain(id)]);
    expect(await seenWith(again, "m-2", "hi")).toBe(`hi

Connected apps: ${FAKE_PROVIDER.name}.`);
  });

  it("keeps a Composio connection's backend in the clear once the backend's record is read, and no Composio id", async () => {
    const world = await setUp();
    const record = {
      v: 2,
      backend: "composio",
      provider: FAKE_PROVIDER.id,
      connection: "composio-mail-00000002",
      label: "ana@example.com",
      subject: "ana@example.com",
      level: "act",
      connectedAt: Date.now(),
      generation: 1,
      composio: { account: "ca_example2", user: "user-example-0002", auth: "ac_example2" },
    };
    const ctx = { use: "record", scope: "connectors", kind: "connection", id: record.connection, version: 1 };
    const envelope = world.person.seal("connectors", ctx, JSON.stringify(record));
    world.backend.putRecord(world.person, { scope: "connectors", kind: "connection", id: record.connection, version: 1, envelope });
    world.device.send(subIntentFor(world.person, world.activationKey));
    const scripted = use(scriptedModel([{ commands: ["sylo mail apps"] }, { text: ["Connected."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "What's connected?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    const rows = await plainRows(world.person.name);
    expect(rows).toEqual([plain(record.connection, { backend: "composio" })]);
    expect(JSON.stringify(rows)).not.toMatch(/ca_example2|ac_example2|ana@/);
  });

  it("goes with the rest of the storage when the account is purged", async () => {
    const world = await setUp();
    await connected(world);
    await syloStub(env, world.person.name).purgeAccount();
    await vi.waitFor(
      async () =>
        expect(await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => appsHeld(new ConnectorStore(state.storage).records()))).toEqual(
          [],
        ),
      { timeout: 5000 },
    );
    expect(await plainRows(world.person.name)).toEqual([]);
  });
});

describe("a connection's permissions", () => {
  /** Moves the person's connections to the minor that changes permissions, as a `hello` of it settles them. */
  async function speakPermissions(person: TestPerson): Promise<void> {
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      for (const socket of state.getWebSockets()) {
        socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), minor: PERMISSIONS_MINOR });
      }
    });
  }

  async function permissionsResult(device: Device, requestId: string, after = 0): Promise<PermissionsResultFrame> {
    const found = (): PermissionsResultFrame | undefined =>
      framesOf(device, "permissions_result")
        .filter((result) => result.requestId === requestId)
        .at(after);
    await vi.waitFor(() => expect(found()).toBeDefined(), { timeout: 8000 });
    const frame = found();
    if (frame === undefined) {
      throw new Error("no result");
    }
    return frame;
  }

  /** A device's raise as the app signs one: the action object naming the set and the version it replaces, and its presence key's approval. */
  function signedRaise(
    world: World,
    change: { requestId: string; connection: string; allow: readonly ("read" | "draft" | "act")[]; from: number },
    role?: "passcode" | "background",
  ): { action: string; approval: string } {
    const offered = ["read", "draft", "act"] as const;
    const members: TapeMap = {
      kind: "app",
      account: world.person.account,
      run: change.requestId,
      idem: new Uint8Array(16).fill(7),
      connection: change.connection,
      app: FAKE_PROVIDER.id,
      tool: `${FAKE_PROVIDER.id}.permissions`,
      version: "00000000_00",
      fields: [
        ...offered.map((cls) => ({ name: cls, label: cls, value: change.allow.includes(cls) })),
        { name: "from", label: "Replaces version", value: change.from },
      ],
    };
    const encoded = world.person.crypto.encodeObject("action", members);
    if (!encoded.ok) {
      throw new Error(`the action object didn't encode: ${encoded.code}`);
    }
    const action = encodeBase64url(encoded.bytes);
    return { action, approval: world.person.approval(action, role === undefined ? {} : { role }) };
  }

  async function checked(world: World, clientMessageId: string): Promise<string> {
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId, text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    return resultOf(scripted.calls[1]?.messages.at(-1));
  }

  it("turns a class off at once without a signature, seals it in the record, and the gate refuses it", async () => {
    const world = await setUp();
    const id = await connected(world, "draft");
    await speakPermissions(world.person);
    world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["draft"], from: 0 });
    expect(await permissionsResult(world.device, "perm-1")).toEqual({
      type: "permissions_result",
      requestId: "perm-1",
      connection: id,
      outcome: "changed",
      allow: ["draft"],
      version: 1,
    });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "draft", generation: 2, ext: { permissions: { allow: ["draft"], version: 1 } } })]);
    expect(await checked(world, "m-1")).toBe(
      "error level_too_low: ana@example.com doesn't allow reading, so nothing was changed.\nhint: Tell the person which account, and that they can turn on \"Read your mail\" in Settings, Connectors, that account's Permissions, confirmed on their device; if it isn't offered, they connect the account again there.",
    );
    expect(world.server.requests.filter((asked) => asked.url.startsWith(FAKE_API))).toEqual([]);
    expect(logged.join("\n")).not.toContain("ana@example.com");
  });

  it("refuses a class the grant lacks, a raise without an approval, and a version that isn't the current one", async () => {
    const world = await setUp();
    const id = await connected(world, "draft");
    await speakPermissions(world.person);
    world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["read", "draft", "act"], from: 0 });
    expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "failed", code: "grant_lacks" });
    world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: [], from: 0 });
    expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "changed", allow: [], version: 1 });
    world.device.send({ type: "connector_permissions", requestId: "perm-3", connection: id, allow: ["read"], from: 1 });
    expect(await permissionsResult(world.device, "perm-3")).toMatchObject({ outcome: "failed", code: "approval_required" });
    world.device.send({ type: "connector_permissions", requestId: "perm-4", connection: id, allow: [], from: 0 });
    expect(await permissionsResult(world.device, "perm-4")).toMatchObject({ outcome: "failed", code: "stale" });
    world.device.send({ type: "connector_permissions", requestId: "perm-5", connection: "no-such-connection", allow: [], from: 0 });
    expect(await permissionsResult(world.device, "perm-5")).toMatchObject({ outcome: "failed", code: "not_found" });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ ext: { permissions: { allow: [], version: 1 } } })]);
  });

  it("leaves every class on for a connection made at the most its connector offers, with no signature asked, and a turned-off one back only on a device's approval", async () => {
    const world = await setUp();
    const id = await connected(world, "act");
    await speakPermissions(world.person);
    // all three are on already: naming them again raises nothing, so nothing is signed and nothing is written
    world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["read", "draft", "act"], from: 0 });
    expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", allow: ["read", "draft", "act"], version: 0 });
    expect(await checked(world, "m-1")).toMatch(/^ana@example\.com 200 /);
    world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: ["read", "draft"], from: 0 });
    expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "changed", allow: ["read", "draft"], version: 1 });
    // the send class back on without the person's device is refused
    world.device.send({ type: "connector_permissions", requestId: "perm-3", connection: id, allow: ["read", "draft", "act"], from: 1 });
    expect(await permissionsResult(world.device, "perm-3")).toMatchObject({ outcome: "failed", code: "approval_required" });
    const raise = signedRaise(world, { requestId: "perm-4", connection: id, allow: ["read", "draft", "act"], from: 1 });
    world.device.send({ type: "connector_permissions", requestId: "perm-4", connection: id, allow: ["read", "draft", "act"], from: 1, ...raise });
    expect(await permissionsResult(world.device, "perm-4")).toMatchObject({ outcome: "changed", allow: ["read", "draft", "act"], version: 2 });
  });

  it("turns a class on only with a presence key's approval of the object naming the new set, once", async () => {
    const world = await setUp();
    const id = await connected(world, "draft");
    await speakPermissions(world.person);
    world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["draft"], from: 0 });
    expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", version: 1 });
    // An object naming another set than the frame's, or another request, is not this change's.
    const other = signedRaise(world, { requestId: "perm-2", connection: id, allow: ["read"], from: 1 });
    world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: ["read", "draft"], from: 1, ...other });
    expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "failed", code: "wrong_action" });
    const elsewhere = signedRaise(world, { requestId: "perm-x", connection: id, allow: ["read", "draft"], from: 1 });
    world.device.send({ type: "connector_permissions", requestId: "perm-3", connection: id, allow: ["read", "draft"], from: 1, ...elsewhere });
    expect(await permissionsResult(world.device, "perm-3")).toMatchObject({ outcome: "failed", code: "wrong_action" });
    // A background key never stands in for the person.
    const quiet = signedRaise(world, { requestId: "perm-4", connection: id, allow: ["read", "draft"], from: 1 }, "background");
    world.device.send({ type: "connector_permissions", requestId: "perm-4", connection: id, allow: ["read", "draft"], from: 1, ...quiet });
    expect(await permissionsResult(world.device, "perm-4")).toMatchObject({ outcome: "failed", code: "wrong_key_role" });
    const raise = signedRaise(world, { requestId: "perm-5", connection: id, allow: ["read", "draft"], from: 1 });
    world.device.send({ type: "connector_permissions", requestId: "perm-5", connection: id, allow: ["read", "draft"], from: 1, ...raise });
    expect(await permissionsResult(world.device, "perm-5")).toMatchObject({ outcome: "changed", allow: ["read", "draft"], version: 2 });
    expect(await checked(world, "m-1")).toMatch(/^ana@example\.com 200 /);
    // The same signed change sent again replaces a version that is gone.
    world.device.send({ type: "connector_permissions", requestId: "perm-5", connection: id, allow: ["read", "draft"], from: 1, ...raise });
    expect(await permissionsResult(world.device, "perm-5", 1)).toMatchObject({ outcome: "failed", code: "stale" });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 3, ext: { permissions: { allow: ["read", "draft"], version: 2 } } })]);
    expect(logged.filter((line) => line.includes('"connection.permissions_changed"'))).toHaveLength(2);
  });

  it("keeps a permission change written while a renewal was under way, and takes the renewal's tokens", async () => {
    const world = await setUp();
    const id = await connected(world, "draft");
    await speakPermissions(world.person);
    const [before] = recordsAt(world);
    world.server.expireAccess();
    const gate = holdRenewals();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await gate.reached();
    world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["draft"], from: 0 });
    expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", allow: ["draft"] });
    gate.release();
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    await vi.waitFor(() => expect(recordsAt(world)[0]).toMatchObject({ ext: { permissions: { allow: ["draft"], version: 1 } } }));
    const [after] = recordsAt(world);
    expect(after?.access).not.toBe(before?.access);
    expect(after?.generation).toBeGreaterThan(Number(before?.generation) + 1);
  });

  it("keeps the tokens of an account connected again while a renewal of the earlier grant was under way", async () => {
    const world = await setUp();
    await connected(world, "read");
    world.server.expireAccess();
    const gate = holdRenewals();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await gate.reached();
    await connected(world, "read", "connect-2");
    const [again] = recordsAt(world);
    gate.release();
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ refresh: again?.refresh, access: again?.access })]);
  });

  it("does not bring a connection back that was removed while a renewal was under way", async () => {
    const world = await setUp();
    const id = await connected(world, "draft");
    world.server.expireAccess();
    const gate = holdRenewals();
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await gate.reached();
    world.device.send({ type: "disconnect_account", connectId: "remove-1", connection: id });
    await resultFor(world.device, "remove-1");
    gate.release();
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([]));
    expect(world.backend.recordsOf(world.person).filter((record) => record.scope === "connectors" && record.deleted !== true)).toEqual([]);
  });

  it("keeps the person's permissions when the account is connected again, whatever level is asked for", async () => {
    const world = await setUp();
    const id = await connected(world, "act", "connect-1");
    await speakPermissions(world.person);
    world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["act"], from: 0 });
    expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", version: 1 });
    expect(await connected(world, "act", "connect-2")).toBe(id);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "act", ext: { permissions: { allow: ["act"], version: 1 } } })]);
    expect(await checked(world, "m-1")).toMatch(/^error level_too_low: /);
  });
  describe("the work a level was refused for", () => {
    const sends = (world: World) => world.server.requests.filter((asked) => asked.url.startsWith(FAKE_API) && asked.method === "POST");
    const told = () => logged.filter((line) => line.includes('"connection.refused_told"'));
    /** Waits past the inbox's quiet window, by which a turn the change started would have begun. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, INBOX_QUIET_MS * 2));

    /** The person's account at the most it offers, sending turned off, and a send of theirs refused for it. */
    async function refusedSend(world: World, steps: Parameters<typeof scriptedModel>[0] = []): Promise<{ id: string; scripted: ScriptedModel }> {
      const id = await connected(world, "act");
      await speakPermissions(world.person);
      world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["read", "draft"], from: 0 });
      expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", version: 1 });
      const scripted = use(scriptedModel([{ commands: ["sylo mail send"] }, { text: ["Sending is off for that account."] }, ...steps]));
      world.device.send({ type: "send", clientMessageId: "m-1", text: "Send Bo the note." });
      await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
      expect(resultOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error level_too_low: /);
      expect(sends(world)).toEqual([]);
      return { id, scripted };
    }

    it("carries on once the person turns the level on: the chat hears it and the send goes, once, with no message of theirs", async () => {
      const world = await setUp();
      const { id, scripted } = await refusedSend(world, [{ commands: ["sylo mail send"] }, { text: ["Sent."] }]);
      const raise = signedRaise(world, { requestId: "perm-2", connection: id, allow: ["read", "draft", "act"], from: 1 });
      world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: ["read", "draft", "act"], from: 1, ...raise });
      expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "changed", version: 2 });
      await vi.waitFor(() => expect(scripted.calls).toHaveLength(4), { timeout: 8000 });
      const outcome = levelOnText(FAKE_PROVIDER.name, [{ namespace: "mail", at: 0 }], 0);
      expect(JSON.stringify(scripted.calls[2]?.messages)).toContain(JSON.stringify(outcome).slice(1, -1));
      expect(resultOf(scripted.calls[3]?.messages.at(-1))).toBe("ana@example.com 200");
      expect(sends(world)).toHaveLength(1);
      expect(told()).toHaveLength(1);
      await settle();
      expect(scripted.calls).toHaveLength(4);
      expect(sends(world)).toHaveLength(1);
    });

    it("tells nothing when the change leaves the level off", async () => {
      const world = await setUp();
      const { id, scripted } = await refusedSend(world);
      world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: ["read"], from: 1 });
      expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "changed", version: 2 });
      const raise = signedRaise(world, { requestId: "perm-3", connection: id, allow: ["read", "draft"], from: 2 });
      world.device.send({ type: "connector_permissions", requestId: "perm-3", connection: id, allow: ["read", "draft"], from: 2, ...raise });
      expect(await permissionsResult(world.device, "perm-3")).toMatchObject({ outcome: "changed", version: 3 });
      await settle();
      expect(scripted.calls).toHaveLength(2);
      expect(told()).toEqual([]);
      expect(sends(world)).toEqual([]);
    });

    describe("refused in a task", () => {
      /** Turns the person's account's sending on, as the allow card does. */
      async function raised(world: World, id: string): Promise<void> {
        const raise = signedRaise(world, { requestId: "perm-2", connection: id, allow: ["read", "draft", "act"], from: 1 });
        world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: ["read", "draft", "act"], from: 1, ...raise });
        expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "changed", version: 2 });
      }

      /**
       * The person's account with sending turned off, and a task of theirs whose send is refused for it; its next step waits for `next`. `steps` follow
       * that step. Gives the account and the chat's own model.
       */
      async function taskRefused(world: World, next: Promise<void>, steps: Parameters<typeof scriptedModel>[0]): Promise<{ id: string; chat: ScriptedModel }> {
        const id = await connected(world, "act");
        await speakPermissions(world.person);
        world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["read", "draft"], from: 0 });
        expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", version: 1 });
        const chat = readingModel((_results, call) =>
          call === 1 ? { commands: ["sylo task start --title 'Note' --brief 'Send Bo the note'"] } : { text: ["Okay."] },
        );
        const task = scriptedModel([{ commands: ["sylo mail send"] }, ...steps.map((step, at) => (at === 0 ? { ...step, hold: next } : step))]);
        model.streamFn = splitModel(chat, task);
        world.device.send({ type: "send", clientMessageId: "m-1", text: "Send Bo the note." });
        await vi.waitFor(() => expect(task.calls).toHaveLength(2), { timeout: 8000 });
        expect(resultOf(task.calls[1]?.messages.at(-1))).toMatch(/^error level_too_low: /);
        return { id, chat };
      }

      const toldIn = (chat: ScriptedModel) =>
        chat.calls.filter((call) => outcomesRead(call.messages).includes(levelOnText(FAKE_PROVIDER.name, [{ namespace: "mail", at: 0 }], 0)));

      it("tells the chat once when the level comes on while it runs and it ends without sending", async () => {
        const world = await setUp();
        const next = Promise.withResolvers<void>();
        const { id, chat } = await taskRefused(world, next.promise, [{ text: ["Sending is off for that account."] }]);
        await raised(world, id);
        // the task runs still: it is its own to run again
        expect(told()).toEqual([]);
        next.resolve();
        await world.device.until((frame) => frame.type === "run_end", 8000);
        await vi.waitFor(() => expect(toldIn(chat).length).toBeGreaterThan(0), { timeout: 8000 });
        await settle();
        expect(told()).toHaveLength(1);
        expect(sends(world)).toEqual([]);
      });

      it("tells nothing when the person stops it after the level comes on, and keeps nothing of it", async () => {
        const world = await setUp();
        const next = Promise.withResolvers<void>();
        const { id, chat } = await taskRefused(world, next.promise, [{ text: ["Sending is off for that account."] }]);
        const started = (await world.device.until((frame) => frame.type === "run_start", 8000)).frame;
        await raised(world, id);
        world.device.send({ type: "stop", runId: started.type === "run_start" ? started.runId : "" });
        // its model step, held, ends once the stop is in
        await vi.waitFor(() => expect(logged.some((line) => line.includes('"run.stop"'))).toBe(true), { timeout: 8000 });
        next.resolve();
        await world.device.until((frame) => frame.type === "run_end" && frame.outcome === "stopped", 8000);
        // the refusal went with the stop: turning the level off and on again tells nothing either
        world.device.send({ type: "connector_permissions", requestId: "perm-3", connection: id, allow: ["read", "draft"], from: 2 });
        expect(await permissionsResult(world.device, "perm-3")).toMatchObject({ outcome: "changed", version: 3 });
        const again = signedRaise(world, { requestId: "perm-4", connection: id, allow: ["read", "draft", "act"], from: 3 });
        world.device.send({ type: "connector_permissions", requestId: "perm-4", connection: id, allow: ["read", "draft", "act"], from: 3, ...again });
        expect(await permissionsResult(world.device, "perm-4")).toMatchObject({ outcome: "changed", version: 4 });
        await settle();
        expect(told()).toEqual([]);
        expect(toldIn(chat)).toEqual([]);
        expect(sends(world)).toEqual([]);
      });

      it("tells nothing when it sends once the level is on", async () => {
        const world = await setUp();
        const next = Promise.withResolvers<void>();
        const { id, chat } = await taskRefused(world, next.promise, [{ commands: ["sylo mail send"] }, { text: ["Sent."] }]);
        await raised(world, id);
        next.resolve();
        await world.device.until((frame) => frame.type === "run_end", 8000);
        await settle();
        expect(sends(world)).toHaveLength(1);
        expect(told()).toEqual([]);
        expect(toldIn(chat)).toEqual([]);
      });

      it("tells nothing at its end while the level is off, and tells the chat once it comes on", async () => {
        const world = await setUp();
        const { id, chat } = await taskRefused(world, Promise.resolve(), [{ text: ["Sending is off for that account."] }]);
        await world.device.until((frame) => frame.type === "run_end", 8000);
        await settle();
        expect(told()).toEqual([]);
        expect(toldIn(chat)).toEqual([]);
        await raised(world, id);
        await vi.waitFor(() => expect(toldIn(chat).length).toBeGreaterThan(0), { timeout: 8000 });
        expect(told()).toHaveLength(1);
      });
    });

    it("tells nothing when the person turns a level on that nothing was refused", async () => {
      const world = await setUp();
      const id = await connected(world, "act");
      await speakPermissions(world.person);
      const scripted = use(scriptedModel([{ text: ["Hi."] }]));
      world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: id, allow: ["read", "draft"], from: 0 });
      expect(await permissionsResult(world.device, "perm-1")).toMatchObject({ outcome: "changed", version: 1 });
      const raise = signedRaise(world, { requestId: "perm-2", connection: id, allow: ["read", "draft", "act"], from: 1 });
      world.device.send({ type: "connector_permissions", requestId: "perm-2", connection: id, allow: ["read", "draft", "act"], from: 1, ...raise });
      expect(await permissionsResult(world.device, "perm-2")).toMatchObject({ outcome: "changed", version: 2 });
      await settle();
      expect(scripted.calls).toEqual([]);
      expect(told()).toEqual([]);
    });
  });
});
