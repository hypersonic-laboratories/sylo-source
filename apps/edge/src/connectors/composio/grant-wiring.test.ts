// The grant check of a connector whose levels are held to a table (connectors spec, rule 71, 1.31), end to end in workerd: the edge reading the grant itself
// from the provider through Composio's proxy at connect and at the reconcile, and what it does with the answer. The fake connector stands in Slack's place
// (its id, so its real table of scopes, probe and level configs apply), and the fake provider answers `auth.test` with the scopes the token was granted
// in `x-oauth-scopes`, as Slack does. The guard's own functions are tested in grant.test.ts; this file is the wiring: a wide grant's account removed and
// revoked, an unreadable one removed, a connection made at Read and act able to read, and the reconcile's three ends. Each test fails if its part is removed.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { levelScopes, scopeSetId } from "@sylo/connectors/scopes";
import { FAKE_API, FAKE_PROVIDER, type FakeApiAnswer, type FakeApiRequest, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { PERMISSIONS_MINOR } from "@sylo/protocol/client/connector-permissions";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../../main.ts";
import { syloStub } from "../../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../../test-backend.ts";
import { connect, type Device } from "../../test-device.ts";
import { UNCHECKED_MAX_MS, UNCHECKED_MISSES } from "../connectors.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
/** `managed`: the fake Slack's binding is on Composio's own app (what Slack really is), not ours; `identity`: Sylo's own minute cap refuses the grant reads. */
const flags = vi.hoisted(() => ({ managed: false, identity: false }));

// Sylo's own minute cap, which no harness can fill with the 60 requests it takes: the grant read is admitted as an identity read, which only that cap refuses.
vi.mock("./limits.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./limits.ts")>();
  return {
    ...actual,
    // biome-ignore lint/style/useNamingConvention: the module's own export
    ComposioLimits: class extends actual.ComposioLimits {
      override setupRefusal(link: boolean) {
        return flags.identity && !link ? "minute" : super.setupRefusal(link);
      }
    },
  };
});
vi.mock("../../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The fake connector takes Slack's id, so the table, the probe and the level configs the edge holds Slack to are the ones that apply to it.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  const slack = Object.freeze({
    ...testing.FAKE_CONNECTOR,
    id: "slack",
    name: "Slack",
    native: undefined,
    composio: Object.freeze(
      Object.defineProperties(
        { ...testing.FAKE_CONNECTOR.composio, levels: ["read", "act"] as const },
        { auth: { enumerable: true, get: () => (flags.managed ? "managed" : "own") } },
      ),
    ),
  });
  return { ...actual, ...actual.connectorTable([...[...actual.CONNECTORS.values()].filter((entry) => entry.id !== "slack"), slack as never]) };
});

// A `mail` namespace whose one handler makes one call through the connection, at Read, as a real one does.
vi.mock("../../cli/catalog.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../cli/catalog.ts")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const testing = await import("@sylo/connectors/testing");
  const mail = defineNamespace({ name: "mail", summary: "The person's mail." }, [
    // the same call asked at Read and act: what a connection covers is its level's, whatever its token could do
    defineCommand(
      {
        namespace: "mail",
        action: "act-check",
        summary: "Try the inbox at Read and act.",
        gate: "read",
        output: { maxChars: 2000 },
        examples: [{ command: "sylo mail act-check", description: "Try." }],
      },
      async (_flags, call: Call<SyloContext>) => {
        const account = await call.ctx.connectors.connection({ namespace: "mail", level: "act" }, call.signal);
        const answer = await account.call({ method: "GET", url: `${testing.FAKE_API}/v1/messages` }, call.signal);
        return `${account.label} ${answer.status}`;
      },
    ),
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
        const answer = await account.call({ method: "GET", url: `${testing.FAKE_API}/v1/messages` }, call.signal);
        return `${account.label} ${answer.status}`;
      },
    ),
  ]);
  return { ...actual, commandLineFor: () => CommandLine.build([mail]) };
});

const TOOLKIT = "example_mail";
const SLACK_API = "https://slack.com/api";
const AUTH = { read: "ac_slack_read", act: "ac_slack_act" } as const;
const READ = [...(levelScopes("slack", "read") ?? [])];
const ACT = [...(levelScopes("slack", "act") ?? [])];

let logged: string[] = [];

afterEach(() => {
  flags.managed = false;
  flags.identity = false;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** How the fake Slack answers `auth.test`: with the token's scopes in the header, or not (a proxy that does not pass it on). */
interface Answers {
  header: boolean;
  bot: boolean;
  /** Slack's status: anything but 200 is an outage or a limit, which says nothing of the grant. */
  status: number;
  /** Slack says the token is revoked (`ok` false). */
  revoked: boolean;
}

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly server: FakeProviderServer;
  readonly composio: FakeComposio;
  readonly device: Device;
  readonly activationKey: string;
  readonly answers: Answers;
}

function providerServer(answers: Answers): FakeProviderServer {
  return new FakeProviderServer({
    definition: { ...FAKE_PROVIDER, api: [FAKE_API, SLACK_API] },
    api: (request) => {
      if (request.url === `${SLACK_API}/auth.test`) {
        return authTest(answers, request);
      }
      return request.url === `${FAKE_API}/v1/me`
        ? { status: 200, json: { id: request.subject, email: `${request.subject}@example.com` } }
        : { status: 200, json: { subject: request.subject, path: new URL(request.url).pathname } };
    },
  });
}

/** Slack's `auth.test` for the token asked with: its scopes in the header, unless `answers` says otherwise. */
function authTest(answers: Answers, request: FakeApiRequest): FakeApiAnswer {
  if (answers.status !== 200) {
    return { status: answers.status, json: { ok: false, error: "ratelimited" } };
  }
  if (answers.revoked) {
    return { status: 200, json: { ok: false, error: "token_revoked" } };
  }
  return {
    status: 200,
    json: { ok: true, team_id: "T1", user_id: request.subject, ...(answers.bot ? { bot_id: "B1" } : {}) },
    ...(answers.header ? { headers: { "x-oauth-scopes": request.scopes.join(",") } } : {}),
  };
}

async function setUp(): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const answers: Answers = { header: true, bot: false, status: 200, revoked: false };
  const server = providerServer(answers);
  const composio = new FakeComposio({ upstream: server, toolkits: [{ slug: TOOLKIT, api: [FAKE_API, SLACK_API], managed: false }] });
  for (const id of [...Object.values(AUTH), "ac_slack_read_next"]) {
    composio.authConfig(TOOLKIT, { id });
  }
  serve(backend, server, composio);
  const device = await connect(person.name);
  const frames = await device.open(0, 3);
  const welcome = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  device.send(session as ClientFrame);
  await device.drain();
  return { person, backend, server, composio, device, activationKey, answers };
}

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
    return url.startsWith(`${FAKE_API}/`) || url.startsWith(`${SLACK_API}/`) ? handTo(server, url, init) : real(input, init);
  });
  logged = [];
  // biome-ignore lint/suspicious/noConsole: the test reads what the Worker logged.
  const log = console.log;
  vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
    logged.push(lines.map(String).join(" "));
    log(...lines);
  });
}

async function handTo(fake: FakeComposio | FakeProviderServer, url: string, init: RequestInit | undefined): Promise<Response> {
  const headers = Object.fromEntries(new Headers(init?.headers).entries());
  const body = typeof init?.body === "string" ? init.body : undefined;
  const signal = init?.signal ?? undefined;
  const request = { method: init?.method ?? "GET", headers, ...(body === undefined ? {} : { body }), ...(signal === undefined ? {} : { signal }) };
  const answer = await fake.fetch(url, request);
  return new Response(await answer.text(), { status: answer.status, headers: { "content-type": "application/json" } });
}

function subIntentFor(person: TestPerson, activationKey: string): ClientFrame {
  const { id: _, ...frame } = person.session(activationKey, { kind: "sub", scopes: [{ scope: "connectors", epoch: 1 }] });
  return frame;
}

async function until<T extends ServerFrame["type"]>(device: Device, type: T, connectId: string, ms = 8000): Promise<Extract<ServerFrame, { type: T }>> {
  const { frame } = await device.until((arrived) => arrived.type === type && "connectId" in arrived && arrived.connectId === connectId, ms);
  return frame as Extract<ServerFrame, { type: T }>;
}

function follow(location: string): Promise<Response> {
  return worker.fetch(new Request(location, { redirect: "manual" }), env);
}

/** Starts connecting at `level` (a sub-intent first, as the app does) and gives the account the link made. */
async function started(world: World, level: "read" | "act", connectId: string): Promise<string> {
  world.device.send(subIntentFor(world.person, world.activationKey));
  world.device.send({ type: "connect_account", connectId, provider: "slack", level, return: "web" });
  await until(world.device, "account_consent", connectId);
  const made = [...world.composio.accounts.values()].filter((account) => account.callback !== undefined).at(-1);
  if (made === undefined) {
    throw new Error("no link made");
  }
  return made.id;
}

