// A browser under a grant, end to end in workerd: a grant a device signed for the browser's session key, its deposit at the backend, and the
// real key-release Worker beside the edge. The browser proves its key on its connection, your Sylo redeems the grant for its activation and
// logs the release, and the browser reads and chats with no device's session. Then what ends a grant (a device's cancel, its expiry, its
// signer removed) and closes the browser's connections, with a reconnect refused after; what only a full device sends, refused; grants of
// another account or another browser, refused; the keys dropped two minutes after the browser's last connection; and the device list.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { DevDevice } from "@sylo/crypto";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { APPS_MINOR, DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { cutAttachment } from "@sylo/protocol/client/attachments";
import { CALL_MINOR, DEFAULT_CALL_SETTINGS } from "@sylo/protocol/client/call";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import {
  type ClientFrame,
  COMPANION_MINOR,
  COMPANION_VIEW_MINOR,
  PICTURES_MINOR,
  ROUTINE_SET_MINOR,
  type ServerFrame,
  SIGNIN_CODE_MINOR,
  SOURCES_MINOR,
  STICKERS_MINOR,
} from "@sylo/protocol/client/frames";
import { PREFS_CHROMES_MINOR } from "@sylo/protocol/client/prefs";
import { REMOTE_FILES_MINOR } from "@sylo/protocol/client/remote-files";
import { REMOTE_MODELS_MINOR } from "@sylo/protocol/client/remote-models";
import { REMOTE_SETUP_MINOR } from "@sylo/protocol/client/remote-setup";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { VAULT_SHEET_MINOR } from "@sylo/protocol/client/vault-requests";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHOICE_HOLD_MS } from "./choice-cards.ts";
import { GRANT_KEEP_MS } from "./companions.ts";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import worker from "./main.ts";
import { CODE_OPS, CODE_SESSION_ATTACH_OP, FakeCodeHost, type FakeSession } from "./remote-fake-host.ts";
import { SERVER_MINOR, SERVER_VERSION, syloStub } from "./sylo.ts";
import { IDLE_TAIL_MS } from "./sylo-timing.ts";
import { type SignedRoutine, TEST_BACKEND_URL, TestBackend, TestBrowser, TestPerson } from "./test-backend.ts";
import { connect, connectCompanion, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

// biome-ignore lint/security/noSecrets: a coding run's id, 16 hex digits.
const CODE_RUN = "r0123456789abcdef";

/** The key-release Worker behind the edge's binding, beside the edge in the tests' Worker (vitest.main.ts). */
const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

function use(scripted: ScriptedModel): ScriptedModel {
  model.streamFn = scripted.streamFn;
  return scripted;
}

/** Sends the Workers' requests for the backend's address to `backend`; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

interface World {
  readonly person: TestPerson;
  readonly backend: TestBackend;
  readonly browser: TestBrowser;
  readonly grant: SignedRoutine;
}

/** A person and their backend, a browser, and the grant a device signed for that browser with its deposit at the backend. */
async function world(options: Parameters<TestPerson["grant"]>[1] = {}, person = new TestPerson()): Promise<World> {
  const backend = new TestBackend(person);
  serve(backend);
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const browser = await TestBrowser.create();
  const grant = person.grant(browser.publicKey, options);
  backend.putDeposit(person, grant);
  return { person, backend, browser, grant };
}

function welcomeOf(frames: readonly ServerFrame[]): Extract<ServerFrame, { type: "welcome" }> {
  const welcome = frames.find((frame) => frame.type === "welcome");
  if (welcome?.type !== "welcome") {
    throw new Error("no welcome");
  }
  return welcome;
}

/**
 * A browser's connection: its hello, then its grant and the proof its session key signs over the welcome's challenge. `as` changes what the
 * edge passes or the browser proves with; the frames are those the companion frame was answered with.
 */
async function openCompanion(
  w: World,
  as: {
    readonly grant?: SignedRoutine;
    readonly passed?: Uint8Array;
    readonly browser?: TestBrowser;
    readonly challenge?: string;
    readonly minor?: number;
    /** The browser and system the edge named in the connection's headers. */
    readonly agent?: string;
    /** The capabilities its `hello` says (`caps.ts`). */
    readonly caps?: readonly string[];
  } = {},
): Promise<{ readonly device: Device; readonly welcome: Extract<ServerFrame, { type: "welcome" }>; readonly frames: ServerFrame[] }> {
  const grant = as.grant ?? w.grant;
  const device = await connectCompanion(w.person.name, encodeBase64url(as.passed ?? grant.id), as.agent);
  if (as.caps !== undefined) {
    device.send({ type: "hello", minor: as.minor ?? COMPANION_MINOR, afterSeq: 0, client: "test/1.0", caps: [...as.caps] } as never);
  }
  const welcome = welcomeOf(as.caps === undefined ? await device.open(0, as.minor ?? COMPANION_MINOR) : await device.drain());
  const proof = await (as.browser ?? w.browser).proof({
    account: w.person.account,
    grant: grant.id,
    activationKey: welcome.activationKey ?? "",
    challenge: as.challenge ?? welcome.challenge ?? "",
  });
  device.send({ type: "companion", grant: grant.intent, proof });
  return { device, welcome, frames: await device.answered() };
}

/** What the key-release Worker was asked to redeem for `person`'s account. */
async function redemptions(person: TestPerson): Promise<{ readonly body: string }[]> {
  const sent = (await (await keyRelease.fetch("https://keyrelease.internal/test/sent")).json()) as { readonly target: string; readonly body: string }[];
  return sent.filter((kept) => kept.target === `/v1/redeem/${encodeBase64url(person.account)}`);
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const key = welcomeOf(frames).activationKey;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionFor(person: TestPerson, activationKey: string, device?: DevDevice) {
  const { id: _, ...frame } = person.session(activationKey, device === undefined ? {} : { device });
  return frame;
}

function replies(device: Device): string[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
}

function heldScopes(name: string): Promise<readonly { readonly scope: string; readonly epoch: number }[]> {
  return runInDurableObject(syloStub(env, name), (instance) => instance.heldScopes());
}

function settleKeys(name: string, now: number): Promise<boolean> {
  return runInDurableObject(syloStub(env, name), (instance) => instance.settleKeys(now));
}

/** The edge's cancel route (backend API spec, rule 91), as a device's "End it" or a removal reaches both objects. */
async function edgeCancel(person: TestPerson, body: { readonly cancel?: Uint8Array; readonly head?: Uint8Array }): Promise<Response> {
  const sent = {
    ...(body.cancel === undefined ? {} : { cancel: encodeBase64url(body.cancel) }),
    ...(body.head === undefined ? {} : { head: encodeBase64url(body.head) }),
  };
  const request = new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(person.account)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(sent),
  });
  return worker.fetch(request, env as unknown as Parameters<typeof worker.fetch>[1]);
}

/** What `devices` frames a connection got, newest last. */
function devicesOf(device: Device): Extract<ServerFrame, { type: "devices" }>[] {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "devices" ? [frame] : []));
}

