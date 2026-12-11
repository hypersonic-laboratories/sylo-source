// A Mac that proves which device it runs on, and the sends and deletes that device signs (the client protocol, rules 972 to 977), end to end
// in workerd with a sealed Sylo and the crypto core, under the production rule: a host links only with a proof, a send goes as a prepare and a
// commit, and an unsigned send, an approval tampered with, used up or of another action, and a removed device's proof are all refused. The
// Sylo runs locally (the tests' devices are development ones, which a production chain refuses); what production decides about hosts is
// read exactly as a production Worker reads it (`requiresHostProof` with `SYLO_ENV` `production`). The rule on the person's own computer,
// a proof of the home device alone, is checked on `helloProof` with the same chain.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { type DevDevice, SyloCrypto, type TapeMap } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { type ScriptedModel, scriptedModel, textOf } from "@sylo/loop/testing";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import { HOST_PROOF_MINOR, type HostCallFrame, type HostFrame, type HostHelloFrame, type ServerFrame, type ToHostFrame } from "@sylo/protocol/client/frames";
import { deviceHostOps } from "@sylo/protocol/host/ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STORAGE_START_KEY } from "./approvals.ts";
import { ROLE_HEADER, USER_ID_HEADER } from "./connect.ts";
import { type HostProofs, helloProof } from "./hosts.ts";
import worker from "./main.ts";
import { syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
// Off only while one test links a Mac on trust, before it asks the same Sylo for a send under the production rule.
const rule = vi.hoisted(() => ({ production: true }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./env.ts", async (original) => {
  const real = await original<typeof import("./env.ts")>();
  return { ...real, requiresHostProof: () => real.requiresHostProof(rule.production ? "production" : "staging") };
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const SECRET = "s".repeat(43);
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
// biome-ignore lint/security/noSecrets: a test phone number in Portugal's mobile range, no one's.
const PHONE = "+351912345678";
const SEND = `sylo mac messages-send --to ${PHONE} --text "On my way"`;

afterEach(() => {
  vi.restoreAllMocks();
  rule.production = true;
});

function ok<T>(outcome: { readonly ok: true } & T): T;
function ok<T>(outcome: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): T;
function ok<T>(outcome: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

/** A Mac's own connection at minor 121, reading every frame through the codec as a real host would. */
class Host {
  readonly #socket: WebSocket;
  readonly frames: ToHostFrame[] = [];
  readonly closed: Promise<CloseEvent>;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        throw new Error(`the host refused a server frame: ${decoded.code}`);
      }
      this.frames.push(decoded.frame);
    });
    this.closed = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    socket.accept();
  }

  send(...frames: HostFrame[]): void {
    for (const frame of frames) {
      this.#socket.send(encodeHostFrame(frame));
    }
  }

  close(): void {
    this.#socket.close(1000);
  }

  /** Says hello and waits for the welcome: the activation key a proof names. */
  async hello(): Promise<Uint8Array> {
    this.send({ type: "hello", minor: HOST_PROOF_MINOR, afterSeq: 0, client: "sylo-mac/0.1.0" });
    const welcome = await vi.waitFor(
      () => {
        const found = this.frames.find((frame) => frame.type === "welcome");
        if (found?.type !== "welcome") {
          throw new Error("no welcome yet");
        }
        return found;
      },
      { timeout: WAIT_MS },
    );
    expect(welcome.minor).toBe(HOST_PROOF_MINOR);
    const key = decodeBase64url(welcome.activationKey ?? "");
    if (key === undefined || key.length === 0) {
      throw new Error("a welcome without the activation key");
    }
    return key;
  }

  /** Its `host_hello`, with `proof` when given, and everything sent in answer before a queued ping's pong (or the close). */
  async identify(hostId: string, proof?: Uint8Array): Promise<void> {
    const hello: HostHelloFrame = {
      type: "host_hello",
      hostId,
      secret: SECRET,
      platform: "macos",
      label: "Kitchen Mac",
      app: "sylo-mac/0.1.0",
      ops: [...deviceHostOps],
      state: "ready",
      ...(proof === undefined ? {} : { proof: encodeBase64url(proof) }),
    };
    this.send(hello);
    this.#socket.send(QUEUED_PING);
    await Promise.race([vi.waitFor(() => expect(this.frames.some((frame) => frame.type === "pong")).toBe(true), { timeout: WAIT_MS }), this.closed]);
  }

  calls(): HostCallFrame[] {
    return this.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }

  async call(index: number): Promise<HostCallFrame> {
    return vi.waitFor(
      () => {
        const call = this.calls()[index];
        if (call === undefined) {
          throw new Error("no call yet");
        }
        return call;
      },
      { timeout: WAIT_MS },
    );
  }
}

