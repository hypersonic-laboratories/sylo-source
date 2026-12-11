// Whether a client's connection to a sealed Sylo is proven, and the watch that logs how long each goes unproven and what waiting for its proof would have
// held, in workerd. The watch changes nothing a connection is sent or takes: a whole exchange is answered frame for frame as before it.
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { isCode, isFieldName } from "@sylo/diagnostics/fields";
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { CLIENT_PROOF_WAIT_MS, ProofWatch, UNPROVEN_BYTES, UNPROVEN_FRAMES } from "./client-proof.ts";
import { BACK_KEY } from "./home/back.ts";
import { CLIENT_TAG } from "./hosts.ts";
import {
  acceptedAtOf,
  addSigner,
  bindToKept,
  helloClientOf,
  isProven,
  setAccepted,
  setAwaitingSync,
  setCaps,
  setHelloClient,
  setHidden,
  setPhase,
  signersOf,
} from "./sockets.ts";
import { SERVER_MINOR, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined, toolModel: () => undefined }));

afterEach(() => {
  model.streamFn = undefined;
  vi.restoreAllMocks();
});

const TEST_MS = 30_000;
const HOUR = 3_600_000;
const DEVICE = "d".repeat(22);
const KEY = "k".repeat(43);

/** A socket that keeps its attachment as a hibernating one does: serialized out and read back as a copy. */
function hibernating(): WebSocket {
  let kept: unknown;
  return {
    serializeAttachment(value: unknown) {
      kept = JSON.parse(JSON.stringify(value));
    },
    deserializeAttachment: () => (kept === undefined ? null : JSON.parse(JSON.stringify(kept))),
  } as unknown as WebSocket;
}

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome");
  const key = found?.type === "welcome" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** Each line of `event` written to Workers Logs since `spy` began, as written. */
function linesOf(spy: MockInstance, event: string): Record<string, unknown>[] {
  return spy.mock.calls.flatMap((call) => {
    const text = String(call[0]);
    if (!text.includes(`"${event}"`)) {
      return [];
    }
    const line = JSON.parse(text) as Record<string, unknown>;
    return line.event === event ? [line] : [];
  });
}

/** Waits for `count` lines of `event`, then for a moment more, and gives them: none came after them. */
async function awaitLines(spy: MockInstance, event: string, count: number): Promise<Record<string, unknown>[]> {
  await vi.waitFor(() => expect(linesOf(spy, event).length).toBeGreaterThanOrEqual(count), { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  return linesOf(spy, event);
}

/** Where the hourly upkeep keeps when the last client left (`MemoryUpkeep`). */
const UPKEEP_LEFT = "upkeep.left";
/** The session notices' key in the object's storage: which devices read `notice_session` (`SessionNoticeDevices`). */
const NOTICE_SESSION = "notice.session";

/** What a session leaves in `name`'s object: the move back's record, each connection's signers, the device list's last-seen rows, the notice setting. */
function recordOf(name: string): Promise<{ record: { stage: string } | undefined; signers: (readonly string[])[]; seen: number; notice: boolean }> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => ({
    record: state.storage.kv.get<{ stage: string }>(BACK_KEY),
    signers: state.getWebSockets(CLIENT_TAG).map((socket) => signersOf(socket)),
    seen: state.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM device_seen").one().n,
    notice: state.storage.kv.get(NOTICE_SESSION) !== undefined,
  }));
}

/** Every field a name the field rule takes, and every value a number, a flag or a code: nothing a person wrote. */
function expectContentFree(line: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(line)) {
    expect(isFieldName(name), name).toBe(true);
    expect(typeof value === "number" || typeof value === "boolean" || isCode(value), name).toBe(true);
  }
}

const types = (frames: readonly ServerFrame[]): string[] => frames.map((frame) => (frame.type === "presence" ? `presence:${frame.state}` : frame.type));

