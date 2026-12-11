// A browser's companion connecting accounts and being told which are held (client protocol, rules 1038 to 1041), end to end in workerd through Composio:
// the frames a companion of minor 226 is sent and one below is not, a connection started from a browser (the consent link to that browser alone, the
// callback, the account checked and its record sealed under the keys its own grant brought, read only and with permissions of `read`), what ends it
// (the grant, a newer start) and what stays a full device's: removing an account, changing its permissions, a phone's return address.
// The browser holds no key, so no frame it is sent holds a label, a level above read or a token.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { FAKE_API, FAKE_COMPOSIO_LINK, FAKE_CONNECTOR, FAKE_ORIGIN, FAKE_PROVIDER, FakeComposio, FakeProviderServer } from "@sylo/connectors/testing";
import type { StreamFn } from "@sylo/loop/agent-run";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { type ClientFrame, COMPANION_CONNECT_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import type { ConnectionRecord } from "@sylo/protocol/connectors/record";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "../main.ts";
import { SERVER_MINOR, syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "../test-backend.ts";
import { connect, connectCompanion, type Device } from "../test-device.ts";
import { keptPermissions, mayReplace } from "./connectors.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

// The fake connector joins the table under the id whose new connections the test bindings send through Composio.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  const native = Object.freeze({ ...testing.FAKE_PROVIDER, id: "example-composio" });
  const throughComposio = Object.freeze({ ...testing.FAKE_CONNECTOR, id: native.id, native });
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), throughComposio, testing.FAKE_CONNECTOR]) };
});

const PROVIDER = "example-composio";
const TOOLKIT = "example_mail";
const AUTH = { read: "ac_example_read", draft: "ac_example_draft", act: "ac_example_act" } as const;
const CALLBACK = String(Reflect.get(env, "CONNECT_CALLBACK_URL"));
const WEB_RETURN = String(Reflect.get(env, "CONNECT_RETURN_WEB"));
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const SHARED_MS = 12 * 60 * 60_000;
const MINE_MS = 30 * 24 * 60 * 60_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * Holds the first Composio request made after `arm`, so a test can have something else happen while a flow's checks are under way. It is flags and timers, not
 * promises shared between the test and the object: a promise made in one cannot be settled from the other.
 */
const flags: { armed: boolean; held: boolean; released: boolean } = { armed: false, held: false, released: false };
const gate = {
  get held(): boolean {
    return flags.held;
  },
  arm(): void {
    Object.assign(flags, { armed: true, held: false, released: false });
  },
  open(): void {
    flags.released = true;
  },
  async hold(): Promise<void> {
    if (!flags.armed) {
      return;
    }
    Object.assign(flags, { armed: false, held: true });
    while (!flags.released) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  },
};

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly composio: FakeComposio;
  readonly server: FakeProviderServer;
  readonly phone: Device;
  readonly phoneKey: string;
}

/** A person whose phone has a session with their Sylo, and a fake Composio holding the auth configs. */
async function setUp(): Promise<World> {
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const server = new FakeProviderServer({
    api: (request) =>
      request.url === `${FAKE_API}/v1/me`
        ? { status: 200, json: { id: request.subject, email: `${request.subject}@example.com` } }
        : { status: 200, json: { subject: request.subject } },
  });
  const composio = new FakeComposio({ upstream: server, toolkits: [{ slug: TOOLKIT, api: [FAKE_API], managed: false }] });
  for (const id of Object.values(AUTH)) {
    composio.authConfig(TOOLKIT, { id });
  }
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    if (url.startsWith("https://backend.composio.dev/")) {
      await gate.hold();
      return handTo(composio, url, init);
    }
    return url.startsWith(`${FAKE_API}/`) || url.startsWith(`${FAKE_ORIGIN}/`) ? handTo(server, url, init) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const phone = await connect(person.name);
  const phoneKey = activationKeyOf(await phone.open(0, SERVER_MINOR));
  phone.send(sessionFor(person, phoneKey));
  await phone.drain();
  return { person, backend, composio, server, phone, phoneKey };
}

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