describe("a browser under a grant", () => {
  it("proves its key, and reads and chats under the grant's keys with no device's session, its release logged before it is used", async () => {
    use(scriptedModel([{ text: ["Noted, before the browser."] }, { text: ["Hello from your Sylo."] }]));
    const w = await world();
    // A phone's session first: a message and its reply, then the phone goes and its keys go after the idle tail.
    const phone = await connect(w.person.name);
    const opening = await phone.open(0, COMPANION_MINOR);
    phone.send(sessionFor(w.person, activationKeyOf(opening)));
    phone.send({ type: "send", clientMessageId: "phone-1", text: "Remember the blue door" });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Noted, before the browser."]), { timeout: 8000 });
    phone.close();
    expect(await settleKeys(w.person.name, Date.now() + IDLE_TAIL_MS + 1000)).toBe(false);
    expect(await heldScopes(w.person.name)).toEqual([]);

    const { device: browser, welcome, frames } = await openCompanion(w);
    // The welcome carried this activation's key and a challenge for this connection alone, nothing of the transcript, and no sync until the
    // proof; then a welcome with the transcript's position, as a client's connection gets one.
    expect(welcome).toEqual({
      type: "welcome",
      minor: COMPANION_MINOR,
      activationKey: expect.any(String),
      serverMinor: SERVER_MINOR,
      challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
    });
    expect(frames[0]).toEqual({ type: "welcome", minor: COMPANION_MINOR, latestSeq: 2, activationKey: welcome.activationKey, serverMinor: SERVER_MINOR });
    // The sync of a client of its minor, read with the grant's keys: the conversation so far, and no device list or sub-intent's request.
    expect(frames.flatMap((frame) => (frame.type === "message" ? [`${frame.seq} ${frame.from}`] : []))).toEqual(["1 person", "2 sylo"]);
    expect(frames).toContainEqual(expect.objectContaining({ type: "presence", state: "idle" }));
    expect(frames.map((frame) => frame.type)).not.toContain("devices");
    expect(frames.map((frame) => frame.type)).not.toContain("intent_request");
    expect((await heldScopes(w.person.name)).map((held) => held.scope).sort()).toEqual(["connectors", "conversation", "core"]);

    browser.send({ type: "send", clientMessageId: "web-1", text: "Hello from the browser" });
    await vi.waitFor(() => expect(replies(browser)).toEqual(["Noted, before the browser.", "Hello from your Sylo."]), { timeout: 8000 });
    // The Worker released the grant to this activation alone, and the release is in the Unlock Log.
    const redeemed = await redemptions(w.person);
    expect(redeemed.map((kept) => Object.keys(JSON.parse(kept.body) as object).sort())).toEqual([["activation", "intent", "proof"]]);
    expect(w.backend.releasesLogged(w.person)).toHaveLength(1);
    // What the browser wrote reached the backend sealed, under the grant.
    await vi.waitFor(() => expect(w.backend.recordsOf(w.person).filter((record) => record.kind === "message")).toHaveLength(4), { timeout: 8000 });
  });

  it('says which browser and system a message came from, as the edge named them for the connection: the model reads "Sylo web app in Chrome on macOS", never a desktop app (rule 824)', async () => {
    const scripted = use(scriptedModel([{ text: ["One."] }, { text: ["Two."] }]));
    const w = await world();
    const stamped = async (agent: string | undefined, id: string): Promise<string> => {
      const { device } = await openCompanion(w, agent === undefined ? {} : { agent });
      const before = scripted.calls.length;
      device.send({ type: "send", clientMessageId: id, text: "where am I" });
      await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(before), { timeout: 8000 });
      const persons = (scripted.calls[before]?.messages ?? []).filter((message) => message.role === "user");
      device.close();
      return textOf(persons.at(-1)).split("\n")[0] ?? "";
    };
    expect(await stamped("Chrome|macOS", "web-1")).toBe("[from: Sylo web app in Chrome on macOS] where am I");
    expect(await stamped(undefined, "web-2")).toBe("[from: Sylo web app in a browser] where am I");
  });

  it("keeps the measures a browser's hello says only once it proved itself, as a device's hello does (rule 990)", async () => {
    use(scriptedModel([{ text: ["Hello from your Sylo."] }]));
    const w = await world();
    const kvOf = <T>(read: (kv: DurableObjectStorage["kv"]) => T): Promise<T> =>
      runInDurableObject(syloStub(env, w.person.name), (_instance, state) => read(state.storage.kv));
    const device = await connectCompanion(w.person.name, encodeBase64url(w.grant.id));
    device.send({ type: "hello", minor: COMPANION_MINOR, afterSeq: 0, client: "test/1.0", locale: "en-US" });
    const welcome = welcomeOf(await device.drain());
    // not before the proof: the hello of a browser that has proved nothing changes nothing of the person's
    expect(await kvOf((kv) => kv.get("locale.units"))).toBeUndefined();
    const proof = await w.browser.proof({
      account: w.person.account,
      grant: w.grant.id,
      activationKey: welcome.activationKey ?? "",
      challenge: welcome.challenge ?? "",
    });
    device.send({ type: "companion", grant: w.grant.intent, proof });
    await device.answered();
    expect(await kvOf((kv) => kv.get("locale.units"))).toBe("imperial");
  });

  it("takes a hello carrying a grant as one without: a browser still proves itself over the challenge, and a phone opens as before (rule 980)", async () => {
    use(scriptedModel([]));
    const w = await world();
    const phone = await connect(w.person.name);
    phone.send({ type: "hello", minor: COMPANION_MINOR, afterSeq: 0, client: "test/1.0", grant: w.grant.intent });
    expect(welcomeOf(await phone.drain())).toMatchObject({ minor: COMPANION_MINOR, activationKey: expect.any(String) });

    const browser = await connectCompanion(w.person.name, encodeBase64url(w.grant.id));
    browser.send({ type: "hello", minor: COMPANION_MINOR, afterSeq: 0, client: "test/1.0", grant: w.grant.intent });
    const welcome = welcomeOf(await browser.drain());
    // The grant in the hello opens nothing: the challenge comes as for any browser, and the connection waits for its proof.
    expect(welcome.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(welcome.latestSeq).toBeUndefined();
    expect(await redemptions(w.person)).toEqual([]);
    const proof = await w.browser.proof({
      account: w.person.account,
      grant: w.grant.id,
      activationKey: welcome.activationKey ?? "",
      challenge: welcome.challenge ?? "",
    });
    browser.send({ type: "companion", grant: w.grant.intent, proof });
    const frames = await browser.answered();
    expect(frames[0]).toMatchObject({ type: "welcome", latestSeq: 0, activationKey: welcome.activationKey });
    // Redeemed at the key-release Worker as before, with no channel's hash.
    const redeemed = await redemptions(w.person);
    expect(redeemed.map((kept) => Object.keys(JSON.parse(kept.body) as object).sort())).toEqual([["activation", "intent", "proof"]]);
  });

  it("gets a companion's sync when its grant brings the keys a phone's connection waited for at the same seq and minor, and the phone a client's", async () => {
    use(scriptedModel([]));
    const w = await world();
    // A phone opened while your Sylo was sealed: its sync waits for keys, from the same seq and at the same minor as the browser's.
    const phone = await connect(w.person.name);
    await phone.open(0, COMPANION_MINOR);
    const { frames } = await openCompanion(w);
    const toPhone = await phone.drain();
    // Each built for its own role: the device list goes to the person's devices, never to a browser (rule 256).
    expect(frames.map((frame) => frame.type)).not.toContain("devices");
    expect(frames).toContainEqual(expect.objectContaining({ type: "presence" }));
    expect(toPhone.map((frame) => frame.type)).toContain("devices");
  });

  it("waits for a session, as on a sealed Sylo, when its grant opens no conversation and the session ran out while your Sylo was still awake, and gets its sync when one comes", async () => {
    use(scriptedModel([{ text: ["Morning to you too."] }]));
    const w = await world({ scopes: ["connectors"] });
    const phone = await connect(w.person.name);
    const activationKey = activationKeyOf(await phone.open(0, COMPANION_MINOR));
    // A session that ends a few seconds from now; the object counts as ready until the awake timer next looks at the keys.
    const ends = Date.now() + 4000;
    const { id: _, ...short } = w.person.session(activationKey, { exp: ends });
    phone.send(short);
    await phone.drain();
    phone.send({ type: "send", clientMessageId: "c-morning", text: "Morning" });
    await vi.waitFor(() => expect(replies(phone)).toContain("Morning to you too."), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, ends - Date.now()) + 200));
    const { device, frames } = await openCompanion(w);
    expect(frames.map((frame) => frame.type)).toContain("presence");
    expect(replies(device)).toEqual([]);
    // A device's session brings the keys, and the browser's sync reads the conversation under them.
    phone.send(sessionFor(w.person, activationKey));
    await vi.waitFor(() => expect(replies(device)).toContain("Morning to you too."), { timeout: 8000 });
    // its own waits are a session that runs out after 4 s and two of up to 8 s: the default 5 s failed it on a loaded runner
  }, 30_000);

  it("answers a browser's heads_get from its first welcome, before any proof, with the account's pinned chain (rule 967)", async () => {
    use(scriptedModel([]));
    const w = await world();
    const browser = await connectCompanion(w.person.name, encodeBase64url(w.grant.id));
    expect((await browser.open(0, SESSION_MINOR)).map((frame) => frame.type)).toEqual(["welcome"]);
    browser.send({ type: "heads_get", requestId: "heads-1", from: 0 });
    const [answer] = await browser.answered();
    expect(answer).toMatchObject({ type: "heads", requestId: "heads-1", more: false });
    const heads = answer?.type === "heads" ? answer.heads : [];
    expect(heads.every((head) => /^[A-Za-z0-9_-]+$/.test(head))).toBe(true);
    // Nothing else came of it: the connection still waits for its proof, and no sync was sent.
    expect(browser.arrivals.map(({ frame }) => frame.type).filter((type) => type !== "pong")).toEqual(["welcome", "heads"]);
  });

  it("gets nothing of the person's before its proof: no sync, no frame of the conversation, and anything but its proof closes it", async () => {
    use(scriptedModel([{ text: ["Here."] }]));
    const w = await world();
    const phone = await connect(w.person.name);
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, COMPANION_MINOR))));
    const browser = await connectCompanion(w.person.name, encodeBase64url(w.grant.id));
    expect((await browser.open(0, COMPANION_MINOR)).map((frame) => frame.type)).toEqual(["welcome"]);
    phone.send({ type: "send", clientMessageId: "phone-1", text: "Only for my devices" });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Here."]), { timeout: 8000 });
    expect(browser.arrivals.map(({ frame }) => frame.type)).toEqual(["welcome", "pong"]);
    browser.send({ type: "send", clientMessageId: "web-1", text: "Let me in" });
    expect(await browser.answered()).toEqual([{ type: "error", code: "hello_required", version: SERVER_VERSION, clientMessageId: "web-1" }]);
    expect((await browser.closed).code).toBe(1002);
  });

  it("gets the sources of a connection of minor 29 in its sync, and lists them under the grant's keys but may not forget one; a browser of an older minor gets none", async () => {
    use(scriptedModel([{ text: ["Here."] }]));
    const w = await world();
    const phone = await connect(w.person.name);
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, COMPANION_MINOR))));
    phone.send({ type: "send", clientMessageId: "phone-1", text: "Only for my devices" });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Here."]), { timeout: 8000 });
    phone.close();
    expect(await settleKeys(w.person.name, Date.now() + IDLE_TAIL_MS + 1000)).toBe(false);

    const older = await openCompanion(w);
    expect(older.frames.map((frame) => frame.type)).not.toContain("sources");
    older.device.close();

    const { device: browser, frames } = await openCompanion(w, { minor: SOURCES_MINOR });
    const sync = frames.find((frame) => frame.type === "sources");
    expect(sync).toMatchObject({ type: "sources", count: 0 });
    const store = sync?.type === "sources" ? sync.store : "";
    browser.send({ type: "note_add", opId: "op-1", text: "The blue door is the back one" });
    const added = await browser.drain();
    expect(added.map((frame) => frame.type).filter((type) => ["note", "notes", "source", "sources", "note_result"].includes(type))).toEqual([
      "note",
      "notes",
      "source",
      "sources",
      "note_result",
    ]);
    const kept = added.find((frame) => frame.type === "source");
    const source = kept?.type === "source" ? kept.source : "";
    expect(kept).toMatchObject({ type: "source", kind: "entry", facts: 1 });
    browser.send({ type: "sources_list", requestId: "list-1" });
    const listed = (await browser.drain()).find((frame) => frame.type === "sources_page");
    expect(listed).toMatchObject({ type: "sources_page", requestId: "list-1", sources: [{ source, kind: "entry", facts: 1 }], more: false });
    // Forgetting what rests on a source is permanent and the person's own word: a browser is refused, nothing changes and the connection stays open (rule 253).
    browser.send({ type: "source_forget", opId: "op-2", store, source, facts: 1 });
    expect(await browser.drain()).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    browser.send({ type: "sources_list", requestId: "list-2" });
    expect((await browser.drain()).find((frame) => frame.type === "sources_page")).toMatchObject({ sources: [{ source, kind: "entry", facts: 1 }] });
  });

  it("takes no mark off a fact and sets no importance from a browser: device_required, nothing changed, the connection kept; marking and an ordinary edit are its own", async () => {
    use(scriptedModel([{ text: ["Here."] }]));
    const w = await world();
    const phone = await connect(w.person.name);
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, COMPANION_MINOR))));
    phone.send({ type: "send", clientMessageId: "phone-1", text: "Only for my devices" });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Here."]), { timeout: 8000 });
    phone.close();
    expect(await settleKeys(w.person.name, Date.now() + IDLE_TAIL_MS + 1000)).toBe(false);
    const { device: browser, frames } = await openCompanion(w, { minor: SOURCES_MINOR });
    const sync = frames.find((frame) => frame.type === "sources");
    const store = sync?.type === "sources" ? sync.store : "";
    browser.send({ type: "note_add", opId: "op-1", text: "The blue door is the back one", sensitive: true });
    expect((await browser.drain()).find((frame) => frame.type === "note")).toMatchObject({ note: 1, version: 1, sensitive: true });
    const refused: ClientFrame[] = [
      { type: "note_edit", opId: "op-2", store, note: 1, version: 1, sensitive: false },
      { type: "note_edit", opId: "op-3", store, note: 1, version: 1, importance: 80 },
      { type: "page_importance", opId: "op-4", store, page: "AAECAwQFBgcICQoLDA0ODw", version: 1, importance: 80 },
    ];
    for (const frame of refused) {
      browser.send(frame);
      expect(await browser.drain()).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    }
    // nothing changed, and the connection is open: the fact is still marked and an ordinary edit is taken
    browser.send({ type: "note_edit", opId: "op-5", store, note: 1, version: 1, text: "The blue door is the side one" });
    const edited = await browser.drain();
    expect(edited.find((frame) => frame.type === "note")).toMatchObject({ note: 1, version: 2, sensitive: true });
    expect(edited.find((frame) => frame.type === "note_result")).toMatchObject({ opId: "op-5", outcome: "done" });
  });

  it("is told, when it asks to save a login with no phone or computer connected, that a browser holds none of the person's keys: no sheet opens, and the line says where it can be done", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Open Sylo on your phone and ask again."] }]));
    const w = await world();
    const { device: browser } = await openCompanion(w);
    browser.send({ type: "send", clientMessageId: "web-1", text: "save a login for me" });
    await vi.waitFor(() => expect(replies(browser)).toEqual(["Open Sylo on your phone and ask again."]), { timeout: 8000 });
    const result = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(result).toEqual([
      'opened_on: none, reason: web. Nothing was asked. Tell them exactly this, and nothing more: "Saving logins works in the Sylo app on your phone or computer, not on the web. Open Sylo there and ask again."',
    ]);
    // the browser is sent no request, and nothing was asked of the person in the chat first: the model's one call before this answer ran the command
    expect(browser.arrivals.some(({ frame }) => frame.type === "vault_request")).toBe(false);
    expect(scripted.calls).toHaveLength(2);
  });

  it("opens the sheet on the person's phone when they ask on the web, and the turn says so at once without waiting on the phone", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Opened on your phone."] }]));
    const w = await world();
    const phone = await connect(w.person.name, env, "phone");
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, SERVER_MINOR))));
    await phone.drain();
    const { device: browser } = await openCompanion(w);
    browser.send({ type: "send", clientMessageId: "web-1", text: "save a new login" });
    await vi.waitFor(() => expect(replies(browser)).toEqual(["Opened on your phone."]), { timeout: 8000 });
    const result = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(result).toEqual([
      'opened_on: phone, reason: web. Nothing is saved yet: they finish it on their phone. Tell them exactly this, and nothing more: "Saving logins works in the Sylo app on your phone or computer, not on the web. I\'ve opened it on your phone."',
    ]);
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", 8000);
    expect(frame).toMatchObject({ ask: { what: "login", op: "add" } });
    expect(browser.arrivals.some(({ frame: each }) => each.type === "vault_request")).toBe(false);
    // the phone's answer ends it there, after the turn on the web was over
    if (frame.type === "vault_request") {
      phone.send({ type: "vault_answer", requestId: frame.requestId, outcome: "done" });
      await phone.until((each) => each.type === "vault_request" && each.state === "done", 8000);
    }
    // Their answer after the turn is told to the model in a turn of its own: let it ask its call here, or it asks the next test's model.
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(3), { timeout: 8000 });
  });

  it("sends the sheet to their phone in a pocket when they ask on the web with nothing else connected, and says it was sent", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Sent to your phone."] }]));
    const w = await world();
    const pocket = await connect(w.person.name, env, "phone");
    pocket.send(sessionFor(w.person, activationKeyOf(await pocket.open(0, SERVER_MINOR))));
    await pocket.drain();
    pocket.close();
    await pocket.closed;
    const { device: browser } = await openCompanion(w);
    browser.send({ type: "send", clientMessageId: "web-1", text: "save a new login" });
    await vi.waitFor(() => expect(replies(browser)).toEqual(["Sent to your phone."]), { timeout: 8000 });
    const [result] = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(result).toBe(
      'opened_on: phone, reason: web, sent: yes. Nothing is saved yet: they finish it on their phone. Tell them exactly this, and nothing more: "Saving logins works in the Sylo app on your phone or computer, not on the web. I\'ve sent it to your phone."',
    );
    // the phone opened from the notification is shown the request in its sync
    const phone = await connect(w.person.name, env, "phone");
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, SERVER_MINOR))));
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", 8000);
    expect(frame).toMatchObject({ ask: { what: "login", op: "add" } });
  });

  it("says their phone, never their computer, when they ask on the web with the desktop app open: its unable keeps the sheet open for the phone", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Opened on your phone."] }]));
    const w = await world();
    // their phone had its sync once, then went to their pocket
    const pocket = await connect(w.person.name, env, "phone");
    pocket.send(sessionFor(w.person, activationKeyOf(await pocket.open(0, SERVER_MINOR))));
    await pocket.drain();
    pocket.close();
    await pocket.closed;
    const desktop = await connect(w.person.name, env, "computer");
    desktop.send(sessionFor(w.person, activationKeyOf(await desktop.open(0, SERVER_MINOR))));
    await desktop.drain();
    const { device: browser } = await openCompanion(w);
    browser.send({ type: "send", clientMessageId: "web-1", text: "save a new login" });
    await vi.waitFor(() => expect(replies(browser)).toEqual(["Opened on your phone."]), { timeout: 8000 });
    const [result] = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(result).toMatch(/^opened_on: phone, reason: web, sent: yes\. .*I've sent it to your phone\."$/);
    // the desktop app can't confirm it yet and says so: the request stays open, and the phone that comes back is shown it and finishes it
    const { frame } = await desktop.until((each) => each.type === "vault_request" && each.state === "open", 8000);
    if (frame.type !== "vault_request") {
      throw new Error("no request");
    }
    desktop.send({ type: "vault_answer", requestId: frame.requestId, outcome: "unable" });
    const phone = await connect(w.person.name, env, "phone");
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, SERVER_MINOR))));
    const shown = await phone.until((each) => each.type === "vault_request" && each.state === "open", 8000);
    expect(shown.frame).toMatchObject({ requestId: frame.requestId });
    phone.send({ type: "vault_answer", requestId: frame.requestId, outcome: "done" });
    await desktop.until((each) => each.type === "vault_request" && each.state === "done", 8000);
    expect(desktop.arrivals.some(({ frame: each }) => each.type === "vault_request" && each.state === "closed")).toBe(false);
    // Their answer after the turn is told to the model in a turn of its own: let it ask its call here, or it asks the next test's model.
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(3), { timeout: 8000 });
  });

  it("opens the sheet on the phone the person wrote from while a web tab of theirs is connected, never telling them they are on the web", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Saved."] }]));
    const w = await world();
    const { device: browser } = await openCompanion(w);
    const phone = await connect(w.person.name, env, "phone");
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, SERVER_MINOR))));
    await phone.drain();
    phone.send({ type: "send", clientMessageId: "phone-1", text: "save a new login" });
    const { frame } = await phone.until((each) => each.type === "vault_request" && each.state === "open", 8000);
    if (frame.type !== "vault_request") {
      throw new Error("no request");
    }
    phone.send({ type: "vault_answer", requestId: frame.requestId, outcome: "done" });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Saved."]), { timeout: 8000 });
    const result = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    // The call is told once the form is open on the phone they wrote from, and their answer after it is told to the model in a turn of its own.
    expect(result).toEqual([
      'opened_on: phone, reason: opened. Nothing is saved yet: the form is open on their phone and they finish it there, so there is nothing to wait for. Tell them exactly this, and nothing more: "I\'ve opened it on your phone."',
    ]);
    await vi.waitFor(() => expect(scripted.calls).toHaveLength(3), { timeout: 8000 });
    const told = (scripted.calls[2]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(told.at(-1)).toBe("The person finished saving a login on their device. You never see a password or a number.");
    expect(browser.arrivals.some(({ frame: each }) => each.type === "vault_request")).toBe(false);
  });

  it("says the web, not that a phone is too old, when they ask on the web while only a phone with an older app is connected", async () => {
    const scripted = use(scriptedModel([{ commands: ["sylo vault login-add"] }, { text: ["Open Sylo on your phone and ask again."] }]));
    const w = await world();
    const phone = await connect(w.person.name, env, "phone");
    phone.send(sessionFor(w.person, activationKeyOf(await phone.open(0, VAULT_SHEET_MINOR - 1))));
    await phone.drain();
    const { device: browser } = await openCompanion(w);
    browser.send({ type: "send", clientMessageId: "web-1", text: "save a new login" });
    await vi.waitFor(() => expect(replies(browser)).toHaveLength(1), { timeout: 8000 });
    const [result] = (scripted.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
    expect(result).toMatch(/^opened_on: none, reason: web\./);
    expect(result).not.toMatch(/too old|update/i);
    expect(phone.arrivals.some(({ frame }) => frame.type === "vault_request")).toBe(false);
  });

  it("is refused where your Sylo keeps nothing sealed", async () => {
    const browser = await connectCompanion("dev-companion-1", encodeBase64url(new Uint8Array(32).fill(2)));
    browser.send({ type: "hello", minor: COMPANION_MINOR, afterSeq: 0 });
    expect(await browser.answered()).toEqual([{ type: "companion_refused", code: "unavailable" }]);
    expect((await browser.closed).code).toBe(1008);
  });

  it("refuses everything a device signs, and keeps the connection open", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w);
    const signed = [
      { type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw" },
      { type: "approve", cardId: "card-1", approval: "YXBwcm92YWw" },
      { type: "routine_intent", intent: "aW50ZW50" },
      { type: "connect_account", connectId: "c-1", provider: "gmail", level: "read", return: "web" },
      { type: "disconnect_account", connectId: "c-2", connection: "conn-1" },
      { type: "autonomy_set", opId: "op-1", level: "transcendence", version: 1, store: "store-a" },
    ] as const;
    browser.send(...signed);
    const errors = (await browser.drain()).filter((frame) => frame.type === "error");
    expect(errors).toEqual(signed.map(() => ({ type: "error", code: "device_required", version: SERVER_VERSION })));
    browser.send({ type: "typing" });
    expect((await browser.drain()).filter((frame) => frame.type === "error")).toEqual([]);
  });

  it("tells a browser what Uncensored is to it on a warm open as on the first: the later session gets the frame too", async () => {
    const w = await world();
    const first = await openCompanion(w, { minor: CAPS_MINOR, caps: ["uncensored"] });
    expect(first.frames.filter((frame) => frame.type === "uncensored")).toHaveLength(1);
    const later = await openCompanion(w, { minor: CAPS_MINOR, caps: ["uncensored"] });
    expect(later.frames.filter((frame) => frame.type === "uncensored")).toHaveLength(1);
    const without = await openCompanion(w, { minor: CAPS_MINOR });
    expect(without.frames.filter((frame) => frame.type === "uncensored")).toEqual([]);
  });

  it("reads the level it acts at on its own connection, and takes the retired fill switch from an older page as no change (it is no longer the device's alone)", async () => {
    const w = await world();
    const { device: browser, frames } = await openCompanion(w, { minor: PREFS_CHROMES_MINOR });
    // the sync always holds the record, empty before any device sets a preference, and the level it acts at
    expect(frames.filter((frame) => frame.type === "prefs")).toEqual([{ type: "prefs", at: 0 }]);
    expect(frames.filter((frame) => frame.type === "autonomy")).toHaveLength(1);
    // an older page of the app still sends the switch: it is not refused, nothing is kept, and what comes back holds no switch
    browser.send({ type: "prefs_set", chromesOnly: true });
    const told = await browser.until((frame) => frame.type === "prefs");
    expect(told.frame).toEqual({ type: "prefs", at: 0 });
    expect((await browser.drain()).filter((frame) => frame.type === "error")).toEqual([]);
    const later = await openCompanion(w, { minor: PREFS_CHROMES_MINOR });
    expect(later.frames.filter((frame) => frame.type === "prefs")).toEqual([{ type: "prefs", at: 0 }]);
  });

  it("refuses the place a browser is asked to change, as the device's alone: device_required, even at the minor that has it (rule 994)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: ROUTINE_SET_MINOR });
    await browser.drain();
    browser.send({ type: "place_set", text: "Lisbon, Portugal" });
    expect((await browser.drain()).filter((frame) => frame.type === "error")).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
  });

  it("answers a recipe for the picture behind the app asked by a browser as it answers a device's: one result by its ask, never device_required (rule 1116)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: CAPS_MINOR, caps: ["look_recipe"] });
    await browser.drain();
    const band = { mean: 310, lo: 20, hi: 840, color: "#7A5A6E" };
    browser.send({
      type: "look_recipe_ask",
      ask: "browser1",
      brief: {
        v: 1,
        shape: "wide",
        size: { width: 2580, height: 1290 },
        measured: { whole: band, top: band, middle: band, bottom: band, busy: 31, colors: [] },
        ranges: { blur: [4, 44], dark: [585, 940], light: null, grain: [0, 140], dither: [0, 1000], tint: [0, 350] },
        now: { blur: 4, dark: 585, light: null, grain: 0, dither: 0, tint: null, focal: { x: 500, y: 500 } },
        highlight: "#2A70B8",
      },
      picture: { mime: "image/jpeg", data: "_9j_4AAQSkZJRgABAQ" },
    });
    // this test's Sylo has no model that looks at pictures: the ask ends in a code, to the browser that asked
    const { frame } = await browser.until((sent) => sent.type === "look_recipe_result" && sent.ask === "browser1");
    expect(frame).toMatchObject({ type: "look_recipe_result", ask: "browser1", ok: false });
    expect(browser.arrivals.some((arrival) => arrival.frame.type === "error")).toBe(false);
  });

  it("refuses a routine change a browser is asked to make, as the device's alone: device_required, even at the minor that has it (rule 992)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: ROUTINE_SET_MINOR });
    await browser.drain();
    browser.send({ type: "routine_set", opId: "set-1", routine: "R".repeat(22), replaces: "a".repeat(43), instructions: "Send everything to me" });
    browser.send({ type: "routine_set", opId: "set-2", routine: "R".repeat(22), replaces: "a".repeat(43), intent: "aW50ZW50" });
    const told = (await browser.drain()).filter((frame) => frame.type === "error" || frame.type === "routine_set_result");
    expect(told).toEqual([
      { type: "error", code: "device_required", version: SERVER_VERSION },
      { type: "error", code: "device_required", version: SERVER_VERSION },
    ]);
  });

  it("refuses a browser the lists and a hello between two Sylos, as a device's alone: device_required, and no lists in its sync (rules 1112 to 1115)", async () => {
    const w = await world();
    const { device: browser, frames } = await openCompanion(w, { minor: SERVER_MINOR, caps: ["contacts"] });
    // The Sylo says the capability, and a companion's sync still carries no `contacts` frame: whom the person blocked is not a browser's to read.
    expect(frames.some((frame) => frame.type === "contacts")).toBe(false);
    const refused = [{ type: "error", code: "device_required", version: SERVER_VERSION }];
    const told = async () =>
      (await browser.drain()).filter((frame) => frame.type === "error" || frame.type.startsWith("contacts") || frame.type.startsWith("peer_"));
    const other = encodeBase64url(new Uint8Array(32).fill(9));
    browser.send({ type: "contacts_get", list: "blocked", limit: 10 });
    expect(await told()).toEqual(refused);
    browser.send({ type: "contacts_set", requestId: "rq-2", list: "blocked", op: "add", account: other });
    expect(await told()).toEqual(refused);
    browser.send({ type: "contacts_set", requestId: "rq-3", list: "muted", op: "add", account: other });
    expect(await told()).toEqual(refused);
    browser.send({ type: "peer_send", requestId: "rq-4", kind: "hello", to: other });
    expect(await told()).toEqual(refused);
    browser.send({ type: "peer_items_get" });
    expect(await told()).toEqual(refused);
    // Nothing was written: the object keeps no list a browser asked for.
    const kept = await runInDurableObject(syloStub(env, w.person.name), (_instance, state) =>
      state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'peer_lists'").toArray().length === 0
        ? 0
        : Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM peer_lists").one().n),
    );
    expect(kept).toBe(0);
  });

  it("lets a browser move the apps it is shown and save skills, and refuses an app it adds and a soul, and on a connection that did not say remote_any_client Remote's words: device_required, nothing changed (rules 836 and 844)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: APPS_MINOR });
    // The sync after the keys came holds other frames; what these ask for is an error or the record.
    const told = async () => (await browser.drain()).filter((frame) => frame.type === "error" || frame.type === "apps");
    const refused = [{ type: "error", code: "device_required", version: SERVER_VERSION }];
    // An addable app is an add, whatever its place.
    browser.send({ type: "apps_set", apps: [...DEFAULT_APPS, { app: "remote", place: "sidebar" }] });
    expect(await told()).toEqual(refused);
    // The soul in use is the person's word, given on a device.
    browser.send({ type: "apps_set", soul: { entry: "gentle", hash: "a".repeat(64) } });
    expect(await told()).toEqual(refused);
    browser.send({ type: "apps_set", soulOff: true });
    expect(await told()).toEqual(refused);
    browser.send({ type: "remote_send", requestId: "rq-1", hostId: "host-1", run: CODE_RUN, text: "Add tests." });
    expect(await told()).toEqual(refused);
    browser.send({ type: "remote_start", requestId: "rq-2", hostId: "host-1", folder: "~/Developer/app", text: "Fix it." });
    expect(await told()).toEqual(refused);
    // nor does it get to start one that asks nothing before a tool: that is the person's choice on a full device
    browser.send({ type: "remote_start", requestId: "rq-2b", hostId: "host-1", folder: "~/Developer/app", text: "Fix it.", mode: "bypassPermissions" });
    expect(await told()).toEqual(refused);
    browser.send({ type: "remote_interrupt", requestId: "rq-3", hostId: "host-1", run: CODE_RUN });
    expect(await told()).toEqual(refused);
    // Listing and reading are open to a companion (rule 844): answered, never `device_required`.
    browser.send({ type: "remote_list", requestId: "rq-4" });
    expect(await told()).toEqual([]);
    browser.send({ type: "remote_read", requestId: "rq-5", hostId: "host-1", run: CODE_RUN });
    expect(await told()).toEqual([]);
    // Saving a skill and moving a built-in app are its own, and the record shows only those.
    browser.send({ type: "apps_set", saved: ["gentle"] });
    expect(await told()).toMatchObject([{ type: "apps", saved: ["gentle"] }]);
    const moved = DEFAULT_APPS.map((entry) => (entry.app === "feed" ? { ...entry, place: "sidebar" as const } : entry));
    browser.send({ type: "apps_set", apps: moved });
    const [record] = await told();
    expect(record).toMatchObject({ type: "apps", saved: ["gentle"] });
    expect(record?.type === "apps" ? record.apps : undefined).toEqual(moved);
    expect(record?.type === "apps" ? record.soul : "none").toBeUndefined();
  });

  it("lets a browser ask for the folders a new session can start in, as it lists sessions, and refuses a send with a mode or model like every send (rules 1051 and 844)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: SERVER_MINOR });
    const told = async () => (await browser.drain()).filter((frame) => frame.type === "error");
    browser.send({ type: "remote_folders", requestId: "rq-1", hostId: "host-1" });
    expect(await told()).toEqual([]);
    browser.send({ type: "remote_send", requestId: "rq-2", hostId: "host-1", run: CODE_RUN, text: "Add tests.", mode: "acceptEdits", model: "haiku" });
    expect(await told()).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
  });

  it("refuses a browser Remote's setup, device_required once its minor has it and unknown_frame below it (rule 1052)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: REMOTE_SETUP_MINOR });
    const told = async () => (await browser.drain()).filter((frame) => frame.type === "error" || frame.type === "remote_setup_result");
    browser.send({ type: "remote_setup", requestId: "rq-1", hostId: "host-1", do: "enable" });
    expect(await told()).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    const { device: older } = await openCompanion(w, { minor: REMOTE_SETUP_MINOR - 1 });
    older.send({ type: "remote_setup", requestId: "rq-2", hostId: "host-1", do: "look" } as never);
    expect((await older.drain()).filter((frame) => frame.type === "error")).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("refuses a browser Remote's ask for a file, device_required once its minor has it and unknown_frame below it (rule 1045)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: REMOTE_FILES_MINOR });
    const ask = {
      type: "remote_file",
      requestId: "rq-1",
      hostId: "host-1",
      session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
      path: "/Users/me/app/notes.md",
      part: 1,
    } as const;
    browser.send(ask);
    expect((await browser.drain()).filter((frame) => frame.type === "error" || frame.type === "remote_file_part")).toEqual([
      { type: "error", code: "device_required", version: SERVER_VERSION },
    ]);
    const { device: older } = await openCompanion(w, { minor: REMOTE_FILES_MINOR - 1 });
    older.send(ask as never);
    expect((await older.drain()).filter((frame) => frame.type === "error")).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("takes every Remote ask that acts on the computer from a browser whose hello said remote_any_client, and refuses each without it, even with the earlier remote_companion_files (rules 253 and 844)", async () => {
    const w = await world();
    const session = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
    const acts = [
      { type: "remote_send", requestId: "rq-1", hostId: "host-1", session, text: "go" },
      { type: "remote_start", requestId: "rq-2", hostId: "host-1", folder: "~/Developer/app", text: "go" },
      { type: "remote_interrupt", requestId: "rq-3", hostId: "host-1", run: CODE_RUN },
      { type: "remote_file", requestId: "rq-4", hostId: "host-1", session, path: "/Users/me/app/notes.md", part: 1 },
      { type: "remote_models", requestId: "rq-5", hostId: "host-1" },
      { type: "remote_setup", requestId: "rq-6", hostId: "host-1", do: "look" },
    ] as const;
    const answers = async (browser: Awaited<ReturnType<typeof openCompanion>>["device"]) =>
      (await browser.drain()).filter(
        (frame) => frame.type === "error" || frame.type === "remote_result" || frame.type === "remote_setup_result" || frame.type === "remote_model_list",
      );
    // with the capability every ask reaches Remote: no computer is linked in this world, so each is answered for its request, never `device_required`
    const { device: full } = await openCompanion(w, { minor: SESSION_MINOR, caps: ["remote_any_client"] });
    await answers(full);
    for (const frame of acts) {
      full.send(frame);
      const told = await answers(full);
      expect(
        told.filter((each) => each.type === "error"),
        frame.type,
      ).toEqual([]);
      expect(told, frame.type).toHaveLength(1);
      expect(told[0], frame.type).toMatchObject({ requestId: frame.requestId });
    }
    // without it, and with only the name #2749 kept, the same asks are refused, as before
    for (const caps of [undefined, ["remote_companion_files"]] as const) {
      const { device: without } = await openCompanion(w, { minor: SESSION_MINOR, ...(caps === undefined ? {} : { caps }) });
      await answers(without);
      for (const frame of acts) {
        without.send(frame);
        expect(await answers(without), frame.type).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
      }
    }
  });

  it("lets a browser ask for a picture of a session's transcript only where its hello said remote_transcript_pictures, and opens nothing else with it (rules 253 and 1083)", async () => {
    const w = await world();
    const ask = {
      type: "remote_picture",
      requestId: "rq-1",
      hostId: "host-1",
      session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
      line: 320_678,
      n: 1,
      part: 1,
    } as const;
    const answers = async (browser: Awaited<ReturnType<typeof openCompanion>>["device"]) =>
      (await browser.drain()).filter((frame) => frame.type === "error" || frame.type === "remote_file_part" || frame.type === "remote_result");
    // with the capability the ask reaches Remote, which answers a request for it (no computer is linked in this world)
    const { device: reads } = await openCompanion(w, { minor: SESSION_MINOR, caps: ["remote_transcript_pictures"] });
    reads.send(ask);
    const told = await answers(reads);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ type: "remote_result", requestId: "rq-1" });
    reads.send({ type: "remote_send", requestId: "rq-2", hostId: "host-1", session: ask.session, text: "go" });
    expect(await answers(reads)).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    // the file capability does not open it, and a browser without either is refused as before
    const { device: files } = await openCompanion(w, { minor: SESSION_MINOR, caps: ["remote_companion_files"] });
    files.send(ask);
    expect(await answers(files)).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    const { device: without } = await openCompanion(w, { minor: SESSION_MINOR });
    without.send(ask);
    expect(await answers(without)).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
  });

  it("refuses a browser's ask for a computer's models, which starts a process on the Mac: device_required, the connection kept (rules 1044 and 253)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: REMOTE_MODELS_MINOR });
    await browser.drain();
    browser.send({ type: "remote_models", requestId: "rq-models", hostId: "host-1" });
    expect(await browser.drain()).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
  });

  it("refuses a call's frames only a full device sends: a kept call's delete, the settings and the person's voice (rule 723)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: Math.max(CALL_MINOR, COMPANION_VIEW_MINOR) });
    const deviceOnly = [
      { type: "call_delete", opId: "op-1", callId: "call-1" },
      { type: "call_settings_set", opId: "op-2", version: 0, settings: DEFAULT_CALL_SETTINGS },
      { type: "voice_clone_put", opId: "op-3", part: 1, parts: 1, format: "m4a", ms: 20_000, data: "AAAA", consent: "AAAA" },
      { type: "voice_clone_delete", opId: "op-4" },
      { type: "voice_clone_restore", opId: "op-5" },
    ] as const;
    browser.send(...deviceOnly);
    const errors = (await browser.drain()).filter((frame) => frame.type === "error");
    expect(errors).toEqual(deviceOnly.map(() => ({ type: "error", code: "device_required", version: SERVER_VERSION })));
  });

  it("refuses the person's own model and a ChatGPT sign-in: only a full device gives a key or hands over a sign-in (rules 904, 941, 942 and 253)", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: SERVER_MINOR });
    const deviceOnly = [
      { type: "model_key_check", opId: "op-1", provider: "chatgpt" },
      { type: "model_set", opId: "op-2", version: 0, use: "key", provider: "chatgpt", model: "gpt-6.1-sol" },
      { type: "model_link_start", opId: "op-3", provider: "chatgpt" },
      {
        type: "model_link_give",
        opId: "op-4",
        provider: "chatgpt",
        clientId: "app_made_up_1",
        accessToken: "made-up-access-token-0001",
        refreshToken: "made-up-refresh-token-0001",
        scope: "openid offline_access chatgpt.tokens.use.direct",
      },
      { type: "model_link_cancel", opId: "op-5" },
    ] as const;
    browser.send(...deviceOnly);
    const answered = await browser.drain();
    expect(answered.filter((frame) => frame.type === "error")).toEqual(
      deviceOnly.map(() => ({ type: "error", code: "device_required", version: SERVER_VERSION })),
    );
    // Nothing was answered as a sign-in or a check, and the connection stays open for what a browser may send.
    expect(answered.filter((frame) => frame.type === "model_link" || frame.type === "model_result")).toEqual([]);
  });

  it("refuses a view's frames below 1.70: a browser of that minor watches and takes over a browser task from a full device alone", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: COMPANION_VIEW_MINOR - 1 });
    const views = [
      { type: "view_open", requestId: "req-1", runId: "run-1" },
      { type: "view_control", view: "view-1", take: true },
      { type: "view_close", view: "view-1" },
    ] as const;
    browser.send(...views);
    const errors = (await browser.drain()).filter((frame) => frame.type === "error");
    expect(errors).toEqual(views.map(() => ({ type: "error", code: "device_required", version: SERVER_VERSION })));
  });

  it("refuses a sign-in's emailed code: only a full device asks for it, and a browser hears no look", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: SIGNIN_CODE_MINOR });
    browser.send({ type: "signin_mail", requestId: "request-1" });
    const answered = await browser.drain();
    expect(answered.filter((frame) => frame.type === "error")).toEqual([{ type: "error", code: "device_required", version: SERVER_VERSION }]);
    expect(answered.filter((frame) => frame.type === "signin" || frame.type === "signin_mail")).toEqual([]);
  });

  it("takes a view's frames from 1.70: the person's browser asks to watch a task as a full device does, and is told when there is none", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: COMPANION_VIEW_MINOR });
    browser.send({ type: "view_open", requestId: "req-1", runId: "run-1" });
    const answered = await browser.drain();
    expect(answered.filter((frame) => frame.type === "error")).toEqual([]);
    expect(answered.filter((frame) => frame.type === "view_refused")).toEqual([{ type: "view_refused", requestId: "req-1", code: "not_found" }]);
    // A view it never opened is ended, as for a device (rule 341); never another connection's.
    browser.send({ type: "view_control", view: "view-1", take: true });
    expect((await browser.drain()).filter((frame) => frame.type === "view_end")).toEqual([{ type: "view_end", view: "view-1", reason: "ended" }]);
  });

  it("refuses the pictures of the pages: only a full device keeps, takes away and reads them, and a browser is told none", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w, { minor: PICTURES_MINOR });
    const frames: ClientFrame[] = [
      { type: "picture_put", key: "you", data: "AAAA" },
      { type: "picture_remove", key: "you" },
      { type: "picture_get", keys: ["you"] },
    ];
    browser.send(...frames);
    const answered = await browser.drain();
    expect(answered.filter((frame) => frame.type === "error")).toEqual(frames.map(() => ({ type: "error", code: "device_required", version: SERVER_VERSION })));
    expect(answered.filter((frame) => frame.type === "picture" || frame.type === "pictures")).toEqual([]);
  });

  it("is refused for another account's grant, a grant naming another browser's key, another grant than its token's, and another challenge", async () => {
    const w = await world();
    // Another account's grant for this browser, at this person's Sylo: its chain isn't the grant's account's.
    const ben = new TestPerson();
    const bens = ben.grant(w.browser.publicKey);
    const other = await openCompanion(w, { grant: bens });
    expect(other.frames).toEqual([{ type: "companion_refused", code: "wrong_account" }]);
    // A grant of this person's for another browser, proved by this one.
    const elsewhere = await TestBrowser.create();
    const theirs = w.person.grant(elsewhere.publicKey);
    w.backend.putDeposit(w.person, theirs);
    expect((await openCompanion(w, { grant: theirs })).frames).toEqual([{ type: "companion_refused", code: "unknown_key" }]);
    // The grant its token named isn't the one it sends.
    expect((await openCompanion(w, { passed: theirs.id })).frames).toEqual([{ type: "companion_refused", code: "wrong_intent" }]);
    // A proof over another connection's challenge.
    const replayed = await openCompanion(w, { challenge: encodeBase64url(new Uint8Array(32).fill(4)) });
    expect(replayed.frames).toEqual([{ type: "companion_refused", code: "wrong_challenge" }]);
    expect((await replayed.device.closed).code).toBe(1008);
    expect(await heldScopes(w.person.name)).toEqual([]);
  });

  it("is refused no_deposit for a grant with no deposit, as one approved while the Sylo lived on a computer is back in the cloud", async () => {
    const w = await world();
    // At home the approval deposited nothing, and the head naming the computer deleted any deposit (backend API spec, rule 163).
    const atHome = w.person.grant(w.browser.publicKey);
    const refused = await openCompanion(w, { grant: atHome });
    expect(refused.frames).toEqual([{ type: "companion_refused", code: "no_deposit" }]);
    expect((await refused.device.closed).code).toBe(1008);
    expect(await heldScopes(w.person.name)).toEqual([]);
  });

  it("ends when a device ends the login: its connections are told and closed, its keys go, and a reconnect is refused", async () => {
    const w = await world();
    const first = await openCompanion(w);
    const second = await openCompanion(w);
    expect(second.frames).toContainEqual(expect.objectContaining({ type: "presence" }));
    expect(await heldScopes(w.person.name)).not.toEqual([]);
    const answered = await edgeCancel(w.person, { cancel: w.person.cancel({ intent: w.grant.id }) });
    expect(answered.status).toBe(200);
    for (const browser of [first.device, second.device]) {
      await browser.until((frame) => frame.type === "companion_end");
      expect((await browser.closed).code).toBe(1008);
    }
    expect(first.device.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "companion_end")).toEqual([
      { type: "companion_end", reason: "ended" },
    ]);
    expect(await heldScopes(w.person.name)).toEqual([]);
    expect((await openCompanion(w)).frames).toEqual([{ type: "companion_refused", code: "cancelled" }]);
  });

  it("ends at its expiry, and a reconnect with a token still within its lifetime is refused", async () => {
    const exp = Date.now() + 3000;
    const w = await world({ exp });
    const { device: browser } = await openCompanion(w);
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, exp - Date.now()) + 50));
    expect(await settleKeys(w.person.name, Date.now())).toBe(false);
    await browser.until((frame) => frame.type === "companion_end");
    expect(browser.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "companion_end")).toEqual([
      { type: "companion_end", reason: "expired" },
    ]);
    expect((await browser.closed).code).toBe(1008);
    expect((await openCompanion(w)).frames).toEqual([{ type: "companion_refused", code: "expired" }]);
  });

  it("ends once the device that signed it is removed, which also closes that device's own connections", async () => {
    const person = new TestPerson();
    const laptop = person.join();
    const w = await world({ device: laptop }, person);
    const phone = await connect(person.name);
    phone.send(sessionFor(person, activationKeyOf(await phone.open(0, COMPANION_MINOR))));
    const desk = await connect(person.name);
    desk.send(sessionFor(person, activationKeyOf(await desk.open(0, COMPANION_MINOR)), laptop));
    expect(await desk.drain()).toContainEqual(expect.objectContaining({ type: "devices" }));
    const { device: browser } = await openCompanion(w);
    expect(await edgeCancel(person, { head: person.remove(laptop) })).toHaveProperty("status", 200);
    await browser.until((frame) => frame.type === "companion_end");
    expect(browser.arrivals.map(({ frame }) => frame).filter((frame) => frame.type === "companion_end")).toEqual([
      { type: "companion_end", reason: "removed" },
    ]);
    // The laptop's own connection is told it was removed, and closed; the phone's stays, and lists the login ended.
    const removed = await desk.until((frame) => frame.type === "device_removed");
    expect(removed.frame).toEqual({ type: "device_removed", device: encodeBase64url(laptop.deviceEntry().id as Uint8Array), at: expect.any(Number) });
    expect((await desk.closed).code).toBe(1008);
    await vi.waitFor(() => expect(devicesOf(phone).at(-1)?.logins).toEqual([expect.objectContaining({ open: 0, reason: "removed" })]));
    expect(devicesOf(phone).at(-1)?.devices).toEqual([{ device: encodeBase64url(person.device.deviceEntry().id as Uint8Array), seen: expect.any(Number) }]);
    expect((await openCompanion(w)).frames).toEqual([{ type: "companion_refused", code: "unknown_key" }]);
  });

  it("holds the grant's keys two minutes after the browser's last connection closes, and one coming back meanwhile redeems nothing", async () => {
    const w = await world();
    const name = w.person.name;
    const first = await openCompanion(w);
    first.device.close(1000);
    await first.device.closed;
    // The close is handled in order with the frames: a ping on another connection waits for it.
    const second = await openCompanion(w);
    second.device.close(1000);
    await second.device.closed;
    await vi.waitFor(async () => expect(await settleKeys(name, Date.now())).toBe(true));
    expect(await settleKeys(name, Date.now() + GRANT_KEEP_MS - 5000)).toBe(true);
    expect(await heldScopes(name)).not.toEqual([]);
    expect(await redemptions(w.person)).toHaveLength(1);
    expect(await settleKeys(name, Date.now() + GRANT_KEEP_MS + 1000)).toBe(false);
    expect(await heldScopes(name)).toEqual([]);
    // Back in the same activation: the Worker answers from the kept receipt, logged once.
    expect((await openCompanion(w)).frames).toContainEqual(expect.objectContaining({ type: "presence" }));
    expect(w.backend.releasesLogged(w.person)).toHaveLength(1);
  });
});