/** Connects at `level` with a token granted `scopes`, and gives the flow's result. */
async function connectWith(world: World, level: "read" | "act", scopes: readonly string[], connectId: string, subject = "ana") {
  const account = await started(world, level, connectId);
  expect((await follow(world.composio.finish(account, { subject, scopes }))).status).toBe(303);
  return { account, result: await until(world.device, "account_result", connectId) };
}

function recordsAt(world: World): Record<string, unknown>[] {
  return world.backend
    .recordsOf(world.person)
    .filter((record) => record.scope === "connectors" && record.deleted !== true)
    .map((record) => {
      const ctx = { use: "record", scope: record.scope, kind: record.kind, id: record.id, version: record.version };
      return { ...JSON.parse(world.person.open(record.scope, ctx, record.envelope)), version: record.version };
    });
}

function composioUser(name: string): Promise<string> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => String(state.storage.kv.get("composioUser")));
}

function forgetReconcile(name: string): Promise<void> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    state.storage.kv.delete("composioReconciledAt");
  });
}

/** What the reconcile keeps of a grant it could not ask about: when it first could not, and how many reconciles in a row since, by the Composio account. */
function clockOf(world: World, account: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, world.person.name), (_instance, state) => state.storage.kv.get(`composioGrantUncheckedSince:${account}`));
}

/** Puts the clock as it would be `ago` ms on, with `misses` reconciles in a row that could not ask. */
function setClock(world: World, account: string, ago: number, misses: number): Promise<void> {
  return runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
    state.storage.kv.put(`composioGrantUncheckedSince:${account}`, { since: Date.now() - ago, misses });
  });
}

/** Forgets the evidence of how wide Sylo got the grants, the flows held without a subject included, as the edge would have after a loss of storage or for a connection from before the notes. */
function forgetAttested(world: World): Promise<void> {
  return runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
    for (const prefix of ["composioGrantEvidence:", "composioGrantPending:"]) {
      for (const [key] of [...state.storage.kv.list({ prefix })]) {
        state.storage.kv.delete(key);
      }
    }
  });
}

/** The flows kept under their Composio accounts because Slack never said whose grant they left (the evidence of each counts for no subject until it does). */
function heldFlows(world: World): Promise<{ readonly account: string; readonly reach: unknown }[]> {
  return runInDurableObject(syloStub(env, world.person.name), (_instance, state) =>
    [...state.storage.kv.list({ prefix: "composioGrantPending:slack:" })].map(([key, value]) => ({
      account: key.slice("composioGrantPending:slack:".length),
      reach: (value as { reach: unknown }).reach,
    })),
  );
}

/** The note of every subject, by the subject: the storage names them by a digest, so the test asks the digest of each it knows. */
async function notes(world: World, subjects = ["T1:ana", "T1:bo"]): Promise<{ readonly subject: string; readonly reach: unknown }[]> {
  const digest = async (subject: string): Promise<string> => {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subject)));
    return [...hash.subarray(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const kept = await runInDurableObject(syloStub(env, world.person.name), (_instance, state) =>
    Object.fromEntries([...state.storage.kv.list({ prefix: "composioGrantEvidence:slack:" })].map(([key, value]) => [key, value])),
  );
  const found: { subject: string; reach: unknown }[] = [];
  for (const subject of subjects) {
    const note = kept[`composioGrantEvidence:slack:${await digest(subject)}`] as { reach?: unknown } | string | undefined;
    if (note !== undefined) {
      found.push({ subject, reach: typeof note === "string" ? note : note.reach });
    }
  }
  return found;
}

/** Runs `body` with Read's attested config another one (as it is after the operator replaces it). */
async function withReadConfig<T>(next: string, body: () => Promise<T>): Promise<T> {
  const read = Reflect.get(env, "COMPOSIO_AUTH_SLACK_READ");
  Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", next);
  try {
    return await body();
  } finally {
    Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", read);
  }
}

/** Gives the account the credential of a grant of `scopes`, as Slack answers about it from then on. */
function regrant(world: World, account: string, scopes: readonly string[]): void {
  const held = world.composio.accounts.get(account);
  if (held === undefined) {
    throw new Error("no account");
  }
  world.composio.accounts.set(account, { ...held, credential: world.server.grant("ana", scopes) });
}

const HOUR = 60 * 60_000;

/** Runs the reconcile again (as six hours on would, at the next sub-intent) and gives the counts it logged. */
async function reconciled(world: World): Promise<Record<string, unknown>> {
  const counted = () => logged.filter((entry) => entry.includes("connectors.reconciled"));
  const before = counted().length;
  await forgetReconcile(world.person.name);
  world.device.send(subIntentFor(world.person, world.activationKey));
  await vi.waitFor(() => expect(counted().length).toBeGreaterThan(before), { timeout: 8000 });
  const last = counted().at(-1) ?? "";
  return JSON.parse(last.slice(last.indexOf("{"))) as Record<string, unknown>;
}

/** Removes a connection (a disconnect from the device) and gives the result. */
function disconnect(world: World, connection: string | undefined, connectId: string) {
  world.device.send(subIntentFor(world.person, world.activationKey));
  world.device.send({ type: "disconnect_account", connectId, connection: connection ?? "" });
  return until(world.device, "account_result", connectId);
}

/** What each record says besides its level: the reach of its grant, and that the provider showed more than the level. */
const extsOf = (world: World): unknown[] => recordsAt(world).map((record) => record.ext);
/** The revocations asked of Composio so far. */
const revoked = (world: World) => world.composio.deleted.filter((deleted) => deleted.revoke);

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

describe("a connect to a connector whose levels are held to a table", () => {
  it("is offered at the levels whose attested fingerprints (the test bindings') are the table's", () => {
    expect(Reflect.get(env, "COMPOSIO_SCOPES_SLACK_READ")).toBe(scopeSetId(READ));
    expect(Reflect.get(env, "COMPOSIO_SCOPES_SLACK_ACT")).toBe(scopeSetId(ACT));
  });

  it("seals a grant within its level, after reading it, and names the account by who Slack says it is", async () => {
    const world = await setUp();
    const { result } = await connectWith(world, "read", READ, "c1");
    expect(result).toMatchObject({ outcome: "connected", level: "read" });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "read", subject: "T1:ana", composio: expect.objectContaining({ auth: AUTH.read }) })]);
    expect(world.server.requests.filter((asked) => asked.url === `${SLACK_API}/auth.test`)).toHaveLength(1);
  });

  it("keeps a first grant wider than every level: sealed at the level chosen, said to be wider, and nothing is ended at Composio or at Slack", async () => {
    const world = await setUp();
    const { account, result } = await connectWith(world, "read", [...READ, "admin"], "c1");
    expect(result).toMatchObject({ outcome: "connected", level: "read" });
    expect(recordsAt(world)).toEqual([
      expect.objectContaining({
        level: "read",
        subject: "T1:ana",
        composio: expect.objectContaining({ account, auth: AUTH.read }),
        ext: { grant: { reach: "read" }, wider: true },
      }),
    ]);
    // the grant may be another product's on an app all Composio's customers share: nothing here ends it
    expect(world.composio.deleted).toEqual([]);
    expect(world.composio.accounts.has(account)).toBe(true);
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "read" }]);
  });
  it("refuses a bot's token, whatever scopes it lists, the same way, without a claim about what was held before", async () => {
    const world = await setUp();
    world.answers.bot = true;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    expect(result).toMatchObject({ outcome: "failed", code: "grant_beyond" });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
    expect(recordsAt(world)).toEqual([]);
  });

  it("refuses a grant it cannot read, and removes its account without revoking", async () => {
    const world = await setUp();
    world.answers.header = false;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    expect(result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
    expect(recordsAt(world)).toEqual([]);
  });

  it("refuses a connect when Slack does not answer about the grant, and keeps the account to ask whose it is until Slack does", async () => {
    const world = await setUp();
    world.answers.status = 503;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    expect(result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    expect(recordsAt(world)).toEqual([]);
    // Sylo asked for a grant that may stand and cannot say whose it is: the account stays, held under the flow, and the reconcile that can ask folds it in and lets it go
    expect(world.composio.accounts.has(account)).toBe(true);
    expect(await heldFlows(world)).toHaveLength(1);
    world.answers.status = 200;
    expect(await reconciled(world)).toMatchObject({ orphans: 0 });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
    expect(await heldFlows(world)).toEqual([]);
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "read" }]);
  });

  it("refuses a connect when Slack answers and states no scopes, and removes its account without revoking: the answer says whose it is", async () => {
    const world = await setUp();
    world.answers.header = false;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    expect(result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]));
    expect(await heldFlows(world)).toEqual([]);
  });

  it("keeps the wider grant that comes back at a narrower level: the earlier connection is replaced, nothing is revoked, and the record still says Sylo asked for act", async () => {
    const world = await setUp();
    const first = await connectWith(world, "act", ACT, "c1");
    // Slack only adds scopes to a user's grant for the app: the Read connect comes back with Read and act's
    const second = await connectWith(world, "read", ACT, "c2");
    expect(second.result).toMatchObject({ outcome: "connected", level: "read", connection: first.result.connection });
    expect(recordsAt(world)).toEqual([
      expect.objectContaining({ connection: first.result.connection, level: "read", generation: 2, ext: { grant: { reach: "act" }, wider: true } }),
    ]);
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: first.account, revoke: false }]));
    expect(revoked(world)).toEqual([]);
  });
  it("keeps a wide Read grant over a Read connection: the same connection, its earlier account deleted unrevoked", async () => {
    const world = await setUp();
    const first = await connectWith(world, "read", READ, "c1");
    const second = await connectWith(world, "read", [...READ, "admin"], "c2");
    expect(second.result).toMatchObject({ outcome: "connected", level: "read", connection: first.result.connection });
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: first.account, revoke: false }]));
    expect(recordsAt(world)).toEqual([
      expect.objectContaining({ connection: first.result.connection, level: "read", generation: 2, ext: { grant: { reach: "read" }, wider: true } }),
    ]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
  });
  it("touches only the connection of the subject Slack names: the person's connection to another workspace member is left as it is", async () => {
    const world = await setUp();
    const bo = await connectWith(world, "act", ACT, "c1", "bo");
    const ana = await connectWith(world, "act", ACT, "c2", "ana");
    expect(bo.result.connection).not.toBe(ana.result.connection);
    // ana connects again at Read and Slack hands back her wider grant
    const again = await connectWith(world, "read", ACT, "c3", "ana");
    expect(again.result).toMatchObject({ outcome: "connected", level: "read", connection: ana.result.connection });
    expect(recordsAt(world).find((record) => record.connection === bo.result.connection)).not.toHaveProperty("lapsed");
    expect(recordsAt(world).find((record) => record.connection === bo.result.connection)).toMatchObject({
      level: "act",
      subject: "T1:bo",
      ext: { grant: { reach: "act" } },
    });
    expect(recordsAt(world).find((record) => record.connection === ana.result.connection)).toMatchObject({ level: "read", subject: "T1:ana" });
    expect(revoked(world)).toEqual([]);
  });
  it("holds Read and act to its own table: its full set is sealed, and Read's set at that level too", async () => {
    const world = await setUp();
    expect((await connectWith(world, "act", ACT, "c1")).result).toMatchObject({ outcome: "connected", level: "act" });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "act", composio: expect.objectContaining({ auth: AUTH.act }) })]);
  });

  it("replaces the earlier connection when the same person and workspace connect again at another level, so two don't remain", async () => {
    const world = await setUp();
    const first = await connectWith(world, "read", READ, "c1");
    const second = await connectWith(world, "act", ACT, "c2");
    expect(second.result.connection).toBe(first.result.connection);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: first.result.connection, level: "act", generation: 2 })]);
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: first.account, revoke: false }]));
    // another person in the workspace, or another workspace, is another connection
    const other = await connectWith(world, "read", READ, "c3", "bo");
    expect(other.result.connection).not.toBe(first.result.connection);
    expect(recordsAt(world)).toHaveLength(2);
  });
});