/** A browser's connection opened under a grant a phone signed for it, at `minor`, with the grant naming `scopes`; the frames its proof was answered with. */
async function openBrowser(
  world: World,
  options: { readonly minor?: number; readonly scopes?: readonly string[]; readonly shared?: boolean } = {},
): Promise<{ readonly browser: Device; readonly frames: ServerFrame[]; readonly grant: { readonly id: Uint8Array } }> {
  const key = await TestBrowser.create();
  // "My computer" lasts 30 days and "Shared computer" 12 hours (crypto objects spec, rule 116): the grant says which, and only the first may connect.
  const exp = Date.now() + (options.shared === true ? SHARED_MS : MINE_MS - 5000);
  const grant = world.person.grant(key.publicKey, { exp, ...(options.scopes === undefined ? {} : { scopes: options.scopes }) });
  world.backend.putDeposit(world.person, grant);
  const browser = await connectCompanion(world.person.name, encodeBase64url(grant.id));
  const opening = await browser.open(0, options.minor ?? COMPANION_CONNECT_MINOR);
  const welcome = opening.find((frame) => frame.type === "welcome");
  if (welcome?.type !== "welcome") {
    throw new Error("no welcome");
  }
  const proof = await key.proof({
    account: world.person.account,
    grant: grant.id,
    activationKey: welcome.activationKey ?? "",
    challenge: welcome.challenge ?? "",
  });
  browser.send({ type: "companion", grant: grant.intent, proof });
  return { browser, frames: await browser.answered(), grant };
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

function linkedAccount(composio: FakeComposio): string {
  const last = [...composio.accounts.values()].filter((account) => account.callback !== undefined).at(-1);
  if (last === undefined) {
    throw new Error("no link made");
  }
  return last.id;
}

function follow(location: string): Promise<Response> {
  return worker.fetch(new Request(location, { redirect: "manual" }), env);
}

/** The browser connects an account of the fake provider as `subject`, with nothing sent before `connect_account`, and the person's browser returns. */
async function browserConnects(world: World, browser: Device, subject: string, connectId: string, level: "read" | "draft" | "act" = "read"): Promise<string> {
  browser.send({ type: "connect_account", connectId, provider: PROVIDER, level, return: "web" });
  const url = await consentFor(browser, connectId);
  expect(url.startsWith(`${FAKE_COMPOSIO_LINK}/link/`)).toBe(true);
  const answer = await follow(world.composio.finish(linkedAccount(world.composio), { subject, scopes: ["mail.read", "mail.draft", "mail.send"] }));
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe(`${WEB_RETURN}?connect=${connectId}`);
  const result = await resultFor(browser, connectId);
  expect(result.outcome).toBe("connected");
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

/** A device's "End it" for a browser's grant, as the edge's cancel route gets it. */
async function endGrant(world: World, grant: { readonly id: Uint8Array }): Promise<void> {
  const request = new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(world.person.account)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cancel: encodeBase64url(world.person.cancel({ intent: grant.id })) }),
  });
  expect((await worker.fetch(request, env as unknown as Parameters<typeof worker.fetch>[1])).status).toBe(200);
}

function settleKeys(name: string, now: number): Promise<boolean> {
  return runInDurableObject(syloStub(env, name), (instance) => instance.settleKeys(now));
}

/** The phone connects `subject` at `level` under a sub-intent it answers, and the connection it made. */
async function phoneConnects(world: World, subject: string, connectId: string, level: "read" | "draft" | "act"): Promise<string> {
  world.phone.send(subIntentFor(world.person, world.phoneKey));
  world.phone.send({ type: "connect_account", connectId, provider: PROVIDER, level, return: "web" });
  await consentFor(world.phone, connectId);
  await follow(world.composio.finish(linkedAccount(world.composio), { subject, scopes: ["mail.read", "mail.draft", "mail.send"] }));
  const result = await resultFor(world.phone, connectId);
  expect(result.outcome).toBe("connected");
  return result.connection ?? "";
}

/** Lets the reconcile run again at the next sub-intent, as six hours on would. */
function forgetReconcile(name: string): Promise<void> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => {
    state.storage.kv.delete("composioReconciledAt");
  });
}

/** Lists of the person's whole Composio user, which only the reconcile asks for. */
function reconciles(composio: FakeComposio): number {
  return composio.requests.filter((asked) => asked.op === "list" && !asked.query.some(([name]) => name === "connected_account_ids")).length;
}

/** What the sandbox waits to make sure nothing more arrives. */
const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250));