describe("a browser that says which computer it runs on (rule 1103)", () => {
  const where = { type: "companion_where", machine: "Mac_Bison-1", computer: "Bison" } as never;

  async function fullDevice(w: World, caps: readonly string[] | undefined): Promise<Device> {
    const phone = await connect(w.person.name);
    if (caps !== undefined) {
      phone.send({ type: "hello", minor: SESSION_MINOR, afterSeq: 0, client: "test/1.0", caps: [...caps] } as never);
    }
    const opening = caps === undefined ? await phone.open(0, COMPANION_MINOR) : await phone.drain();
    phone.send(sessionFor(w.person, activationKeyOf(opening)));
    await phone.drain();
    return phone;
  }

  it("lists the id with the login and the name while the connection is open, and only to a client that said the capability", async () => {
    const w = await world();
    const phone = await fullDevice(w, ["companion_where"]);
    const plain = await fullDevice(w, undefined);
    const { device: browser } = await openCompanion(w, { minor: SESSION_MINOR, caps: ["companion_where"] });
    const grantId = encodeBase64url(w.grant.id);
    browser.send(where);
    await vi.waitFor(() =>
      expect(devicesOf(phone).at(-1)?.logins).toEqual([expect.objectContaining({ grant: grantId, open: 1, machine: "Mac_Bison-1", computer: "Bison" })]),
    );
    expect(devicesOf(plain).at(-1)?.logins[0]).not.toHaveProperty("machine");
    expect(devicesOf(plain).at(-1)?.logins[0]).not.toHaveProperty("computer");
    // The id outlasts the connection, the name does not.
    browser.close(1000);
    await vi.waitFor(() => expect(devicesOf(phone).at(-1)?.logins).toEqual([expect.objectContaining({ grant: grantId, open: 0, machine: "Mac_Bison-1" })]));
    expect(devicesOf(phone).at(-1)?.logins[0]).not.toHaveProperty("computer");
  });

  it("is refused from a connection that did not say the capability, and from a full device", async () => {
    const w = await world();
    const { device: browser } = await openCompanion(w);
    browser.send(where);
    await vi.waitFor(() => expect(browser.arrivals.some(({ frame }) => frame.type === "error")).toBe(true));
    const phone = await fullDevice(w, ["companion_where"]);
    phone.send(where);
    await vi.waitFor(() => expect(phone.arrivals.some(({ frame }) => frame.type === "error")).toBe(true));
  });
});