describe("a wide grant at a connect, and who made it wide", () => {
  it("keeps the wider grant when the person's Read and act connection lapsed after its time ran out: nothing is revoked at the connect, the record says Sylo asked for act, and removing it takes the act scopes back", async () => {
    const world = await setUp();
    flags.managed = true;
    const act = await connectWith(world, "act", ACT, "c1");
    world.answers.status = 503;
    await setClock(world, act.account, 25 * HOUR, 3);
    expect(await reconciled(world)).toMatchObject({ expired: 1 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "act", lapsed: true })]));
    world.answers.status = 200;
    // Slack hands the person's act grant back, which Sylo asked it for
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(revoked(world)).toEqual([]);
    expect(extsOf(world)).toEqual([{ grant: { reach: "act" }, wider: true }]);
    expect(await disconnect(world, read.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: read.account, revoke: true });
  });
  it("keeps the wider grant when the person's Read and act connection lapsed because Composio ended its account", async () => {
    const world = await setUp();
    const act = await connectWith(world, "act", ACT, "c1");
    world.composio.accounts.delete(act.account);
    expect(await reconciled(world)).toMatchObject({ lapsed: 1 });
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(revoked(world)).toEqual([]);
    expect(extsOf(world)).toEqual([{ grant: { reach: "act" }, wider: true }]);
  });
  it("keeps a wider grant when the person connects again at the same level over a connection of a config that was never attested (a Sylo grant from before the scopes were held): the reach is beyond, so a removal takes the grant back", async () => {
    const world = await setUp();
    flags.managed = true;
    await connectWith(world, "read", READ, "c1");
    await forgetAttested(world);
    await withReadConfig("ac_slack_read_next", async () => {
      const again = await connectWith(world, "read", [...READ, "chat:write"], "c2");
      expect(again.result).toMatchObject({ outcome: "connected", level: "read" });
      expect(revoked(world)).toEqual([]);
      expect(extsOf(world)).toEqual([{ grant: { reach: "beyond" }, wider: true }]);
      expect(await disconnect(world, again.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
      expect(world.composio.deleted).toContainEqual({ id: again.account, revoke: true });
    });
  });
  it("keeps a wider grant over a connection made on a config the operator has since replaced by another narrow one: it may be another product's, and a removal leaves it", async () => {
    const world = await setUp();
    flags.managed = true;
    await connectWith(world, "read", READ, "c1");
    await withReadConfig("ac_slack_read_next", async () => {
      const again = await connectWith(world, "read", [...READ, "chat:write"], "c2");
      expect(again.result).toMatchObject({ outcome: "connected", level: "read" });
      expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]);
      expect(await disconnect(world, again.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    });
    expect(revoked(world)).toEqual([]);
  });
  it("keeps a wider grant beside another person's Read and act connection: a grant is the subject's own (probe I)", async () => {
    const world = await setUp();
    const bo = await connectWith(world, "act", ACT, "c1", "bo");
    const ana = await connectWith(world, "read", ACT, "c2", "ana");
    expect(ana.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(recordsAt(world)).toHaveLength(2);
    expect(recordsAt(world).find((record) => record.connection === bo.result.connection)).toMatchObject({ level: "act" });
    expect(recordsAt(world).find((record) => record.connection === bo.result.connection)).not.toHaveProperty("lapsed");
    expect(recordsAt(world).find((record) => record.connection === ana.result.connection)).toMatchObject({
      level: "read",
      ext: { grant: { reach: "read" }, wider: true },
    });
    expect(world.composio.deleted).toEqual([]);
  });
  it("keeps a grant wider than every level at Read and act too: sealed at act, said to be wider", async () => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    const act = await connectWith(world, "act", [...ACT, "admin"], "c2");
    expect(act.result).toMatchObject({ outcome: "connected", level: "act" });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "act", ext: { grant: { reach: "act" }, wider: true } })]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
  });
});

