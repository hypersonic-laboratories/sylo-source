// For tests only: a person whose Sylo lives on their computer, against the real crypto core. This phone's own device starts the account; the
// computer joins with the recovery words and takes the Sylo in with a home head its own passcode key signs; its keeper signs tickets with
// its background key. A fake relay carries a channel between the phone and a fake runtime on the computer, which answers the channel's
// handshake as the responder, checks the channel proof, reads fragments and speaks just enough of the client protocol inside: a `welcome`
// with its activation key, `pong`, an `ack` for each message, and `record_answer` from a store of its own.
import { type Activation, type BundleChain, type DevDevice, type HomeChannel, type Result, SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import {
  cutBinary,
  cutFrame,
  FragmentReader,
  HOME_COMPANION_MINOR,
  HOME_MINOR,
  type HomeState,
  headsAnswer,
  RECORD_PART_BYTES,
  type RecordAnswerFrame,
  recordRequestFrameSchema,
} from "@sylo/protocol/client/home";
import type { SocketLike } from "../chat/connection.ts";
import { companionHome } from "../companion/home-device.ts";
import type { CompanionLogin, CompanionPin } from "../companion/login.ts";
import type { SessionKey } from "../companion/session-key.ts";
import { AppDevice } from "../device/app-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { HeadsRead, HomeDevice } from "./device.ts";

export const NOW = Date.UTC(2026, 9, 28, 9, 0, 0);
const HOUR = 3_600_000;
const cachedModule = await loadModule();
export const openCrypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

export function ok<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`refused: ${result.code}`);
  }
  return result;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let index = 0; index < Math.min(a.length, b.length); index++) {
    if (a[index] !== b[index]) {
      return (a[index] ?? 0) - (b[index] ?? 0);
    }
  }
  return a.length - b.length;
}

/** The person, their phone (this app's device), their computer, and the computer's runtime. */
export class HomeWorld {
  readonly checker: SyloCrypto;
  readonly phone: AppDevice;
  /** The phone's own keys in the checker's core, to sign what a test needs from the phone outside the app's code. */
  readonly phoneKeys: DevDevice;
  readonly mac: DevDevice;
  /** Another computer of the account, listed but never the home. */
  readonly other: DevDevice;
  readonly chain: BundleChain;
  readonly heads: Uint8Array[];
  readonly account: Uint8Array;
  runtime: Activation;
  /** Heads the backend serves beyond the phone's: what `readHeads` finds. */
  served: Uint8Array[] = [];
  readonly #clock: { now: number };

  private constructor(clock: { now: number }, checker: SyloCrypto, phone: AppDevice, phoneKeys: DevDevice, heads: Uint8Array[]) {
    this.#clock = clock;
    this.checker = checker;
    this.phone = phone;
    this.phoneKeys = phoneKeys;
    this.heads = heads;
    this.chain = ok(checker.openChain({ heads, pinned: null })).chain;
    this.account = this.chain.last().account;
    this.mac = this.#join();
    this.other = this.#join();
    this.runtime = checker.createActivation();
  }

  /** The clock every party reads. */
  get now(): number {
    return this.#clock.now;
  }

  set now(now: number) {
    this.#clock.now = now;
  }

  static async make(options: { readonly home?: boolean } = {}): Promise<HomeWorld> {
    const store = memoryStore();
    const clock = { now: NOW };
    const phone = await AppDevice.open(store, "staging", { now: () => clock.now, crypto: openCrypto });
    const checker = await openCrypto();
    const kept = JSON.parse((await store.get("sylo.device")) ?? "{}") as { file: string };
    const phoneKeys = ok(checker.importDevDevice(decodeBase64url(kept.file) ?? new Uint8Array())).device;
    const made = new HomeWorld(clock, checker, phone, phoneKeys, [phone.genesis]);
    if (options.home !== false) {
      made.homeOn(made.mac);
    }
    if (!(await phone.adoptChain(made.heads))) {
      throw new Error("the phone didn't take the chain");
    }
    clock.now = NOW + 60_000;
    return made;
  }