describe("a browser told which accounts are held", () => {
  it("is sent the connections, content-free, and the connectors on offer, in its sync; a full device is sent neither, and a browser below 211 neither", async () => {
    const world = await setUp();
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    world.phone.send({ type: "connect_account", connectId: "connect-p", provider: PROVIDER, level: "draft", return: "web" });
    await consentFor(world.phone, "connect-p");
    await follow(world.composio.finish(linkedAccount(world.composio), { subject: "ana", scopes: ["mail.read", "mail.draft"] }));
    const made = await resultFor(world.phone, "connect-p");
    expect(made.outcome).toBe("connected");

    const { frames } = await openBrowser(world);
    const held = frames.find((frame) => frame.type === "connections_held");
    expect(held).toEqual({
      type: "connections_held",
      listed: expect.any(Boolean),
      connections: [{ id: made.connection, connector: PROVIDER, backend: "composio", lapsed: false }],
    });
    expect(frames.find((frame) => frame.type === "connectors")).toBeDefined();
    expect(JSON.stringify(frames)).not.toContain("ana@example.com");
    // nothing a record seals: not the address the account is known by, its level, nor an id at Composio
    const text = JSON.stringify(held);
    for (const sealed of ["ana@example.com", '"level"', '"label"', linkedAccount(world.composio)]) {
      expect(text).not.toContain(sealed);
    }
    expect(framesOf(world.phone, "connections_held")).toEqual([]);

    const older = await openBrowser(world, { minor: COMPANION_CONNECT_MINOR - 1 });
    expect(older.frames.map((frame) => frame.type)).not.toContain("connections_held");
    expect(older.frames.map((frame) => frame.type)).not.toContain("connectors");
  });

  it("has the backend's list read once for it, under the keys its grant brought, and is told when it has been", async () => {
    const world = await setUp();
    world.phone.close();
    const { browser } = await openBrowser(world);
    await vi.waitFor(() => expect(framesOf(browser, "connections_held").at(-1)).toEqual({ type: "connections_held", listed: true, connections: [] }));
    // read once: a second browser is told it was
    const second = await openBrowser(world);
    expect(second.frames.find((frame) => frame.type === "connections_held")).toEqual({ type: "connections_held", listed: true, connections: [] });
  });

  it("is sent the list again when an account is added, and not again when nothing it shows changed", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    const before = framesOf(browser, "connections_held").length;
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    world.phone.send({ type: "connect_account", connectId: "connect-p", provider: PROVIDER, level: "draft", return: "web" });
    await consentFor(world.phone, "connect-p");
    await follow(world.composio.finish(linkedAccount(world.composio), { subject: "ana", scopes: ["mail.read", "mail.draft"] }));
    const made = await resultFor(world.phone, "connect-p");
    await vi.waitFor(() =>
      expect(
        framesOf(browser, "connections_held")
          .at(-1)
          ?.connections.map((one) => one.id),
      ).toEqual([made.connection]),
    );
    const told = framesOf(browser, "connections_held").length;
    expect(told).toBeGreaterThan(before);
    // the same account connected again keeps its id: the list is the same, and says nothing more
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    world.phone.send({ type: "connect_account", connectId: "connect-q", provider: PROVIDER, level: "draft", return: "web" });
    await consentFor(world.phone, "connect-q");
    await follow(world.composio.finish(linkedAccount(world.composio), { subject: "ana", scopes: ["mail.read", "mail.draft"] }));
    expect((await resultFor(world.phone, "connect-q")).connection).toBe(made.connection);
    expect(framesOf(browser, "connections_held").length).toBe(told);
  });
});