describe("evidence that Sylo widened a grant, kept by connector and subject", () => {
  it("J: keeps the Read connection at the reconcile when a Read and act connect that Slack granted failed after it, and removing it takes the grant back (probe J)", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    const upgrade = await connectWith(world, "act", ACT, "c2");
    expect(upgrade.result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    world.answers.status = 200;
    // Slack adds the act scopes to the one grant per person and app: the Read account's token now holds them
    regrant(world, first.account, ACT);
    expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    await vi.waitFor(() => expect(extsOf(world)).toEqual([{ grant: { reach: "act" }, wider: true }]));
    expect(revoked(world)).toEqual([]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(await disconnect(world, first.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });
  it("J2: a Read connect after the first Read and act connect the person ever made failed after Slack granted it, whose subject was never read, is kept, and its removal takes the grant back", async () => {
    const world = await setUp();
    flags.managed = true;
    world.answers.status = 503;
    const upgrade = await connectWith(world, "act", ACT, "c1");
    expect(upgrade.result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    world.answers.status = 200;
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(revoked(world)).toEqual([]);
    expect(extsOf(world)).toEqual([{ grant: { reach: "act" }, wider: true }]);
    expect(await disconnect(world, read.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: read.account, revoke: true });
  });
  it("does not take a failed connect for evidence when the person never completed consent: Slack's grant is then someone else's, and a removal leaves it", async () => {
    const world = await setUp();
    flags.managed = true;
    // the link is made and abandoned: nothing came back to the edge
    await started(world, "act", "c1");
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]);
    expect(await disconnect(world, read.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: read.account, revoke: false });
  });
  it("takes a consent the person refused for no evidence: Slack's wide grant that comes back at a Read connect is then someone else's, and a removal leaves it", async () => {
    const world = await setUp();
    flags.managed = true;
    const account = await started(world, "act", "c1");
    expect((await follow(world.composio.finish(account, "failed"))).status).toBe(303);
    expect(await until(world.device, "account_result", "c1")).toMatchObject({ outcome: "failed" });
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]);
    expect(await disconnect(world, read.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: read.account, revoke: false });
  });
  it("keeps one person's Read and act flow out of another's evidence: a wide grant at an act connect is the subject's own", async () => {
    const world = await setUp();
    flags.managed = true;
    const ana = await connectWith(world, "act", [...ACT, "admin"], "c1", "ana");
    expect(ana.result).toMatchObject({ outcome: "connected", level: "act" });
    // bo's Read connect gets a wide grant too: nothing Sylo asked for ana's flow says it made bo's wide
    const bo = await connectWith(world, "read", ACT, "c2", "bo");
    expect(bo.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(await notes(world)).toEqual([
      { subject: "T1:ana", reach: "act" },
      { subject: "T1:bo", reach: "read" },
    ]);
    // ana's own Read connect after her act connect is Sylo's doing: her reach stays act, and a removal takes the grant back; bo's removal leaves his
    const again = await connectWith(world, "read", ACT, "c3", "ana");
    expect(again.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(await disconnect(world, bo.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: bo.account, revoke: false });
    expect(await disconnect(world, again.result.connection, "r2")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: again.account, revoke: true });
  });
  it("L: a revocation spends the evidence: the wide Read grant that comes back after Sylo ended its own is not Sylo's to end again", async () => {
    const world = await setUp();
    flags.managed = true;
    const act = await connectWith(world, "act", ACT, "c1");
    world.answers.status = 503;
    await setClock(world, act.account, 25 * HOUR, 3);
    expect(await reconciled(world)).toMatchObject({ expired: 1 });
    world.answers.status = 200;
    // the lapsed act connection is removed: Sylo asked for the act scopes, so the grant is revoked and the evidence spent
    expect(await disconnect(world, act.result.connection, "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: act.account, revoke: true });
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]);
    expect(await disconnect(world, read.result.connection, "r2")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted.filter((deleted) => deleted.id === read.account)).toEqual([{ id: read.account, revoke: false }]);
  });
  it("N6: two connects of one identity that finish together leave two live records, and removing one asks about the other, which remains", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await started(world, "read", "c1");
    const second = await started(world, "read", "c2");
    // Each flow reads what the person holds before it asks Slack, and writes after: hold both at Slack until the two have read, so neither sees the other's record
    const spy = vi.mocked(globalThis.fetch);
    const inner = spy.getMockImplementation();
    if (inner === undefined) {
      throw new Error("no fetch spy");
    }
    let arrived = 0;
    let release: () => void = () => {};
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    spy.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === "string" ? init.body : "";
      if (arrived < 2 && (url.includes("auth.test") || body.includes("auth.test"))) {
        arrived += 1;
        if (arrived === 2) {
          release();
        }
        await both;
      }
      return inner(input, init);
    });
    const finished = await Promise.all([
      follow(world.composio.finish(first, { subject: "ana", scopes: READ })),
      follow(world.composio.finish(second, { subject: "ana", scopes: READ })),
    ]);
    expect(finished.map((response) => response.status)).toEqual([303, 303]);
    const results = [await until(world.device, "account_result", "c1"), await until(world.device, "account_result", "c2")];
    expect(results.map((result) => result.outcome)).toEqual(["connected", "connected"]);
    await vi.waitFor(() => expect(recordsAt(world).filter((record) => record.lapsed !== true)).toHaveLength(2));
    // Removing one of them: the other of the same identity is still live at Read, so the grant is not revoked and nothing of the other is lapsed
    const gone = results[0]?.connection ?? "";
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "disconnect_account", connectId: "r1", connection: gone });
    expect(await until(world.device, "account_result", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted.filter((deleted) => deleted.revoke)).toEqual([]);
    expect(recordsAt(world).filter((record) => record.lapsed !== true)).toHaveLength(1);
  });
});

describe("the reach of a grant, sealed onto the record for the device", () => {
  const reachOfRecord = (world: World): unknown => (recordsAt(world)[0]?.ext as { grant?: { reach?: unknown } } | undefined)?.grant?.reach;

  it("seals the level the grant was got to, raises it when a failed upgrade may have widened the grant, and brings it down when the provider shows the grant within the level", async () => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    expect(reachOfRecord(world)).toBe("read");
    world.answers.status = 503;
    const upgrade = await connectWith(world, "act", ACT, "c2");
    expect(upgrade.result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    // Slack could not say whose grant the upgrade left: it counts for nobody's note yet, but Sylo leans to revoking, so what the record says (and the device's
    // disconnect sheet with it) is the widest reach the held flow may have given
    expect(reachOfRecord(world)).toBe("act");
    world.answers.status = 200;
    // the next connect that Slack answers asks again, and it was ana's: the person may have consented to the write scopes, and the record the device reads says
    // a disconnect would have something to take back
    expect((await connectWith(world, "read", READ, "c3", "bo")).result).toMatchObject({ outcome: "connected" });
    await vi.waitFor(() => expect(reachOfRecord(world)).toBe("act"));
    // Slack shows the Read grant within Read (the person turned the upgrade down there): the evidence comes down, and so does what the record says
    expect(await reconciled(world)).toMatchObject({ wide: 0, lapsed: 0 });
    await vi.waitFor(() => expect(reachOfRecord(world)).toBe("read"));
  });

  it("does not revoke on removal once the provider showed the grant within the level: a failed upgrade the person turned down", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await connectWith(world, "act", ACT, "c2");
    world.answers.status = 200;
    await reconciled(world);
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "disconnect_account", connectId: "r1", connection: first.result.connection ?? "" });
    expect(await until(world.device, "account_result", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: false });
  });
});

describe("what a person is told when the provider allowed more than the level", () => {
  it("connects, whichever level's table holds the grant: Read, for a Read grant that has the write scopes", async () => {
    const world = await setUp();
    const { result } = await connectWith(world, "read", ACT, "c1");
    expect(result).toMatchObject({ outcome: "connected", level: "read" });
    expect(result.code).toBeUndefined();
  });
  it("connects when no level's table holds the grant: a scope in no table, whichever level was asked", async () => {
    const world = await setUp();
    expect((await connectWith(world, "read", [...ACT, "admin"], "c1")).result).toMatchObject({ outcome: "connected", level: "read" });
    expect((await connectWith(world, "act", [...ACT, "admin"], "c2")).result).toMatchObject({ outcome: "connected", level: "act" });
  });
  it("still refuses a bot's token, which is no person's grant, where Sylo asked Slack for nothing wider before", async () => {
    const world = await setUp();
    world.answers.bot = true;
    expect((await connectWith(world, "read", READ, "c1")).result).toMatchObject({ outcome: "failed", code: "grant_beyond" });
    expect(recordsAt(world)).toEqual([]);
  });
  it("lapses a connection whose token turns out to be a bot's at the reconcile, and deletes its account without revoking", async () => {
    const world = await setUp();
    flags.managed = true;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    expect(result).toMatchObject({ outcome: "connected" });
    world.answers.bot = true;
    expect(await reconciled(world)).toMatchObject({ lapsed: 1 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ lapsed: true })]));
    // a bot's token is a strong credential that is not left at Composio, and ending it at Slack may be another product's: deleted, never revoked
    await vi.waitFor(() => expect(world.composio.deleted).toContainEqual({ id: account, revoke: false }));
    expect(revoked(world)).toEqual([]);
  });
  it("connects at a level that is not offered for the wider one: only the level chosen is asked of the grant", async () => {
    const world = await setUp();
    const act = Reflect.get(env, "COMPOSIO_SCOPES_SLACK_ACT");
    Reflect.set(env, "COMPOSIO_SCOPES_SLACK_ACT", "not-the-fingerprint");
    try {
      expect((await connectWith(world, "read", ACT, "c1")).result).toMatchObject({ outcome: "connected", level: "read" });
    } finally {
      Reflect.set(env, "COMPOSIO_SCOPES_SLACK_ACT", act);
    }
  });
});

