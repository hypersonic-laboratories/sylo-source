// biome-ignore-all assist/source/organizeImports: a test rig, not product code
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// A TCP proxy the rig controls: the extension's link and the phone's connections go through one each, so an outage is cut and restored here (the
// same for both ends), and the real edge behind it can be stopped and started again without either end's address changing.
import { createServer, type Server, type Socket, connect } from "node:net";

/** The most one direction of one connection holds while frozen. */
const FREEZE_CAP = 4 * 1024 * 1024;

export class CutProxy {
  readonly port: number;
  readonly #target: () => number;
  readonly #server: Server;
  readonly #sockets = new Set<Socket>();
  /** What each client connection asked for first (the path of its upgrade request), so one kind of link can be dropped and no other. */
  readonly #paths = new Map<Socket, string>();
  #cut = false;
  /** Frozen: nothing is forwarded either way and no connection is closed, so each end sees a link that went silent, not one that ended. */
  #frozen = false;
  readonly #gates = new Set<{ readonly flush: () => void }>();
  /** How many connections were taken, and how many refused while cut. */
  taken = 0;
  refused = 0;

  private constructor(port: number, target: () => number, server: Server) {
    this.port = port;
    this.#target = target;
    this.#server = server;
  }

  static async start(port: number, target: () => number): Promise<CutProxy> {
    const holder: { proxy?: CutProxy } = {};
    const server = createServer((client) => holder.proxy?.accept(client));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
    const proxy = new CutProxy(port, target, server);
    holder.proxy = proxy;
    return proxy;
  }

  /** A client arrived: joined to the edge, or refused while the network is cut. */
  accept(client: Socket): void {
    if (this.#cut) {
      this.refused += 1;
      client.destroy();
      return;
    }
    this.taken += 1;
    const upstream = connect(this.#target(), "127.0.0.1");
    this.#sockets.add(client);
    this.#sockets.add(upstream);
    client.once("data", (chunk: Buffer) => this.#paths.set(client, /^GET (\S+)/.exec(chunk.toString("latin1", 0, 200))?.[1] ?? ""));
    const end = (): void => {
      client.destroy();
      upstream.destroy();
      this.#sockets.delete(client);
      this.#sockets.delete(upstream);
      this.#paths.delete(client);
      this.#gates.delete(gate);
    };
    // Each direction goes through a queue so a freeze can hold what is sent (up to a cap) and the end of a connection that arrives meanwhile, and a thaw
    // delivers them in order: a phone's close that waited in a frozen link reaches the edge when the link is back, as it does on a real network.
    const lane = (from: Socket, to: Socket): (() => void) => {
      const queue: Buffer[] = [];
      let held = 0;
      let over = false;
      from.on("data", (chunk: Buffer) => {
        if (this.#frozen) {
          if (held + chunk.length <= FREEZE_CAP) {
            queue.push(chunk);
            held += chunk.length;
          }
        } else {
          to.write(chunk);
        }
      });
      from.on("end", () => {
        if (this.#frozen) {
          over = true;
        } else {
          to.end();
        }
      });
      return () => {
        for (const chunk of queue.splice(0)) {
          to.write(chunk);
        }
        held = 0;
        if (over) {
          over = false;
          to.end();
        }
      };
    };
    const flushUp = lane(client, upstream);
    const flushDown = lane(upstream, client);
    let closedWhileFrozen = false;
    const gate = {
      flush: () => {
        flushUp();
        flushDown();
        if (closedWhileFrozen) {
          // what was held is written first; the connection is then let go
          setTimeout(end, 300);
        }
      },
    };
    this.#gates.add(gate);
    client.on("error", end);
    upstream.on("error", end);
    const closed = (): void => {
      if (this.#frozen) {
        closedWhileFrozen = true;
      } else {
        end();
      }
    };
    client.on("close", closed);
    upstream.on("close", closed);
  }

  /**
   * The link goes silent: nothing is forwarded in either direction (what is sent is held, up to a cap) and no connection is closed, so neither end learns
   * anything until `thaw`. New connections are taken and held the same way. This is a phone in a tunnel or a laptop that slept, not a reset.
   */
  freeze(): void {
    this.#frozen = true;
  }

  /** The held bytes and closes are delivered in order, and the link carries again. A connection one end closed while frozen ends now. */
  thaw(): void {
    this.#frozen = false;
    for (const gate of [...this.#gates]) {
      gate.flush();
    }
  }

  /** The network goes away: every connection is dropped at once and every new one is refused until `restore`. */
  cut(): void {
    this.#frozen = false;
    this.#cut = true;
    this.dropAll();
  }

  restore(): void {
    this.#cut = false;
  }

  /**
   * Drops only the connections whose first request path starts with `prefix`, with nothing refused after: a link that died by itself (a network blip on one
   * socket) while the rest of the network is fine. Returns how many it dropped.
   */
  dropPath(prefix: string): number {
    let dropped = 0;
    for (const [client, path] of [...this.#paths]) {
      if (path.startsWith(prefix)) {
        client.destroy();
        dropped += 1;
      }
    }
    return dropped;
  }

  /** The first request paths of the connections that are open, for the rig's notes. */
  paths(): string[] {
    return [...this.#paths.values()];
  }

  /** Drops what is open and leaves the door open: a server that went away under its connections. */
  dropAll(): void {
    for (const socket of [...this.#sockets]) {
      socket.destroy();
    }
    this.#sockets.clear();
  }

  close(): void {
    this.dropAll();
    this.#server.close();
  }
}
