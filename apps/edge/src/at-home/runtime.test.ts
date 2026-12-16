// What pays for a home's paid call (the home spec, rule 26), as the runtime chooses it per call: a routine's run under the release its
// computer's keeper made pays with that release's home receipt and its routine, for a turn and a token's renewal alike, and nothing pays for
// what only a person connected may ask (transcription, a code's exchange) while no channel is open. And which of the agent's notices change anything.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { HOME_RECEIPTS } from "../keyrelease.ts";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { dump } from "../test-package.ts";
import { HeldMail } from "./mailbox.ts";
import { HomeRuntime, type RuntimeHost } from "./runtime.ts";

const HOUR = 3_600_000;

function bytes(text: string): Uint8Array {
  return decodeBase64url(text) ?? new Uint8Array();
}

function ok<T extends { readonly ok: boolean }>(outcome: T): Extract<T, { readonly ok: true }> {
  if (!outcome.ok) {
    throw new Error(`refused: ${JSON.stringify(outcome)}`);
  }
  return outcome as Extract<T, { readonly ok: true }>;
}

/** What a runtime over `keys` takes from its object, with nothing bound: no keeper, no edge, so nothing it asks leaves. */
function hostOver(keys: SyloKeys, heads: readonly Uint8Array[]): RuntimeHost {
  const nothing = () => undefined;
  return {
    env: {},
    keys,
    heads: async () => heads,
    log: nothing,
    now: () => Date.now(),
    version: "0",
    storageVersion: 1,
    cancelled: () => [],
    release: async () => ({ ok: false, code: "unavailable" }),
    link: async () => ({ ok: false, code: "unavailable" }),
    accept: async () => undefined,
    answer: () => false,
    take: async () => undefined,
    oneTurn: async () => "unavailable",
    checkItem: async () => undefined,
    openItem: nothing,
    admit: async () => "invalid",
    quiet: () => true,
    seal: nothing,
    spent: nothing,
    connectCode: async () => undefined,
    ledger: () => undefined,
    homeState: nothing,
    holding: () => false,
    leaving: () => false,
    takeTail: async () => ({ package: "AAAAAAAAAAAAAAAAAAAAAA", refused: "not_moving" }),
    takeBox: async () => ({ refused: "no_box" }),
    restart: nothing,
    awaitingTail: () => false,
    notHome: () => undefined,
    noTail: nothing,
  };
}

/** A runtime over `keys` with nothing bound. */
function runtimeOver(keys: SyloKeys, heads: readonly Uint8Array[]): HomeRuntime {
  return new HomeRuntime(hostOver(keys, heads));
}

describe("the authority a home's call carries", () => {
  it("is a routine's home receipt and its routine for the run's turn and a token's renewal, and none for a person's own asks", async () => {
    const person = new TestPerson();
    const { device, crypto: core, account } = person;
    const now = Date.now();
    const id = device.info().id;
    const statement = ok(device.sign("home", { account, prev: person.chain.last().head, seq: 1, to: id, at: now - HOUR }, "passcode")).signed;
    const home = ok(device.signHomeHead({ chain: person.chain, statement, home: id, at: now - HOUR })).head;
    ok(person.chain.extend(home));
    const heads = [...person.heads, home];
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", account, state.storage);
      expect(await keys.loadChain(async () => heads)).toBe(true);
      const runtime = runtimeOver(keys, heads);
      expect(runtime.authority("turn")).toBeUndefined();

      const routine = person.routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      const scopes = ok(device.homeReleaseScopes({ chain: person.chain, intent: routine.bytes })).scopes;
      const activation = bytes(keys.activationKey);
      const members = {
        account,
        bundle: person.chain.last().head,
        seq: 1,
        intent: routine.id,
        aud: ok(core.decodeObject("activation-key", activation)).id,
        scopes: scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
        due: now,
        at: now,
      };
      const receipt = ok(device.sign("home-receipt", members, "background")).signed;
      const receiptId = ok(core.decodeObject("home-receipt", receipt)).id;
      const release = ok(device.sealHomeRelease({ chain: person.chain, activationKey: activation, receipt: receiptId, scopes })).release;
      ok(keys.openRelease({ receipt, release, intent: routine.bytes, keySet: HOME_RECEIPTS }));

      const paid = { receipt: encodeBase64url(receipt), routine: encodeBase64url(routine.bytes) };
      expect(runtime.authority("turn")).toEqual(paid);
      expect(runtime.authority("background")).toEqual(paid);
      expect(runtime.authority("oauth_token")).toEqual(paid);
      // A voice message, a Connect Link and a revocation wait for the person.
      expect(runtime.authority("transcription")).toBeUndefined();
      expect(runtime.authority("composio_link")).toBeUndefined();
      expect(runtime.authority("oauth_revoke")).toBeUndefined();
      runtime.stop();
    });
  });
});

