// The seam under the chat's connection (core/chat/connection.ts) that lets the app reach its Sylo wherever the person's own chain says it lives
// (client protocol, rules 946 to 957). Each socket the connection opens is wrapped here, and the session above it speaks the client protocol
// unchanged either way:
// - while this device's pinned last head names no home, the socket is the Sylo's own and goes through as it is, but for a relay's `welcome`,
//   which sends the device to read newer heads before anything else (rule 946);
// - while it names a home, the socket goes to the relay, which holds no key. Its `welcome` must name that same computer, with a ticket the
//   computer's background key signed for this account, unexpired and no older than one taken before (rule 948); a Sylo answering in the clear
//   there is refused (`home_only`), with no fallback. Then a home channel opens through the relay with the crypto core's initiator, the channel
//   proof goes first, and the inner connection's frames go as its fragments (rules 949 and 950; the home spec, rule 17). The inner socket opens
//   only once the channel is up, and closes when it ends, so the connection's own backoff and reconnects are the channel's.
// While the computer is away, the relay connection stays open for the home's state, and each message the computer hasn't acknowledged is left
// once at the relay as a sealed mailbox item with a one-turn intent (rules 951 to 954). Nothing here holds a key: the channel's keys are the
// core's, behind handles, wiped when the channel ends. Nothing here logs a frame, a ticket or an id.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeServerFrame, encodeClientFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import {
  cutBinary,
  cutFrame,
  FragmentReader,
  type HeadsFrame,
  type HomeBackProgressFrame,
  type HomeState,
  homeStates,
  type PaceLimits,
  type RecordRequestFrame,
  recordAnswerFrameSchema,
  SendPace,
} from "@sylo/protocol/client/home";
import { type Pending, withoutSelected } from "@sylo/protocol/client/session";
import type { SocketFactory, SocketLike } from "../chat/connection.ts";
import type { ChannelEnd, ChannelStart, HeadsServer, HomeDevice, VerifiedHomeTicket } from "./device.ts";
import { Mailbox } from "./mailbox.ts";
import { HomeRecords } from "./records.ts";
import type { TicketShelf } from "./tickets.ts";
import { judgeWelcome } from "./where.ts";

const SUBPROTOCOL = "sylo";

/** The edge's https origin from the connection's WebSocket address, or undefined for an address that isn't one. */
function edgeOrigin(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "wss:" && parsed.protocol !== "ws:") {
      return undefined;
    }
    return `${parsed.protocol === "wss:" ? "https:" : "http:"}//${parsed.host}`;
  } catch {
    return undefined;
  }
}
const OPEN = 1;
const CONNECTING = 0;
const CLOSED = 3;
const CLOSE_NORMAL = 1000;
const CLOSE_RESTARTING = 1001;
const CLOSE_ABNORMAL = 1006;
/** How often the relay connection is pinged while it waits for the computer, and twice this with nothing heard counts as gone. */
const KEEPALIVE_MS = 30_000;
/** How long the server may take to answer a companion's `heads_get`. */
const HEADS_WAIT_MS = 20_000;
/** How long the computer may take to answer a channel's first handshake message. */
const HANDSHAKE_WAIT_MS = 20_000;
/** A channel lasts at most 24 hours from its handshake (crypto objects rule 275): the device opens a new one ten minutes before. */
const CHANNEL_LIFETIME_MS = 86_400_000 - 600_000;

/**
 * Why the computer can't be reached now, in what the person is told (rules 946, 948 and 949): a Sylo answering in the clear while the chain
 * names a home (`home_only`), a relay naming another computer (`other_home`), a relay while the chain names none and newer heads didn't
 * change that (`not_pinned`), a chain the server gave a companion that doesn't keep its pin (`chain`), a ticket that failed its check
 * (`ticket`, with the core's code),
 * a channel the computer refused (`refused`), or a channel this device couldn't open (`channel`).
 */
export type HomeProblem =
  | { readonly kind: "home_only" | "other_home" | "not_pinned" | "refused" | "chain" }
  | { readonly kind: "ticket" | "channel"; readonly code: string };

/** What the screens read of where the Sylo lives and whether it can be reached (rules 951 and 954); B2's banner draws from it. */
export interface HomeView {
  /** Where this device's own chain says the Sylo lives. */
  readonly where: "cloud" | "home";
  /** The computer the chain names, base64url; absent in the cloud. */
  readonly device?: string;
  /** The home's online state as the relay last said it; `offline` until it said any. */
  readonly state: HomeState;
  /** When it took that state, by the relay's clock. */
  readonly since: number;
  /** Whether a channel to the computer is open now. */
  readonly channel: "none" | "opening" | "open";
  readonly problem?: HomeProblem;
  /** The messages the relay holds for the computer: "Waiting for <the computer's name>". */
  readonly waiting: readonly string[];
  /** The messages the relay or the computer refused, with the code: they wait in the outbox for the next channel. */
  readonly refused: ReadonlyMap<string, string>;
  /** The computer's last answer to a write was `disk_full` (rule 956). */
  readonly diskFull: boolean;
  /**
   * The Sylo came back to the cloud from a computer (rule 997): when the package it took was made (`from`), absent when it started with
   * nothing, and when it came back; with the package it took and what it still puts back or set aside. Told in the cloud's sync while
   * anything is, and seven days after.
   */
  readonly back?: HomeBackWord;
  /** The cloud's steps of a move back (rule 997's `home_back_progress`): while it holds, and after it while it sends `home_back`. */
  readonly steps?: HomeBackSteps;
}

