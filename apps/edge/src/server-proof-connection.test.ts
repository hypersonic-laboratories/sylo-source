// A server a person runs for themselves proves each connection of an app pinned to it (client protocol, capability `server_proof`, rules 1168 and 1169): the
// hello's nonce is kept with the connection, and its `welcome` and every `rekey` carry a proof for it, made with the server's key and checked here by the core
// as the pinned app's own core checks it. Sylo's cloud settles no such capability and sends the bytes it always sent, whatever a hello asks.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ADVERTISED_CAPS, CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeClientFrame } from "@sylo/protocol/client/codec";
import type { HelloFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { USER_ID_HEADER } from "./connect.ts";
import { CLIENT_TAG } from "./hosts.ts";
import type { EdgeEnv } from "./main.ts";
import { Sylo, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, Device } from "./test-device.ts";
import { TEST_SERVER_ORIGIN, type TestServer, testServer } from "./test-server.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

let server: TestServer;
let other: TestServer;

beforeAll(() => {
  server = testServer();
  other = testServer();
});

const cloud = env as unknown as EdgeEnv;

/** Sends the Worker's requests for the backend's address to `backend`, and every other one on as before; undone after each test. */
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}
// staging, so a dev device's chain stands (a production verifier refuses one)
const standalone = (identity: TestServer = server) =>
  ({ ...cloud, BACKEND_URL: TEST_BACKEND_URL, SYLO_ENV: "standalone", STANDALONE_ENVIRONMENT: "staging", ...identity.variables }) as EdgeEnv;

/** An account made on an install pinned to `server`: its genesis names the server, as the pinned app's core writes it. */
function pinnedAccount(): { readonly account: Uint8Array; readonly name: string; readonly heads: readonly Uint8Array[] } {
  const core = SyloCrypto.instantiate(cryptoModule, { environment: "staging", server: server.id });
  const at = Date.now() - 60_000;
  const made = core.createDevDevice().genesis({ at, epochs: ["connectors", "conversation", "core"].map((scope) => ({ scope, epoch: 1, from: at })) });
  const opened = made.ok ? core.openChain({ heads: [made.head], pinned: null }) : made;
  if (!made.ok || !opened.ok) {
    throw new Error("no pinned account");
  }
  return { account: opened.account, name: `${encodeBase64url(opened.account)}.main`, heads: [made.head] };
}

/** The server's own backend, as far as these tests need it: the account's heads, and nothing else. */
function serveHeads(heads: readonly Uint8Array[]): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    if (!request.url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return real(input, init);
    }
    const url = new URL(request.url);
    return url.pathname === "/v1/bundle"
      ? Response.json({ heads: heads.slice(Number(url.searchParams.get("from") ?? "0")).map(encodeBase64url) })
      : Response.json({ error: "not_found" }, { status: 404 });
  });
}

/** A pinned app's core: the connection's nonce, and the check of each frame's proof against it. */
function pinnedApp(account: Uint8Array, pin: Uint8Array = server.id) {
  const core = SyloCrypto.instantiate(cryptoModule, { environment: "staging", server: pin });
  const opened = core.serverConnection({ origin: TEST_SERVER_ORIGIN, account });
  if (!opened.ok) {
    throw new Error(`no connection: ${opened.code}`);
  }
  return {
    nonce: encodeBase64url(opened.nonce),
    /** The core's verdict on a frame's proof, or `missing` for a frame with none. */
    check: (frame: ServerFrame | undefined): string => {
      if ((frame?.type !== "welcome" && frame?.type !== "rekey") || frame.serverProof === undefined || frame.activationKey === undefined) {
        return "missing";
      }
      const verified = opened.connection.verify({
        proof: decodeBase64url(frame.serverProof) ?? new Uint8Array(),
        activationKey: decodeBase64url(frame.activationKey) ?? new Uint8Array(),
      });
      return verified.ok ? "passed" : verified.code;
    },
  };
}