describe("whether a client's connection is proven", () => {
  it("on a sealed Sylo: not until a device's signer is in its attachment, and then through every later write and a rotation that keeps its key", () => {
    const socket = hibernating();
    setAccepted(socket, "client", SERVER_MINOR, { kind: "phone" });
    expect(isProven(socket, "sealed")).toBe(false);
    setAwaitingSync(socket, 0, 112);
    setCaps(socket, ["tapped"]);
    expect(isProven(socket, "sealed")).toBe(false);
    addSigner(socket, DEVICE, KEY);
    expect(isProven(socket, "sealed")).toBe(true);
    setPhase(socket, "open");
    setHidden(socket, 1);
    expect(isProven(socket, "sealed")).toBe(true);
    expect(bindToKept(socket, [KEY], "n".repeat(22))).toBe(true);
    expect(isProven(socket, "sealed")).toBe(true);
  });

  it("on a Sylo that keeps nothing sealed: from its accept, as a session there is dropped", () => {
    const socket = hibernating();
    setAccepted(socket, "client", SERVER_MINOR);
    expect(isProven(socket, "plaintext")).toBe(true);
  });

  it("is not judged of a companion's, a host's or a vault's connection, each of which proves itself its own way", () => {
    for (const role of ["companion", "host", "vault"] as const) {
      const socket = hibernating();
      setAccepted(socket, role, SERVER_MINOR, role === "companion" ? { grant: "G".repeat(43) } : {});
      expect(isProven(socket, "sealed"), role).toBe(true);
    }
  });

  it("keeps when a client's connection was accepted through every later write, and keeps it of no other's", () => {
    const before = Date.now();
    const socket = hibernating();
    setAccepted(socket, "client", SERVER_MINOR);
    const at = acceptedAtOf(socket);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
    setAwaitingSync(socket, 3, 112);
    setHelloClient(socket, "app");
    addSigner(socket, DEVICE);
    setPhase(socket, "open");
    expect(acceptedAtOf(socket)).toBe(at);
    for (const role of ["companion", "host", "vault"] as const) {
      const other = hibernating();
      setAccepted(other, role, SERVER_MINOR);
      expect(acceptedAtOf(other), role).toBeUndefined();
    }
    const written = hibernating();
    written.serializeAttachment({ phase: "open", role: "client", minor: 112, acceptedAt: -1, helloClient: "a person's words" });
    expect(acceptedAtOf(written)).toBeUndefined();
  });
});