describe("removing a connection of such a connector on Composio's managed app", () => {
  async function removed(world: World, connection: string, connectId: string) {
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "disconnect_account", connectId, connection });
    return until(world.device, "account_result", connectId);
  }

  it("deletes the account without revoking a grant Sylo did not make wide: it may be another product's on the app all Composio's customers share", async () => {
    const world = await setUp();
    flags.managed = true;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    expect(await removed(world, result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toEqual([{ id: account, revoke: false }]);
  });

  it("revokes the grant where Sylo made it wide: a connection of a config that was never attested for its level", async () => {
    const world = await setUp();
    flags.managed = true;
    const { account, result } = await connectWith(world, "read", READ, "c1");
    await forgetAttested(world);
    await withReadConfig("ac_slack_read_next", async () => {
      expect(await removed(world, result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    });
    expect(world.composio.deleted).toEqual([{ id: account, revoke: true }]);
  });

  it("revokes a lapsed Read and act connection's grant: Sylo asked Slack for the act scopes, and nothing remains that needs them", async () => {
    const world = await setUp();
    flags.managed = true;
    const { account, result } = await connectWith(world, "act", ACT, "c1");
    world.answers.status = 503;
    await setClock(world, account, 25 * HOUR, 3);
    expect(await reconciled(world)).toMatchObject({ expired: 1 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "act", lapsed: true })]));
    world.answers.status = 200;
    expect(await removed(world, result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toEqual([{ id: account, revoke: true }]);
    // the evidence was spent by that revocation: the person connects at Read, and a wide grant that comes back now is not Sylo's to end again
    expect((await connectWith(world, "read", READ, "c2")).result).toMatchObject({ outcome: "connected", level: "read" });
  });

  it("revokes a live Read and act connection's grant when it is removed, and a Read connect after it works", async () => {
    const world = await setUp();
    flags.managed = true;
    const { account, result } = await connectWith(world, "act", ACT, "c1");
    expect(await removed(world, result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toEqual([{ id: account, revoke: true }]);
    expect((await connectWith(world, "read", READ, "c2")).result).toMatchObject({ outcome: "connected", level: "read" });
  });

  it("does not end again a wide Read grant that comes back after the person removed their Read and act connection: the evidence was spent", async () => {
    const world = await setUp();
    flags.managed = true;
    const act = await connectWith(world, "act", ACT, "c1");
    await removed(world, act.result.connection ?? "", "r1");
    // another product holds the write scopes now, and Slack hands them back at the next Read connect: not Sylo's doing any more
    const read = await connectWith(world, "read", ACT, "c2");
    expect(read.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]);
    expect(await removed(world, read.result.connection ?? "", "r2")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted.filter((deleted) => deleted.id === read.account)).toEqual([{ id: read.account, revoke: false }]);
  });
  it("revokes when a Read connection is removed whose upgrade to Read and act was granted but failed: Sylo asked for the act scopes", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    const upgrade = await connectWith(world, "act", ACT, "c2");
    expect(upgrade.result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    world.answers.status = 200;
    regrant(world, first.account, ACT);
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });
});

describe("a connection of such a connector, once made", () => {
  it("made at Read and act, reads: the grant is trusted as a whole, and covers what its level covers", async () => {
    const world = await setUp();
    await connectWith(world, "act", ACT, "c1");
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    const answer = textOf(scripted.calls[1]?.messages.at(-1));
    expect(answer).not.toMatch(/level_too_low/);
    expect(answer).toContain("200");
  });

  it("made on a config that is no longer its level's attested one, covers nothing: it is not used before the reconcile finds it", async () => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    const read = Reflect.get(env, "COMPOSIO_AUTH_SLACK_READ");
    Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", "ac_slack_read_next");
    try {
      const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
      world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
      await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
      expect(textOf(scripted.calls[1]?.messages.at(-1))).toMatch(/^error /);
    } finally {
      Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", read);
    }
    expect(world.server.requests.filter((asked) => asked.url.endsWith("/v1/messages"))).toEqual([]);
  });

  it("made at Read on a config the operator also set for Read and act, covers Read only: a grant covers its own level's classes, not every level that shares its config", async () => {
    const world = await setUp();
    const act = Reflect.get(env, "COMPOSIO_AUTH_SLACK_ACT");
    Reflect.set(env, "COMPOSIO_AUTH_SLACK_ACT", AUTH.read);
    try {
      const { result } = await connectWith(world, "read", READ, "c1");
      await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        for (const socket of state.getWebSockets()) {
          socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), minor: PERMISSIONS_MINOR });
        }
      });
      world.device.send({ type: "connector_permissions", requestId: "perm-1", connection: result.connection ?? "", allow: ["read", "act"], from: 0 });
      const { frame } = await world.device.until((arrived) => arrived.type === "permissions_result" && arrived.requestId === "perm-1", 8000);
      expect(frame).toMatchObject({ type: "permissions_result", outcome: "failed", code: "grant_lacks" });
    } finally {
      Reflect.set(env, "COMPOSIO_AUTH_SLACK_ACT", act);
    }
  });

  it("made at Read, reads; and a Read connection is not covered above its level", async () => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(2), { timeout: 8000 });
    expect(textOf(scripted.calls[1]?.messages.at(-1))).toContain("200");
  });
});

describe("a connection whose token holds more than its level", () => {
  it("reads at its level and is refused above it: the level is held by what Sylo calls, whatever the token could do", async () => {
    const world = await setUp();
    await connectWith(world, "read", ACT, "c1");
    expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]);
    const scripted = use(scriptedModel([{ commands: ["sylo mail check"] }, { commands: ["sylo mail act-check"] }, { text: ["Done."] }]));
    world.device.send({ type: "send", clientMessageId: "m-1", text: "Anything new?" });
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(3), { timeout: 8000 });
    expect(textOf(scripted.calls[1]?.messages.at(-1))).toContain("200");
    expect(textOf(scripted.calls[2]?.messages.at(-1))).toMatch(/level_too_low/);
  });
});

