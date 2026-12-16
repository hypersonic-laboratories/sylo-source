// One WebSocket to your Sylo at a time, opened again after every close and waiting longer after each failure, as the terminal client's does. The
// token rides in a second offered subprotocol: the one header a browser's WebSocket lets a page set. Each attempt asks for a token afresh, since
// session tokens last minutes. Each attempt has a number, and only the latest one's token opens a socket: the app coming back to the front while a
// token is on its way, or a stop and a start before it comes, never leaves a second socket open beside the first.
//
// This is also the one place that knows whether the phone can reach its Sylo (`onLink`), which the header's "Offline" reads. Three things feed it
// and nothing else does: the open socket's own liveness (a ping asked after a second of silence while a message or a reply is awaited, or
// just after anything that gives a person reason to look, so a link that died without a close is found in seconds; at the keepalive's pace
// otherwise, so a phone's radio can rest), the edge's health
// check asked every second while the socket isn't open, and the platform's network events when there are
// any (`network`). The same facts end a wait: a network that comes back, or the app coming to the front, lets go of an attempt that hung while
// the network was away and connects at once, instead of waiting out its twenty seconds and the backoff after it.
import { decodeServerFrame, encodeClientFrame, type WireMessage } from "@sylo/protocol/client/codec";
import { type ClientFrame, PING_WIRE, PONG_WIRE, type ServerFrame } from "@sylo/protocol/client/frames";
import { type AskedSign, BARRIER_WIRE, type ChatEvent, type ChatSession, type Step } from "@sylo/protocol/client/session";

/** The data plane's frames from your Sylo (capability `data_plane`). */
export type DataServerFrame = Extract<ServerFrame, { type: "data_ok" | "data_refused" | "data_blocks" | "data_sessions" | "data_end" }>;

export const SUBPROTOCOL = "sylo";

/** What asking the edge's health check came to (./health.ts); `true` and `false` stand for `reached` and `failed`. */
export type ProbeResult = "reached" | "failed" | "timeout" | boolean;
const BEARER_PREFIX = "sylo.bearer.";
/** How long the device's key may take to sign a session before the connection goes on without it: a hung key must not hold the connection back for ever. */
const SIGN_WAIT_MS = 15_000;
const KEEPALIVE_MS = 30_000;
// How much silence on an open socket is asked about with a ping while the connection is keen (see `#isKeen`): the runtime answers it
// without waking your Sylo, so asking costs a few bytes, and a link that died without a close (Wi-Fi with no way out, a tunnel) is found in
// seconds, not at the next keepalive. A packet every second or so is what keeps a phone's cellular radio from ever resting, so it is asked
// this often only for a reason: with nothing awaited, the keepalive's pace is the pace.
const LIVENESS_MS = 1_200;
// How long the connection stays keen after anything that makes the link worth watching closely: a message written, the app brought to the
// front, a socket opened, the link said down or up again, the network changing. Alongside these it is keen while a message waits to be taken
// or a reply is being thought out or written (`#isKeen`). A phone has no network event, so a link that dies silently is found by asking: keenly while a person
// has reason to look, slowly otherwise.
const ALERT_MS = 20_000;
// How long a message waiting to be taken, a reply being thought out or a reply being written counts as a wait the person is watching, after the
// last thing your Sylo said: one that has gone quiet for longer (a message it never took, a turn that failed half-way, a turn waiting on the
// person's computer) is no reason to ask every second for as long as the socket lives.
const AWAIT_MS = 60_000;
// How long a ping may go unanswered before the connection counts as dead: the runtime answers it without waking your Sylo, so a live
// connection answers in well under a second, and a dead one (a phone that changed networks, or slept) is found in seconds, not minutes.
const PONG_WAIT_MS = 10_000;
// How long your Sylo may say nothing while it owes this connection something (a message to take, a reply under way, a task running) before the
// connection asks the object itself, with a barrier: the runtime answers a ping alone, so a socket the object no longer fed looked alive until replaced.
const OBJECT_SILENCE_MS = 15_000;
// How long a barrier may go unanswered: your Sylo answers it after the frames this connection sent before it, any of which may hold its queue a while.
const OBJECT_WAIT_MS = 20_000;
// The presences of a reply or a task under way: your Sylo owes the connection their end.
const WORKING: ReadonlySet<string> = new Set(["thinking", "working", "making"]);
// How long a ping may go unanswered before the link is said to be down (the header says Offline) while the socket is kept for the rest of
// its wait: a frame of any kind says the link is up again at once. The link's own pace sets it, as it does the wait (`#suspectWait`).
const SUSPECT_MS = 1_000;
// How often the edge's health check is asked while the socket isn't open, and how often once it has answered for a while: a refusing Sylo
// behind a working network is never asked faster than before, and a network that is away answers "no" at once on a phone and costs nothing.
const PROBE_MS = 1_000;
const PROBE_SETTLED_MS = 3_000;
// How often once the link is said down: a network that comes back is found within this, and the asking costs nothing while it is away.
const PROBE_DOWN_MS = 500;
const TIMEOUTS_BEFORE_DOWN = 2;
const PROBE_SETTLES_AFTER_MS = 30_000;
// A retry or a return to the front lets go of an attempt older than this and starts another: a token takes well under a second and an
// upgrade a little more, so what has taken longer was begun when the network was away. A network change lets go of any attempt.
const HUNG_ATTEMPT_MS = 3_000;
// While your Sylo is writing (a turn under way, or a reply's words coming), its frames come every few hundred milliseconds, and a socket that
// died with the network (a phone moving from Wi-Fi to cellular) says nothing at all: a reply would sit mid-sentence until the next check. A
// ping unanswered for long enough gives the socket up; the connection opens again and its sync carries the reply on from where it is (rules
// 20 to 23, 42). A ping is answered without waking your Sylo. How long it may go unanswered is the link's own pace, not a fixed cut:
// ANSWER_FACTOR times the slowest of its last ANSWERS_KEPT answers, never under PONG_FLOOR_MS nor over the idle wait. A link slow but alive is
// given time to answer; a socket given up this way counts as an answer as slow as its wait, so the next one is asked as patiently until it
// shows it answers quickly.
const PONG_FLOOR_MS = 3_000;
// The least a ping may go unanswered on the app's return from the background (`#quickWait`).
const QUICK_PONG_MS = 1_000;
const ANSWER_FACTOR = 4;
const SUSPECT_FACTOR = 2;
// The round trips an opening is worth, for a first guess at one.
const OPEN_ROUND_TRIPS = 3;
const SEED_MAX_MS = 750;
const ANSWERS_KEPT = 8;
// How often the connection looks for that silence, while there is reason to (`#armWatch`): a socket nobody waits on is left to the keepalive.
const WATCH_MS = 250;
// A timer that runs this much after it was due ran on a busy thread (a long render on a slow phone): a ping's answer may wait in the queue behind
// it, so the "down" or the giving up it would say waits one watch, once, for what was queued to be heard first.
const LATE_MS = 50;
// After each failed attempt, in milliseconds; a restart (1001) is retried within two seconds. Capped low: a Sylo back from a stall is found within seconds.
// Here only one socket is ever current, but on Android a socket let go of before it opened still waits natively until the edge cuts it (React
// Native's close() does nothing before open), so a Sylo that hangs upgrades can have two or three of a phone's waiting at once.
const BACKOFF_MS: readonly number[] = [500, 1000, 2000, 4000, 8000, 10_000];
// How long a socket's opening handshake may take before the attempt counts as failed: a phone's WebSocket waits on an upgrade with no limit
// of its own, and neither a retry nor a return to the front starts another attempt while one is under way.
const OPEN_WAIT_MS = 20_000;
// A restart (1001) every client of the edge may hear at once (a deploy): each comes back at its own moment within these, so the edge, and the
// backend for a web login's token, are not all asked in one instant.
const RESTART_DELAY_MS = 250;
const RESTART_SPREAD_MS = 1_750;
// The reasons the person's own Sylo gives a 1001 when it restarts for them alone (apps/edge/src/sylo.ts: it moved to their computer or back, took
// an import, was reset or deleted): its devices alone hear it, and the person waits on it, so it is reconnected after the restart's short pause.
const OWN_RESTARTS: ReadonlySet<string> = new Set(["moved", "back", "imported", "reset", "deleted"]);
const CLOSE_NORMAL = 1000;
const CLOSE_RESTARTING = 1001;
const CLOSE_ABNORMAL = 1006;
const OPEN = 1;
// A server frame is `{"v":1,"type":...`, so the data plane's are told by their start, with no parse of the others.
const DATA_PREFIX = '{"v":1,"type":"data_';
const DATA_TYPES = ["data_ok", "data_refused", "data_blocks", "data_sessions", "data_end"] as const;