/** The cloud's `home_back_progress` (rule 997), as a device keeps it: its stage, which package it took, its counts, its asks and whether it tries again. */
export type HomeBackSteps = Omit<HomeBackProgressFrame, "type">;

/** The cloud's `home_back` (rule 997), as a device keeps it. */
export interface HomeBackWord {
  readonly from?: number;
  readonly at: number;
  /** From a cloud that says `home_back_counts`: the id of the package it took, and how many records and blobs it has left to put back and set aside. */
  readonly package?: string;
  readonly left?: number;
  readonly aside?: number;
  /** From a cloud that says `home_back_partial`: it took that package's records alone, beside a Sylo that ran meanwhile, not the computer's whole copy. */
  readonly partial?: true;
}

/**
 * A message as it is left at the relay: without the words selected in the message it answers, since a computer on an earlier build refuses the whole item for a
 * member it does not know, and nothing says which build will read it. The reply's quote says them.
 */
function forMailbox(frame: Pending["frame"]): Pending["frame"] {
  return frame.type === "send" && frame.replyTo?.selected !== undefined ? { ...frame, replyTo: withoutSelected(frame.replyTo) } : frame;
}

export interface HomeReachOptions {
  /** This device's part, once it opened; undefined for a chat that signs nothing (a companion), which reaches only the cloud. */
  readonly device: () => HomeDevice | undefined;
  readonly tickets: TicketShelf;
  /** The session's messages its Sylo hasn't acknowledged: the outbox the mailbox draws from. */
  readonly pending: () => readonly Pending[];
  /** The minor the relay connection's `hello` names: the app's own (rule 957 refuses one below the home's). */
  readonly minor: number;
  readonly client?: string;
  readonly newId: () => string;
  readonly now?: () => number;
  readonly keepaliveMs?: number;
  readonly handshakeWaitMs?: number;
  /** How long a channel lives before the device opens a new one; just under 24 hours. */
  readonly channelLifetimeMs?: number;
  /** How long a record ask waits for its answer. */
  readonly recordTimeoutMs?: number;
  /** The fetch a call's End goes to the relay with while the computer is away (the home spec, rule 63); the platform's by default. */
  readonly fetch?: typeof fetch;
}

/**
 * Where the chat's connections go, for one chat: the home's state as the relay tells it, the mailbox's marks, the newest ticket, and the asks
 * for records made through whichever channel is open. `wrap` puts it under a socket factory.
 */
export class HomeReach {
  readonly #options: HomeReachOptions;
  readonly #listeners = new Set<() => void>();
  readonly mailbox: Mailbox;
  readonly records: HomeRecords;
  #state: HomeState = "offline";
  #since = 0;
  #channel: HomeView["channel"] = "none";
  #problem: HomeProblem | undefined;
  /** The pinned head a channel was refused under: none opens again until the chain changes (rule 949). */
  #refusedUnder: string | undefined;
  #current: HomeSocket | undefined;
  #back: HomeView["back"];
  #steps: HomeView["steps"];
  #view: HomeView;
  /** The edge's address, from the connection's own: where a call's End goes while the computer is away. */
  #edge: string | undefined;