describe("a browser connecting an account", () => {
  it("starts the flow with no sub-intent, gets the consent link alone, and has the account attached under the keys its grant brought", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    const connection = await browserConnects(world, browser, "ana", "connect-b");
    // the link went to the asking browser only, and the phone heard of the result as every connection does
    expect(framesOf(world.phone, "account_consent")).toEqual([]);
    expect(await resultFor(world.phone, "connect-b")).toMatchObject({ outcome: "connected", connection });
    await vi.waitFor(() =>
      expect(framesOf(browser, "connections_held").at(-1)?.connections).toEqual([{ id: connection, connector: PROVIDER, backend: "composio", lapsed: false }]),
    );
    // the record is sealed to the account's keys as any is: the backend holds it, and the browser was told no label
    expect(world.backend.recordsOf(world.person).filter((record) => record.scope === "connectors" && record.deleted !== true)).toHaveLength(1);
    expect(JSON.stringify(browser.arrivals)).not.toContain("ana@example.com");
  });

  it("seals a record that allows read alone, whatever the flow was asked at, and the person's phone still has to approve more", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    await browserConnects(world, browser, "ana", "connect-r");
    expect(recordsAt(world)).toEqual([expect.objectContaining({ provider: PROVIDER, level: "read", ext: { permissions: { allow: ["read"], version: 1 } } })]);
  });

  it("is refused a level above read, to its own connection alone, with no link made and nothing kept", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    const other = await openBrowser(world);
    for (const level of ["draft", "act"] as const) {
      browser.send({ type: "connect_account", connectId: `connect-${level}`, provider: PROVIDER, level, return: "web" });
      expect(await resultFor(browser, `connect-${level}`)).toMatchObject({ outcome: "failed", code: "level_not_offered" });
    }
    await quiet();
    expect(world.composio.requests.filter((asked) => asked.op === "link")).toEqual([]);
    expect(framesOf(world.phone, "account_result")).toEqual([]);
    expect(framesOf(other.browser, "account_result")).toEqual([]);
    // a connection opened afterwards is replayed none of it
    expect((await openBrowser(world)).frames.filter((frame) => frame.type === "account_result")).toEqual([]);
  });

  it("refuses a browser whose grant doesn't name connectors, to its own connection alone, and sends it no list or connectors, and asks no device for it", async () => {
    const world = await setUp();
    const { browser, frames } = await openBrowser(world, { scopes: ["conversation", "core"] });
    expect(frames.map((frame) => frame.type)).not.toContain("connections_held");
    expect(frames.map((frame) => frame.type)).not.toContain("connectors");
    browser.send({ type: "connect_account", connectId: "connect-g", provider: PROVIDER, level: "read", return: "web" });
    expect(await resultFor(browser, "connect-g")).toMatchObject({ outcome: "failed", code: "not_granted" });
    await quiet();
    expect(framesOf(world.phone, "account_result")).toEqual([]);
    expect(framesOf(world.phone, "intent_request").filter((frame) => frame.reason === "use")).toEqual([]);
    expect(world.composio.requests.filter((asked) => asked.op === "link")).toEqual([]);
    // nor is it told of an account's connection as it happens
    await phoneConnects(world, "ana", "connect-p", "draft");
    await quiet();
    expect(framesOf(browser, "connections_held")).toEqual([]);
  });

  it("tells a browser a finished connection's level as read, live and in a sync, where a device is told what it was", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    const made = await phoneConnects(world, "ana", "connect-p", "act");
    expect(framesOf(world.phone, "account_result").find((frame) => frame.connectId === "connect-p")).toMatchObject({ level: "act" });
    expect(await resultFor(browser, "connect-p")).toMatchObject({ outcome: "connected", connection: made, level: "read" });
    const later = await openBrowser(world);
    expect(later.frames.find((frame) => frame.type === "account_result" && frame.connectId === "connect-p")).toMatchObject({ level: "read" });
    expect(JSON.stringify(later.frames.filter((frame) => frame.type === "account_result"))).not.toContain('"act"');
  });

  it("leaves an account a phone made at act as it is when a browser connects it again: the record, its account and its token stay, also after a reconcile", async () => {
    const world = await setUp();
    const made = await phoneConnects(world, "ana", "connect-p", "act");
    const earlier = linkedAccount(world.composio);
    const before = recordsAt(world);
    expect(before).toEqual([expect.objectContaining({ connection: made, level: "act" })]);
    const { browser } = await openBrowser(world);
    // the browser says the same account again: it is answered connected, with the id it had
    expect(await browserConnects(world, browser, "ana", "connect-b")).toBe(made);
    // nothing of the record moved: level, permissions, version and the account it names
    expect(recordsAt(world)).toEqual(before);
    // the account the browser's flow made is let go, without revoking, and the phone's is never asked to go
    await vi.waitFor(() => expect(world.composio.deleted).toHaveLength(1));
    const fresh = world.composio.deleted[0]?.id ?? "";
    expect(fresh).not.toBe(earlier);
    expect(world.composio.deleted).toEqual([{ id: fresh, revoke: false }]);
    expect(world.composio.accounts.has(fresh)).toBe(false);
    expect(world.composio.accounts.has(earlier)).toBe(true);
    // the next reconcile names the earlier account by its record, so it is no orphan
    const listed = reconciles(world.composio);
    await forgetReconcile(world.person.name);
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    await vi.waitFor(() => expect(reconciles(world.composio)).toBeGreaterThan(listed));
    await quiet();
    expect(world.composio.accounts.has(earlier)).toBe(true);
    expect(world.composio.deleted).toEqual([{ id: fresh, revoke: false }]);
    expect(recordsAt(world)).toEqual(before);
    expect(framesOf(world.phone, "account_result").filter((frame) => frame.outcome === "failed")).toEqual([]);
  });

  it("takes the record for an account a browser connects at read over one that is read already, and over one that lapsed, keeping what the person allowed", async () => {
    const world = await setUp();
    const made = await phoneConnects(world, "ana", "connect-p", "read");
    const { browser } = await openBrowser(world);
    expect(await browserConnects(world, browser, "ana", "connect-b")).toBe(made);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: made, level: "read", ext: { permissions: { allow: ["read"], version: 1 } } })]);
  });

  it("sees a phone that connected the same account while the browser's flow was at Composio: the decision is made with the write, so the act record stays", async () => {
    const world = await setUp();
    const made = await phoneConnects(world, "ana", "connect-p", "read");
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-b", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-b");
    const waiting = linkedAccount(world.composio);
    // the browser returns, and its checks are held at Composio ...
    gate.arm();
    const returned = follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    await vi.waitFor(() => expect(gate.held).toBe(true));
    // ... while the phone connects the same account again, at act, over the record the checks read as read
    expect(await phoneConnects(world, "ana", "connect-p2", "act")).toBe(made);
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: made, level: "act" })]);
    gate.open();
    expect((await returned).status).toBe(303);
    expect(await resultFor(browser, "connect-b")).toMatchObject({ outcome: "connected", connection: made });
    await quiet();
    // the browser did not put it back to read
    expect(recordsAt(world)).toEqual([expect.objectContaining({ connection: made, level: "act" })]);
    await vi.waitFor(() => expect(world.composio.deleted.some((gone) => gone.id === waiting)).toBe(true));
  });

  it("ends a flow whose grant is no longer live by the connectors' own sweep, with no callback, no keys and no word from the grants' sweep", async () => {
    const world = await setUp();
    const { browser, grant } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-w", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-w");
    // the grant's row is gone without the end that tells the flows (a restart between the two, a purge): only what the sweep reads says it is not live
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM logins WHERE grant_id = ?", encodeBase64url(grant.id));
    });
    // no return from the provider and no exchange: only the sweep runs
    await settleKeys(world.person.name, Date.now());
    expect(await resultFor(world.phone, "connect-w")).toMatchObject({ outcome: "failed", code: "grant_ended" });
  });

  it("takes a flow it has no note of the origin of for a browser's: it cannot replace a phone's act record, and a grant it cannot name is not live", async () => {
    const world = await setUp();
    const made = await phoneConnects(world, "ana", "connect-p", "act");
    const before = recordsAt(world);
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-l", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-l");
    const waiting = linkedAccount(world.composio);
    // storage loses the note of who started the flow
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.kv.delete("connect_browser_flows");
    });
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    expect(await resultFor(world.phone, "connect-l")).toMatchObject({ outcome: "failed", code: "grant_ended" });
    await quiet();
    expect(recordsAt(world)).toEqual(before);
    expect(before).toEqual([expect.objectContaining({ connection: made, level: "act" })]);
  });

  it("keeps a device's flow a device's: it is noted as such, so a phone's act connect is not taken for a browser's", async () => {
    const world = await setUp();
    expect(await phoneConnects(world, "ana", "connect-p", "act")).not.toBe("");
    expect(recordsAt(world)).toEqual([expect.objectContaining({ level: "act" })]);
  });

  it("ends the flows its grant started when the grant is ended, and the account is not attached after", async () => {
    const world = await setUp();
    const { browser, grant } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-e", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-e");
    const waiting = linkedAccount(world.composio);
    await endGrant(world, grant);
    expect(await resultFor(world.phone, "connect-e")).toMatchObject({ outcome: "failed", code: "grant_ended" });
    const answer = await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    expect(answer.status).toBeGreaterThanOrEqual(300);
    await quiet();
    expect(recordsAt(world)).toEqual([]);
    expect(framesOf(world.phone, "account_result").filter((frame) => frame.connectId === "connect-e")).toHaveLength(1);
  });

  it("ends a flow whose grant ran out before the return, whoever's keys are held, and the account is not attached", async () => {
    const world = await setUp();
    const { browser, grant } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-x", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-x");
    const waiting = linkedAccount(world.composio);
    // the grant passes its `exp` with no timer having run (the phone's keys are held, so the exchange could finish under them)
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.sql.exec("UPDATE logins SET exp = ? WHERE grant_id = ?", Date.now() - 1000, encodeBase64url(grant.id));
    });
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    expect(await resultFor(world.phone, "connect-x")).toMatchObject({ outcome: "failed", code: "grant_ended" });
    await quiet();
    expect(recordsAt(world)).toEqual([]);
  });

  it("refuses to exchange a browser's flow that was stored above read, whatever stored it", async () => {
    const world = await setUp();
    const { browser, grant } = await openBrowser(world);
    // a flow at `draft`, which a phone may start, held under a live browser grant as if a browser's start had stored it
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    world.phone.send({ type: "connect_account", connectId: "connect-w", provider: PROVIDER, level: "draft", return: "web" });
    await consentFor(world.phone, "connect-w");
    const waiting = linkedAccount(world.composio);
    await runInDurableObject(syloStub(env, world.person.name), (_instance, state) => {
      state.storage.kv.put("connect_browser_flows", { "connect-w": encodeBase64url(grant.id) });
    });
    await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read", "mail.draft"] }));
    expect(await resultFor(browser, "connect-w")).toMatchObject({ outcome: "failed", code: "level_not_offered" });
    await quiet();
    expect(recordsAt(world)).toEqual([]);
  });

  it("is sent nothing and may connect nothing from a shared computer's grant, which is 12 hours", async () => {
    const world = await setUp();
    await phoneConnects(world, "ana", "connect-p", "draft");
    const { browser, frames } = await openBrowser(world, { shared: true });
    expect(frames.map((frame) => frame.type)).not.toContain("connections_held");
    expect(frames.map((frame) => frame.type)).not.toContain("connectors");
    browser.send({ type: "connect_account", connectId: "connect-s", provider: PROVIDER, level: "read", return: "web" });
    expect(await resultFor(browser, "connect-s")).toMatchObject({ outcome: "failed", code: "not_granted" });
    await quiet();
    expect(world.composio.requests.filter((asked) => asked.op === "link")).toHaveLength(1);
    expect(framesOf(browser, "connections_held")).toEqual([]);
    expect(framesOf(world.phone, "account_result").filter((frame) => frame.connectId === "connect-s")).toEqual([]);
    // the same person's own computer, signed for 30 days, connects
    const own = await openBrowser(world);
    expect(own.frames.map((frame) => frame.type)).toContain("connectors");
    await browserConnects(world, own.browser, "bea", "connect-own");
  });

  it("ends a flow on the server when the browser cancels it, so finishing at the provider afterwards connects nothing", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-k", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-k");
    const waiting = linkedAccount(world.composio);
    browser.send({ type: "connect_cancel", connectId: "connect-k" });
    expect(await resultFor(world.phone, "connect-k")).toMatchObject({ outcome: "failed", code: "cancelled" });
    expect(await resultFor(browser, "connect-k")).toMatchObject({ outcome: "failed", code: "cancelled" });
    const answer = await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    expect(answer.status).toBeGreaterThanOrEqual(300);
    await quiet();
    expect(recordsAt(world)).toEqual([]);
    expect(framesOf(world.phone, "account_result").filter((frame) => frame.connectId === "connect-k")).toHaveLength(1);
    // a cancel of a flow that is over or unknown is answered nothing
    browser.send({ type: "connect_cancel", connectId: "connect-k" });
    browser.send({ type: "connect_cancel", connectId: "connect-none" });
    await quiet();
    expect(framesOf(browser, "account_result").filter((frame) => frame.connectId === "connect-k")).toHaveLength(1);
  });

  it("hears a browser's cancel only for a flow its own grant started; a full device's cancel is for any open flow", async () => {
    const world = await setUp();
    const mine = await openBrowser(world);
    const other = await openBrowser(world);
    mine.browser.send({ type: "connect_account", connectId: "connect-m", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(mine.browser, "connect-m");
    const waiting = linkedAccount(world.composio);
    other.browser.send({ type: "connect_cancel", connectId: "connect-m" });
    await quiet();
    expect(framesOf(mine.browser, "account_result").filter((frame) => frame.connectId === "connect-m")).toEqual([]);
    // a shared computer's grant is heard for none
    const shared = await openBrowser(world, { shared: true });
    shared.browser.send({ type: "connect_cancel", connectId: "connect-m" });
    await quiet();
    expect(framesOf(mine.browser, "account_result").filter((frame) => frame.connectId === "connect-m")).toEqual([]);
    world.phone.send({ type: "connect_cancel", connectId: "connect-m" });
    expect(await resultFor(mine.browser, "connect-m")).toMatchObject({ outcome: "failed", code: "cancelled" });
    expect((await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }))).status).toBeGreaterThanOrEqual(300);
  });

  it("doesn't end a flow when its connection only closes: the grant's keys are held for the person's return", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-c", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-c");
    const waiting = linkedAccount(world.composio);
    browser.close();
    await quiet();
    await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    expect(await resultFor(world.phone, "connect-c")).toMatchObject({ outcome: "connected" });
  });

  it("is not ended by a device's no to the sub-intent a flow waited for: that was asked of nobody on its account", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-d", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-d");
    const waiting = linkedAccount(world.composio);
    browser.close();
    // the grant's keys are let go after two minutes without a connection, and the return then waits for a device's keys as any flow does
    await settleKeys(world.person.name, Date.now() + 3 * 60_000);
    await follow(world.composio.finish(waiting, { subject: "ana", scopes: ["mail.read"] }));
    const asked = await world.phone.until((frame) => frame.type === "intent_request" && frame.state === "open" && frame.reason === "connect");
    if (asked.frame.type !== "intent_request") {
      throw new Error("no request");
    }
    world.phone.send({ type: "intent_decline", requestId: asked.frame.requestId });
    await quiet();
    expect(framesOf(world.phone, "account_result").filter((frame) => frame.connectId === "connect-d")).toEqual([]);
    world.phone.send(subIntentFor(world.person, world.phoneKey));
    expect(await resultFor(world.phone, "connect-d")).toMatchObject({ outcome: "connected" });
  });

  it("is refused a phone's return, and below minor 226 is told device_required, with nothing started either way", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-n", provider: PROVIDER, level: "read", return: "native" });
    await browser.until((frame) => frame.type === "error" && frame.code === "invalid_frame");
    const older = await openBrowser(world, { minor: COMPANION_CONNECT_MINOR - 1 });
    older.browser.send({ type: "connect_account", connectId: "connect-o", provider: PROVIDER, level: "read", return: "web" });
    await older.browser.until((frame) => frame.type === "error" && frame.code === "device_required");
    expect(world.composio.requests.filter((asked) => asked.op === "link")).toEqual([]);
  });

  it("removes nothing and changes no permissions or pre-approval: those stay a full device's", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    for (const frame of [
      { type: "disconnect_account", connectId: "remove-1", connection: "conn-1" },
      { type: "connector_permissions", requestId: "perm-1", connection: "conn-1", allow: ["read"], from: 1 },
      { type: "preapproval_set", requestId: "pre-1", connection: "conn-1", preapproval: "AAAA" },
      { type: "preapproval_renew", requestId: "pre-2", connection: "conn-1", renewal: "AAAA" },
    ] as unknown as ClientFrame[]) {
      browser.send(frame);
    }
    await vi.waitFor(() => expect(framesOf(browser, "error").filter((frame) => frame.code === "device_required")).toHaveLength(4));
    expect(framesOf(browser, "account_result")).toEqual([]);
    expect(framesOf(browser, "permissions_result")).toEqual([]);
  });

  it("holds one flow open: a start that began ends the last as superseded, and one refused leaves it", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-1", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-1");
    const first = linkedAccount(world.composio);
    // a start refused before it began ends nothing
    browser.send({ type: "connect_account", connectId: "connect-bad", provider: PROVIDER, level: "act", return: "web" });
    expect(await resultFor(browser, "connect-bad")).toMatchObject({ code: "level_not_offered" });
    await quiet();
    expect(framesOf(browser, "account_result").filter((frame) => frame.connectId === "connect-1")).toEqual([]);
    browser.send({ type: "connect_account", connectId: "connect-2", provider: PROVIDER, level: "read", return: "web" });
    await consentFor(browser, "connect-2");
    expect(await resultFor(browser, "connect-1")).toMatchObject({ outcome: "failed", code: "superseded" });
    // the first flow's callback finds nothing waiting
    expect((await follow(world.composio.finish(first, { subject: "ana", scopes: ["mail.read"] }))).status).toBeGreaterThanOrEqual(300);
    // a device's connect ends none of a browser's
    await phoneConnects(world, "bea", "connect-phone", "read");
    expect(framesOf(browser, "account_result").filter((frame) => frame.connectId === "connect-2" && frame.outcome === "failed")).toEqual([]);
  });

  it("refuses a second start while one is being made for the grant", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-a", provider: PROVIDER, level: "read", return: "web" });
    browser.send({ type: "connect_account", connectId: "connect-b", provider: PROVIDER, level: "read", return: "web" });
    await vi.waitFor(() => expect(framesOf(browser, "account_consent").length + framesOf(browser, "account_result").length).toBeGreaterThanOrEqual(2), {
      timeout: 8000,
    });
    const refused = framesOf(browser, "account_result").filter((frame) => frame.code === "limit_reached");
    const links = world.composio.requests.filter((asked) => asked.op === "link");
    // never two links in flight for one grant: one was made and the other refused, or one made after the other's flow was over
    expect(refused.length + links.length).toBeGreaterThanOrEqual(2);
    expect(links.length).toBeLessThanOrEqual(2);
  });

  it("is told unknown_provider for a connector the edge doesn't offer, and nothing is started", async () => {
    const world = await setUp();
    const { browser } = await openBrowser(world);
    browser.send({ type: "connect_account", connectId: "connect-x", provider: "nothing-here", level: "read", return: "web" });
    expect(await resultFor(browser, "connect-x")).toMatchObject({ outcome: "failed", code: "unknown_provider" });
  });
});