/** The part of a WebSocket the connection uses: a browser's and React Native's both have it. */
export interface SocketLike {
  readonly readyState: number;
  readonly protocol: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code: number; readonly reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  /**
   * A socket to a relay that is open and waiting for the person's computer (core/home/transport.ts): its opening isn't given up on while it
   * waits, since the relay tells it when the computer comes back.
   */
  readonly waitsOnHome?: boolean;
  /**
   * A socket whose frames are sealed and carried to the person's computer (core/home/transport.ts): a ping through it travels there and back,
   * so it is asked about at the keepalive's own pace, not every second or so.
   */
  readonly routesViaHome?: boolean;
  /** A home channel whose channel proof proved this browser's companion already: its session opens at the first `welcome` (rule 968). */
  readonly provenByChannel?: boolean;
  /** For such a channel, the companion's grant, which its inner `hello` carries for the computer to check the proof with (rule 979). */
  readonly channelGrant?: string | undefined;
  send(data: string): void;
  close(code?: number): void;
}

export type SocketFactory = (url: string, protocols: string[]) => SocketLike;

/**
 * Why a token can't be had, where asking again won't help until something changes: the person is signed out; has no Sylo yet; signed in
 * naming no device, or another, so must sign in again to start the account here; or this phone couldn't make its device, for want of a
 * screen lock, for secure hardware to keep its keys in, or for a key failure.
 */
export type NoCredentialsReason = "signed_out" | "no_account" | "sign_in_again" | "no_screen_lock" | "no_secure_hardware" | "no_keys";

/** A token can't be had, and asking again won't help until something changes (`NoCredentialsReason`). */
export class NoCredentials extends Error {
  override readonly name = "NoCredentials";
  readonly reason: NoCredentialsReason;
  constructor(reason: NoCredentialsReason) {
    super(reason);
    this.reason = reason;
  }
}

export type ConnectionStatus =
  | { readonly kind: "connecting"; readonly attempt: number }
  | { readonly kind: "retrying"; readonly attempt: number; readonly delayMs: number; readonly wasOpened: boolean }
  | { readonly kind: "no_credentials"; readonly reason: NoCredentials["reason"] }
  /** The server answered with another subprotocol: it isn't your Sylo's edge. */
  | { readonly kind: "wrong_protocol" }
  | { readonly kind: "stopped" };

/**
 * Hears what the connection did, for the app's own log: each socket opened and closed, each frame received with what the session made of it,
 * and each frame sent. What it keeps of them is its own business; the connection waits on none of it.
 */
export interface ConnectionObserver {
  opened(): void;
  /** `byApp`: the app let go of it (stopped, or given up on as dead); otherwise your Sylo or the network closed it. */
  closed(code: number, how: { readonly wasOpened: boolean; readonly byApp: boolean }): void;
  wrongProtocol(): void;
  noCredentials(reason: NoCredentials["reason"]): void;
  /** The latest attempt gave up waiting for its token or for its socket to open, or the open socket's ping or barrier went unanswered. */
  timedOut(stage: "token" | "open" | "pong" | "barrier"): void;
  received(message: WireMessage, events: readonly ChatEvent[]): void;
  sent(frame: string): void;
}

/** The platform's word on the network: called with whether it is up each time that changes. Returns what stops listening. */
export interface NetworkEvents {
  subscribe(listener: (isOnline: boolean) => void): () => void;
}

/**
 * A pinned install's token for one attempt, with its own proof's word (client protocol, rule 1168): whether the proof of the server asked just before
 * this socket says it is a proven connection. It goes with that attempt alone, to the hello of the socket it opens.
 */
export interface ProvingToken {
  readonly token: string;
  readonly proves: boolean;
}

