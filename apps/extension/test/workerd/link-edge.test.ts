// The extension's Disconnect against the real edge: the extension's own link runner (the one the service worker runs) on one side, the edge's Durable Object
// with the real crypto core and a backend that serves the person's chain on the other, joined by a WebSocket that is the object's own connection route. The
// edge ends a grant for good the moment it hears a leave, so what this shows is the order of things: nothing is told to the edge at the press, so Undo is
// admitted again; the leave is sent when the window ends (or at the next start, for a browser that was closed inside it) and the grant is then over.
// It runs in the edge's workerd project (apps/edge/vitest.config.ts takes this folder's tests), as the object needs workerd.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Calls } from "../../../browser/src/broker/calls.ts";
import { GRANT_HEADER, ROLE_HEADER, USER_ID_HEADER } from "../../../edge/src/connect.ts";
import { syloStub } from "../../../edge/src/sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../../../edge/src/test-backend.ts";
import { HELD_KEY, type Link, type LinkStore, UNDO_GUARD_MS, UNDO_MS } from "../../src/link.ts";
import { LinkRunner } from "../../src/link-run.ts";
import type { PairHost } from "../../src/pair-host.ts";

const START = "AAAAAAAAAAAAAAAAAAAAAA";
const HOUR = 3_600_000;
const WAIT_MS = 8000;

/** The extension's session key: ECDSA P-256, not extractable, as WebCrypto makes it. */
class SessionKeyPair {
  readonly publicKey: Uint8Array;
  readonly #privateKey: CryptoKey;

  private constructor(publicKey: Uint8Array, privateKey: CryptoKey) {
    this.publicKey = publicKey;
    this.#privateKey = privateKey;
  }

  static async create(): Promise<SessionKeyPair> {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
    return new SessionKeyPair(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), pair.privateKey);
  }

  async sign(message: Uint8Array): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.#privateKey, message.slice()));
  }
}

/** What the extension's WebSocket is in these tests: the Durable Object's own connection route, as the Worker hands a paired extension's connection to it. */
class EdgeSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static person: TestPerson | undefined;
  /** Every socket made, so a test can look at what the edge said and how it closed them. */
  static readonly made: EdgeSocket[] = [];
  readyState = 0;
  readonly received: string[] = [];
  closeEvent: { readonly code: number; readonly reason: string } | undefined;
  readonly #listeners = new Map<string, ((event: never) => void)[]>();
  #socket: WebSocket | undefined;

  constructor(_url: string, protocols: string[]) {
    EdgeSocket.made.push(this);
    void this.#connect(protocols);
  }

  async #connect(protocols: string[]): Promise<void> {
    const person = EdgeSocket.person;
    if (person === undefined) {
      throw new Error("no person");
    }
    const bearer = protocols.find((each) => each.startsWith("sylo.bearer."));
    // The edge Worker reads the grant a paired extension's token names and passes it on in a header; the token here is the grant's id.
    const grant = bearer?.slice("sylo.bearer.".length);
    const response = await syloStub(env, person.name).fetch("https://sylo.invalid/connect", {
      headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name, [ROLE_HEADER]: "box", ...(grant === undefined ? {} : { [GRANT_HEADER]: grant }) },
    });
    const socket = response.webSocket;
    if (socket === null) {
      throw new Error(`no WebSocket: ${response.status}`);
    }
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const text = typeof event.data === "string" ? event.data : "";
      this.received.push(text);
      this.#emit("message", { data: text });
    });
    socket.addEventListener("close", (event) => {
      this.readyState = 3;
      this.closeEvent = { code: event.code, reason: event.reason };
      this.#emit("close", { code: event.code, reason: event.reason });
    });
    socket.accept();
    this.readyState = 1;
    this.#emit("open", {});
  }

  addEventListener(type: string, listener: (event: never) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }

  send(text: string): void {
    this.#socket?.send(text);
  }

  close(code?: number): void {
    if (this.readyState < 2) {
      this.readyState = 2;
      this.#socket?.close(code ?? 1000, "client");
    }
  }

  types(): string[] {
    return this.received.map((text) => String((JSON.parse(text) as { type?: unknown }).type));
  }

  #emit(type: string, event: unknown): void {
    for (const listener of this.#listeners.get(type) ?? []) {
      listener(event as never);
    }
  }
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
  readonly key: SessionKeyPair;
  readonly link: Link;
  readonly items: Map<string, unknown>;
  readonly store: LinkStore;
  readonly states: string[];
  readonly pair: PairHost;
  /** A runner with the clock `clock` reads, of a build whose edge is `own` (the link's, unless said). */
  runner(clock?: { now: number }, own?: string): LinkRunner;
}