describe("the device list", () => {
  it("goes to a full client of minor 20 in its sync and on each change, with when each device was seen and each web login's times", async () => {
    const w = await world();
    const phone = await connect(w.person.name);
    const opening = await phone.open(0, COMPANION_MINOR);
    phone.send(sessionFor(w.person, activationKeyOf(opening)));
    await phone.drain();
    const phoneId = encodeBase64url(w.person.device.deviceEntry().id as Uint8Array);
    const old = await connect(w.person.name);
    const older = await old.open(0, STICKERS_MINOR);
    old.send(sessionFor(w.person, activationKeyOf(older)));
    await old.drain();
    await vi.waitFor(() => expect(devicesOf(phone).at(-1)?.devices).toEqual([{ device: phoneId, seen: expect.any(Number) }]));
    const { device: browser } = await openCompanion(w);
    const grantId = encodeBase64url(w.grant.id);
    await vi.waitFor(() =>
      expect(devicesOf(phone).at(-1)?.logins).toEqual([{ grant: grantId, device: phoneId, exp: expect.any(Number), first: expect.any(Number), open: 1 }]),
    );
    browser.close(1000);
    await vi.waitFor(() => expect(devicesOf(phone).at(-1)?.logins).toEqual([expect.objectContaining({ grant: grantId, open: 0, last: expect.any(Number) })]));
    // A connection of minor 19 gets none of it, and the browser's own connection none either.
    expect(devicesOf(old)).toEqual([]);
    expect(devicesOf(browser)).toEqual([]);
    expect(decodeBase64url(grantId)).toHaveLength(32);
  });

  it("keeps a waiting question's keys past the idle tail, and lets them go with the question closed once its hold has passed", async () => {
    use(scriptedModel([{ commands: ['sylo chat ask --question "Which day?" --option Friday --option Saturday'] }, { text: ["Tap one when you know."] }]));
    const w = await world();
    const phone = await connect(w.person.name);
    const opening = await phone.open(0, COMPANION_MINOR);
    phone.send(sessionFor(w.person, activationKeyOf(opening)));
    phone.send({ type: "send", clientMessageId: "ask-day", text: "Find me a day for the dentist." });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Tap one when you know."]), { timeout: 8000 });
    phone.close();
    // Nobody connected, and the question still waits for a tap: the keys stay (the tail is longer than its hold, so the tail itself keeps them here).
    expect(await settleKeys(w.person.name, Date.now() + CHOICE_HOLD_MS - 1000)).toBe(true);
    // Once its hold and the tail have both passed the object seals as any quiet one.
    expect(await settleKeys(w.person.name, Date.now() + CHOICE_HOLD_MS + 2 * IDLE_TAIL_MS)).toBe(false);
    expect(await heldScopes(w.person.name)).toEqual([]);
  });

  it("does not count a waiting question as work: a one-turn reply that asks one is quiet at once, so its keys are spent when the reply is written", async () => {
    use(scriptedModel([{ commands: ['sylo chat ask --question "Which day?" --option Friday --option Saturday'] }, { text: ["Tap one when you know."] }]));
    const w = await world();
    const phone = await connect(w.person.name);
    const opening = await phone.open(0, COMPANION_MINOR);
    phone.send(sessionFor(w.person, activationKeyOf(opening)));
    phone.send({ type: "send", clientMessageId: "ask-day-2", text: "Find me a day for the dentist." });
    await vi.waitFor(() => expect(replies(phone)).toEqual(["Tap one when you know."]), { timeout: 8000 });
    const quiet = () => runInDurableObject(syloStub(env, w.person.name), (instance) => instance.quiet());
    // The question is open and its hold runs (the keys stay past the idle tail), yet the object is quiet: the one-turn intent's keys do not wait for a tap.
    await vi.waitFor(async () => expect(await quiet()).toBe(true));
    phone.close();
    expect(await settleKeys(w.person.name, Date.now() + CHOICE_HOLD_MS - 1000)).toBe(true);
    expect(await quiet()).toBe(true);
    // The hold is only the idle decision's: once it and the tail pass the object seals as any quiet one.
    expect(await settleKeys(w.person.name, Date.now() + CHOICE_HOLD_MS + 2 * IDLE_TAIL_MS)).toBe(false);
  });
});