  #join(): DevDevice {
    const { words, wrap } = this.phoneKeys.recovery(this.chain);
    const joining = ok(this.checker.recoverDevDevice({ chain: this.chain, words, wrap })).device;
    const last = this.chain.last();
    const listed = ok(this.checker.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const devices = [...(listed.devices as TapeMap[]), joining.deviceEntry()];
    devices.sort((a, b) => compareBytes(a.id as Uint8Array, b.id as Uint8Array));
    const members: TapeMap = {
      seq: last.seq + 1,
      account: this.account,
      prev: last.head,
      at: this.now + last.seq + 1,
      devices,
      scopes: listed.scopes as TapeMap[],
      // the vault's security version goes on with the head (crypto objects rule 119)
      ...(listed.ext === undefined ? {} : { ext: listed.ext as TapeMap }),
    };
    const { head } = ok(joining.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return joining;
  }

  /** The next head, naming `device` as the home, or none with null (crypto objects rules 265 to 267). */
  homeOn(device: DevDevice | null): Uint8Array {
    const last = this.chain.last();
    const signer = device ?? this.phoneKeys;
    const change = device === null ? { from: this.chain.home() } : { to: device.info().id };
    const at = this.now + last.seq + 1;
    const statement = ok(signer.sign("home", { account: this.account, prev: last.head, seq: last.seq + 1, ...change, at }, "passcode")).signed;
    const head = ok(signer.signHomeHead({ chain: this.chain, statement, home: device === null ? null : device.info().id, at })).head;
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /** A ticket for the runtime's activation, signed by `by`'s background key (rule 268). */
  ticket(options: { readonly at?: number; readonly exp?: number; readonly by?: DevDevice; readonly account?: Uint8Array } = {}): Uint8Array {
    const at = options.at ?? this.now - 60_000;
    const members = {
      account: options.account ?? this.account,
      bundle: this.chain.last().head,
      device: (options.by ?? this.mac).info().id,
      activation: this.runtime.keyObject,
      key: this.runtime.channelKey(),
      at,
      exp: options.exp ?? at + 12 * HOUR,
    };
    return ok((options.by ?? this.mac).sign("home-ticket", members, "background")).signed;
  }

  ticketId(ticket: Uint8Array): Uint8Array {
    return ok(this.checker.decodeObject("home-ticket", ticket)).id;
  }

  /** The phone's part, reading newer heads from what the backend serves. */
  homeDevice(): HomeDevice {
    const base = this.phone.home(undefined);
    return {
      ...base,
      readHeads: async (): Promise<HeadsRead> => {
        if (this.served.length === 0) {
          return "same";
        }
        const adopted = await this.phone.adoptChain([...this.heads, ...this.served]);
        return adopted ? "changed" : "failed";
      },
    };
  }
}

/** A browser's companion of the person's account, paired once the chain held `world`'s heads: its web grant, its session key and its part. */
export async function companionOf(world: HomeWorld, keepPin: (pin: CompanionPin) => void = () => undefined) {
  const subtle = globalThis.crypto.subtle;
  const pair = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
  const publicKey = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const key: SessionKey = {
    publicKey,
    sign: async (message) => new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice())),
  };
  const last = world.chain.last();
  const scopes = [
    { scope: "conversation", epoch: 1 },
    { scope: "core", epoch: 1 },
  ];
  const members = {
    kind: "web",
    account: world.account,
    bundle: last.head,
    scopes,
    nbf: world.now - 1000,
    exp: world.now + 12 * HOUR,
    reads: 1000,
    releases: 100,
    browser: publicKey,
  };
  const grant = ok(world.phoneKeys.sign("intent", members, "passcode")).signed;
  const id = ok(world.checker.decodeObject("intent", grant)).id;
  const home = world.chain.home();
  const login: CompanionLogin = {
    account: encodeBase64url(world.account),
    grant: encodeBase64url(grant),
    id: encodeBase64url(id),
    exp: world.now + 12 * HOUR,
    session: encodeBase64url(new Uint8Array(32).fill(4)),
    user: "user-1",
    pin: { seq: last.seq, head: encodeBase64url(last.head), home: home === null ? null : encodeBase64url(home) },
  };
  const crypto = await openCrypto();
  const device = companionHome({ crypto, login, key, now: () => world.now, keepPin: async (pin) => keepPin(pin) });
  if (device === undefined) {
    throw new Error("no companion part");
  }
  return { grant, id, login, device, key };
}