describe("the mailbox at home", () => {
  it("keeps nothing of a held item in the object's storage, so no package carries one: the relay holds it until the receipt", async () => {
    const person = new TestPerson();
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      expect(await keys.loadChain(async () => person.heads)).toBe(true);
      const before = dump(state.storage);
      const mail = new HeldMail(keys);
      const routine = person.routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      const item = { clientMessageId: "held-1", at: Date.now(), item: new Uint8Array([1]), intent: routine.bytes, keys: new Uint8Array([2]) };
      expect(mail.take(item)).toBe("taken");
      mail.spend(new Uint8Array(32).fill(4));
      expect(mail.held().map((each) => each.clientMessageId)).toEqual(["held-1"]);
      expect(dump(state.storage)).toEqual(before);
      // Another account's item is refused, as the relay is told.
      const other = new TestPerson().routineIntent({ schedule: { tz: "UTC", at: [480] }, scopes: ["core"] });
      expect(mail.take({ ...item, clientMessageId: "held-2", intent: other.bytes })).toBe("wrong_account");
      mail.clear();
      expect(mail.held()).toEqual([]);
    });
  });
});

describe("the agent's start notice", () => {
  it("changes something only when the timers or the tunnel start, not with each health check that finds them running", async () => {
    const person = new TestPerson();
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const tried: string[] = [];
      // A relay out of reach: each tunnel is refused, and the next waits for its retry.
      const edge = {
        fetch: async (input: RequestInfo | URL) => {
          tried.push(String(input));
          return new Response(null, { status: 503 });
        },
      };
      const runtime = new HomeRuntime({
        ...hostOver(keys, person.heads),
        env: { HOME_EDGE: edge as unknown as Fetcher, HOME_EDGE_ORIGIN: "https://edge.example.invalid" },
      });
      expect(runtime.notice("start")).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(tried).toHaveLength(1);
      expect(runtime.notice("start")).toBe(false);
      expect(runtime.notice("start")).toBe(false);
      expect(tried).toHaveLength(1);
      // Asleep, nothing runs: the next start starts it all again.
      expect(runtime.notice("sleep")).toBe(true);
      expect(runtime.notice("start")).toBe(true);
      expect(runtime.notice("wake")).toBe(true);
      runtime.stop();
    });
  });
});

/** One tunnel the runtime opened to the relay the test plays: what the runtime sent on it. */
interface Opened {
  readonly socket: WebSocket;
  readonly sent: (Record<string, unknown> & { readonly type: string })[];
}

