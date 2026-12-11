// biome-ignore-all lint/security/noSecrets: relay addresses and credentials made up for the tests.
import { execFileSync } from "node:child_process";
import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer, type Socket as NetSocket, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as connectTls, createServer as createTlsServer } from "node:tls";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  bridgeRelay,
  DIAL_BACKOFF_MS,
  dialRelay,
  heldBy,
  MAX_CHECKING,
  MAX_DATAGRAM,
  MAX_QUEUED,
  MAX_TUNNELS,
  noKinds,
  StreamFramer,
  streamRelay,
  tally,
  toStream,
} from "./relay-bridge.ts";
import { answers, bindingRequest, probeRelay, probeStream, probeUdp } from "./relay-probe.ts";

/** A STUN message of `body` bytes of attributes (a multiple of four), its first byte `type`'s. */
function stun(body: number, fill = 0xab): Buffer {
  const message = Buffer.alloc(20 + body, fill);
  message.writeUInt16BE(0x0003, 0);
  message.writeUInt16BE(body, 2);
  message.writeUInt32BE(0x2112a442, 4);
  return message;
}

/** A ChannelData message on channel 0x4001 carrying `length` bytes, unpadded as UDP carries it. */
function channel(length: number, fill = 0xcd): Buffer {
  const message = Buffer.alloc(4 + length, fill);
  message.writeUInt16BE(0x4001, 0);
  message.writeUInt16BE(length, 2);
  return message;
}

describe("the relay's addresses the bridge carries", () => {
  it("bridges TURN over TLS and over TCP, with their default ports, and leaves UDP and other addresses to neko", () => {
    expect(streamRelay("turns:turn.cloudflare.com:443?transport=tcp")).toEqual({ tls: true, host: "turn.cloudflare.com", port: 443 });
    expect(streamRelay("turns:turn.example.com")).toEqual({ tls: true, host: "turn.example.com", port: 5349 });
    expect(streamRelay("turn:turn.example.com?transport=tcp")).toEqual({ tls: false, host: "turn.example.com", port: 3478 });
    expect(streamRelay("turn:10.0.0.2:3478?transport=tcp")).toEqual({ tls: false, host: "10.0.0.2", port: 3478 });
    // only what relay_set's urls take (rule 48): no IPv6 literal, no other characters
    expect(streamRelay("turn:[::1]:3478?transport=tcp")).toBeUndefined();
    expect(streamRelay("turns:turn_example.com:443")).toBeUndefined();
    expect(streamRelay("turn:turn.example.com:3478?transport=udp")).toBeUndefined();
    expect(streamRelay("turn:127.0.0.1:3478")).toBeUndefined();
    expect(streamRelay("stun:stun.example.com:3478")).toBeUndefined();
    expect(streamRelay("https://turn.example.com")).toBeUndefined();
  });
});

describe("a datagram from neko, as the stream carries it", () => {
  it("carries a STUN message as it is, and pads ChannelData to a multiple of four", () => {
    expect(toStream(stun(8))).toEqual(stun(8));
    const data = toStream(channel(5));
    expect(data?.length).toBe(12);
    expect(data?.subarray(0, 9)).toEqual(channel(5));
    expect(data?.subarray(9)).toEqual(Buffer.alloc(3));
    expect(toStream(channel(8))).toEqual(channel(8));
  });

  it("drops what is neither, or shorter than its header says, and cuts what follows a message", () => {
    expect(toStream(Buffer.from([0x80, 0, 0, 0]))).toBeUndefined();
    expect(toStream(Buffer.from([0x00, 0x01]))).toBeUndefined();
    expect(toStream(stun(8).subarray(0, 24))).toBeUndefined();
    expect(toStream(channel(10).subarray(0, 9))).toBeUndefined();
    const odd = stun(8);
    odd.writeUInt16BE(6, 2);
    expect(toStream(odd)).toBeUndefined();
    expect(toStream(Buffer.concat([stun(4), Buffer.alloc(7)]))).toEqual(stun(4));
  });

  it("drops a binding request, whose answer over a stream would name a TCP connection's address", () => {
    const binding = stun(0);
    binding.writeUInt16BE(0x0001, 0);
    expect(toStream(binding)).toBeUndefined();
    const allocate = stun(8);
    allocate.writeUInt16BE(0x0003, 0);
    expect(toStream(allocate)).toEqual(allocate);
  });
});