  constructor(options: HomeReachOptions) {
    this.#options = options;
    this.mailbox = new Mailbox(() => this.#changed());
    this.records = new HomeRecords({
      newId: options.newId,
      isHome: () => (options.device()?.pinnedHome() ?? null) !== null,
      changed: () => this.#changed(),
      ...(options.recordTimeoutMs === undefined ? {} : { timeoutMs: options.recordTimeoutMs }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    this.#view = this.#build();
  }

  get options(): HomeReachOptions {
    return this.#options;
  }

  get view(): HomeView {
    return this.#view;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** `factory` with each socket it makes going where the person's chain says their Sylo lives. */
  wrap(factory: SocketFactory): SocketFactory {
    return (url, protocols) => {
      this.#edge = edgeOrigin(url);
      const device = this.#options.device();
      const home = device?.pinnedHome() ?? null;
      const socket = new HomeSocket(this, device, home === null ? "cloud" : "home", factory(url, protocols));
      this.#current = socket;
      this.#changed();
      return socket;
    };
  }

  /**
   * End of a call while no channel to the computer is open (the home spec, rule 63): sent to the relay that runs the call, with a request proof
   * this device signs for exactly this call, so the person can always stop a call. `away` when a channel is open, or this device can't sign one
   * (a companion), and the End goes through the computer as any other; otherwise the relay's answer, `done` or the code it refused with.
   */
  async stopWhileAway(callId: string): Promise<"away" | "done" | string> {
    const device = this.#options.device();
    const home = device?.pinnedHome() ?? null;
    if (device === undefined || home === null || this.#channel === "open" || this.#edge === undefined || device.stopProof === undefined) {
      return "away";
    }
    const target = `/home/${encodeBase64url(device.account())}/calls/${encodeURIComponent(callId)}/end`;
    const proof = device.stopProof(target);
    if (proof === undefined) {
      return "unavailable";
    }
    try {
      const answer = await (this.#options.fetch ?? fetch)(`${this.#edge}${target}`, { method: "POST", headers: { "sylo-proof": encodeBase64url(proof) } });
      const body = (await answer.json().catch(() => ({}))) as { readonly outcome?: unknown; readonly code?: unknown; readonly error?: unknown };
      if (answer.ok && body.outcome === "done") {
        return "done";
      }
      if (typeof body.code === "string") {
        return body.code;
      }
      return typeof body.error === "string" ? body.error : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  /** The session's outbox changed: a message written while the computer is away is left at the relay at once. */
  outboxChanged(): void {
    this.mailbox.settle(this.#options.pending());
    this.#current?.outboxChanged();
  }

  /** @internal What a socket learned. */
  told(change: {
    readonly state?: HomeState;
    readonly since?: number;
    readonly channel?: HomeView["channel"];
    readonly problem?: HomeProblem | null;
    readonly refusedUnder?: string | null;
  }): void {
    if (change.state !== undefined) {
      this.#state = change.state;
      this.#since = change.since ?? this.#since;
    }
    this.#channel = change.channel ?? this.#channel;
    this.#problem = change.problem === null ? undefined : (change.problem ?? this.#problem);
    this.#refusedUnder = change.refusedUnder === null ? undefined : (change.refusedUnder ?? this.#refusedUnder);
    this.#changed();
  }

  /** @internal The pinned head a channel was refused under, if any. */
  get refusedUnder(): string | undefined {
    return this.#refusedUnder;
  }

  /** @internal A socket ended. */
  ended(socket: HomeSocket): void {
    if (this.#current === socket) {
      this.#current = undefined;
      this.#channel = "none";
      // The hold is this connection's word: the next one's welcome and sync say it again if the cloud still puts back.
      this.records.holdWrites(false);
      this.#changed();
    }
  }

  #changed(): void {
    // While the chain names a home, a move back's steps and word are an earlier move's: the next move back tells its own on its own connection.
    if ((this.#options.device()?.pinnedHome() ?? null) !== null) {
      this.#steps = undefined;
      this.#back = undefined;
      this.records.holdWrites(false);
    }
    this.#view = this.#build();
    for (const listener of this.#listeners) {
      listener();
    }
  }

  #build(): HomeView {
    const home = this.#options.device()?.pinnedHome() ?? null;
    return {
      where: home === null ? "cloud" : "home",
      ...(home === null ? {} : { device: encodeBase64url(home) }),
      state: this.#state,
      since: this.#since,
      channel: this.#channel,
      ...(this.#problem === undefined ? {} : { problem: this.#problem }),
      waiting: this.mailbox.waiting,
      refused: this.mailbox.refusals,
      diskFull: this.records.isDiskFull,
      ...(this.#back === undefined ? {} : { back: this.#back }),
      ...(this.#steps === undefined ? {} : { steps: this.#steps }),
    };
  }

  /**
   * @internal A connection to the cloud was welcomed: a move back's steps and word are told again on it if they still stand (rule 997), so none
   * kept from an earlier connection outlives it, as one of a move back that has since moved home and back again would.
   */
  welcomed(): void {
    // A cloud still putting back says so again in this connection's sync; until it does, nothing is held from an earlier one.
    this.records.holdWrites(false);
    if (this.#steps === undefined && this.#back === undefined) {
      return;
    }
    this.#steps = undefined;
    this.#back = undefined;
    this.#changed();
  }

  /** The cloud told the steps of a move back (rule 997): kept as told, the view changed only when they changed. */
  tellSteps(frame: HomeBackProgressFrame): void {
    const { type: _, ...steps } = frame;
    // Held only while the cloud is at it: not while it waits on a device's sub-intent nobody may give (`asked`) or tries again by itself
    // (`retrying`, an outage or a lone record it doubts), which can last; and never past `WRITES_HELD_MS` without another word.
    const atWork = (steps.stage === "importing" || steps.stage === "putting_back") && (steps.asked ?? []).length === 0 && steps.retrying !== true;
    this.records.holdWrites(atWork);
    if (this.#steps !== undefined && JSON.stringify(this.#steps) === JSON.stringify(steps)) {
      return;
    }
    this.#steps = steps;
    this.#changed();
  }

  /** The cloud said the Sylo came back from a computer (rule 997), or told again what it still puts back or set aside. */
  tellBack(frame: HomeBackWord): void {
    const kept = this.#back;
    const same = kept?.at === frame.at && kept.from === frame.from && kept.package === frame.package && kept.partial === frame.partial;
    if (same && kept?.left === frame.left && kept.aside === frame.aside) {
      return;
    }
    this.#back = {
      ...(frame.from === undefined ? {} : { from: frame.from }),
      at: frame.at,
      ...(frame.package === undefined ? {} : { package: frame.package }),
      ...(frame.left === undefined ? {} : { left: frame.left }),
      ...(frame.aside === undefined ? {} : { aside: frame.aside }),
      ...(frame.partial === true ? { partial: true as const } : {}),
    };
    this.#changed();
  }
}

type Phase = "connecting" | "welcome" | "reading" | "relay" | "refused" | "closed";

/** One socket of the chat's connection, going where the chain says: through as it is in the cloud, or through a channel at home. */
/**
 * What a device lets itself send on its channel. The relay's 200 messages a second are shared with the other devices and the gateway's answers, so a device takes
 * less of them than a runtime does; the bytes keep under the channel's 1 MB a second, past which the relay closes it.
 */
const DEVICE_PACE: PaceLimits = Object.freeze({ messagesPerSecond: 100, messagesAtOnce: 20, channelBytesPerSecond: 900 * 1024 });
/** A device has one channel, so one line. */
const PACE_LANE = 0;

class HomeSocket implements SocketLike {
  readonly #reach: HomeReach;
  readonly #device: HomeDevice | undefined;
  readonly #mode: "cloud" | "home";
  readonly #raw: SocketLike;
  readonly #now: () => number;
  /** What this device sends on its channel keeps to the relay's limits (the home spec, rule 33). */
  readonly #pace: SendPace;
  #readyState = CONNECTING;
  #protocol = "";
  #phase: Phase = "connecting";
  /** In the cloud, whether the first frame was seen: only it may be a relay's `welcome`. */
  #seenFirst: boolean = false;
  #ticket: VerifiedHomeTicket | undefined;
  #start: ChannelStart | undefined;
  #channel: ChannelEnd | undefined;
  /** The ticket the open channel was made under: its activation is what the inner `welcome` must name (rule 950). */
  #channelTicket: VerifiedHomeTicket | undefined;
  #reader = new FragmentReader();
  #innerWelcomed: boolean = false;
  /** The relay said no computer is connected: no channel opens until it tells the home's state again. */
  #awayUntilTold: boolean = false;
  /** The ticket of a runtime that started again (`home_restarted`): a channel opens again only under a newer one. */
  #staleTicket: string | undefined;
  #closeTold: boolean = false;
  /** Newer heads being read after a refusal (rule 946). */
  #refusing: Promise<void> | undefined;
  /** A companion's asks of the server for the account's heads, by request (rule 967). */
  readonly #headsAsks = new Map<string, (frame: HeadsFrame | undefined) => void>();
  /** What the relay said while a companion read the chain: taken in order once it is read. */
  #held: ServerFrame[] = [];
  #lastHeardAt = 0;
  #keepalive: ReturnType<typeof setInterval> | undefined;
  /** In the cloud, stops listening for the chain to move on (`#leftForHome`). */
  #unpinned: (() => void) | undefined;
  #handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  #lifetimeTimer: ReturnType<typeof setTimeout> | undefined;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;
  onclose: ((event: { readonly code: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(reach: HomeReach, device: HomeDevice | undefined, mode: "cloud" | "home", raw: SocketLike) {
    this.#reach = reach;
    this.#device = device;
    this.#mode = mode;
    this.#raw = raw;
    this.#now = reach.options.now ?? Date.now;
    this.#pace = new SendPace(
      {
        // Real time, whatever clock the rest reads: the relay counts by its own, and a held clock would hold a burst for ever.
        now: () => Date.now(),
        after: (ms, go) => {
          const timer = setTimeout(go, ms);
          return () => clearTimeout(timer);
        },
      },
      DEVICE_PACE,
    );
    raw.onopen = (event) => this.#rawOpened(event);
    raw.onmessage = (event) => this.#rawMessage(event.data);
    raw.onclose = (event) => this.#rawClosed(event.code, event.reason);
    raw.onerror = (event) => this.onerror?.(event);
    // a browser's companion may ask the server it is connected to for the account's chain at any time, in the cloud too (rule 967)
    device?.serveHeads?.(this.#headsServer);
    if (mode === "cloud") {
      this.#unpinned = device?.onPinned?.(() => void this.#leftForHome());
    }
  }

  /**
   * In the cloud, once this device's own chain names a home (it read the head that moved its Sylo, here or anywhere in the app): the socket
   * goes at once and the connection opens the next one where the chain says, so nothing more (a message, a session intent) reaches a server
   * that is no longer its Sylo, whatever that server says or keeps open (rule 946). Whether it went.
   */
  #leftForHome(): boolean {
    if (this.#mode !== "cloud" || this.#phase === "closed" || (this.#device?.pinnedHome() ?? null) === null) {
      return false;
    }
    this.#tellClosed(CLOSE_RESTARTING);
    return true;
  }

  get readyState(): number {
    return this.#readyState;
  }

  get protocol(): string {
    return this.#protocol;
  }

  /** Open to the relay and waiting for the computer: the connection doesn't count the wait against the socket's opening (rule 953). */
  get waitsOnHome(): boolean {
    const waiting = this.#phase === "relay" || this.#phase === "refused" || this.#phase === "reading";
    return this.#mode === "home" && this.#readyState === CONNECTING && waiting;
  }

  /** Its frames are sealed and carried to the person's computer and back: the connection asks about it at the keepalive's pace (./chat/connection.ts). */
  get routesViaHome(): boolean {
    return this.#mode === "home";
  }

  /** A companion's channel, whose channel proof proved it: its session opens at the first `welcome` (rule 968). */
  get provenByChannel(): boolean {
    return this.#mode === "home" && this.#device?.kind === "companion" && this.#readyState === OPEN;
  }

  /** The grant a proven companion's channel carries in its inner `hello` (rule 979); undefined for any other socket. */
  get channelGrant(): string | undefined {
    return this.provenByChannel ? this.#device?.channelGrant : undefined;
  }

  /** Asks the server for the account's heads from `from` on (rule 967): its answer, or none if it gave none in time or the socket went. */
  readonly #headsServer: HeadsServer = (from) =>
    new Promise((resolve) => {
      if (this.#raw.readyState !== OPEN || this.#phase === "closed") {
        resolve(undefined);
        return;
      }
      const requestId = this.#reach.options.newId();
      const timer = setTimeout(() => {
        this.#headsAsks.delete(requestId);
        resolve(undefined);
      }, HEADS_WAIT_MS);
      this.#headsAsks.set(requestId, (frame) => {
        clearTimeout(timer);
        this.#headsAsks.delete(requestId);
        resolve(frame);
      });
      this.#sendOuter({ type: "heads_get", requestId, from });
    });

  /** Whether `data` answers a companion's `heads_get` on an open connection in the cloud: that answer is its own, never the session's. */
  #answeredHeads(data: unknown): boolean {
    if (this.#headsAsks.size === 0 || typeof data !== "string" || !data.includes('"heads"')) {
      return false;
    }
    const answered = decodeServerFrame(data);
    return answered.ok && this.#tookHeads(answered.frame);
  }

  /** An answer to a `heads_get` of this socket's: whether it was one. */
  #tookHeads(frame: ServerFrame): boolean {
    if (frame.type !== "heads") {
      return false;
    }
    this.#headsAsks.get(frame.requestId)?.(frame);
    return true;
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.#readyState !== OPEN) {
      return;
    }
    if (this.#mode === "cloud") {
      if (!this.#leftForHome()) {
        (this.#raw as { send(data: unknown): void }).send(data);
      }
      return;
    }
    const channel = this.#channel;
    if (channel === undefined) {
      return;
    }
    // a binary message goes through the channel as bytes, never as text (the home spec, rule 17)
    const plaintexts =
      typeof data === "string"
        ? cutFrame(data)
        : cutBinary(data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    for (const plaintext of plaintexts) {
      const sealed = channel.seal(plaintext);
      if (!sealed.ok) {
        this.#channelFailed();
        return;
      }
      this.#pace.send(PACE_LANE, sealed.message.length, () => this.#sendOuter({ type: "channel_data", data: encodeBase64url(sealed.message) }));
    }
  }

  close(code?: number): void {
    this.#pace.flush();
    if (this.#channel !== undefined || this.#start !== undefined) {
      this.#sendOuter({ type: "channel_close" });
    }
    this.#end();
    this.#closeTold = true;
    this.#raw.close(code ?? CLOSE_NORMAL);
  }

  /** The session's outbox changed: while the computer is away, what is new goes to the mailbox. */
  outboxChanged(): void {
    if (this.#phase === "relay" && this.#channel === undefined && this.#start === undefined) {
      this.#leaveInMailbox();
    }
  }

  /** A record request, as a frame of the open channel's inner connection. */
  #sendRecord(frame: RecordRequestFrame): void {
    this.send(JSON.stringify({ v: 1, ...frame }));
  }

  #rawOpened(event: unknown): void {
    if (this.#mode === "cloud" || this.#raw.protocol !== SUBPROTOCOL) {
      // the cloud's socket is the Sylo's own; one that isn't the edge's is told to the connection as it is
      this.#protocol = this.#raw.protocol;
      this.#readyState = OPEN;
      this.#phase = this.#mode === "cloud" ? "welcome" : "closed";
      this.onopen?.(event);
      return;
    }
    this.#lastHeardAt = this.#now();
    this.#phase = "welcome";
    const options = this.#reach.options;
    const every = options.keepaliveMs ?? KEEPALIVE_MS;
    this.#keepalive = setInterval(() => this.#tick(every), every);
    // the newest ticket taken before is read first, so no older one is taken on this connection (crypto objects rule 269)
    const account = this.#device === undefined ? undefined : encodeBase64url(this.#device.account());
    void (account === undefined ? Promise.resolve(undefined) : options.tickets.load(account)).then(() => {
      if (this.#phase === "welcome") {
        this.#sendOuter({ type: "hello", minor: options.minor, afterSeq: 0, ...(options.client === undefined ? {} : { client: options.client }) });
      }
    });
  }

  #rawMessage(data: unknown): void {
    this.#lastHeardAt = this.#now();
    if (this.#mode === "cloud") {
      if (!this.#leftForHome()) {
        this.#cloudMessage(data);
      }
      return;
    }
    if (typeof data !== "string" || this.#phase === "closed") {
      return;
    }
    const decoded = decodeServerFrame(data);
    if (!decoded.ok) {
      return;
    }
    const frame = decoded.frame;
    if (this.#tookHeads(frame)) {
      return;
    }
    if (this.#phase === "reading") {
      this.#held.push(frame);
      return;
    }
    if (frame.type === "error") {
      // a refusal of the relay's, `home_update_needed` above all (rule 957), is the session's to hear: it stops and asks for an update
      this.onmessage?.({ data });
      return;
    }
    if (this.#phase === "welcome") {
      if (frame.type === "welcome") {
        this.#welcomed(frame);
      }
      return;
    }
    if (this.#phase === "relay") {
      this.#relayFrame(frame);
    }
  }

  /** In the cloud: everything goes through, but a first frame that says the server is a relay (rule 946). */
  #cloudMessage(data: unknown): void {
    if (this.#answeredHeads(data)) {
      return;
    }
    if (this.#phase === "refused" && typeof data === "string") {
      const decoded = decodeServerFrame(data);
      if (decoded.ok) {
        this.#tookHeads(decoded.frame);
      }
      return;
    }
    if (this.#seenFirst || typeof data !== "string" || this.#phase === "refused") {
      if (this.#phase !== "refused") {
        this.#heardBack(data);
        this.onmessage?.({ data });
      }
      return;
    }
    const decoded = decodeServerFrame(data);
    if (decoded.ok && decoded.frame.type === "welcome") {
      this.#seenFirst = true;
      const verdict = judgeWelcome(null, decoded.frame);
      if (verdict.kind === "refused") {
        this.#refuse({ kind: "not_pinned" }, "close");
        return;
      }
      this.#reach.welcomed();
    }
    if (decoded.ok && decoded.frame.type === "error" && decoded.frame.code === "home_update_needed") {
      // a relay where this device's chain says the cloud: its chain may be behind, so it reads newer heads before it takes the refusal
      this.#seenFirst = true;
      this.#refuse({ kind: "not_pinned" }, { thenDeliver: data });
      return;
    }
    this.onmessage?.({ data });
  }

  /** The cloud's `home_back` in its sync and its steps of a move back (rule 997), read beside the chat, which takes the frames as it takes any. */
  #heardBack(data: unknown): void {
    if (typeof data !== "string" || !(data.includes('"home_back"') || data.includes('"home_back_progress"'))) {
      return;
    }
    const decoded = decodeServerFrame(data);
    if (decoded.ok && decoded.frame.type === "home_back") {
      this.#reach.tellBack(decoded.frame);
    }
    if (decoded.ok && decoded.frame.type === "home_back_progress") {
      this.#reach.tellSteps(decoded.frame);
    }
  }

  #welcomed(frame: Extract<ServerFrame, { type: "welcome" }>): void {
    const device = this.#device;
    if (device === undefined) {
      return;
    }
    // A companion reads the chain from the server at each connection to a relay, and checks it against its pin itself (rule 967).
    if (device.kind === "companion" && frame.home !== undefined) {
      this.#phase = "reading";
      void device.readHeads(this.#headsServer).then((read) => this.#read(frame, read));
      return;
    }
    this.#judged(device, frame);
  }

  /** A companion read the chain: on a chain that doesn't keep its pin it goes; on one that names no home now it connects again in the cloud. */
  #read(frame: Extract<ServerFrame, { type: "welcome" }>, read: "changed" | "same" | "failed"): void {
    const device = this.#device;
    if (this.#phase !== "reading" || device === undefined) {
      return;
    }
    if (read === "failed") {
      this.#reach.told({ problem: { kind: "chain" } });
      this.#tellClosed(CLOSE_ABNORMAL);
      return;
    }
    if (device.pinnedHome() === null) {
      this.#tellClosed(CLOSE_RESTARTING);
      return;
    }
    this.#phase = "welcome";
    this.#judged(device, frame);
    for (const held of this.#held.splice(0)) {
      // the judgement may have moved the phase on, and each frame may too
      if ((this.#phase as Phase) === "relay") {
        this.#relayFrame(held);
      }
    }
  }

  #judged(device: HomeDevice, frame: Extract<ServerFrame, { type: "welcome" }>): void {
    const verdict = judgeWelcome(device.pinnedHome(), frame);
    if (verdict.kind === "refused") {
      this.#refuse({ kind: verdict.reason === "home_only" ? "home_only" : "other_home" }, "close");
      return;
    }
    if (verdict.kind === "direct") {
      return;
    }
    this.#phase = "relay";
    this.#reach.told({ state: knownState(verdict.home.state), since: verdict.home.since });
    if (verdict.home.ticket !== undefined && !this.#takeTicket(verdict.home.ticket)) {
      return;
    }
    this.#consider();
  }

  #relayFrame(frame: ServerFrame): void {
    switch (frame.type) {
      case "home_state":
        this.#awayUntilTold = false;
        this.#reach.told({ state: knownState(frame.state), since: frame.since });
        this.#consider();
        return;
      case "home_ticket":
        if (this.#takeTicket(frame.ticket)) {
          this.#consider();
        }
        return;
      case "mailbox_held":
        this.#reach.mailbox.held(frame.clientMessageId);
        return;
      case "delivered":
        this.#reach.mailbox.delivered(frame.clientMessageId);
        return;
      case "mailbox_refused":
        this.#reach.mailbox.refused(frame.clientMessageId, frame.code);
        return;
      case "home_moved":
        // the server closes with 1001 next: the device reads where its Sylo went before it connects again
        void this.#device?.readHeads(this.#headsServer);
        return;
      case "channel_data":
        this.#channelData(frame.data);
        return;
      case "channel_closed":
        this.#channelClosed(frame.reason);
        return;
      default:
        return;
    }
  }

  /** Checks a ticket the relay gave (rule 948) and keeps it when it is the newest: false when none usable is held after it. */
  #takeTicket(text: string): boolean {
    const device = this.#device;
    const bytes = decodeBase64url(text);
    if (device === undefined || bytes === undefined) {
      return this.#ticket !== undefined;
    }
    const account = encodeBase64url(device.account());
    const checked = device.checkTicket(bytes, this.#reach.options.tickets.held(account));
    if (!checked.ok) {
      if (this.#ticket === undefined) {
        // a ticket that fails isn't used, and the computer can't be reached (rule 948): as rule 946 says, newer heads first
        this.#refuse({ kind: "ticket", code: checked.code }, "close");
      }
      return this.#ticket !== undefined;
    }
    if (this.#ticket === undefined || checked.at >= this.#ticket.at) {
      this.#ticket = checked;
      this.#reach.options.tickets.take(account, { at: checked.at, id: checked.id });
      this.#reach.told({ problem: null });
    }
    return true;
  }

  /** Opens a channel when the computer is online with a usable ticket; otherwise leaves the outbox in the mailbox and waits. */
  #consider(): void {
    const device = this.#device;
    if (this.#phase !== "relay" || this.#channel !== undefined || this.#start !== undefined || device === undefined) {
      return;
    }
    const ticket = this.#ticket;
    const refused = this.#reach.refusedUnder !== undefined && this.#reach.refusedUnder === encodeBase64url(device.pinnedHead());
    const stale = ticket !== undefined && this.#staleTicket !== undefined && encodeBase64url(ticket.id) === this.#staleTicket;
    const online = this.#reach.view.state === "online" && !this.#awayUntilTold;
    if (online && ticket !== undefined && ticket.exp > this.#now() && !refused && !stale) {
      this.#openChannel(device, ticket);
      return;
    }
    this.#leaveInMailbox();
  }

  /** Leaves each message the computer hasn't acknowledged at the relay, once (rule 953). */
  #leaveInMailbox(): void {
    const device = this.#device;
    const ticket = this.#ticket;
    // a device whose last ticket has expired leaves nothing: its messages wait in its outbox; a companion signs no intent and leaves nothing
    if (device === undefined || device.kind === "companion" || ticket === undefined || ticket.exp <= this.#now()) {
      return;
    }
    const mailbox = this.#reach.mailbox;
    for (const { frame } of mailbox.outbox(this.#reach.options.pending())) {
      const put = device.mailboxPut(frame.clientMessageId, encodeClientFrame(forMailbox(frame)), ticket);
      if (put !== undefined) {
        // marked first: the relay's answer may come before the send returns
        mailbox.put(frame.clientMessageId);
        this.#sendOuter(put);
      }
    }
  }

  #openChannel(device: HomeDevice, ticket: VerifiedHomeTicket): void {
    const started = device.startChannel(ticket);
    if (!started.ok) {
      this.#reach.told({ problem: { kind: "channel", code: started.code } });
      return;
    }
    this.#start = started.start;
    this.#channelTicket = ticket;
    this.#reach.told({ channel: "opening" });
    this.#handshakeTimer = setTimeout(() => this.#channelFailed(), this.#reach.options.handshakeWaitMs ?? HANDSHAKE_WAIT_MS);
    this.#sendOuter({ type: "channel_open", handshake: encodeBase64url(started.message) });
  }

