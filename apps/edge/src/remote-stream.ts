// Remote's data plane in your Sylo's Durable Object (client protocol, rules 1084 to 1086; device-host, rules 120 and 121): channels of blocks, pages, pictures and the session
// list relayed in memory between the person's devices and a computer's host. Nothing here is a tool call: no frame passes `callOn`, the line, the op ledger or the recorder,
// and a block's text is never read. One host channel serves every device watching the same session; a ring of the newest blocks answers a late joiner without the computer.
// All state is instance fields of the person's object. The only storage write is the sealed record (`#save`).
import {
  type DataBlocksFrame,
  type DataCloseFrame,
  type DataCreditFrame,
  type DataEndFrame,
  type DataOkFrame,
  type DataOpenFrame,
  type DataPart,
  type DataRefusal,
  type DataRefusedFrame,
  type DataSessionsFrame,
  type DataSpeech,
  DEFAULT_DATA_CREDIT,
  encodeDataPart,
  lowerDataFrame,
  MAX_CLIENT_CHANNELS,
  MAX_DATA_CREDIT,
  MAX_DATA_PART_BYTES,
  MAX_DATA_TAIL,
  type SessionEntry,
  type StreamState,
} from "@sylo/protocol/data-plane";
import { utf8Length } from "@sylo/protocol/json";
import type { Log } from "./log.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";

/** A ring keeps the newest blocks of a stream: at most this many, and this many bytes of their JSON. */
export const RING_BLOCKS = 1_500;
export const RING_BYTES = 2 * 1024 * 1024;
/** Every ring together; the least recently watched stream's ring goes first. */
export const RINGS_BYTES = 32 * 1024 * 1024;
/** The last viewer gone: the host's channel is closed this long after. */
export const CLOSE_AFTER_MS = 30_000;
/** A host's session and list channels live 90 s from the last credit (device-host rule 120, item 7): renewed once this long has passed, whenever the host speaks. */
export const RENEW_AFTER_MS = 45_000;
/**
 * A device asking again for a stream whose host open has gone unanswered this long has the host asked again. The earlier ask is still taken if it answers first (a slow
 * answer is not thrown away for a slower one). Without it, an answer lost on the way was recovered only by the computer's 90 s channel lease.
 */
export const ASK_AGAIN_MS = 5_000;
/** The sealed record of a host is written at most this often. */
export const SAVE_EVERY_MS = 30_000;
const FORCED_SAVE_FLOOR_MS = 5_000;
/** What a host channel is given at open, and how many consumed bytes are given back in one `data_credit`. */
const HOST_CREDIT = 4 * 1024 * 1024;
const CREDIT_BATCH = 1024 * 1024;
/** A frame to a device is cut here (the plane's frames may reach 960 KiB). */
const FRAME_CHUNK = 900 * 1024;
/** The channels one socket keeps in its attachment (2 KiB in all): the session and list ones. Pages and blobs are not kept; a woken object ends them. */
export const MAX_KEPT_CHANNELS = 8;
const RECORD_KEY = "remote.stream.";
const WIRE = '{"v":1,"type":"';

/** A channel of a device's socket as its attachment keeps it: ids and numbers only. */
export interface KeptChannel {
  readonly chan: number;
  readonly kind: "session" | "list";
  readonly hostId: string;
  readonly session?: string;
  readonly task?: string;
  /** The number of the host channel this device channel is served by. */
  readonly hostChan: number;
  /** A session channel whose first answer the device still waits for, and the position the device holds. */
  readonly waiting?: true;
  readonly have?: { readonly epoch: number; readonly seq: number };
}

/** The sealed record's keeper: the object's sealer while its keys are held. */
export type StreamSealer = Pick<Sealer, "seal" | "open">;

export interface RemoteStreamDeps {
  now(): number;
  /** The open sockets of the person's devices. */
  clients(): readonly WebSocket[];
  channelsOf(socket: WebSocket): readonly KeptChannel[];
  /** Keeps the socket's channels in its attachment; false when they do not fit (nothing was kept). */
  setChannels(socket: WebSocket, channels: readonly KeptChannel[]): boolean;
  /** `remote_read`'s own check of a computer: keys held, linked, lists the op. A refusal's code, or undefined. Writes nothing. */
  admit(hostId: string, op: "code_session_read" | "code_sessions"): string | undefined;
  /** Whether the socket may read a file by its path (`remote_blob` with a `path:` ref): a companion needs what `remote_file` needs of it (rule 1045), a full device always may. */
  mayReadPaths(socket: WebSocket): boolean;
  /**
   * Which of `data_receipts`, `data_list_whole` and `code_session_first` the socket speaks. Every frame to a device is lowered to it in `#write`, the one place a data frame leaves
   * for a device, so no device is sent a member its schema refuses. Absent: all three.
   */
  dataSpeech?(socket: WebSocket): DataSpeech;
  /** The channel kinds a connected host advertised, or undefined while it is not connected or advertised none. */
  hostKinds(hostId: string): readonly string[] | undefined;
  sendHost(hostId: string, text: string): boolean;
  /** One binary message up the host's own connection (an `attach_put` part); false when it has none here. Absent: none can. */
  sendHostBinary?(hostId: string, bytes: Uint8Array): boolean;
  /** How long an `attach_put` waits for the computer to hold a file: `PUT_WAIT_MS` when absent. */
  readonly putWaitMs?: number;
  sealer(): StreamSealer | undefined;
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  log: Log;
  /** How long after the last viewer the host's channel closes: `CLOSE_AFTER_MS` when absent. */
  readonly closeAfterMs?: number;
}

/** What a device's channel is once open. */
interface Viewer {
  readonly socket: WebSocket;
  readonly chan: number;
  /** `waiting`: the stream's first answer has not come; `lagged`: the device's credit ran out and it is behind. */
  mode: "waiting" | "live" | "lagged";
  credit: number;
  okSent: boolean;
  /** The seq of the last block this viewer was sent, in the stream's epoch. */
  sent: number;
  readonly have: { readonly epoch: number; readonly seq: number } | undefined;
}

interface RingEntry {
  readonly seq: number;
  readonly json: string;
  readonly bytes: number;
}

/** The newest blocks of a stream by id: a block sent again moves to the end. Everything above `floor` is here or has been replaced by a later entry. */
class Ring {
  readonly #entries = new Map<string, RingEntry>();
  #bytes = 0;
  floor = 0;

  get bytes(): number {
    return this.#bytes;
  }

  get size(): number {
    return this.#entries.size;
  }

  clear(floor: number): void {
    this.#entries.clear();
    this.#bytes = 0;
    this.floor = floor;
  }

  add(id: string, entry: RingEntry): void {
    const old = this.#entries.get(id);
    if (old !== undefined) {
      this.#bytes -= old.bytes;
      this.#entries.delete(id);
    }
    this.#entries.set(id, entry);
    this.#bytes += entry.bytes;
    while (this.#entries.size > RING_BLOCKS || (this.#bytes > RING_BYTES && this.#entries.size > 1)) {
      const first = this.#entries.entries().next().value;
      if (first === undefined) {
        break;
      }
      this.#entries.delete(first[0]);
      this.#bytes -= first[1].bytes;
      this.floor = Math.max(this.floor, first[1].seq);
    }
  }

