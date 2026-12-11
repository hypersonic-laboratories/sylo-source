// The box's way to its relay (the browser-box spec, rule 48). A container's network passes the relay over TLS, and neko's ICE agent (pion/ice
// 4.2.2, in the image's pinned neko 3.2.0) makes no usable candidate of a TURN server reached over TLS or TCP: it gathers a relay candidate over a
// stream only when its TCP network types are on, and then labels it `tcp`, which no viewer's UDP relay candidate pairs with; with neko's default
// UDP network types it gathers none at all. A TURN allocation made over TLS still relays UDP (RFC 8656), so the bridge here gives neko a TURN
// server on the box's loopback over UDP, as neko handles well, and carries each of its datagrams to the real relay over a TLS (or TCP) connection
// of its own: one connection for each of neko's local UDP ports, as the relay tells allocations apart by their connection. The credential is
// neko's to use as before; the bridge reads each message's length and type, never its attributes.
//
// Every process in the box sends from 127.0.0.1, Chrome and so a page among them, so the bridge carries a port's datagrams only once it has
// seen that the port is a socket neko holds (`heldBy`): a page can't take the connections neko's allocations need. pion binds the socket of a
// UDP TURN allocation to an ephemeral port, never to neko's port range (pion/ice 4.2.2, gather.go, `gatherCandidatesRelay`), so what tells
// neko's datagrams apart is who holds the port, not its number.
import { createSocket, type Socket } from "node:dgram";
import { readdir, readFile, readlink } from "node:fs/promises";
import { connect as connectTcp, isIP, type Socket as NetSocket } from "node:net";
import { connect as connectTls } from "node:tls";
import { relayAddress } from "@sylo/protocol/box/ops";
import type { Relay } from "./neko.ts";

/** The most a UDP datagram on the loopback holds: a frame longer than this is dropped whole. */
export const MAX_DATAGRAM = 65_507;
/** A STUN message's header: its type, its length, the magic cookie and the transaction id (RFC 8489). */
const STUN_HEADER = 20;
const CHANNEL_HEADER = 4;
const BINDING_REQUEST = 0x0001;
const ALLOCATE_REQUEST = 0x0003;
const ALLOCATE_SUCCESS = 0x0103;
/** How many of neko's ports may each hold a connection to the relay: one per allocation, a few views and gathers at most. */
export const MAX_TUNNELS = 32;
/** Unsent bytes to the relay above which a datagram is dropped, as a congested UDP path would drop it, rather than queued without end. */
export const MAX_QUEUED = 512 * 1024;
/** A connection with no datagram either way for this long is closed: an open view's ICE keepalives cross it every few seconds. */
const IDLE_MS = 120_000;
const SWEEP_MS = 30_000;
/** How long a port found not to be neko's is refused before it is looked at again. */
const REFUSED_MS = 30_000;
/** How long a port is refused when `/proc` couldn't be read: briefly, so a passing failure doesn't outlast neko's retries of its Allocate. */
const UNREADABLE_MS = 2000;
/** Ports remembered as refused, at most: past this the memory starts again. */
const MAX_REFUSED = 4096;
/** Ports being looked at, at most: a datagram from one more waits for none, so what a flood of ports leaves held is bounded. */
export const MAX_CHECKING = 64;
/** Datagrams of a port held while the bridge looks at whose it is: neko's first Allocate, and a retransmission or two. */
const MAX_HELD = 8;
/** How long a look at whose a port is may take before it counts as unreadable. */
const CHECK_MS = 5000;
/** After a connection is lost before the relay answered anything, a new one for that port waits this long. */
export const DIAL_BACKOFF_MS = 1000;

/** A relay address the bridge carries: a TURN server over TLS (`turns:`) or over TCP (`turn:...?transport=tcp`). */
export interface StreamRelay {
  readonly tls: boolean;
  readonly host: string;
  readonly port: number;
}

