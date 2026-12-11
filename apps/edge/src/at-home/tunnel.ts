// The runtime's end of the tunnel (docs/specs/home/v1.md, rules 1 to 10): the one WebSocket a home's Sylo opens to its relay, from inside its
// own object, through the home's `HOME_EDGE` service, which reaches public addresses alone. It speaks the relay frames of `../home/frames.ts`
// both ways, answers the relay's hello with the keeper's tunnel proof and the runtime's ticket, keeps the tunnel alive with a ping every 30
// seconds, ends one from which nothing came within 10 seconds of the ping's leaving or for 75 seconds, and opens a new one after any close, waiting 0.5 seconds at first
// and twice as long after each failure up to 30, with a quarter of the wait at random added or taken away (rule 8). What arrives once the
// relay welcomed the tunnel goes to the runtime (`TunnelSides`), which owns everything the frames mean.
//
// The tunnel holds nothing of the person's: its hello is public and signed, and what it carries is the channels' ciphertext, the mailbox's
// sealed items and the gateway's calls. Its log lines say frame types, codes and counts alone (rule 40).

import { decodeBase64url } from "@sylo/protocol/base64url";
import { SendPace } from "@sylo/protocol/client/home";
import {
  BACK_MINOR,
  checkDataMessage,
  checkRelayFrame,
  DATA_CHANNEL,
  DATA_HEADER_BYTES,
  encodeRelayFrame,
  HOME_SPEC_MINOR,
  type ToHomeFrame,
  type ToRelayFrame,
} from "../home/frames.ts";
import type { Log } from "../log.ts";
import { RUNTIME_PACE, runtimeClock } from "./tunnel-pace.ts";

/** A ping every 30 seconds, and a tunnel that sent nothing for 75 ended whatever the runtime wrote (rule 8). */
export const PING_EVERY_MS = 30_000;
export const QUIET_MS = 75_000;
/**
 * A tunnel from which nothing came within this long of a ping's leaving is taken for dead and opened again (rule 8): a computer that dropped
 * off the network without a sleep notice is found in seconds, not at the 75-second quiet, and the relay takes the new hello at once (rule 7).
 */
export const PONG_WAIT_MS = 10_000;
/**
 * The uplink a ping is assumed to wait behind, in bytes a second (about 0.26 Mbps): workerd's socket shows no `bufferedAmount` and no write's
 * completion, so a ping is taken to leave once what was written before it could have left at this pace, and a slow upload isn't cut.
 */
export const SLOW_UPLINK_BYTES_PER_SECOND = 32 * 1024;
/** The first wait before a new tunnel, and the longest (rule 8). */
export const FIRST_WAIT_MS = 500;
export const LONGEST_WAIT_MS = 30_000;
/**
 * How long a relay's refusal holds the tunnel: the agent stops the runtime for it (rule 8), and a runtime the agent didn't stop tries again
 * this long after, at the next `start`.
 */
export const HALT_MS = 15 * 60_000;
/** How long a hello may take before the runtime gives the tunnel up, a little more than the relay's own 10 seconds (rule 3). */
const HELLO_WAIT_MS = 12_000;

/** The subprotocol the tunnel offers and the relay answers with (rule 1). */
export const TUNNEL_SUBPROTOCOL = "sylo.home";

/** Close codes on the tunnel (rule 10). */
const NORMAL = 1000;
const GOING = 1001;

/** The relay's refusals after which a new tunnel would be refused the same: the runtime opens none until it is told to start again (rule 8). */
const HALTING = ["not_home", "not_the_home", "account_gone", "update_needed"] as const;
export type HaltCode = (typeof HALTING)[number];

type Hello = Extract<ToRelayFrame, { type: "home_hello" }>;
type Welcome = Extract<ToHomeFrame, { type: "relay_welcome" }>;