export interface ConnectionOptions {
  readonly url: string;
  readonly token: () => Promise<string | ProvingToken>;
  /**
   * A token already in hand, valid for more than a minute (never one that waits or renews): an attempt that is given one opens its socket in the
   * same turn, instead of after a promise chain a busy thread may run late. None sends the attempt to `token` as ever.
   */
  readonly heldToken?: () => string | undefined;
  /**
   * A token the edge may have refused: its socket to the edge closed before it opened though the edge's health check had just answered (a WebSocket
   * can't say why it closed). Its source lets it go and the next attempt asks for a new one; told at most once until a socket opens (`#closedUnopened`).
   */
  readonly tokenFailed?: (token: string) => void;
  readonly session: ChatSession;
  readonly onStep: (step: Step) => void;
  /** Whether the connection speaks `data_plane` now (its welcome settled it): read for each message, so a socket that did not say it is read as ever. */
  readonly speaksData?: () => boolean;
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly socket?: SocketFactory;
  readonly random?: () => number;
  /** How often an idle connection is pinged as a backstop; silence for twice this long counts as a dead connection. */
  readonly keepaliveMs?: number;
  /** How much silence on an open socket is asked about with a ping. */
  readonly livenessMs?: number;
  /** The longest a ping may go unheard of before the connection counts as dead. */
  readonly pongWaitMs?: number;
  /** The shortest it may: the floor of the link's own pace. */
  readonly pongFloorMs?: number;
  /** How long a ping may go unheard of before the link is said to be down (`onLink`). */
  readonly suspectMs?: number;
  /**
   * Whether the edge can be reached at all, whatever it says: true for a reply, false for no network or no answer in time. Asked while the
   * socket isn't open (core/chat/health.ts); without it only the platform's events and the socket's own liveness tell.
   */
  readonly probe?: () => Promise<ProbeResult>;
  readonly probeMs?: number;
  /** The platform's network events (NetInfo on a phone that has it, `online` and `offline` on the web), when there are any. */
  readonly network?: NetworkEvents;
  /** The phone can't reach its Sylo (true), or can again (false): what the header's "Offline" reads. */
  readonly onLink?: (isDown: boolean) => void;
  /** How long a socket may take to open before the attempt counts as failed. */
  readonly openWaitMs?: number;
  readonly backoffMs?: readonly number[];
  readonly observer?: ConnectionObserver;
  /** Marks the steps of the way to a welcome (`chat:token` or `chat:token:held`, `chat:socket`, `welcome:heard`), content-free, for the phone harness (core/browser/live-trace.ts). */
  readonly trace?: (mark: string) => void;
}

export class Connection {
  readonly #options: ConnectionOptions;
  readonly #session: ChatSession;
  readonly #socketFactory: SocketFactory;
  readonly #keepaliveMs: number;
  readonly #livenessMs: number;
  readonly #pongWaitMs: number;
  readonly #pongFloorMs: number;
  readonly #suspectMs: number;
  readonly #probeMs: number;
  readonly #openWaitMs: number;
  readonly #backoffMs: readonly number[];
  readonly #random: () => number;
  readonly #observer: ConnectionObserver | undefined;
  #socket: SocketLike | undefined;
  #failures = 0;
  #lastHeardAt = 0;
  /** The latest socket has opened (it may not have its `welcome` yet): what a network change asks about instead of letting go of. */
  #isSocketOpened: boolean = false;
  /** Whether the phone can't reach its Sylo, as `onLink` last said. */
  #isLinkDown: boolean = false;
  /** When the latest attempt began: one that has hung for long is let go of by a retry. */
  #attemptAt = 0;
  #probeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Counts the waits for the edge, so an answer that comes after its wait ended says nothing of the next. */
  #probeWait = 0;
  /** A health check in this wait found no edge: the next that finds one means the network came back. */
  #wasUnreachable: boolean = false;
  /** The health checks in a row that timed out. */
  #timeouts = 0;
  #waitSince = 0;
  #isProbing: boolean = false;
  #unnetwork: (() => void) | undefined;
  /** When the ping now out was asked, to time its answer. */
  #pingAt: number | undefined;
  /** When your Sylo's object last showed it takes this socket's frames: anything it said, or the answer to a barrier. */
  #objectHeardAt = 0;
  /** The pongs still owed before the barrier out is answered: the ping's ahead of it, then its own. 0 with no barrier out. */
  #barrierPongs = 0;
  #barrierTimer: ReturnType<typeof setTimeout> | undefined;
  /** How long the latest pings took to be answered (ms), across sockets, and the waits of those given up on: the link's pace. */
  readonly #answers: number[] = [];
  /** How long the latest answers really took (ms), across sockets: what the link's "down" is judged by. */
  readonly #measured: number[] = [];
  /** A first guess at an answer from how long the first socket took to open, until a ping has really been answered. */
  #seedMs = 0;
  /** Counts the frames heard on the current socket: a ping is answered once any comes after it. */
  #heard = 0;
  #pongTimer: ReturnType<typeof setTimeout> | undefined;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** Gives up on the latest attempt's opening handshake once it has taken too long. */
  #openTimer: ReturnType<typeof setTimeout> | undefined;
  #keepaliveTimer: ReturnType<typeof setInterval> | undefined;
  /** Until when the connection asks keenly (`ALERT_MS`), as a time. */
  #alertUntil = 0;
  /** When your Sylo last said anything but the answer to a ping. */
  #spokeAt = 0;
  #watchTimer: ReturnType<typeof setInterval> | undefined;
  /** When the watch last looked: a look much later than its pace ran on a busy thread. */
  #watchedAt = 0;
  /** The ping out has had its "down" put off once, for a look that ran late. */
  #putOff: boolean = false;
  /** The thread was seen busy (a look or the ping's timer ran late) while the ping out waited: its answer is no measure of the link's pace. */
  #sawBusy: boolean = false;
  #isStopped: boolean = false;
  /** Counts the attempts begun, and each stop: a token or a socket from any attempt but the latest is let go. */
  #attempt = 0;
  /** The latest attempt is waiting for its token: it has no socket yet, and another would only open a second. */
  #isAsking: boolean = false;
  /** The edge's health check reached it since a socket last closed before it opened, with nothing since saying the link went. */
  #reachedSinceUnopened: boolean = false;
  /** A token was handed back since a socket last opened. */
  #handedBack: boolean = false;

  constructor(options: ConnectionOptions) {
    this.#options = options;
    this.#session = options.session;
    this.#socketFactory = options.socket ?? platformSocket;
    this.#keepaliveMs = options.keepaliveMs ?? KEEPALIVE_MS;
    this.#livenessMs = options.livenessMs ?? LIVENESS_MS;
    this.#pongWaitMs = options.pongWaitMs ?? PONG_WAIT_MS;
    this.#pongFloorMs = Math.min(this.#pongWaitMs, options.pongFloorMs ?? PONG_FLOOR_MS);
    this.#suspectMs = options.suspectMs ?? SUSPECT_MS;
    this.#probeMs = options.probeMs ?? PROBE_MS;
    this.#openWaitMs = options.openWaitMs ?? OPEN_WAIT_MS;
    this.#backoffMs = options.backoffMs ?? BACKOFF_MS;
    this.#random = options.random ?? (() => 0.5);
    this.#observer = options.observer;
  }

  /**
   * The data plane (capability `data_plane`) rides this socket but is not the chat's: its JSON frames and binary parts go to these listeners and never
   * reach the session, so they write no chat state and wake no snapshot listener.
   */
  readonly #dataFrames = new Set<(frame: DataServerFrame) => void>();
  readonly #dataParts = new Set<(data: Uint8Array) => void>();