/** The client end of one socket the fake relay serves. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: ClientFrame[] = [];
  closedWith: number | undefined;
  readonly #relay: FakeRelay;

  constructor(relay: FakeRelay) {
    this.#relay = relay;
  }

  open(protocol = "sylo"): void {
    this.readyState = 1;
    this.protocol = protocol;
    this.onopen?.({});
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the relay can't read a frame: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
    this.#relay.heard(this, decoded.frame);
  }

  close(code = 1000): void {
    if (this.readyState === 3) {
      return;
    }
    this.readyState = 3;
    this.closedWith = code;
    this.#relay.gone(this);
    queueMicrotask(() => this.onclose?.({ code }));
  }

  /** The relay says `frame`. */
  hear(frame: ServerFrame): void {
    if (this.readyState === 1) {
      this.onmessage?.({ data: encodeServerFrame(frame, HOME_COMPANION_MINOR) });
    }
  }

  /** The relay closes the connection. */
  drop(code: number): void {
    if (this.readyState !== 3) {
      this.readyState = 3;
      this.onclose?.({ code });
    }
  }
}

interface Channel {
  readonly socket: FakeSocket;
  channel: HomeChannel | undefined;
  proven: boolean;
  readonly reader: FragmentReader;
}

/**
 * The relay and the computer's runtime behind it, as far as a phone sees them: the relay's `welcome` with `home`, its state and its ticket;
 * channels to the runtime; the mailbox's receipts. `plain` makes it a cloud Sylo answering in the clear instead.
 */
export class FakeRelay {
  readonly world: HomeWorld;
  readonly sockets: FakeSocket[] = [];
  state: HomeState = "online";
  ticket: Uint8Array | undefined;
  /** Answers `welcome` as a Sylo in the clear with this activation key, where the chain names a home: what the phone must refuse. */
  plain: string | undefined;
  /** The activation key the computer's Sylo names in its own `welcome`, in place of the ticket's. */
  innerActivation: string | undefined;
  /** The `home` device a relay names, in place of the chain's. */
  homeDevice: Uint8Array | undefined;
  /** The proofs the runtime checked, by who signed them. */
  readonly proven: string[] = [];
  /** The inner frames the runtime heard, by type. */
  readonly inner: string[] = [];
  /** What each inner `hello` carried as its grant, none for a hello without one (client protocol, rule 979). */
  readonly helloGrants: (unknown | undefined)[] = [];
  readonly mailbox: Extract<ClientFrame, { type: "mailbox_put" }>[] = [];
  /** The runtime's own record store: what `record_request` reads and writes. */
  readonly records = new Map<string, { status: number; body: Uint8Array }>();
  /** The runtime refuses writes `disk_full` (507). */
  diskFull: boolean = false;
  /** The relay answers `hello` with `home_update_needed` and closes (client protocol, rule 957). */
  updateNeeded: boolean = false;
  /** The relay holds what is put (`mailbox_held`) unless this says otherwise. */
  mailboxAnswer: "held" | { readonly refused: string } = "held";
  /** The web grant a companion's channel proof names, which the runtime checks it under (crypto objects rule 274). */
  grant: Uint8Array | undefined;
  /** How many `heads_get` the relay answered. */
  headsAsked = 0;
  /** The request proofs record requests carried. */
  readonly proofs: (string | undefined)[] = [];
  readonly #channels = new Map<FakeSocket, Channel>();
  readonly #parts = new Map<string, Uint8Array[]>();
  #seq = 0;

  constructor(world: HomeWorld) {
    this.world = world;
    this.ticket = world.ticket();
  }

  /** A socket factory for the phone's connection; each socket opens on the next tick, as a WebSocket does. */
  factory = (): SocketLike => {
    const socket = new FakeSocket(this);
    this.sockets.push(socket);
    queueMicrotask(() => socket.open());
    return socket;
  };

  get last(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (socket === undefined) {
      throw new Error("no socket yet");
    }
    return socket;
  }

  /** The home's state changes, and every connection is told. */
  setState(state: HomeState): void {
    this.state = state;
    for (const socket of this.sockets) {
      socket.hear({ type: "home_state", state, since: this.world.now });
    }
  }