const hello = (members: Partial<HelloFrame> = {}): HelloFrame => ({
  type: "hello",
  minor: CAPS_MINOR,
  afterSeq: 0,
  client: "test/1.0",
  caps: [...ADVERTISED_CAPS],
  ...members,
});
const proving = (nonce: string): Partial<HelloFrame> => ({ caps: [...ADVERTISED_CAPS, "server_proof"], serverNonce: nonce });
const send = (id: string) => encodeClientFrame({ type: "send", clientMessageId: id, text: "Are you there?" });

/** The first frame of `type` a device has been sent, once it came. */
async function first(device: Device, type: "welcome" | "rekey"): Promise<ServerFrame> {
  return (await device.until((frame) => frame.type === type)).frame;
}

/**
 * Runs `test` in the object of a fresh account with a Sylo made for a standalone server's bindings (the runtime's own is the cloud's): each connection is
 * accepted by it, and its frames are handed to it, so nothing reaches the runtime's instance.
 */
async function onStandalone(
  test: (place: {
    readonly account: Uint8Array;
    readonly sylo: () => Sylo;
    readonly wake: () => void;
    readonly open: () => Promise<{ readonly device: Device; readonly take: (text: string) => Promise<void> }>;
  }) => Promise<void>,
  identity: TestServer = server,
): Promise<void> {
  const person = pinnedAccount();
  serveHeads(person.heads);
  const { account } = person;
  await runInDurableObject(syloStub(cloud, person.name), async (_instance, state) => {
    let sylo = new Sylo(state, standalone(identity));
    const open = async () => {
      const before = new Set(state.getWebSockets(CLIENT_TAG));
      const answer = await sylo.fetch(new Request("https://sylo.invalid/connect", { headers: { upgrade: "websocket", [USER_ID_HEADER]: person.name } }));
      if (answer.webSocket === null) {
        throw new Error(`no WebSocket: ${answer.status}`);
      }
      const socket = state.getWebSockets(CLIENT_TAG).find((each) => !before.has(each));
      if (socket === undefined) {
        throw new Error("no accepted socket");
      }
      return { device: new Device(answer.webSocket), take: (text: string) => sylo.webSocketMessage(socket, text) };
    };
    // a new instance on the same storage and sockets, as the runtime makes one when the object wakes from hibernation: a new activation, the attachments kept
    const wake = () => {
      sylo = new Sylo(state, standalone(identity));
    };
    await test({ account, sylo: () => sylo, wake, open });
  });
}

