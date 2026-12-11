// The box's code host as your Sylo holds it (the device-host spec, rules 76 to 85; the browser-box spec, rules 167 to 170; the client protocol,
// rules 887 to 889): one connection your Sylo opens itself, through its box's container, to the code host's port, with the secret it made for
// that start. On it the host speaks the client protocol's host side, and its frames go to the person's `Hosts` as a host of the platform
// `cloud`, linked by your Sylo and never on trust. The box's life (starting, holding and parking it) is BoxLife's, behind `CodeHostPort`.
import type { Hosts } from "@sylo/loop/hosts";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { encodeToHostFrame, type Phase, receiveClientFrame } from "@sylo/protocol/client/codec";
import {
  closeCodes,
  DIAGNOSTICS_MINOR,
  type HostCodeFrame,
  type HostEventFrame,
  type HostHelloFrame,
  type HostResultFrame,
  type HostStatusFrame,
  PONG_WIRE,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "../log.ts";
import type { CodeHostEndpoint } from "./platform.ts";

/** Where the box's host's id is kept: made once for the person's box, a new one only when the person unlinked the last. */
const ID_KEY = "box.codeHost";
const HOST_ID = /^[A-Za-z0-9_-]{1,64}$/u;
/** How long your Sylo waits for the host's `host_hello` once the upgrade answered. */
export const OPEN_WITHIN_MS = 15_000;
/** After an open connection drops while the box runs, your Sylo connects again this soon. */
export const RECONNECT_MS = 500;

/** What the code host's connection needs of the box's life: the endpoint while a box runs, undefined otherwise. */
export interface CodeHostPort {
  codeHost(): CodeHostEndpoint | undefined;
}

export interface Kept {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): boolean;
}

export interface BoxCodeHostOptions {
  readonly port: CodeHostPort;
  /** The person's hosts (the bridge's core), where the box's host is listed. */
  hosts(): Pick<Hosts, "admitProven" | "listed" | "connected" | "status" | "event" | "result" | "closed">;
  readonly kv: Kept;
  /** The minor your Sylo speaks. */
  readonly minor: number;
  random(bytes: number): Uint8Array;
  /** A report of the host's coding runs, as a Mac's go: Remote's desk. Never fails the connection. */
  code(hostId: string, report: HostCodeFrame, extras: { readonly seq?: number; readonly at?: number }): Promise<void>;
  /** The hosts' list changed: the box's host was linked. */
  changed?(): void;
  readonly log?: Log;
}

interface Connection {
  readonly start: string;
  readonly socket: WebSocket;
  phase: Phase;
  minor: number;
  /** Closed from this side: its close neither reconnects nor counts as the host leaving twice. */
  dropped: boolean;
  readonly opened: PromiseWithResolvers<boolean>;
}

/** Your Sylo's side of its box's code host: the host's id, its one connection, and what the person's `Hosts` hears from it. */
export class BoxCodeHost {
  readonly #options: BoxCodeHostOptions;
  readonly #log: Log;
  #connection: Connection | undefined;
  #connecting: Promise<boolean> | undefined;
  // Reports go in an order of their own, so one that waits (for a card) never holds a result back.
  #codeOrder: Promise<unknown> = Promise.resolve();

  constructor(options: BoxCodeHostOptions) {
    this.#options = options;
    this.#log = options.log ?? logEvent;
  }

  /** The box's host's id: made once and kept, content-free; a new one only after the person unlinked the one before, which stays refused. */
  hostId(): string {
    const kept = this.#options.kv.get(ID_KEY);
    if (typeof kept === "string" && HOST_ID.test(kept)) {
      return kept;
    }
    const made = `box-${encodeBase64url(this.#options.random(12))}`;
    this.#options.kv.put(ID_KEY, made);
    return made;
  }

  /** Whether `hostId` is the box's host. */
  owns(hostId: string): boolean {
    return this.#options.kv.get(ID_KEY) === hostId;
  }