  onDataFrame(listener: (frame: DataServerFrame) => void): () => void {
    this.#dataFrames.add(listener);
    return () => this.#dataFrames.delete(listener);
  }

  onDataPart(listener: (data: Uint8Array) => void): () => void {
    this.#dataParts.add(listener);
    return () => this.#dataParts.delete(listener);
  }

  /** When anything (a pong too) was last heard on the socket, in ms since the epoch; 0 before any. */
  get heardAt(): number {
    return this.#lastHeardAt;
  }

  /** Sends one data-plane frame now; false when the socket is not open or the frame is not one the connection may send. */
  sendData(frame: ClientFrame): boolean {
    const socket = this.#socket;
    if (this.#options.speaksData?.() !== true || socket?.readyState !== OPEN) {
      return false;
    }
    try {
      socket.send(encodeClientFrame(frame));
    } catch {
      return false;
    }
    return true;
  }

  /** Hands a data-plane message to its listeners; false when it is not one (or the connection did not say `data_plane`), so the session reads it as ever. */
  #takeData(data: unknown, speaksData: boolean): boolean {
    if (!speaksData) {
      return false;
    }
    if (typeof data === "string") {
      if (!data.startsWith(DATA_PREFIX)) {
        return false;
      }
      const decoded = decodeServerFrame(data);
      if (decoded.ok && (DATA_TYPES as readonly string[]).includes(decoded.frame.type)) {
        for (const listener of [...this.#dataFrames]) {
          listener(decoded.frame as DataServerFrame);
        }
      }
      return true;
    }
    let bytes: Uint8Array | undefined;
    if (data instanceof ArrayBuffer) {
      bytes = new Uint8Array(data);
    } else if (ArrayBuffer.isView(data)) {
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    if (bytes === undefined) {
      return false;
    }
    for (const listener of [...this.#dataParts]) {
      listener(bytes);
    }
    return true;
  }

  /** Connects, unless a socket is open or on its way already: started twice, it still opens one. */
  start(): void {
    if (!this.#isStopped && (this.#socket !== undefined || this.#isAsking)) {
      return;
    }
    this.#isStopped = false;
    this.#unnetwork ??= this.#options.network?.subscribe((isOnline) => this.#networkChanged(isOnline));
    this.#connect();
  }

  /** Sends what a step asks for and hands it on. Everything the session produces goes through here. */
  apply(step: Step): void {
    const socket = this.#socket;
    let isAsking = false;
    for (const frame of step.frames) {
      if (socket?.readyState === OPEN) {
        socket.send(frame);
        this.#observer?.sent(frame);
        isAsking ||= frame !== PING_WIRE && frame !== BARRIER_WIRE;
      }
    }
    // A companion's first welcome tells no `welcome`, only its challenge: one refused before its proof opened it waits longer each time.
    if (step.events.some((event) => event.kind === "welcome")) {
      this.#failures = 0;
    }
    try {
      this.#options.onStep(step);
    } finally {
      // the session has moved past this step whatever its hearer did: what the step asks of the connection (a signature, a reconnect) still starts
      this.#followUp(step, socket, isAsking);
    }
  }

  /** What a step asks of the connection once it is handed on: the device's signatures, a stop or a reconnect, a closer watch while a message waits. */
  #followUp(step: Step, socket: SocketLike | undefined, isAsking: boolean): void {
    for (const asked of step.signing ?? []) {
      this.#awaitSigned(asked);
    }
    // A newer protocol, a companion's login ended or this device removed: connecting again would only be refused. A pinned server that didn't prove the
    // connection's welcome is never connected to unproven (client protocol, rule 1169): the socket closes, and nothing reconnects until a start.
    if (this.#session.isOutdated || this.#session.hasEnded || this.#session.serverUnproven !== undefined) {
      this.stop();
    } else if (step.shouldReconnect) {
      this.#abandon();
    } else if (isAsking && this.#session.pending.length > 0) {
      // a message was written and its answer is waited on: a link that is dead says so now, not at the next keepalive, and the minute after
      // the person has acted is watched closely even once the message is taken
      this.#beKeen();
      if (this.#socket === socket && this.#canWatch() && Date.now() - this.#lastHeardAt >= this.#livenessMs) {
        this.#askAboutSocket();
      }
    }
  }

  /**
   * The device's key signs off this thread: its answer goes back to the session, which sends it only if this connection and activation key are
   * still current. One that fails, or never answers within `SIGN_WAIT_MS`, is told as a signature the device wouldn't make, so what waited behind
   * it goes (and the next connection signs again).
   */
  #awaitSigned(asked: AskedSign): void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const given = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), SIGN_WAIT_MS);
    });
    void Promise.race([asked.pending.catch(() => undefined), given]).then((frame) => {
      clearTimeout(timer);
      this.apply(this.#session.signed(asked.token, frame));
    });
  }

  stop(): void {
    this.#isStopped = true;
    this.#reachedSinceUnopened = false;
    // a token still on its way belongs to an attempt that is over
    this.#attempt += 1;
    this.#isAsking = false;
    clearTimeout(this.#retryTimer);
    clearTimeout(this.#openTimer);
    clearInterval(this.#keepaliveTimer);
    this.#disarmWatch();
    this.#stopWaiting();
    this.#objectHeard();
    this.#stopProbing();
    this.#unnetwork?.();
    this.#unnetwork = undefined;
    this.#isSocketOpened = false;
    const socket = this.#socket;
    this.#socket = undefined;
    socket?.close(CLOSE_NORMAL);
    if (socket !== undefined) {
      this.#observer?.closed(CLOSE_NORMAL, { wasOpened: true, byApp: true });
      this.apply(this.#session.disconnected());
    }
    this.#setLink(false);
    this.#options.onStatus({ kind: "stopped" });
  }

  /** Lets go of the current socket and connects again after the backoff, as after a failed attempt: a companion that couldn't prove itself. */
  restart(): void {
    this.#abandon();
  }

  /**
   * Connects again now, without waiting out the backoff: when the app comes back to the foreground or a message is written. An attempt
   * under way is left to finish, unless it has hung for long (`HUNG_ATTEMPT_MS`): begun while the network was away, it would wait out its
   * twenty seconds, and nothing but this would end it. An open connection is asked whether it is still there, since one that went quiet while
   * the phone slept or changed networks says nothing until a ping goes unheard.
   */
  retryNow(quick = false): void {
    if (this.#isStopped) {
      return;
    }
    this.#beKeen();
    if (this.#isAsking || (this.#socket !== undefined && !this.#isSocketOpened)) {
      // a relay socket waiting for the person's computer is no attempt gone wrong: only a network that returns lets go of it
      if (this.#socket?.waitsOnHome !== true && Date.now() - this.#attemptAt >= HUNG_ATTEMPT_MS) {
        this.#reconnectNow(false);
      }
    } else if (this.#socket === undefined) {
      this.#connect();
    } else if (this.#session.isOpen) {
      this.#askAboutSocket(quick);
    }
  }

  /**
   * The network is not the one the latest attempt began on: a return, or a change of network. Whatever attempt is under way is let go of, its
   * late token or upgrade dropped, and another begins now. An open connection is only asked whether it is still there.
   */
  #reconnectNow(isNetworkChange: boolean): void {
    if (this.#isStopped) {
      return;
    }
    if (this.#isSocketOpened && this.#socket !== undefined) {
      // a network that returns is asked about as quickly as the app's return to the front: the socket may have died in the outage without a close, and the
      // idle wait would only give it up seconds after the link is back
      this.#askAboutSocket(isNetworkChange);
      return;
    }
    this.#letGoOfAttempt();
    if (isNetworkChange) {
      // a new network starts the backoff afresh, and the attempts that failed on the old one no longer say the phone is offline
      this.#failures = 0;
    }
    this.#connect();
  }

  /** Asks an open socket whether it is still there, unless a ping is out already: asked again, its wait would only start over. */
  #askAboutSocket(quick = false): void {
    // during the sync the session's own barrier is the ping out, and a sealed Sylo may be unsealing: nothing to ask that a wait would not spoil.
    // A barrier out is its own question, with its own wait
    if (this.#pongTimer === undefined && this.#barrierPongs === 0 && !this.#session.isSyncing) {
      this.#ping(quick ? this.#quickWait() : this.#pongWait(), this.#owedBySilentObject());
    }
  }

  /**
   * How long a ping may go unanswered when the app has just come back from the background, where the system may have taken the socket without a word: a
   * live connection answers in well under a second, and a view is served on that connection alone, so a dead one is given up on as soon as the link's own
   * pace allows, not after the floor of an idle check.
   */
  #quickWait(): number {
    const slowest = Math.max(0, ...this.#answers);
    return Math.min(this.#pongWait(), Math.max(QUICK_PONG_MS, ANSWER_FACTOR * slowest));
  }

  #letGoOfAttempt(): void {
    this.#attempt += 1;
    this.#isAsking = false;
    clearTimeout(this.#openTimer);
    clearTimeout(this.#retryTimer);
    const socket = this.#socket;
    if (socket !== undefined && !this.#isSocketOpened) {
      this.#socket = undefined;
      socket.close(CLOSE_NORMAL);
      this.#observer?.closed(CLOSE_ABNORMAL, { wasOpened: false, byApp: true });
    }
  }

  #networkChanged(isOnline: boolean): void {
    if (this.#isStopped) {
      return;
    }
    this.#beKeen();
    if (isOnline) {
      this.#reconnectNow(true);
      return;
    }
    // no network at all: said at once, and an open socket is asked about now, since the platform may not close it for a long while
    this.#setLink(true);
    if (this.#isSocketOpened && this.#socket !== undefined) {
      this.#askAboutSocket();
    }
  }

  #setLink(isDown: boolean): void {
    if (isDown) {
      this.#reachedSinceUnopened = false;
    }
    if (this.#isLinkDown !== isDown) {
      this.#isLinkDown = isDown;
      // a link that has just been lost or found is the one to watch closely
      this.#beKeen();
      this.#options.onLink?.(isDown);
    }
  }

  /**
   * Asks the edge's health check while the socket isn't open, to learn whether the phone reaches it at all: no answer says the link is down
   * (the header says Offline whatever the attempts are doing), and an answer after none says the network is back, so the connection opens
   * at once. An edge that answered all along says the failure was something else, and nothing is changed: a refusing Sylo is never asked faster.
   */
  #startProbing(firstMs: number): void {
    if (this.#options.probe === undefined || this.#probeTimer !== undefined || this.#isProbing || this.#isStopped) {
      return;
    }
    this.#probeWait += 1;
    this.#wasUnreachable = false;
    this.#timeouts = 0;
    this.#waitSince = Date.now();
    this.#probeTimer = setTimeout(() => this.#probe(), firstMs);
  }

  #stopProbing(): void {
    clearTimeout(this.#probeTimer);
    this.#probeTimer = undefined;
    // an answer on its way belongs to a wait that is over
    this.#probeWait += 1;
    this.#isProbing = false;
  }

  #probe(): void {
    this.#probeTimer = undefined;
    const probe = this.#options.probe;
    if (probe === undefined || this.#isStopped) {
      return;
    }
    const wait = this.#probeWait;
    this.#isProbing = true;
    probe().then(
      (result) => this.#probed(wait, result),
      () => this.#probed(wait, "failed"),
    );
  }

  /**
   * One health check's answer. A request that fails at once says there is no network; one that times out may only be a slow cold connection
   * (DNS, TCP and TLS on a weak link), so it says so only when two in a row do. An answer after the link was said down means the network is back.
   */
  #probed(wait: number, result: ProbeResult): void {
    if (wait !== this.#probeWait || this.#isStopped) {
      return;
    }
    this.#isProbing = false;
    const reached = result === "reached" || result === true;
    if (reached) {
      this.#reached();
    } else {
      this.#unreached(result === "timeout");
    }
    // reconnecting may have opened the socket already, or ended the wait
    if (wait === this.#probeWait && this.#probeTimer === undefined) {
      const settled = reached && Date.now() - this.#waitSince >= PROBE_SETTLES_AFTER_MS;
      this.#probeTimer = setTimeout(() => this.#probe(), this.#isLinkDown ? Math.min(PROBE_DOWN_MS, this.#probeMs) : this.#probeEvery(settled));
    }
  }

  /** How long to the next health check while the link is up: a refusing Sylo behind a working network is asked slowly once it has been a while. */
  #probeEvery(isSettled: boolean): number {
    return isSettled ? PROBE_SETTLED_MS : this.#probeMs;
  }

  #reached(): void {
    this.#reachedSinceUnopened = true;
    this.#timeouts = 0;
    this.#setLink(false);
    if (this.#wasUnreachable) {
      this.#wasUnreachable = false;
      this.#reconnectNow(true);
    }
  }

  #unreached(isTimeout: boolean): void {
    this.#reachedSinceUnopened = false;
    this.#timeouts = isTimeout ? this.#timeouts + 1 : TIMEOUTS_BEFORE_DOWN;
    if (this.#timeouts >= TIMEOUTS_BEFORE_DOWN) {
      this.#wasUnreachable = true;
      this.#setLink(true);
    }
  }

  #connect(): void {
    clearTimeout(this.#retryTimer);
    this.#attempt += 1;
    const attempt = this.#attempt;
    const isLatest = (): boolean => attempt === this.#attempt && !this.#isStopped;
    this.#isAsking = true;
    this.#attemptAt = Date.now();
    // a first attempt is given a few seconds before it is doubted: a slow network's first requests would otherwise say "offline" of a phone
    // that is only slow to start; a socket lost while open is doubted at once (`#closed`)
    this.#startProbing(3 * this.#probeMs);
    this.#options.onStatus({ kind: "connecting", attempt: this.#failures + 1 });
    const held = this.#options.heldToken?.();
    if (held !== undefined) {
      this.#isAsking = false;
      this.#options.trace?.("chat:token:held");
      try {
        this.#open(held);
      } catch {
        // a socket that can't be made at all (the platform refused the address) is an attempt that failed, as a late token's would be
        this.#retry(false);
      }
      return;
    }
    // A token request cut off with the network can wait with no end of its own (a phone's HTTP has no timeout), and while it waits neither
    // a retry nor a return to the front starts another attempt: given up on after the opening's own wait, its late answer let go.
    this.#openTimer = setTimeout(() => {
      if (isLatest() && this.#isAsking) {
        this.#attempt += 1;
        this.#isAsking = false;
        this.#observer?.timedOut("token");
        this.#retry(false);
      }
    }, this.#openWaitMs);
    this.#options.token().then(
      (given) => {
        if (isLatest()) {
          clearTimeout(this.#openTimer);
          this.#isAsking = false;
          this.#options.trace?.("chat:token");
          this.#open(typeof given === "string" ? given : given.token, typeof given !== "string" && given.proves);
        }
      },
      (error: unknown) => {
        if (!isLatest()) {
          return;
        }
        clearTimeout(this.#openTimer);
        this.#isAsking = false;
        if (error instanceof NoCredentials) {
          this.#isStopped = true;
          this.#stopProbing();
          this.#observer?.noCredentials(error.reason);
          this.#options.onStatus({ kind: "no_credentials", reason: error.reason });
          return;
        }
        this.#retry(false);
      },
    );
  }

  #open(token: string, proves = false): void {
    const socket = this.#socketFactory(this.#options.url, [SUBPROTOCOL, `${BEARER_PREFIX}${token}`]);
    this.#socket = socket;
    const startedAt = Date.now();
    let isOpened = false;
    const giveUp = () => {
      if (socket !== this.#socket || isOpened) {
        return;
      }
      if (socket.waitsOnHome === true) {
        this.#openTimer = setTimeout(giveUp, this.#openWaitMs);
        return;
      }
      this.#socket = undefined;
      this.#isSocketOpened = false;
      socket.close(CLOSE_NORMAL);
      this.#observer?.timedOut("open");
      this.#observer?.closed(CLOSE_ABNORMAL, { wasOpened: false, byApp: true });
      this.#closed(CLOSE_ABNORMAL, false);
    };
    this.#openTimer = setTimeout(giveUp, this.#openWaitMs);
    socket.onopen = () => {
      if (socket !== this.#socket) {
        // one the connection already let go of, which opened anyway: closed, so no second connection stays open beside the current one
        socket.close(CLOSE_NORMAL);
        return;
      }
      clearTimeout(this.#openTimer);
      isOpened = true;
      this.#isSocketOpened = true;
      // a streak of failed openings is over: what the health check said during it says nothing of the next
      this.#handedBack = false;
      this.#reachedSinceUnopened = false;
      // how long the opening took says how fast the link is, before any ping has (the upgrade is a few round trips and a handshake): a slow
      // first ping isn't "down" of a link that is only slow
      if (this.#measured.length === 0) {
        this.#seedMs = Math.min(SEED_MAX_MS, (Date.now() - startedAt) / OPEN_ROUND_TRIPS);
      }
      this.#stopProbing();
      this.#setLink(false);
      if (socket.protocol !== SUBPROTOCOL) {
        this.#observer?.wrongProtocol();
        this.stop();
        this.#options.onStatus({ kind: "wrong_protocol" });
        return;
      }
      this.#observer?.opened();
      this.#options.trace?.("chat:socket");
      this.#lastHeardAt = Date.now();
      this.#objectHeardAt = this.#lastHeardAt;
      this.#beKeen();
      this.#keepaliveTimer = setInterval(() => this.#tick(), this.#keepaliveMs);
      this.#armWatch();
      const grant = socket.channelGrant;
      const channel = socket.provenByChannel === true ? { proven: true as const, ...(grant === undefined ? {} : { grant }) } : {};
      this.apply(this.#session.connected(proves ? { ...channel, serverProof: true } : channel));
    };
    socket.onmessage = (event) => {
      if (socket === this.#socket) {
        this.#lastHeardAt = Date.now();
        this.#heard += 1;
        this.#fromObject(event.data !== PONG_WIRE);
        // a frame of any kind says the link is up
        this.#setLink(false);
        // anything heard answers the ping that is out: its wait is over, so the next silence is asked about afresh
        this.#timeAnswer();
        this.#stopWaiting();
        if (this.#takeData(event.data, this.#options.speaksData?.() === true)) {
          this.#armWatch();
          return;
        }
        const message = wireOf(event.data);
        const step = this.#session.received(message);
        this.#observer?.received(message, step.events);
        // (the welcome is heard here; the sync that comes with it is applied below, and `welcome` is marked when that is done)
        if (this.#options.trace !== undefined && step.events.some((e) => e.kind === "welcome")) {
          this.#options.trace("welcome:heard");
        }
        this.apply(step);
        // a frame that leaves a message waiting, a turn under way or a reply being written is a wait to watch (`#isKeen`)
        this.#armWatch();
      }
    };
    socket.onclose = (event) => {
      if (socket === this.#socket) {
        this.#socket = undefined;
        this.#observer?.closed(event.code, { wasOpened: isOpened, byApp: false });
        if (!isOpened) {
          this.#closedUnopened(token, socket, event.code);
        }
        this.#closed(event.code, isOpened, event.reason);
      }
    };
  }

  /**
   * A socket closed before it opened. The edge may have refused its token, but a WebSocket can't say why, and a phone hears of no network change:
   * the token is suspect only on a socket of the edge's own (one to the person's computer closes for reasons of its own), when the edge's health
   * check reached it since the last such close, and once until a socket opens. So a network that is away costs the backend no token request, and
   * an edge that refuses everyone one per client.
   */
  #closedUnopened(token: string, socket: SocketLike, code: number): void {
    const isSuspect = this.#reachedSinceUnopened && !this.#handedBack && code === CLOSE_ABNORMAL && socket.routesViaHome !== true;
    this.#reachedSinceUnopened = false;
    if (isSuspect) {
      this.#handedBack = true;
      this.#options.tokenFailed?.(token);
    }
  }

  #closed(code: number, wasOpened: boolean, reason?: string): void {
    this.#isSocketOpened = false;
    this.#objectHeard();
    clearTimeout(this.#openTimer);
    clearInterval(this.#keepaliveTimer);
    this.#disarmWatch();
    this.#stopWaiting();
    this.apply(this.#session.disconnected());
    if (this.#isStopped) {
      return;
    }
    // a socket lost is asked about at once (a phone whose network went away fails the request at once), a restart's after a few seconds: its
    // reconnect is a cold one
    this.#startProbing(code === CLOSE_RESTARTING ? 3 * this.#probeMs : 0);
    if (wasOpened && code === CLOSE_RESTARTING) {
      this.#failures += 1;
      const delayMs = OWN_RESTARTS.has(reason ?? "") ? RESTART_DELAY_MS : Math.round(RESTART_DELAY_MS + RESTART_SPREAD_MS * this.#random());
      this.#options.onStatus({ kind: "retrying", attempt: this.#failures, delayMs, wasOpened });
      this.#retryTimer = setTimeout(() => this.#connect(), delayMs);
      return;
    }
    this.#retry(wasOpened);
  }

  #retry(wasOpened: boolean): void {
    const base = this.#backoffMs[Math.min(this.#failures, this.#backoffMs.length - 1)] ?? 0;
    const delayMs = Math.round(base * (0.8 + 0.4 * this.#random()));
    this.#failures += 1;
    this.#options.onStatus({ kind: "retrying", attempt: this.#failures, delayMs, wasOpened });
    this.#retryTimer = setTimeout(() => this.#connect(), delayMs);
  }

  #tick(): void {
    if (Date.now() - this.#lastHeardAt > 2 * this.#keepaliveMs) {
      this.#abandon();
    } else if (this.#pongTimer === undefined && this.#barrierPongs === 0) {
      // a ping already out keeps its own wait: a longer one would only put off finding a dead socket
      this.#ping(this.#session.isSyncing ? this.#pongWaitMs : this.#pongWait(), this.#canWatch() && this.#owedBySilentObject());
    }
  }

  /**
   * How long a ping may go unanswered now: the link's own pace (ANSWER_FACTOR times the slowest of its last answers), never under the floor
   * nor over the idle wait.
   */
  #pongWait(): number {
    const slowest = Math.max(0, ...this.#answers);
    return Math.min(this.#pongWaitMs, Math.max(this.#pongFloorMs, ANSWER_FACTOR * slowest));
  }

  /** How long a ping may go unanswered before the link is said to be down: the link's pace again, and never past the wait for giving up. */
  #suspectWait(): number {
    const slowest = Math.max(this.#seedMs, ...this.#measured);
    return Math.min(this.#pongWait(), Math.max(this.#suspectMs, SUSPECT_FACTOR * slowest));
  }

  /**
   * Times the answer to the ping out as the link's pace, unless it waited out a busy thread or the app's time away (a look or the ping's timer
   * ran late, or this answer comes long after the last look): kept, that wait would slow the next ones, and a real cut be found late.
   */
  #timeAnswer(): void {
    const isLate = this.#sawBusy || (this.#watchTimer !== undefined && this.#lastHeardAt - this.#watchedAt > WATCH_MS + LATE_MS);
    if (this.#pingAt !== undefined && !isLate) {
      this.#answered(this.#lastHeardAt - this.#pingAt);
    }
  }

  /** A ping answered, or a socket opened, in `ms`: the link's pace. A ping given up on counts as an answer as slow as its wait, for the wait alone. */
  #answered(ms: number, isMeasured: boolean = true): void {
    this.#answers.push(ms);
    if (this.#answers.length > ANSWERS_KEPT) {
      this.#answers.shift();
    }
    if (isMeasured) {
      this.#seedMs = 0;
      this.#measured.push(ms);
      if (this.#measured.length > ANSWERS_KEPT) {
        this.#measured.shift();
      }
    }
  }

  #beKeen(): void {
    this.#alertUntil = Date.now() + ALERT_MS;
    this.#armWatch();
  }

  /**
   * Starts the watch (`WATCH_MS`) on an open socket when it has something to do: while the connection is keen or a ping is out. One interval at most.
   * Idle, nothing runs between the keepalive's ticks: the watch stops itself (`#watch`) and is started again by whatever makes the link worth watching
   * (`#beKeen`: a message written, a return to the front, a link change; a frame that leaves a wait; a ping sent).
   */
  #armWatch(): void {
    if (this.#watchTimer !== undefined || this.#isStopped || !this.#isSocketOpened || this.#socket === undefined) {
      return;
    }
    if (this.#pongTimer !== undefined || this.#isKeen()) {
      this.#watchedAt = Date.now();
      this.#watchTimer = setInterval(() => this.#watch(), WATCH_MS);
    }
  }

  #disarmWatch(): void {
    clearInterval(this.#watchTimer);
    this.#watchTimer = undefined;
  }

  /**
   * Whether the link is worth asking about every second or so: a short while after any of what `ALERT_MS` lists, while the link is said down,
   * or while a message waits to be taken or a reply is thought out or written and your Sylo has spoken within `AWAIT_MS`. A frame your Sylo
   * sends on its own account is no reason: it may come every few seconds for no one to wait on. Otherwise the keepalive's pace is enough.
   */
  #isKeen(): boolean {
    const now = Date.now();
    if (now < this.#alertUntil || this.#isLinkDown) {
      return true;
    }
    return (
      now - this.#spokeAt < AWAIT_MS && (this.#session.pending.length > 0 || this.#session.streams.size > 0 || this.#session.presence?.state === "thinking")
    );
  }

  /**
   * Whether an open socket may be asked about on its own account. Not during the sync, when the session's own barrier is the ping out and a
   * quiet edge may be unsealing; not through the person's computer, where a ping travels there and back (`routesViaHome`): those keep the
   * keepalive's pace.
   */
  #canWatch(): boolean {
    return this.#isSocketOpened && this.#session.isOpen && !this.#session.isSyncing && this.#socket?.routesViaHome !== true;
  }

  /**
   * Looks at an open socket: silence for `livenessMs` is asked about with a ping at once, and a ping unanswered for long enough says the link is
   * down while the socket waits out its own wait. A link that died without a close is found this way, in seconds.
   */
  #watch(): void {
    const now = Date.now();
    const isLate = now - this.#watchedAt > WATCH_MS + LATE_MS;
    this.#watchedAt = now;
    this.#sawBusy ||= isLate && this.#pingAt !== undefined;
    // neither keen nor waiting on a ping: nothing here can act, and the keepalive's tick is the pace until something arms the watch again
    if (this.#pongTimer === undefined && !this.#isKeen()) {
      this.#disarmWatch();
      return;
    }
    if (!this.#canWatch()) {
      return;
    }
    if (this.#pongTimer === undefined) {
      // not keen, the keepalive's own tick asks; a barrier out waits for its own answer
      if (this.#isKeen() && this.#barrierPongs === 0 && now - this.#lastHeardAt >= this.#livenessMs) {
        this.#ping(this.#pongWait(), this.#owedBySilentObject());
      }
    } else if (this.#pingAt !== undefined && now - this.#pingAt >= this.#suspectWait()) {
      // a look that ran late may have the answer queued behind it: the next look says it, once that has had its turn
      if (isLate && !this.#putOff) {
        this.#putOff = true;
      } else {
        this.#setLink(true);
      }
    }
  }

  /**
   * Pings, and gives up on the socket if nothing at all is heard within the wait. With a ping already out (the sync's barrier, or one
   * unanswered), none is sent: whatever comes next answers for the connection, and nothing coming means it is gone. `askObject` puts a barrier
   * behind the ping (`#owedBySilentObject`): the ping still says within its wait whether the link is there, and the barrier whether your Sylo is.
   */
  #ping(waitMs: number, askObject: boolean): void {
    const socket = this.#socket;
    const heard = this.#heard;
    this.#stopWaiting();
    // noted before it is sent: a socket that answers within send() (an in-page stand-in) answers it too, as anything heard after it does
    this.#pingAt = socket === undefined ? undefined : Date.now();
    this.#putOff = false;
    this.#sawBusy = false;
    const step = askObject ? this.#session.probe() : this.#session.keepalive();
    if (socket !== undefined && step.frames.includes(BARRIER_WIRE)) {
      // armed before it is sent, as the ping is; a socket closed meanwhile clears it (#closed)
      this.#awaitObject(socket);
    }
    this.apply(step);
    if (socket === undefined || socket !== this.#socket || this.#heard !== heard) {
      return;
    }
    const dueAt = Date.now() + waitMs;
    const expire = (isPutOff: boolean): void => {
      this.#pongTimer = undefined;
      if (socket !== this.#socket || this.#heard !== heard) {
        this.#pingAt = undefined;
        return;
      }
      // run late on a busy thread: an answer queued behind this timer is heard first, and keeps the socket
      if (!isPutOff && Date.now() - dueAt > LATE_MS) {
        this.#sawBusy = true;
        this.#pongTimer = setTimeout(() => expire(true), WATCH_MS);
        return;
      }
      this.#pingAt = undefined;
      // as slow as its wait, at least: the next socket is asked as patiently, until it shows its link answers quickly
      this.#answered(waitMs, false);
      this.#observer?.timedOut("pong");
      this.#setLink(true);
      this.#abandon();
    };
    this.#pongTimer = setTimeout(() => expire(false), waitMs);
    // a ping out is answered or timed out: the watch is how a silent link is said down while it waits
    this.#armWatch();
  }

  /**
   * Whether your Sylo owes this connection something (a message to take, a reply being thought out or written, a task running) and has shown nothing for
   * `OBJECT_SILENCE_MS` with no barrier out: the runtime's answer to a ping says only that the socket is there. Not through the person's computer, where
   * a ping already travels to their Sylo.
   */
  #owedBySilentObject(): boolean {
    if (this.#barrierPongs > 0 || this.#socket?.routesViaHome === true || Date.now() - this.#objectHeardAt < OBJECT_SILENCE_MS) {
      return false;
    }
    const session = this.#session;
    const working = session.presence !== undefined && WORKING.has(session.presence.state);
    return session.pending.length > 0 || session.streams.size > 0 || working || [...session.runs.values()].some((run) => run.state === "running");
  }

  /**
   * A barrier went: unanswered within `OBJECT_WAIT_MS`, the socket is given up though the runtime still answers it, and the next one's welcome sends
   * what waits again and its sync carries what was missed (rules 19 to 23). The link is not said down for it: the socket may be fine.
   */
  #awaitObject(socket: SocketLike): void {
    this.#barrierPongs = 2;
    clearTimeout(this.#barrierTimer);
    this.#barrierTimer = setTimeout(() => {
      this.#barrierTimer = undefined;
      if (socket === this.#socket && this.#barrierPongs > 0) {
        this.#barrierPongs = 0;
        this.#observer?.timedOut("barrier");
        this.#abandon();
      }
    }, OBJECT_WAIT_MS);
  }

  /** A frame heard: one of your Sylo's own (`spoke`), or a pong, which answers the barrier once the ping's ahead of it is answered. */
  #fromObject(spoke: boolean): void {
    if (spoke) {
      this.#spokeAt = this.#lastHeardAt;
    }
    if (spoke || (this.#barrierPongs > 0 && --this.#barrierPongs === 0)) {
      this.#objectHeard();
    }
  }

  /** Your Sylo was heard from, or the socket asked about is gone: no barrier is out. */
  #objectHeard(): void {
    this.#objectHeardAt = Date.now();
    this.#barrierPongs = 0;
    clearTimeout(this.#barrierTimer);
    this.#barrierTimer = undefined;
  }

  #stopWaiting(): void {
    clearTimeout(this.#pongTimer);
    this.#pongTimer = undefined;
    this.#pingAt = undefined;
  }

  /** Gives up on the current socket without waiting for its close handshake, which a dead connection never finishes, and opens another. */
  #abandon(): void {
    const socket = this.#socket;
    if (socket !== undefined) {
      this.#socket = undefined;
      socket.close(CLOSE_NORMAL);
      this.#observer?.closed(CLOSE_ABNORMAL, { wasOpened: true, byApp: true });
      this.#closed(CLOSE_ABNORMAL, true);
    }
  }
}

// The platform's WebSocket has these members; its handlers are typed with DOM events, which SocketLike reads only `data` and `code` of.
export function platformSocket(url: string, protocols: string[]): SocketLike {
  const socket = new WebSocket(url, protocols);
  // the data plane's parts are binary messages: bytes, not a Blob
  socket.binaryType = "arraybuffer";
  return socket as unknown as SocketLike;
}

function wireOf(data: unknown): WireMessage {
  if (typeof data === "string" || data instanceof ArrayBuffer) {
    return data;
  }
  // A binary message isn't a frame (rule 1): handed on empty, it's refused as one.
  return new Uint8Array(0);
}