/** The stream relay a TURN address names, or undefined for one neko reaches over UDP itself, or that isn't a relay address of rule 48's form. */
export function streamRelay(url: string): StreamRelay | undefined {
  const address = relayAddress(url);
  // `turns:` is TLS over TCP whatever it says (DTLS isn't offered by the relay); `turn:` is UDP unless it asks for TCP.
  if (address === undefined || (!address.tls && address.transport !== "tcp")) {
    return undefined;
  }
  const standard = address.tls ? 5349 : 3478;
  return { tls: address.tls, host: address.host, port: address.port ?? standard };
}

/**
 * A datagram from neko as the stream carries it: a STUN message as it is, ChannelData padded to a multiple of four bytes (RFC 8656, section
 * 12.5). Undefined for anything else, or a datagram shorter than its own header says, which is dropped. A binding request is dropped too: neko
 * sends one to learn its own address as the relay sees it, and over a stream that address is a TCP connection's, which no viewer can reach; the
 * TURN messages neko's allocation lives on are its other requests, and its checks travel inside them.
 */
export function toStream(datagram: Buffer): Buffer | undefined {
  if (datagram.length < CHANNEL_HEADER) {
    return undefined;
  }
  const first = datagram[0] ?? 0;
  const length = datagram.readUInt16BE(2);
  if (first < 0x40) {
    const size = STUN_HEADER + length;
    const binding = datagram.readUInt16BE(0) === BINDING_REQUEST;
    return length % 4 === 0 && datagram.length >= size && !binding ? datagram.subarray(0, size) : undefined;
  }
  if (first < 0x80) {
    const size = CHANNEL_HEADER + length;
    if (datagram.length < size) {
      return undefined;
    }
    const padded = Buffer.alloc(size + ((4 - (size % 4)) % 4));
    datagram.copy(padded, 0, 0, size);
    return padded;
  }
  return undefined;
}

/**
 * Cuts the relay's stream into the datagrams neko takes: each STUN message whole, each ChannelData message without its padding. A frame longer
 * than a datagram holds is read past and dropped. A first byte that starts neither kind means the stream is lost, and `push` throws. Reads are
 * kept as they came and joined once, when a whole frame has arrived.
 */
export class StreamFramer {
  readonly #chunks: Buffer[] = [];
  #length = 0;
  /** Bytes still to read past, of a frame being dropped. */
  #skip = 0;
  /** The size of the frame being read, once its header has arrived: until then nothing is joined. */
  #need = CHANNEL_HEADER;
  dropped = 0;