describe("the reconcile of such a connector's connections", () => {
  it("leaves a connection whose grant is within its level alone", async () => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    const counts = await reconciled(world);
    expect(counts).toMatchObject({ wide: 0, unread: 0, unchecked: 0, lapsed: 0 });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 1 })]);
    expect(world.composio.deleted).toEqual([]);
  });

  it("keeps a connection whose grant Slack now says is wider than its level, says so on its record, and revokes nothing: the level is held by what Sylo calls", async () => {
    const world = await setUp();
    const { account, result } = await connectWith(world, "read", READ, "c1");
    const held = world.composio.accounts.get(account);
    if (held === undefined) {
      throw new Error("no account");
    }
    world.composio.accounts.set(account, { ...held, credential: world.server.grant("ana", [...READ, "chat:write"]) });
    const counts = await reconciled(world);
    expect(counts).toMatchObject({ wide: 1, unread: 0, lapsed: 0 });
    await vi.waitFor(() => expect(extsOf(world)).toEqual([{ grant: { reach: "read" }, wider: true }]));
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, level: "read" })]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(world.composio.deleted).toEqual([]);
    // the grant comes back within Read: the record stops saying it
    regrant(world, account, READ);
    expect(await reconciled(world)).toMatchObject({ wide: 0, lapsed: 0 });
    await vi.waitFor(() => expect(extsOf(world)).toEqual([{ grant: { reach: "read" } }]));
  });
  it("does not lapse or revoke a connection only because its level's attested config changed: Slack says its grant is within the level", async () => {
    const world = await setUp();
    const { result } = await connectWith(world, "read", READ, "c1");
    // the level's config is changed after the connection was made (a new config, a stale fingerprint var): the attestation is no evidence about the grant
    const read = Reflect.get(env, "COMPOSIO_AUTH_SLACK_READ");
    Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", "ac_slack_read_next");
    try {
      const counts = await reconciled(world);
      expect(counts).toMatchObject({ wide: 0, unread: 0, unchecked: 0, unattested: 1, lapsed: 0 });
    } finally {
      Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", read);
    }
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, generation: 1 })]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(world.composio.deleted).toEqual([]);
    // it was asked about, not taken for wide on the config alone
    expect(world.server.requests.filter((asked) => asked.url === `${SLACK_API}/auth.test`)).toHaveLength(2);
  });

  it("keeps a wide grant on a config the operator has since replaced by another narrow one: it may be another product's, and nothing is revoked", async () => {
    const world = await setUp();
    const { account, result } = await connectWith(world, "read", READ, "c1");
    regrant(world, account, [...READ, "chat:write"]);
    await withReadConfig("ac_slack_read_next", async () => {
      expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    });
    await vi.waitFor(() =>
      expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, ext: { grant: { reach: "read" }, wider: true } })]),
    );
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(world.composio.deleted).toEqual([]);
  });
  it("notes the config attested now at each reconcile, so a connection that predates the notes is not taken for a wide one when its config is replaced later", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    await forgetAttested(world);
    // the reconcile sees the config still attested, and notes it
    expect(await reconciled(world)).toMatchObject({ wide: 0, lapsed: 0 });
    regrant(world, account, [...READ, "chat:write"]);
    await withReadConfig("ac_slack_read_next", async () => {
      expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    });
    expect(world.composio.deleted).toEqual([]);
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "read" }]);
  });
  it("keeps a wide grant on a config that was never attested for its level (Sylo's own wide config from before the scopes were held to a table), covering nothing, and revokes nothing at the reconcile", async () => {
    const world = await setUp();
    const { account, result } = await connectWith(world, "read", READ, "c1");
    regrant(world, account, [...READ, "chat:write"]);
    await forgetAttested(world);
    await withReadConfig("ac_slack_read_next", async () => {
      expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    });
    await vi.waitFor(() =>
      expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, ext: { grant: { reach: "beyond" }, wider: true } })]),
    );
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(world.composio.deleted).toEqual([]);
  });
  it.each([503, 429])("keeps a connection when Slack answers %i at the reconcile: an answer that is not a 200 says nothing of the grant", async (status) => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    world.answers.status = status;
    expect(await reconciled(world)).toMatchObject({ wide: 0, unread: 0, unchecked: 1, lapsed: 0 });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 1 })]);
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(world.composio.deleted).toEqual([]);
  });

  it("lapses a connection whose token Slack says is revoked, which is an answer about the grant", async () => {
    const world = await setUp();
    const { result } = await connectWith(world, "read", READ, "c1");
    world.answers.revoked = true;
    expect(await reconciled(world)).toMatchObject({ unread: 1, unchecked: 0, lapsed: 1 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, lapsed: true })]));
  });

  it("counts a grant Slack answers but will not state as unread, and lapses the connection, as a connect would refuse it", async () => {
    const world = await setUp();
    const { account, result } = await connectWith(world, "read", READ, "c1");
    world.answers.header = false;
    const counts = await reconciled(world);
    expect(counts).toMatchObject({ wide: 0, unread: 1, unchecked: 0, lapsed: 1 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, lapsed: true })]));
    expect(world.composio.deleted.map((deleted) => deleted.id)).not.toContain(account);
    // counts only: no account, user or connection id in the line
    const line = logged.filter((each) => each.includes("connectors.reconciled")).at(-1) ?? "";
    for (const id of [account, await composioUser(world.person.name), result.connection ?? ""]) {
      expect(line).not.toContain(id);
    }
  });

  it("holds the bound to a day and four misses in a row, literally", () => {
    expect(UNCHECKED_MAX_MS).toBe(24 * HOUR);
    expect(UNCHECKED_MISSES).toBe(4);
  });

  it("keeps a connection whose grant could not be asked about twice, a day apart: that is two misses, not four", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 429;
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    await setClock(world, account, 25 * HOUR, 1);
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    expect(await clockOf(world, account)).toMatchObject({ misses: 2 });
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
  });

  it("keeps a connection that has missed three times over days, and four times within a day", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, account, 5 * 24 * HOUR, 2);
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0 });
    await setClock(world, account, 24 * HOUR - 60_000, 3);
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
  });

  it("lapses, unrevoked, a connection that missed four reconciles in a row across a day, and clears its clock", async () => {
    const world = await setUp();
    const { account, result } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, account, 24 * HOUR, 3);
    expect(await reconciled(world)).toMatchObject({ unchecked: 0, expired: 1, wide: 0, lapsed: 1 });
    await vi.waitFor(() => expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: result.connection, lapsed: true })]));
    expect(world.composio.deleted.filter((deleted) => deleted.revoke)).toEqual([]);
    expect(world.composio.deleted.map((deleted) => deleted.id)).not.toContain(account);
    expect(await clockOf(world, account)).toBeUndefined();
  });

  it("starts the clock at the first miss and counts each reconcile after it", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await reconciled(world);
    expect(await clockOf(world, account)).toMatchObject({ misses: 1 });
    await reconciled(world);
    expect(await clockOf(world, account)).toMatchObject({ misses: 2 });
    await reconciled(world);
    expect(await clockOf(world, account)).toMatchObject({ misses: 3 });
  });

  it("starts the bound over when the grant can be asked about again", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, account, 2 * 24 * HOUR, 3);
    world.answers.status = 200;
    expect(await reconciled(world)).toMatchObject({ unchecked: 0, expired: 0, lapsed: 0 });
    expect(await clockOf(world, account)).toBeUndefined();
    world.answers.status = 503;
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    expect(await clockOf(world, account)).toMatchObject({ misses: 1 });
  });

  it("starts the bound over when a grant verified within its level is asked about again, and when one is found unattested", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    await setClock(world, account, 2 * 24 * HOUR, 3);
    const read = Reflect.get(env, "COMPOSIO_AUTH_SLACK_READ");
    Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", "ac_slack_read_next");
    try {
      expect(await reconciled(world)).toMatchObject({ unattested: 1, unchecked: 0, expired: 0 });
    } finally {
      Reflect.set(env, "COMPOSIO_AUTH_SLACK_READ", read);
    }
    expect(await clockOf(world, account)).toBeUndefined();
  });

  it("does not carry a clock over a connect: the same subject connected again is a grant just asked about", async () => {
    const world = await setUp();
    const first = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, first.account, 24 * HOUR, 3);
    world.answers.status = 200;
    const again = await connectWith(world, "read", READ, "c2");
    expect(again.result).toMatchObject({ outcome: "connected" });
    expect(again.result.connection).toBe(first.result.connection);
    world.answers.status = 503;
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    expect(await clockOf(world, again.account)).toMatchObject({ misses: 1 });
    expect(await clockOf(world, first.account)).toBeUndefined();
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
  });

  it("ignores a clock that is in the future, as a clock that went back would leave, and starts it again", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, account, -3 * 24 * HOUR, 9);
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    expect(await clockOf(world, account)).toMatchObject({ misses: 1 });
  });

  it("keeps no clock for a connection that has gone", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await reconciled(world);
    await setClock(world, "acc_gone", HOUR, 1);
    await reconciled(world);
    expect(await clockOf(world, "acc_gone")).toBeUndefined();
    expect(await clockOf(world, account)).toMatchObject({ misses: 2 });
  });

  it("counts no miss when Sylo's own minute cap refused the ask: the clock stays exactly as it was, and the connection is kept", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, account, 25 * HOUR, 3);
    // asked and failed, it would be the fourth miss across a day and lapse the connection: refused by Sylo's own cap, nothing was asked
    flags.identity = true;
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0, lapsed: 0 });
    flags.identity = false;
    expect(await clockOf(world, account)).toMatchObject({ misses: 3 });
    expect(recordsAt(world)[0]).not.toHaveProperty("lapsed");
    expect(world.server.requests.filter((asked) => asked.url === `${SLACK_API}/auth.test`)).toHaveLength(1);
  });

  it("does not clear the clock when Sylo's own cap refused the ask: the next real miss goes on counting from it", async () => {
    const world = await setUp();
    const { account } = await connectWith(world, "read", READ, "c1");
    world.answers.status = 503;
    await setClock(world, account, 25 * HOUR, 2);
    flags.identity = true;
    await reconciled(world);
    flags.identity = false;
    expect(await clockOf(world, account)).toMatchObject({ misses: 2 });
    expect(await reconciled(world)).toMatchObject({ unchecked: 1, expired: 0 });
    expect(await clockOf(world, account)).toMatchObject({ misses: 3 });
  });

  it("changes nothing for a grant it could not ask about now, and says so", async () => {
    const world = await setUp();
    await connectWith(world, "read", READ, "c1");
    world.composio.fail("proxy", { kind: "status", status: 503 }, 1);
    const counts = await reconciled(world);
    expect(counts).toMatchObject({ wide: 0, unread: 0, unchecked: 1, lapsed: 0 });
    expect(recordsAt(world)).toEqual([expect.objectContaining({ generation: 1 })]);
    expect(world.composio.deleted).toEqual([]);
  });
});

