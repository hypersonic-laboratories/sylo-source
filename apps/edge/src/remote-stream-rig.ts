// A rig for the data plane's tests: the real `RemoteStream` and the real codec, the real attachment encoding of `sockets.ts` on fake sockets, and a scripted host (`FakeDataHost`)
// on a link with a settable one-way delay. No Durable Object: the relay is the unit, and `remote-stream.wire.test.ts` runs the same flow through the object.
import { OWN_SPEECH, receiveClientFrame, receiveDataPart } from "@sylo/protocol/client/codec";
import type { Block, DataSpeech } from "@sylo/protocol/data-plane";
import { type DataOut, FakeDataHost } from "./remote-fake-host.ts";
import { type DataHostFrame, RemoteStream, type StreamSealer } from "./remote-stream.ts";
import type { RecordContext } from "./sealed-store.ts";
import { channelsOf, setChannels } from "./sockets.ts";

export const HOST = "host-one";
export const SESSION = "11111111-1111-4111-8111-111111111111";

/** A device's socket: records what it is sent and keeps an attachment of at most 2 KiB, as the runtime does. */
export class FakeClient {
  readonly sent: (string | ArrayBuffer)[] = [];
  readyState = 1;
  /** Which of `data_receipts`, `data_list_whole`, `code_session_first` and `data_text_files` the device said; all unless a test says otherwise. */
  speech: DataSpeech = { receipts: true, whole: true, first: true, text: true };
  #attachment: unknown = null;

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== 1) {
      throw new Error("closed");
    }
    this.sent.push(copied(data));
  }

  serializeAttachment(value: unknown): void {
    const text = JSON.stringify(value);
    if (text.length > 2048) {
      throw new Error("attachment too large");
    }
    this.#attachment = JSON.parse(text);
  }

  deserializeAttachment(): unknown {
    return this.#attachment === null ? null : JSON.parse(JSON.stringify(this.#attachment));
  }

  close(): void {
    this.readyState = 3;
  }

  /** Every text frame received, parsed. */
  get frames(): Record<string, unknown>[] {
    return this.sent.filter((each): each is string => typeof each === "string").map((text) => JSON.parse(text) as Record<string, unknown>);
  }

  framesOf(type: string, chan?: number): Record<string, unknown>[] {
    return this.frames.filter((frame) => frame.type === type && (chan === undefined || frame.chan === chan));
  }

  get binary(): ArrayBuffer[] {
    return this.sent.filter((each): each is ArrayBuffer => typeof each !== "string");
  }
}

/** A sealer that is a cipher in the one way a test needs: what it returns holds none of what it was given, and opens back. */
export class XorSealer implements StreamSealer {
  seals = 0;
  readonly contexts: RecordContext[] = [];
  readonly plaintexts: string[] = [];

  seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array {
    this.seals += 1;
    this.contexts.push(ctx);
    this.plaintexts.push(new TextDecoder().decode(plaintext));
    const out = new Uint8Array(plaintext.length + 4);
    out.set([0x53, 0x45, 0x41, 0x4c]);
    plaintext.forEach((byte, index) => {
      out[index + 4] = byte ^ (0x5a + (index % 7));
    });
    return out;
  }

  open(_ctx: RecordContext, sealed: Uint8Array): Uint8Array {
    return sealed.slice(4).map((byte, index) => byte ^ (0x5a + (index % 7)));
  }
}

export interface RigOptions {
  /** Milliseconds one way on the host link; every frame either way waits this long. */
  readonly oneWayMs?: number;
  /** Milliseconds the host takes to answer an open. */
  readonly opMs?: number;
  readonly kinds?: readonly string[] | undefined;
  readonly closeAfterMs?: number;
}

/** A device's view of one channel, as a phone merges it: blocks by id, `reset` replacing, and the gaps and repeats it saw. */
export class View {
  blocks = new Map<string, Block>();
  epoch = -1;
  seq = 0;
  gaps = 0;
  /** Frames of a new epoch with no `reset`: a device would diverge without knowing. */
  silent = 0;
  resets = 0;
  frames = 0;
  ok = false;
  refused: string | undefined;
  ended = false;
  state: string | undefined;