  push(chunk: Buffer): Buffer[] {
    const skipped = Math.min(this.#skip, chunk.length);
    this.#skip -= skipped;
    if (chunk.length > skipped) {
      this.#chunks.push(skipped === 0 ? chunk : chunk.subarray(skipped));
      this.#length += chunk.length - skipped;
    }
    const frames: Buffer[] = [];
    while (this.#length >= this.#need) {
      const head = this.#peek(CHANNEL_HEADER);
      const first = head[0] ?? 0;
      const length = head.readUInt16BE(2);
      let size: number;
      let deliver: number;
      if (first < 0x40) {
        if (length % 4 !== 0) {
          throw new Error("the relay's stream is out of step");
        }
        size = STUN_HEADER + length;
        deliver = size;
      } else if (first < 0x80) {
        deliver = CHANNEL_HEADER + length;
        size = deliver + ((4 - (deliver % 4)) % 4);
      } else {
        throw new Error("the relay's stream is out of step");
      }
      if (deliver > MAX_DATAGRAM) {
        this.dropped += 1;
        const dropped = Math.min(size, this.#length);
        this.#take(dropped);
        this.#skip = size - dropped;
        continue;
      }
      if (this.#length < size) {
        this.#need = size;
        break;
      }
      this.#need = CHANNEL_HEADER;
      frames.push(this.#take(size).subarray(0, deliver));
    }
    return frames;
  }

  /** The first `count` bytes, joining no more reads than they span. */
  #peek(count: number): Buffer {
    const first = this.#chunks[0] ?? Buffer.alloc(0);
    if (first.length >= count) {
      return first;
    }
    let spanned = 0;
    let reads = 0;
    while (spanned < count && reads < this.#chunks.length) {
      spanned += this.#chunks[reads]?.length ?? 0;
      reads += 1;
    }
    return Buffer.concat(this.#chunks.slice(0, reads));
  }

  /** The first `count` bytes as a buffer of their own, so the reads they came in can go. */
  #take(count: number): Buffer {
    const taken = Buffer.allocUnsafe(count);
    let filled = 0;
    let used = 0;
    while (filled < count) {
      const chunk = this.#chunks[used] as Buffer;
      const part = Math.min(chunk.length, count - filled);
      chunk.copy(taken, filled, 0, part);
      filled += part;
      if (part === chunk.length) {
        used += 1;
      } else {
        this.#chunks[used] = chunk.subarray(part);
      }
    }
    // one splice for the reads a frame used, however many: a shift for each would cost as much as the reads held
    this.#chunks.splice(0, used);
    this.#length -= count;
    return taken;
  }
}

/** Opens a stream to the relay; a test gives its own. */
export type RelayDial = (relay: StreamRelay) => NetSocket;

export const dialRelay: RelayDial = (relay) => {
  if (relay.tls) {
    // the relay's certificate is checked against its name, as any TLS connection the box makes
    return connectTls({ host: relay.host, port: relay.port, ...(isIP(relay.host) === 0 ? { servername: relay.host } : {}) });
  }
  return connectTcp({ host: relay.host, port: relay.port });
};

/** Whether the local UDP port a datagram came from is a socket neko holds, or `unreadable` when `/proc` couldn't say. */
export type PortCheck = (port: number) => Promise<boolean | "unreadable">;

/** The inodes of the UDP sockets bound to `port`, from one of the kernel's socket tables (`/proc/net/udp`, `/proc/net/udp6`). */
function inodesOn(table: string, port: number): string[] {
  const hex = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
  return table
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => fields[1]?.endsWith(hex) === true)
    .map((fields) => fields[9] ?? "");
}

/**
 * Whether every UDP socket bound to `port` in the box is one the process `pid` holds open, as Linux's `/proc` says: the port's sockets from the
 * kernel's tables, the process's from its descriptors. False when the port has no socket or one of them is another's; `unreadable` when either
 * table or the process's descriptors can't be read.
 */
export async function heldBy(pid: number, port: number, proc = "/proc"): Promise<boolean | "unreadable"> {
  try {
    // Either table unread could hide another's socket on the port, so any error is `unreadable`, but for an IPv6 table a kernel without
    // IPv6 doesn't have: there, no IPv6 socket can exist.
    const tables = await Promise.all([
      readFile(`${proc}/net/udp`, "utf8"),
      readFile(`${proc}/net/udp6`, "utf8").catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return "";
        }
        throw error;
      }),
    ]);
    const inodes = tables.flatMap((table) => inodesOn(table, port));
    if (inodes.length === 0 || inodes.includes("0")) {
      return false;
    }
    const descriptors = await readdir(`${proc}/${pid}/fd`);
    const held = new Set(await Promise.all(descriptors.map((fd) => readlink(`${proc}/${pid}/fd/${fd}`).catch(() => ""))));
    return inodes.every((inode) => held.has(`socket:[${inode}]`));
  } catch {
    return "unreadable";
  }
}

/** What the bridge counted, content-free, for the box's log. */
export interface BridgeCounts {
  /** Connections opened to the relay. */
  connections: number;
  /** Datagrams from neko carried to the relay. */
  carried: number;
  /** Datagrams held while the bridge looked at whose their port was. */
  held: number;
  /** Datagrams from neko dropped: not a TURN message, a binding request, while a connection waits to be dialled again, too much unsent, or too many ports waiting to be looked at. */
  dropped: number;
  /** Datagrams from a port that isn't neko's, dropped. */
  refused: number;
  /** Datagrams dropped because `/proc` couldn't say whose their port was. */
  unreadable: number;
  /** Connections lost to an error or the relay's close. */
  lost: number;
  /** Connections closed to make room for another of neko's ports. */
  evicted: number;
  /** Connections closed at a sweep because their port was no longer found to be neko's. */
  fenced: number;
}

