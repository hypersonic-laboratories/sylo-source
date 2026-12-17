// Production's store builds keep working on whatever edge a release puts there (docs/ops/store-guard.md, "Production's builds"). Apple build 64 speaks
// the client protocol of commit 9668f81, minor 273 with the capabilities its hello names, has production's edge baked in and takes no update, so that edge
// must go on serving it. This replays what a reviewer does on one (open, sign in, chat, a reminder, a web lookup, Personal Info, the
// tabs and the Settings screens) as that client, against the current edge in workerd, and reads every frame it sends back with the codec as it shipped
// (packages/protocol/frozen), not the current one. It runs only where STORE_COMPAT_PRODUCTION is "on" (vitest.config.ts): the gate's run of a push
// to production, while the repository variable is. When a newer build takes this one's place, freeze its commit and point this file at it.

import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type Scripted } from "@sylo/loop/testing";
import type { Frame } from "@sylo/protocol/frozen/9668f81";
import * as frozen from "@sylo/protocol/frozen/9668f81";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { drainTasks } from "./test-device.ts";
import { keysSecret, mintToken, type SessionKey, sessionKey } from "./test-session.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, toolModel: () => undefined, labelModel: () => undefined }));
// The web as the tests' own: one page of results, as a reviewer's "look up how long to boil an egg" finds.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Boiling an egg", url: "https://example.com/egg", snippet: "Medium: 7 minutes." }]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

// What the build says of itself (apps/app/src/core/chat/store.ts at 9668f81, CLIENT_NAME): the app's one name, as no build names itself a store's any more, its
// version, and its marks: the literal line, a Sylo back from a computer, and the words of acting first.
const STORE_CLIENT = "sylo-app/1.0.0+literal+home-back+acts-first";
const WAIT_MS = 15_000;
const TEST_MS = 40_000;

// How the build opens its socket, copied from apps/app/src/core/chat/connection.ts at 9668f81 (lines 20, 24 and 740): it offers [SUBPROTOCOL, BEARER_PREFIX + token]
// and closes a socket whose answered protocol is not SUBPROTOCOL. Written out here on purpose: the edge's own constants are what a change would touch.
const SHIPPED_SUBPROTOCOL = "sylo";
const SHIPPED_BEARER_PREFIX = "sylo.bearer.";
// The barrier the build sends after its hello (packages/protocol/src/client/session.ts at 9668f81, BARRIER_WIRE): not the keepalive's exact text, so the runtime cannot answer it alone and your
// Sylo answers it after everything before it, the sync included.
const SHIPPED_BARRIER = '{"v":1,"type":"ping" }';

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

let signing: SessionKey;
beforeAll(async () => {
  signing = await sessionKey("session-1");
});

/** The Worker as a deployment runs it: it takes the backend's session tokens, signed by `signing`, and nothing else. */
function deployment(): EdgeEnv {
  const { ADMIN_ACCOUNTS: _localOnly, ...shared } = env as unknown as EdgeEnv;
  return { ...shared, SESSION_TOKEN_KEYS: keysSecret(signing) };
}