  heard(socket: FakeSocket, frame: ClientFrame): void {
    switch (frame.type) {
      case "hello":
        // a relay refuses a hello below the home's minor (client protocol, rule 957)
        if (this.updateNeeded || frame.minor < HOME_MINOR) {
          socket.hear({ type: "error", code: "home_update_needed", version: "1.111" });
          socket.drop(1008);
          return;
        }
        if (this.plain !== undefined) {
          socket.hear({ type: "welcome", minor: frame.minor, serverMinor: Math.max(frame.minor, HOME_MINOR), latestSeq: 0, activationKey: this.plain });
          return;
        }
        socket.hear({
          type: "welcome",
          minor: Math.min(frame.minor, HOME_COMPANION_MINOR),
          serverMinor: HOME_COMPANION_MINOR,
          home: {
            device: encodeBase64url(this.homeDevice ?? this.world.mac.info().id),
            state: this.state,
            since: this.world.now,
            ...(this.ticket === undefined ? {} : { ticket: encodeBase64url(this.ticket) }),
          },
        });
        return;
      case "channel_open":
        this.#open(socket, frame.handshake);
        return;
      case "heads_get":
        this.headsAsked += 1;
        socket.hear(headsAnswer(this.world.heads, frame.requestId, frame.from));
        return;
      case "channel_data":
        this.#data(socket, frame.data);
        return;
      case "channel_close":
        this.#channels.delete(socket);
        return;
      case "mailbox_put":
        this.mailbox.push(frame);
        socket.hear(
          this.mailboxAnswer === "held"
            ? { type: "mailbox_held", clientMessageId: frame.clientMessageId }
            : { type: "mailbox_refused", clientMessageId: frame.clientMessageId, code: this.mailboxAnswer.refused },
        );
        return;
      default:
        return;
    }
  }

  gone(socket: FakeSocket): void {
    this.#channels.delete(socket);
  }

  /** The computer took a held message: every connection is told `delivered`. */
  deliver(clientMessageId: string): void {
    for (const socket of this.sockets) {
      socket.hear({ type: "delivered", clientMessageId });
    }
  }

  /** The relay ends the channel on `socket` with `reason`. */
  closeChannel(socket: FakeSocket, reason: "home_offline" | "home_restarted" | "restarting" | "refused"): void {
    this.#channels.delete(socket);
    socket.hear({ type: "channel_closed", reason });
  }