/**
 * The TURN messages the bridge carried each way, told apart by their type alone (method and class, RFC 8489 section 5) and never by what they
 * hold: neko's requests and indications up, the relay's answers and indications down, and ChannelData each way. What says, on a deployed box,
 * how far neko's allocations got: granted, given permissions for viewers, and taking their checks.
 */
export interface BridgeKinds {
  up_allocate: number;
  up_refresh: number;
  up_permission: number;
  up_bind: number;
  up_send: number;
  up_channel: number;
  up_other: number;
  down_allocated: number;
  down_allocate_error: number;
  down_refreshed: number;
  down_refresh_error: number;
  down_permitted: number;
  down_permission_error: number;
  down_bound: number;
  down_bind_error: number;
  down_data: number;
  down_channel: number;
  down_other: number;
}

const ALLOCATE = 0x003;
const REFRESH = 0x004;
const SEND = 0x006;
const DATA = 0x007;
const CREATE_PERMISSION = 0x008;
const CHANNEL_BIND = 0x009;
const UP_KINDS: ReadonlyMap<number, keyof BridgeKinds> = new Map([
  [ALLOCATE, "up_allocate"],
  [REFRESH, "up_refresh"],
  [CREATE_PERMISSION, "up_permission"],
  [CHANNEL_BIND, "up_bind"],
  [SEND, "up_send"],
]);
const DOWN_KINDS: ReadonlyMap<number, readonly [keyof BridgeKinds, keyof BridgeKinds]> = new Map([
  [ALLOCATE, ["down_allocated", "down_allocate_error"]],
  [REFRESH, ["down_refreshed", "down_refresh_error"]],
  [CREATE_PERMISSION, ["down_permitted", "down_permission_error"]],
  [CHANNEL_BIND, ["down_bound", "down_bind_error"]],
]);

/** Every kind at nought. */
export function noKinds(): BridgeKinds {
  return {
    up_allocate: 0,
    up_refresh: 0,
    up_permission: 0,
    up_bind: 0,
    up_send: 0,
    up_channel: 0,
    up_other: 0,
    down_allocated: 0,
    down_allocate_error: 0,
    down_refreshed: 0,
    down_refresh_error: 0,
    down_permitted: 0,
    down_permission_error: 0,
    down_bound: 0,
    down_bind_error: 0,
    down_data: 0,
    down_channel: 0,
    down_other: 0,
  };
}

/** A STUN message type's method and class (RFC 8489, section 5): the class 0 a request, 1 an indication, 2 a success, 3 an error. */
function methodAndClass(type: number): { readonly method: number; readonly kind: number } {
  return { method: (type & 0x000f) | ((type >> 1) & 0x0070) | ((type >> 2) & 0x0f80), kind: ((type >> 7) & 0x2) | ((type >> 4) & 0x1) };
}

/** Counts one frame neko sent up (`up`) or the relay sent down, by its type alone. */
export function tally(kinds: BridgeKinds, frame: Buffer, up: boolean): void {
  if ((frame[0] ?? 0) >= 0x40) {
    kinds[up ? "up_channel" : "down_channel"] += 1;
    return;
  }
  const { method, kind } = methodAndClass(frame.readUInt16BE(0));
  if (up) {
    // a request of the four, or Send, which is an indication
    kinds[(kind === (method === SEND ? 1 : 0) ? UP_KINDS.get(method) : undefined) ?? "up_other"] += 1;
    return;
  }
  const answer = kind >= 2 ? DOWN_KINDS.get(method)?.[kind - 2] : undefined;
  kinds[answer ?? (method === DATA && kind === 1 ? "down_data" : "down_other")] += 1;
}

interface Tunnel {
  readonly socket: NetSocket;
  readonly framer: StreamFramer;
  seen: number;
  /** Whether the relay has sent anything on it. */
  answered: boolean;
  /** The transaction id of the Allocate the relay granted on it, if it did. */
  allocated: string | undefined;
  /** Whether a sweep is looking at whose its port is now. */
  rechecking: boolean;
}