/** What the tunnel needs of the runtime. */
export interface TunnelSides {
  /** The home's edge service and the edge's origin; with either missing no tunnel opens. */
  readonly edge: Fetcher | undefined;
  readonly origin: string | undefined;
  /** The account, base64url, which the route names (rule 1). */
  readonly account: string;
  readonly now: () => number;
  readonly log: Log;
  /** A random number from 0 to 1, for the waits' jitter. */
  readonly random?: () => number;
  /** A fixed wait before each new tunnel in place of rule 8's, where a test's home asks for one (`tunnelWaitMs`). */
  readonly wait?: number;
  /**
   * The `home_hello` for a tunnel whose `relay_hello` carried `challenge` and `time`: the keeper told the edge's time, the runtime's ticket and
   * the keeper's proof for it. Undefined when either can't be had now, and the tunnel is given up and tried again later. `heads`, from the
   * `seq` given, when the keeper can't make a host request any more and the chain that says why is read from the relay first (rule 68).
   */
  readonly hello: (challenge: Uint8Array, time: number) => Promise<Omit<Hello, "type" | "minor"> | { readonly heads: number } | undefined>;
  /** The edge's time from a `pong` (rule 3), as soon as it comes. */
  readonly pong: (at: number) => void;
  /** The relay welcomed the tunnel: what it said, at the minor both speak. */
  readonly opened: (welcome: Welcome) => void;
  /** A relay frame on the open tunnel, at its minor, in order. */
  readonly frame: (frame: Exclude<ToHomeFrame, { type: "relay_hello" | "relay_welcome" | "pong" }>) => Promise<void> | void;
  /** A data message on the open tunnel (rule 9). */
  readonly data: (kind: number, number: number, payload: Uint8Array) => void;
  /** The open tunnel closed, for whatever reason: every channel and gateway call on it ends with it (rule 10). */
  readonly closed: () => void;
  /** The relay refused this computer for a reason another tunnel would meet too (rule 8). */
  readonly halted: (code: HaltCode) => void;
}

/** Where the tunnel is: nothing open, opening (before the relay's hello), saying hello, or open. */
type Phase = "idle" | "opening" | "hello" | "heads" | "open";

export class HomeTunnel {
  readonly #sides: TunnelSides;
  #socket: WebSocket | undefined;
  #phase: Phase = "idle";
  #minor = HOME_SPEC_MINOR;
  /** The failures in a row since a tunnel was last welcomed, which the next wait doubles with. */
  #failures = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  #ping: ReturnType<typeof setInterval> | undefined;
  #pongWait: ReturnType<typeof setTimeout> | undefined;
  /** The ping `#pongWait` waits on an answer to. */
  #pingedAt = 0;
  #helloTimer: ReturnType<typeof setTimeout> | undefined;
  #heardAt = 0;
  /** When everything written on the tunnel could have left at `SLOW_UPLINK_BYTES_PER_SECOND`. */
  #drainsAt = 0;
  /** The next head asked for while the chain is read before a hello (rule 68). */
  #headsFrom = 0;
  /**
   * Why no tunnel opens: the relay's refusal, the computer going to sleep or to an update, or the object restarting on a tail it took, until
   * the runtime is told to start again.
   */
  #held: HaltCode | "asleep" | "updating" | "restarting" | undefined;
  #heldAt = 0;
  /** The frames of the open tunnel are handled one after another, in the order they came. */
  #order: Promise<void> = Promise.resolve();
  /** Where the next tunnel reads the chain from before any hello, when one is asked for (`readHeads`, rule 68). */
  #headsOnly: (() => number) | undefined;
  /** Who waits for the relay to have sent the chain (`readHeads`). */
  readonly #headsWaiting = new Set<(read: boolean) => void>();
  /** What this side sends keeps to the relay's limits (rule 33). */
  readonly #pace: SendPace;

  constructor(sides: TunnelSides) {
    this.#sides = sides;
    this.#pace = new SendPace(runtimeClock(sides.now), RUNTIME_PACE);
  }

  /** Whether the relay welcomed the tunnel and it is still open. */
  get open(): boolean {
    return this.#phase === "open";
  }

  /** The minor both sides speak on the open tunnel (rule 6). */
  get minor(): number {
    return this.#minor;
  }

  /** Why no tunnel opens, if one doesn't. */
  get held(): string | undefined {
    return this.#held;
  }