describe("a standalone server's proven connection", { timeout: 30_000 }, () => {
  it("proves its welcome and its rekey for the hello's nonce, this activation and this account, and keeps proving after the object wakes", async () => {
    await onStandalone(async ({ account, open, wake }) => {
      const app = pinnedApp(account);
      const { device, take } = await open();
      await take(encodeClientFrame(hello(proving(app.nonce))));
      const welcome = await first(device, "welcome");
      expect(welcome.type === "welcome" && welcome.caps).toContain("server_proof");
      expect(app.check(welcome)).toBe("passed");
      await take(send("msg-1"));
      const rekey = await first(device, "rekey");
      // the object re-sends its current activation when keys are missing: the latest may come again (crypto objects spec, rule 364)
      expect(app.check(rekey)).toBe("passed");
      wake();
      await take(send("msg-2"));
      const woken = await device.until((frame) => frame.type === "rekey" && frame !== rekey);
      expect(woken.frame.type === "rekey" && woken.frame.activationKey).not.toBe(rekey.type === "rekey" && rekey.activationKey);
      expect(app.check(woken.frame)).toBe("passed");
    });
  });

  it("sends each connection a proof for its own nonce: another connection's app refuses it", async () => {
    await onStandalone(async ({ account, open }) => {
      const mine = pinnedApp(account);
      const theirs = pinnedApp(account);
      const first_ = await open();
      const second = await open();
      await first_.take(encodeClientFrame(hello(proving(mine.nonce))));
      await second.take(encodeClientFrame(hello(proving(theirs.nonce))));
      const [own, others] = [await first(first_.device, "welcome"), await first(second.device, "welcome")];
      expect([mine.check(own), mine.check(others)]).toEqual(["passed", "wrong_challenge"]);
      await first_.take(send("msg-1"));
      const [ownRekey, otherRekey] = [await first(first_.device, "rekey"), await first(second.device, "rekey")];
      expect([mine.check(ownRekey), theirs.check(otherRekey), mine.check(otherRekey)]).toEqual(["passed", "passed", "wrong_challenge"]);
    });
  });

  it("is refused by an app pinned to another server's key, and by one that kept another account", async () => {
    await onStandalone(async ({ account, open }) => {
      const pinnedElsewhere = pinnedApp(account, other.id);
      const forAnother = pinnedApp(new Uint8Array(32).fill(3));
      const a = await open();
      const b = await open();
      await a.take(encodeClientFrame(hello(proving(pinnedElsewhere.nonce))));
      await b.take(encodeClientFrame(hello(proving(forAnother.nonce))));
      expect(pinnedElsewhere.check(await first(a.device, "welcome"))).toBe("server_changed");
      expect(forAnother.check(await first(b.device, "welcome"))).toBe("wrong_account");
    });
  });

  const unproven: readonly (readonly [string, Partial<HelloFrame>])[] = [
    ["names no nonce beside the capability", { caps: [...ADVERTISED_CAPS, "server_proof"] }],
    ["carries a nonce without the capability", { serverNonce: encodeBase64url(new Uint8Array(32).fill(4)) }],
    ["names neither", {}],
    // 43 characters whose last leaves bits over: no spelling of 32 bytes
    ["carries a nonce that isn't 32 bytes in their one spelling", { caps: [...ADVERTISED_CAPS, "server_proof"], serverNonce: `${"A".repeat(42)}B` }],
  ];
  for (const [what, members] of unproven) {
    it(`is not settled for a hello that ${what}: no proof in its welcome or its rekey`, async () => {
      await onStandalone(async ({ open }) => {
        const { device, take } = await open();
        await take(encodeClientFrame(hello(members)));
        const welcome = await first(device, "welcome");
        expect(welcome.type === "welcome" && welcome.caps).not.toContain("server_proof");
        expect(welcome.type === "welcome" && welcome.serverProof).toBeUndefined();
        await take(send("msg-1"));
        const rekey = await first(device, "rekey");
        expect(rekey.type === "rekey" && rekey.serverProof).toBeUndefined();
      });
    });
  }
});

describe("Sylo's cloud", () => {
  it("sends the welcome and the rekey bytes it always sent to a hello that asks for proofs, and settles no server_proof", { timeout: 30_000 }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const plain = await connect(person.name);
    const asking = await connect(person.name);
    plain.send(hello());
    await plain.until((frame) => frame.type === "welcome");
    asking.send(hello(proving(encodeBase64url(new Uint8Array(32).fill(8)))));
    await asking.until((frame) => frame.type === "welcome");
    const [plainWelcome, askingWelcome] = [plain.texts[0], asking.texts[0]];
    expect(askingWelcome).toBe(plainWelcome);
    expect(JSON.parse(plainWelcome ?? "{}")).toMatchObject({ v: 1, type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR });
    expect(JSON.parse(plainWelcome ?? "{}").caps).not.toContain("server_proof");
    expect(Object.keys(JSON.parse(plainWelcome ?? "{}"))).toEqual(["v", "type", "minor", "latestSeq", "activationKey", "serverMinor", "caps"]);
    plain.send({ type: "send", clientMessageId: "msg-1", text: "Are you there?" });
    await plain.until((frame) => frame.type === "rekey");
    await asking.until((frame) => frame.type === "rekey");
    const rekeyOf = (device: Device) => device.texts.find((text) => text.includes('"type":"rekey"'));
    expect(rekeyOf(asking)).toBe(rekeyOf(plain));
    expect(Object.keys(JSON.parse(rekeyOf(plain) ?? "{}"))).toEqual(["v", "type", "activationKey"]);
  });
});