describe("the watch of one unproven connection", () => {
  /** A watch on its own clock, and a client's connection it watches from its accept, with the lines it logs. */
  function watched(kind?: "phone"): { watch: ProofWatch; socket: WebSocket; lines: Record<string, unknown>[]; clock: { now: number } } {
    const lines: Record<string, unknown>[] = [];
    const socket = hibernating();
    setAccepted(socket, "client", SERVER_MINOR, kind === undefined ? {} : { kind });
    const clock = { now: acceptedAtOf(socket) ?? 0 };
    const watch = new ProofWatch({ now: () => clock.now, log: (event, fields) => lines.push({ event, ...fields }) });
    watch.begin(socket, "accept");
    return { watch, socket, lines, clock };
  }

  it("counts what it sends by type, leaving out what it would be answered, and ends past the deadline as one waiting would have been closed", () => {
    const { watch, socket, lines, clock } = watched("phone");
    watch.frame(socket, "hello", '{"v":1,"type":"hello"}');
    setAwaitingSync(socket, 0, 112);
    watch.hello(socket, "app");
    for (const type of ["ping", "heads_get", "session", "send", "send", "data_open", "send", "notes_list", "stop", "data_open", "session"]) {
      watch.frame(socket, type, `{"v":1,"type":"${type}"}`);
    }
    watch.refused(socket, "expired");
    watch.sent(socket);
    watch.sent(socket);
    clock.now += CLIENT_PROOF_WAIT_MS;
    watch.ended(socket, "client");
    expect(lines).toEqual([
      {
        event: "client.unproven_end",
        ms: CLIENT_PROOF_WAIT_MS,
        kind: "phone",
        client: "app",
        store: false,
        minor: 112,
        frames: 7,
        f_send: 3,
        f_data_open: 2,
        f_notes_list: 1,
        would_close: "deadline",
        woke: false,
        hello: true,
        sessions: 2,
        refused: "expired",
        by: "client",
        synced: false,
        fanout: 2,
      },
    ]);
    expectContentFree(lines[0] ?? {});
  });

  it("says what it sent would have closed it first: more than 128 frames, or more than 256 KiB, before the deadline", () => {
    const ends = (send: (watch: ProofWatch, socket: WebSocket, clock: { now: number }) => void): unknown => {
      const { watch, socket, lines, clock } = watched();
      send(watch, socket, clock);
      clock.now += CLIENT_PROOF_WAIT_MS - 1;
      watch.ended(socket, "client");
      return lines[0]?.would_close;
    };
    const frames = (count: number) => (watch: ProofWatch, socket: WebSocket) => {
      for (let sent = 0; sent < count; sent += 1) {
        watch.frame(socket, "send", "x");
      }
    };
    expect(ends(frames(UNPROVEN_FRAMES))).toBe("none");
    expect(ends(frames(UNPROVEN_FRAMES + 1))).toBe("overflow");
    expect(ends((watch, socket) => watch.frame(socket, "send", "x".repeat(UNPROVEN_BYTES)))).toBe("none");
    expect(ends((watch, socket) => watch.frame(socket, "send", "é".repeat(UNPROVEN_BYTES / 2 + 1)))).toBe("overflow");
    expect(ends((watch, socket) => watch.frame(socket, "attach_put", new ArrayBuffer(UNPROVEN_BYTES + 1)))).toBe("overflow");
    // Past the deadline first, the deadline is what would have closed it.
    expect(
      ends((watch, socket, clock) => {
        clock.now += CLIENT_PROOF_WAIT_MS;
        frames(UNPROVEN_FRAMES + 1)(watch, socket);
      }),
    ).toBe("deadline");
  });

  it("logs its proof once, with how long it took and what it sent before it, and counts nothing after", () => {
    const { watch, socket, lines, clock } = watched();
    setAwaitingSync(socket, 0, 112);
    watch.hello(socket, "terminal");
    watch.frame(socket, "notes_list", "x");
    clock.now += 1200;
    watch.proved(socket, { via: "session", warm: true });
    watch.frame(socket, "send", "x");
    watch.sent(socket);
    watch.refused(socket, "expired");
    expect(lines).toEqual([
      {
        event: "client.proof",
        ms: 1200,
        kind: "none",
        client: "terminal",
        store: false,
        minor: 112,
        frames: 1,
        f_notes_list: 1,
        would_close: "none",
        woke: false,
        via: "session",
        warm: true,
      },
    ]);
    expectContentFree(lines[0] ?? {});
    const late = watched();
    late.clock.now += CLIENT_PROOF_WAIT_MS + 1;
    late.watch.proved(late.socket, { via: "session", warm: false });
    expect(late.lines[0]).toMatchObject({ would_close: "deadline", ms: CLIENT_PROOF_WAIT_MS + 1, minor: undefined, client: "none" });
  });

  it("says its counts start at a wake, and a store build's hello", () => {
    const lines: Record<string, unknown>[] = [];
    const watch = new ProofWatch({ log: (event, fields) => lines.push({ event, ...fields }) });
    const socket = hibernating();
    setAccepted(socket, "client", SERVER_MINOR);
    setAwaitingSync(socket, 0, 112);
    // The hello before the wake kept its client in the attachment.
    setHelloClient(socket, "store");
    watch.begin(socket, "wake");
    watch.frame(socket, "send", "x");
    watch.ended(socket, "server");
    expect(lines[0]).toMatchObject({ woke: true, client: "store", store: true, frames: 1, f_send: 1, by: "server", hello: true });
  });

  it("logs a proof at its accept, through a home channel, with nothing counted and no wake", () => {
    const lines: Record<string, unknown>[] = [];
    const watch = new ProofWatch({ log: (event, fields) => lines.push({ event, ...fields }) });
    const socket = hibernating();
    setAccepted(socket, "client", SERVER_MINOR);
    addSigner(socket, DEVICE);
    watch.proved(socket, { via: "channel", warm: false });
    expect(lines[0]).toMatchObject({ event: "client.proof", via: "channel", frames: 0, woke: false, would_close: "none", client: "none" });
  });
});