  /**
   * Links the box's host by your Sylo's own word (the client protocol, rule 887), so `hosts` lists it and Remote offers it while the box is
   * parked. One the person unlinked is linked anew under a new id. True when it is linked afterwards.
   */
  link(): boolean {
    const hosts = this.#options.hosts();
    const hostId = this.hostId();
    if (hosts.listed().some((host) => host.hostId === hostId)) {
      return hosts.admitProven(hostId, "cloud");
    }
    let linked = hosts.admitProven(hostId, "cloud");
    if (!linked) {
      this.#options.kv.delete(ID_KEY);
      linked = hosts.admitProven(this.hostId(), "cloud");
    }
    if (linked) {
      this.#options.changed?.();
    }
    return linked;
  }

  /** Links the box's host the first time this Sylo offers it, so `hosts` lists it before a box ever ran; one the person unlinked waits for a need. */
  linkOnce(): void {
    if (this.#options.kv.get(ID_KEY) === undefined) {
      this.link();
    }
  }

  /** Whether the host's connection is open and its `host_hello` passed. */
  get connected(): boolean {
    return this.#connection?.phase === "open";
  }

  /** The minor the host speaks, while connected. */
  get minor(): number | undefined {
    return this.#connection?.phase === "open" ? this.#connection.minor : undefined;
  }