describe("the evidence of a flow whose Slack identity was never read", () => {
  /** Gives the account the credential of a grant of `scopes` for `subject`, as Slack answers about it from then on (Slack adds scopes to the one grant). */
  function regrantAs(world: World, account: string, subject: string, scopes: readonly string[]): void {
    const held = world.composio.accounts.get(account);
    if (held === undefined) {
      throw new Error("no account");
    }
    world.composio.accounts.set(account, { ...held, credential: world.server.grant(subject, scopes) });
  }

  /** Fails an act connect of `subject` the way a Slack outage does: the grant is consented to and cannot be read, so whose it is stays unknown. */
  async function failedUnread(world: World, connectId: string, subject: string): Promise<string> {
    world.answers.status = 503;
    const upgrade = await connectWith(world, "act", ACT, connectId, subject);
    world.answers.status = 200;
    expect(upgrade.result).toMatchObject({ outcome: "failed", code: "account_unknown" });
    return upgrade.account;
  }

  const live = (world: World) => recordsAt(world).filter((record) => record.lapsed !== true);

  it("N1: a failed upgrade of bo is not lowered by ana's Read grant at the reconcile, whichever of their connections the reconcile sees first", async () => {
    // The reconcile settles the live records in the order of their random ids, so bo is put among others: every one of them seen before him lowered his evidence
    const world = await setUp();
    flags.managed = true;
    for (const [index, other] of ["ana", "cy", "di", "ed"].entries()) {
      await connectWith(world, "read", READ, `r${index}`, other);
    }
    const bo = await connectWith(world, "read", READ, "c2", "bo");
    await failedUnread(world, "c3", "bo");
    // Slack adds the act scopes to bo's one grant: his Read token holds them now
    regrantAs(world, bo.account, "bo", ACT);
    expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    // the reconcile revokes nothing and lapses nothing: all five stand, and bo's record says Sylo asked for act
    expect(live(world)).toHaveLength(5);
    expect(revoked(world)).toEqual([]);
    // removing bo's connection takes the grant Sylo asked for back, and the other four, which were within Read, are not touched
    expect(await removed(world, bo.result.connection ?? "", "r9")).toMatchObject({ outcome: "disconnected" });
    expect(revoked(world)).toEqual([{ id: bo.account, revoke: true }]);
    expect(live(world)).toHaveLength(4);
  });
  it("N1b: ana's Read connect does not lower the evidence of bo's failed upgrade: bo's own Read connect afterwards gets the wider grant back, and removing it takes the grant back", async () => {
    const world = await setUp();
    flags.managed = true;
    await failedUnread(world, "c1", "bo");
    expect((await connectWith(world, "read", READ, "c2", "ana")).result).toMatchObject({ outcome: "connected" });
    const bo = await connectWith(world, "read", ACT, "c3", "bo");
    expect(bo.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(await heldFlows(world)).toEqual([]);
    expect(revoked(world)).toEqual([]);
    expect(await removed(world, bo.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: bo.account, revoke: true });
  });
  it("N2: bo's failed upgrade is not lent to ana: her wide Read connect is kept, her removal is no revocation of Sylo's making", async () => {
    const world = await setUp();
    flags.managed = true;
    await failedUnread(world, "c1", "bo");
    const ana = await connectWith(world, "read", ACT, "c2", "ana");
    // Slack names the held flow bo's when the connect asks again, and it counts for him only
    expect(ana.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(await removed(world, ana.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(revoked(world)).toEqual([]);
    // bo's note is his own, and ana's is what her own flow asked for
    expect(await notes(world)).toEqual([
      { subject: "T1:ana", reach: "read" },
      { subject: "T1:bo", reach: "act" },
    ]);
    expect(await heldFlows(world)).toEqual([]);
  });
  it("N4: a record whose sealed reach is act seeds act after a storage loss: the Read connection that now holds the act scopes is revoked at its removal", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    await failedUnread(world, "c2", "ana");
    // Slack answers again and the next connect asks whose the held flow was: ana's, so her record says its disconnect has something to take back
    expect((await connectWith(world, "read", READ, "c3", "bo")).result).toMatchObject({ outcome: "connected" });
    await vi.waitFor(() => expect(recordsAt(world).find((record) => record.subject === "T1:ana")?.ext).toEqual({ grant: { reach: "act" } }));
    await forgetAttested(world);
    regrantAs(world, first.account, "ana", ACT);
    expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    expect(revoked(world)).toEqual([]);
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });
  it("N7: flows that settle together keep each other's evidence: ana's Read connect finishing while bo's upgrade fails unread leaves it for bo", async () => {
    const world = await setUp();
    const spy = vi.mocked(globalThis.fetch);
    const inner = spy.getMockImplementation();
    if (inner === undefined) {
      throw new Error("no fetch spy");
    }
    let hit: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      hit = resolve;
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held = false;
    spy.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === "string" ? init.body : "";
      if (!held && (url.includes("auth.test") || body.includes("auth.test"))) {
        held = true;
        hit();
        await gate;
      }
      return inner(input, init);
    });
    const ana = await started(world, "read", "c2");
    const bo = await started(world, "act", "c1");
    const anaDone = follow(world.composio.finish(ana, { subject: "ana", scopes: READ }));
    await reached;
    // bo's upgrade fails unread while ana's Read connect waits at Slack
    world.answers.status = 503;
    expect((await follow(world.composio.finish(bo, { subject: "bo", scopes: ACT }))).status).toBe(303);
    expect(await until(world.device, "account_result", "c1")).toMatchObject({ outcome: "failed", code: "account_unknown" });
    world.answers.status = 200;
    release();
    expect((await anaDone).status).toBe(303);
    expect(await until(world.device, "account_result", "c2")).toMatchObject({ outcome: "connected" });
    // ana's connect settled her own flow and took nothing of bo's: once Slack answered, the held flow was named bo's and counts for him, and her note is her own
    expect(await heldFlows(world)).toEqual([]);
    expect(await notes(world)).toEqual([
      { subject: "T1:ana", reach: "read" },
      { subject: "T1:bo", reach: "act" },
    ]);
  });

  it("lets a held flow go once Slack could not say whose it was for 4 reconciles across 24 hours, revoking its account where the person has no connection to judge it by", async () => {
    const world = await setUp();
    const account = await failedUnread(world, "c1", "bo");
    world.answers.status = 503;
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      const key = `composioGrantPending:slack:${account}`;
      const kept = state.storage.kv.get(key) as { sinceMs: number; misses: number };
      state.storage.kv.put(key, { ...kept, sinceMs: Date.now() - 25 * HOUR, misses: 3 });
    });
    await reconciled(world);
    await vi.waitFor(() => expect(world.composio.deleted).toEqual([{ id: account, revoke: true }]));
    expect(await heldFlows(world)).toEqual([]);
    expect(await notes(world)).toEqual([]);
  });

  it("lets a held flow go when Composio no longer lists its account usable, as there is nothing left to ask", async () => {
    const world = await setUp();
    const account = await failedUnread(world, "c1", "bo");
    world.composio.accounts.delete(account);
    await reconciled(world);
    expect(await heldFlows(world)).toEqual([]);
    expect(await notes(world)).toEqual([]);
  });

  it("raises nothing for a refused consent", async () => {
    const world = await setUp();
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "connect_account", connectId: "c1", provider: "slack", level: "act", return: "web" });
    await until(world.device, "account_consent", "c1");
    const made = [...world.composio.accounts.values()].filter((account) => account.callback !== undefined).at(-1);
    if (made === undefined) {
      throw new Error("no link made");
    }
    expect((await follow(world.composio.finish(made.id, "failed"))).status).toBe(303);
    expect(await until(world.device, "account_result", "c1")).toMatchObject({ outcome: "failed" });
    expect(await heldFlows(world)).toEqual([]);
    expect(await notes(world)).toEqual([]);
  });

  // Where Sylo cannot tell whose grant a held flow left, it leans to revoking (review 1916): one fallback, `#unattributed` and `#letGo`, however the question comes up.
  const removed = (world: World, connection: string, connectId: string) => {
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "disconnect_account", connectId, connection });
    return until(world.device, "account_result", connectId);
  };
  const settled = () => new Promise((resolve) => setTimeout(resolve, 300));

  /** Arms a gate on the next `auth.test`: the request reaches Slack now (its answer is what Slack held now), and the reply is held back until released. */
  function gateNextAuthTest(): { readonly reached: Promise<void>; readonly release: () => void } {
    const spy = vi.mocked(globalThis.fetch);
    const inner = spy.getMockImplementation();
    if (inner === undefined) {
      throw new Error("no fetch spy");
    }
    let arrived = false;
    const reached = vi.waitFor(
      () => {
        if (!arrived) {
          throw new Error("not yet");
        }
      },
      { timeout: 8000, interval: 20 },
    );
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let used = false;
    spy.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = typeof init?.body === "string" ? init.body : "";
      if (!used && (url.includes("auth.test") || body.includes("auth.test"))) {
        used = true;
        const answer = await Promise.resolve(inner(input, init));
        arrived = true;
        await gate;
        return answer;
      }
      return inner(input, init);
    });
    return { reached, release };
  }

  it("P2: revokes a Read connection removed while Slack cannot yet say whose the held upgrade is, and the reconcile after it has nothing left to revoke", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    const upgrade = await failedUnread(world, "c2", "ana");
    regrantAs(world, first.account, "ana", ACT);
    world.answers.status = 503;
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
    world.answers.status = 200;
    await reconciled(world);
    await settled();
    // the held flow was spent with the revocation: its account goes unrevoked, and nothing is held
    expect(await heldFlows(world)).toEqual([]);
    expect(world.composio.deleted).toContainEqual({ id: upgrade, revoke: false });
  });

  it("P2b: says on the record the device reads that a revocation will happen while the upgrade is held, and revokes at the removal when Slack answers", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    expect(recordsAt(world).map((record) => record.ext)).toEqual([{ grant: { reach: "read" } }]);
    await failedUnread(world, "c2", "ana");
    expect(recordsAt(world).map((record) => record.ext)).toEqual([{ grant: { reach: "act" } }]);
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });

  it("P3: folds a held flow into the person's grants when Composio no longer lists its account usable: ana's Read connection that holds the act scopes is revoked at its removal", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    const upgrade = await failedUnread(world, "c2", "ana");
    world.composio.setStatus(upgrade, "EXPIRED");
    regrantAs(world, first.account, "ana", ACT);
    expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    expect(await heldFlows(world)).toEqual([]);
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });
  it("P4: folds a held flow into the person's grants when it is let go after 4 reconciles in 24 hours: Slack answers later, and the wide Read connection is revoked at its removal", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    const upgrade = await failedUnread(world, "c2", "ana");
    world.answers.status = 503;
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      const key = `composioGrantPending:slack:${upgrade}`;
      const kept = state.storage.kv.get(key) as { sinceMs: number; misses: number };
      state.storage.kv.put(key, { ...kept, sinceMs: Date.now() - 25 * HOUR, misses: 3 });
    });
    await reconciled(world);
    await vi.waitFor(async () => expect(await heldFlows(world)).toEqual([]));
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "act" }]);
    world.answers.status = 200;
    regrantAs(world, first.account, "ana", ACT);
    expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });
  /** Ages the held flow as a day of missed reconciles would: the next one that cannot read it lets it go. */
  const aged = (world: World, account: string) =>
    runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      const key = `composioGrantPending:slack:${account}`;
      state.storage.kv.put(key, { ...(state.storage.kv.get(key) as object), sinceMs: Date.now() - 25 * HOUR, misses: 3 });
    });

  it("Q2: revokes the held account of a flow let go when the person has only a lapsed record left: no live connection is there for the reconcile to find wide", async () => {
    const world = await setUp();
    const first = await connectWith(world, "read", READ, "c1");
    world.composio.accounts.delete(first.account);
    expect(await reconciled(world)).toMatchObject({ lapsed: 1 });
    const upgrade = await failedUnread(world, "c2", "ana");
    world.answers.status = 503;
    await aged(world, upgrade);
    await reconciled(world);
    await vi.waitFor(() => expect(world.composio.deleted).toContainEqual({ id: upgrade, revoke: true }));
    expect(await heldFlows(world)).toEqual([]);
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "act" }]);
  });

  it("R7: deletes the held account of a flow let go unrevoked while a live connection stands: revoking would end that connection's grant for nothing", async () => {
    const world = await setUp();
    const first = await connectWith(world, "read", READ, "c1");
    const upgrade = await failedUnread(world, "c2", "ana");
    world.answers.status = 503;
    await aged(world, upgrade);
    await reconciled(world);
    await vi.waitFor(() => expect(world.composio.deleted).toContainEqual({ id: upgrade, revoke: false }));
    world.answers.status = 200;
    await reconciled(world);
    await settled();
    expect(world.composio.deleted.filter((deleted) => deleted.revoke)).toEqual([]);
    expect(recordsAt(world).filter((record) => record.lapsed !== true)).toHaveLength(1);
    expect(world.composio.accounts.has(first.account)).toBe(true);
  });

  it("R13: counts no flow still under way for another: ana's Read connect beside bo's act verify seals ana's reach at read", async () => {
    const world = await setUp();
    const bo = await started(world, "act", "c1");
    const gate = gateNextAuthTest();
    const boDone = follow(world.composio.finish(bo, { subject: "bo", scopes: ACT }));
    await gate.reached;
    const ana = await connectWith(world, "read", READ, "c2", "ana");
    expect(ana.result.outcome).toBe("connected");
    expect(recordsAt(world).map((record) => record.ext)).toEqual([{ grant: { reach: "read" } }]);
    gate.release();
    await boDone;
    expect(await until(world.device, "account_result", "c1")).toMatchObject({ outcome: "connected" });
  });

  it("R10: a flow whose consent lands while a revocation is in flight is not taken for part of it: it is held unread, and folded into the note once Slack names it", async () => {
    const world = await setUp();
    flags.managed = true;
    const act = await connectWith(world, "act", ACT, "c1");
    // the revocation's request is held at Composio until the upgrade has come back
    const spy = vi.mocked(globalThis.fetch);
    const inner = spy.getMockImplementation();
    if (inner === undefined) {
      throw new Error("no fetch spy");
    }
    let arrived = false;
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    spy.mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if ((init?.method ?? "GET") === "DELETE" && url.includes(`/connected_accounts/${act.account}`)) {
        arrived = true;
        await gate;
      }
      return inner(input, init);
    });
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "disconnect_account", connectId: "r1", connection: act.result.connection ?? "" });
    await vi.waitFor(() => expect(arrived).toBe(true));
    const upgrade = await failedUnread(world, "c2", "ana");
    release();
    expect(await until(world.device, "account_result", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: act.account, revoke: true });
    await reconciled(world);
    await vi.waitFor(async () => expect(await heldFlows(world)).toEqual([]));
    expect(world.composio.deleted).toContainEqual({ id: upgrade, revoke: false });
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "act" }]);
  });

  it("keeps a held flow that missed 3 reconciles in a row across 25 hours (the fourth miss is what counts), and one that missed 4 within a day", async () => {
    const world = await setUp();
    const first = await connectWith(world, "read", READ, "c1");
    const upgrade = await failedUnread(world, "c2", "ana");
    world.answers.status = 503;
    const keep = (sinceMs: number, misses: number) =>
      runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
        const key = `composioGrantPending:slack:${upgrade}`;
        state.storage.kv.put(key, { ...(state.storage.kv.get(key) as object), sinceMs, misses });
      });
    // the third miss, a day and an hour on: the count is short of 4
    await keep(Date.now() - 25 * HOUR, 2);
    await reconciled(world);
    expect(await heldFlows(world)).toHaveLength(1);
    // the fourth miss, an hour on: the time is short of a day
    await keep(Date.now() - HOUR, 3);
    await reconciled(world);
    expect(await heldFlows(world)).toHaveLength(1);
    expect(world.composio.deleted.some((deleted) => deleted.id === upgrade || deleted.id === first.account)).toBe(false);
    // both together let it go
    await keep(Date.now() - 25 * HOUR, 3);
    await reconciled(world);
    await vi.waitFor(async () => expect(await heldFlows(world)).toEqual([]));
  });

  it("N4: seals the held flow's reach on the record, so that a loss of storage before anything settles it still revokes ana's widened Read connection at its removal", async () => {
    const world = await setUp();
    flags.managed = true;
    const first = await connectWith(world, "read", READ, "c1");
    await failedUnread(world, "c2", "ana");
    await settled();
    expect(recordsAt(world).map((record) => record.ext)).toEqual([{ grant: { reach: "act" } }]);
    await forgetAttested(world);
    regrantAs(world, first.account, "ana", ACT);
    expect(await reconciled(world)).toMatchObject({ wide: 1, lapsed: 0 });
    expect(await removed(world, first.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: first.account, revoke: true });
  });
  it("K-C3: bo's act upgrade fails unread and his very next connect is a wide Read: the held flow is settled at that decision, so his record says act and its removal takes the grant back", async () => {
    const world = await setUp();
    flags.managed = true;
    world.answers.status = 503;
    await connectWith(world, "act", ACT, "c1", "bo");
    world.answers.status = 200;
    // a reconcile ran just now, so the next sub-intent starts none: only the connect's own decision can settle the held flow
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.kv.put("composioReconciledAt", Date.now());
    });
    const bo = await connectWith(world, "read", ACT, "c2", "bo");
    expect(bo.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(await heldFlows(world)).toEqual([]);
    expect(extsOf(world)).toEqual([{ grant: { reach: "act" }, wider: true }]);
    expect(await removed(world, bo.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: bo.account, revoke: true });
  });
  it("K-C3b: bo's failed upgrade is settled at ana's very next wide Read connect, and is bo's: it is not lent to her, and her removal revokes nothing", async () => {
    const world = await setUp();
    flags.managed = true;
    world.answers.status = 503;
    await connectWith(world, "act", ACT, "c1", "bo");
    world.answers.status = 200;
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.kv.put("composioReconciledAt", Date.now());
    });
    const ana = await connectWith(world, "read", ACT, "c2", "ana");
    expect(ana.result).toMatchObject({ outcome: "connected", level: "read" });
    expect(await notes(world)).toContainEqual({ subject: "T1:bo", reach: "act" });
    expect(await removed(world, ana.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: ana.account, revoke: false });
  });
  it("P5: a Read grant read before an act connect and answered after it does not take back the act connect's evidence", async () => {
    const world = await setUp();
    flags.managed = true;
    const read = await started(world, "read", "c1");
    const gate = gateNextAuthTest();
    const readDone = follow(world.composio.finish(read, { subject: "ana", scopes: READ }));
    await gate.reached;
    const act = await connectWith(world, "act", ACT, "c2");
    expect(act.result.outcome).toBe("connected");
    gate.release();
    await readDone;
    expect(await until(world.device, "account_result", "c1")).toMatchObject({ outcome: "connected" });
    await settled();
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "act" }]);
    expect(
      recordsAt(world)
        .filter((record) => record.lapsed !== true)
        .map((record) => record.ext),
    ).toEqual([{ grant: { reach: "act" } }, { grant: { reach: "act" } }]);
    // so removing the act connection ends the grant Sylo asked for
    expect(await removed(world, act.result.connection ?? "", "r1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toContainEqual({ id: act.account, revoke: true });
  });

  it("P6: a reconcile's reading of a Read connection, asked before an act upgrade and answered after it, does not lower the upgrade's evidence", async () => {
    const world = await setUp();
    flags.managed = true;
    await connectWith(world, "read", READ, "c1");
    const gate = gateNextAuthTest();
    await forgetReconcile(world.person.name);
    world.device.send(subIntentFor(world.person, world.activationKey));
    await gate.reached;
    const act = await connectWith(world, "act", ACT, "c2");
    expect(act.result.outcome).toBe("connected");
    gate.release();
    await settled();
    await settled();
    expect(await notes(world)).toEqual([{ subject: "T1:ana", reach: "act" }]);
    expect(
      recordsAt(world)
        .filter((record) => record.lapsed !== true)
        .map((record) => record.ext),
    ).toContainEqual({ grant: { reach: "act" } });
  });
});