describe("a watch that throws", () => {
  it("reports what each step throws and goes no further, and lets the hello's client go at the proof all the same", () => {
    const reported: unknown[] = [];
    const watch = new ProofWatch({
      log: () => {
        throw new Error("the log is down");
      },
      report: (error) => reported.push(error),
    });
    const proving = hibernating();
    setAccepted(proving, "client", SERVER_MINOR);
    watch.begin(proving, "accept");
    setAwaitingSync(proving, 0, 112);
    watch.hello(proving, "app");
    expect(helloClientOf(proving)).toBe("app");
    expect(() => watch.proved(proving, { via: "session", warm: false })).not.toThrow();
    expect(helloClientOf(proving)).toBeUndefined();
    const ending = hibernating();
    setAccepted(ending, "client", SERVER_MINOR);
    watch.begin(ending, "accept");
    expect(() => watch.ended(ending, "client")).not.toThrow();
    // An attachment that cannot be written (past the runtime's limit) is the hello's step failing, never the hello's.
    const full = {
      serializeAttachment: () => {
        throw new Error("over 2 KiB");
      },
      deserializeAttachment: () => ({ phase: "hello", role: "client", minor: SERVER_MINOR }),
    } as unknown as WebSocket;
    watch.begin(full, "accept");
    expect(() => watch.hello(full, "app")).not.toThrow();
    expect(reported.map((error) => (error as Error).message)).toEqual(["the log is down", "the log is down", "over 2 KiB"]);
  });
});