  /** The entries above `seq`, oldest first. */
  after(seq: number): RingEntry[] {
    return [...this.#entries.values()].filter((entry) => entry.seq > seq);
  }

  newest(count: number): RingEntry[] {
    const all = [...this.#entries.values()];
    return all.slice(Math.max(0, all.length - count));
  }
}

interface Position {
  readonly epoch: number;
  readonly seq: number;
}

interface Stream {
  readonly key: string;
  readonly hostId: string;
  readonly session: string;
  readonly task: string | undefined;
  hostChan: number;
  /** `opening`: our `data_open` is out; `live`: answered; `gone`: the host is away or ended it. */
  phase: "opening" | "live" | "gone";
  /** Whether a frame of this epoch has been seen, so `epoch`, `seq` and the ring mean something. */
  known: boolean;
  epoch: number;
  seq: number;
  state: StreamState | undefined;
  turnEndedAt: number | undefined;
  since: Position | undefined;
  answered: boolean;
  /** When the host was last asked to open this stream. */
  askedAt: number;
  /** The host channel of an earlier ask nothing has answered yet: whichever of it and `hostChan` speaks first serves the stream, and the other is closed. */
  earlier: number | undefined;
  /** Whether the ring holds the newest blocks of the file (a backfill or the whole file), so it can answer a device that holds nothing of this epoch. */
  tailed: boolean;
  readonly ring: Ring;
  readonly viewers: Viewer[];
  lastWatched: number;
  consumed: number;
  lastCredit: number;
  idle: ReturnType<typeof setTimeout> | undefined;
}

interface HostList {
  readonly hostId: string;
  hostChan: number;
  phase: "opening" | "live" | "gone";
  known: boolean;
  readonly entries: Map<string, SessionEntry>;
  readonly viewers: Viewer[];
  consumed: number;
  lastCredit: number;
  idle: ReturnType<typeof setTimeout> | undefined;
}

/** A page or a blob channel: one device's, ended by the host's end. */
interface Transient {
  readonly kind: "page" | "blob";
  readonly socket: WebSocket;
  readonly chan: number;
  readonly hostId: string;
  readonly hostChan: number;
}

/** An `attach_put` channel: one file on its way to a computer, ended by the computer's answer, a timeout or the link's loss. */
interface Put {
  readonly hostId: string;
  readonly hostChan: number;
  readonly bytes: Uint8Array;
  readonly settle: (outcome: PutOutcome) => void;
}

/** What became of one file sent on an `attach_put` channel: held (`done`), refused with the computer's code, or not told (`offline`: no link; `timeout`). */
export type PutOutcome =
  | { readonly outcome: "done" }
  | { readonly outcome: "refused"; readonly code: DataRefusal }
  | { readonly outcome: "offline" | "timeout" };

/** The members of an `attach_put` open: the same a `code_session_attach` names, and the file's size. */
export interface PutOpen {
  readonly session: string;
  readonly folder: string;
  readonly attach: string;
  readonly what: "image" | "pdf" | "text";
  readonly name: string;
}

/** How long an `attach_put` waits for its answer before it lets the file go (the edge holds one file's bytes only this long). */
export const PUT_WAIT_MS = 30_000;

type Target =
  | { readonly kind: "put"; readonly put: Put }
  | { readonly kind: "session"; readonly stream: Stream }
  | { readonly kind: "list"; readonly list: HostList }
  | { readonly kind: "transient"; readonly open: Transient };

/** What a device's channel is, found by its socket and number. */
type Mine =
  | { readonly kind: "session"; readonly stream: Stream; readonly viewer: Viewer }
  | { readonly kind: "list"; readonly list: HostList; readonly viewer: Viewer }
  | { readonly kind: "transient"; readonly open: Transient };

interface SavedStream {
  readonly session: string;
  readonly epoch: number;
  readonly seq: number;
  readonly state?: StreamState["state"];
  readonly turnEndedAt?: number;
}

/** The host frames the plane carries: what the bridge hands over once the codec has checked them. */
export type DataHostFrame = DataOkFrame | DataRefusedFrame | DataBlocksFrame | DataSessionsFrame | DataEndFrame;

/** What the host bridge hands frames to. */
export interface DataSink {
  hostLinked(
    hostId: string,
    announced: readonly { readonly chan: number; readonly session: string; readonly task?: string; readonly epoch: number; readonly seq: number }[],
  ): void;
  hostLost(hostId: string): void;
  host(hostId: string, frame: DataHostFrame): void;
  hostRefused(hostId: string, chan: number): void;
  part(hostId: string, part: DataPart): void;
  /** The host spoke (a ping or any frame): leases that need it are renewed. */
  heard(hostId: string): void;
}

const recordContext = (hostId: string): RecordContext => ({ use: "record", scope: "core", kind: "remote-runs", id: `stream:${hostId}`, version: 1 });

/** The refusal a device is told for what `RemoteDesk` refused a read with. */
function refusalOf(code: string): DataRefusal {
  switch (code) {
    case "offline":
      return "offline";
    case "unsupported":
      return "unsupported";
    default:
      return "unavailable";
  }
}

export class RemoteStream implements DataSink {
  readonly #deps: RemoteStreamDeps;
  readonly #streams = new Map<string, Stream>();
  readonly #lists = new Map<string, HostList>();
  /** hostId to host channel to what it serves: a frame of a host reaches only what that host's own channels name. */
  readonly #hostChans = new Map<string, Map<number, Target>>();
  /** A device's channels, by its socket. */
  readonly #mine = new WeakMap<WebSocket, Map<number, Mine>>();
  readonly #saved = new Map<string, { at: number; dirty: boolean }>();
  /** The sealed record's last read for a host, for a list asked while its computer is away. */
  readonly #cold = new Map<string, SavedRecord>();
  #nextChan: number;

  constructor(deps: RemoteStreamDeps) {
    this.#deps = deps;
    // Seeded by the clock so a woken object never reuses a number of a page or blob the host still holds.
    this.#nextChan = 1 + (deps.now() % 1_000_000_000);
    this.#rebuild();
  }

  // ---- hibernation ---------------------------------------------------------------------------------------------------------------------------------

  /** A woken object rebuilds its streams from the sockets' attachments: ids only. The rings are lost; the devices' caches and the computer cover them. */
  #rebuild(): void {
    let kept = 0;
    for (const socket of this.#deps.clients()) {
      for (const channel of this.#deps.channelsOf(socket)) {
        this.#nextChan = Math.max(this.#nextChan, channel.hostChan + 1);
        const viewer = this.#viewer(socket, channel.chan, channel.have, DEFAULT_DATA_CREDIT, channel.waiting === true ? "waiting" : "live");
        viewer.okSent = channel.waiting !== true;
        if (channel.kind === "list") {
          const list = this.#listFor(channel.hostId, channel.hostChan, "live");
          list.viewers.push(viewer);
          this.#own(socket).set(channel.chan, { kind: "list", list, viewer });
        } else if (channel.session !== undefined) {
          const stream = this.#streamFor(channel.hostId, channel.session, channel.task, channel.hostChan, "live");
          // A device that was still waiting for its first answer keeps waiting: the answer in flight reaches the woken stream, which paints it.
          stream.answered = stream.answered && channel.waiting !== true;
          stream.viewers.push(viewer);
          this.#own(socket).set(channel.chan, { kind: "session", stream, viewer });
        }
        kept += 1;
      }
    }
    if (kept > 0) {
      this.#deps.log("remote.stream.rebuilt", { channels: kept, streams: this.#streams.size });
    }
  }

  // ---- a device's frames ---------------------------------------------------------------------------------------------------------------------------

  /** Takes a data-plane frame of an open connection that said `data_plane`. */
  client(socket: WebSocket, frame: DataOpenFrame | DataCreditFrame | DataCloseFrame): void {
    switch (frame.type) {
      case "data_open":
        this.#open(socket, frame);
        return;
      case "data_credit":
        this.#credit(socket, frame);
        return;
      case "data_close":
        this.#close(socket, frame.chan);
        return;
    }
  }

  /** A device's connection is over: every channel of it ends. */
  clientClosed(socket: WebSocket): void {
    const channels = this.#mine.get(socket);
    if (channels === undefined) {
      return;
    }
    for (const chan of [...channels.keys()]) {
      this.#close(socket, chan, false);
    }
    this.#mine.delete(socket);
  }

  #own(socket: WebSocket): Map<number, Mine> {
    let channels = this.#mine.get(socket);
    if (channels === undefined) {
      channels = new Map();
      this.#mine.set(socket, channels);
    }
    return channels;
  }