/** The relay: each tunnel the runtime opens, said hello to at once. */
function relayOf(): { readonly edge: Fetcher; readonly tunnels: Opened[]; say(socket: WebSocket, frame: Record<string, unknown>): void } {
  const tunnels: Opened[] = [];
  const say = (socket: WebSocket, frame: Record<string, unknown>) => socket.send(JSON.stringify({ v: 1, ...frame }));
  const edge = {
    fetch: async (): Promise<Response> => {
      const pair = new WebSocketPair();
      const [runtime, relay] = [pair[0], pair[1]];
      relay.accept();
      const opened: Opened = { socket: relay, sent: [] };
      tunnels.push(opened);
      relay.addEventListener("message", (event) => {
        opened.sent.push(JSON.parse(String(event.data)) as Opened["sent"][number]);
      });
      relay.addEventListener("close", (event) => relay.close(event.code, "closed"));
      queueMicrotask(() => say(relay, { type: "relay_hello", minor: 28, challenge: encodeBase64url(new Uint8Array(32).fill(1)), time: Date.now() }));
      return new Response(null, { status: 101, webSocket: runtime, headers: { "Sec-WebSocket-Protocol": "sylo.home" } });
    },
  } as unknown as Fetcher;
  return { edge, tunnels, say };
}

async function until(test: () => boolean, what: string, ms = 5000): Promise<void> {
  for (const started = Date.now(); !test(); ) {
    if (Date.now() - started > ms) {
      throw new Error(`waited ${ms} ms for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** The device the ticket a `home_hello` carries names. */
function deviceNamed(keys: SyloKeys, hello: Record<string, unknown> | undefined): Uint8Array | undefined {
  if (typeof hello?.ticket !== "string") {
    return undefined;
  }
  const decoded = keys.decodeObject("home-ticket", bytes(hello.ticket));
  const named = decoded.ok ? decoded.object.device : undefined;
  return named instanceof Uint8Array ? named : undefined;
}

describe("the relay's not_the_home after a rotation made on this computer", () => {
  /**
   * A home whose runtime's tunnel is open, its keeper played by the test: each ticket it signs names `names.device`. `rotate` has the object
   * pin a rotation head naming `home` as the home, as the person's own rotation on this computer does under the kept device's new id.
   */
  async function homeOpen(
    run: (home: {
      readonly runtime: HomeRuntime;
      readonly relay: ReturnType<typeof relayOf>;
      readonly names: { device: Uint8Array };
      readonly tickets: () => number;
      readonly rotate: (home: Uint8Array) => void;
      readonly ticketIn: (hello: Record<string, unknown> | undefined) => Uint8Array | undefined;
    }) => Promise<void>,
  ): Promise<void> {
    const person = new TestPerson();
    const { device, account } = person;
    const now = Date.now();
    const id = device.info().id;
    const statement = ok(device.sign("home", { account, prev: person.chain.last().head, seq: 1, to: id, at: now - HOUR }, "passcode")).signed;
    const head = ok(device.signHomeHead({ chain: person.chain, statement, home: id, at: now - HOUR })).head;
    ok(person.chain.extend(head));
    const heads = [...person.heads, head];
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_, state) => {
      const keys = new SyloKeys(cryptoModule, "local", account, state.storage);
      expect(await keys.loadChain(async () => heads)).toBe(true);
      const names = { device: id };
      let tickets = 0;
      const keeper = {
        fetch: async (input: RequestInfo | URL): Promise<Response> => {
          const path = new URL(String(input)).pathname;
          if (path === "/ticket") {
            tickets += 1;
            const members = {
              account,
              bundle: person.chain.last().head,
              device: names.device,
              activation: keys.activationKeyObject,
              key: keys.channelKey(),
              at: Date.now(),
              exp: Date.now() + HOUR,
            };
            return Response.json({ ticket: encodeBase64url(ok(device.sign("home-ticket", members, "background")).signed) });
          }
          if (path === "/tunnel-proof") {
            return Response.json({ proof: encodeBase64url(new Uint8Array(64).fill(3)) });
          }
          return Response.json({});
        },
      } as unknown as Fetcher;
      const relay = relayOf();
      const runtime = new HomeRuntime({
        ...hostOver(keys, heads),
        env: { HOME_EDGE: relay.edge, HOME_EDGE_ORIGIN: "https://edge.example.invalid", HOME_KEEPER: keeper },
      });
      runtime.notice("start");
      await until(() => relay.tunnels[0]?.sent.some((frame) => frame.type === "home_hello") === true, "the hello");
      const first = relay.tunnels[0];
      if (first === undefined) {
        throw new Error("no tunnel");
      }
      relay.say(first.socket, { type: "relay_welcome", minor: 28, state: "starting", mailbox: 0, route: "relay-route", time: Date.now() });
      await until(() => runtime.online, "the welcome");
      const rotate = (home: Uint8Array) => {
        // The object pinned the rotation head: its chain names `home` (`SyloKeys.home`), and the runtime is told, as the object tells it.
        Object.defineProperty(keys, "home", { value: () => home });
        runtime.rotated();
      };
      const ticketIn = (hello: Record<string, unknown> | undefined) => deviceNamed(keys, hello);
      try {
        await run({ runtime, relay, names, tickets: () => tickets, rotate, ticketIn });
      } finally {
        runtime.stop();
      }
    });
  }

  it("asks the keeper for a new ticket and, when it names the home the head names, opens the next tunnel at once with it", async () => {
    await homeOpen(async ({ relay, names, tickets, rotate, ticketIn }) => {
      const kept = crypto.getRandomValues(new Uint8Array(16));
      rotate(kept);
      // The keeper pinned the same head: its tickets name the kept device's new id.
      names.device = kept;
      const asked = tickets();
      const first = relay.tunnels[0];
      relay.say(first?.socket as WebSocket, { type: "relay_error", code: "not_the_home" });
      await until(() => relay.tunnels.length === 2 && relay.tunnels[1]?.sent.some((frame) => frame.type === "home_hello") === true, "the next tunnel");
      expect(tickets()).toBeGreaterThan(asked);
      expect(ticketIn(relay.tunnels[1]?.sent.find((frame) => frame.type === "home_hello"))).toEqual(kept);
    });
  });

  it("does the same when the relay's refusal comes before the object pinned the head", async () => {
    await homeOpen(async ({ runtime, relay, names, rotate, ticketIn }) => {
      relay.say(relay.tunnels[0]?.socket as WebSocket, { type: "relay_error", code: "not_the_home" });
      await until(() => !runtime.online, "the refusal");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(relay.tunnels).toHaveLength(1);
      const kept = crypto.getRandomValues(new Uint8Array(16));
      names.device = kept;
      rotate(kept);
      await until(() => relay.tunnels.length === 2 && relay.tunnels[1]?.sent.some((frame) => frame.type === "home_hello") === true, "the next tunnel");
      expect(ticketIn(relay.tunnels[1]?.sent.find((frame) => frame.type === "home_hello"))).toEqual(kept);
    });
  });

  it("stays held when the keeper's ticket names another device, and a plain not_the_home asks for nothing", async () => {
    await homeOpen(async ({ relay, names, tickets, rotate }) => {
      rotate(crypto.getRandomValues(new Uint8Array(16)));
      // The keeper's chain names another computer (or it hasn't the head yet): its ticket isn't the home's, and the hold stands.
      names.device = crypto.getRandomValues(new Uint8Array(16));
      const asked = tickets();
      relay.say(relay.tunnels[0]?.socket as WebSocket, { type: "relay_error", code: "not_the_home" });
      await until(() => tickets() > asked, "the ticket asked for");
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(relay.tunnels).toHaveLength(1);
    });
    await homeOpen(async ({ relay, tickets }) => {
      // No rotation pinned: the relay's refusal holds the tunnel as ever, and the keeper is asked nothing for it.
      const asked = tickets();
      relay.say(relay.tunnels[0]?.socket as WebSocket, { type: "relay_error", code: "not_the_home" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(tickets()).toBe(asked);
      expect(relay.tunnels).toHaveLength(1);
    });
  });
});