describe("a client's connection to a sealed Sylo, in the object", () => {
  it("is sent frame for frame what it was before the watch, proven or not, and the watch logs one proof and one unproven end", {
    timeout: TEST_MS,
  }, async () => {
    model.streamFn = scriptedModel([{ text: ["Hi there."] }]).streamFn;
    const person = new TestPerson();
    serve(new TestBackend(person));
    const logged = vi.spyOn(console, "log");
    const device = await connect(person.name, env, "phone");
    device.send({ type: "hello", minor: 10, afterSeq: 0, client: "sylo-app/1.0" });
    const hello = await device.drain();
    const { id: _, ...session } = person.session(activationKeyOf(hello));
    device.send(session);
    const synced = await device.drain();
    // A second connection of the person's account that never sends a session: on a Sylo that holds keys it is sent its sync at hello, as before.
    const bystander = await connect(person.name, env, "phone");
    bystander.send({ type: "hello", minor: 10, afterSeq: 0, client: "sylo-app/1.0" });
    const bystanderSync = await bystander.drain();
    device.send({ type: "send", clientMessageId: "m-1", text: "Hello" });
    await device.until((frame) => frame.type === "message" && frame.from === "sylo", 15_000);
    await bystander.until((frame) => frame.type === "message" && frame.from === "sylo", 15_000);
    const reply = await device.drain();
    const fannedOut = await bystander.drain();
    // What dev sent before the watch, read with the same exchange: each list as it was, in order.
    expect(types(hello)).toEqual(["welcome", "presence:sleeping"]);
    expect([...types(synced), ...types(reply)]).toEqual([
      "presence:idle",
      "hosts",
      "routines",
      "notes",
      "keeping",
      "routines",
      "routines",
      "ack",
      "message",
      "presence:thinking",
      "delta",
      "message",
      "presence:idle",
    ]);
    expect([...types(bystanderSync), ...types(fannedOut)]).toEqual([
      "welcome",
      "presence:idle",
      "hosts",
      "routines",
      "notes",
      "keeping",
      "message",
      "presence:thinking",
      "delta",
      "message",
      "presence:idle",
    ]);
    device.close(1000);
    bystander.close(1000);
    const [proof, ...moreProofs] = await awaitLines(logged, "client.proof", 1);
    expect(moreProofs).toEqual([]);
    expect(proof).toEqual({
      event: "client.proof",
      ms: expect.any(Number),
      kind: "phone",
      client: "app",
      store: false,
      minor: 10,
      frames: 0,
      would_close: "none",
      woke: false,
      via: "session",
      warm: false,
    });
    const ends = await awaitLines(logged, "client.unproven_end", 1);
    expect(ends).toEqual([
      {
        event: "client.unproven_end",
        ms: expect.any(Number),
        kind: "phone",
        client: "app",
        store: false,
        minor: 10,
        frames: 0,
        would_close: "none",
        woke: false,
        hello: true,
        sessions: 0,
        refused: "none",
        by: "client",
        synced: true,
        fanout: fannedOut.length,
      },
    ]);
    for (const line of [proof ?? {}, ...ends]) {
      expectContentFree(line);
    }
  });

  it("that sends a refused session and other frames, and ends past the deadline, is logged with all of it and none of its words", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const logged = vi.spyOn(console, "log");
    const device = await connect(person.name, env, "phone");
    device.send({ type: "hello", minor: 112, afterSeq: 0, client: "sylo-app-store/1.0.0" });
    const key = activationKeyOf(await device.drain());
    device.send({ type: "send", clientMessageId: "m-1", text: "Words that reach no log" });
    device.send({ type: "notes_list", requestId: "n-1" });
    const { id: _, ...expired } = person.session(key, { nbf: Date.now() - 3 * HOUR, exp: Date.now() - 2 * HOUR });
    device.send(expired);
    await device.drain();
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      for (const socket of state.getWebSockets(CLIENT_TAG)) {
        socket.serializeAttachment({ ...(socket.deserializeAttachment() as object), acceptedAt: Date.now() - CLIENT_PROOF_WAIT_MS - 1000 });
      }
    });
    device.close(1000);
    const [end, ...more] = await awaitLines(logged, "client.unproven_end", 1);
    expect(more).toEqual([]);
    expect(end).toMatchObject({
      kind: "phone",
      client: "store",
      store: true,
      minor: 112,
      frames: 2,
      f_send: 1,
      f_notes_list: 1,
      would_close: "deadline",
      woke: false,
      hello: true,
      sessions: 1,
      refused: "expired",
      by: "client",
      synced: false,
    });
    expect(end?.ms).toBeGreaterThanOrEqual(CLIENT_PROOF_WAIT_MS);
    expectContentFree(end ?? {});
    expect(linesOf(logged, "client.proof")).toEqual([]);
  });

  it("closed by the object before its hello is logged as ended by the object, with no hello and no minor", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const logged = vi.spyOn(console, "log");
    const device = await connect(person.name);
    device.sendText(JSON.stringify({ v: 1, type: "send", clientMessageId: "m-1", text: "early" }));
    await device.closed;
    const [end] = await awaitLines(logged, "client.unproven_end", 1);
    expect(end).toMatchObject({ hello: false, by: "server", client: "none", kind: "none", frames: 0, sessions: 0, synced: false });
    expect(end).not.toHaveProperty("minor");
  });

  it("watched through hibernation is watched again from the wake, and keeps when it was accepted", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const logged = vi.spyOn(console, "log");
    const device = await connect(person.name, env, "computer");
    const acceptedAt = () =>
      runInDurableObject(syloStub(env, person.name), (_instance, state) => state.getWebSockets(CLIENT_TAG).map((socket) => acceptedAtOf(socket)));
    const before = await acceptedAt();
    expect(before).toEqual([expect.any(Number)]);
    // Before its hello: a sealed Sylo's hello leaves work in flight that an eviction waits 20 seconds for.
    await evictDurableObject(syloStub(env, person.name));
    device.send({ type: "hello", minor: 112, afterSeq: 0, client: "sylo-chat/1.0" });
    await device.drain();
    device.send({ type: "notes_list", requestId: "after" });
    await device.drain();
    expect(await acceptedAt()).toEqual(before);
    device.close(1000);
    const [end] = await awaitLines(logged, "client.unproven_end", 1);
    expect(end).toMatchObject({ woke: true, frames: 1, f_notes_list: 1, client: "terminal", kind: "computer", minor: 112, hello: true, by: "client" });
  });

  it("whose watch throws as it ends still has the rest of its close done: the last client's leaving is kept", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    device.send({ type: "hello", minor: 112, afterSeq: 0, client: "sylo-app/1.0" });
    await device.drain();
    // The hourly upkeep, on, keeps when the last client left (`MemoryUpkeep.clientsLeft`): a step of the close after the watch's.
    await runInDurableObject(syloStub(env, person.name), (instance, state) => {
      (instance as unknown as { env: { MEPEDIA_WRITER?: string } }).env.MEPEDIA_WRITER = "2";
      expect(state.storage.kv.get(UPKEEP_LEFT)).toBeUndefined();
    });
    vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      if (String(line).includes('"client.unproven_end"')) {
        throw new Error("the log is down");
      }
    });
    device.close(1000);
    await vi.waitFor(
      async () =>
        expect(await runInDurableObject(syloStub(env, person.name), (_instance, state) => state.storage.kv.get(UPKEEP_LEFT))).toEqual(expect.any(Number)),
      { timeout: 5000 },
    );
  });

  it("proves during a move back: the session the hold takes records its signer, and nothing else of the session runs or is sent", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const logged = vi.spyOn(console, "log");
    const device = await connect(person.name);
    // Back from a computer and held for it (client protocol, rule 995): its session takes the Sylo back first, and the hold waits for `core`.
    await runInDurableObject(syloStub(env, person.name), (_instance, state) =>
      state.storage.kv.put(BACK_KEY, { at: Date.now(), whole: true, stage: "waiting", cleared: true }),
    );
    // Its hello speaks `notice_session`, which a session outside a hold keeps for its device.
    device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-app/1.0", caps: ["notice_session"] });
    const key = activationKeyOf(await device.drain());
    const from = device.arrivals.length;
    const { id: _, ...session } = person.session(key, { scopes: [person.current("conversation")] });
    device.send(session);
    await device.drain();
    // The hold's own step, which asks again for a session naming `core`, runs after the session's turn.
    await device.until((frame) => frame.type === "rekey");
    await new Promise((resolve) => setTimeout(resolve, 200));
    const held = await recordOf(person.name);
    expect(held.record?.stage).toBe("waiting");
    expect(held.signers).toEqual([[expect.stringMatching(/^[A-Za-z0-9_-]{22}$/u)]]);
    // What the hold sent before the signer was recorded there, and nothing more: no device list, no last-seen and no notice setting written.
    expect(types(device.arrivals.slice(from).map((arrival) => arrival.frame)).filter((type) => type !== "pong")).toEqual(["rekey"]);
    expect([held.seen, held.notice]).toEqual([0, false]);
    const [proof] = await awaitLines(logged, "client.proof", 1);
    expect(proof).toMatchObject({ via: "session", warm: false, client: "app" });
    // Outside a hold the same session writes both, so neither was left out above for want of a session that writes them.
    const other = new TestPerson();
    serve(new TestBackend(other));
    const outside = await connect(other.name);
    outside.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "sylo-app/1.0", caps: ["notice_session"] });
    const { id: __, ...taken } = other.session(activationKeyOf(await outside.drain()));
    outside.send(taken);
    await outside.drain();
    const written = await recordOf(other.name);
    expect([written.seen, written.notice, written.signers.map((signers) => signers.length)]).toEqual([1, true, [1]]);
  });
});