describe("the relay's stream, cut into datagrams", () => {
  const stream = Buffer.concat([stun(8, 1), toStream(channel(5, 2)) as Buffer, stun(0, 3), toStream(channel(1022, 4)) as Buffer]);
  const expected = [stun(8, 1), channel(5, 2), stun(0, 3), channel(1022, 4)];

  it("takes several messages in one read, and strips ChannelData's padding", () => {
    expect(new StreamFramer().push(stream)).toEqual(expected);
  });

  it("joins a message split across reads, a byte at a time too", () => {
    const framer = new StreamFramer();
    const out: Buffer[] = [];
    for (let at = 0; at < stream.length; at += 1) {
      out.push(...framer.push(stream.subarray(at, at + 1)));
    }
    expect(out).toEqual(expected);
    const halves = new StreamFramer();
    expect([...halves.push(stream.subarray(0, 31)), ...halves.push(stream.subarray(31))]).toEqual(expected);
  });

  it("reads past a frame longer than a datagram holds, and goes on with the next", () => {
    const framer = new StreamFramer();
    const big = channel(MAX_DATAGRAM);
    const padded = toStream(big) as Buffer;
    const after = stun(4, 9);
    const out = [
      ...framer.push(padded.subarray(0, 100)),
      ...framer.push(padded.subarray(100, 40_000)),
      ...framer.push(Buffer.concat([padded.subarray(40_000), after])),
    ];
    expect(out).toEqual([after]);
    expect(framer.dropped).toBe(1);
  });

  it("gives up on a stream that is out of step", () => {
    expect(() => new StreamFramer().push(Buffer.from([0x80, 0, 0, 4, 0, 0, 0, 0]))).toThrow();
    const odd = stun(8);
    odd.writeUInt16BE(6, 2);
    expect(() => new StreamFramer().push(odd)).toThrow();
  });
});

const closing: Array<() => void> = [];
afterEach(() => {
  for (const close of closing.splice(0)) {
    close();
  }
});

/**
 * A relay over TCP on the loopback that answers each STUN message with the same message, its first two bytes a success's (an Allocate's, when
 * `grants`), and echoes ChannelData.
 */