const runners: LinkRunner[] = [];

afterEach(async () => {
  await Promise.all(runners.splice(0).map((runner) => runner.end("test over").catch(() => undefined)));
  EdgeSocket.made.length = 0;
  EdgeSocket.person = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A person with a paired extension: the grant a full device signed for its session key, and what the pairing kept of it. */
async function world(): Promise<World> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  EdgeSocket.person = person;
  vi.stubGlobal("WebSocket", EdgeSocket);
  const key = await SessionKeyPair.create();
  const now = Date.now();
  const signed = person.device.sign(
    "intent",
    {
      kind: "hands",
      account: person.account,
      bundle: person.chain.last().head,
      scopes: [],
      nbf: now - 1000,
      exp: now - 1000 + 7 * 24 * HOUR,
      ext: { label: "Work Mac" },
      browser: key.publicKey,
    },
    "passcode",
  );
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  const decoded = person.crypto.decodeObject("intent", signed.signed);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  const hostId = encodeBase64url(decoded.id);
  const link: Link = {
    edge: "wss://edge.example.com/box",
    token: hostId,
    hostId,
    grant: encodeBase64url(signed.signed),
    label: "Work Mac",
    exp: now - 1000 + 7 * 24 * HOUR,
  };
  const items = new Map<string, unknown>([
    ["link", link],
    ["pairing.account", encodeBase64url(person.account)],
    ["pairing.head", encodeBase64url(person.heads.at(-1) ?? new Uint8Array())],
  ]);
  const store: LinkStore = {
    get: async (keys) => Object.fromEntries(keys.map((each) => [each, items.get(each)])),
    set: async (values) => {
      for (const [each, value] of Object.entries(values)) {
        items.set(each, value);
      }
    },
    remove: async (keys) => {
      for (const each of keys) {
        items.delete(each);
      }
    },
  };
  const states: string[] = [];
  const pair = {
    adopt: () => undefined,
    connection: (status: string) => void states.push(status),
    undoable: () => undefined,
    leaving: () => undefined,
    forgetLocal: () => undefined,
    keeps: () => 0,
    dropKey: async () => void items.delete("sessionKey"),
    sessionKey: async () => key,
  } as unknown as PairHost;
  const calls = { opened: () => 1, closed: () => undefined, receive: () => undefined } as unknown as Calls;
  return {
    person,
    key,
    link,
    items,
    store,
    states,
    pair,
    runner: (clock, own) => {
      const runner = new LinkRunner({
        calls: () => calls,
        start: START,
        store,
        own: [{ edge: own ?? link.edge, api: undefined }],
        pair,
        crypto: async () => person.crypto,
        devLink: async () => undefined,
        stopCall: () => undefined,
        endAll: async () => undefined,
        log: () => undefined,
        ...(clock === undefined ? {} : { now: () => clock.now }),
        random: () => 0.5,
      });
      runners.push(runner);
      return runner;
    },
  };
}

/** The grants the object holds, as its storage keeps them. */
function grants(w: World): Promise<{ readonly ended_at: number | null; readonly reason: string | null }[]> {
  return runInDurableObject(
    syloStub(env, w.person.name),
    (_instance, state) =>
      state.storage.sql.exec("SELECT ended_at, reason FROM chrome_grants").toArray() as unknown as { ended_at: number | null; reason: string | null }[],
  );
}

const online = (w: World, times: number): Promise<void> =>
  vi.waitFor(() => expect(w.states.filter((each) => each === "online")).toHaveLength(times), { timeout: WAIT_MS });

describe("the extension's Disconnect against the real edge", () => {
  it("is admitted again on Undo, because the edge was told nothing at the press", { timeout: 30_000 }, async () => {
    const w = await world();
    const runner = w.runner();
    runner.connect();
    await online(w, 1);
    expect(await grants(w)).toMatchObject([{ ended_at: null }]);

    await runner.disconnect();
    const first = EdgeSocket.made[0];
    // Cut at once: the extension closed its connection, and the edge saw it close.
    expect(first?.readyState).toBeGreaterThanOrEqual(2);
    expect(w.states.at(-1)).toBe("ended");
    expect(w.items.get(HELD_KEY)).toMatchObject({ id: expect.stringContaining(w.link.hostId) });
    await new Promise((resolve) => setTimeout(resolve, UNDO_GUARD_MS + 100));
    expect(await grants(w)).toMatchObject([{ ended_at: null }]);

    await runner.undo();
    await online(w, 2);
    // A new connection, admitted by the edge on the kept grant, with nothing ended and no leave sent.
    expect(EdgeSocket.made).toHaveLength(2);
    expect(EdgeSocket.made[1]?.types()).toEqual(["box_welcome", "box_admitted"]);
    expect(await grants(w)).toMatchObject([{ ended_at: null }]);
    expect(w.items.has("link")).toBe(true);
    expect(w.items.has(HELD_KEY)).toBe(false);
  });

  it("sends the leave when the window ends, and then the edge has ended the grant for good", { timeout: 30_000 }, async () => {
    const w = await world();
    const runner = w.runner();
    runner.connect();
    await online(w, 1);
    await runner.disconnect();
    // The window runs out on the runner's own timer: the leave opens a connection, is admitted by the edge, and says it is leaving.
    await vi.waitFor(() => expect(w.items.has("link")).toBe(false), { timeout: UNDO_MS + WAIT_MS });
    const leave = EdgeSocket.made[1];
    expect(leave?.types()).toEqual(["box_welcome", "box_admitted"]);
    expect(leave?.closeEvent?.code).toBe(1000);
    expect(await grants(w)).toMatchObject([{ reason: "left", ended_at: expect.any(Number) }]);
    expect(w.items.has("link")).toBe(false);
    expect(w.items.has("pairing.head")).toBe(false);
    expect(w.items.has(HELD_KEY)).toBe(false);
    // Nothing is left to connect with, and an Undo now does nothing.
    await runner.undo();
    expect(EdgeSocket.made).toHaveLength(2);
  });

  it("sends the leave at the next start when the browser was closed inside the window", { timeout: 30_000 }, async () => {
    const w = await world();
    const clock = { now: Date.now() };
    const first = w.runner(clock);
    first.connect();
    await online(w, 1);
    await first.disconnect();
    // The browser is killed inside the window: what storage kept stays, and nothing of the first runner's goes on (a killed worker runs no code of its own).
    const kept = new Map(w.items);
    await first.end("test over").catch(() => undefined);
    w.items.clear();
    for (const [name, value] of kept) {
      w.items.set(name, value);
    }
    expect(w.items.has(HELD_KEY)).toBe(true);
    clock.now += UNDO_MS + 1000;
    const second = w.runner(clock);
    second.connect();
    await vi.waitFor(() => expect(w.items.has("link")).toBe(false), { timeout: WAIT_MS });
    expect(await grants(w)).toMatchObject([{ reason: "left", ended_at: expect.any(Number) }]);
  });

  it("tells that edge nothing when another edge's build starts over a held Disconnect: the link goes, the grant stands", { timeout: 30_000 }, async () => {
    const w = await world();
    // What stands for the session key in this world: the pairing's `dropKey` deletes it.
    w.items.set("sessionKey", "kept");
    const clock = { now: Date.now() };
    const first = w.runner(clock);
    first.connect();
    await online(w, 1);
    await first.disconnect();
    // Chrome updates the extension in place inside the window: what storage kept stays, and the old worker runs no more.
    const kept = new Map(w.items);
    await first.end("test over").catch(() => undefined);
    w.items.clear();
    for (const [name, value] of kept) {
      w.items.set(name, value);
    }
    clock.now += UNDO_MS + 1000;
    // The new build's edge is another environment's: the leave the old build owed is never sent, nor anything else.
    const second = w.runner(clock, "wss://edge.example.invalid/connect");
    await second.settle();
    second.connect();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(EdgeSocket.made).toHaveLength(1);
    expect(w.items.has("link")).toBe(false);
    expect(w.items.has(HELD_KEY)).toBe(false);
    expect(w.items.has("pairing.head")).toBe(false);
    expect(w.items.has("sessionKey")).toBe(false);
    expect(w.items.get("link.ended")).toMatchObject({ reason: "other_edge" });
    // The Chrome stays in that environment's Devices until its grant ends or the person removes it.
    expect(await grants(w)).toMatchObject([{ ended_at: null }]);
  });
});