  /**
   * Connects to the code host of the box that runs, unless connected already: true once its `host_hello` passed, false when no box runs or the
   * host didn't come. Never starts a box.
   */
  ensure(): Promise<boolean> {
    const open = this.#connection;
    if (open !== undefined && open.start !== this.#options.port.codeHost()?.start) {
      // A connection to a start the box's life no longer has is to a box that stopped, whose close may not have come yet.
      this.#drop(open, closeCodes.normal);
    } else if (open?.phase === "open") {
      return Promise.resolve(true);
    }
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  /** Sends a frame's text on the host's open connection; false when it has none. */
  send(text: string): boolean {
    const connection = this.#connection;
    if (connection?.phase !== "open") {
      return false;
    }
    try {
      connection.socket.send(text);
      return true;
    } catch {
      return false;
    }
  }

  /** Closes the host's connection, if one is open: the person unlinked the host, or the box went. */
  close(code: number): void {
    if (this.#connection !== undefined) {
      this.#drop(this.#connection, code);
    }
  }

  async #connect(): Promise<boolean> {
    const endpoint = this.#options.port.codeHost();
    if (endpoint === undefined) {
      return false;
    }
    let response: Response;
    try {
      response = await endpoint.upgrade();
    } catch {
      this.#log("box.link", { to: "code_host", result: "unreachable" });
      return false;
    }
    const socket = response.webSocket;
    if (response.status !== 101 || socket === null) {
      this.#log("box.link", { to: "code_host", result: "refused", status: response.status });
      return false;
    }
    socket.accept();
    const connection: Connection = {
      start: endpoint.start,
      socket,
      phase: "hello",
      minor: this.#options.minor,
      dropped: false,
      opened: Promise.withResolvers(),
    };
    this.#connection = connection;
    const timer = setTimeout(() => connection.opened.resolve(false), OPEN_WITHIN_MS);
    socket.addEventListener("message", (event) => this.#receive(connection, endpoint.secret, event.data));
    socket.addEventListener("close", () => {
      connection.opened.resolve(false);
      const wasOpen = connection.phase === "open";
      this.#closed(connection);
      if (wasOpen && !connection.dropped) {
        this.#reconnect();
      }
    });
    const ok = await connection.opened.promise;
    clearTimeout(timer);
    if (!ok) {
      this.#drop(connection, closeCodes.policy);
    }
    return ok;
  }

  #receive(connection: Connection, secret: string, data: string | ArrayBuffer): void {
    const received = receiveClientFrame(connection.phase, data, { role: "host", minor: connection.minor });
    if (!received.ok) {
      this.#log("box.link", { to: "code_host", result: "frame_refused", code: received.code });
      if (received.close) {
        this.#drop(connection, closeCodes.refused);
      }
      return;
    }
    const { frame } = received;
    switch (frame.type) {
      case "hello": {
        connection.minor = Math.min(frame.minor, this.#options.minor);
        const highest = connection.minor >= DIAGNOSTICS_MINOR ? { serverMinor: this.#options.minor } : {};
        connection.socket.send(encodeToHostFrame({ type: "welcome", minor: connection.minor, latestSeq: 0, ...highest }));
        connection.phase = received.phase;
        return;
      }
      case "ping":
        connection.socket.send(PONG_WIRE);
        return;
      case "host_hello":
        this.#hello(connection, secret, frame, received.phase);
        return;
      // The box's host goes with the box: it unlinks nothing (rule 887).
      case "host_leave":
        return;
      // A box's host has no person's computer behind it, so no coding session to hand over (rule 1076); a frame from one is dropped.
      case "host_unit":
        return;
      // The box's host advertises no data plane, so it opens no channel and a frame of one is dropped.
      case "data_ok":
      case "data_refused":
      case "data_blocks":
      case "data_sessions":
      case "data_end":
        return;
      default:
        this.#reported(frame);
    }
  }

  /** The host's identity: only the box's own host, by the secret its start was given, and only as the platform it is (rule 887). */
  #hello(connection: Connection, secret: string, frame: HostHelloFrame, phase: Phase): void {
    let refused: string | undefined;
    if (frame.platform !== "cloud") {
      refused = "platform";
    } else if (!sameText(frame.secret, secret)) {
      refused = "secret";
    } else if (!this.link()) {
      refused = "unlinked";
    }
    if (refused !== undefined) {
      this.#log("box.link", { to: "code_host", result: "refused", reason: refused });
      this.#drop(connection, closeCodes.policy);
      return;
    }
    connection.phase = phase;
    this.#options.hosts().connected(this.hostId(), { state: frame.state, ops: frame.ops, label: frame.label });
    this.#log("box.link", { to: "code_host", result: "connected", ops: frame.ops.length });
    connection.opened.resolve(true);
  }

  /** What the open host says of itself and its calls, which the person's hosts hear as a Mac's. */
  #reported(frame: HostStatusFrame | HostEventFrame | HostResultFrame | HostCodeFrame): void {
    const hostId = this.hostId();
    switch (frame.type) {
      case "host_status":
        this.#options.hosts().status(hostId, {
          state: frame.state,
          ...(frame.ops === undefined ? {} : { ops: frame.ops }),
          ...(frame.label === undefined ? {} : { label: frame.label }),
        });
        return;
      case "host_event":
        this.#options.hosts().event(hostId, frame);
        return;
      case "host_result":
        this.#options.hosts().result(hostId, frame);
        return;
      case "host_code": {
        const seq = Reflect.get(frame, "seq");
        // When it arrived, not when its turn in the order came: a question's wait counts from here.
        const at = Date.now();
        const done = this.#codeOrder.then(() =>
          this.#options.code(hostId, frame, { ...(typeof seq === "number" ? { seq } : {}), at }).catch(() => {
            this.#log("host.code", { result: "failed" });
          }),
        );
        this.#codeOrder = done.catch(() => undefined);
        return;
      }
    }
  }

  #closed(connection: Connection): void {
    if (this.#connection !== connection) {
      return;
    }
    this.#connection = undefined;
    if (connection.phase === "open") {
      this.#options.hosts().closed(this.hostId());
      this.#log("box.link", { to: "code_host", result: "closed" });
    }
  }

  // A connection that was open dropped while the box runs (the container's link went): connect again, so a run's reports come.
  #reconnect(): void {
    setTimeout(() => {
      if (this.#connection === undefined && this.#options.port.codeHost() !== undefined) {
        void this.ensure().catch(() => undefined);
      }
    }, RECONNECT_MS);
  }

  #drop(connection: Connection, code: number): void {
    connection.dropped = true;
    try {
      connection.socket.close(code);
    } catch {
      // Closed already.
    }
    this.#closed(connection);
  }
}

/** Compares two texts in time that depends on their lengths alone. */
function sameText(a: string, b: string): boolean {
  let differs = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    differs |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return differs === 0;
}