  /**
   * Opens a tunnel unless one is open or opening, or a refusal holds it: what each `start` notice asks (rule 47). Whether it changed anything: a hold it
   * lifted, or a tunnel it began to open.
   */
  start(): boolean {
    const lifted =
      this.#held === "asleep" ||
      this.#held === "updating" ||
      this.#held === "restarting" ||
      (this.#held !== undefined && this.#sides.now() - this.#heldAt >= HALT_MS);
    if (lifted) {
      this.#held = undefined;
    }
    if (this.#held !== undefined || this.#phase !== "idle" || this.#retry !== undefined) {
      return lifted;
    }
    void this.#connect();
    return true;
  }

  /** The computer woke, or the sleep didn't come: a new tunnel at once, without the wait (rule 47's `wake`). */
  wake(): void {
    if (this.#held === "asleep" || this.#held === "updating") {
      this.#held = undefined;
    }
    if (this.#retry !== undefined) {
      clearTimeout(this.#retry);
      this.#retry = undefined;
    }
    this.#failures = 0;
    if (this.#held === undefined && this.#phase === "idle") {
      void this.#connect();
    }
  }

  /** A head naming this computer the home again lifts the relay's `not_home` or `not_the_home` (rule 8), and a restart that never came. */
  homeAgain(): void {
    if (this.#held === "not_home" || this.#held === "not_the_home" || this.#held === "restarting") {
      this.#held = undefined;
      this.start();
    }
  }

  /**
   * The computer is going to sleep or to an update (rule 47): the relay is told `asleep` or `updating`, then the tunnel closes normally, and
   * none opens until the next `start` or `wake`.
   */
  away(state: "asleep" | "updating"): void {
    this.#held = state;
    if (this.#retry !== undefined) {
      clearTimeout(this.#retry);
      this.#retry = undefined;
    }
    if (this.#phase === "open") {
      this.send({ type: "home_state_set", state });
    }
    this.#end(NORMAL, state);
  }

  /**
   * Sends a relay frame on the open tunnel, at its minor, in its turn (`SendPace`); false when none is open. What keeps the tunnel up goes straight, as does the
   * home's state, which a closing tunnel says last and which is about no other message. A channel's close goes after that channel's own messages.
   */
  send(frame: ToRelayFrame): boolean {
    const socket = this.#socket;
    const early = frame.type === "home_hello" || frame.type === "ping" || frame.type === "heads_get";
    if (socket === undefined || (this.#phase !== "open" && !early)) {
      return false;
    }
    const encoded = encodeRelayFrame("to_relay", frame, this.#minor);
    if (early || frame.type === "home_state_set") {
      return this.#out(socket, encoded);
    }
    if (frame.type === "channel_close") {
      const { channel } = frame;
      this.#pace.send(channel, 0, () => {
        this.#out(socket, encoded);
        this.#pace.forget(channel);
      });
      return true;
    }
    this.#pace.send("rest", 0, () => this.#out(socket, encoded));
    return true;
  }

  /** Sends a data message on the open tunnel, in its turn (`SendPace`): a channel's in that channel's line. False when none is open. */
  sendData(bytes: Uint8Array): boolean {
    const socket = this.#socket;
    if (socket === undefined || this.#phase !== "open") {
      return false;
    }
    const lane = bytes[0] === DATA_CHANNEL ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1, false) : "rest";
    this.#pace.send(lane, Math.max(0, bytes.length - DATA_HEADER_BYTES), () => this.#out(socket, bytes));
    return true;
  }

  #out(socket: WebSocket, message: string | Uint8Array): boolean {
    const bytes = typeof message === "string" ? message.length : message.byteLength;
    this.#drainsAt = Math.max(this.#drainsAt, this.#sides.now()) + (bytes * 1000) / SLOW_UPLINK_BYTES_PER_SECOND;
    try {
      socket.send(message);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Sends `last` on the open tunnel, past the pace, then closes it normally and opens none again: what the object says before it restarts on a
   * tail it took (rule 53). Nothing of the runtime is told the tunnel went, as nothing of this instance may act again; resolves once the relay
   * answered the close, so `last` reached it first, or after `within` at most.
   */
  async endWith(last: ToRelayFrame, within: number): Promise<void> {
    const socket = this.#socket;
    this.#held = "restarting";
    this.#heldAt = this.#sides.now();
    if (this.#retry !== undefined) {
      clearTimeout(this.#retry);
      this.#retry = undefined;
    }
    if (socket === undefined || this.#phase !== "open") {
      return;
    }
    this.#socket = undefined;
    this.#phase = "idle";
    this.#pace.clear();
    this.#stopKeepalive();
    const answered = new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), within);
      socket.addEventListener("close", () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    const sent = this.#out(socket, encodeRelayFrame("to_relay", last, this.#minor));
    try {
      socket.close(NORMAL, "restarting");
    } catch {
      // Closed already.
    }
    const closed = await answered;
    this.#sides.log("home.tunnel", { step: "ended", how: "restart", sent: sent ? 1 : 0, answered: closed ? 1 : 0 });
  }

  /**
   * Reads the chain past what the runtime holds (`from`) from the relay (rule 68): on the open tunnel, or else on one opened before any hello,
   * a relay's `not_home` or `not_the_home` lifted for it. Its heads reach the runtime as any head does. True once the relay said it sent them all,
   * false after `within`, or at once while the computer is away.
   */
  readHeads(from: () => number, within: number): Promise<boolean> {
    if (this.#held === "asleep" || this.#held === "updating" || this.#held === "restarting") {
      return Promise.resolve(false);
    }
    return new Promise((resolve) => {
      const done = (read: boolean) => {
        clearTimeout(timer);
        this.#headsWaiting.delete(done);
        resolve(read);
      };
      const timer = setTimeout(() => done(false), within);
      this.#headsWaiting.add(done);
      if (this.#phase === "open") {
        this.#headsFrom = from();
        this.send({ type: "heads_get", from: this.#headsFrom });
        return;
      }
      this.#headsOnly = from;
      if (this.#held === "not_home" || this.#held === "not_the_home") {
        this.#held = undefined;
      }
      if (this.#phase === "idle") {
        if (this.#retry !== undefined) {
          clearTimeout(this.#retry);
          this.#retry = undefined;
        }
        void this.#connect();
      }
    });
  }

  /** Ends the tunnel for good, as the runtime stops: nothing reconnects. */
  stop(): void {
    this.#held = "updating";
    if (this.#retry !== undefined) {
      clearTimeout(this.#retry);
      this.#retry = undefined;
    }
    this.#end(GOING, "stopped");
  }

  async #connect(): Promise<void> {
    const { edge, origin, account } = this.#sides;
    if (edge === undefined || origin === undefined || origin === "") {
      this.#sides.log("home.tunnel", { step: "no_edge" });
      return;
    }
    this.#phase = "opening";
    let socket: WebSocket | null = null;
    try {
      const headers = new Headers([
        ["Upgrade", "websocket"],
        ["Sec-WebSocket-Protocol", TUNNEL_SUBPROTOCOL],
      ]);
      const response = await edge.fetch(`${origin}/home/${account}`, { headers });
      socket = response.webSocket;
      if (socket === null) {
        this.#sides.log("home.tunnel", { step: "refused", status: response.status });
      } else if (response.headers.get("Sec-WebSocket-Protocol") !== TUNNEL_SUBPROTOCOL) {
        this.#sides.log("home.tunnel", { step: "refused", code: "subprotocol" });
        socket.accept();
        socket.close(NORMAL, "subprotocol");
        socket = null;
      }
    } catch {
      this.#sides.log("home.tunnel", { step: "unreachable" });
    }
    if (socket === null) {
      this.#phase = "idle";
      this.#later();
      return;
    }
    // A notice that came while the socket opened wins: the computer is going away.
    if (this.#held !== undefined) {
      socket.accept();
      socket.close(NORMAL, this.#held);
      this.#phase = "idle";
      return;
    }
    this.#adopt(socket);
  }

  #adopt(socket: WebSocket): void {
    socket.accept();
    this.#socket = socket;
    this.#heardAt = this.#sides.now();
    this.#drainsAt = 0;
    this.#helloTimer = setTimeout(() => {
      if (this.#socket === socket && this.#phase !== "open") {
        this.#sides.log("home.tunnel", { step: "hello_timeout" });
        this.#end(GOING, "hello_timeout");
      }
    }, HELLO_WAIT_MS);
    socket.addEventListener("message", (event) => {
      if (this.#socket !== socket) {
        return;
      }
      this.#heardAt = this.#sides.now();
      const data = event.data;
      const done = this.#order.then(() => (typeof data === "string" ? this.#text(data) : this.#binary(data)));
      this.#order = done.catch((error: unknown) => {
        this.#sides.log("home.tunnel", { step: "failed", code: error instanceof Error ? error.name : "unknown" });
      });
    });
    socket.addEventListener("close", () => {
      if (this.#socket === socket) {
        this.#gone();
      }
    });
    socket.addEventListener("error", () => {
      if (this.#socket === socket) {
        this.#gone();
      }
    });
  }

  async #text(text: string): Promise<void> {
    const checked = checkRelayFrame("to_home", this.#minor, text);
    if (!checked.ok) {
      // The runtime drops a relay frame it refuses and sends nothing back (rule 2).
      this.#sides.log("home.tunnel", { step: "dropped", code: checked.code });
      return;
    }
    const { frame } = checked;
    switch (frame.type) {
      case "relay_hello":
        await this.#hello(frame.minor, frame.challenge, frame.time);
        return;
      case "relay_welcome":
        this.#welcomed(frame);
        return;
      case "relay_error":
        this.#refused(frame.code);
        return;
      case "pong":
        this.#sides.pong(frame.at);
        return;
      case "heads_end":
        this.#headsEnded(frame.more);
        return;
      default:
        if (this.#phase === "open" || (this.#phase === "heads" && frame.type === "head")) {
          this.#headsFrom += frame.type === "head" ? 1 : 0;
          await this.#sides.frame(frame);
        }
        return;
    }
  }

  /** A data message (rule 9): workerd hands a client socket's binary message over as a `Blob`, a server socket's as an `ArrayBuffer`. */
  async #binary(data: ArrayBuffer | ArrayBufferView | Blob | string): Promise<void> {
    if (this.#phase !== "open" || typeof data === "string") {
      return;
    }
    const bytes = await bytesOf(data);
    const checked = checkDataMessage(bytes);
    if (checked.ok) {
      this.#sides.data(checked.kind, checked.number, checked.payload);
    } else {
      this.#sides.log("home.tunnel", { step: "dropped", code: checked.code });
    }
  }

  async #hello(minor: number, challenge: string, time: number): Promise<void> {
    if (this.#phase !== "opening") {
      return;
    }
    this.#phase = "hello";
    this.#minor = Math.min(minor, HOME_SPEC_MINOR);
    const headsOnly = this.#headsOnly;
    this.#headsOnly = undefined;
    if (headsOnly !== undefined && this.#minor >= BACK_MINOR) {
      // Asked to read the chain alone: no hello is made, and the tunnel ends once the relay sent it (`readHeads`).
      this.#phase = "heads";
      this.#headsFrom = headsOnly();
      this.send({ type: "heads_get", from: this.#headsFrom });
      return;
    }
    const bytes = decodeBase64url(challenge);
    const hello = bytes === undefined ? undefined : await this.#sides.hello(bytes, time);
    if (hello === undefined || ("heads" in hello && this.#minor < BACK_MINOR)) {
      this.#end(NORMAL, "no_hello");
      return;
    }
    if ("heads" in hello) {
      // No hello can be made: the chain that says why is read first, the keeper taking each head (rule 68), and the tunnel then ends. A read
      // asked for meanwhile is this one.
      this.#headsOnly = undefined;
      this.#phase = "heads";
      this.#headsFrom = hello.heads;
      this.send({ type: "heads_get", from: this.#headsFrom });
      return;
    }
    this.send({ type: "home_hello", minor: HOME_SPEC_MINOR, ...hello });
  }

  /**
   * The relay sent what it had of the chain from `from` (rule 68): the next page, or the end, which those waiting on it hear; a tunnel opened
   * to read it then ends, its heads with the keeper.
   */
  #headsEnded(more: boolean): void {
    if (this.#phase !== "heads" && this.#phase !== "open") {
      return;
    }
    if (more) {
      this.send({ type: "heads_get", from: this.#headsFrom });
      return;
    }
    for (const done of [...this.#headsWaiting]) {
      done(true);
    }
    if (this.#phase === "heads") {
      this.#sides.log("home.tunnel", { step: "heads_read" });
      this.#end(NORMAL, "heads_read");
    }
  }

  #welcomed(welcome: Welcome): void {
    if (this.#phase !== "hello") {
      return;
    }
    if (this.#helloTimer !== undefined) {
      clearTimeout(this.#helloTimer);
      this.#helloTimer = undefined;
    }
    this.#phase = "open";
    this.#minor = Math.min(welcome.minor, HOME_SPEC_MINOR);
    this.#failures = 0;
    this.#ping = setInterval(() => this.#tick(), PING_EVERY_MS);
    this.#sides.log("home.tunnel", { step: "open", minor: this.#minor, mailbox: welcome.mailbox });
    this.#sides.opened(welcome);
    // A read of the chain asked for while this tunnel said hello is made on it.
    const asked = this.#headsOnly;
    if (asked !== undefined) {
      this.#headsOnly = undefined;
      this.#headsFrom = asked();
      this.send({ type: "heads_get", from: this.#headsFrom });
    }
  }

  #refused(code: string): void {
    this.#sides.log("home.tunnel", { step: "relay_error", code });
    if ((HALTING as readonly string[]).includes(code)) {
      this.#held = code as HaltCode;
      this.#heldAt = this.#sides.now();
      // Ended first, so what the runtime does on hearing it (a read of the chain, `readHeads`) opens a tunnel of its own.
      this.#end(NORMAL, code);
      this.#sides.halted(code as HaltCode);
    }
  }

  /**
   * The ping, and the end of the tunnel if nothing, its pong or any other frame, comes within `PONG_WAIT_MS` of the ping's leaving, or if
   * nothing came for 75 seconds, which bounds a socket whose writes never leave (rule 8).
   */
  #tick(): void {
    const now = this.#sides.now();
    if (now - this.#heardAt >= QUIET_MS) {
      this.#sides.log("home.tunnel", { step: "quiet" });
      this.#end(GOING, "quiet");
      return;
    }
    const leavesAt = Math.max(this.#drainsAt, now);
    this.send({ type: "ping", at: now });
    // While an earlier ping is unanswered this one is behind it on the socket, and the earlier one's wait stands.
    if (this.#pongWait !== undefined && this.#heardAt < this.#pingedAt) {
      return;
    }
    if (this.#pongWait !== undefined) {
      clearTimeout(this.#pongWait);
    }
    const socket = this.#socket;
    this.#pingedAt = now;
    this.#pongWait = setTimeout(
      () => {
        this.#pongWait = undefined;
        if (this.#socket === socket && this.#phase === "open" && this.#heardAt < now) {
          this.#sides.log("home.tunnel", { step: "no_pong", silent_ms: this.#sides.now() - this.#heardAt });
          this.#end(GOING, "no_pong");
        }
      },
      leavesAt - now + PONG_WAIT_MS,
    );
  }

  #stopKeepalive(): void {
    if (this.#ping !== undefined) {
      clearInterval(this.#ping);
      this.#ping = undefined;
    }
    if (this.#pongWait !== undefined) {
      clearTimeout(this.#pongWait);
      this.#pongWait = undefined;
    }
  }

  /** Closes the socket, if any, and treats the tunnel as gone. */
  #end(code: number, reason: string): void {
    const socket = this.#socket;
    if (socket === undefined) {
      this.#phase = "idle";
      return;
    }
    try {
      socket.close(code, reason);
    } catch {
      // Closed already.
    }
    this.#gone();
  }

  /** The tunnel is gone: its timers stop, the runtime is told, and a new one is tried after the wait unless something holds it. */
  #gone(): void {
    const wasOpen = this.#phase === "open";
    this.#socket = undefined;
    this.#phase = "idle";
    this.#pace.clear();
    this.#stopKeepalive();
    if (this.#helloTimer !== undefined) {
      clearTimeout(this.#helloTimer);
      this.#helloTimer = undefined;
    }
    if (wasOpen) {
      this.#sides.log("home.tunnel", { step: "closed" });
      this.#sides.closed();
    }
    this.#later();
  }

  /** A new tunnel after the wait rule 8 gives, unless something holds it or one is waiting already. */
  #later(): void {
    if (this.#held !== undefined || this.#retry !== undefined) {
      return;
    }
    const wait = this.#sides.wait ?? backoff(this.#failures, this.#sides.random ?? Math.random);
    this.#failures += 1;
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      if (this.#held === undefined && this.#phase === "idle") {
        void this.#connect();
      }
    }, wait);
  }
}

/**
 * The wait before the next tunnel after `failures` failures in a row (rule 8): 0.5 seconds doubled for each, at most 30, with a quarter of it
 * at random added or taken away.
 */
export function backoff(failures: number, random: () => number): number {
  const base = Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(failures, 16));
  return Math.round(base * (0.75 + random() * 0.5));
}

/** A binary message's bytes, however the socket handed it over. */
async function bytesOf(data: ArrayBuffer | ArrayBufferView | Blob): Promise<Uint8Array> {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
