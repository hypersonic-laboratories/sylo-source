// Your Sylo's side of living on the person's computer (docs/specs/home/v1.md): the runtime's tunnel to its relay, the channels carried on
// it, the gateway its paid calls go through, the relay's mailbox, and the agent's notices. One instance lives in the person's object at home
// and holds the object's own pieces in fields, never in module scope; the object hands it what it needs (`RuntimeHost`).
//
// The keeper is called exactly as the home spec's rules 41 to 43 say: a ticket at every start and every 12 hours after; on each
// `relay_hello`, the edge's time and then the tunnel's proof; the edge's time again on each `pong`; and every head and cancel statement the
// relay sends, before your Sylo takes it.
//
// A notice that the computer is going to sleep or to an update (rule 47) drops every key the object holds and ends every channel, says
// `asleep` or `updating` to the relay, and closes the tunnel, all before it is answered.

import type { CancelRecord, ChannelOpener } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { CallsDesk } from "../calls.ts";
import {
  ASIDE_MINOR,
  BOX_MINOR,
  DATA_CALL,
  DATA_CHANNEL,
  DATA_MOVE,
  type LedgerFrame,
  PEERS_MINOR,
  type PeerItemFrame,
  type PeerSelfFrame,
  STALE_INTENT,
  type ToHomeFrame,
  type ToRelayFrame,
} from "../home/frames.ts";
import { CHANNEL_ROLES, INTENT_ROLES, RECEIPT_ROLES } from "../home/gateway.ts";
import type { GatewayRole } from "../home/gateway-body.ts";
import type { Log } from "../log.ts";
import type { HomeGateway, HomeRole } from "../model/home-gateway.ts";
import type { HeadSource, LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { tunnelWaitMs } from "../sylo-timing.ts";
import { type HandedPart, HomeCalls } from "./calls.ts";
import { type ChannelSides, HomeChannels } from "./channels.ts";
import { type Authority, GatewayClient } from "./gateway-client.ts";
import { type KeeperAnswer, keeperClock, keeperTicket, keeperTunnelProof } from "./keeper.ts";
import { type HeldItem, HeldMail } from "./mailbox.ts";
import { HomePeerLine } from "./peers.ts";
import { type HaltCode, HomeTunnel } from "./tunnel.ts";

/** How often the runtime asks the keeper for a new ticket (rule 41, crypto objects rule 268). */
export const TICKET_EVERY_MS = 12 * 60 * 60_000;
/** How long after a channel closed the runtime still names it as a call's authority: under the relay's own five minutes (rule 26). */
const TAIL_MS = 4 * 60_000 + 30_000;
/** How long a removed device's channel is left to carry `device_removed` out before the runtime ends it itself, if it is still open then. */
const REMOVED_GRACE_MS = 1000;
/** How often the channels past their 24 hours are ended. */
const SWEEP_EVERY_MS = 60_000;
/** A one-turn intent's refusals that mean it opens nothing for this activation now: a restart's, or one past its `exp` (rule 23). */
const STALE_CODES: readonly string[] = Object.freeze(["wrong_audience", "expired"]);
/** An item check's codes that say nothing of the item, only that the chain can't be read yet: it stays at the relay, which sends it again. */
const UNREAD_CHAIN: readonly string[] = Object.freeze(["no_chain", "unknown_account"]);

/** What the agent tells the runtime (rule 47). */
export type Notice = "start" | "sleep" | "wake" | "update";

/** The bindings the runtime reads. */
export interface RuntimeEnv {
  readonly HOME_KEEPER?: Fetcher;
  readonly HOME_EDGE?: Fetcher;
  readonly HOME_EDGE_ORIGIN?: string;
  /** A fixed wait between tunnels, taken only by a home built for a local backend (`tunnelWaitMs`). */
  readonly SYLO_ENV?: string;
  readonly HOME_ENVIRONMENT?: string;
  readonly HOME_TUNNEL_WAIT_MS?: string;
}

/** What the runtime needs of the person's object. */
export interface RuntimeHost {
  readonly env: RuntimeEnv;
  readonly keys: SyloKeys;
  readonly heads: HeadSource;
  readonly log: Log;
  readonly now: () => number;
  /** The app's version the runtime was built with, and the object's storage version (rule 4). */
  readonly version: string;
  readonly storageVersion: number;
  /** The cancel records the object keeps, which a channel's proof is checked against. */
  readonly cancelled: () => readonly CancelRecord[];
  /** The keys of a browser's grant, once its channel proof verified with it: held, or released by the keeper (./channels.ts). */
  readonly release: ChannelSides["release"];
  /** Links the person's own Chrome under its hands grant, once its channel proof verified with it (./channels.ts). */
  readonly link: ChannelSides["link"];
  /** Opens a proven channel's inner connection (./channels.ts). */
  readonly accept: (opener: ChannelOpener, channel: number, hash: Uint8Array) => Promise<WebSocket | undefined>;
  /** Answers an inner frame itself (a record's request), or leaves it to the object's connection. */
  readonly answer: (opener: ChannelOpener, text: string, reply: (text: string) => void) => boolean;
  /** A head, or a cancel statement, the relay sent, which the keeper took first: the object pins it as it pins any. */
  readonly take: (input: { readonly head?: Uint8Array; readonly cancel?: Uint8Array }) => Promise<void>;
  /**
   * Checks a held item against the one-turn intent it came with (crypto objects spec, rule 289), before anything is opened or spent for it:
   * undefined when the intent binds this item and a device of the account signed it, else the code (`no_chain` and `unknown_account` while
   * the chain can't be read).
   */
  readonly checkItem: (item: HeldItem) => Promise<string | undefined>;
  /**
   * Opens a one-turn intent's keys for the one turn a held message asks for, with the one-turn intents spent: the live intent, or why not.
   * `spend` is called with its id as soon as it opened, before anything else is awaited, so nothing that fails after can let it open again.
   */
  readonly oneTurn: (intent: Uint8Array, keys: Uint8Array, spent: readonly Uint8Array[], spend: (id: Uint8Array) => void) => Promise<LiveIntent | string>;
  /** Opens a held item with the keys the object holds now: the `send` frame's text, or undefined while no key opens it. */
  readonly openItem: (item: HeldItem) => string | undefined;
  /** Stores a held message as the device's, as a `send` frame through a channel would. */
  readonly admit: (send: string) => Promise<"created" | "repeat" | "unstored" | "invalid">;
  /** Whether no turn or run is going: a one-turn intent's keys go once it is. */
  readonly quiet: () => boolean;
  /** Drops every key the object holds, as the computer goes away (rule 47). */
  readonly seal: () => void;
  /** Drops a spent one-turn intent's keys, and your Sylo is sealed when no other key opens the conversation (client protocol, rule 955). */
  readonly spent: (live: LiveIntent) => void;
  /** A connect code the relay held for a flow this runtime registered (rule 32). */
  readonly connectCode: (frame: Extract<ToHomeFrame, { type: "connect_code" }>) => Promise<void>;
  /** The account's ledger as the relay holds it (rule 28), which the object's meter and checks read from then on. */
  readonly ledger: (frame: LedgerFrame) => void;
  /** The home's state as the runtime's own devices list shows it (client protocol, rule 952). */
  readonly homeState: (state: "online" | "starting" | "offline", since: number) => void;
  /** Whether the runtime holds still for a move in (rule 50) or back (rule 65): it takes no channel and answers no mailbox item. */
  readonly holding: () => boolean;
  /** Whether that hold is a move back's, which says `leaving` (rule 65). */
  readonly leaving: () => boolean;
  /**
   * The keeper refused a ticket or a tunnel proof `not_home`, or the relay refused the tunnel so (rules 8 and 68): a sign, never proof, that this
   * computer is no longer the home, as either says so too for a chain it couldn't read. Only a head the object pins settles it.
   */
  readonly notHome: (by: "keeper" | "relay") => void;
  /**
   * A move's tail (rule 52), its parts pulled through `part` a part at a time (`end` past the last, undefined when the tunnel went): taken in
   * place of the storage, answered with the manifest's package and a refusal's code, and `restart` once the object must start again on it.
   */
  readonly takeTail: (input: {
    readonly manifest: Uint8Array;
    readonly activation: Uint8Array | undefined;
    readonly part: (index: number) => Promise<Uint8Array | "end" | undefined>;
  }) => Promise<{ readonly package: string; readonly refused?: string; readonly restart?: true }>;
  /** The move's box backup (rule 54), pulled through `piece` from an offset: answered with the size kept, or a refusal's code. */
  readonly takeBox: (input: {
    readonly backup: string;
    readonly size: number;
    readonly piece: (offset: number) => Promise<Uint8Array | undefined>;
  }) => Promise<{ readonly size: number } | { readonly refused: string }>;
  /** Starts the object again on the storage a tail's import took. */
  readonly restart: () => void;
  /** Whether a move in holds the runtime waiting for its tail: it took the cloud's first package in, and no tail since. */
  readonly awaitingTail: () => boolean;
  /**
   * The relay holds no tail for this move (rule 52): the package taken in is taken as the tail, and the runtime goes on as after one. Answers
   * that package, which the acknowledgement names, or undefined with no move waiting for its tail.
   */
  readonly noTail: () => string | undefined;
  /** The object's calls desk, which keeps the person's side of the calls the relay runs (rules 55 to 64), and its recordings' keeping of a part. */
  readonly calls?: () => CallsDesk | undefined;
  readonly adoptPart?: (call: string, part: HandedPart, bytes: Uint8Array) => boolean;
  /**
   * The route between two people's Sylos (rules 77 and 78; ../peers.ts): an envelope or the account's own read the relay sent, a tunnel's opening, when
   * the runtime tells the relay its lists again, and its close, which leaves what was handed and unanswered at the relay.
   */
  readonly peers?: {
    frame(frame: PeerItemFrame | PeerSelfFrame): Promise<void>;
    opened(): void;
    closed(): void;
  };
}

/** How long the relay is given to answer the close after the tail's acknowledgement before the object starts again on the tail anyway. */
const ACK_LEAVES_MS = 1000;
/** How long a piece of a move's transfer is waited for (rules 52 and 54). */
const PIECE_WAIT_MS = 120_000;
/** How long after a tunnel's welcome a runtime waiting for its tail, offered none, asks the relay whether it holds one (rule 52). */
const TAIL_LOOK_MS = 10_000;

/** A piece asked for: its size once the relay said it, or its refusal. */
interface PieceAsked {
  size?: number;
  readonly resolve: (piece: { readonly size: number; readonly bytes: Uint8Array } | { readonly refused: string } | undefined) => void;
}

interface Ticket {
  readonly bytes: Uint8Array;
  readonly id: Uint8Array;
  readonly at: number;
}

export class HomeRuntime implements HomeGateway {
  readonly #host: RuntimeHost;
  readonly #tunnel: HomeTunnel;
  readonly #channels: HomeChannels;
  readonly #gateway: GatewayClient;
  readonly #mail: HeldMail;
  /** The phone calls the relay runs for this Sylo (rules 55 to 64): the calls desk's line. */
  readonly calls: HomeCalls;
  /** The route between two people's Sylos (rules 77 and 78): the runtime's asks of its relay, on a tunnel whose minor carries them. */
  readonly peers: HomePeerLine;
  /** The channels proven now, newest last, and when each one the runtime saw end did. */
  readonly #proven = new Map<number, ChannelOpener>();
  readonly #closed = new Map<number, number>();
  #ticket: Ticket | undefined;
  /** This computer's device, as its ticket names it. */
  #device: Uint8Array | undefined;
  #renewal: ReturnType<typeof setInterval> | undefined;
  #sweep: ReturnType<typeof setInterval> | undefined;
  /** The live one-turn intents being served, by id. */
  readonly #oneTurns = new Map<string, LiveIntent>();
  #draining: Promise<void> = Promise.resolve();
  /** The relay's last refusal was `update_needed` (rule 5), until a tunnel is next accepted: the agent then updates (rules 48 and 49). */
  #updateNeeded = false;
  /** The relay's route, which a flow's `state` begins with (rule 6; connectors rule 105): the relay's object's id, the same on every tunnel. */
  #route: string | undefined;
  /** The keeper's code when it last refused a ticket, which `not_home` makes the tunnel read heads (rule 68). */
  #ticketRefusal: string | undefined;
  /**
   * The home a rotation head this object pinned names, until a tunnel is next welcomed: a rotation made on this computer keeps it under a
   * new id (crypto objects spec, rule 336), so the relay's `not_the_home` for the old one is answered with a new ticket, not a hold (rule 8).
   */
  #rotatedHome: Uint8Array | undefined;
  /** Whether the tunnel's last hello said `starting`, so its welcome after the hold lifted says `ready` (rule 53). */
  #saidStarting: boolean = false;
  /** The pieces of a move's transfer asked for and not yet answered, by request id (rules 52 and 54). */
  readonly #pieces = new Map<number, PieceAsked>();
  #nextPiece = 1;
  /** The tail or box backup being taken, so a second offer waits for the next tunnel. */
  #taking: Promise<void> | undefined;
  /** The tunnels welcomed so far, and the last one on which the relay offered a tail: a look for the tail belongs to one tunnel. */
  #welcomes = 0;
  #tailOfferedOn = 0;

  constructor(host: RuntimeHost) {
    this.#host = host;
    const account = encodeBase64url(host.keys.account);
    const wait = tunnelWaitMs(host.env);
    this.#tunnel = new HomeTunnel({
      edge: host.env.HOME_EDGE,
      origin: host.env.HOME_EDGE_ORIGIN,
      account,
      now: host.now,
      log: host.log,
      ...(wait === undefined ? {} : { wait }),
      hello: (challenge, time) => this.#hello(challenge, time),
      pong: (at) => void keeperClock(host.env.HOME_KEEPER, at),
      opened: (welcome) => {
        this.calls.welcomed(welcome.calls);
        this.#opened(welcome.time, welcome.route);
      },
      frame: (frame) => this.#frame(frame),
      data: (kind, number, payload) => this.#data(kind, number, payload),
      closed: () => this.#tunnelClosed(),
      halted: (code) => this.#halted(code),
    });
    this.#channels = new HomeChannels({
      now: host.now,
      log: host.log,
      ticket: () => this.#ticket?.id,
      respond: (ticket, message) => host.keys.respondChannel({ ticket, message }),
      proofGrant: (proof) => grantNamed(host.keys, proof),
      intentId: (intent) => {
        const decoded = host.keys.decodeObject("intent", intent);
        return decoded.ok ? decoded.id : undefined;
      },
      release: (input) => host.release(input),
      link: (input) => host.link(input),
      verify: (input) => host.keys.verifyChannelProof({ ...input, cancelled: host.cancelled() }, host.heads),
      accept: async (opener, channel, hash) => {
        const inner = await host.accept(opener, channel, hash);
        if (inner !== undefined) {
          this.#proven.set(channel, opener);
          this.#closed.delete(channel);
        }
        return inner;
      },
      answer: (opener, text, reply) => host.answer(opener, text, reply),
      toRelay: (bytes) => void this.#tunnel.sendData(bytes),
      ended: (channel, reason) => {
        this.#ended(channel);
        // Only a Chrome's channel ends `grant_ended`, and only a tunnel of 1.12 carries one; anything else is refused, as before (rule 71).
        const told = reason === "grant_ended" && this.#tunnel.minor < BOX_MINOR ? "refused" : reason;
        this.#tunnel.send({ type: "channel_close", channel, reason: told });
      },
    });
    this.#gateway = new GatewayClient({
      log: host.log,
      send: (frame) => this.#tunnel.send(frame),
      sendData: (bytes) => this.#tunnel.sendData(bytes),
      authority: (role) => this.authority(role),
    });
    this.#mail = new HeldMail(host.keys);
    this.calls = new HomeCalls({
      log: host.log,
      send: (frame) => this.#tunnel.send(frame),
      online: () => this.#tunnel.open,
      desk: () => host.calls?.(),
      adopt: (call, part, bytes) => host.adoptPart?.(call, part, bytes) ?? false,
    });
    this.peers = new HomePeerLine({ send: (frame) => this.#tunnel.open && this.#tunnel.minor >= PEERS_MINOR && this.#tunnel.send(frame) });
  }

  /** Whether the tunnel is open: the relay welcomed it. */
  get online(): boolean {
    return this.#tunnel.open;
  }

  /**
   * What the agent asks of the work under way (rule 48): the channels proven now whose device isn't the home device (the computer's own
   * window is the agent's to judge), and whether the relay asked for an update. Counts and a flag, nothing of the person's.
   */
  activity(): { readonly devices: number; readonly updateNeeded: boolean } {
    const home = this.#host.keys.home();
    const others = [...this.#proven.values()].filter((opener) => home === null || !sameBytes(opener.device, home));
    return { devices: others.length, updateNeeded: this.#updateNeeded };
  }

  /**
   * The agent's notice (rule 47), and whether it changed anything. The agent sends `start` with each health check, so one finds the timers and the
   * tunnel already running most times; every other notice changes the runtime's state.
   */
  notice(notice: Notice): boolean {
    switch (notice) {
      case "start": {
        const timers = this.#startTimers();
        const tunnel = this.#tunnel.start();
        return timers || tunnel;
      }
      case "wake":
        this.#startTimers();
        this.#tunnel.wake();
        return true;
      case "sleep":
      case "update":
        this.#away(notice === "sleep" ? "asleep" : "updating");
        return true;
    }
  }

  /** Whether the agent's `start` or `wake` runs the runtime now, with no `sleep` or `update` since: what an object that restarts itself picks up again. */
  get started(): boolean {
    return this.#renewal !== undefined;
  }

  /** A head this object pinned now names this computer as its home again: a tunnel the relay refused opens again (rule 8). */
  homeAgain(): void {
    this.#tunnel.homeAgain();
  }

  /** The runtime stops with the object: nothing reconnects. */
  stop(): void {
    this.#stopTimers();
    this.#channels.closeAll();
    this.#tunnel.stop();
  }

  // Connecting accounts (rule 32; connectors rules 105 to 107): the relay's route and registration, and whether a person is connected.

  /** The relay's route, once a tunnel was welcomed; undefined before. */
  get route(): string | undefined {
    return this.#route;
  }

  /** Registers a flow's nonce with the relay (rule 32) on the open tunnel; false when none is open, as the callback then can't find it. */
  registerConnect(flow: { readonly nonce: string; readonly lapses: number; readonly kind: "web" | "native"; readonly connect: string }): boolean {
    return this.#tunnel.open && this.#tunnel.send({ type: "connect_register", ...flow });
  }

  /** Whether a person is connected now: a channel open, or within its tail, which the gateway pays for a code's exchange with (rule 26). */
  personHere(): boolean {
    return this.authority("oauth_revoke")?.channel !== undefined;
  }

  // The gateway (rules 25 to 30), as every metered layer reaches it at home.

  call(input: Parameters<HomeGateway["call"]>[0]): Promise<Response> {
    return this.#gateway.call({ ...input, role: input.role as GatewayRole });
  }

  /**
   * The authority that pays for `role` now (rule 26): a channel of a person connected, newest first, or one that closed within the tail; a
   * routine's or task's run with its receipt; then a held message's one-turn intent. The relay checks each again.
   */
  authority(role: HomeRole): Authority | undefined {
    const now = this.#host.now();
    const channel = [...this.#proven.keys()].at(-1) ?? [...this.#closed].filter(([, at]) => now - at < TAIL_MS).at(-1)?.[0];
    if (channel !== undefined && (CHANNEL_ROLES as readonly string[]).includes(role)) {
      return { channel };
    }
    const keys = this.#host.keys;
    const run = keys
      .released()
      .filter((live) => live.receipt !== undefined && live.exp > now && (live.kind === "routine" || live.kind === "renewal"))
      .at(-1);
    if (run?.receipt !== undefined && (RECEIPT_ROLES as readonly string[]).includes(role)) {
      return {
        receipt: encodeBase64url(run.receipt),
        routine: encodeBase64url(run.bytes),
        ...(run.parent === undefined ? {} : { parent: encodeBase64url(run.parent) }),
      };
    }
    const oneTurn = [...this.#oneTurns.values()].filter((live) => live.exp > now).at(-1);
    if (oneTurn !== undefined && (INTENT_ROLES as readonly string[]).includes(role)) {
      return { intent: encodeBase64url(oneTurn.bytes) };
    }
    return undefined;
  }

  // The tunnel's hello (rules 3 to 6, 41 and 42).

  async #hello(
    challenge: Uint8Array,
    time: number,
  ): Promise<{ proof: string; ticket: string; runtime: string; storage: number; state: "starting" | "ready" } | { readonly heads: number } | undefined> {
    const keeper = this.#host.env.HOME_KEEPER;
    await keeperClock(keeper, time);
    const held = this.#ticket ?? (await this.#newTicket());
    if (held === undefined) {
      return this.#chainAfter(this.#ticketRefusal);
    }
    const { ticket, proof } = await this.#proofFor(challenge, held);
    if (!proof.ok || ticket === undefined) {
      const code = proof.ok ? "no_ticket" : proof.code;
      this.#keeperRefused("tunnel_proof", code);
      return this.#chainAfter(code);
    }
    // A runtime leaving for the cloud says `ready` here and `leaving` once welcomed (rule 65); one held for a move in says `starting`.
    const holding = this.#host.holding() && !this.#host.leaving();
    this.#saidStarting = holding;
    return {
      proof: encodeBase64url(proof.answer),
      ticket: encodeBase64url(ticket.bytes),
      runtime: this.#host.version,
      storage: this.#host.storageVersion,
      state: holding ? "starting" : "ready",
    };
  }

  /**
   * The keeper's tunnel proof for `challenge` under `ticket`, or under a new ticket: when the keeper signed one since (an earlier start of this
   * runtime asked), or when a rotation made here kept this computer under a new id and the new ticket names it (`#keptByRotation`).
   */
  async #proofFor(challenge: Uint8Array, ticket: Ticket): Promise<{ readonly ticket: Ticket | undefined; readonly proof: KeeperAnswer<Uint8Array> }> {
    const keeper = this.#host.env.HOME_KEEPER;
    let current: Ticket | undefined = ticket;
    let proof = await keeperTunnelProof(keeper, challenge, ticket.id);
    if (!proof.ok && proof.code === "wrong_ticket") {
      current = await this.#newTicket();
      proof = current === undefined ? proof : await keeperTunnelProof(keeper, challenge, current.id);
    }
    if (!proof.ok && proof.code === "not_home" && (await this.#keptByRotation())) {
      current = this.#ticket;
      proof = current === undefined ? proof : await keeperTunnelProof(keeper, challenge, current.id);
    }
    return { ticket: current, proof };
  }

  /**
   * What a hello the keeper refused a ticket or a tunnel proof for comes to: on `not_home` the heads after the pinned chain are read from the
   * relay instead, and the keeper takes those that extend its own (rule 68); on anything else, nothing, and the tunnel tries again.
   */
  #chainAfter(refused: string | undefined): { readonly heads: number } | undefined {
    return refused === "not_home" ? { heads: this.#host.keys.chainHeads()?.length ?? 0 } : undefined;
  }

  /** A ticket for this activation and its channel key (rule 41), kept in memory: the runtime's own until it asks for another. */
  async #newTicket(): Promise<Ticket | undefined> {
    const keys = this.#host.keys;
    const answered = await keeperTicket(this.#host.env.HOME_KEEPER, keys.activationKeyObject, keys.channelKey());
    this.#ticketRefusal = answered.ok ? undefined : answered.code;
    if (!answered.ok) {
      this.#keeperRefused("ticket", answered.code);
      return undefined;
    }
    const decoded = keys.decodeObject("home-ticket", answered.answer);
    const at = decoded.ok ? decoded.object.at : undefined;
    if (!decoded.ok || typeof at !== "number") {
      return undefined;
    }
    this.#ticket = { bytes: answered.answer, id: decoded.id, at };
    const device = decoded.object.device;
    this.#device = device instanceof Uint8Array && device.length === 16 ? device : this.#device;
    return this.#ticket;
  }

  /**
   * After a rotation head that names a home was pinned (`rotated`): a new ticket from the keeper, and whether it names that home, which a
   * rotation made on this computer gave its new id. The keeper signs one only on its own verified chain, so this is no word of the relay's or
   * the runtime's. Once it does, the home is this computer's again and nothing more is asked for it.
   */
  async #keptByRotation(): Promise<boolean> {
    const home = this.#rotatedHome;
    if (home === undefined) {
      return false;
    }
    const ticket = await this.#newTicket();
    const decoded = ticket === undefined ? undefined : this.#host.keys.decodeObject("home-ticket", ticket.bytes);
    const device = decoded?.ok === true ? decoded.object.device : undefined;
    const kept = device instanceof Uint8Array && sameBytes(device, home);
    this.#host.log("home.tunnel", { step: "rotated_home", kept: kept ? 1 : 0 });
    if (kept && this.#rotatedHome === home) {
      this.#rotatedHome = undefined;
    }
    return kept;
  }

  /** This computer's device, as the keeper's newest ticket names it; undefined before one. */
  get device(): Uint8Array | undefined {
    return this.#device;
  }

  /** Reads the chain past the object's from the relay (rule 68), within `within`: true once the relay sent it all, its heads pinned as any head. */
  readHeads(within: number): Promise<boolean> {
    return this.#tunnel.readHeads(() => this.#host.keys.chainHeads()?.length ?? 0, within);
  }

  /** The keeper refused a ticket or a tunnel proof: logged, and its `not_home` told, as the keeper's chain no longer names this computer (rule 68). */
  #keeperRefused(op: "ticket" | "tunnel_proof", code: string): void {
    this.#host.log("home.keeper", { step: "refused", op, code });
    if (code === "not_home") {
      this.#host.notHome("keeper");
    }
  }

  /** Every 12 hours a new ticket, sent on the open tunnel (rule 7). */
  async #renew(): Promise<void> {
    const ticket = await this.#newTicket();
    if (ticket !== undefined && this.#tunnel.open) {
      this.#tunnel.send({ type: "ticket_renew", ticket: encodeBase64url(ticket.bytes) });
    }
  }

  #opened(time: number, route: string): void {
    this.#route = route;
    this.#rotatedHome = undefined;
    this.#updateNeeded = false;
    const holding = this.#host.holding();
    if (this.#saidStarting && !holding) {
      // The move let go between the hello and the welcome: the relay hears it now, as `ready` would have told it (rule 53).
      this.#tunnel.send({ type: "home_state_set", state: "ready" });
    }
    this.#saidStarting = holding;
    if (this.#host.leaving()) {
      this.#tunnel.send({ type: "home_state_set", state: "leaving" });
    }
    this.#host.homeState(holding ? "starting" : "online", time);
    if (this.#tunnel.minor >= PEERS_MINOR) {
      this.#host.peers?.opened();
    }
    this.#welcomes += 1;
    if (this.#host.awaitingTail()) {
      const welcome = this.#welcomes;
      setTimeout(() => void this.#lookForTail(welcome), TAIL_LOOK_MS);
    }
  }

  /**
   * A tunnel the relay offered no tail on, while the move in waits for one (rule 52): the relay is asked for its first piece, and one that holds
   * none (the cloud Sylo couldn't make it) is answered with the package taken in as the tail, so neither side waits for good.
   */
  async #lookForTail(welcome: number): Promise<void> {
    const stale = () => welcome !== this.#welcomes || this.#tailOfferedOn === welcome || this.#taking !== undefined || !this.#host.awaitingTail();
    if (stale() || !this.#tunnel.open) {
      return;
    }
    // Not a transfer of its own (`#take`), so a tail offered meanwhile is still taken; one offered is what this looked for.
    const piece = await this.#pull((id) => ({ type: "move_get", id, part: 0, offset: 0 }));
    if (piece === undefined || !("refused" in piece) || piece.refused !== "no_tail" || stale()) {
      return;
    }
    const taken = this.#host.noTail();
    if (taken !== undefined) {
      this.#tunnel.send({ type: "move_ack", package: taken, refused: "no_tail" });
    }
  }

  /**
   * Devices the pinned head no longer lists (`removed`, base64url; client protocol, rule 258): their channels are no person present from now
   * on, not even for the tail after they close (rule 26). Each is ended as its inner connection closes, which the object does once it has told
   * it `device_removed`; any still open then (a browser's under a grant such a device signed, whose end the object makes too) ends here.
   */
  devicesRemoved(removed: readonly string[]): void {
    const gone = (opener: ChannelOpener) => removed.includes(encodeBase64url(opener.device));
    for (const [channel, opener] of [...this.#proven]) {
      if (gone(opener)) {
        this.#proven.delete(channel);
        this.#closed.delete(channel);
      }
    }
    setTimeout(() => this.#channels.endWhere(gone), REMOVED_GRACE_MS);
  }

  /**
   * A rotation head was pinned (crypto objects spec, rules 52 and 341): every channel open now ends, whichever device opened it, and pays
   * for nothing from now on. None is kept by its opener's id, which whoever held the old root key could have listed. They end as a
   * removed device's do, once their inner connections were told; a channel the kept device opens meanwhile, under a proof the new head
   * verifies, is none of them and stays.
   */
  rotated(): void {
    // The home the head names, which a rotation made on this computer keeps under a new id: the relay's refusal of the old id is then
    // answered with a new ticket (`#halted`).
    this.#rotatedHome = this.#host.keys.home() ?? undefined;
    if (this.#tunnel.held === "not_the_home") {
      // The relay's refusal came before this object pinned the head (the relay closes the tunnel as it pins): it is answered now.
      this.#homeAfterRotation();
    }
    this.#proven.clear();
    this.#closed.clear();
    setTimeout(this.#channels.openNow(), REMOVED_GRACE_MS);
  }

  /** The runtime holds for a move back (rule 65): every channel ends, and the relay and devices hear it is leaving. */
  leaving(): void {
    this.#channels.endWhere(() => true);
    if (this.#tunnel.open) {
      this.#tunnel.send({ type: "home_state_set", state: "leaving" });
    }
    this.#host.homeState("starting", this.#host.now());
  }

  /** A move's package was stored: the relay is told of it (rule 11), on the open tunnel. */
  packageReady(manifest: Uint8Array): void {
    this.#tunnel.send({ type: "package_ready", manifest: encodeBase64url(manifest) });
  }

  /** The move in no longer holds the runtime (rule 53): the relay and the devices hear it is ready. */
  ready(): void {
    if (this.#tunnel.open) {
      this.#saidStarting = false;
      this.#tunnel.send({ type: "home_state_set", state: "ready" });
    }
    this.#host.homeState("online", this.#host.now());
  }

  // What comes on the open tunnel.

  async #frame(frame: Exclude<ToHomeFrame, { type: "relay_hello" | "relay_welcome" | "pong" }>): Promise<void> {
    switch (frame.type) {
      case "relay_error":
        return;
      case "head":
      case "cancel": {
        const bytes = decodeBase64url(frame.type === "head" ? frame.head : frame.cancel);
        if (bytes !== undefined) {
          // The keeper takes each first (rule 42); the object's own taking of it passes a cancel on to the backend after.
          await this.#host.take(frame.type === "head" ? { head: bytes } : { cancel: bytes });
        }
        return;
      }
      case "channel_open":
        if (this.#host.holding()) {
          // Held still for the move in (rule 50): the device opens another once the runtime is ready, its messages left at the relay.
          this.#tunnel.send({ type: "channel_close", channel: frame.channel, reason: "ended" });
          return;
        }
        this.#channels.open(frame.channel, frame.from, frame.grant);
        return;
      case "channel_close":
        this.#channels.close(frame.channel);
        this.#ended(frame.channel);
        return;
      case "mailbox_item":
        // Held still for the move in, the relay keeps the item and sends it again on the next tunnel (rules 23 and 50).
        if (!this.#host.holding()) {
          this.#mailboxItem(frame);
        }
        return;
      case "gateway_head":
      case "gateway_end":
      case "gateway_error":
        this.#gateway.frame(frame);
        return;
      case "ledger":
        this.#host.ledger(frame);
        return;
      case "connect_code":
        await this.#host.connectCode(frame);
        this.#tunnel.send({ type: "connect_ack", nonce: frame.nonce });
        return;
      case "move_tail":
        this.#tailOfferedOn = this.#welcomes;
        // Pulled beside the tunnel's other frames, whose `move_part` answers it waits for (rule 52).
        void this.#moveTail(frame);
        return;
      case "move_part":
      case "box_part":
        this.#pieceAnswered(frame.id, frame.size, frame.refused);
        return;
      case "box_home":
        void this.#boxHome(frame);
        return;
      case "call_prepared":
      case "call_placed":
      case "call_result":
      case "call_frame":
      case "call_ended":
      case "call_piece":
        await this.calls.frame(frame);
        return;
      case "peer_card":
      case "peer_put_result":
        this.peers.answer(frame);
        return;
      case "peer_item":
      case "peer_self":
        // Held still for a move, the relay keeps what it holds and hands it again on the next tunnel (rules 50 and 77).
        if (!this.#host.holding()) {
          await this.#host.peers?.frame(frame);
        }
        return;
    }
  }

  // A move's transfer (rules 52 and 54).

  /** Takes one transfer at a time: `work`, unless another is under way. */
  #take(work: () => Promise<void>): Promise<void> {
    if (this.#taking !== undefined) {
      return this.#taking;
    }
    const taking = work().finally(() => {
      this.#taking = undefined;
    });
    this.#taking = taking;
    return taking;
  }

  #moveTail(frame: Extract<ToHomeFrame, { type: "move_tail" }>): Promise<void> {
    const manifest = decodeBase64url(frame.manifest);
    if (manifest === undefined) {
      return Promise.resolve();
    }
    return this.#take(async () => {
      const activation = frame.activation === undefined ? undefined : decodeBase64url(frame.activation);
      const answer = await this.#host.takeTail({ manifest, activation, part: (index) => this.#pullPart(index) });
      const ack = { type: "move_ack", package: answer.package, ...(answer.refused === undefined ? {} : { refused: answer.refused }) } as const;
      if (answer.restart !== true) {
        this.#tunnel.send(ack);
        return;
      }
      // Started again at once on what it took, which nothing of this instance may touch: the acknowledgement goes last on this tunnel, which the
      // relay then sees end, and the next instance opens its own (rule 53). One lost is answered at once on that next tunnel.
      await this.#tunnel.endWith(ack, ACK_LEAVES_MS);
      this.#host.restart();
    });
  }

  /** A tail's part, a piece at a time: its bytes, `end` past the last part, or undefined when the tunnel went or the relay refused. */
  async #pullPart(index: number): Promise<Uint8Array | "end" | undefined> {
    const pieces: Uint8Array[] = [];
    let offset = 0;
    let size = 0;
    do {
      const piece = await this.#pull((id) => ({ type: "move_get", id, part: index, offset }));
      if (piece === undefined) {
        return undefined;
      }
      if ("refused" in piece) {
        return piece.refused === "no_part" && offset === 0 ? "end" : undefined;
      }
      size = piece.size;
      pieces.push(piece.bytes);
      offset += piece.bytes.length;
    } while (offset < size);
    const joined = new Uint8Array(offset);
    let at = 0;
    for (const piece of pieces) {
      joined.set(piece, at);
      at += piece.length;
    }
    return joined;
  }

  #boxHome(frame: Extract<ToHomeFrame, { type: "box_home" }>): Promise<void> {
    return this.#take(async () => {
      const answer = await this.#host.takeBox({
        backup: frame.backup,
        size: frame.size,
        piece: async (offset) => {
          const piece = await this.#pull((id) => ({ type: "box_get", id, offset }));
          return piece === undefined || "refused" in piece ? undefined : piece.bytes;
        },
      });
      this.#tunnel.send({ type: "box_ack", backup: frame.backup, ...answer });
    });
  }

  /** Asks the relay for one piece and waits for its answer and its data message, or for the tunnel to go. */
  #pull(ask: (id: number) => ToRelayFrame): Promise<{ readonly size: number; readonly bytes: Uint8Array } | { readonly refused: string } | undefined> {
    const id = this.#nextPiece;
    this.#nextPiece = this.#nextPiece >= 4_294_967_295 ? 1 : this.#nextPiece + 1;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#pieceDone(id, undefined), PIECE_WAIT_MS);
      this.#pieces.set(id, {
        resolve: (piece) => {
          clearTimeout(timer);
          resolve(piece);
        },
      });
      if (!this.#tunnel.send(ask(id))) {
        this.#pieceDone(id, undefined);
      }
    });
  }

  #pieceAnswered(id: number, size: number | undefined, refused: string | undefined): void {
    const asked = this.#pieces.get(id);
    if (asked === undefined) {
      return;
    }
    if (refused !== undefined) {
      this.#pieceDone(id, { refused });
    } else if (size !== undefined) {
      asked.size = size;
    }
  }

  #pieceDone(id: number, piece: { readonly size: number; readonly bytes: Uint8Array } | { readonly refused: string } | undefined): void {
    const asked = this.#pieces.get(id);
    this.#pieces.delete(id);
    asked?.resolve(piece);
  }

  #data(kind: number, number: number, payload: Uint8Array): void {
    if (kind === DATA_CHANNEL) {
      void this.#channels.data(number, payload);
    } else if (kind === DATA_CALL) {
      this.calls.data(number, payload);
    } else if (kind === DATA_MOVE) {
      const size = this.#pieces.get(number)?.size;
      if (size !== undefined) {
        this.#pieceDone(number, { size, bytes: payload.slice() });
      }
    } else {
      this.#gateway.data(number, payload);
    }
  }

  #ended(channel: number): void {
    if (this.#proven.delete(channel)) {
      this.#closed.set(channel, this.#host.now());
    }
  }

  #tunnelClosed(): void {
    for (const id of [...this.#pieces.keys()]) {
      this.#pieceDone(id, undefined);
    }
    this.calls.closed();
    this.peers.closed();
    this.#host.peers?.closed();
    this.#mail.clear();
    this.#channels.closeAll();
    this.#proven.clear();
    this.#closed.clear();
    this.#gateway.closed();
    this.#host.homeState("offline", this.#host.now());
  }

  #halted(code: HaltCode): void {
    this.#host.log("home.tunnel", { step: "halted", code });
    if (code === "update_needed") {
      this.#updateNeeded = true;
    } else if (code === "not_home" || code === "not_the_home") {
      this.#host.notHome("relay");
    }
    if (code === "not_the_home" && this.#rotatedHome !== undefined) {
      this.#homeAfterRotation();
    }
  }

  /**
   * The relay closed the tunnel bound to the id a rotation made here replaced: a ticket naming the new one opens the next at once, rather
   * than after the hold. A ticket naming another device leaves the hold as it is.
   */
  #homeAfterRotation(): void {
    void this.#keptByRotation().then((kept) => {
      if (kept) {
        this.#tunnel.homeAgain();
      }
    });
  }

  /** The computer goes to sleep or to an update (rule 47): every key and channel goes, the relay is told, and the tunnel closes. */
  #away(state: "asleep" | "updating"): void {
    this.#stopTimers();
    this.#channels.closeAll();
    this.#proven.clear();
    this.#closed.clear();
    this.#oneTurns.clear();
    this.#host.seal();
    this.#tunnel.away(state);
  }

  /** Starts the ticket's renewal and the channels' sweep where they don't run; whether it started either. */
  #startTimers(): boolean {
    const stopped = this.#renewal === undefined || this.#sweep === undefined;
    this.#renewal ??= setInterval(() => void this.#renew(), TICKET_EVERY_MS);
    this.#sweep ??= setInterval(() => this.#channels.sweep(), SWEEP_EVERY_MS);
    return stopped;
  }

  #stopTimers(): void {
    if (this.#renewal !== undefined) {
      clearInterval(this.#renewal);
    }
    if (this.#sweep !== undefined) {
      clearInterval(this.#sweep);
    }
    this.#renewal = undefined;
    this.#sweep = undefined;
  }

  // The mailbox (rule 23).

  #mailboxItem(frame: Extract<ToHomeFrame, { type: "mailbox_item" }>): void {
    const item = decodeBase64url(frame.item);
    const intent = decodeBase64url(frame.intent);
    const keys = decodeBase64url(frame.keys);
    const taken =
      item === undefined || intent === undefined || keys === undefined
        ? "invalid_item"
        : this.#mail.take({ clientMessageId: frame.clientMessageId, at: frame.at, item, intent, keys, ...(frame.aside === true ? { aside: true } : {}) });
    // An item taken is acknowledged only once its message is stored as the device's (`#answerHeld`); a refused one at once.
    if (taken === "taken") {
      this.#drain();
    } else {
      this.#tunnel.send({ type: "mailbox_ack", clientMessageId: frame.clientMessageId, refused: taken });
    }
  }

  /** Answers the held messages: once a device's session holds the keys, or else each under its own one-turn intent (client protocol, rule 955). */
  #drain(): void {
    this.#draining = this.#draining
      .then(() => this.#answerHeld())
      .catch((error: unknown) => {
        this.#host.log("home.mailbox", { step: "failed", code: error instanceof Error ? error.name : "unknown" });
      });
  }

  /** A device's session brought keys: what was held for an earlier activation is opened and stored now (rule 23). */
  keysCame(): void {
    if (this.#mail.held().length > 0) {
      this.#drain();
    }
  }

  async #answerHeld(): Promise<void> {
    for (const item of this.#mail.held()) {
      if (await this.#named(item)) {
        await this.#answer(item);
      }
    }
  }

  /** Answers one held item its intent names: opened with the keys held now, or else under its own one-turn intent (client protocol, rule 955). */
  async #answer(item: HeldItem): Promise<void> {
    const host = this.#host;
    let text = host.openItem(item);
    let live: LiveIntent | undefined;
    if (text === undefined) {
      const opened = await host.oneTurn(item.intent, item.keys, this.#mail.spent(), (id) => this.#mail.spend(id));
      if (typeof opened === "string") {
        this.#waits(item, opened);
        return;
      }
      live = opened;
      this.#oneTurns.set(opened.idText, opened);
      text = host.openItem(item);
    }
    const admitted = text === undefined ? "invalid" : await host.admit(text);
    // The receipt goes once the message is the device's in your Sylo's own record (rule 23), the relay deleting its copy then; one not
    // stored yet (no chain) stays at the relay, which sends it again.
    if (admitted !== "unstored") {
      this.#mail.forget(item.clientMessageId);
      const refused = admitted === "invalid" ? { refused: "invalid_item" } : {};
      this.#tunnel.send({ type: "mailbox_ack", clientMessageId: item.clientMessageId, ...refused });
    }
    host.log("home.mailbox", { step: "answered", outcome: admitted, one_turn: live !== undefined });
    if (live !== undefined) {
      this.#spendWhenQuiet(live);
    }
  }

  /**
   * Whether `item` is its device's: only an item its device's one-turn intent names is (crypto objects spec, rules 276 and 289). Sealing one
   * needs no secret, so the relay could write any; and an intent naming another item is a real one the relay moved. Either is refused here,
   * before any key opens it or the intent is spent, and starts no turn: a real message refused this way stays in its device's outbox for the
   * next channel. One that can't be checked while the chain can't be read stays at the relay, which sends it again.
   */
  async #named(item: HeldItem): Promise<boolean> {
    const refused = await this.#host.checkItem(item);
    if (refused === undefined) {
      return true;
    }
    if (UNREAD_CHAIN.includes(refused)) {
      this.#host.log("home.mailbox", { step: "waits", code: refused });
      return false;
    }
    this.#mail.forget(item.clientMessageId);
    this.#tunnel.send({ type: "mailbox_ack", clientMessageId: item.clientMessageId, refused: "invalid_item" });
    this.#host.log("home.mailbox", { step: "refused", code: refused });
    return false;
  }

  /**
   * An item no key opens and whose intent doesn't (another activation's, one past its time, or one spent, as `code`) waits sealed for the next
   * session. From 1.11 it waits at the relay when its intent opens nothing for this activation now: sent back as `stale_intent`, it is moved
   * aside and holds back no newer item (rule 23). Never for one sent aside already, and never below 1.11, where a relay would take the code
   * as a refusal and delete the item; there it waits here, in memory.
   */
  #waits(item: HeldItem, code: string): void {
    if (!STALE_CODES.includes(code) || item.aside === true || this.#tunnel.minor < ASIDE_MINOR) {
      this.#host.log("home.mailbox", { step: "waits", code });
      return;
    }
    this.#mail.forget(item.clientMessageId);
    this.#tunnel.send({ type: "mailbox_ack", clientMessageId: item.clientMessageId, refused: STALE_INTENT });
    this.#host.log("home.mailbox", { step: "aside", code });
  }

  /** The one turn a held message asked for ends, and its keys with it: the intent is spent (client protocol, rule 955). */
  #spendWhenQuiet(live: LiveIntent): void {
    const started = this.#host.now();
    const check = (): void => {
      if (!this.#oneTurns.has(live.idText)) {
        return;
      }
      if (this.#host.quiet() || this.#host.now() - started > 15 * 60_000) {
        this.#oneTurns.delete(live.idText);
        this.#host.spent(live);
        return;
      }
      setTimeout(check, 1000);
    };
    setTimeout(check, 1000);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}

/** The id of the grant a channel proof names (crypto objects spec, rule 273), read without a key: undefined for one naming none. */
function grantNamed(keys: SyloKeys, proof: Uint8Array): Uint8Array | undefined {
  const decoded = keys.decodeObject("channel-proof", proof);
  const grant = decoded.ok ? decoded.object.grant : undefined;
  return grant instanceof Uint8Array && grant.length === 32 ? grant : undefined;
}