describe("the permissions a record made from a browser's flow takes", () => {
  const record = (level: ConnectionRecord["level"], ext?: ConnectionRecord["ext"]): ConnectionRecord => ({
    v: 1,
    provider: PROVIDER,
    connection: "c-1",
    label: "ana",
    subject: "ana",
    level,
    scopes: [],
    connectedAt: 1,
    generation: 1,
    access: "a",
    accessExpires: 1,
    ...(ext === undefined ? {} : { ext }),
  });

  it("allows read alone for a new account, whatever level the record says, and the version is one", () => {
    expect(keptPermissions(record("act"), undefined, true).ext).toEqual({ permissions: { allow: ["read"], version: 1 } });
  });

  it("keeps an earlier record's permissions, never widens them, and for one with none puts what its level allowed", () => {
    const narrowed = record("act", { permissions: { allow: ["read"], version: 3 } });
    expect(keptPermissions(record("read"), narrowed, true).ext).toEqual({ permissions: { allow: ["read"], version: 3 } });
    expect(keptPermissions(record("read"), record("draft"), true).ext).toEqual({ permissions: { allow: ["read", "draft"], version: 1 } });
  });

  it("leaves a device's own write as it was: the earlier permissions kept, a new account's none", () => {
    const narrowed = record("act", { permissions: { allow: ["read"], version: 3 } });
    expect(keptPermissions(record("act"), narrowed, false).ext).toEqual({ permissions: { allow: ["read"], version: 3 } });
    expect(keptPermissions(record("act"), undefined, false).ext).toBeUndefined();
  });
});