/** A store build's connection: the frozen codec in both directions, and every text it was sent kept as it came. */
class ShippedDevice {
  readonly #socket: WebSocket;
  /** Every frame received, as the shipped codec read it. */
  readonly frames: Frame[] = [];
  /** Every text received, exactly as it was sent. */
  readonly texts: string[] = [];

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        throw new Error("the edge sent a binary frame to a store build");
      }
      this.texts.push(event.data);
      const decoded = frozen.decodeServerFrame(event.data);
      if (decoded.ok) {
        this.frames.push(decoded.frame);
      }
    });
    socket.accept();
  }

  /** A frame as the build sends it: encoded by the frozen codec from a literal, never by this repository's. */
  send(frame: Frame): void {
    this.#socket.send(frozen.encodeClientFrame(frame));
  }

  /** Waits for `matches` among the frames from `from` on. */
  async until(matches: (frame: Frame) => boolean, from = 0, timeout = WAIT_MS): Promise<Frame> {
    return vi.waitFor(
      () => {
        const found = this.frames.slice(from).find(matches);
        if (found === undefined) {
          throw new Error("not arrived yet");
        }
        return found;
      },
      { timeout },
    );
  }

  /** The frames the object sent before it answered the barrier: everything in answer to what was sent before it. */
  async barrier(): Promise<Frame[]> {
    const from = this.frames.length;
    this.#socket.send(SHIPPED_BARRIER);
    await this.until((frame) => frame.type === "pong" || frame.type === "error", from);
    const answered = this.frames.slice(from);
    const refused = answered.find((frame) => frame.type === "error");
    if (refused !== undefined && !answered.some((frame) => frame.type === "pong")) {
      // The object refused something it was sent and is not going to answer the barrier: say what.
      throw new Error(`the edge answered the store build with an error: ${String(refused.code)} ${String(refused.detail ?? "")}`);
    }
    return answered;
  }
}

function accountOf(person: TestPerson): string {
  return person.name.slice(0, person.name.lastIndexOf("."));
}

/**
 * The build's connection through the Worker's own /connect: the upgrade offers the shipped subprotocol and a session token signed as the backend signs one for this
 * person's account, and the Worker checks the token, names the Sylo and hands the socket to it. Nothing here reaches the object by its name or its headers.
 */
async function connectLikeTheBuild(person: TestPerson, token?: string): Promise<{ response: Response; device?: ShippedDevice }> {
  const bearer = token ?? (await mintToken(signing, { acct: accountOf(person), dev: undefined }));
  const request = new Request("https://edge.example.com/connect", {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `${SHIPPED_SUBPROTOCOL}, ${SHIPPED_BEARER_PREFIX}${bearer}` },
  });
  const response = await worker.fetch(request, deployment());
  if (response.webSocket === null) {
    return { response };
  }
  onTestFinished(() => drainTasks(person.name));
  return { response, device: new ShippedDevice(response.webSocket) };
}

// The capabilities the build says: every one it has code for, but `signin_answers`, which only a device that can answer says
// (packages/protocol/src/client/session.ts at 9668f81, #helloCaps).
const shippedCaps = (answers: boolean): string[] => frozen.ADVERTISED_CAPS.filter((name) => answers || name !== "signin_answers");

/**
 * The hello a build sends (session.ts connected() at 9668f81): its minor, afterSeq, client name, the device's zone when it knows one, its locale and its
 * capabilities.
 */
function hello(zone: string | null, answers = true): Frame {
  return {
    type: "hello",
    minor: frozen.PROTOCOL_MINOR,
    afterSeq: 0,
    client: STORE_CLIENT,
    ...(zone === null ? {} : { zone }),
    locale: "en-US",
    caps: shippedCaps(answers),
  };
}

/** A reviewer's device as the build speaks: through the Worker, hello at the shipped minor, its session and the name for its Sylo, as after the first launch. */
async function open(zone: string | null = "Europe/Paris", answers = true): Promise<{ person: TestPerson; device: ShippedDevice; first: Frame[] }> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const { response, device } = await connectLikeTheBuild(person);
  expect(response.status).toBe(101);
  // The build closes a socket the edge did not answer with the subprotocol it offered.
  expect(response.headers.get("sec-websocket-protocol")).toBe(SHIPPED_SUBPROTOCOL);
  if (device === undefined) {
    throw new Error("no connection");
  }
  device.send(hello(zone, answers));
  const first = await device.barrier();
  const welcome = first.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = typeof welcome?.activationKey === "string" ? welcome.activationKey : undefined;
  if (key === undefined) {
    throw new Error("the edge sent the store build no activation key");
  }
  // The session intent is made by this repository's crypto (the format of the sealed object is not pinned here); the frame that carries it is the build's own, with
  // exactly the members apps/app/src/core/device/app-device.ts at 9668f81 sends.
  const { intent, sealedKeys } = person.session(key);
  device.send({ type: "session", intent, sealedKeys });
  await device.barrier();
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  return { person, device, first };
}

