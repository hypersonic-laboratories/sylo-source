// Connecting any app of the Composio catalogue, end to end in workerd (connectors rules 132 to 137): a device's connect for a row nobody wrote an entry for
// finds or makes its auth config at Composio by name, opens a Connect Link on it, and seals a record that carries what made it. A row that needs an app of
// ours, the cap and a disconnect are held here too.
import { env } from "cloudflare:workers";
import { catalogueRow } from "@sylo/connectors/catalogue";
import { FAKE_API, FAKE_COMPOSIO_KEY, FAKE_COMPOSIO_LINK, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../main.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../test-backend.ts";
import { connect, type Device } from "../test-device.ts";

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
async function setUp(minor = 3): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = providerServer();
  const composio = new FakeComposio({
    upstream: server,
    toolkits: [
      { slug: "linear", api: [], managed: true },
      { slug: "ramp_mcp", api: [], managed: false },
    ],
  });
  serve(backend, server, composio);
  const device = await connect(person.name);
  const activationKey = activationKeyOf(await device.open(0, minor));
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

/** Starts connecting `provider` at `level`, a sub-intent sent first as the app does, and gives the account the link made. */
async function started(world: World, provider: string, level: "read" | "act" = "read", connectId = "connect-1"): Promise<string> {
  world.device.send(subIntentFor(world.person, world.activationKey));
  world.device.send({ type: "connect_account", connectId, provider, level, return: "web" });
  const url = await consentFor(world.device, connectId);
  expect(url.startsWith(`${FAKE_COMPOSIO_LINK}/link/`)).toBe(true);
  return linkedAccount(world.composio);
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

describe("connecting an app of the catalogue", () => {
  it("makes a managed auth config by name for Linear, opens a Connect Link on it, and seals a record that carries the catalogue mark", async () => {
    const world = await setUp();
    const account = await started(world, "linear", "read");
    const made = world.composio.requests.filter((asked) => asked.op === "make_config").map((asked) => asked.body);
    expect(made).toEqual([{ toolkit: { slug: "linear" }, auth_config: { type: "use_composio_managed_auth", name: "sylo-g-linear-managed" } }]);
    const [config] = [...world.composio.configs.values()];
    const [link] = world.composio.requests.filter((asked) => asked.op === "link");
    expect(link?.body).toMatchObject({ auth_config_id: config?.id });
    const answer = await follow(world.composio.finish(account, { subject: "linear-person", scopes: [] }));
    expect(answer.status).toBe(303);
    const result = await resultFor(world.device, "connect-1");
    expect(result).toMatchObject({ outcome: "connected", level: "read" });
    const row = catalogueRow("linear");
    expect(recordsAt(world)).toEqual([
      expect.objectContaining({
        v: 2,
        backend: "composio",
        provider: "linear",
        label: "Linear",
        level: "read",
        composio: { account, user: expect.any(String), auth: config?.id },
        ext: expect.objectContaining({ catalogue: { toolkit: "linear", version: row?.version, auth: "managed" } }),
      }),
    ]);
  });

  it("connects Ramp through its MCP server's open registration: a custom DCR_OAUTH config with no credential, found again at the next connect", async () => {
    const world = await setUp();
    const first = await started(world, "ramp-mcp", "read", "connect-1");
    const made = world.composio.requests.filter((asked) => asked.op === "make_config").map((asked) => asked.body);
    expect(made).toEqual([{ toolkit: { slug: "ramp_mcp" }, auth_config: { type: "use_custom_auth", authScheme: "DCR_OAUTH", name: "sylo-g-ramp_mcp-open" } }]);
    expect(JSON.stringify(made)).not.toMatch(/credentials|secret/);
    await follow(world.composio.finish(first, { subject: "ramp-person", scopes: [] }));
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "connected" });
    await started(world, "ramp-mcp", "act", "connect-2");
    expect(world.composio.requests.filter((asked) => asked.op === "make_config")).toHaveLength(1);
    expect(world.composio.configs.size).toBe(1);
  });

  it("refuses a row that needs an app of ours as own_app_needed, and an id nobody lists as unknown_provider, asking Composio for nothing", async () => {
    const world = await setUp();
    const own = "twitter";
    expect(catalogueRow(own)?.access).toBe("o");
    world.device.send({ type: "connect_account", connectId: "connect-1", provider: own, level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "own_app_needed" });
    world.device.send({ type: "connect_account", connectId: "connect-2", provider: "no-such-app", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-2")).toMatchObject({ outcome: "failed", code: "unknown_provider" });
    world.device.send({ type: "connect_account", connectId: "connect-3", provider: "firecrawl", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-3")).toMatchObject({ outcome: "failed", code: "unknown_provider" });
    expect(world.composio.requests).toEqual([]);
  });

  it("a managed create Composio refuses ends managed_unavailable, with nothing made", async () => {
    const world = await setUp();
    // biome-ignore lint/security/noSecrets: a Composio error name, not a secret.
    world.composio.fail("make_config", { kind: "status", status: 400, slug: "Toolkit_NoManagedAuth" });
    world.device.send(subIntentFor(world.person, world.activationKey));
    world.device.send({ type: "connect_account", connectId: "connect-1", provider: "linear", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-1")).toMatchObject({ outcome: "failed", code: "managed_unavailable" });
    expect(world.composio.requests.some((asked) => asked.op === "link")).toBe(false);
  });

  it("refuses a 41st connection, and removes a connection's account at Composio with revocation for an open registration", async () => {
    const world = await setUp();
    for (let at = 1; at <= 40; at += 1) {
      const account = await started(world, "ramp-mcp", "read", `connect-${at}`);
      await follow(world.composio.finish(account, { subject: `ramp-${at}`, scopes: [] }));
      expect(await resultFor(world.device, `connect-${at}`)).toMatchObject({ outcome: "connected" });
    }
    world.device.send({ type: "connect_account", connectId: "connect-41", provider: "ramp-mcp", level: "read", return: "web" });
    expect(await resultFor(world.device, "connect-41")).toMatchObject({ outcome: "failed", code: "limit_reached" });
    const [first] = recordsAt(world);
    world.device.send({ type: "disconnect_account", connectId: "remove-1", connection: String(first?.connection) });
    expect(await resultFor(world.device, "remove-1")).toMatchObject({ outcome: "disconnected" });
    expect(world.composio.deleted).toEqual([{ id: (first?.composio as { account: string } | undefined)?.account, revoke: true }]);
  }, 120_000);

  it("keeps the key, the account ids and the config id out of every log line and frame", async () => {
    const world = await setUp();
    const account = await started(world, "linear", "read");
    await follow(world.composio.finish(account, { subject: "linear-person", scopes: [] }));
    await resultFor(world.device, "connect-1");
    const text = [...logged, ...world.device.arrivals.map(({ frame }) => JSON.stringify(frame))].join("\n");
    for (const secret of [FAKE_COMPOSIO_KEY, account, ...[...world.composio.configs.keys()]]) {
      expect(text).not.toContain(secret);
    }
  });
});