  #viewer(socket: WebSocket, chan: number, have: Position | undefined, credit: number, mode: Viewer["mode"]): Viewer {
    return { socket, chan, mode, credit, okSent: false, sent: have?.seq ?? 0, have };
  }

  #open(socket: WebSocket, frame: DataOpenFrame): void {
    const own = this.#own(socket);
    if (own.has(frame.chan)) {
      this.#refuse(socket, frame.chan, "invalid_args");
      return;
    }
    if (own.size >= MAX_CLIENT_CHANNELS) {
      this.#refuse(socket, frame.chan, "busy");
      return;
    }
    if (frame.kind === "remote_blob" && frame.ref?.startsWith("path:") === true && !this.#deps.mayReadPaths(socket)) {
      this.#refuse(socket, frame.chan, "denied");
      return;
    }
    const refused = this.#deps.admit(frame.hostId, frame.kind === "remote_list" ? "code_sessions" : "code_session_read");
    const cold = frame.kind === "remote_list" && refused === "offline" ? this.#record(frame.hostId) : undefined;
    if (refused !== undefined && cold === undefined) {
      this.#refuse(socket, frame.chan, refusalOf(refused));
      return;
    }
    const kinds = this.#deps.hostKinds(frame.hostId);
    const wanted = frame.kind.slice("remote_".length);
    if (cold === undefined && (kinds === undefined || !kinds.includes(wanted))) {
      this.#refuse(socket, frame.chan, "unsupported");
      return;
    }
    const credit = frame.credit ?? DEFAULT_DATA_CREDIT;
    switch (frame.kind) {
      case "remote_session":
        this.#openSession(socket, frame, credit);
        return;
      case "remote_list":
        this.#openList(socket, frame, credit, cold);
        return;
      case "remote_page":
      case "remote_blob":
        this.#openTransient(socket, frame, credit);
        return;
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a channel opened in reading order: checks, then one answer for the stream state
  #openSession(socket: WebSocket, frame: DataOpenFrame, credit: number): void {
    const session = frame.session;
    if (session === undefined) {
      this.#refuse(socket, frame.chan, "invalid_args");
      return;
    }
    const key = streamKey(frame.hostId, session, frame.task);
    const had = this.#streams.get(key);
    const stream = had ?? this.#streamFor(frame.hostId, session, frame.task, 0, "gone");
    const viewer = this.#viewer(socket, frame.chan, frame.have, credit, "waiting");
    if (
      !this.#keep(socket, {
        chan: frame.chan,
        kind: "session",
        hostId: frame.hostId,
        session,
        ...(frame.task === undefined ? {} : { task: frame.task }),
        hostChan: stream.hostChan,
        waiting: true,
        ...(frame.have === undefined ? {} : { have: frame.have }),
      })
    ) {
      if (had === undefined) {
        this.#streams.delete(key);
      }
      this.#refuse(socket, frame.chan, "busy");
      return;
    }
    stream.viewers.push(viewer);
    this.#own(socket).set(frame.chan, { kind: "session", stream, viewer });
    stream.lastWatched = this.#deps.now();
    stop(stream.idle);
    stream.idle = undefined;
    const have = frame.have;
    if (stream.phase === "live" && stream.known) {
      // The ring answers when it covers what the device holds; otherwise the computer is asked from the device's own position.
      this.#paint(stream, viewer);
      return;
    }
    if (stream.phase === "opening") {
      // A device behind where the open began needs the computer from further back.
      if (have !== undefined && stream.since !== undefined && have.epoch === stream.since.epoch && have.seq < stream.since.seq) {
        this.#reopen(stream, have);
      } else if (this.#deps.now() - stream.askedAt >= ASK_AGAIN_MS) {
        this.#askAgain(stream);
      }
      return;
    }
    if (!this.#openOnHost(stream, have)) {
      this.#drop(stream, viewer, "offline");
    }
  }

  #openList(socket: WebSocket, frame: DataOpenFrame, credit: number, cold: SavedRecord | undefined): void {
    const had = this.#lists.get(frame.hostId);
    const list = had ?? this.#listFor(frame.hostId, 0, "gone");
    const viewer = this.#viewer(socket, frame.chan, undefined, credit, "live");
    if (!this.#keep(socket, { chan: frame.chan, kind: "list", hostId: frame.hostId, hostChan: list.hostChan })) {
      if (had === undefined) {
        this.#lists.delete(frame.hostId);
      }
      this.#refuse(socket, frame.chan, "busy");
      return;
    }
    list.viewers.push(viewer);
    this.#own(socket).set(frame.chan, { kind: "list", list, viewer });
    stop(list.idle);
    list.idle = undefined;
    if (cold !== undefined && !list.known) {
      // The computer is away: the sealed record lists what it last had, and the live list replaces it when the computer is back.
      this.#sendOk(viewer, {});
      this.#sendSessions(viewer, list.hostId, cold.sessions, [], true);
      return;
    }
    if (list.known) {
      this.#sendOk(viewer, {});
      this.#sendSessions(viewer, list.hostId, [...list.entries.values()], [], true);
      // Held from before the computer's link went: what it holds is the list's last, so the computer is asked again, and its whole answer replaces it.
      if (list.phase === "gone") {
        this.#openListOnHost(list);
      }
      return;
    }
    if (list.phase === "gone") {
      this.#openListOnHost(list);
    }
  }

  #openTransient(socket: WebSocket, frame: DataOpenFrame, credit: number): void {
    const hostChan = this.#allocate();
    const kind = frame.kind === "remote_page" ? "page" : "blob";
    const open: Transient = { kind, socket, chan: frame.chan, hostId: frame.hostId, hostChan };
    const text = hostOpen({
      chan: hostChan,
      kind,
      credit,
      ...(frame.session === undefined ? {} : { session: frame.session }),
      ...(frame.task === undefined ? {} : { task: frame.task }),
      ...(frame.before === undefined ? {} : { before: frame.before }),
      ...(frame.after === undefined ? {} : { after: frame.after }),
      ...(frame.around === undefined ? {} : { around: frame.around }),
      ...(frame.limit === undefined ? {} : { limit: frame.limit }),
      ...(frame.ref === undefined ? {} : { ref: frame.ref }),
    });
    if (!this.#deps.sendHost(frame.hostId, text)) {
      this.#refuse(socket, frame.chan, "offline");
      return;
    }
    this.#own(socket).set(frame.chan, { kind: "transient", open });
    this.#chansOf(frame.hostId).set(hostChan, { kind: "transient", open });
    this.#deps.log("remote.stream.open", { kind });
  }

  #credit(socket: WebSocket, frame: DataCreditFrame): void {
    const mine = this.#mine.get(socket)?.get(frame.chan);
    if (mine === undefined) {
      return;
    }
    if (mine.kind === "transient") {
      // A page or blob has one asker: its credit is the host's.
      if (frame.bytes > 0) {
        this.#deps.sendHost(mine.open.hostId, JSON.stringify({ v: 1, type: "data_credit", chan: mine.open.hostChan, bytes: frame.bytes }));
      }
      return;
    }
    const { viewer } = mine;
    viewer.credit = Math.min(MAX_DATA_CREDIT, viewer.credit + frame.bytes);
    if (viewer.mode === "lagged" && viewer.credit > 0 && mine.kind === "session") {
      this.#paint(mine.stream, viewer);
    }
  }

  #close(socket: WebSocket, chan: number, persist = true): void {
    const own = this.#mine.get(socket);
    const mine = own?.get(chan);
    if (own === undefined || mine === undefined) {
      return;
    }
    own.delete(chan);
    if (mine.kind === "transient") {
      this.#chansOf(mine.open.hostId).delete(mine.open.hostChan);
      this.#deps.sendHost(mine.open.hostId, JSON.stringify({ v: 1, type: "data_close", chan: mine.open.hostChan }));
      return;
    }
    const group = mine.kind === "session" ? mine.stream.viewers : mine.list.viewers;
    const at = group.indexOf(mine.viewer);
    if (at >= 0) {
      group.splice(at, 1);
    }
    if (persist) {
      this.#persist(socket);
    }
    if (group.length === 0) {
      this.#idle(mine);
    }
  }

  /** The last viewer left: the record is written now, and the host's channel closes after `CLOSE_AFTER_MS`. */
  #idle(mine: Extract<Mine, { kind: "session" | "list" }>): void {
    if (mine.kind === "session") {
      const { stream } = mine;
      this.#save(stream.hostId, true);
      stop(stream.idle);
      stream.idle = setTimeout(() => this.#closeIdle(stream), this.#deps.closeAfterMs ?? CLOSE_AFTER_MS);
    } else {
      const { list } = mine;
      this.#save(list.hostId, true);
      stop(list.idle);
      list.idle = setTimeout(() => this.#closeIdleList(list), this.#deps.closeAfterMs ?? CLOSE_AFTER_MS);
    }
  }

  #closeIdle(stream: Stream): void {
    stream.idle = undefined;
    if (stream.viewers.length > 0 || this.#streams.get(stream.key) !== stream) {
      return;
    }
    this.#streams.delete(stream.key);
    this.#forgetEarlier(stream, stream.phase !== "gone");
    this.#chansOf(stream.hostId).delete(stream.hostChan);
    if (stream.phase !== "gone") {
      this.#deps.sendHost(stream.hostId, JSON.stringify({ v: 1, type: "data_close", chan: stream.hostChan }));
    }
    this.#deps.log("remote.stream.closed", { kind: "session", blocks: stream.ring.size, bytes: stream.ring.bytes });
  }

  #closeIdleList(list: HostList): void {
    list.idle = undefined;
    if (list.viewers.length > 0 || this.#lists.get(list.hostId) !== list) {
      return;
    }
    this.#lists.delete(list.hostId);
    this.#chansOf(list.hostId).delete(list.hostChan);
    if (list.phase !== "gone") {
      this.#deps.sendHost(list.hostId, JSON.stringify({ v: 1, type: "data_close", chan: list.hostChan }));
    }
  }

  #drop(stream: Stream, viewer: Viewer, code: DataRefusal): void {
    this.#refuse(viewer.socket, viewer.chan, code);
    this.#mine.get(viewer.socket)?.delete(viewer.chan);
    const at = stream.viewers.indexOf(viewer);
    if (at >= 0) {
      stream.viewers.splice(at, 1);
    }
    this.#persist(viewer.socket);
    if (stream.viewers.length === 0) {
      this.#streams.delete(stream.key);
      this.#chansOf(stream.hostId).delete(stream.hostChan);
      this.#forgetEarlier(stream, stream.phase !== "gone");
    }
  }

  // ---- the socket's attachment -----------------------------------------------------------------------------------------------------------------------

  /** The channels `socket` keeps with `extra` joined. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the kept channels of a socket: one case for each kind of channel and its waiting mark
  #keptOf(socket: WebSocket): KeptChannel[] {
    const kept: KeptChannel[] = [];
    for (const mine of this.#mine.get(socket)?.values() ?? []) {
      if (mine.kind === "session") {
        kept.push({
          chan: mine.viewer.chan,
          kind: "session",
          hostId: mine.stream.hostId,
          session: mine.stream.session,
          ...(mine.stream.task === undefined ? {} : { task: mine.stream.task }),
          hostChan: mine.stream.hostChan,
          ...(mine.viewer.mode === "waiting" ? { waiting: true as const, ...(mine.viewer.have === undefined ? {} : { have: mine.viewer.have }) } : {}),
        });
      } else if (mine.kind === "list") {
        kept.push({ chan: mine.viewer.chan, kind: "list", hostId: mine.list.hostId, hostChan: mine.list.hostChan });
      }
    }
    return kept;
  }

  /** Whether the new channel fits in the socket's attachment; it is kept if it does. */
  #keep(socket: WebSocket, channel: KeptChannel): boolean {
    const kept = this.#keptOf(socket);
    if (kept.length >= MAX_KEPT_CHANNELS) {
      return false;
    }
    return this.#deps.setChannels(socket, [...kept, channel]);
  }

  #persist(socket: WebSocket): void {
    this.#deps.setChannels(socket, this.#keptOf(socket));
  }

  // ---- the host's channels -----------------------------------------------------------------------------------------------------------------------

  #chansOf(hostId: string): Map<number, Target> {
    let chans = this.#hostChans.get(hostId);
    if (chans === undefined) {
      chans = new Map();
      this.#hostChans.set(hostId, chans);
    }
    return chans;
  }

  #allocate(): number {
    this.#nextChan = this.#nextChan >= 4_294_967_295 ? 1 : this.#nextChan + 1;
    return this.#nextChan;
  }

  #streamFor(hostId: string, session: string, task: string | undefined, hostChan: number, phase: Stream["phase"]): Stream {
    const key = streamKey(hostId, session, task);
    const had = this.#streams.get(key);
    if (had !== undefined) {
      return had;
    }
    const stream: Stream = {
      key,
      hostId,
      session,
      task,
      hostChan: hostChan === 0 ? this.#allocate() : hostChan,
      phase,
      known: false,
      epoch: 0,
      seq: 0,
      state: undefined,
      turnEndedAt: undefined,
      since: undefined,
      answered: false,
      askedAt: this.#deps.now(),
      earlier: undefined,
      tailed: false,
      ring: new Ring(),
      viewers: [],
      lastWatched: this.#deps.now(),
      consumed: 0,
      lastCredit: this.#deps.now(),
      idle: undefined,
    };
    // A stream read back after a wake is already answered: the computer's pushes continue on its channel.
    stream.answered = phase === "live";
    this.#streams.set(key, stream);
    this.#chansOf(hostId).set(stream.hostChan, { kind: "session", stream });
    return stream;
  }

  #listFor(hostId: string, hostChan: number, phase: HostList["phase"]): HostList {
    const had = this.#lists.get(hostId);
    if (had !== undefined) {
      return had;
    }
    const list: HostList = {
      hostId,
      hostChan: hostChan === 0 ? this.#allocate() : hostChan,
      phase,
      known: false,
      entries: new Map(),
      viewers: [],
      consumed: 0,
      lastCredit: this.#deps.now(),
      idle: undefined,
    };
    this.#lists.set(hostId, list);
    this.#chansOf(hostId).set(list.hostChan, { kind: "list", list });
    return list;
  }

  /** Opens (or re-opens) a stream's channel on its host, from `since` when a device or the stream holds a position. */
  #openOnHost(stream: Stream, since: Position | undefined): boolean {
    this.#forgetEarlier(stream);
    this.#chansOf(stream.hostId).delete(stream.hostChan);
    stream.askedAt = this.#deps.now();
    stream.hostChan = this.#allocate();
    this.#chansOf(stream.hostId).set(stream.hostChan, { kind: "session", stream });
    stream.since = since;
    stream.answered = false;
    stream.consumed = 0;
    stream.lastCredit = this.#deps.now();
    const sent = this.#deps.sendHost(
      stream.hostId,
      hostOpen({
        chan: stream.hostChan,
        kind: "session",
        credit: HOST_CREDIT,
        session: stream.session,
        ...(stream.task === undefined ? {} : { task: stream.task }),
        ...(since === undefined ? {} : { since }),
      }),
    );
    stream.phase = sent ? "opening" : "gone";
    this.#rekept(stream);
    this.#deps.log("remote.stream.open", { kind: "session", resumed: since === undefined ? 0 : 1, sent: sent ? 1 : 0 });
    return sent;
  }

  /** An open still unanswered is asked again on a new channel from the same position; the unanswered one stays the stream's until either speaks. */
  #askAgain(stream: Stream): void {
    const earlier = stream.hostChan;
    if (!this.#openOnHost(stream, stream.since)) {
      return;
    }
    stream.earlier = earlier;
    this.#chansOf(stream.hostId).set(earlier, { kind: "session", stream });
  }

  /** The earlier ask is let go of: closed on the host when the link still holds it. */
  #forgetEarlier(stream: Stream, close = true): void {
    if (stream.earlier === undefined) {
      return;
    }
    this.#chansOf(stream.hostId).delete(stream.earlier);
    if (close) {
      this.#deps.sendHost(stream.hostId, JSON.stringify({ v: 1, type: "data_close", chan: stream.earlier }));
    }
    stream.earlier = undefined;
  }

  /**
   * A frame on one of two asks: the first channel to speak serves the stream and the other is closed. An end or a refusal of either ask while the other is out only lets that one go. False when
   * the frame is not for the stream.
   */
  #settleAsk(stream: Stream, frame: DataHostFrame): boolean {
    if (frame.chan === stream.hostChan) {
      if (stream.earlier !== undefined && (frame.type === "data_end" || frame.type === "data_refused")) {
        // the later ask is gone on the host, but the earlier one may still answer: it is the stream's channel again
        this.#chansOf(stream.hostId).delete(stream.hostChan);
        stream.hostChan = stream.earlier;
        stream.earlier = undefined;
        this.#rekept(stream);
        return false;
      }
      this.#forgetEarlier(stream);
      return true;
    }
    if (frame.chan !== stream.earlier) {
      return false;
    }
    if (frame.type === "data_end" || frame.type === "data_refused") {
      // the host has already let it go
      this.#forgetEarlier(stream, false);
      return false;
    }
    const later = stream.hostChan;
    this.#chansOf(stream.hostId).delete(later);
    this.#deps.sendHost(stream.hostId, JSON.stringify({ v: 1, type: "data_close", chan: later }));
    stream.hostChan = frame.chan;
    stream.earlier = undefined;
    this.#rekept(stream);
    return true;
  }

  /** Moves a live stream to a new host channel from `since`; the old one is closed. Blocks the old one still had in flight are dropped and come again from `since`. */
  #reopen(stream: Stream, since: Position | undefined): void {
    if (stream.phase !== "gone") {
      this.#deps.sendHost(stream.hostId, JSON.stringify({ v: 1, type: "data_close", chan: stream.hostChan }));
    }
    if (since !== undefined && stream.known && since.epoch === stream.epoch) {
      // What the ring holds above `since` is what the computer will send again: the floor drops to it.
      stream.ring.floor = Math.min(stream.ring.floor, since.seq);
    }
    if (!this.#openOnHost(stream, since)) {
      for (const viewer of [...stream.viewers]) {
        this.#drop(stream, viewer, "offline");
      }
    }
  }

  #openListOnHost(list: HostList): void {
    this.#chansOf(list.hostId).delete(list.hostChan);
    list.hostChan = this.#allocate();
    this.#chansOf(list.hostId).set(list.hostChan, { kind: "list", list });
    list.consumed = 0;
    list.lastCredit = this.#deps.now();
    const sent = this.#deps.sendHost(list.hostId, hostOpen({ chan: list.hostChan, kind: "list", credit: HOST_CREDIT }));
    list.phase = sent ? "opening" : "gone";
    for (const viewer of list.viewers) {
      this.#persist(viewer.socket);
    }
  }

  /** Streams that moved to a new host channel number are kept with it in their viewers' attachments. */
  #rekept(stream: Stream): void {
    for (const viewer of stream.viewers) {
      this.#persist(viewer.socket);
    }
  }

  // ---- a host's frames -----------------------------------------------------------------------------------------------------------------------------

  host(hostId: string, frame: DataHostFrame): void {
    this.heard(hostId);
    const target = this.#hostChans.get(hostId)?.get(frame.chan);
    if (target === undefined) {
      // A channel nobody here holds (an object that woke, a viewer that left): it is closed on the host so it stops pushing.
      if (frame.type !== "data_end" && frame.type !== "data_refused") {
        this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_close", chan: frame.chan }));
      }
      return;
    }
    switch (target.kind) {
      case "put":
        this.#onPut(target.put, frame);
        return;
      case "session":
        this.#onStream(target.stream, frame);
        return;
      case "list":
        this.#onList(target.list, frame);
        return;
      case "transient":
        this.#onTransient(target.open, frame);
        return;
    }
  }

  /** A frame of the host's the edge refused (it names no channel it can trust past this number): the channel's viewers are told `failed` and the host closes it. */
  hostRefused(hostId: string, chan: number): void {
    this.host(hostId, { type: "data_refused", chan, code: "failed" });
    this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_close", chan }));
  }

  heard(hostId: string): void {
    const now = this.#deps.now();
    for (const stream of this.#streams.values()) {
      if (stream.hostId === hostId && stream.phase !== "gone" && stream.viewers.length > 0 && now - stream.lastCredit >= RENEW_AFTER_MS) {
        stream.lastCredit = now;
        this.#giveCredit(stream.hostId, stream.hostChan, stream.consumed);
        stream.consumed = 0;
      }
    }
    const list = this.#lists.get(hostId);
    if (list !== undefined && list.phase !== "gone" && list.viewers.length > 0 && now - list.lastCredit >= RENEW_AFTER_MS) {
      list.lastCredit = now;
      this.#giveCredit(list.hostId, list.hostChan, list.consumed);
      list.consumed = 0;
    }
  }

  #giveCredit(hostId: string, chan: number, bytes: number): void {
    this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_credit", chan, bytes: Math.min(bytes, MAX_DATA_CREDIT) }));
  }

  /** What the host was sent is given back as it is passed on, so the host's credit never runs out while a device reads. */
  #consumed(owner: Stream | HostList, bytes: number): void {
    owner.consumed += bytes;
    if (owner.consumed >= CREDIT_BATCH) {
      this.#giveCredit(owner.hostId, owner.hostChan, owner.consumed);
      owner.consumed = 0;
      owner.lastCredit = this.#deps.now();
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over a host frame for a stream and what each viewer is owed
  #onStream(stream: Stream, frame: DataHostFrame): void {
    if (!this.#settleAsk(stream, frame)) {
      return;
    }
    switch (frame.type) {
      case "data_ok": {
        stream.phase = "live";
        const since = stream.since;
        if (!stream.known && since !== undefined && frame.epoch === since.epoch && frame.seq === since.seq) {
          // Nothing happened since the device's position: the stream stands where it did.
          stream.known = true;
          stream.epoch = frame.epoch;
          stream.seq = frame.seq;
          stream.ring.clear(frame.seq);
          stream.tailed = frame.seq === 0;
          stream.answered = true;
        }
        for (const viewer of stream.viewers) {
          if (viewer.mode === "waiting" && !viewer.okSent) {
            this.#sendOk(viewer, frame.epoch === undefined || frame.seq === undefined ? {} : { epoch: frame.epoch, seq: frame.seq });
          }
        }
        if (stream.answered) {
          this.#paintWaiting(stream);
        }
        return;
      }
      case "data_refused":
        this.#deps.log("remote.stream.host_refused", { kind: "session", code: frame.code });
        for (const viewer of [...stream.viewers]) {
          this.#refuse(viewer.socket, viewer.chan, frame.code);
          this.#mine.get(viewer.socket)?.delete(viewer.chan);
          this.#persist(viewer.socket);
        }
        stream.viewers.length = 0;
        this.#streams.delete(stream.key);
        this.#chansOf(stream.hostId).delete(stream.hostChan);
        return;
      case "data_end":
        // The host ended the channel (its lease ran out): the viewers it still has are served from a new one, from the position the stream holds.
        stream.phase = "gone";
        if (stream.viewers.length > 0) {
          this.#openOnHost(stream, stream.known ? { epoch: stream.epoch, seq: stream.seq } : undefined);
        }
        return;
      case "data_blocks":
        this.#onBlocks(stream, frame);
        return;
      case "data_sessions":
        return;
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one frame in reading order: gap, ring, position, fan-out, paint
  #onBlocks(stream: Stream, frame: DataBlocksFrame): void {
    const { blocks } = frame;
    const first = frame.seq - blocks.length + 1;
    if (stream.known && frame.epoch < stream.epoch) {
      // A file's epoch only grows: a frame of an older one is a channel's late word, and is not passed on.
      return;
    }
    const reset = frame.reset === true || (stream.known && frame.epoch !== stream.epoch);
    if (!reset && stream.known && blocks.length > 0 && first > stream.seq + 1) {
      // A gap: blocks were missed between the stream's position and this frame. It is dropped and the computer sends again from the position.
      this.#deps.log("remote.stream.gap", { missed: first - stream.seq - 1 });
      this.#reopen(stream, { epoch: stream.epoch, seq: stream.seq });
      return;
    }
    const jsons = blocks.map((block) => JSON.stringify(block));
    if (reset || !stream.known) {
      stream.ring.clear(reset || stream.since === undefined || stream.since.epoch !== frame.epoch ? first - 1 : stream.since.seq);
      stream.tailed = reset || stream.ring.floor === 0;
    }
    jsons.forEach((json, index) => {
      const block = blocks[index];
      if (block !== undefined) {
        stream.ring.add(block.id, { seq: first + index, json, bytes: utf8Length(json) });
      }
    });
    stream.known = true;
    stream.epoch = frame.epoch;
    stream.seq = Math.max(frame.seq, reset ? 0 : stream.seq);
    if (frame.state !== undefined) {
      if (stream.state?.state === "working" && frame.state.state !== "working") {
        stream.turnEndedAt = this.#deps.now();
      }
      stream.state = frame.state;
    }
    stream.lastWatched = this.#deps.now();
    this.#trimRings(stream);
    const { type: _t, chan: _c, blocks: _b, ...given } = frame;
    // A reset the stream inferred from a new epoch is said to the viewers too, so no device diverges without being told.
    const rest = reset ? { ...given, reset: true } : given;
    const text = (chan: number) => `${WIRE}data_blocks","chan":${chan},${JSON.stringify(rest).slice(1, -1)},"blocks":[${jsons.join(",")}]}`;
    const bytes = jsons.reduce((sum, json) => sum + json.length, 0) + 64;
    for (const viewer of stream.viewers) {
      if (viewer.mode === "waiting") {
        continue;
      }
      this.#deliver(viewer, text(viewer.chan), bytes, frame.seq);
    }
    this.#consumed(stream, bytes);
    this.#dirty(stream.hostId);
    if (!stream.answered && frame.more !== true) {
      stream.answered = true;
    }
    if (stream.answered) {
      this.#paintWaiting(stream);
    }
    this.#save(stream.hostId, false);
    this.#deps.log("remote.stream.blocks", { blocks: blocks.length, bytes, viewers: stream.viewers.length, reset: reset ? 1 : 0 });
  }

  /** A pushed frame to a live viewer, or the viewer falls behind when its credit is gone. */
  #deliver(viewer: Viewer, text: string, bytes: number, seq: number): void {
    if (viewer.mode === "lagged" || viewer.credit < bytes) {
      viewer.mode = "lagged";
      return;
    }
    viewer.credit -= bytes;
    viewer.sent = seq;
    this.#write(viewer.socket, text);
  }

  #paintWaiting(stream: Stream): void {
    for (const viewer of stream.viewers) {
      if (viewer.mode === "waiting") {
        this.#paint(stream, viewer);
      }
    }
  }

  /**
   * A viewer's first frames: what the ring holds above the device's position when it covers it, else the newest blocks with `reset`. A lagged viewer is brought up the same way
   * from the last block it was sent.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a viewer painted in chunks from the ring in reading order
  #paint(stream: Stream, viewer: Viewer): void {
    if (!viewer.okSent) {
      this.#sendOk(viewer, { epoch: stream.epoch, seq: stream.seq });
    }
    const have = viewer.mode === "lagged" ? { epoch: stream.epoch, seq: viewer.sent } : viewer.have;
    const covered = have !== undefined && have.epoch === stream.epoch && have.seq >= stream.ring.floor && have.seq <= stream.seq;
    if (!covered && !stream.tailed) {
      // The ring holds neither what the device is missing nor the newest blocks: the computer is asked from the device's own position, and the device is painted from its answer.
      viewer.mode = "waiting";
      this.#reopen(stream, have);
      return;
    }
    const entries = covered ? stream.ring.after(have.seq) : stream.ring.newest(MAX_DATA_TAIL);
    const wasWaiting = viewer.mode === "waiting";
    viewer.mode = "live";
    let from = 0;
    let more = false;
    do {
      let bytes = 0;
      let to = from;
      while (to < entries.length && (to === from || bytes + (entries[to]?.bytes ?? 0) < FRAME_CHUNK)) {
        bytes += entries[to]?.bytes ?? 0;
        to += 1;
      }
      more = to < entries.length;
      const chunk = entries.slice(from, to);
      const seq = chunk.length === 0 ? stream.seq : (chunk[chunk.length - 1]?.seq ?? stream.seq);
      const head = `${WIRE}data_blocks","chan":${viewer.chan},"epoch":${stream.epoch},"seq":${seq}`;
      const reset = !covered && from === 0 ? ',"reset":true' : "";
      const state = !more && stream.state !== undefined ? `,"state":${JSON.stringify(stream.state)}` : "";
      const text = `${head}${reset}${state},"blocks":[${chunk.map((entry) => entry.json).join(",")}]${more ? ',"more":true' : ""}}`;
      viewer.credit -= bytes + 64;
      viewer.sent = seq;
      this.#write(viewer.socket, text);
      from = to;
    } while (more);
    if (wasWaiting) {
      this.#persist(viewer.socket);
    }
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one switch over a host frame for the list
  #onList(list: HostList, frame: DataHostFrame): void {
    switch (frame.type) {
      case "data_ok":
        list.phase = "live";
        for (const viewer of list.viewers) {
          if (!viewer.okSent) {
            this.#sendOk(viewer, {});
          }
        }
        return;
      case "data_refused":
        this.#deps.log("remote.stream.host_refused", { kind: "list", code: frame.code });
        for (const viewer of [...list.viewers]) {
          this.#refuse(viewer.socket, viewer.chan, frame.code);
          this.#mine.get(viewer.socket)?.delete(viewer.chan);
          this.#persist(viewer.socket);
        }
        list.viewers.length = 0;
        this.#lists.delete(list.hostId);
        this.#chansOf(list.hostId).delete(list.hostChan);
        return;
      case "data_end":
        list.phase = "gone";
        if (list.viewers.length > 0) {
          this.#openListOnHost(list);
        }
        return;
      case "data_sessions": {
        if (!list.known && frame.full !== true) {
          // A list rebuilt after a wake holds nothing: a delta would make a part of it the whole, and the sealed record would be written over with it. The computer is asked for the whole.
          this.#deps.sendHost(list.hostId, JSON.stringify({ v: 1, type: "data_close", chan: list.hostChan }));
          this.#openListOnHost(list);
          return;
        }
        if (frame.full === true) {
          list.entries.clear();
        }
        for (const removed of frame.removes) {
          list.entries.delete(removed);
        }
        for (const entry of frame.upserts) {
          list.entries.set(entry.session, { ...entry, hostId: list.hostId });
        }
        list.known = true;
        const body = JSON.stringify({
          ...(frame.full === true ? { full: true } : {}),
          upserts: frame.upserts.map((entry) => ({ ...entry, hostId: list.hostId })),
          removes: frame.removes,
        }).slice(1, -1);
        const bytes = body.length + 64;
        for (const viewer of list.viewers) {
          if (viewer.credit >= bytes) {
            viewer.credit -= bytes;
            this.#write(viewer.socket, `${WIRE}data_sessions","chan":${viewer.chan},${body}}`);
          }
        }
        this.#consumed(list, bytes);
        this.#dirty(list.hostId);
        this.#save(list.hostId, false);
        return;
      }
      case "data_blocks":
        return;
    }
  }

  #onTransient(open: Transient, frame: DataHostFrame): void {
    const finished = frame.type === "data_end" || frame.type === "data_refused";
    if (finished) {
      this.#chansOf(open.hostId).delete(open.hostChan);
      this.#mine.get(open.socket)?.delete(open.chan);
    }
    switch (frame.type) {
      case "data_ok": {
        const { type: _t, chan: _c, ...rest } = frame;
        this.#write(open.socket, rekeyed("data_ok", open.chan, rest));
        return;
      }
      case "data_blocks": {
        const { type: _t, chan: _c, ...rest } = frame;
        this.#write(open.socket, rekeyed("data_blocks", open.chan, rest));
        return;
      }
      case "data_end":
        this.#write(open.socket, `${WIRE}data_end","chan":${open.chan}}`);
        return;
      case "data_refused":
        this.#deps.log("remote.stream.host_refused", { kind: open.kind, code: frame.code });
        this.#refuse(open.socket, open.chan, frame.code);
        return;
      case "data_sessions":
        return;
    }
  }

  // ---- a file sent up to a computer ----------------------------------------------------------------------------------------------------------------

  /**
   * Sends one file to a computer that lists the `attach_put` kind: a `data_open` that names it, then, once the computer's checks have passed (`data_ok`), the bytes as binary parts
   * (one up to 900 KiB, two up to 1.8 MiB), and the answer is the computer's `data_end` (held), its refusal, or `timeout` after `putWaitMs`. Nothing is kept here past the answer:
   * the bytes are the caller's, held only while this waits (one file per channel).
   */
  put(hostId: string, open: PutOpen, bytes: Uint8Array): Promise<PutOutcome> {
    const chans = this.#chansOf(hostId);
    const hostChan = this.#allocate();
    return new Promise<PutOutcome>((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (outcome: PutOutcome): void => {
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        if (chans.get(hostChan)?.kind === "put") {
          chans.delete(hostChan);
          if (outcome.outcome === "timeout") {
            this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_close", chan: hostChan }));
          }
        }
        this.#deps.log("remote.stream.put", { result: outcome.outcome === "refused" ? outcome.code : outcome.outcome, bytes: bytes.byteLength });
        resolve(outcome);
      };
      chans.set(hostChan, { kind: "put", put: { hostId, hostChan, bytes, settle } });
      timer = setTimeout(() => settle({ outcome: "timeout" }), this.#deps.putWaitMs ?? PUT_WAIT_MS);
      const sent = this.#deps.sendHost(hostId, hostOpen({ chan: hostChan, kind: "attach_put", credit: 0, ...open, total: bytes.byteLength }));
      if (!sent || this.#deps.sendHostBinary === undefined) {
        settle({ outcome: "offline" });
      }
    });
  }

  #onPut(put: Put, frame: DataHostFrame): void {
    switch (frame.type) {
      case "data_ok": {
        const parts = Math.max(1, Math.ceil(put.bytes.byteLength / MAX_DATA_PART_BYTES));
        for (let part = 1; part <= parts; part++) {
          const slice = put.bytes.subarray((part - 1) * MAX_DATA_PART_BYTES, part * MAX_DATA_PART_BYTES);
          if (this.#deps.sendHostBinary?.(put.hostId, encodeDataPart({ chan: put.hostChan, part, last: part === parts, bytes: slice })) !== true) {
            put.settle({ outcome: "offline" });
            return;
          }
        }
        return;
      }
      case "data_end":
        put.settle({ outcome: "done" });
        return;
      case "data_refused":
        put.settle({ outcome: "refused", code: frame.code });
        return;
      default:
    }
  }

  /** A binary part of a host: the header re-keyed to the device's channel, relayed to the one that asked and kept nowhere. */
  part(hostId: string, part: DataPart): void {
    this.heard(hostId);
    const target = this.#hostChans.get(hostId)?.get(part.chan);
    if (target === undefined || target.kind !== "transient" || target.open.kind !== "blob") {
      this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_close", chan: part.chan }));
      return;
    }
    try {
      const message = encodeDataPart({ chan: target.open.chan, part: part.part, last: part.last, bytes: part.bytes });
      target.open.socket.send(message);
    } catch {
      // Closed meanwhile: its close ends the channel.
    }
    this.#deps.log("remote.stream.part", { bytes: part.bytes.byteLength, last: part.last ? 1 : 0 });
  }

  // ---- a host linking and leaving -------------------------------------------------------------------------------------------------------------------

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a host linking: adopt, close or open each stream in reading order
  hostLinked(
    hostId: string,
    announced: readonly { readonly chan: number; readonly session: string; readonly task?: string; readonly epoch: number; readonly seq: number }[],
  ): void {
    const taken = new Set<number>();
    // A page or a blob lived on the connection that is gone: its device is told, not left waiting.
    this.#endTransients(hostId);
    for (const stream of this.#streams.values()) {
      if (stream.hostId !== hostId) {
        continue;
      }
      if (stream.viewers.length === 0) {
        stream.phase = "gone";
        continue;
      }
      const same = announced.find((each) => each.session === stream.session && each.task === stream.task);
      if (same !== undefined && stream.known && same.epoch === stream.epoch && same.seq === stream.seq) {
        // The computer kept the channel at the position the stream holds: adopted, with nothing sent twice.
        taken.add(same.chan);
        this.#chansOf(hostId).delete(stream.hostChan);
        stream.hostChan = same.chan;
        this.#chansOf(hostId).set(same.chan, { kind: "session", stream });
        stream.phase = "live";
        stream.lastCredit = this.#deps.now();
        this.#giveCredit(hostId, same.chan, HOST_CREDIT);
        this.#rekept(stream);
        continue;
      }
      if (same !== undefined) {
        this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_close", chan: same.chan }));
        taken.add(same.chan);
      }
      stream.phase = "gone";
      this.#openOnHost(stream, stream.known ? { epoch: stream.epoch, seq: stream.seq } : undefined);
    }
    for (const each of announced) {
      if (!taken.has(each.chan)) {
        this.#deps.sendHost(hostId, JSON.stringify({ v: 1, type: "data_close", chan: each.chan }));
      }
    }
    const list = this.#lists.get(hostId);
    if (list !== undefined && list.viewers.length > 0) {
      this.#openListOnHost(list);
    }
    this.#deps.log("remote.stream.linked", { announced: announced.length, adopted: taken.size });
  }

  hostLost(hostId: string): void {
    for (const stream of this.#streams.values()) {
      if (stream.hostId === hostId) {
        stream.phase = "gone";
        // the link that carried the earlier ask is gone with it
        this.#forgetEarlier(stream, false);
      }
    }
    const list = this.#lists.get(hostId);
    if (list !== undefined) {
      list.phase = "gone";
    }
    this.#endTransients(hostId);
    this.#save(hostId, true);
  }

  #endTransients(hostId: string): void {
    for (const [chan, target] of [...(this.#hostChans.get(hostId) ?? [])]) {
      if (target.kind === "put") {
        target.put.settle({ outcome: "offline" });
      }
      if (target.kind === "transient") {
        this.#chansOf(hostId).delete(chan);
        this.#mine.get(target.open.socket)?.delete(target.open.chan);
        this.#refuse(target.open.socket, target.open.chan, "offline");
      }
    }
  }

  // ---- reading --------------------------------------------------------------------------------------------------------------------------------------

  /** What a stream stands at, for the lab lanes: whether a turn ended and when, from the stream and not from a read. */
  stateOf(
    hostId: string,
    session: string,
  ): { readonly state: StreamState["state"] | undefined; readonly turnEndedAt: number | undefined; readonly epoch: number; readonly seq: number } | undefined {
    const stream = this.#streams.get(streamKey(hostId, session, undefined));
    return stream === undefined || !stream.known
      ? undefined
      : { state: stream.state?.state, turnEndedAt: stream.turnEndedAt, epoch: stream.epoch, seq: stream.seq };
  }

  /** Streams and lists held, for tests and logs. */
  held(): { readonly streams: number; readonly lists: number } {
    return { streams: this.#streams.size, lists: this.#lists.size };
  }

  // ---- the sealed record ---------------------------------------------------------------------------------------------------------------------------

  #dirty(hostId: string): void {
    const kept = this.#saved.get(hostId);
    if (kept === undefined) {
      this.#saved.set(hostId, { at: 0, dirty: true });
    } else {
      kept.dirty = true;
    }
  }

  /**
   * The only storage write in this file: a host's session list and each stream's `{epoch, seq, state, turnEndedAt}`, sealed to `core` by the object's sealer, at most
   * once in `SAVE_EVERY_MS` per host and when the last viewer leaves, and skipped while no keys are held.
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the sealed record: when to write, what to write, and the failure
  #save(hostId: string, force: boolean): void {
    const kept = this.#saved.get(hostId);
    if (kept === undefined || !kept.dirty) {
      return;
    }
    const now = this.#deps.now();
    // A forced write still waits a short while after the last one: a device opening and closing a channel must not make a sealed write each time.
    if (now - kept.at < (force ? FORCED_SAVE_FLOOR_MS : SAVE_EVERY_MS)) {
      return;
    }
    const sealer = this.#deps.sealer();
    if (sealer === undefined) {
      return;
    }
    const list = this.#lists.get(hostId);
    const sessions: SavedStream[] = [];
    for (const stream of this.#streams.values()) {
      if (stream.hostId === hostId && stream.known && stream.task === undefined) {
        sessions.push({
          session: stream.session,
          epoch: stream.epoch,
          seq: stream.seq,
          ...(stream.state === undefined ? {} : { state: stream.state.state }),
          ...(stream.turnEndedAt === undefined ? {} : { turnEndedAt: stream.turnEndedAt }),
        });
      }
    }
    const record: SavedRecord = {
      // A list not yet known (rebuilt after a wake) is not the computer's whole list: the record's own stays.
      sessions: list === undefined || !list.known ? (this.#record(hostId)?.sessions ?? []) : [...list.entries.values()].map(withoutHost),
      streams: sessions,
    };
    try {
      this.#deps.kv.put(`${RECORD_KEY}${hostId}`, sealer.seal(recordContext(hostId), new TextEncoder().encode(JSON.stringify(record))));
      kept.at = now;
      kept.dirty = false;
      this.#cold.set(hostId, record);
      this.#deps.log("remote.stream.saved", { sessions: record.sessions.length, streams: sessions.length });
    } catch {
      this.#deps.log("remote.stream.unsaved", {});
    }
  }

  /** The computer and folder of a session in a list this object holds (the whole of the computer's, which its own `code_sessions` is not), or none. */
  sessionOf(session: string): { readonly hostId: string; readonly folder: string } | undefined {
    for (const list of this.#lists.values()) {
      const entry = list.known ? list.entries.get(session) : undefined;
      if (entry !== undefined) {
        return { hostId: list.hostId, folder: entry.folder };
      }
    }
    return undefined;
  }

  /** The sealed record of a host, read back while the keys are held. */
  #record(hostId: string): SavedRecord | undefined {
    const cached = this.#cold.get(hostId);
    if (cached !== undefined) {
      return cached;
    }
    const sealer = this.#deps.sealer();
    const kept = this.#deps.kv.get(`${RECORD_KEY}${hostId}`);
    if (sealer === undefined || !(kept instanceof Uint8Array || kept instanceof ArrayBuffer)) {
      return undefined;
    }
    try {
      const record = JSON.parse(new TextDecoder().decode(sealer.open(recordContext(hostId), new Uint8Array(kept)))) as SavedRecord;
      if (!Array.isArray(record.sessions)) {
        return undefined;
      }
      this.#cold.set(hostId, record);
      return record;
    } catch {
      this.#deps.log("remote.stream.unreadable", {});
      return undefined;
    }
  }

  // ---- sending --------------------------------------------------------------------------------------------------------------------------------------

  #trimRings(current: Stream): void {
    let total = 0;
    for (const stream of this.#streams.values()) {
      total += stream.ring.bytes;
    }
    while (total > RINGS_BYTES) {
      let oldest: Stream | undefined;
      for (const stream of this.#streams.values()) {
        if (stream !== current && stream.ring.size > 0 && (oldest === undefined || stream.lastWatched < oldest.lastWatched)) {
          oldest = stream;
        }
      }
      if (oldest === undefined) {
        return;
      }
      total -= oldest.ring.bytes;
      oldest.ring.clear(oldest.seq);
      oldest.tailed = false;
    }
  }

  #write(socket: WebSocket, text: string): void {
    try {
      const speech = this.#deps.dataSpeech?.(socket);
      socket.send(speech === undefined ? text : lowerDataFrame(text, speech));
    } catch {
      // Closed meanwhile: its close follows.
    }
  }

  #sendOk(viewer: Viewer, members: { readonly epoch?: number; readonly seq?: number }): void {
    viewer.okSent = true;
    this.#write(viewer.socket, JSON.stringify({ v: 1, type: "data_ok", chan: viewer.chan, ...members }));
  }

  #refuse(socket: WebSocket, chan: number, code: DataRefusal): void {
    // The code alone: which refusal a device met (a full socket, a computer away, the computer's own) is otherwise known only to the device.
    this.#deps.log("remote.stream.refused", { code });
    this.#write(socket, JSON.stringify({ v: 1, type: "data_refused", chan, code }));
  }

  #sendSessions(viewer: Viewer, hostId: string, upserts: readonly SessionEntry[], removes: readonly string[], full: boolean): void {
    const body = JSON.stringify({ ...(full ? { full: true } : {}), upserts: upserts.map((entry) => ({ ...entry, hostId })), removes }).slice(1, -1);
    this.#write(viewer.socket, `${WIRE}data_sessions","chan":${viewer.chan},${body}}`);
  }
}

interface SavedRecord {
  readonly sessions: readonly SessionEntry[];
  readonly streams: readonly SavedStream[];
}

const withoutHost = (entry: SessionEntry): SessionEntry => {
  const { hostId: _, ...rest } = entry;
  return rest;
};

/** A frame of a host under a device's own channel number: its members written once as they came, with only `chan` changed. */
function rekeyed(type: string, chan: number, rest: Record<string, unknown>): string {
  const inner = JSON.stringify(rest).slice(1, -1);
  return `${WIRE}${type}","chan":${chan}${inner === "" ? "" : ","}${inner}}`;
}

function stop(timer: ReturnType<typeof setTimeout> | undefined): void {
  if (timer !== undefined) {
    clearTimeout(timer);
  }
}

function streamKey(hostId: string, session: string, task: string | undefined): string {
  return `${hostId}:${session}${task === undefined ? "" : `:${task}`}`;
}

/** A `data_open` for a host, as JSON text. */
function hostOpen(members: Record<string, unknown>): string {
  return JSON.stringify({ v: 1, type: "data_open", ...members });
}

export type { DataCloseFrame, DataCreditFrame, DataOpenFrame };