/** Every text the device was sent, read by the codec the build shipped: any the build would refuse, and any error frame, is listed. */
function refusedByShippedClient(device: ShippedDevice): string[] {
  const refused: string[] = [];
  for (const text of device.texts) {
    const decoded = frozen.decodeServerFrame(text);
    if (!decoded.ok) {
      refused.push(`${decoded.code}: ${text.slice(0, 120)}`);
    } else if (decoded.frame.type === "error") {
      refused.push(`error ${String(decoded.frame.code)}: ${String(decoded.frame.detail ?? "")}`.slice(0, 160));
    }
  }
  return refused;
}

let sends = 0;

/** One message, answered by `script` and then "End n.", as a reviewer's chat turn. */
async function turn(device: ShippedDevice, text: string, script: Scripted[]): Promise<string[]> {
  sends += 1;
  const end = `End ${sends}.`;
  const model = readingModel((_results, call) => script[call - 1] ?? { text: [end] });
  wire.model = model.streamFn;
  device.send({ type: "send", clientMessageId: `m-${sends}`, text });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && typeof frame.text === "string" && frame.text.includes(end));
  const last = model.calls.at(-1)?.messages ?? [];
  return last.flatMap((message) => (message.role === "toolResult" ? [message.content.map((part) => (part.type === "text" ? part.text : "")).join("")] : []));
}

const clockIn = (ahead: number): string => new Date(Date.now() + ahead).toISOString().slice(0, 16);

describe("the store builds' protocol, as shipped", () => {
  it("is the one the builds were made from, and the edge still serves it", () => {
    expect(frozen.PROTOCOL_VERSION).toBe("1.273");
    expect(frozen.PROTOCOL_MINOR).toBe(273);
    expect(shippedCaps(true)).toHaveLength(120);
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(frozen.PROTOCOL_MINOR);
  });

  it("opens through the Worker's connect at the shipped minor, whether or not the device knows its zone: the welcome and the first sync read cleanly", {
    timeout: TEST_MS,
  }, async () => {
    // The build leaves `zone` out of its hello when it has none to name, and after a hello its Sylo refused (session.ts #helloZone at 9668f81): both are the build.
    // Its `signin_answers` is said only by a device that can answer: both are the build too.
    for (const [zone, answers] of [
      ["Europe/Paris", true],
      [null, false],
    ] as const) {
      const { device, first } = await open(zone, answers);
      expect(first.some((frame) => frame.type === "welcome")).toBe(true);
      expect(refusedByShippedClient(device)).toEqual([]);
    }
  });

  it("is let in only by the Worker's token check, and only on the subprotocol the build offers", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    const stranger = await sessionKey("session-1");
    const forged = await mintToken(stranger, { acct: accountOf(person), dev: undefined });
    expect((await connectLikeTheBuild(person, forged)).response.status).toBe(401);
    const request = (protocols: string) =>
      worker.fetch(new Request("https://edge.example.com/connect", { headers: { upgrade: "websocket", "sec-websocket-protocol": protocols } }), deployment());
    const token = await mintToken(signing, { acct: accountOf(person), dev: undefined });
    expect((await request(`${SHIPPED_SUBPROTOCOL}.v2, ${SHIPPED_BEARER_PREFIX}${token}`)).status).toBe(400);
    expect((await request(SHIPPED_SUBPROTOCOL)).status).toBe(401);
  });
});