/** One of the relay's stream addresses, as neko sees it: a TURN server over UDP on the box's loopback. */
class Bridge {
  readonly #relay: StreamRelay;
  readonly #dial: RelayDial;
  readonly #check: PortCheck;
  readonly #udp: Socket;
  /** Each of neko's ports' connection, the least recently used first. */
  readonly #tunnels = new Map<number, Tunnel>();
  /** Ports being looked at, and the datagrams that came from each meanwhile. */
  readonly #checking = new Map<number, Buffer[]>();
  /** Ports that aren't neko's, until when they are refused. */
  readonly #refused = new Map<number, number>();
  /** Ports whose connection was lost before the relay answered, until when they wait. */
  readonly #backoff = new Map<number, number>();
  readonly #counts: BridgeCounts;
  readonly #kinds: BridgeKinds;
  readonly #now: () => number;
  readonly #log: BridgeLog;
  /** The outcomes of a check already logged in this bridge's life: each is logged once. */
  readonly #told = new Set<string>();

  constructor(relay: StreamRelay, dial: RelayDial, check: PortCheck, counts: BridgeCounts, kinds: BridgeKinds, now: () => number, log: BridgeLog) {
    this.#kinds = kinds;
    this.#relay = relay;
    this.#dial = dial;
    this.#check = check;
    this.#counts = counts;
    this.#now = now;
    this.#log = log;
    this.#udp = createSocket("udp4");
    this.#udp.on("message", (datagram, from) => this.#fromLoopback(datagram, from.address, from.port));
    // a datagram neko can't take (its port closed) is neko's to lose, as on any UDP path
    this.#udp.on("error", () => undefined);
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.#udp.once("error", reject);
      this.#udp.bind(0, "127.0.0.1", () => {
        this.#udp.off("error", reject);
        resolve();
      });
    });
    return this.#udp.address().port;
  }

  #fromLoopback(datagram: Buffer, address: string, port: number): void {
    const frame = address === "127.0.0.1" ? toStream(datagram) : undefined;
    if (frame === undefined) {
      this.#counts.dropped += 1;
      return;
    }
    if (this.#tunnels.has(port)) {
      this.#fromNeko(frame, port);
      return;
    }
    const held = this.#checking.get(port);
    if (held !== undefined) {
      if (held.length < MAX_HELD) {
        held.push(frame);
        this.#counts.held += 1;
      } else {
        this.#counts.dropped += 1;
      }
      return;
    }
    if ((this.#refused.get(port) ?? 0) > this.#now()) {
      this.#counts.refused += 1;
      return;
    }
    if (this.#checking.size >= MAX_CHECKING) {
      // not remembered as refused: the port may be neko's, and its Allocate comes again
      this.#counts.dropped += 1;
      return;
    }
    this.#checking.set(port, [frame]);
    this.#counts.held += 1;
    void this.#check(port)
      .catch((): "unreadable" => "unreadable")
      .then((neko) => this.#checked(port, neko));
  }

  #checked(port: number, neko: boolean | "unreadable"): void {
    const held = this.#checking.get(port);
    this.#checking.delete(port);
    // nothing held: the bridge closed meanwhile
    if (held === undefined) {
      return;
    }
    if (neko !== true) {
      if (this.#refused.size >= MAX_REFUSED) {
        this.#refused.clear();
      }
      const unreadable = neko === "unreadable";
      this.#refused.set(port, this.#now() + (unreadable ? UNREADABLE_MS : REFUSED_MS));
      this.#counts[unreadable ? "unreadable" : "refused"] += held.length;
      // the first of each in a bridge's life, so a box whose fence refuses neko itself says why
      this.#tell(unreadable ? "proc_unreadable" : "refused");
      return;
    }
    this.#refused.delete(port);
    for (const frame of held) {
      this.#fromNeko(frame, port);
    }
  }

  #fromNeko(frame: Buffer, port: number): void {
    let tunnel = this.#tunnels.get(port);
    // A new Allocate where the relay already granted one is a new allocation on a port neko took again: a fresh connection, as the relay
    // allows one allocation on each (it would answer 437).
    if (tunnel?.allocated !== undefined && isAllocate(frame) && transactionOf(frame) !== tunnel.allocated) {
      this.#drop(port, tunnel);
      tunnel = undefined;
    }
    if (tunnel === undefined) {
      if ((this.#backoff.get(port) ?? 0) > this.#now()) {
        this.#counts.dropped += 1;
        return;
      }
      tunnel = this.#open(port);
    } else {
      // most recently used last, so a full table gives up the connection that waited longest
      this.#tunnels.delete(port);
      this.#tunnels.set(port, tunnel);
    }
    if (tunnel.socket.writableLength > MAX_QUEUED) {
      this.#counts.dropped += 1;
      return;
    }
    tunnel.seen = this.#now();
    tunnel.socket.write(frame);
    this.#counts.carried += 1;
    tally(this.#kinds, frame, true);
  }

  #tell(check: "proc_unreadable" | "refused"): void {
    if (!this.#told.has(check)) {
      this.#told.add(check);
      this.#log({ step: "check", check });
    }
  }

  #open(port: number): Tunnel {
    if (this.#tunnels.size >= MAX_TUNNELS) {
      const [oldest, tunnel] = this.#tunnels.entries().next().value as [number, Tunnel];
      this.#drop(oldest, tunnel);
      this.#counts.evicted += 1;
    }
    const socket = this.#dial(this.#relay);
    socket.setNoDelay(true);
    const tunnel: Tunnel = { socket, framer: new StreamFramer(), seen: this.#now(), answered: false, allocated: undefined, rechecking: false };
    this.#tunnels.set(port, tunnel);
    this.#counts.connections += 1;
    socket.on("data", (chunk: Buffer) => {
      tunnel.seen = this.#now();
      tunnel.answered = true;
      let frames: Buffer[];
      try {
        frames = tunnel.framer.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const frame of frames) {
        if (frame.length >= STUN_HEADER && frame.readUInt16BE(0) === ALLOCATE_SUCCESS) {
          tunnel.allocated = transactionOf(frame);
        }
        tally(this.#kinds, frame, false);
        this.#udp.send(frame, port, "127.0.0.1");
      }
    });
    const lost = (): void => {
      if (this.#tunnels.get(port) === tunnel) {
        this.#tunnels.delete(port);
        this.#counts.lost += 1;
        if (!tunnel.answered) {
          this.#backoff.set(port, this.#now() + DIAL_BACKOFF_MS);
        }
      }
    };
    socket.on("error", () => socket.destroy());
    socket.on("close", lost);
    return tunnel;
  }

  #drop(port: number, tunnel: Tunnel): void {
    this.#tunnels.delete(port);
    tunnel.socket.destroy();
  }

  /**
   * Closes the connections nothing crossed for a while, and forgets refusals and waits that are over. The ports of those that stay are looked
   * at again, as when they were approved: a connection whose port is no longer found to be neko's, or can't be looked at, is closed, so
   * whatever binds the port next doesn't inherit it. The next datagram from the port is looked at anew.
   */
  sweep(): void {
    const now = this.#now();
    for (const [port, tunnel] of this.#tunnels) {
      if (now - tunnel.seen > IDLE_MS) {
        this.#drop(port, tunnel);
      } else if (!tunnel.rechecking) {
        tunnel.rechecking = true;
        void this.#check(port)
          .catch((): "unreadable" => "unreadable")
          .then((neko) => this.#rechecked(port, tunnel, neko));
      }
    }
    for (const memory of [this.#refused, this.#backoff]) {
      for (const [port, until] of memory) {
        if (until <= now) {
          memory.delete(port);
        }
      }
    }
  }

  #rechecked(port: number, tunnel: Tunnel, neko: boolean | "unreadable"): void {
    tunnel.rechecking = false;
    // whatever connection the port has now: a late "not neko's" is about the port, and a replacement made while the look was out is no safer
    const current = this.#tunnels.get(port);
    if (neko !== true && current !== undefined) {
      this.#drop(port, current);
      this.#counts.fenced += 1;
      this.#tell(neko === "unreadable" ? "proc_unreadable" : "refused");
    }
  }

  get open(): number {
    return this.#tunnels.size;
  }

  close(): void {
    this.#checking.clear();
    for (const tunnel of this.#tunnels.values()) {
      tunnel.socket.destroy();
    }
    this.#tunnels.clear();
    this.#udp.close();
  }
}