  #open(socket: FakeSocket, handshake: string): void {
    const ticket = this.ticket;
    if (this.state !== "online" || ticket === undefined) {
      socket.hear({ type: "channel_closed", reason: "home_offline" });
      return;
    }
    const message = decodeBase64url(handshake) ?? new Uint8Array();
    const responded = ok(this.world.runtime.respondChannel({ account: this.world.account, ticket: this.world.ticketId(ticket), message }));
    this.#channels.set(socket, { socket, channel: responded.channel, proven: false, reader: new FragmentReader() });
    socket.hear({ type: "channel_data", data: encodeBase64url(responded.message) });
  }

  #data(socket: FakeSocket, data: string): void {
    const held = this.#channels.get(socket);
    const channel = held?.channel;
    if (held === undefined || channel === undefined) {
      return;
    }
    const plaintext = ok(channel.open(decodeBase64url(data) ?? new Uint8Array())).plaintext;
    if (!held.proven) {
      const grant = this.grant === undefined ? {} : { intent: this.grant };
      const opener = ok(this.world.chain.verifyChannelProof({ proof: plaintext, hash: channel.hash, now: this.world.now, cancelled: [], ...grant }));
      this.proven.push(opener.by === "device" ? encodeBase64url(opener.device) : `grant:${encodeBase64url(opener.grant)}`);
      held.proven = true;
      return;
    }
    const taken = held.reader.take(plaintext);
    if (!taken.ok) {
      throw new Error(`the runtime refused a fragment: ${taken.code}`);
    }
    if (taken.frame !== undefined) {
      this.#inner(held, taken.frame);
    }
  }

  /** The runtime's Sylo, as much of it as the tests need. */
  #inner(held: Channel, text: string): void {
    const parsed = JSON.parse(text) as { readonly type: string } & Record<string, unknown>;
    this.inner.push(parsed.type);
    if (parsed.type === "hello") {
      this.helloGrants.push(parsed.grant);
    }
    const say = (frame: ServerFrame | RecordAnswerFrame) => this.#say(held, JSON.stringify({ v: 1, ...frame }));
    switch (parsed.type) {
      case "hello":
        say({
          type: "welcome",
          // as a relay answers: the lower of the client's minor and its own (rule 10)
          minor: Math.min(Number(parsed.minor), HOME_COMPANION_MINOR),
          serverMinor: HOME_COMPANION_MINOR,
          latestSeq: this.#seq,
          activationKey: this.innerActivation ?? encodeBase64url(this.world.runtime.keyObject),
        });
        return;
      case "ping":
        say({ type: "pong" });
        return;
      case "send":
        this.#seq += 1;
        say({ type: "ack", clientMessageId: String(parsed.clientMessageId), seq: this.#seq, at: this.world.now });
        return;
      case "record_request": {
        const request = recordRequestFrameSchema.parse(Object.fromEntries(Object.entries(parsed).filter(([name]) => name !== "v")));
        this.proofs.push(request.proof);
        const answer = this.#record(request);
        if (answer !== undefined) {
          for (const part of inParts(answer)) {
            say(part);
          }
        }
        return;
      }
      default:
        return;
    }
  }

  #record(asked: ReturnType<typeof recordRequestFrameSchema.parse>): RecordAnswerFrame | undefined {
    let request = asked;
    if (request.method === "GET") {
      const found = this.records.get(request.target);
      return found === undefined
        ? { type: "record_answer", requestId: request.requestId, status: 404, body: encodeBase64url(new TextEncoder().encode('{"error":"not_found"}')) }
        : { type: "record_answer", requestId: request.requestId, status: found.status, body: encodeBase64url(found.body) };
    }
    if (request.parts !== undefined) {
      // a body in parts is whole once its last part came
      const parts = this.#parts.get(request.requestId) ?? [];
      parts.push(bytesOf(request.body));
      this.#parts.set(request.requestId, parts);
      if (parts.length < request.parts) {
        return undefined;
      }
      this.#parts.delete(request.requestId);
      const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const part of parts) {
        whole.set(part, at);
        at += part.length;
      }
      request = { ...request, body: encodeBase64url(whole) };
    }
    if (this.diskFull) {
      return { type: "record_answer", requestId: request.requestId, status: 507, body: encodeBase64url(new TextEncoder().encode('{"error":"disk_full"}')) };
    }
    this.records.set(request.target, { status: 200, body: bytesOf(request.body) });
    return { type: "record_answer", requestId: request.requestId, status: 200, body: encodeBase64url(new TextEncoder().encode("{}")) };
  }

  /** The computer's Sylo speaks a frame on the phone's channel, unasked (the last socket's). */
  sayText(text: string): void {
    this.#say(this.#lastHeld(), text);
  }

  /** The computer's Sylo sends a binary message (a data plane part) on the phone's channel, as the edge's home relay does. */
  sayBinary(bytes: Uint8Array): void {
    const held = this.#lastHeld();
    for (const plaintext of cutBinary(bytes)) {
      const sealed = ok(held.channel?.seal(plaintext) ?? { ok: false, code: "closed" });
      held.socket.hear({ type: "channel_data", data: encodeBase64url(sealed.message) });
    }
  }

  #lastHeld(): Channel {
    const held = this.#channels.get(this.last);
    if (held === undefined) {
      throw new Error("no channel is open");
    }
    return held;
  }

  #say(held: Channel, text: string): void {
    for (const plaintext of cutFrame(text)) {
      const sealed = ok(held.channel?.seal(plaintext) ?? { ok: false, code: "closed" });
      held.socket.hear({ type: "channel_data", data: encodeBase64url(sealed.message) });
    }
  }
}

/** An answer over 1 MB in parts of 1 MB, as the computer sends one (client protocol, rule 956). */
function inParts(answer: RecordAnswerFrame): RecordAnswerFrame[] {
  const body = decodeBase64url(answer.body ?? "") ?? new Uint8Array();
  if (body.length <= RECORD_PART_BYTES) {
    return [answer];
  }
  const parts = Math.ceil(body.length / RECORD_PART_BYTES);
  return Array.from({ length: parts }, (_, part) => ({
    ...answer,
    body: encodeBase64url(body.subarray(part * RECORD_PART_BYTES, (part + 1) * RECORD_PART_BYTES)),
    part,
    parts,
  }));
}

function bytesOf(text: string | undefined): Uint8Array {
  return (text === undefined ? undefined : decodeBase64url(text)) ?? new Uint8Array();
}