describe("a reviewer's session on a store build", () => {
  it("chats: a reply to a plain question reads cleanly", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    await turn(device, "What is the weather in Paris", []);
    expect(refusedByShippedClient(device)).toEqual([]);
  });

  it("sets a reminder from the chat and lists it in Tasks", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    const set = `sylo remind add --text 'Call Sam' --at ${clockIn(2 * 3_600_000)} --zone UTC`;
    const results = await turn(device, "Remind me to call Sam tomorrow at 9", [{ commands: [set] }]);
    expect(results.join("\n")).not.toMatch(/error/i);
    await device.barrier();
    await vi.waitFor(() => expect(device.frames.some((frame) => frame.type === "reminders" || frame.type === "todos")).toBe(true), { timeout: WAIT_MS });
    expect(refusedByShippedClient(device)).toEqual([]);
  });

  it("looks something up on the web and answers from it", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    const results = await turn(device, "Look up how long to boil an egg", [{ commands: ['sylo web search --query "how long to boil an egg"'] }]);
    expect(results.join("\n")).toContain("Medium: 7 minutes.");
    expect(refusedByShippedClient(device)).toEqual([]);
  });

  it("keeps Personal Info and reads it back", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    await turn(device, "my work email is ana@example.com, keep it", [{ commands: ['sylo details add --type email --value "ana@example.com" --label Work'] }]);
    device.send({ type: "details_get", opId: "read-1" });
    const answer = await device.until((frame) => frame.type === "details" && frame.opId === "read-1");
    const details = Array.isArray(answer.details) ? (answer.details as readonly { readonly value?: unknown }[]) : [];
    expect(details.map((detail) => detail.value)).toEqual(["ana@example.com"]);
    expect(refusedByShippedClient(device)).toEqual([]);
  });

  it("opens every tab and Settings screen the build reaches, each answered in a frame the build knows", { timeout: TEST_MS }, async () => {
    const { device } = await open();
    // What the build asks for as its screens open: Mepedia (notes, pages, sources), Tasks, Feed, Ideas, Library (files, artifacts), Settings (usage, devices,
    // Personal Info, the model, routines, journal and activity). Each is answered with a frame of its own, never an error.
    const asked: [Frame, string][] = [
      [{ type: "notes_list", requestId: "s-notes" }, "notes_page"],
      [{ type: "pages_list", requestId: "s-pages" }, "pages_page"],
      [{ type: "sources_list", requestId: "s-sources" }, "sources_page"],
      [{ type: "feed_list", requestId: "s-feed" }, "feed_page"],
      [{ type: "ideas_list", requestId: "s-ideas" }, "ideas"],
      [{ type: "files_list", requestId: "s-files" }, "files_page"],
      [{ type: "artifacts_list", requestId: "s-artifacts" }, "artifacts_page"],
      [{ type: "details_get", opId: "s-details" }, "details"],
      [{ type: "usage_get", requestId: "s-usage" }, "usage"],
      [{ type: "sparks_get", requestId: "s-sparks" }, "sparks"],
      [{ type: "journal_list", opId: "s-journal" }, "journal_page"],
      [{ type: "activity_list", opId: "s-activity" }, "activity_page"],
      [{ type: "browser_tasks_get", opId: "s-browser" }, "browser_tasks"],
      [{ type: "know_how_get", opId: "s-know" }, "know_how"],
      [{ type: "chats_get", limit: 30 }, "chats_page"],
      [{ type: "locked_list", requestId: "s-locked" }, "locked_page"],
    ];
    const missing: string[] = [];
    for (const [frame, answer] of asked) {
      const from = device.frames.length;
      device.send(frame);
      try {
        await vi.waitFor(
          () => {
            if (!device.frames.slice(from).some((arrived) => arrived.type === answer)) {
              throw new Error("not yet");
            }
          },
          { timeout: 5000 },
        );
      } catch {
        missing.push(
          `${frame.type} was not answered with ${answer}, but with ${device.frames
            .slice(from)
            .map((arrived) => arrived.type)
            .join(",")}`,
        );
      }
    }
    expect(missing).toEqual([]);
    expect(refusedByShippedClient(device)).toEqual([]);
  });
});