function isAllocate(frame: Buffer): boolean {
  return frame.length >= STUN_HEADER && frame.readUInt16BE(0) === ALLOCATE_REQUEST;
}

function transactionOf(frame: Buffer): string {
  return frame.subarray(8, STUN_HEADER).toString("hex");
}

/** A check that answers "unreadable" if it hasn't answered in `ms`, so a hung /proc read can't hold a cap slot or a re-check forever. */
function withTimeout(check: PortCheck, ms: number): PortCheck {
  return async (port) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"unreadable">((resolve) => {
      timer = setTimeout(() => resolve("unreadable"), ms);
    });
    try {
      return await Promise.race([check(port), late]);
    } finally {
      clearTimeout(timer);
    }
  };
}

/** The relay as neko is given it, and the bridges behind it, which close with it. */
export interface BridgedRelay {
  readonly relay: Relay;
  /** How many of the relay's addresses go through a bridge. */
  readonly bridged: number;
  readonly counts: BridgeCounts;
  /** The TURN messages carried each way, by type. */
  readonly kinds: BridgeKinds;
  /** Connections to the relay open now. */
  open(): number;
  /** Closes the connections nothing crossed for a while, and logs the counts if they changed; the bridge does so itself every half a minute. */
  sweep(): void;
  /** Closes the bridge, and logs the counts if they changed. */
  close(): void;
}