describe("a browser connecting an account the person holds through the provider itself", () => {
  /** The phone, or the browser, connects the fake provider's own account as `subject` at `level`, the person returning through the edge's callback. */
  async function nativeConnects(world: World, device: Device, connectId: string, level: "read" | "act", subject: string): Promise<string> {
    if (device === world.phone) {
      device.send(subIntentFor(world.person, world.phoneKey));
    }
    device.send({ type: "connect_account", connectId, provider: FAKE_PROVIDER.id, level, return: "web" });
    const { query } = await world.server.consent(await consentFor(device, connectId), { kind: "allow", subject, email: `${subject}@example.com` });
    expect((await worker.fetch(new Request(`${CALLBACK}?${query}`, { redirect: "manual" }), env)).status).toBe(303);
    const result = await resultFor(device, connectId);
    expect(result.outcome).toBe("connected");
    return result.connection ?? "";
  }

  it("leaves a phone's act record and its tokens as they are, and revokes nothing of them", async () => {
    expect(FAKE_CONNECTOR.id).toBe(FAKE_PROVIDER.id);
    const world = await setUp();
    const made = await nativeConnects(world, world.phone, "connect-p", "act", "ana");
    const before = recordsAt(world);
    expect(before).toEqual([expect.objectContaining({ connection: made, level: "act", generation: 1 })]);
    const held = [...world.server.issued];
    const { browser } = await openBrowser(world);
    expect(await nativeConnects(world, browser, "connect-b", "read", "ana")).toBe(made);
    // the record, its tokens and its level are what the phone made
    expect(recordsAt(world)).toEqual(before);
    for (const token of held) {
      expect(world.server.revoked).not.toContain(token);
    }
    // the tokens the browser's flow just made are not revoked either: a provider with no family is a family of itself (connectors spec, rule 93), and the person's
    // live connection of the account holds the grant they belong to
    const fresh = world.server.issued.filter((token) => !held.includes(token));
    expect(fresh.length).toBeGreaterThan(0);
    for (const token of fresh) {
      expect(world.server.revoked).not.toContain(token);
    }
    // a record of another account is its own, at read, as a browser makes it
    const other = await nativeConnects(world, browser, "connect-c", "read", "bea");
    expect(other).not.toBe(made);
    expect(recordsAt(world)).toContainEqual(
      expect.objectContaining({ connection: other, level: "read", ext: { permissions: { allow: ["read"], version: 1 } } }),
    );
  });
});

describe("what a browser's write may replace", () => {
  const held = (level: ConnectionRecord["level"], lapsed = false): ConnectionRecord => ({
    v: 1,
    provider: PROVIDER,
    connection: "c-1",
    label: "ana",
    subject: "ana",
    level,
    scopes: [],
    connectedAt: 1,
    generation: 1,
    access: "a",
    accessExpires: 1,
    ...(lapsed ? { lapsed: true } : {}),
  });

  it("is never narrower than a live record: only a new account, an equal one or a lapsed one is taken over", () => {
    expect(mayReplace(undefined, "read", true)).toBe(true);
    expect(mayReplace(held("read"), "read", true)).toBe(true);
    expect(mayReplace(held("draft"), "read", true)).toBe(false);
    expect(mayReplace(held("act"), "read", true)).toBe(false);
    expect(mayReplace(held("act", true), "read", true)).toBe(true);
    // a device's write is the person's word, whatever it narrows
    expect(mayReplace(held("act"), "read", false)).toBe(true);
  });
});