async function fakeRelay(grants = false, delayMs = 0): Promise<{ port: number; connections: NetSocket[]; received: Buffer[] }> {
  const connections: NetSocket[] = [];
  const received: Buffer[] = [];
  const server: Server = createServer((socket) => {
    connections.push(socket);
    const framer = new StreamFramer();
    socket.on("data", (chunk: Buffer) => {
      received.push(chunk);
      for (const frame of framer.push(chunk)) {
        if ((frame[0] ?? 0) < 0x40) {
          const answer = Buffer.from(frame);
          answer.writeUInt16BE(grants && frame.readUInt16BE(0) === 0x0003 ? 0x0103 : 0x0101, 0);
          setTimeout(() => socket.write(answer), delayMs);
        } else {
          socket.write(toStream(frame) as Buffer);
        }
      }
    });
    socket.on("error", () => undefined);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closing.push(() => {
    for (const socket of connections) {
      socket.destroy();
    }
    server.close();
  });
  const address = server.address();
  return { port: typeof address === "object" && address !== null ? address.port : 0, connections, received };
}

async function udpClient(): Promise<Socket & { next(): Promise<Buffer> }> {
  const socket = createSocket("udp4");
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  closing.push(() => socket.close());
  const queue: Buffer[] = [];
  const waiting: Array<(message: Buffer) => void> = [];
  socket.on("message", (message: Buffer) => {
    const take = waiting.shift();
    if (take === undefined) {
      queue.push(message);
    } else {
      take(message);
    }
  });
  return Object.assign(socket, {
    next: () => {
      const queued = queue.shift();
      return queued === undefined ? new Promise<Buffer>((resolve) => waiting.push(resolve)) : Promise.resolve(queued);
    },
  });
}

/** Every port neko's, for the tests of carrying. */
const ANY = { check: async () => true };

function portOf(url: string): number {
  return Number(url.match(/^turn:127\.0\.0\.1:(\d+)\?transport=udp$/)?.at(1));
}

describe("the bridge", () => {
  it("gives neko a UDP address on the loopback with the same credential, and carries messages both ways over one connection per port", async () => {
    const relay = await fakeRelay();
    const bridged = await bridgeRelay(
      {
        urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`, "turn:turn.example.com:3478?transport=udp"],
        username: "box-user",
        credential: "box-credential",
      },
      ANY,
    );
    closing.push(() => bridged.close());
    expect(bridged.bridged).toBe(1);
    expect(bridged.relay.username).toBe("box-user");
    expect(bridged.relay.credential).toBe("box-credential");
    expect(bridged.relay.urls[1]).toBe("turn:turn.example.com:3478?transport=udp");
    const port = portOf(bridged.relay.urls[0] ?? "");
    expect(port).toBeGreaterThan(0);

    const one = await udpClient();
    const two = await udpClient();
    one.send(stun(8, 5), port, "127.0.0.1");
    const answer = await one.next();
    expect(answer.readUInt16BE(0)).toBe(0x0101);
    expect(answer.subarray(2)).toEqual(stun(8, 5).subarray(2));
    one.send(channel(5, 6), port, "127.0.0.1");
    expect(await one.next()).toEqual(channel(5, 6));
    two.send(channel(1201, 7), port, "127.0.0.1");
    expect(await two.next()).toEqual(channel(1201, 7));
    expect(relay.connections).toHaveLength(2);
    expect(bridged.open()).toBe(2);
    // the relay saw ChannelData padded, as a stream carries it
    expect(Buffer.concat(relay.received).length % 4).toBe(0);
  });

  it("drops a datagram that is not a TURN message, and closes its connections when it closes", async () => {
    const relay = await fakeRelay();
    const bridged = await bridgeRelay({ urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" }, ANY);
    const port = portOf(bridged.relay.urls[0] ?? "");
    const client = await udpClient();
    client.send(Buffer.from("GET / HTTP/1.1\r\n\r\n"), port, "127.0.0.1");
    client.send(stun(0), port, "127.0.0.1");
    await client.next();
    expect(bridged.counts).toMatchObject({ connections: 1, dropped: 1 });
    const closed = once(relay.connections[0] as NetSocket, "close");
    bridged.close();
    await closed;
    expect(bridged.open()).toBe(0);
  });

  it("closes a connection nothing crossed for two minutes", async () => {
    const relay = await fakeRelay();
    let now = 0;
    const bridged = await bridgeRelay({ urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" }, { ...ANY, now: () => now });
    closing.push(() => bridged.close());
    const client = await udpClient();
    client.send(stun(0), portOf(bridged.relay.urls[0] ?? ""), "127.0.0.1");
    await client.next();
    expect(bridged.open()).toBe(1);
    now = 121_000;
    bridged.sweep();
    expect(bridged.open()).toBe(0);
  });

  it("leaves a relay with no stream address as it is", async () => {
    const relay = { urls: ["turn:127.0.0.1:3478"], username: "local", credential: "local" };
    const bridged = await bridgeRelay(relay, ANY);
    expect(bridged.relay).toEqual(relay);
    expect(bridged.bridged).toBe(0);
    bridged.close();
  });
});

/** A STUN Allocate request with its own transaction id. */
function allocateRequest(id: number): Buffer {
  const message = stun(8);
  message.writeUInt32BE(id, 16);
  return message;
}

/** A TCP server that takes connections and never says anything: a TLS client's handshake waits on it for good. */
async function silentServer(): Promise<number> {
  const sockets: NetSocket[] = [];
  const server = createServer((socket) => sockets.push(socket));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closing.push(() => {
    for (const socket of sockets) {
      socket.destroy();
    }
    server.close();
  });
  const address = server.address();
  return typeof address === "object" && address !== null ? address.port : 0;
}

const settle = (ms = 50): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const PROC_HEADER = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode ref pointer drops";

/** A stand-in for Linux's /proc: one socket table and one process's descriptors. */
async function proc(rows: readonly string[], descriptors: readonly string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "relay-proc-"));
  closing.push(() => void rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "net"));
  await mkdir(join(root, "42", "fd"), { recursive: true });
  await writeFile(join(root, "net", "udp"), [PROC_HEADER, ...rows].join("\n"));
  await writeFile(join(root, "net", "udp6"), PROC_HEADER);
  await Promise.all(descriptors.map((target, fd) => symlink(target, join(root, "42", "fd", String(fd)))));
  return root;
}
const row = (address: string, inode: number): string =>
  `  1: ${address} 00000000:0000 07 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 2 0000000000000000 0`;

/** The `row` of a socket neko or another holds on `port`, in the table the bridge's check reads. */
const rowOn = (port: number, inode: number): string => row(`0100007F:${port.toString(16).toUpperCase().padStart(4, "0")}`, inode);

describe("the bridge's fence: only neko's ports", () => {
  it("opens no connection for a port neko doesn't hold, so forty other ports can't take neko's place", async () => {
    const relay = await fakeRelay();
    const neko = await udpClient();
    const nekoPort = neko.address().port;
    const checked: number[] = [];
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        check: async (from) => {
          checked.push(from);
          return from === nekoPort;
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    // the review's exhaustion: more ports than the bridge has connections, each sending an Allocate, again and again
    const others = await Promise.all(Array.from({ length: MAX_TUNNELS + 8 }, () => udpClient()));
    for (let round = 0; round < 3; round += 1) {
      for (const other of others) {
        other.send(allocateRequest(round), port, "127.0.0.1");
      }
      await settle();
    }
    expect(relay.connections).toHaveLength(0);
    expect(bridged.open()).toBe(0);
    expect(bridged.counts.refused).toBe(others.length * 3);
    // each port is looked at once, then refused from memory
    expect(new Set(checked).size).toBe(others.length);
    expect(checked).toHaveLength(others.length);
    neko.send(allocateRequest(7), port, "127.0.0.1");
    expect((await neko.next()).readUInt16BE(0)).toBe(0x0101);
    expect(relay.connections).toHaveLength(1);
  });

  it("holds a port's datagrams while it looks at whose it is, then carries them in order", async () => {
    const relay = await fakeRelay();
    let answer: (neko: boolean) => void = () => undefined;
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      { check: () => new Promise<boolean>((resolve) => (answer = resolve)) },
    );
    closing.push(() => bridged.close());
    const neko = await udpClient();
    const port = portOf(bridged.relay.urls[0] ?? "");
    neko.send(allocateRequest(1), port, "127.0.0.1");
    neko.send(allocateRequest(2), port, "127.0.0.1");
    await settle();
    expect(relay.connections).toHaveLength(0);
    answer(true);
    expect((await neko.next()).readUInt32BE(16)).toBe(1);
    expect((await neko.next()).readUInt32BE(16)).toBe(2);
  });

  it("gives up the connection that waited longest when neko needs one more than the bridge holds", async () => {
    const relay = await fakeRelay();
    const bridged = await bridgeRelay({ urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" }, ANY);
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const clients = await Promise.all(Array.from({ length: MAX_TUNNELS + 1 }, () => udpClient()));
    for (const client of clients.slice(0, MAX_TUNNELS)) {
      client.send(stun(0), port, "127.0.0.1");
      await client.next();
    }
    // the first port used again: the second is now the one that waited longest
    clients[0]?.send(stun(0), port, "127.0.0.1");
    await clients[0]?.next();
    const second = once(relay.connections[1] as NetSocket, "close");
    clients[MAX_TUNNELS]?.send(stun(0), port, "127.0.0.1");
    await clients[MAX_TUNNELS]?.next();
    await second;
    expect(bridged.open()).toBe(MAX_TUNNELS);
    expect(bridged.counts).toMatchObject({ connections: MAX_TUNNELS + 1, evicted: 1 });
    expect(relay.connections[0]?.destroyed).toBe(false);
  });

  it("opens a fresh connection for a new Allocate where the relay granted one, not for a retransmission of it", async () => {
    const relay = await fakeRelay(true);
    const bridged = await bridgeRelay({ urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" }, ANY);
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const neko = await udpClient();
    neko.send(allocateRequest(1), port, "127.0.0.1");
    expect((await neko.next()).readUInt16BE(0)).toBe(0x0103);
    neko.send(allocateRequest(1), port, "127.0.0.1");
    await neko.next();
    expect(relay.connections).toHaveLength(1);
    neko.send(allocateRequest(2), port, "127.0.0.1");
    expect((await neko.next()).readUInt32BE(16)).toBe(2);
    expect(relay.connections).toHaveLength(2);
    expect(bridged.open()).toBe(1);
  });
});

describe("the bridge's fence, looked at again while a connection is open", () => {
  /** A bridge whose check is `heldBy` over a stand-in /proc, with one connection open for a socket the stand-in says neko holds. */
  async function open(): Promise<{
    relay: Awaited<ReturnType<typeof fakeRelay>>;
    bridged: Awaited<ReturnType<typeof bridgeRelay>>;
    neko: Awaited<ReturnType<typeof udpClient>>;
    root: string;
    port: number;
    looks: number[];
  }> {
    const looks: number[] = [];
    const relay = await fakeRelay();
    const neko = await udpClient();
    const root = await proc([rowOn(neko.address().port, 501)], ["socket:[501]"]);
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        check: (from) => {
          looks.push(from);
          return heldBy(42, from, root);
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    neko.send(allocateRequest(1), port, "127.0.0.1");
    expect((await neko.next()).readUInt32BE(16)).toBe(1);
    expect(bridged.open()).toBe(1);
    return { relay, bridged, neko, root, port, looks };
  }

  it("closes the connection of a port another process took over from neko, and carries nothing more from it", async () => {
    const { relay, bridged, neko, root, port } = await open();
    const closed = once(relay.connections[0] as NetSocket, "close");
    // neko closed its socket and another process bound the port
    await writeFile(join(root, "net", "udp"), [PROC_HEADER, rowOn(neko.address().port, 777)].join("\n"));
    bridged.sweep();
    await closed;
    expect(bridged.open()).toBe(0);
    expect(bridged.counts).toMatchObject({ fenced: 1, lost: 0, connections: 1 });
    neko.send(allocateRequest(2), port, "127.0.0.1");
    await settle();
    expect(relay.connections).toHaveLength(1);
    expect(bridged.open()).toBe(0);
    expect(bridged.counts.refused).toBe(1);
  });

  it("closes the connection of a port that nothing holds any longer", async () => {
    const { relay, bridged, root } = await open();
    const closed = once(relay.connections[0] as NetSocket, "close");
    await writeFile(join(root, "net", "udp"), PROC_HEADER);
    bridged.sweep();
    await closed;
    expect(bridged.open()).toBe(0);
  });

  it("keeps the connection of a port neko still holds, sweep after sweep, and carries on over it", async () => {
    const { relay, bridged, neko, port } = await open();
    for (let sweeps = 0; sweeps < 3; sweeps += 1) {
      bridged.sweep();
      await settle();
    }
    expect(bridged.open()).toBe(1);
    expect(relay.connections[0]?.destroyed).toBe(false);
    expect(bridged.counts).toMatchObject({ fenced: 0, lost: 0, connections: 1 });
    neko.send(channel(5, 6), port, "127.0.0.1");
    expect(await neko.next()).toEqual(channel(5, 6));
    expect(relay.connections).toHaveLength(1);
  });

  it("fails closed when /proc can't be read at a sweep, and carries again at the next Allocate once it can", async () => {
    const { relay, bridged, neko, root, port } = await open();
    const closed = once(relay.connections[0] as NetSocket, "close");
    await rm(join(root, "42", "fd"), { recursive: true });
    bridged.sweep();
    await closed;
    expect(bridged.open()).toBe(0);
    expect(bridged.counts).toMatchObject({ fenced: 1, lost: 0 });
    await mkdir(join(root, "42", "fd"));
    await symlink("socket:[501]", join(root, "42", "fd", "0"));
    neko.send(allocateRequest(2), port, "127.0.0.1");
    expect((await neko.next()).readUInt32BE(16)).toBe(2);
    expect(relay.connections).toHaveLength(2);
    expect(bridged.open()).toBe(1);
  });

  it("looks at a connection's port once at a time, and closes the port's new connection too when an old look ends late with a no", async () => {
    const relay = await fakeRelay(true);
    const neko = await udpClient();
    const asked: Array<(neko: boolean) => void> = [];
    let first = true;
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        check: () => {
          if (first) {
            first = false;
            return Promise.resolve(true);
          }
          return new Promise<boolean>((resolve) => asked.push(resolve));
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    neko.send(allocateRequest(1), port, "127.0.0.1");
    await neko.next();
    bridged.sweep();
    bridged.sweep();
    expect(asked).toHaveLength(1);
    // a new Allocate replaces the connection while the look is out; the answer is for the one it was asked about
    neko.send(allocateRequest(2), port, "127.0.0.1");
    await neko.next();
    asked[0]?.(false);
    await settle();
    // a late "not neko's" is about the port: whatever connection it has now goes too
    expect(bridged.open()).toBe(0);
    expect(bridged.counts.fenced).toBe(1);
  });

  it("looks again at every sweep, and closes at the second the connection of a port taken over after the first", async () => {
    const { bridged, neko, root, looks } = await open();
    expect(looks).toHaveLength(1);
    bridged.sweep();
    await settle();
    expect(looks).toHaveLength(2);
    expect(bridged.open()).toBe(1);
    // neko closed its socket and another process bound the port, after the first sweep
    await writeFile(join(root, "net", "udp"), [PROC_HEADER, rowOn(neko.address().port, 777)].join("\n"));
    bridged.sweep();
    await settle();
    expect(looks).toHaveLength(3);
    expect(bridged.open()).toBe(0);
    expect(bridged.counts.fenced).toBe(1);
  });

  it("fences a connection whose check rejects at a sweep", async () => {
    const relay = await fakeRelay();
    const neko = await udpClient();
    let approved = false;
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        check: () => {
          if (!approved) {
            approved = true;
            return Promise.resolve(true);
          }
          return Promise.reject(new Error("EMFILE"));
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    neko.send(allocateRequest(1), port, "127.0.0.1");
    await neko.next();
    bridged.sweep();
    await settle();
    expect(bridged.open()).toBe(0);
    expect(bridged.counts.fenced).toBe(1);
  });

  it("fences a connection whose re-check never answers, once the check's time is up", async () => {
    const relay = await fakeRelay();
    const neko = await udpClient();
    let approved = false;
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        checkMs: 40,
        check: () => {
          if (!approved) {
            approved = true;
            return Promise.resolve(true);
          }
          return new Promise<never>(() => undefined);
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    neko.send(allocateRequest(1), port, "127.0.0.1");
    await neko.next();
    bridged.sweep();
    await settle(10);
    expect(bridged.open()).toBe(1);
    await settle(120);
    expect(bridged.open()).toBe(0);
    expect(bridged.counts.fenced).toBe(1);
  });

  it("frees the cap's slot of an approval check that never answers, once the check's time is up, and looks again at a port that was dropped", async () => {
    const relay = await fakeRelay();
    const asked: number[] = [];
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        checkMs: 40,
        check: (from) => {
          asked.push(from);
          return new Promise<never>(() => undefined);
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const clients = await Promise.all(Array.from({ length: MAX_CHECKING + 1 }, () => udpClient()));
    for (const client of clients) {
      client.send(allocateRequest(1), port, "127.0.0.1");
    }
    await settle(20);
    expect(asked).toHaveLength(MAX_CHECKING);
    expect(bridged.counts.dropped).toBe(1);
    await settle(120);
    expect(bridged.counts.unreadable).toBe(MAX_CHECKING);
    // the slots are free: the port that was dropped for lack of room is looked at when it comes again
    const late = clients.find((client) => !asked.includes(client.address().port));
    expect(late).toBeDefined();
    late?.send(allocateRequest(2), port, "127.0.0.1");
    await settle(20);
    expect(asked).toHaveLength(MAX_CHECKING + 1);
  });

  it(`looks at no more than ${MAX_CHECKING} ports at once, and drops the datagrams of more, without refusing their ports`, async () => {
    const relay = await fakeRelay();
    const replies: Array<() => void> = [];
    const asked: number[] = [];
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" },
      {
        check: (from) => {
          asked.push(from);
          return new Promise<boolean>((resolve) => replies.push(() => resolve(true)));
        },
      },
    );
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const clients = await Promise.all(Array.from({ length: MAX_CHECKING + 5 }, () => udpClient()));
    for (const client of clients) {
      client.send(allocateRequest(1), port, "127.0.0.1");
    }
    await settle(100);
    expect(asked).toHaveLength(MAX_CHECKING);
    expect(bridged.counts).toMatchObject({ held: MAX_CHECKING, dropped: 5, refused: 0 });
    for (const reply of replies) {
      reply();
    }
    await settle(100);
    // all of them carried, the table's room made by closing the ones that waited longest
    expect(bridged.counts).toMatchObject({ carried: MAX_CHECKING, connections: MAX_CHECKING, evicted: MAX_CHECKING - MAX_TUNNELS });
    // a port that was dropped is looked at when its Allocate comes again, once there is room
    // which of them arrived too late to be looked at is up to the loopback, so it is found, not assumed
    const late = clients.find((client) => !asked.includes(client.address().port));
    expect(late).toBeDefined();
    late?.send(allocateRequest(2), port, "127.0.0.1");
    await settle(20);
    expect(asked).toHaveLength(MAX_CHECKING + 1);
    replies.at(-1)?.();
    expect((await late?.next())?.readUInt32BE(16)).toBe(2);
  });
});

/** A STUN message of type `type` with no attributes. */
function typed(type: number): Buffer {
  const message = stun(0);
  message.writeUInt16BE(type, 0);
  return message;
}

describe("the TURN messages the bridge counts, by type alone", () => {
  it("tells neko's requests and indications up and the relay's answers and indications down apart", () => {
    const kinds = noKinds();
    // up: Allocate, Refresh, CreatePermission and ChannelBind requests, a Send indication, ChannelData, and a Binding request as other
    // (and a Send request, which isn't one, as other too)
    for (const type of [0x0003, 0x0003, 0x0004, 0x0008, 0x0009, 0x0016, 0x0001, 0x0006]) {
      tally(kinds, typed(type), true);
    }
    tally(kinds, channel(8), true);
    // down: each of the four's success and error, a Data indication, ChannelData, and a Binding success as other
    for (const type of [0x0103, 0x0113, 0x0104, 0x0114, 0x0108, 0x0118, 0x0118, 0x0109, 0x0119, 0x0017, 0x0101]) {
      tally(kinds, typed(type), false);
    }
    tally(kinds, channel(8), false);
    tally(kinds, channel(8), false);
    expect(kinds).toEqual({
      up_allocate: 2,
      up_refresh: 1,
      up_permission: 1,
      up_bind: 1,
      up_send: 1,
      up_channel: 1,
      up_other: 2,
      down_allocated: 1,
      down_allocate_error: 1,
      down_refreshed: 1,
      down_refresh_error: 1,
      down_permitted: 1,
      down_permission_error: 2,
      down_bound: 1,
      down_bind_error: 1,
      down_data: 1,
      down_channel: 2,
      down_other: 1,
    });
  });

  it("counts what crosses a bridge each way", async () => {
    const relay = await fakeRelay(true);
    const bridged = await bridgeRelay({ urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "u", credential: "c" }, ANY);
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const neko = await udpClient();
    neko.send(allocateRequest(1), port, "127.0.0.1");
    await neko.next();
    neko.send(channel(5), port, "127.0.0.1");
    await neko.next();
    expect(bridged.kinds).toMatchObject({ up_allocate: 1, down_allocated: 1, up_channel: 1, down_channel: 1, down_data: 0 });
  });
});

describe("the bridge's log", () => {
  it("says once why it refused, apart for /proc that couldn't be read, which it looks at again after two seconds, and gives its counts as it closes", async () => {
    const relay = await fakeRelay();
    const lines: Record<string, string | number>[] = [];
    let now = 0;
    let answer: boolean | "unreadable" = "unreadable";
    const bridged = await bridgeRelay(
      { urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "box-user", credential: "box-credential" },
      { check: async () => answer, now: () => now, log: (fields) => lines.push({ ...fields }) },
    );
    const port = portOf(bridged.relay.urls[0] ?? "");
    const neko = await udpClient();
    neko.send(stun(0), port, "127.0.0.1");
    await settle();
    neko.send(stun(0), port, "127.0.0.1");
    await settle();
    expect(lines).toEqual([{ step: "check", check: "proc_unreadable" }]);
    expect(bridged.counts).toMatchObject({ unreadable: 1, refused: 1, connections: 0 });
    // two seconds on, the port is looked at again
    now = 2001;
    answer = true;
    neko.send(stun(0), port, "127.0.0.1");
    await neko.next();
    expect(relay.connections).toHaveLength(1);
    const other = await udpClient();
    answer = false;
    other.send(stun(0), port, "127.0.0.1");
    other.send(stun(0), port, "127.0.0.1");
    await settle();
    expect(lines.at(-1)).toEqual({ step: "check", check: "refused" });
    bridged.close();
    const counts = lines.at(-1) ?? {};
    expect(counts).toMatchObject({ step: "counts", connections: 1, carried: 1, unreadable: 1, open: 1, up_allocate: 1, down_other: 1 });
    // counts and words only: nothing of an address, a port or the credential
    expect(Object.values(counts).every((value) => typeof value === "number" || ["counts"].includes(value))).toBe(true);
    expect(JSON.stringify(lines)).not.toMatch(/box-user|box-credential|127\.0\.0\.1|turn/);
    const kinds = Object.keys(noKinds());
    expect(Object.keys(counts).sort()).toEqual(
      ["carried", "connections", "dropped", "evicted", "fenced", "held", "lost", "open", "refused", "step", "unreadable", ...kinds].sort(),
    );
  });
});

describe("the bridge's bounds", () => {
  it("drops what neko sends past 512 KB unsent on a connection, as a congested path would", async () => {
    const silent = await silentServer();
    // a TLS connection whose handshake never ends: everything written to it waits
    const bridged = await bridgeRelay({ urls: [`turns:127.0.0.1:${silent}`], username: "u", credential: "c" }, { ...ANY, dial: (relay) => dialRelay(relay) });
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const neko = await udpClient();
    // datagrams of a video packet's size, a few at a time so no socket's buffer overflows: a larger datagram is cut into fragments on a
    // loopback with a smaller MTU (WSL's), and may not arrive at all
    const datagram = channel(1200);
    const fit = Math.floor(MAX_QUEUED / 1204) + 1;
    for (let sent = 0; sent < fit + 3; sent += 1) {
      neko.send(datagram, port, "127.0.0.1");
      if (sent % 16 === 15) {
        await settle(2);
      }
    }
    await settle();
    expect(bridged.counts).toMatchObject({ connections: 1, dropped: 3 });
  });
});

describe("the bridge and the probe over TLS", () => {
  let key = "";
  let cert = "";
  beforeAll(async () => {
    // a certificate for 127.0.0.1 that no authority signed, made for this run
    const folder = await mkdtemp(join(tmpdir(), "relay-tls-"));
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        join(folder, "key.pem"),
        "-out",
        join(folder, "cert.pem"),
        "-days",
        "1",
        "-subj",
        "/CN=relay",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ],
      { stdio: "ignore" },
    );
    [key, cert] = await Promise.all([readFile(join(folder, "key.pem"), "utf8"), readFile(join(folder, "cert.pem"), "utf8")]);
    await rm(folder, { recursive: true, force: true });
  });

  async function selfSigned(): Promise<{ port: number; secured: () => number }> {
    let secured = 0;
    const server = createTlsServer({ key, cert }, (socket) => {
      secured += 1;
      socket.on("data", (chunk: Buffer) => {
        const answer = Buffer.from(chunk);
        answer.writeUInt16BE(0x0101, 0);
        socket.write(answer);
      });
      socket.on("error", () => undefined);
    });
    server.on("tlsClientError", () => undefined);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    closing.push(() => server.close());
    const address = server.address();
    return { port: typeof address === "object" && address !== null ? address.port : 0, secured: () => secured };
  }

  it("refuses a relay whose certificate doesn't check: the probe has no time, and neko's datagram is lost, not answered", async () => {
    const relay = await selfSigned();
    // the server answers once its certificate is trusted, so a refusal below is the check's
    expect(await probeStream(`turns:127.0.0.1:${relay.port}`, (each) => connectTls({ host: each.host, port: each.port, ca: cert }))).not.toBeNull();
    expect(await probeStream(`turns:127.0.0.1:${relay.port}`)).toBeNull();

    let now = 0;
    const bridged = await bridgeRelay({ urls: [`turns:127.0.0.1:${relay.port}`], username: "u", credential: "c" }, { ...ANY, now: () => now });
    closing.push(() => bridged.close());
    const port = portOf(bridged.relay.urls[0] ?? "");
    const neko = await udpClient();
    neko.send(stun(0), port, "127.0.0.1");
    await settle(300);
    expect(bridged.counts).toMatchObject({ connections: 1, lost: 1 });
    expect(relay.secured()).toBe(1);
    // the same port waits a second before it dials again, rather than on every datagram
    neko.send(stun(0), port, "127.0.0.1");
    await settle();
    expect(bridged.counts).toMatchObject({ connections: 1, dropped: 1 });
    now = DIAL_BACKOFF_MS + 1;
    neko.send(stun(0), port, "127.0.0.1");
    await settle(300);
    expect(bridged.counts).toMatchObject({ connections: 2, lost: 2 });
  });
});

describe("whose a port is", () => {
  it("is neko's when every socket on the port is one neko holds", async () => {
    const root = await proc([row("00000000:D431", 501), row("0100007F:1F90", 502)], ["/dev/null", "socket:[501]", "socket:[777]"]);
    expect(await heldBy(42, 0xd431, root)).toBe(true);
    expect(await heldBy(42, 0x1f90, root)).toBe(false);
    expect(await heldBy(42, 1234, root)).toBe(false);
    // another process whose descriptors can't be read, and a /proc with no socket tables, can't say
    expect(await heldBy(43, 0xd431, root)).toBe("unreadable");
    expect(await heldBy(42, 0xd431, join(root, "net"))).toBe("unreadable");
  });

  it("is not neko's when another socket shares the port", async () => {
    const root = await proc([row("00000000:D431", 501), row("0100007F:D431", 503)], ["socket:[501]"]);
    expect(await heldBy(42, 0xd431, root)).toBe(false);
  });

  it("can't say when either socket table can't be read, as it could hide another's socket, but takes a kernel with no IPv6 table", async () => {
    const root = await proc([row("00000000:D431", 501)], ["socket:[501]"]);
    // a table that is a folder can't be read, by root either
    await rm(join(root, "net", "udp6"));
    await mkdir(join(root, "net", "udp6"));
    expect(await heldBy(42, 0xd431, root)).toBe("unreadable");
    await rm(join(root, "net", "udp6"), { recursive: true });
    expect(await heldBy(42, 0xd431, root)).toBe(true);
    await rm(join(root, "net", "udp"));
    await mkdir(join(root, "net", "udp"));
    expect(await heldBy(42, 0xd431, root)).toBe("unreadable");
  });

  it("is not neko's when the kernel names no inode for the port's socket", async () => {
    const root = await proc([row("00000000:D431", 0)], ["socket:[0]"]);
    expect(await heldBy(42, 0xd431, root)).toBe(false);
  });

  it.runIf(process.platform === "linux")("reads the kernel's own tables: this process's socket is its, another process's isn't", async () => {
    const own = await udpClient();
    expect(await heldBy(process.pid, own.address().port)).toBe(true);
    expect(await heldBy(process.ppid, own.address().port)).toBe(false);
  });
});

/** How long the fake relays hold an answer, in real time, since the probe measures real time. */
const ANSWER_DELAY_MS = 50;

/** The time a probe reports lies between the delay the relay held its answer for (less a millisecond of timer rounding) and the time the call itself took, whatever the load. */
function expectMeasured(ms: number | null, around: number): void {
  expect(ms).not.toBeNull();
  expect(ms).toBeGreaterThanOrEqual(ANSWER_DELAY_MS - 1);
  expect(ms).toBeLessThanOrEqual(Math.ceil(around));
}

describe("the relay's reach", () => {
  it("is the time a binding request over a stream address was answered in", async () => {
    const relay = await fakeRelay(false, ANSWER_DELAY_MS);
    const before = performance.now();
    const ms = await probeStream(`turn:127.0.0.1:${relay.port}?transport=tcp`, undefined, 30_000);
    expectMeasured(ms, performance.now() - before);
  });

  it("is the time a binding request over UDP was answered in, and null when nothing answers", async () => {
    const server = await udpClient();
    server.on("message", (message: Buffer, from) => {
      const answer = Buffer.from(message);
      answer.writeUInt16BE(0x0101, 0);
      setTimeout(() => server.send(answer, from.port, from.address), ANSWER_DELAY_MS);
    });
    const address = server.address();
    const before = performance.now();
    const answered = await probeUdp("127.0.0.1", address.port, 30_000);
    expectMeasured(answered, performance.now() - before);
    const quiet = await udpClient();
    expect(await probeUdp("127.0.0.1", quiet.address().port, 200)).toBeNull();
  });

  it("is null for an address that refuses, and for a relay with no such address", async () => {
    const free = await fakeRelay();
    for (const close of closing.splice(0)) {
      close();
    }
    expect(await probeStream(`turn:127.0.0.1:${free.port}?transport=tcp`, undefined, 500)).toBeNull();
    expect(await probeRelay(["turn:127.0.0.1:9?transport=udp"], undefined, 200)).toEqual({ udp: null, tls: null });
  });

  it("matches an answer to its request by the transaction id", () => {
    const request = bindingRequest();
    const answer = Buffer.from(request);
    answer.writeUInt16BE(0x0101, 0);
    expect(answers(answer, request)).toBe(true);
    expect(answers(answer, bindingRequest())).toBe(false);
    expect(answers(request, request)).toBe(false);
  });
});