  /** A device that holds blocks up to `have` (it keeps them across its own reconnects). */
  constructor(have?: { readonly epoch: number; readonly seq: number }, held: readonly Block[] = []) {
    if (have !== undefined) {
      this.epoch = have.epoch;
      this.seq = have.seq;
    }
    for (const block of held) {
      this.blocks.set(block.id, block);
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a device merges one frame in reading order: ok, refusal, end, blocks
  apply(frame: Record<string, unknown>): void {
    if (frame.type === "data_ok") {
      this.ok = true;
    } else if (frame.type === "data_refused") {
      this.refused = String(frame.code);
    } else if (frame.type === "data_end") {
      this.ended = true;
    } else if (frame.type === "data_blocks") {
      this.frames += 1;
      const blocks = frame.blocks as Block[];
      const seq = Number(frame.seq);
      const first = seq - blocks.length + 1;
      if (this.epoch >= 0 && frame.epoch !== this.epoch && frame.reset !== true) {
        this.silent += 1;
      }
      if (frame.reset === true || (this.epoch >= 0 && frame.epoch !== this.epoch)) {
        this.blocks = new Map();
        this.resets += 1;
      } else if (this.epoch < 0) {
        this.blocks = new Map();
      }
      if (frame.reset !== true && this.epoch >= 0 && blocks.length > 0 && first > this.seq + 1) {
        this.gaps += 1;
      }
      for (const block of blocks) {
        this.blocks.set(block.id, block);
      }
      this.epoch = Number(frame.epoch);
      this.seq = Math.max(frame.reset === true ? 0 : this.seq, seq);
      this.state = (frame.state as { state?: string } | undefined)?.state ?? this.state;
    }
  }

  get ids(): string[] {
    return [...this.blocks.values()].sort((a, b) => a.order.localeCompare(b.order)).map((block) => block.id);
  }
}

export class Rig {
  host = new FakeDataHost();
  readonly clients: FakeClient[] = [];
  readonly kv = new Map<string, unknown>();
  readonly writes: { key: string; value: unknown }[] = [];
  readonly sealer = new XorSealer();
  readonly toHost: Record<string, unknown>[] = [];
  /** The events the relay logged, with their fields. */
  readonly logs: { event: string; fields: Record<string, unknown> }[] = [];
  readonly oneWayMs: number;
  readonly opMs: number;
  kinds: readonly string[] | undefined;
  keys: boolean = true;
  refusal: string | undefined = undefined;
  /** Whether a socket may read a file by its path: false stands for a companion without `remote_any_client`. */
  paths: boolean = true;
  linked: boolean = true;
  /** The host's answers to the next this many `data_open`s are lost on the way back (a relay that never hears them). */
  lose = 0;
  /** While true the host's answers wait in `held` until `release` (an answer that is slow, not lost). */
  hold: boolean = false;
  readonly held: (() => void)[] = [];
  clock = 1_800_000_000_000;
  stream: RemoteStream;
  #pending = 0;
  #generation = 0;

  readonly closeAfterMs: number | undefined;

  constructor(options: RigOptions = {}) {
    this.closeAfterMs = options.closeAfterMs;
    this.oneWayMs = options.oneWayMs ?? 0;
    this.opMs = options.opMs ?? 0;
    this.kinds = "kinds" in options ? options.kinds : ["session", "page", "blob", "list"];
    this.stream = this.#build();
  }

  #build(): RemoteStream {
    return new RemoteStream({
      now: () => this.clock,
      clients: () => this.clients.filter((client) => client.readyState === 1) as unknown as WebSocket[],
      channelsOf: (socket) => channelsOf(socket),
      setChannels: (socket, channels) => setChannels(socket, channels),
      admit: () => this.refusal,
      mayReadPaths: () => this.paths,
      dataSpeech: (socket) => (socket as unknown as FakeClient).speech,
      hostKinds: () => (this.linked ? this.kinds : undefined),
      sendHost: (_hostId, text) => this.#toHost(text),
      sealer: () => (this.keys ? this.sealer : undefined),
      kv: {
        get: (key) => this.kv.get(key),
        put: (key, value) => {
          this.writes.push({ key, value });
          this.kv.set(key, value);
        },
      },
      log: (event, fields) => {
        this.logs.push({ event, fields });
      },
      ...(this.closeAfterMs === undefined ? {} : { closeAfterMs: this.closeAfterMs }),
    });
  }

  /** A new device socket that has said `data_plane`. */
  client(): FakeClient {
    const client = new FakeClient();
    this.clients.push(client);
    return client;
  }

  /** A device's frame, through the real codec as the object reads it. */
  send(client: FakeClient, frame: Record<string, unknown>): void {
    const received = receiveClientFrame("open", JSON.stringify({ v: 1, ...frame }), { role: "client", minor: OWN_SPEECH.minor, caps: OWN_SPEECH.caps });
    if (!received.ok) {
      throw new Error(`the codec refused ${String(frame.type)}: ${received.code}`);
    }
    const parsed = received.frame;
    if (parsed.type !== "data_open" && parsed.type !== "data_credit" && parsed.type !== "data_close") {
      throw new Error("not a data frame");
    }
    this.stream.client(client as unknown as WebSocket, parsed);
  }

  open(client: FakeClient, chan: number, members: Record<string, unknown> = {}): View {
    this.send(client, { type: "data_open", chan, kind: "remote_session", hostId: HOST, session: SESSION, ...members });
    return new View();
  }

  /** What a device has been sent on `chan`, as the device merges it. */
  view(client: FakeClient, chan: number, held?: View, skip = 0): View {
    const view = held === undefined ? new View() : new View({ epoch: held.epoch, seq: held.seq }, [...held.blocks.values()]);
    for (const frame of client.frames.slice(skip)) {
      if (frame.chan === chan) {
        view.apply(frame);
      }
    }
    return view;
  }

  #toHost(text: string): boolean {
    if (!this.linked) {
      return false;
    }
    const frame = JSON.parse(text) as Record<string, unknown>;
    this.toHost.push(frame);
    const generation = this.#generation;
    const lost = this.lose > 0 && frame.type === "data_open";
    if (lost) {
      this.lose -= 1;
    }
    const slow = this.hold;
    this.#later(this.oneWayMs + this.opMs + this.oneWayMs, () => {
      if (generation !== this.#generation) {
        return;
      }
      const answer = this.host.receive(frame as { type: string; chan: number });
      if (lost) {
        return;
      }
      if (slow) {
        this.held.push(() => this.deliver(answer));
      } else {
        this.deliver(answer);
      }
    });
    return true;
  }

  /** The answers held back reach the relay now, in the order they were made. */
  release(): void {
    for (const each of this.held.splice(0)) {
      each();
    }
  }

  #later(ms: number, work: () => void): void {
    this.#pending += 1;
    setTimeout(
      () => {
        this.#pending -= 1;
        work();
      },
      Math.max(0, ms),
    );
  }

  /** The host's frames reach the relay through the real codec, the way the bridge reads them, after the link's one-way delay (already counted for replies). */
  deliver(out: readonly DataOut[]): void {
    for (const each of out) {
      if (each instanceof Uint8Array) {
        const part = receiveDataPart("open", each.buffer.slice(each.byteOffset, each.byteOffset + each.byteLength) as ArrayBuffer, {
          role: "host",
          minor: OWN_SPEECH.minor,
          caps: OWN_SPEECH.caps,
        });
        if (!part.ok) {
          throw new Error(`the codec refused a part: ${part.code}`);
        }
        this.stream.part(HOST, part.part);
        continue;
      }
      const received = receiveClientFrame("open", JSON.stringify({ v: 1, ...each }), { role: "host", minor: OWN_SPEECH.minor, caps: OWN_SPEECH.caps });
      if (!received.ok) {
        throw new Error(`the codec refused ${each.type}: ${received.code}`);
      }
      this.stream.host(HOST, received.frame as DataHostFrame);
    }
  }

  /** The host pushes (after a file change), with the one-way delay. */
  push(out: readonly DataOut[]): void {
    const generation = this.#generation;
    this.#later(this.oneWayMs, () => {
      if (generation === this.#generation) {
        this.deliver(out);
      }
    });
  }

  /** Waits until no frame is in flight on the host link. */
  async settle(): Promise<void> {
    do {
      await new Promise((resolve) => setTimeout(resolve, 0));
    } while (this.#pending > 0);
  }

  /** The host link drops without a close frame: what was in flight is lost, the host keeps its session channels. */
  dropLink(): void {
    this.#generation += 1;
    this.linked = false;
    this.host.drop();
    this.stream.hostLost(HOST);
  }

  /** The host reconnects: its hello names the channels it kept. */
  relink(): void {
    this.linked = true;
    const hello = this.host.hello();
    this.stream.hostLinked(HOST, hello.streams);
  }

  /** The object is evicted and starts again over the sockets it had (hibernation): everything in memory is lost, the attachments stay. */
  evict(): void {
    // Frames in flight on the sockets that stay are still delivered, to the woken object. The clock has moved on, which seeds a new run of channel numbers.
    this.clock += 3_600_000;
    this.stream = this.#build();
  }

  /** A deploy: the object restarts and every socket, device and host, drops with no close frame. The devices return as new connections. */
  restart(): void {
    this.#generation += 1;
    for (const client of this.clients) {
      client.close();
    }
    this.host.drop();
    this.linked = false;
    this.clock += 3_600_000;
    this.stream = this.#build();
  }
}

function copied(data: string | ArrayBuffer | ArrayBufferView): string | ArrayBuffer {
  if (typeof data === "string" || !ArrayBuffer.isView(data)) {
    return data;
  }
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
}