async function connectHost(name: string): Promise<Host> {
  const response = await syloStub(env, name).fetch("https://sylo.invalid/connect", {
    headers: { upgrade: "websocket", [USER_ID_HEADER]: name, [ROLE_HEADER]: "host" },
  });
  if (response.webSocket === null) {
    throw new Error(`no WebSocket: ${response.status}`);
  }
  return new Host(response.webSocket);
}

/** A host proof `device` signs for `hostId` and the welcome's activation (crypto objects spec, rule 238). */
function proofOf(person: TestPerson, device: DevDevice, hostId: string, activationKey: Uint8Array, at = Date.now()): Uint8Array {
  const aud = ok(person.crypto.decodeObject("activation-key", activationKey)).id;
  return ok(device.sign("host-proof", { account: person.account, bundle: person.chain.last().head, host: hostId, aud, at }, "background")).signed;
}

/** An approval a device signs for a prepare's action object, on the acting host, with its presence key or, from crypto objects 1.42, its background
 * key (rule 243). `mark` is the host `!acting` names, `mac-a`'s by default (`null` leaves the mark out). */
function approvalOf(
  person: TestPerson,
  device: DevDevice,
  action: Uint8Array,
  hostId: string,
  options: { readonly role?: "passcode" | "background"; readonly mark?: string | null } = {},
): string {
  const now = Date.now();
  const members: TapeMap = {
    account: person.account,
    bundle: person.chain.last().head,
    action: ok(person.crypto.decodeObject("action", action)).id,
    count: 1,
    nbf: now - 1000,
    exp: now + 300_000,
  };
  const mark = options.mark === undefined ? hostId : options.mark;
  const marked = mark === null ? members : { ...members, ext: { "!acting": mark } };
  return encodeBase64url(ok(device.sign("approval", marked, options.role ?? "passcode")).signed);
}

/** The account's Sylo with a device whose session brought its keys, a Mac proved by `device` (the first one's by default), and the model. */
async function proved(
  person: TestPerson,
  scripted: ScriptedModel,
  hostId = "mac-a",
): Promise<{ readonly device: Device; readonly host: Host; readonly activation: Uint8Array }> {
  model.streamFn = scripted.streamFn;
  const device = await connect(person.name);
  const frames = await device.open(0, 1);
  const welcome = frames.find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
  // Approvals signed within two minutes of a storage's start are refused (crypto objects rule 79): this Sylo began long ago.
  await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
  });
  const { id: _, ...session } = person.session(welcome?.activationKey ?? "");
  device.send(session);
  await device.drain();
  const host = await connectHost(person.name);
  const activation = await host.hello();
  await host.identify(hostId, proofOf(person, person.device, hostId, activation));
  return { device, host, activation };
}

function results(scripted: ScriptedModel, call: number): string[] {
  return (scripted.calls[call]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
}

function said(device: Device, text: string): Promise<unknown> {
  return device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);
}

/** The prepare a turn's `SEND` makes: no manual is read first. */
async function prepared(device: Device, host: Host): Promise<HostCallFrame> {
  device.send({ type: "send", clientMessageId: "one", text: "Tell Ana I'm on my way" });
  return host.call(0);
}

function sending(after: string): ScriptedModel {
  return scriptedModel([{ commands: [SEND] }, { text: [after] }]);
}