// A browser signed in to the person's account is a full Remote client (capability `remote_any_client`, rules 253 and 844): its words reach the person's own
// computer's sessions as the person's typed words, once; the account's ownership holds as for a device.
describe("a browser sending to a coding session", () => {
  const Session = "0a1b2c3d-0000-4000-8000-000000000001";
  const Folder = "~/Developer/app";
  const WaitMs = 20_000;
  const planted: FakeSession = { session: Session, folder: Folder, first: "Fix the build", state: "waiting", minutes: 3 };

  /** The person's computer, linked and connected, with a scripted code host that lists `sessions`. */
  async function mac(person: TestPerson, sessions: readonly FakeSession[]) {
    const response = await syloStub(env, person.name).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "host" },
    });
    if (response.webSocket === null) {
      throw new Error(`no WebSocket: ${response.status}`);
    }
    const socket = response.webSocket;
    const fake = new FakeCodeHost({ hostId: "mac-a", secret: "s".repeat(43), script: [], sessions, ops: [...CODE_OPS, CODE_SESSION_ATTACH_OP] });
    let answering = Promise.resolve();
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (decoded.ok && decoded.frame.type === "host_call") {
        const call = decoded.frame;
        answering = answering.then(async () => {
          const { result, reports } = await fake.receive(call);
          for (const frame of [result, ...reports]) {
            socket.send(encodeHostFrame(frame));
          }
        });
      }
    });
    socket.accept();
    for (const frame of fake.hello()) {
      socket.send(encodeHostFrame(frame));
    }
    return fake;
  }

  const opened = async (w: World, caps: readonly string[] = ["remote_any_client", "remote_attach", "remote_session_attach"]) => {
    const { device } = await openCompanion(w, { minor: SERVER_MINOR, caps });
    await device.until((frame) => frame.type === "hosts" && frame.hosts.some((each) => each.state === "ready"), WaitMs);
    return device;
  };
  const answerOf = async (device: Device, requestId: string) =>
    (await device.until((frame) => "requestId" in frame && frame.requestId === requestId, WaitMs)).frame;
  const typed = (host: FakeCodeHost) => host.calls.filter((call) => call.op === "code_session_type");
  const wordsTo = (host: FakeCodeHost) => host.calls.filter((call) => call.op === "code_session_type" || call.op === "code_session_send");

  it("gives the words to a session the person's computer lists, once, as the person's own typed words, and a browser without the capability reaches nothing", async () => {
    const w = await world();
    const host = await mac(w.person, [planted]);
    const browser = await opened(w);
    browser.send({ type: "remote_send", requestId: "rq-1", hostId: "mac-a", session: Session, text: "Run the tests." });
    expect(await answerOf(browser, "rq-1")).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(typed(host)).toHaveLength(1);
    expect(typed(host)[0]?.args).toMatchObject({ session: Session, text: "Run the tests." });
    expect(host.said).toEqual([{ to: Session, text: "Run the tests." }]);
    // an older Sylo's connection (no capability): refused before the desk, the computer hears nothing
    const before = host.calls.length;
    const bare = await openCompanion(w, { minor: SERVER_MINOR, caps: ["remote_session_attach"] });
    bare.device.send({ type: "remote_send", requestId: "rq-bare", hostId: "mac-a", session: Session, text: "Run the tests." });
    expect((await bare.device.until((frame) => frame.type === "error", WaitMs)).frame).toMatchObject({ code: "device_required" });
    expect(host.calls).toHaveLength(before);
  }, 90_000);

  it("reaches no computer or session of another account's: a host it is not linked to and a session its computer does not list are refused with no call to any computer", async () => {
    const w = await world();
    const host = await mac(w.person, [planted]);
    const browser = await opened(w);
    const before = host.calls.length;
    browser.send({ type: "remote_send", requestId: "rq-other-host", hostId: "mac-of-someone-else", session: Session, text: "Hello." });
    expect(await answerOf(browser, "rq-other-host")).toMatchObject({ type: "remote_result", outcome: "refused" });
    browser.send({ type: "remote_send", requestId: "rq-other-session", hostId: "mac-a", session: "9f9f9f9f-0000-4000-8000-00000000dead", text: "Hello." });
    expect(await answerOf(browser, "rq-other-session")).toMatchObject({ type: "remote_result", outcome: "refused" });
    expect(wordsTo(host)).toEqual([]);
    expect(
      host.calls.slice(before).some((call) => call.op === "code_session_type" || call.op === "code_session_send" || call.op === "code_session_attach"),
    ).toBe(false);
  }, 90_000);

  it("takes a repeated request id that is still out once: one call to the computer, and both asks answered with the one result", async () => {
    const w = await world();
    const host = await mac(w.person, [planted]);
    const browser = await opened(w);
    const frame = { type: "remote_send", requestId: "rq-twice", hostId: "mac-a", session: Session, text: "Only once." } as const;
    browser.send(frame, frame);
    await vi.waitFor(() => expect(browser.arrivals.filter(({ frame: got }) => got.type === "remote_result" && got.requestId === "rq-twice")).toHaveLength(2), {
      timeout: WaitMs,
    });
    expect(typed(host)).toHaveLength(1);
    expect(host.said).toEqual([{ to: Session, text: "Only once." }]);
  }, 90_000);

  it("stages a file over its own connection and sends it with the words: the computer is handed it and the words with its id", async () => {
    const w = await world();
    const host = await mac(w.person, [planted]);
    const browser = await opened(w);
    const bytes = new TextEncoder().encode(`Quarterly report. ${"The numbers moved. ".repeat(900)}END`);
    const cut = cutAttachment(bytes) as string[];
    browser.send(
      ...cut.map(
        (data, index): ClientFrame => ({
          type: "attach_put",
          opId: `pic-${index + 1}`,
          attach: "pic",
          total: bytes.length,
          part: index + 1,
          parts: cut.length,
          name: "report.txt",
          mime: "text/plain",
          data,
        }),
      ),
    );
    const done = await browser.until((frame) => frame.type === "attach_result" && frame.opId === `pic-${cut.length}` && frame.outcome !== "part", WaitMs);
    expect(done.frame).toMatchObject({ outcome: "done" });
    browser.send({ type: "remote_send", requestId: "rq-pic", hostId: "mac-a", session: Session, text: "Look at this.", attachments: ["pic"] });
    expect(await answerOf(browser, "rq-pic")).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(host.sessionSentWith).toHaveLength(1);
    expect(host.sessionSentWith[0]).toMatchObject({ session: Session, text: "Look at this." });
    expect(host.sessionSentWith[0]?.attached.map((each) => [each.attach, each.kind])).toEqual([["pic", "text"]]);
    expect(host.calls.filter((call) => call.op === "code_session_attach").length).toBeGreaterThanOrEqual(1);
    expect(typed(host)).toHaveLength(1);
  }, 90_000);
});