/** A line for the broker's log, content-free: counts and words, never an address or the credential. */
export type BridgeLog = (fields: Readonly<Record<string, string | number>>) => void;

export interface BridgeOptions {
  /** Whether a port is neko's: only its datagrams are carried. */
  readonly check: PortCheck;
  /** How long a look may take before it counts as unreadable; 5 seconds unless a test says otherwise. */
  readonly checkMs?: number;
  readonly dial?: RelayDial;
  readonly now?: () => number;
  readonly log?: BridgeLog;
}

/**
 * The relay neko is given: each address it reaches over a stream becomes a TURN server on the box's loopback over UDP, bridged to it, and each
 * it reaches over UDP stays as it is. The username and credential are unchanged.
 */
export async function bridgeRelay(relay: Relay, options: BridgeOptions): Promise<BridgedRelay> {
  const dial = options.dial ?? dialRelay;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => undefined);
  const check = withTimeout(options.check, options.checkMs ?? CHECK_MS);
  const counts: BridgeCounts = { connections: 0, carried: 0, held: 0, dropped: 0, refused: 0, unreadable: 0, lost: 0, evicted: 0, fenced: 0 };
  const kinds = noKinds();
  const bridges: Bridge[] = [];
  const urls: string[] = [];
  try {
    for (const url of relay.urls) {
      const stream = streamRelay(url);
      if (stream === undefined) {
        urls.push(url);
        continue;
      }
      const bridge = new Bridge(stream, dial, check, counts, kinds, now, log);
      bridges.push(bridge);
      urls.push(`turn:127.0.0.1:${await bridge.listen()}?transport=udp`);
    }
  } catch (error) {
    for (const bridge of bridges) {
      bridge.close();
    }
    throw error;
  }
  let reported = JSON.stringify([counts, kinds]);
  const report = (): void => {
    const current = JSON.stringify([counts, kinds]);
    if (current !== reported) {
      reported = current;
      log({ step: "counts", ...counts, ...kinds, open: bridges.reduce((sum, bridge) => sum + bridge.open, 0) });
    }
  };
  const sweep = (): void => {
    for (const bridge of bridges) {
      bridge.sweep();
    }
    report();
  };
  const sweeper = bridges.length === 0 ? undefined : setInterval(sweep, SWEEP_MS);
  sweeper?.unref();
  return {
    relay: { urls: [...new Set(urls)], username: relay.username, credential: relay.credential },
    bridged: bridges.length,
    counts,
    kinds,
    open: () => bridges.reduce((sum, bridge) => sum + bridge.open, 0),
    sweep,
    close: () => {
      clearInterval(sweeper);
      report();
      for (const bridge of bridges) {
        bridge.close();
      }
    },
  };
}