describe("a Mac's proof, where one is required", () => {
  it("is what links it: a host_hello without one is closed with 1008 and links nothing, one with a proof of a listed device links it", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const { host } = await proved(person, scriptedModel([]), "mac-proved");
    expect(host.frames.some((frame) => frame.type === "pong")).toBe(true);

    const unproved = await connectHost(person.name);
    await unproved.hello();
    await unproved.identify("mac-unproved");
    expect((await unproved.closed).code).toBe(1008);
    // Once proved, the link is never taken on trust again.
    const again = await connectHost(person.name);
    await again.hello();
    await again.identify("mac-proved");
    expect((await again.closed).code).toBe(1008);
  });

  it("is refused when it is used again, names another host, or is signed by a device the bundle doesn't list", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const { activation } = await proved(person, scriptedModel([]), "mac-a");
    // A proof no later than the last one taken from the host is one used before (crypto objects rule 241).
    const used = await connectHost(person.name);
    await used.hello();
    await used.identify("mac-a", proofOf(person, person.device, "mac-a", activation, Date.now() - 60_000));
    // 1013, not 1008: a proof outside its window is a clock's doing, and the host keeps its link and tries again (a later honest proof opens, below).
    expect((await used.closed).code).toBe(1013);
    const honest = await connectHost(person.name);
    const fresh = await honest.hello();
    await honest.identify("mac-a", proofOf(person, person.device, "mac-a", fresh));
    expect(honest.frames.some((frame) => frame.type === "pong")).toBe(true);
    const other = await connectHost(person.name);
    await other.hello();
    await other.identify("mac-c", proofOf(person, person.device, "mac-d", activation));
    expect((await other.closed).code).toBe(1008);
    const stranger = new TestPerson();
    const outside = await connectHost(person.name);
    const key = await outside.hello();
    await outside.identify("mac-e", proofOf(stranger, stranger.device, "mac-e", key));
    expect((await outside.closed).code).toBe(1008);
  });

  it("is refused when it was made for another Sylo: another account's whole proof, and this account's device naming another activation", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    await proved(person, scriptedModel([]), "mac-a");
    // What a proof made in another environment is here: that environment's account, head, device and activation, each its own.
    const elsewhere = new TestPerson();
    const foreign = new Uint8Array(32).fill(7);
    const made = (by: TestPerson, hostId: string) =>
      ok(by.device.sign("host-proof", { account: by.account, bundle: by.chain.last().head, host: hostId, aud: foreign, at: Date.now() }, "background")).signed;
    const whole = await connectHost(person.name);
    await whole.hello();
    await whole.identify("mac-elsewhere", made(elsewhere, "mac-elsewhere"));
    expect((await whole.closed).code).toBe(1008);
    // The same device, a proof for another activation: told to try later (the activation may have rotated), and it links nothing however often it comes.
    for (const _ of [1, 2]) {
      const copied = await connectHost(person.name);
      await copied.hello();
      await copied.identify("mac-copied", made(person, "mac-copied"));
      expect((await copied.closed).code).toBe(1013);
    }
    const kept = await runInDurableObject(syloStub(env, person.name), (_instance, state) => JSON.stringify([...state.storage.kv.list()]));
    expect(kept).toContain("mac-a");
    expect(kept).not.toContain("mac-elsewhere");
    expect(kept).not.toContain("mac-copied");
  });

  it("can never be a test device's in production: production's verifier refuses the whole chain of an account that lists one", () => {
    const person = new TestPerson();
    for (const [environment, code] of [
      ["staging", undefined],
      ["production", "dev_device"],
    ] as const) {
      const opened = SyloCrypto.instantiate(cryptoModule, { environment }).openChain({ heads: person.heads, pinned: null });
      expect(opened.ok ? undefined : opened.code, environment).toBe(code);
    }
  });

  it("is refused for good once the person forgot it, whatever its proof says: a clock six minutes behind gets 1008, not a try later", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const { device, host } = await proved(person, scriptedModel([]), "mac-gone");
    device.send({ type: "forget_host", hostId: "mac-gone" });
    expect((await host.closed).code).toBe(1000);
    // control: an honest proof is refused at once
    const honest = await connectHost(person.name);
    const key = await honest.hello();
    await honest.identify("mac-gone", proofOf(person, person.device, "mac-gone", key));
    expect((await honest.closed).code).toBe(1008);
    // the same hello from a clock behind by more than the proof's window used to read as a clock's doing: 1013, and the link kept for ever
    const skewed = await connectHost(person.name);
    await skewed.hello();
    await skewed.identify("mac-gone", proofOf(person, person.device, "mac-gone", key, Date.now() - 6 * 60_000));
    expect((await skewed.closed).code).toBe(1008);
  });

  it("is refused for good while the server holds no chain yet, if it was forgotten; a host not forgotten is told to try later", {
    timeout: TEST_MS,
  }, async () => {
    // a Sylo that has not had its keys since it restarted: no chain, no activation key in its welcome, but what it unlinked is kept in storage
    const person = new TestPerson();
    const name = `${person.name}-restarted`;
    const stub = syloStub(env, name);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.kv.put("hostUnlinked:mac-gone", true);
    });
    const open = async (hostId: string): Promise<Host> => {
      const response = await stub.fetch("https://sylo.invalid/connect", {
        headers: { upgrade: "websocket", [USER_ID_HEADER]: name, [ROLE_HEADER]: "host" },
      });
      if (response.webSocket === null) {
        throw new Error(`no WebSocket: ${response.status}`);
      }
      const host = new Host(response.webSocket);
      host.send({ type: "hello", minor: HOST_PROOF_MINOR, afterSeq: 0, client: "sylo-mac/0.1.0" });
      await host.identify(hostId, new Uint8Array(96).fill(7));
      return host;
    };
    expect((await (await open("mac-gone")).closed).code).toBe(1008);
    expect((await (await open("mac-kept")).closed).code).toBe(1013);
  });

  it("ends with its device: a head that removes the device unlinks the Mac, and its proof is refused after", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    const backend = new TestBackend(person);
    serve(backend);
    const laptop = person.join();
    const device = await connect(person.name);
    const frames = await device.open(0, 1);
    const welcome = frames.find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
    const { id: _, ...session } = person.session(welcome?.activationKey ?? "");
    device.send(session);
    await device.drain();
    const host = await connectHost(person.name);
    const activation = await host.hello();
    await host.identify("mac-laptop", proofOf(person, laptop, "mac-laptop", activation));
    expect(host.frames.some((frame) => frame.type === "pong")).toBe(true);

    const removal = person.remove(laptop);
    const request = new Request(`https://edge.example.com/v1/cancel/${encodeBase64url(person.account)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ head: encodeBase64url(removal) }),
    });
    expect(await worker.fetch(request, env as unknown as Parameters<typeof worker.fetch>[1])).toHaveProperty("status", 200);
    expect((await host.closed).code).toBe(1008);
    const back = await connectHost(person.name);
    const key = await back.hello();
    await back.identify("mac-laptop", proofOf(person, laptop, "mac-laptop", key));
    expect((await back.closed).code).toBe(1008);
  });
});

describe("a send on a proved Mac, where signing is required", () => {
  // The Mac's device signs the Ask's yes with its background key from crypto objects 1.42 (device-host 1.15), or with its presence key as an older host does.
  for (const role of ["background", "passcode"] as const) {
    it(`goes as a prepare with its action object, and is carried out by the commit the server sends once the device's ${role} key's approval checked`, {
      timeout: TEST_MS,
    }, async () => {
      const person = new TestPerson();
      serve(new TestBackend(person));
      const scripted = sending("Told her.");
      const { device, host } = await proved(person, scripted);
      const prepare = await prepared(device, host);
      expect(prepare).toMatchObject({ op: "messages_send", args: { to: PHONE, text: "On my way" } });
      const action = decodeBase64url(prepare.action ?? "") ?? new Uint8Array();
      expect(ok(person.crypto.decodeObject("action", action)).object).toMatchObject({
        kind: "send",
        account: person.account,
        connection: "mac-a",
        to: [PHONE],
        text: "On my way",
        ext: { "!host-op": "messages_send" },
      });
      const approval = approvalOf(person, person.device, action, "mac-a", { role });
      host.send({ type: "host_result", callId: prepare.callId, outcome: "approved", approval });
      const commit = await host.call(1);
      expect(commit).toMatchObject({
        op: "messages_send",
        args: prepare.args,
        work: prepare.work,
        commit: encodeBase64url(ok(person.crypto.decodeObject("approval", decodeBase64url(approval) ?? new Uint8Array())).id),
      });
      expect(commit.action).toBeUndefined();
      host.send({ type: "host_result", callId: commit.callId, outcome: "done", text: "Sent to Ana.", grant: "asked" });
      await said(device, "Told her.");
      expect(results(scripted, 1).at(-1)).toContain("Sent to Ana.");

      // The approval sent again (a reconnect's resend) is used up: nothing more goes to the Mac.
      host.send({ type: "host_result", callId: prepare.callId, outcome: "approved", approval });
      await host.identify("mac-a").catch(() => undefined);
      expect(host.calls()).toHaveLength(2);
    });
  }

  it("is never carried out on the Mac's unsigned word: a prepare answered done gets no commit, and the model reads it may have happened", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const scripted = sending("I'm not sure it went.");
    const { device, host } = await proved(person, scripted);
    const prepare = await prepared(device, host);
    host.send({ type: "host_result", callId: prepare.callId, outcome: "done", text: "Sent.", grant: "asked" });
    await said(device, "I'm not sure it went.");
    expect(results(scripted, 1).at(-1)).toMatch(/^error interrupted: /);
    expect(host.calls()).toHaveLength(1);
  });

  // A proof always brings a connection that signs, so this second guard is reached only by a link the proof rule did not make: here one the
  // Sylo took on trust before the rule held. Signing is asked for at each call, and a connection that cannot sign is given none.
  it("is refused cannot_sign on a Mac whose connection does not sign: no call reaches it, in one step or as a prepare", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const scripted = sending("I couldn't send it.");
    model.streamFn = scripted.streamFn;
    rule.production = false;
    const device = await connect(person.name);
    const frames = await device.open(0, 1);
    const welcome = frames.find((frame): frame is Extract<ServerFrame, { type: "welcome" }> => frame.type === "welcome");
    const { id: _, ...session } = person.session(welcome?.activationKey ?? "");
    device.send(session);
    await device.drain();
    const host = await connectHost(person.name);
    await host.hello();
    await host.identify("mac-a");
    rule.production = true;
    device.send({ type: "send", clientMessageId: "one", text: "Tell Ana I'm on my way" });
    await said(device, "I couldn't send it.");
    // `cannot_sign`, in the words the model reads for it
    expect(results(scripted, 1).at(-1)).toMatch(
      /^error unavailable: Their Mac couldn't confirm this with Touch ID right now, so nothing was sent or deleted\./,
    );
    expect(host.calls()).toEqual([]);
  });

  for (const spoil of ["tampered", "other_action", "background_unmarked", "background_other_host", "other_device"] as const) {
    it(`is refused with no commit for an approval ${spoil.replaceAll("_", " ")}`, { timeout: TEST_MS }, async () => {
      const person = new TestPerson();
      serve(new TestBackend(person));
      const other = person.join();
      const scripted = sending("It didn't go.");
      const { device, host } = await proved(person, scripted);
      const prepare = await prepared(device, host);
      const action = decodeBase64url(prepare.action ?? "") ?? new Uint8Array();
      host.send({ type: "host_result", callId: prepare.callId, outcome: "approved", approval: spoiled(spoil, person, other, action) });
      await said(device, "It didn't go.");
      expect(host.calls()).toHaveLength(1);
      expect(results(scripted, 1).at(-1)).toMatch(/^error /);
    });
  }
});

/** An approval that must not pass: a byte of its signature changed, of another action, by the background key without the host's mark or with another
 * host's, or by a device that isn't the Mac's. (The background key marked for this Mac passes: rule 243, from 1.42.) */
function spoiled(
  spoil: "tampered" | "other_action" | "background_unmarked" | "background_other_host" | "other_device",
  person: TestPerson,
  other: DevDevice,
  action: Uint8Array,
): string {
  switch (spoil) {
    case "tampered": {
      const bytes = decodeBase64url(approvalOf(person, person.device, action, "mac-a")) ?? new Uint8Array();
      bytes[bytes.length - 3] = (bytes[bytes.length - 3] ?? 0) ^ 1;
      return encodeBase64url(bytes);
    }
    case "other_action": {
      const elsewhere = ok(person.crypto.encodeObject("action", { ...ok(person.crypto.decodeObject("action", action)).object, text: "Never mind" })).bytes;
      return approvalOf(person, person.device, elsewhere, "mac-a");
    }
    case "background_unmarked":
      return approvalOf(person, person.device, action, "mac-a", { role: "background", mark: null });
    case "background_other_host":
      return approvalOf(person, person.device, action, "mac-a", { role: "background", mark: "mac-other" });
    case "other_device":
      return approvalOf(person, other, action, "mac-a");
  }
}

describe("a host's proof on the person's own computer", () => {
  it("pins a link to the device whose proof it first took: another listed device's valid proof for that host id is refused and changes nothing, and a new host id that device proves pins to it", {
    timeout: TEST_MS,
  }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const laptop = person.join();
    await proved(person, scriptedModel([]), "mac-first");

    const connected = async (hostId: string, device: DevDevice): Promise<Host> => {
      const host = await connectHost(person.name);
      const activation = await host.hello();
      await host.identify(hostId, proofOf(person, device, hostId, activation));
      return host;
    };
    const linked = (host: Host): boolean => host.frames.some((frame) => frame.type === "pong");

    // A Mac that signs as another device of the account (its keys moved) is refused for the host id the first device's proof pinned.
    const other = await connected("mac-first", laptop);
    expect((await other.closed).code).toBe(1008);
    expect(linked(other)).toBe(false);
    // The pin stands: the device it was made under still proves it.
    expect(linked(await connected("mac-first", person.device))).toBe(true);
    // A link made again under the new device is a new host id, which that device's proof pins; the first device's is then refused for it.
    expect(linked(await connected("mac-second", laptop))).toBe(true);
    const first = await connected("mac-second", person.device);
    expect((await first.closed).code).toBe(1008);
    expect(linked(first)).toBe(false);
  });

  it("is taken only from the home device: its proof passes, none is refused, and another listed device's is refused", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const laptop = person.join();
    const { activation } = await proved(person, scriptedModel([]), "mac-cloud");
    const lines: string[] = [];
    const context = (proofs: HostProofs) => ({
      required: true,
      linked: false,
      kept: { device: null, last: null },
      proofs,
      log: (event: string, fields: Readonly<Record<string, unknown>>) => void lines.push(`${event} ${JSON.stringify(fields)}`),
    });
    const hello = (proof?: Uint8Array): HostHelloFrame => ({
      type: "host_hello",
      hostId: "mac-home",
      secret: SECRET,
      platform: "macos",
      label: "Studio Mac",
      app: "sylo-mac/0.1.0",
      ops: ["status"],
      state: "ready",
      ...(proof === undefined ? {} : { proof: encodeBase64url(proof) }),
    });
    const atHome = context(homeProofs(person, activation, person.device));
    expect(await helloProof(hello(proofOf(person, person.device, "mac-home", activation)), atHome)).toEqual({
      device: person.device.deviceEntry().id,
      at: expect.any(Number),
    });
    expect(await helloProof(hello(), atHome)).toBe("refused");
    expect(await helloProof(hello(proofOf(person, laptop, "mac-home", activation)), atHome)).toBe("refused");
    expect(lines).toEqual(['host.link {"result":"proved"}', 'host.refused {"reason":"no_proof"}', 'host.refused {"reason":"proof","code":"not_home"}']);
    // Away from home, the same proof of the laptop passes, and a hello without one may still link on trust where none is required.
    const away = { ...context({ ...homeProofs(person, activation, person.device), home: () => null }), required: false };
    expect(await helloProof(hello(proofOf(person, laptop, "mac-home", activation)), away)).toEqual({ device: laptop.deviceEntry().id, at: expect.any(Number) });
    expect(await helloProof(hello(), away)).toBe("unproved");
  });
});

describe("a refusal only the server's own state explains", () => {
  const hello = (proof?: string): HostHelloFrame => ({
    type: "host_hello",
    hostId: "mac-kept",
    secret: SECRET,
    platform: "macos",
    label: "Studio Mac",
    app: "sylo-mac/0.1.0",
    ops: ["status"],
    state: "ready",
    ...(proof === undefined ? {} : { proof }),
  });
  const proofs = (verify: HostProofs["verify"], activation: Uint8Array | null = new Uint8Array(32)): HostProofs => ({
    activationKey: () => activation ?? undefined,
    verify,
    home: () => null,
    signing: {} as HostProofs["signing"],
  });
  const context = (held: HostProofs | undefined, linked: boolean) => ({
    required: true,
    linked,
    kept: { device: null, last: null },
    proofs: held,
    log: () => undefined,
  });

  it("is a later try, never a refusal of the host: a restarted server with no chain or activation, and a proof outside its window", async () => {
    // a proved link whose server holds no activation yet (it restarted): the host's welcome named none, so it sent no proof
    expect(
      await helloProof(
        hello(),
        context(
          proofs(async () => ({ ok: false, code: "no_chain" }), null),
          true,
        ),
      ),
    ).toBe("later");
    // no chain at all, with a proof in hand
    expect(await helloProof(hello("AAAA"), context(undefined, true))).toBe("later");
    for (const code of ["no_chain", "unknown_bundle_head", "wrong_audience", "not_yet_valid", "expired"]) {
      expect(
        await helloProof(
          hello("AAAA"),
          context(
            proofs(async () => ({ ok: false, code })),
            true,
          ),
        ),
        code,
      ).toBe("later");
    }
  });

  it("stays a refusal when the proof cannot even be read, whatever the server holds", async () => {
    const verify = vi.fn<HostProofs["verify"]>(async () => ({ ok: false, code: "no_chain" }));
    expect(await helloProof(hello("!!! not base64url !!!"), context(proofs(verify), true))).toBe("refused");
    expect(verify).not.toHaveBeenCalled();
  });

  it("stays a refusal where the device cannot speak for the host, and for a host that sends no proof to a server that could take one", async () => {
    for (const code of ["wrong_account", "unknown_key", "wrong_key_role", "bad_signature", "wrong_host", "wrong_device", "invalid_object", "whatever"]) {
      expect(
        await helloProof(
          hello("AAAA"),
          context(
            proofs(async () => ({ ok: false, code })),
            true,
          ),
        ),
        code,
      ).toBe("refused");
    }
    expect(
      await helloProof(
        hello(),
        context(
          proofs(async () => ({ ok: false, code: "no_chain" })),
          true,
        ),
      ),
    ).toBe("refused");
  });
});

/** Checks proofs against `person`'s chain as a Sylo at home does: its activation, and the home device the head names. */
function homeProofs(person: TestPerson, activationKey: Uint8Array, home: DevDevice): HostProofs {
  const aud = ok(person.crypto.decodeObject("activation-key", activationKey)).id;
  return {
    activationKey: () => activationKey,
    verify: async (input) => {
      const verified = person.chain.verifyHostProof({ ...input, activation: aud, now: Date.now() });
      return verified.ok ? { ok: true, device: verified.device, at: verified.at } : { ok: false, code: verified.code };
    },
    home: () => home.deviceEntry().id as Uint8Array,
    signing: {
      required: () => true,
      action: () => undefined,
      check: async () => ({ ok: false, code: "wrong_action" }),
      recordUse: async () => undefined,
    },
  };
}