  #channelData(text: string): void {
    const bytes = decodeBase64url(text);
    if (bytes === undefined) {
      this.#channelFailed();
      return;
    }
    const start = this.#start;
    if (start !== undefined) {
      this.#finishHandshake(start, bytes);
      return;
    }
    const channel = this.#channel;
    if (channel === undefined) {
      return;
    }
    const opened = channel.open(bytes);
    if (!opened.ok) {
      this.#channelFailed();
      return;
    }
    const taken = this.#reader.take(opened.plaintext);
    if (!taken.ok) {
      this.#channelFailed();
      return;
    }
    if (taken.frame !== undefined) {
      this.#innerFrame(taken.frame);
    } else if (taken.binary !== undefined && this.#innerWelcomed) {
      // a data plane part, handed up as the platform socket hands it on the cloud path: an ArrayBuffer
      const part = taken.binary;
      this.onmessage?.({ data: part.buffer.slice(part.byteOffset, part.byteOffset + part.byteLength) });
    }
  }

  #finishHandshake(start: ChannelStart, message: Uint8Array): void {
    clearTimeout(this.#handshakeTimer);
    this.#start = undefined;
    const finished = start.finish(message);
    const device = this.#device;
    if (!finished.ok || device === undefined) {
      this.#channelFailed();
      return;
    }
    const channel = finished.channel;
    this.#channel = channel;
    // the channel proof goes first, alone and whole (rule 273): until it verifies the computer sends nothing on the channel
    void device.channelProof(finished.hash).then((proof) => this.#proved(channel, proof));
  }

  /** The proof is made (a companion's session key signs in WebCrypto, so it comes later): sent first, then the inner connection opens. */
  #proved(channel: ChannelEnd, proof: Uint8Array | undefined): void {
    if (this.#channel !== channel || this.#phase === "closed") {
      return;
    }
    const sealed = proof === undefined ? undefined : channel.seal(proof);
    if (sealed === undefined || !sealed.ok) {
      this.#channelFailed();
      return;
    }
    this.#sendOuter({ type: "channel_data", data: encodeBase64url(sealed.message) });
    this.#lifetimeTimer = setTimeout(() => this.#renew(), this.#reach.options.channelLifetimeMs ?? CHANNEL_LIFETIME_MS);
    this.#readyState = OPEN;
    this.#protocol = SUBPROTOCOL;
    this.#reach.told({ channel: "open" });
    this.#reach.records.attach({ send: (frame) => this.#sendRecord(frame) });
    this.onopen?.({});
  }

  /** One frame of the inner connection: the computer's `welcome` checked against the ticket, a record answer kept apart, the rest the session's. */
  #innerFrame(text: string): void {
    const type = innerType(text);
    if (type === "record_answer") {
      const parsed = recordAnswerFrameSchema.safeParse(withoutVersion(text));
      if (parsed.success) {
        this.#reach.records.answered(parsed.data);
      }
      return;
    }
    if (type === "welcome" && !this.#innerWelcomed) {
      const activation = this.#channelTicket === undefined ? undefined : encodeBase64url(this.#channelTicket.activation);
      // the computer's Sylo names the activation the ticket vouches for, or the channel closes (rule 950)
      if (activation === undefined || innerActivation(text) !== activation) {
        this.#channelFailed();
        return;
      }
      this.#innerWelcomed = true;
    }
    this.onmessage?.({ data: text });
  }

  /** The relay or the computer ended the channel (rule 949). */
  #channelClosed(reason: string): void {
    const wasOpen = this.#readyState === OPEN;
    // Nothing of this device's but a handshake has reached the computer until it answers one.
    const handshake = this.#start === undefined ? undefined : this.#channelTicket;
    this.#dropChannel();
    if (reason === "refused" && handshake !== undefined) {
      // the computer couldn't open a handshake made with this ticket's key, so it has started again since: a new channel only with a newer ticket (rule 949)
      this.#staleTicket = encodeBase64url(handshake.id);
      this.#consider();
      return;
    }
    if (reason === "refused") {
      // the computer refused this device's proof or a frame: a new channel only once this device's chain changed
      void this.#afterRefusal();
      return;
    }
    if (wasOpen) {
      this.#tellClosed(reason === "restarting" || reason === "home_restarted" ? CLOSE_RESTARTING : CLOSE_ABNORMAL);
      return;
    }
    if (reason === "home_offline" || reason === "restarting" || reason === "home_restarted") {
      // the inner connection never opened: wait here for the computer's next state, or open again at once, after a restart with a newer ticket
      this.#awayUntilTold ||= reason === "home_offline";
      if (reason === "home_restarted" && this.#ticket !== undefined) {
        this.#staleTicket = encodeBase64url(this.#ticket.id);
      }
      this.#consider();
      return;
    }
    this.#tellClosed(CLOSE_ABNORMAL);
  }

  async #afterRefusal(): Promise<void> {
    const device = this.#device;
    if (device === undefined) {
      return;
    }
    const read = await device.readHeads(this.#headsServer);
    if (read === "changed") {
      this.#reach.told({ refusedUnder: null, problem: null });
      this.#tellClosed(CLOSE_RESTARTING);
      return;
    }
    this.#reach.told({ refusedUnder: encodeBase64url(device.pinnedHead()), problem: { kind: "refused" } });
    if (this.#readyState === OPEN) {
      this.#tellClosed(CLOSE_ABNORMAL);
    }
  }

  /** This device couldn't go on with the channel: it ends it at the relay and the connection tries again later. */
  #channelFailed(): void {
    if (this.#phase === "closed") {
      return;
    }
    this.#sendOuter({ type: "channel_close" });
    this.#dropChannel();
    this.#tellClosed(CLOSE_ABNORMAL);
  }

  /**
   * Refuses what the server said (rule 946): nothing more goes to it but `ping`, the device reads newer heads once, and if they changed it
   * connects again at once, its chain deciding where; otherwise the connection closes and tries again later. In the cloud, a refusal the
   * session should still hear is handed on once the heads are read and haven't changed.
   */
  #refuse(problem: HomeProblem, then: "close" | { readonly thenDeliver: string }): void {
    this.#phase = "refused";
    if (this.#mode === "home") {
      this.#reach.told({ problem });
    }
    const device = this.#device;
    this.#refusing = (device === undefined ? Promise.resolve<"failed">("failed") : device.readHeads(this.#headsServer)).then((read) => {
      this.#refusing = undefined;
      if (read === "changed") {
        this.#reach.told({ problem: null });
        this.#tellClosed(CLOSE_RESTARTING);
        return;
      }
      if (typeof then === "object") {
        this.onmessage?.({ data: then.thenDeliver });
        return;
      }
      if (this.#mode === "cloud") {
        this.#reach.told({ problem });
      }
      this.#tellClosed(CLOSE_ABNORMAL);
    });
  }

  #tick(every: number): void {
    if (this.#readyState === OPEN || this.#phase === "closed") {
      return;
    }
    if (this.#now() - this.#lastHeardAt > 2 * every) {
      this.#tellClosed(CLOSE_ABNORMAL);
      return;
    }
    this.#sendOuter({ type: "ping" });
  }

  #rawClosed(code: number, reason?: string): void {
    if (this.#refusing !== undefined) {
      // the server closed while the heads are read: what the refusal decides comes first, then the close
      void this.#refusing.then(() => this.#rawClosed(code, reason));
      return;
    }
    this.#end();
    if (!this.#closeTold) {
      this.#closeTold = true;
      // the server's reason goes on with the code: a restart of the person's own Sylo is reconnected after sooner (../chat/connection.ts)
      this.onclose?.(reason === undefined ? { code } : { code, reason });
    }
  }

  /** Ends this socket for the connection with `code`, and lets the relay connection go. */
  #tellClosed(code: number): void {
    if (this.#closeTold) {
      return;
    }
    this.#end();
    this.#closeTold = true;
    this.#raw.close(CLOSE_NORMAL);
    this.onclose?.({ code });
  }

  /** The channel nears its 24 hours: it ends here, and the connection opens a new one at once. */
  #renew(): void {
    this.#sendOuter({ type: "channel_close" });
    this.#dropChannel();
    this.#tellClosed(CLOSE_RESTARTING);
  }

  #dropChannel(): void {
    clearTimeout(this.#handshakeTimer);
    clearTimeout(this.#lifetimeTimer);
    this.#start?.drop();
    this.#start = undefined;
    this.#channel?.drop();
    this.#channel = undefined;
    this.#channelTicket = undefined;
    this.#reader = new FragmentReader();
    this.#innerWelcomed = false;
    this.#reach.records.attach(undefined);
    this.#reach.told({ channel: "none" });
  }

  #end(): void {
    if (this.#phase === "closed") {
      return;
    }
    this.#phase = "closed";
    this.#pace.clear();
    this.#unpinned?.();
    this.#unpinned = undefined;
    for (const answer of [...this.#headsAsks.values()]) {
      answer(undefined);
    }
    this.#held = [];
    clearInterval(this.#keepalive);
    this.#dropChannel();
    this.#readyState = CLOSED;
    this.#reach.mailbox.unanswered();
    this.#reach.ended(this);
  }

  #sendOuter(frame: ClientFrame): void {
    if (this.#raw.readyState === OPEN) {
      this.#raw.send(encodeClientFrame(frame));
    }
  }
}

/** A state this app doesn't know is shown as `offline` (rule 951). */
function knownState(state: string): HomeState {
  return (homeStates as readonly string[]).includes(state) ? (state as HomeState) : "offline";
}

function parsedInner(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function innerType(text: string): unknown {
  return parsedInner(text)?.type;
}

function innerActivation(text: string): unknown {
  return parsedInner(text)?.activationKey;
}

function withoutVersion(text: string): unknown {
  const parsed = parsedInner(text);
  if (parsed === undefined || parsed.v !== 1) {
    return undefined;
  }
  const { v: _, ...rest } = parsed;
  return rest;
}
