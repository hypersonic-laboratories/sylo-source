// Your Sylo's relay (the home spec, rules 1 to 24 and 33; the client protocol, rules 946 to 957): the person's Durable Object while the last
// head of its pinned chain names a computer as the home. It holds no key and no data of the person's. It takes one tunnel from the runtime on
// that computer, checked against its own chain (the ticket, crypto objects rule 269, and the tunnel proof, rule 271), carries each device's
// channel to it byte for byte, keeps a sealed mailbox while the computer is away, and tells every device whether the computer can be reached.
//
// What it keeps (rule 13): the pinned chain and its cancel records with their statements (the object's own tables), the binding (the home
// device, its newest ticket and the last tunnel proof's time), the online state, the mailbox (ciphertext it can't open), the newest package
// manifests, a move's tail, the pending connect states and a code held for one until the runtime takes it or its flow lapses (rule 32), then
// that code's HMAC for its exchange (rule 72), the gateway's receipts and one-turn intents taken and the HMACs of the refresh tokens our clients issued
// the account (./gateway.ts, ./issued.ts), the counts its limits need, and when its last tunnel was last heard from and how it ended. Everything
// but the mailbox and a held code is content-free. It logs frame types, codes, counts, durations and versions: never a challenge, a proof, a
// ticket, a channel message, a mailbox item, a device's id, or a channel's sizes and times beside its device (rule 40).
//
// The same class answers a tunnel on a Sylo in the cloud as a door that only refuses: its chain names no home, so the ticket's check ends in
// `not_home` (rule 5), and the runtime's agent stops until a head names its computer again (rule 8).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { encodeServerFrame, errorFrame, receiveClientFrame } from "@sylo/protocol/client/codec";
import { closeCodes, type ServerFrame } from "@sylo/protocol/client/frames";
import { HOME_COMPANION_MINOR, HOME_MINOR, type HomeState, headsAnswer, type MailboxPutFrame, type RelayRole, relayRefusal } from "@sylo/protocol/client/home";
import type { ToldLedger } from "../account-spend.ts";
import { cancelStatements } from "../cancels.ts";
import { HOME_SUBPROTOCOL, SUBPROTOCOL } from "../connect.ts";
import type { CallbackAnswer, CallbackQuery } from "../connectors/connectors.ts";
import type { Log } from "../log.ts";
import { trySend } from "../sockets.ts";
import type { HeadSource, SyloKeys } from "../sylo-keys.ts";
import {
  ASIDE_MINOR,
  BOX_MINOR,
  CALLS_MINOR,
  CANCEL_MINOR,
  type ChannelFrom,
  checkDataMessage,
  checkRelayFrame,
  DATA_CALL,
  DATA_CHANNEL,
  DATA_GATEWAY,
  DATA_MOVE,
  dataMessage,
  encodeRelayFrame,
  GATEWAY_MINOR,
  HOME_SPEC_MINOR,
  LEDGER_MINOR,
  LEDGER_PLAN_MINOR,
  MAX_HEADS_A_PAGE,
  MAX_MAILBOX_ITEMS,
  MAX_NUMBER,
  MOVE_MINOR,
  PEER_BY_MINOR,
  PEERS_MINOR,
  type PeerToHomeFrame,
  type PeerToRelayFrame,
  type RuntimeChannelEnd,
  STALE_INTENT,
  type ToHomeFrame,
  type ToRelayFrame,
} from "./frames.ts";
import { Gateway, type GatewayEnv, type GatewayPart, type GatewaySpend } from "./gateway.ts";
import { IssuedTokens } from "./issued.ts";
import { type BoxStore, boxPiece, dropTailParts, type HeldBox, type HeldTail, storeTailPart, tailPiece } from "./relay-tail.ts";

export type { HeldBox, HeldTail } from "./relay-tail.ts";

import { endsAt, NEVER_SEEN, observe, type StateEvent, type StateRecord, settle } from "./state.ts";

/** The tag of the tunnel's socket, and of a device's connection to a relay: neither is a cloud Sylo's client or host. */
export const HOME_TAG = "home-tunnel";
/** The client protocol's minor a relay speaks: the home's frames (rules 946 to 957) and the chain a browser reads (rules 967 and 968). */
export const RELAY_MINOR = HOME_COMPANION_MINOR;
export const RELAY_CLIENT_TAG = "relay-client";

/** A tunnel's hello must be accepted within this long of `relay_hello` (rule 3). */
export const HELLO_TIMEOUT_MS = 10_000;
/** A tunnel from which nothing came for this long is closed with 1001 (rule 8). */
export const QUIET_MS = 75_000;
/** The mailbox's limits (rule 22, provisional): items, bytes together, and how long one is kept. */
export const MAILBOX_BYTES = 50 * 1024 * 1024;
export const MAILBOX_KEEP_MS = 7 * 24 * 60 * 60_000;
/** The most mailbox items sent to the runtime without an answer (rule 23). */
export const MAILBOX_IN_FLIGHT = 16;
/** The tunnel's limits (rule 33, provisional), per account: a UTC day's bytes, messages a second each way, channels, a channel's bytes a second. */
export const DAY_BYTES = 2 * 1024 * 1024 * 1024;
export const MESSAGES_A_SECOND = 200;
export const MAX_CHANNELS = 64;
export const CHANNEL_BYTES_A_SECOND = 1024 * 1024;
/**
 * How long a closed channel still pays for the runtime's calls (rule 26): the idle tail a Sylo in the cloud keeps a session's keys for after
 * the person leaves, so a turn they started and the sweep after them go on as there.
 */
export const CHANNEL_TAIL_MS = 5 * 60_000;
/** `over_limit` is told the runtime at most this often while the relay drops (rule 33). */
const OVER_LIMIT_EVERY_MS = 60_000;
/** How long the relay counts devices' channel messages and their waits before the next one, or the tunnel's end, writes the count (rule 40). */
const PASSED_EVERY_MS = 60_000;
/** The day's byte count is written down at most this often, and whenever the tunnel closes. */
const DAY_WRITE_EVERY_MS = 1000;

const BINDING_KEY = "relay.binding";
const PROOF_KEY = "relay.proofAt";
const STATE_KEY = "relay.state";
const DAY_KEY = "relay.day";
const TOLD_TICKET_KEY = "relay.toldTicket";
const PACKAGES_KEY = "relay.packages";
const TAIL_KEY = "relay.tail";
/** The move's newest box backup the relay holds until the runtime takes it (rule 54). */
const BOX_KEY = "relay.box";
const CONNECT_KEY = "relay.connect";
/** When the relay saw each channel of the open tunnel close, by its own clock: the tail of rule 26. */
const CLOSED_KEY = "relay.channelsClosed";
/** When the last open tunnel was last heard from and how it ended, for the log of the next one (rules 13 and 40). */
const ENDED_KEY = "relay.tunnelEnded";
/** The most pending connect states an account keeps (rule 32), and how far ahead one may lapse. */
export const MAX_CONNECT_STATES = 8;
export const CONNECT_LAPSE_MS = 10 * 60_000;
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAILBOX_SCHEMA =
  "CREATE TABLE IF NOT EXISTS relay_mailbox (seq INTEGER PRIMARY KEY AUTOINCREMENT, client_message_id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, size INTEGER NOT NULL, item TEXT NOT NULL, intent TEXT NOT NULL, keys TEXT NOT NULL, sent_to TEXT, aside INTEGER NOT NULL DEFAULT 0)";
/** The core's refusals of a one-turn intent that mean it opens nothing for the runtime's activation now: the only ones that move an item aside (rule 23). */
const STALE_CODES: readonly string[] = Object.freeze(["wrong_audience", "expired"]);

/** What the relay keeps of the home it took a tunnel from (rule 6): public and content-free. */
export interface Binding {
  /** The home device's id, base64url. */
  readonly device: string;
  /** The newest ticket taken, base64url, with its id and `at` (crypto objects rule 269's `last`). */
  readonly ticket: string;
  readonly ticketId: string;
  readonly ticketAt: number;
  /** The activation key object the ticket names and its channel key, base64url. */
  readonly activation: string;
  readonly key: string;
}

/** A package manifest the runtime told of (rule 11), the newest of its purpose. */
interface KeptManifest {
  readonly manifest: string;
  readonly package: string;
  readonly seq: number;
}

/** A flow's nonce the runtime registered (rule 32): when it lapses, where the callback sends the browser, and what came for it, held until taken. */
interface ConnectState {
  readonly lapses: number;
  readonly kind?: "web" | "native";
  readonly connect?: string;
  /** The callback came: what it brought, kept until the runtime acknowledges it or the flow lapses. */
  readonly held?: { readonly code?: string; readonly error?: string; readonly status?: string; readonly account?: string };
  /** The gateway exchanged the held code already, before the runtime acknowledged it: it is good for no other exchange. */
  readonly exchanged?: true;
}

/**
 * How an open tunnel ended (rule 40): its runtime's close or the connection's drop, the relay's 75 seconds of quiet, a hello with its own ticket
 * (rule 7), a newer ticket, relay mode ending, or any other close of the relay's.
 */
type TunnelEnd = "closed" | "quiet" | "gone" | "replaced" | "left" | "refused";

/** What the relay keeps of its last open tunnel once it ended: content-free. */
interface TunnelEnded {
  readonly heard: number;
  readonly end: TunnelEnd;
}

/** A tunnel's socket's attachment: what survives the object's hibernation. */
interface TunnelAttachment {
  readonly kind: "tunnel";
  readonly phase: "hello" | "open";
  /** The tunnel's id, which marks the mailbox items sent on it. */
  readonly id: string;
  readonly challenge: string;
  readonly helloBy: number;
  readonly heard: number;
  readonly minor?: number;
  /** The next channel number (rule 14): from 1, never reused while the tunnel lives. */
  readonly next?: number;
  /** Set once the relay ended the tunnel itself, so the close that follows changes nothing more. */
  readonly ended?: true;
}

/** A device's connection's attachment. */
interface ClientAttachment {
  readonly kind: "client";
  readonly role: RelayRole;
  /** The grant a companion's or the person's own Chrome's edge token names, base64url: passed on with its channel (rule 70). */
  readonly grant?: string;
  readonly phase: "hello" | "open";
  readonly minor: number;
  /** The channel this connection holds, by its number on the tunnel; at most one (rule 14). */
  readonly channel?: number;
}

/** What the relay needs of its object. */
export interface RelaySides {
  readonly ctx: DurableObjectState;
  /** The object's chain, in an instance that makes no activation in relay mode. */
  readonly keys: SyloKeys;
  /** Newer heads from the backend, at most once for a hello (crypto objects rules 269 and 271). */
  readonly heads: HeadSource;
  /** Whether this object is a relay; a cloud Sylo's is a door that only refuses (rule 5). */
  readonly active: boolean;
  /** The lowest minor of the home spec this deployment takes from a runtime (rule 39). */
  readonly floor: number;
  readonly log: Log;
  readonly failed: (error: unknown) => void;
  /**
   * The head pinned dropped the home: the object becomes a cloud Sylo again (rule 11; the client protocol, rules 961 and 995), told the device
   * the binding named and whether its own copy stayed whole (the computer never took the tail). `drop`: that head's id and whether the computer's
   * tunnel was open, for a head its own leave didn't sign that still lists it, whose package the cloud looks for (change `home-drop-sends`).
   */
  readonly leave: (left: {
    readonly from?: string;
    readonly whole: boolean;
    readonly drop?: { readonly head: string; readonly online: boolean; readonly bundle?: string };
  }) => void;
  /** The computer took a move's tail (rule 11): the cloud's copy of the person's Sylo goes. */
  readonly tailTaken: (tail: HeldTail) => Promise<void>;
  /** The computer goes on with the move's first package, as the relay holds no tail (rule 52): a cloud's copy kept whole for it stays, no longer whole. */
  readonly untailed: () => void;
  /** The edge's store of box backups (rule 54), where the deployment has one. */
  readonly box?: BoxStore;
  /** The gateway's bindings and the account's day and Sparks (rules 25 to 32); a relay without them answers no paid call. */
  readonly gateway?: { readonly env: GatewayEnv; readonly spend: GatewaySpend };
  /** The account's ledger as it stands, which the relay tells the runtime (rule 28); a relay without one tells nothing. */
  readonly ledger?: () => ToldLedger;
  /** Phone calls for the computer's Sylo (rules 55 to 64, ./calls.ts): its frames, each tunnel it may tell, and when it next needs the alarm. */
  readonly calls?: {
    readonly offered: boolean;
    frame(frame: Extract<ToRelayFrame, { type: `call_${string}` }>): Promise<void>;
    tunnelOpened(minor: number): void;
    due(): number | undefined;
  };
  /**
   * The route between two people's Sylos for the computer's Sylo (rules 77 and 78; ../peers.ts): the relay answers it, keeps the envelopes and hands them
   * on, and makes the calls the runtime asks for. Its frames, the tunnel's accepting, when it next needs the alarm, and the alarm.
   */
  readonly peers?: {
    opened(): Promise<void>;
    /** A frame of the runtime's, with the id of the tunnel it came on. */
    frame(frame: PeerToRelayFrame, tunnel: string): Promise<void>;
    /** The open tunnel closed. */
    closed(): void;
    due(): number | undefined;
    alarm(): Promise<void>;
  };
  /** The person's chats (../chat/own-chats.ts): when they next need the alarm, which the object runs beside this relay's own. */
  readonly chats?: { due(): number | undefined };
  readonly now?: () => number;
}

/** A token bucket's level, in bytes, and when it was last filled. */
interface Bucket {
  level: number;
  at: number;
}

export class Relay {
  readonly #sides: RelaySides;
  readonly #now: () => number;
  /** Everything the relay handles runs in the order it came: a hello that waits for the backend holds the frames after it. */
  #queue: Promise<void> = Promise.resolve();
  /** Messages each way in the current second (rule 33). */
  readonly #rates = { in: { second: 0, count: 0 }, out: { second: 0, count: 0 } };
  /** Each channel's share of bytes a second (rule 33). */
  readonly #buckets = new Map<number, Bucket>();
  #overLimitToldAt = Number.NEGATIVE_INFINITY;
  /** Messages dropped each way since the object woke, and when each way's drops were last logged, at most once a minute (rule 33). */
  readonly #dropped = { in: 0, out: 0 };
  readonly #droppedLoggedAt = { in: Number.NEGATIVE_INFINITY, out: Number.NEGATIVE_INFINITY };
  /** `stale_intent` answers the relay's own check didn't bear out, which leave their item where it was (rule 23). */
  #staleKept = 0;
  #day: { day: string; bytes: number; writtenAt: number } | undefined;
  /** Tunnels whose hello timer this instance set; the alarm is the timer that survives hibernation. */
  readonly #helloTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** When each tunnel last asked for heads (rule 68), so it is answered once a second at most. */
  readonly #headsAsked = new WeakMap<WebSocket, number>();
  /** The paid calls the runtime asks for (./gateway.ts), on the open tunnel. */
  readonly #gateway: Gateway | undefined;
  /** What our OAuth clients gave the account: the codes the callback brought, and the refresh tokens issued (./issued.ts). */
  readonly #issued: IssuedTokens | undefined;
  /** The ledger to tell once the moment's bookings are done, while one waits. */
  #ledgerTold: Promise<void> | undefined;
  /** Devices' channel messages passed to the tunnel since `from`, and the longest any waited behind the relay's queue (rule 40); lost with the instance. */
  #passed = { from: Number.NEGATIVE_INFINITY, count: 0, longest: 0 };

  constructor(sides: RelaySides) {
    this.#sides = sides;
    this.#now = sides.now ?? Date.now;
    const issued = sides.active && sides.gateway !== undefined ? new IssuedTokens(sides.ctx.storage.kv, sides.gateway.env, () => this.#now()) : undefined;
    this.#issued = issued;
    this.#gateway =
      issued !== undefined && sides.gateway !== undefined
        ? new Gateway({
            storage: sides.ctx.storage,
            keys: sides.keys,
            heads: sides.heads,
            env: sides.gateway.env,
            spend: sides.gateway.spend,
            log: sides.log,
            now: () => this.#now(),
            route: sides.ctx.id.toString(),
            channelPays: (number) => this.#holderOf(number) !== undefined || this.#closedWithinTail(number),
            activation: () => {
              const binding = this.#binding();
              return binding === undefined ? undefined : decodeBase64url(binding.activation);
            },
            registered: (nonce) => {
              const state = this.#connectStates()[nonce];
              return state !== undefined && state.held === undefined;
            },
            takeCode: (code) => this.#takeCode(issued, code),
            issued,
            toHome: (frame) => {
              const tunnel = this.#openTunnel();
              if (tunnel !== undefined) {
                this.#toHome(tunnel, frame);
              }
            },
            toHomeData: (id, payload) => this.#gatewayData(id, payload),
          })
        : undefined;
    // Only a relay keeps a mailbox: a Sylo's own storage, which a package carries, never holds the relay's table.
    if (sides.active) {
      sides.ctx.storage.sql.exec(MAILBOX_SCHEMA);
      addAsideColumn(sides.ctx.storage.sql);
    }
  }

  /** At the object's start: a tunnel the last instance held is gone with it, and the alarm is set for what comes due. */
  wake(): void {
    if (!this.#sides.active) {
      return;
    }
    const record = this.#record();
    if (record.open && this.#openTunnel() === undefined) {
      this.#observe({ close: true, at: this.#now() });
    }
    this.#schedule();
  }

  // The tunnel.

  /** Takes the tunnel's socket (rule 1) and sends `relay_hello` with a challenge made for it, kept with it so it survives hibernation (rule 3). */
  acceptTunnel(): Response {
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.#sides.ctx.acceptWebSocket(server, [HOME_TAG]);
    const now = this.#now();
    const challenge = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    const id = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const attachment: TunnelAttachment = { kind: "tunnel", phase: "hello", id, challenge, helloBy: now + HELLO_TIMEOUT_MS, heard: now };
    server.serializeAttachment(attachment);
    this.#toHome(server, { type: "relay_hello", minor: HOME_SPEC_MINOR, challenge, time: now });
    this.#helloTimers.set(
      id,
      setTimeout(() => this.#run(async () => this.#helloTimedOut(server)), HELLO_TIMEOUT_MS),
    );
    if (this.#sides.active) {
      this.#schedule();
    }
    return new Response(null, { status: 101, webSocket: client, headers: { "sec-websocket-protocol": HOME_SUBPROTOCOL } });
  }

  /** A message on a tunnel. */
  tunnelMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.#run(() => this.#fromHome(socket, message));
  }

  /** The runtime closed its tunnel, or the connection dropped. */
  tunnelClosed(socket: WebSocket): Promise<void> {
    return this.#run(async () => this.#ended(socket, { close: true, at: this.#now() }));
  }

  // A device's connection.

  /**
   * Takes a device's connection to the relay (the client protocol, rules 947 and 998): a client's, a companion's or the person's own Chrome's
   * under the grant its token names, or a host's, which is refused. It is answered `sylo` whatever it offered, which tells a Chrome it reached
   * a relay.
   */
  acceptClient(role: RelayRole, grant?: string): Response {
    const pair = new WebSocketPair();
    this.#sides.ctx.acceptWebSocket(pair[1], [RELAY_CLIENT_TAG]);
    const attachment: ClientAttachment = { kind: "client", role, phase: "hello", minor: HOME_MINOR, ...(grant === undefined ? {} : { grant }) };
    pair[1].serializeAttachment(attachment);
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "sec-websocket-protocol": SUBPROTOCOL } });
  }

  clientMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const came = this.#now();
    return this.#run(async () => this.#fromClient(socket, message, came));
  }

  /** A device's connection closed: its channel ends, and the runtime is told the client is gone (rule 16). */
  clientClosed(socket: WebSocket): Promise<void> {
    return this.#run(async () => {
      const attachment = clientOf(socket);
      if (attachment?.channel !== undefined) {
        this.#endChannel(attachment.channel, socket);
      }
    });
  }

  // The object's other events.

  /** The relay's alarm: hellos past their time, a tunnel gone quiet, the state time moves, and mailbox items past their seven days. */
  alarm(): Promise<void> {
    return this.#run(async () => {
      const now = this.#now();
      for (const socket of this.#tunnels()) {
        const attachment = tunnelOf(socket);
        if (attachment?.phase === "hello" && now >= attachment.helloBy) {
          this.#helloTimedOut(socket);
        } else if (attachment?.phase === "open" && attachment.ended === undefined && now - attachment.heard >= QUIET_MS) {
          this.#sides.log("home.tunnel", { step: "quiet" });
          this.#endTunnel(socket, closeCodes.restarting, "quiet", { quiet: true, at: now });
        }
      }
      this.#setRecord(settle(this.#record(), now));
      this.#putConnectStates(this.#connectStates(now));
      const expired = this.#sides.ctx.storage.sql.exec("DELETE FROM relay_mailbox WHERE at <= ?", now - MAILBOX_KEEP_MS).rowsWritten;
      if (expired > 0) {
        this.#sides.log("home.mailbox", { step: "expired", count: expired });
      }
      void this.#sides.peers?.alarm().catch((error: unknown) => this.#sides.failed(error));
      this.#schedule();
    });
  }

  /**
   * How a head without the home came, said content-free: the computer's own leave told its package first (rule 65); with none told, another
   * device dropped the home (client protocol, rule 997), and a head that still lists the computer is a drop whose package the cloud looks for.
   */
  #dropOf(
    head: Uint8Array,
    from: string | undefined,
    online: boolean,
  ): { readonly drop?: { readonly head: string; readonly online: boolean; readonly bundle?: string } } {
    const own = this.manifests().move !== undefined;
    const listed = from !== undefined && this.#sides.keys.listedDevices().some((device) => encodeBase64url(device) === from);
    const id = this.#sides.keys.decodeObject("bundle", head);
    this.#sides.log("home.mode", { step: "left", by: own ? 1 : 2, online: online ? 1 : 0, listed: listed ? 1 : 0 });
    if (own || !listed || !id.ok) {
      return {};
    }
    // The drop's package names the head before it, the last that named the computer the home (the home spec, rule 67).
    const prev = id.object.prev;
    return { drop: { head: encodeBase64url(id.id), online, ...(prev instanceof Uint8Array ? { bundle: encodeBase64url(prev) } : {}) } };
  }

  /**
   * A head the object pinned (rule 11): passed to the open tunnel, and then where the Sylo lives is decided again from the chain alone. A head
   * that drops the home ends relay mode; one that names another device closes the tunnel `not_the_home`.
   */
  pinned(head: Uint8Array): void {
    const tunnel = this.#openTunnel();
    if (tunnel !== undefined) {
      this.#toHome(tunnel, { type: "head", head: encodeBase64url(head) });
    }
    const home = this.#sides.keys.home();
    if (home === null) {
      // Decided before the tail is forgotten: a tail the computer never took means the cloud's copy is the Sylo (rule 960).
      const whole = this.#sides.ctx.storage.kv.get(TAIL_KEY) !== undefined;
      const from = this.#binding()?.device;
      const drop = this.#dropOf(head, from, tunnel !== undefined);
      // Back to the cloud before the computer took the tail: the cloud's copy is whole, and what the relay held for the computer goes.
      this.forgetMove();
      if (tunnel !== undefined) {
        // Devices hear of the move itself, not of an offline home first.
        this.#toHome(tunnel, { type: "relay_error", code: "not_home" });
        this.#endTunnel(tunnel, closeCodes.policy, "not_home", "leaving");
      }
      for (const socket of this.#clients()) {
        this.#toClient(socket, { type: "home_moved" });
        socket.close(closeCodes.restarting, "moved");
      }
      this.#sides.leave({ ...(from === undefined ? {} : { from }), whole, ...drop });
      return;
    }
    const binding = this.#binding();
    if (tunnel !== undefined && binding !== undefined && binding.device !== encodeBase64url(home)) {
      this.#refuse(tunnel, "not_the_home");
    }
  }

  /**
   * `heads_get` (rule 68), in either phase and from a cloud Sylo's door too: the pinned chain's heads from `from` on, oldest first, at most 64,
   * then `heads_end`. Heads are public and identity-signed; a computer that can no longer make host requests reads from them that it left. One a
   * second for a tunnel.
   */
  #headsTo(socket: WebSocket, from: number): void {
    const now = this.#now();
    if (now - (this.#headsAsked.get(socket) ?? Number.NEGATIVE_INFINITY) < 1000) {
      return;
    }
    this.#headsAsked.set(socket, now);
    const heads = this.#sides.keys.chainHeads() ?? [];
    const page = heads.slice(from, from + MAX_HEADS_A_PAGE);
    for (const head of page) {
      this.#toHome(socket, { type: "head", head: encodeBase64url(head) });
    }
    this.#toHome(socket, { type: "heads_end", more: from + page.length < heads.length });
    this.#sides.log("home.mode", { step: "heads", count: page.length });
  }

  /** The account's purge reached the relay (rule 11): the tunnel is told, and the object then wipes itself as any purge does. */
  accountGone(): void {
    for (const socket of this.#tunnels()) {
      this.#refuse(socket, "account_gone");
    }
  }

  /** The account's ledger took a booking (rule 28): the open tunnel is told it again, when its minor takes `ledger`, once for the bookings of one moment. */
  ledgerChanged(): void {
    if (this.#ledgerTold !== undefined) {
      return;
    }
    this.#ledgerTold = Promise.resolve()
      .then(() => {
        this.#ledgerTold = undefined;
        const tunnel = this.#openTunnel();
        if (tunnel !== undefined) {
          this.#tellLedger(tunnel, tunnelOf(tunnel)?.minor ?? 0);
        }
      })
      .catch((error: unknown) => this.#sides.failed(error));
  }

  /** The plan the account is on changed (rule 28): the open tunnel is told the ledger again when its minor carries the plan, so a runtime does not wait for a booking that its own limits may be keeping from coming. */
  planChanged(): void {
    const tunnel = this.#openTunnel();
    const minor = tunnel === undefined ? 0 : (tunnelOf(tunnel)?.minor ?? 0);
    if (tunnel !== undefined && minor >= LEDGER_PLAN_MINOR) {
      this.#tellLedger(tunnel, minor);
    }
  }

  /** A cancel statement the object recorded (rule 44): sent to the open tunnel after the head it came with, when its minor takes one. */
  cancelRecorded(statement: Uint8Array): void {
    const tunnel = this.#openTunnel();
    if (tunnel !== undefined && (tunnelOf(tunnel)?.minor ?? 0) >= CANCEL_MINOR) {
      this.#toHome(tunnel, { type: "cancel", cancel: encodeBase64url(statement) });
      this.#sides.log("home.cancel", { step: "sent", count: 1 });
    }
  }

  /**
   * The edge's callback for a flow of the computer's (rule 32; connectors rule 105): a nonce registered and not lapsed is taken once, what the
   * provider or Composio sent is passed on or held for the next tunnel, and the browser goes to the registered return address. Any other nonce
   * is `unknown_state`, which the edge answers 400.
   */
  callback(query: CallbackQuery): CallbackAnswer {
    const now = this.#now();
    const states = this.#connectStates(now);
    const state = states[query.nonce];
    if (state === undefined || state.held !== undefined || state.kind === undefined || state.connect === undefined) {
      this.#sides.log("home.connect", { step: "unknown_state" });
      return { ok: false };
    }
    const held = heldOf(query);
    this.#putConnectStates({ ...states, [query.nonce]: { ...state, held } });
    const tunnel = this.#openTunnel();
    if (tunnel !== undefined) {
      this.#deliverConnects(tunnel);
    }
    this.#sides.log("home.connect", { step: "matched" });
    return { ok: true, returnKind: state.kind, connectId: state.connect };
  }

  /** Forgets any tail held before a new one is written, its record first, so no record ever names parts that aren't all there. */
  clearTail(): void {
    const storage = this.#sides.ctx.storage;
    storage.kv.delete(TAIL_KEY);
    dropTailParts(storage);
  }

  /** One part of a move's tail into the relay's own table, as the export sends it: `holdTail` names the parts once all are there. */
  holdTailPart(part: number, bytes: Uint8Array): void {
    storeTailPart(this.#sides.ctx.storage, part, bytes);
  }

  /**
   * Holds a move's tail for the computer's first tunnel (rules 11 and 52), which takes it a part at a time and answers `move_ack`: its parts,
   * already in the relay's own table (`holdTailPart`), each by its size, its manifest and the activation that signed it, and the move's newest
   * box backup's pointer (rule 54) beside it.
   */
  holdTail(tail: Omit<HeldTail, "sizes">, sizes: readonly number[], box?: HeldBox): void {
    const storage = this.#sides.ctx.storage;
    storage.kv.put(TAIL_KEY, { ...tail, sizes: [...sizes] } satisfies HeldTail);
    if (box === undefined) {
      storage.kv.delete(BOX_KEY);
    } else {
      storage.kv.put(BOX_KEY, box);
    }
  }

  /** The newest manifest of each purpose the runtime told of, for a move back without the computer (the client protocol, rule 961). */
  manifests(): { readonly backup?: string; readonly move?: string } {
    const kept = this.#packages();
    return { ...(kept.backup === undefined ? {} : { backup: kept.backup.manifest }), ...(kept.move === undefined ? {} : { move: kept.move.manifest }) };
  }

  /** The home's state as devices are told it (rule 19). */
  state(): { readonly state: HomeState; readonly since: number } {
    const record = settle(this.#record(), this.#now());
    return { state: record.state, since: record.since };
  }

  /** Sets the alarm again for everything the relay waits on: a call that asks for it (./calls.ts) calls this. */
  schedule(): void {
    this.#schedule();
  }

  /** A frame of the calls' on the open tunnel, when its minor carries calls (rules 55 to 64): false when there is none to send it on. */
  toHomeCalls(frame: ToHomeFrame): boolean {
    const tunnel = this.#openTunnel();
    if (tunnel === undefined || (tunnelOf(tunnel)?.minor ?? 0) < CALLS_MINOR) {
      return false;
    }
    this.#toHome(tunnel, frame);
    return true;
  }

  /** The open tunnel's id, when one is open at a minor that carries the route between two people's Sylos (rules 77 and 78). */
  peersTunnel(): string | undefined {
    const tunnel = this.#openTunnel();
    const attachment = tunnel === undefined ? undefined : tunnelOf(tunnel);
    return attachment !== undefined && (attachment.minor ?? 0) >= PEERS_MINOR ? attachment.id : undefined;
  }

  /** A frame of the route on the open tunnel, when its minor carries the route: false when there is none to send it on. */
  toHomePeers(frame: PeerToHomeFrame): boolean {
    const tunnel = this.#openTunnel();
    if (tunnel === undefined || (tunnelOf(tunnel)?.minor ?? 0) < PEERS_MINOR) {
      return false;
    }
    this.#toHome(tunnel, spokenAt(frame, tunnelOf(tunnel)?.minor ?? 0));
    return true;
  }

  /** A piece of a call held for the computer (rule 62), which counts toward no limit of rule 33's, bounded by what the relay holds of the call. */
  toHomeCallsData(bytes: Uint8Array): void {
    const tunnel = this.#openTunnel();
    if (tunnel !== undefined && (tunnelOf(tunnel)?.minor ?? 0) >= CALLS_MINOR) {
      sendBytes(tunnel, bytes);
    }
  }

  // Inside.

  #run(work: () => Promise<void>): Promise<void> {
    const next = this.#queue.then(work).catch((error: unknown) => this.#sides.failed(error));
    this.#queue = next;
    return next;
  }

  async #fromHome(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const attachment = tunnelOf(socket);
    if (attachment === undefined || attachment.ended !== undefined) {
      return;
    }
    const now = this.#now();
    socket.serializeAttachment({ ...attachment, heard: now });
    if (attachment.phase === "open" && !this.#counted("in", now, typeof message === "string" ? 0 : message.byteLength, socket)) {
      return;
    }
    if (typeof message !== "string") {
      this.#dataFromHome(socket, attachment, new Uint8Array(message));
      return;
    }
    // Before a hello is accepted the tunnel's frames are read at the relay's own minor: only rule 3's few pass that phase.
    const checked = checkRelayFrame("to_relay", attachment.minor ?? (attachment.phase === "hello" ? HOME_SPEC_MINOR : 0), message, attachment.phase);
    if (!checked.ok) {
      this.#sides.log("home.refused", { code: checked.code });
      this.#toHome(socket, { type: "relay_error", code: checked.code });
      if (attachment.phase === "hello" || checked.code === "unsupported_version") {
        this.#endTunnel(socket, closeCodes.refused, checked.code);
      }
      return;
    }
    await this.#frameFromHome(socket, attachment, checked.frame);
  }

  async #frameFromHome(socket: WebSocket, attachment: TunnelAttachment, frame: ToRelayFrame): Promise<void> {
    switch (frame.type) {
      case "ping":
        this.#toHome(socket, { type: "pong", at: this.#now() });
        return;
      case "home_hello":
        await this.#hello(socket, attachment, frame);
        return;
      case "heads_get":
        this.#headsTo(socket, frame.from);
        return;
      case "ticket_renew":
        await this.#renew(socket, frame.ticket);
        return;
      case "home_state_set":
        this.#observe({ say: frame.state, at: this.#now() });
        return;
      case "channel_close":
        this.#channelClosedByHome(frame.channel, frame.reason);
        return;
      case "mailbox_ack":
        if (frame.refused === STALE_INTENT) {
          await this.#stale(socket, attachment, frame.clientMessageId);
        } else {
          this.#acked(socket, attachment, frame.clientMessageId, frame.refused);
        }
        return;
      case "package_ready":
        this.#packageReady(frame.manifest);
        return;
      case "move_ack":
        await this.#moveAck(frame.package, frame.refused);
        if (frame.refused === undefined) {
          this.#offerBox(socket, attachment.minor ?? 0);
        }
        return;
      case "move_get":
        this.#movePiece(socket, frame.id, frame.part, frame.offset);
        return;
      case "box_get":
        await this.#boxPieceTo(socket, frame.id, frame.offset);
        return;
      case "box_ack":
        await this.#boxAck(frame.backup, frame.size, frame.refused);
        return;
      case "gateway_request":
        if (this.#gateway === undefined) {
          this.#toHome(socket, { type: "gateway_error", id: frame.id, code: "provider_failed" });
          return;
        }
        await this.#gateway.request(frame, attachment.minor ?? 0);
        return;
      case "gateway_cancel":
        this.#gateway?.cancel(frame.id);
        return;
      case "connect_register":
        this.#connectRegister(socket, frame);
        return;
      case "connect_ack":
        await this.#connectAck(frame.nonce);
        return;
      case "call_prepare":
      case "call_place":
      case "call_op":
      case "call_answer":
      case "call_ack":
      case "call_get":
        // A tunnel whose welcome said no calls gets none: its frames are dropped, as the runtime doesn't send them (rule 55).
        await this.#sides.calls?.frame(frame);
        return;
      case "peer_ack":
      case "peer_ready":
      case "peer_put":
      case "peer_state":
      case "peer_list":
      case "peer_snapshot":
        // Beside the tunnel's other frames, in their own order: a route's call or a record's read never holds up a channel (rules 77 and 78).
        void this.#sides.peers?.frame(frame, attachment.id).catch((error: unknown) => this.#sides.failed(error));
        return;
    }
  }

  /** `home_hello` checked in rule 5's order, then the tunnel accepted (rules 6 and 7). */
  async #hello(socket: WebSocket, attachment: TunnelAttachment, hello: Extract<ToRelayFrame, { type: "home_hello" }>): Promise<void> {
    const checked = await this.#checkHello(attachment, hello);
    if (checked === "retry" || (!this.#sides.active && "ticket" in checked)) {
      // The backend couldn't be asked for the chain, or a door whose chain named a home since it started: the runtime tries again soon.
      this.#endTunnel(socket, closeCodes.restarting, "restarting");
      return;
    }
    if (!("ticket" in checked)) {
      this.#sides.log("home.hello", { code: checked.code, ...(checked.detail === undefined ? {} : { detail: checked.detail }) });
      this.#refuse(socket, checked.code, checked.detail);
      return;
    }
    if (!this.#oneTunnel(socket, checked.ticket)) {
      return;
    }
    if (this.#dayBytes(this.#now()) >= DAY_BYTES) {
      this.#sides.log("home.hello", { code: "over_limit" });
      this.#refuse(socket, "over_limit");
      return;
    }
    this.#take(socket, attachment, hello, checked.ticket, checked.proofAt);
  }

  /**
   * Makes room for a hello that passed rule 5 (rule 7): the open tunnel replaced for a newer ticket, or ended as one gone quiet for its own ticket.
   * False when the hello was refused instead, which rule 5's `old_ticket` leaves no case for.
   */
  #oneTunnel(socket: WebSocket, ticket: VerifiedTicket): boolean {
    const open = this.#openTunnel();
    if (open === undefined || open === socket) {
      return true;
    }
    const binding = this.#binding();
    // The keeper proves a tunnel only for its newest ticket and a runtime holds one tunnel, so a fresh proof with the open tunnel's own ticket
    // says its runtime gave that tunnel up: it ends now, not at its 75 seconds of quiet.
    if (binding !== undefined && encodeBase64url(ticket.id) === binding.ticketId) {
      this.#endTunnel(open, closeCodes.restarting, "gone");
      return true;
    }
    if (binding !== undefined && ticket.at <= binding.ticketAt) {
      this.#sides.log("home.hello", { code: "tunnel_open" });
      this.#refuse(socket, "tunnel_open");
      return false;
    }
    this.#toHome(open, { type: "relay_error", code: "replaced" });
    this.#endTunnel(open, closeCodes.normal, "replaced", "replaced");
    return true;
  }

  /**
   * Rule 5's checks in order: the floor, the purge, the ticket and the tunnel proof, each fetching newer heads at most once. `retry` when the
   * object holds no chain and the backend can't be asked for one.
   */
  async #checkHello(
    attachment: TunnelAttachment,
    hello: Extract<ToRelayFrame, { type: "home_hello" }>,
  ): Promise<{ readonly code: string; readonly detail?: string } | { readonly ticket: VerifiedTicket; readonly proofAt: number } | "retry"> {
    if (hello.minor < this.#sides.floor) {
      return { code: "update_needed" };
    }
    const keys = this.#sides.keys;
    if (!(await keys.loadChain(this.#sides.heads))) {
      return keys.accountUnknown ? { code: "account_gone" } : "retry";
    }
    const ticketBytes = bytesOf(hello.ticket);
    let ticket = keys.verifyHomeTicket({ ticket: ticketBytes, now: this.#now(), last: this.#lastTicket() });
    if (!ticket.ok && ticket.code === "unknown_bundle_head" && (await keys.loadChain(this.#sides.heads, true))) {
      ticket = keys.verifyHomeTicket({ ticket: ticketBytes, now: this.#now(), last: this.#lastTicket() });
    }
    if (!ticket.ok) {
      return chainRefusal("ticket_refused", ticket.code);
    }
    const verified = ticket;
    const input = () => ({
      proof: bytesOf(hello.proof),
      challenge: bytesOf(attachment.challenge),
      ticket: verified.id,
      now: this.#now(),
      last: this.#lastProofAt(),
    });
    let proof = keys.verifyTunnelProof(input());
    if (!proof.ok && proof.code === "unknown_bundle_head" && (await keys.loadChain(this.#sides.heads, true))) {
      proof = keys.verifyTunnelProof(input());
    }
    return proof.ok ? { ticket: verified, proofAt: proof.at } : chainRefusal("proof_refused", proof.code);
  }

  /** The tunnel accepted (rule 6): the binding kept, `relay_welcome`, every device told, the move's tail, then the mailbox. */
  #take(socket: WebSocket, attachment: TunnelAttachment, hello: Extract<ToRelayFrame, { type: "home_hello" }>, ticket: VerifiedTicket, proofAt: number): void {
    const now = this.#now();
    const timer = this.#helloTimers.get(attachment.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#helloTimers.delete(attachment.id);
    }
    const binding: Binding = {
      device: encodeBase64url(ticket.device),
      ticket: hello.ticket,
      ticketId: encodeBase64url(ticket.id),
      ticketAt: ticket.at,
      activation: encodeBase64url(ticket.activation),
      key: encodeBase64url(ticket.key),
    };
    const kv = this.#sides.ctx.storage.kv;
    kv.put(BINDING_KEY, binding);
    kv.put(PROOF_KEY, proofAt);
    const minor = Math.min(hello.minor, HOME_SPEC_MINOR);
    socket.serializeAttachment({ ...attachment, phase: "open", minor, next: 1, heard: now } satisfies TunnelAttachment);
    // Before the state: a device told `online` opens a channel at once with the ticket it holds, and a runtime that started again can't open a handshake made for
    // the one before.
    this.#tellTicket(binding);
    const record = this.#observe({ tunnel: "open", state: hello.state, at: now });
    // How long the home was away, from the last word on the tunnel before, and how that one ended (rule 40).
    const before = kv.get<TunnelEnded>(ENDED_KEY);
    kv.delete(ENDED_KEY);
    const away = before === undefined ? {} : { after: before.end, down_ms: Math.max(0, now - before.heard) };
    this.#sides.log("home.tunnel", { step: "open", minor, runtime: hello.runtime, storage: hello.storage, ...away });
    this.#toHome(socket, {
      type: "relay_welcome",
      minor,
      state: record.state,
      mailbox: Math.min(this.#mailboxCount(), MAX_MAILBOX_ITEMS),
      route: this.#sides.ctx.id.toString(),
      time: now,
      ...(minor >= CALLS_MINOR ? { calls: this.#sides.calls?.offered === true } : {}),
    });
    this.#tellLedger(socket, minor);
    if (minor >= CANCEL_MINOR) {
      this.#catchUp(socket, bytesOf(hello.ticket));
    }
    const tail = kv.get<HeldTail>(TAIL_KEY);
    if (tail !== undefined) {
      const carries = minor >= MOVE_MINOR && tail.activation !== undefined;
      this.#toHome(socket, { type: "move_tail", manifest: tail.manifest, ...(carries ? { activation: tail.activation } : {}) });
    } else {
      this.#offerBox(socket, minor);
    }
    this.#deliver(socket);
    this.#deliverConnects(socket);
    this.#sides.calls?.tunnelOpened(minor);
    if (minor >= PEERS_MINOR) {
      // The peer line after the mailbox, beside the tunnel's frames: the account's own read and the records it may ask for never hold up a channel (rule 77).
      void this.#sides.peers?.opened().catch((error: unknown) => this.#sides.failed(error));
    }
    this.#schedule();
  }

  /**
   * What a computer that slept or was offline missed (rule 44): every head pinned after the one its ticket names, oldest first, then every cancel
   * statement kept, in the order recorded. The runtime passes each to its keeper, so its keeper never serves an intent a device cancelled.
   */
  #catchUp(socket: WebSocket, ticket: Uint8Array): void {
    const heads = this.#sides.keys.headsAfterTicket(ticket);
    for (const head of heads) {
      this.#toHome(socket, { type: "head", head: encodeBase64url(head) });
    }
    const statements = cancelStatements(this.#sides.ctx.storage);
    for (const statement of statements) {
      this.#toHome(socket, { type: "cancel", cancel: encodeBase64url(statement) });
    }
    this.#sides.log("home.cancel", { step: "caught_up", heads: heads.length, count: statements.length });
  }

  /** `ticket_renew` (rule 7): checked as the hello's ticket, against the newest taken; taken and passed on, or the tunnel closed. */
  async #renew(socket: WebSocket, text: string): Promise<void> {
    const keys = this.#sides.keys;
    const bytes = bytesOf(text);
    let ticket = keys.verifyHomeTicket({ ticket: bytes, now: this.#now(), last: this.#lastTicket() });
    if (!ticket.ok && ticket.code === "unknown_bundle_head" && (await keys.loadChain(this.#sides.heads, true))) {
      ticket = keys.verifyHomeTicket({ ticket: bytes, now: this.#now(), last: this.#lastTicket() });
    }
    if (!ticket.ok) {
      const refusal = chainRefusal("ticket_refused", ticket.code);
      this.#sides.log("home.hello", { code: refusal.code, ...(refusal.detail === undefined ? {} : { detail: refusal.detail }), renew: true });
      this.#refuse(socket, refusal.code, refusal.detail);
      return;
    }
    const binding: Binding = {
      device: encodeBase64url(ticket.device),
      ticket: text,
      ticketId: encodeBase64url(ticket.id),
      ticketAt: ticket.at,
      activation: encodeBase64url(ticket.activation),
      key: encodeBase64url(ticket.key),
    };
    this.#sides.ctx.storage.kv.put(BINDING_KEY, binding);
    this.#tellTicket(binding);
  }

  /** Sends every device the newest ticket when it differs from the one they were last sent (rule 6; the client protocol, rule 948). */
  #tellTicket(binding: Binding): void {
    const kv = this.#sides.ctx.storage.kv;
    if (kv.get<string>(TOLD_TICKET_KEY) === binding.ticketId) {
      return;
    }
    kv.put(TOLD_TICKET_KEY, binding.ticketId);
    for (const socket of this.#openClients()) {
      this.#toClient(socket, { type: "home_ticket", ticket: binding.ticket });
    }
  }

  #helloTimedOut(socket: WebSocket): void {
    const attachment = tunnelOf(socket);
    this.#helloTimers.delete(attachment?.id ?? "");
    if (attachment?.phase === "hello" && attachment.ended === undefined) {
      this.#sides.log("home.hello", { code: "hello_timeout" });
      this.#refuse(socket, "hello_timeout");
    }
  }

  /** Sends `relay_error` and closes the tunnel with 1008 (rules 3, 5, 7, 11 and 33). */
  #refuse(socket: WebSocket, code: string, detail?: string): void {
    this.#toHome(socket, { type: "relay_error", code, ...(detail === undefined ? {} : { detail }) });
    this.#endTunnel(socket, closeCodes.policy, code);
  }

  /**
   * Ends a tunnel the relay closes itself: an open one's channels end, each device told `home_offline` (or `home_restarted` when a newer tunnel
   * took its place, which then opens with no close between), and the state takes the close.
   */
  #endTunnel(socket: WebSocket, code: number, reason: string, how: StateEvent | "replaced" | "leaving" = { close: true, at: this.#now() }): void {
    const attachment = tunnelOf(socket);
    if (attachment !== undefined && attachment.ended === undefined) {
      socket.serializeAttachment({ ...attachment, ended: true } satisfies TunnelAttachment);
      if (how === "replaced") {
        this.#tunnelGone(attachment, undefined, "home_restarted", "replaced");
      } else if (how === "leaving") {
        this.#tunnelGone(attachment, undefined, undefined, "left");
      } else {
        this.#tunnelGone(attachment, how, "home_offline", reason === "quiet" || reason === "gone" ? reason : "refused");
      }
    }
    try {
      socket.close(code, reason);
    } catch {
      // Closed already.
    }
  }

  /** The runtime's close, or the connection's drop. */
  #ended(socket: WebSocket, event: StateEvent): void {
    const attachment = tunnelOf(socket);
    if (attachment === undefined || attachment.ended !== undefined) {
      return;
    }
    socket.serializeAttachment({ ...attachment, ended: true } satisfies TunnelAttachment);
    this.#tunnelGone(attachment, event, "home_offline", "closed");
    try {
      socket.close(closeCodes.normal, "closed");
    } catch {
      // Closed already.
    }
  }

  /**
   * An open tunnel gone: its channels end, each device told `told` unless the relay itself is going, and the state takes `event`. When it was
   * last heard from and how it ended are kept for the next tunnel's log.
   */
  #tunnelGone(attachment: TunnelAttachment, event: StateEvent | undefined, told: "home_offline" | "home_restarted" | undefined, end: TunnelEnd): void {
    const timer = this.#helloTimers.get(attachment.id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.#helloTimers.delete(attachment.id);
    }
    if (attachment.phase !== "open") {
      return;
    }
    for (const client of this.#clients()) {
      const held = clientOf(client);
      if (held?.channel !== undefined) {
        client.serializeAttachment(withoutChannel(held));
        if (told !== undefined) {
          this.#toClient(client, { type: "channel_closed", reason: told });
        }
      }
    }
    this.#buckets.clear();
    this.#gateway?.closed();
    this.#sides.peers?.closed();
    this.#writeDay(true);
    if (event !== undefined) {
      this.#observe(event);
    }
    this.#tellPassed(this.#now());
    this.#sides.ctx.storage.kv.put(ENDED_KEY, { heard: attachment.heard, end } satisfies TunnelEnded);
    this.#sides.log("home.tunnel", { step: "closed", how: end, silent_ms: Math.max(0, this.#now() - attachment.heard) });
  }

  // Data messages and channels.

  #dataFromHome(socket: WebSocket, attachment: TunnelAttachment, bytes: Uint8Array): void {
    if (attachment.phase !== "open") {
      this.#toHome(socket, { type: "relay_error", code: "hello_required" });
      this.#endTunnel(socket, closeCodes.refused, "hello_required");
      return;
    }
    const checked = checkDataMessage(bytes);
    if (!checked.ok) {
      this.#sides.log("home.refused", { code: checked.code });
      this.#toHome(socket, { type: "relay_error", code: checked.code });
      return;
    }
    if (checked.kind === DATA_MOVE || checked.kind === DATA_CALL) {
      // A move's pieces and a call's go to the computer, never from it (rules 52, 54 and 62).
      return;
    }
    if (checked.kind === DATA_GATEWAY) {
      // A part of a gateway request's body; one that names no request in flight is dropped without an answer (rule 9).
      this.#gateway?.data(checked.number, checked.payload);
      return;
    }
    const client = this.#holderOf(checked.number);
    if (client === undefined || !this.#withinShare(checked.number, checked.payload.length, client)) {
      return;
    }
    this.#toClient(client, { type: "channel_data", data: encodeBase64url(checked.payload) });
  }

  /** `channel_open` from a device (rule 14): a number for it on the tunnel, the runtime told, then the handshake's first message. */
  #channelOpen(socket: WebSocket, attachment: ClientAttachment, handshake: string, came: number): void {
    if (attachment.channel !== undefined) {
      this.#toClient(socket, errorFrame({ ok: false, code: "invalid_frame" }, attachment.minor));
      return;
    }
    const tunnel = this.#openTunnel();
    const tunnelAttachment = tunnel === undefined ? undefined : tunnelOf(tunnel);
    if (tunnel === undefined || tunnelAttachment === undefined) {
      this.#toClient(socket, { type: "channel_closed", reason: "home_offline" });
      return;
    }
    if (this.#channelCount() >= MAX_CHANNELS) {
      this.#sides.log("home.dropped", { kind: "channel", count: this.#channelCount() });
      this.#toClient(socket, { type: "channel_closed", reason: "too_many_channels" });
      return;
    }
    const tunnelMinor = tunnelAttachment.minor ?? 0;
    // A runtime older than 1.12 knows no Chrome's channel: the Chrome tries again later, as after any channel that ended (rule 70).
    if (attachment.role === "box" && tunnelMinor < BOX_MINOR) {
      this.#toClient(socket, { type: "channel_closed", reason: "ended" });
      return;
    }
    const channel = tunnelAttachment.next ?? 1;
    if (channel > MAX_NUMBER) {
      this.#toClient(socket, { type: "channel_closed", reason: "too_many_channels" });
      return;
    }
    tunnel.serializeAttachment({ ...tunnelAttachment, next: channel + 1 } satisfies TunnelAttachment);
    socket.serializeAttachment({ ...attachment, channel } satisfies ClientAttachment);
    this.#buckets.set(channel, { level: CHANNEL_BYTES_A_SECOND, at: this.#now() });
    this.#sides.log("home.channel", { step: "open", count: this.#channelCount() });
    const from: ChannelFrom = attachment.role === "companion" || attachment.role === "box" ? attachment.role : "client";
    // From 1.12 the grant the edge token named goes with the channel, and the runtime holds the proof's grant to it (rule 70).
    const grant = tunnelMinor >= BOX_MINOR && from !== "client" && attachment.grant !== undefined ? { grant: attachment.grant } : {};
    this.#toHome(tunnel, { type: "channel_open", channel, from, ...grant });
    this.#channelData(socket, channel, handshake, came);
  }

  /** One channel message from a device, as a data message of kind 1 with its number, byte for byte (rule 15); `came` is when the relay took it in. */
  #channelData(socket: WebSocket, channel: number, data: string, came: number): void {
    const tunnel = this.#openTunnel();
    const bytes = decodeBase64url(data);
    if (tunnel === undefined || bytes === undefined || !this.#withinShare(channel, bytes.length, socket)) {
      return;
    }
    const now = this.#now();
    const message = dataMessage(DATA_CHANNEL, channel, bytes);
    if (this.#counted("out", now, message.length, tunnel)) {
      tunnel.send(message);
      this.#notePassed(now, now - came);
    }
  }

  /** Counts a device's message passed to the tunnel and how long it waited, over all channels; the first after a minute writes the count first (rule 40). */
  #notePassed(now: number, waited: number): void {
    if (now - this.#passed.from >= PASSED_EVERY_MS) {
      this.#tellPassed(now);
    }
    this.#passed.count += 1;
    this.#passed.longest = Math.max(this.#passed.longest, waited);
  }

  /** Logs what was passed since the last line, if anything, and starts counting again from `now`: each minute, and as the tunnel ends. */
  #tellPassed(now: number): void {
    if (this.#passed.count > 0) {
      this.#sides.log("home.channel", { step: "passed", count: this.#passed.count, longest_ms: this.#passed.longest });
    }
    this.#passed = { from: now, count: 0, longest: 0 };
  }

  /** The runtime ended a channel (rule 16): its connection is told why. */
  #channelClosedByHome(channel: number, reason: RuntimeChannelEnd): void {
    const client = this.#holderOf(channel);
    if (client === undefined) {
      return;
    }
    const attachment = clientOf(client);
    if (attachment !== undefined) {
      client.serializeAttachment(withoutChannel(attachment));
    }
    this.#buckets.delete(channel);
    this.#sawClose(channel);
    this.#toClient(client, { type: "channel_closed", reason });
  }

  /** A device ended its channel, or its connection went: the runtime is told the client is gone (rule 16). */
  #endChannel(channel: number, socket: WebSocket): void {
    const attachment = clientOf(socket);
    if (attachment !== undefined) {
      try {
        socket.serializeAttachment(withoutChannel(attachment));
      } catch {
        // A closed connection keeps no attachment.
      }
    }
    this.#buckets.delete(channel);
    this.#sawClose(channel);
    const tunnel = this.#openTunnel();
    if (tunnel !== undefined) {
      this.#toHome(tunnel, { type: "channel_close", channel, reason: "client_gone" });
    }
  }

  /**
   * Notes when the relay saw channel `channel` of the open tunnel close, once: a later word about the same channel, the runtime's
   * `channel_close` among them, finds it closed already and moves nothing. Entries past the tail are dropped as each is added.
   */
  #sawClose(channel: number): void {
    const tunnel = this.#openTunnel();
    const id = tunnel === undefined ? undefined : tunnelOf(tunnel)?.id;
    if (id === undefined) {
      return;
    }
    const now = this.#now();
    const kept = this.#closedRecord(id);
    const closed = Object.fromEntries(Object.entries(kept).filter(([, at]) => now - at < CHANNEL_TAIL_MS));
    if (!Object.hasOwn(closed, String(channel))) {
      closed[String(channel)] = now;
    }
    this.#sides.ctx.storage.kv.put(CLOSED_KEY, { tunnel: id, closed });
  }

  /** The open tunnel's channels the relay saw close, by number, when it saw each; none for another tunnel's record. */
  #closedRecord(tunnel: string): Record<string, number> {
    const record = this.#sides.ctx.storage.kv.get<{ readonly tunnel: string; readonly closed: Record<string, number> }>(CLOSED_KEY);
    return record?.tunnel === tunnel ? { ...record.closed } : {};
  }

  /** Whether channel `channel` of the open tunnel closed less than the tail ago (rule 26). */
  #closedWithinTail(channel: number): boolean {
    const tunnel = this.#openTunnel();
    const id = tunnel === undefined ? undefined : tunnelOf(tunnel)?.id;
    const at = id === undefined ? undefined : this.#closedRecord(id)[String(channel)];
    return at !== undefined && this.#now() - at < CHANNEL_TAIL_MS;
  }

  /** Whether a channel's message fits its share of 1 MB a second (rule 33); past it the channel is closed `over_limit`. */
  #withinShare(channel: number, size: number, client: WebSocket): boolean {
    const now = this.#now();
    const bucket = this.#buckets.get(channel) ?? { level: CHANNEL_BYTES_A_SECOND, at: now };
    bucket.level = Math.min(CHANNEL_BYTES_A_SECOND, bucket.level + ((now - bucket.at) * CHANNEL_BYTES_A_SECOND) / 1000);
    bucket.at = now;
    if (bucket.level < size) {
      this.#sides.log("home.dropped", { kind: "channel_share", count: 1 });
      this.#toClient(client, { type: "channel_closed", reason: "over_limit" });
      this.#endChannel(channel, client);
      return false;
    }
    bucket.level -= size;
    this.#buckets.set(channel, bucket);
    return true;
  }

  /**
   * Counts a message on the tunnel against the messages a second each way and the day's bytes (rule 33): past either it is dropped, the
   * runtime told `over_limit` once a minute at most, and a runtime that goes on past the day's bytes is closed with 1008.
   */
  #counted(direction: "in" | "out", now: number, bytes: number, tunnel: WebSocket): boolean {
    const rate = this.#rates[direction];
    const second = Math.floor(now / 1000);
    if (rate.second !== second) {
      rate.second = second;
      rate.count = 0;
    }
    rate.count += 1;
    const dayBytes = this.#dayBytes(now);
    if (direction === "in" && dayBytes >= DAY_BYTES) {
      this.#sides.log("home.dropped", { kind: "day", dir: direction, count: ++this.#dropped[direction] });
      this.#refuse(tunnel, "over_limit");
      return false;
    }
    const overRate = rate.count > MESSAGES_A_SECOND;
    if (overRate || dayBytes + bytes > DAY_BYTES) {
      if (!overRate && this.#day !== undefined) {
        // The day is full: what comes from the runtime after this closes its tunnel until the day ends.
        this.#day.bytes = DAY_BYTES;
        this.#writeDay(true);
      }
      this.#dropped[direction] += 1;
      if (now - this.#droppedLoggedAt[direction] >= OVER_LIMIT_EVERY_MS) {
        this.#droppedLoggedAt[direction] = now;
        this.#sides.log("home.dropped", { kind: overRate ? "rate" : "day", dir: direction, count: this.#dropped[direction] });
      }
      if (now - this.#overLimitToldAt >= OVER_LIMIT_EVERY_MS) {
        this.#overLimitToldAt = now;
        this.#toHome(tunnel, { type: "relay_error", code: "over_limit" });
      }
      return false;
    }
    this.#addDayBytes(now, bytes);
    return true;
  }

  // The day's bytes, kept so a restart doesn't forget them.

  #dayBytes(now: number): number {
    const day = new Date(now).toISOString().slice(0, 10);
    if (this.#day === undefined) {
      const kept = this.#sides.ctx.storage.kv.get<{ day: string; bytes: number }>(DAY_KEY);
      this.#day = { day: kept?.day ?? day, bytes: kept?.bytes ?? 0, writtenAt: now };
    }
    if (this.#day.day !== day) {
      this.#day = { day, bytes: 0, writtenAt: Number.NEGATIVE_INFINITY };
    }
    return this.#day.bytes;
  }

  #addDayBytes(now: number, bytes: number): void {
    if (bytes === 0 || this.#day === undefined) {
      return;
    }
    this.#day.bytes += bytes;
    if (now - this.#day.writtenAt >= DAY_WRITE_EVERY_MS) {
      this.#day.writtenAt = now;
      this.#writeDay(false);
    }
  }

  #writeDay(always: boolean): void {
    if (this.#day !== undefined && (always || this.#day.bytes > 0)) {
      this.#sides.ctx.storage.kv.put(DAY_KEY, { day: this.#day.day, bytes: this.#day.bytes });
    }
  }

  // A device's frames.

  #fromClient(socket: WebSocket, message: string | ArrayBuffer, came: number): void {
    const attachment = clientOf(socket);
    if (attachment === undefined) {
      return;
    }
    // The codec reads every connection as a client's: a companion proves itself inside its channel, not with rule 250's frames (rule 947).
    const received = receiveClientFrame(attachment.phase, message, { role: "client", minor: attachment.minor });
    if (!received.ok) {
      this.#toClient(socket, errorFrame(received, attachment.minor));
      if (received.close) {
        socket.close(closeCodes.refused, received.code);
      }
      return;
    }
    const frame = received.frame;
    const minor = frame.type === "hello" ? frame.minor : attachment.minor;
    const refusal = relayRefusal(attachment.role, minor, frame.type);
    if (refusal === "home_update_needed") {
      this.#toClient(socket, errorFrame({ ok: false, code: refusal }, Math.min(minor, HOME_MINOR)), Math.min(minor, HOME_MINOR));
      socket.close(closeCodes.policy, refusal);
      return;
    }
    if (refusal !== undefined) {
      this.#toClient(socket, errorFrame({ ok: false, code: refusal, ...clientMessageIdOf(frame) }, attachment.minor));
      return;
    }
    switch (frame.type) {
      case "hello":
        this.#welcome(socket, attachment, frame.minor);
        return;
      case "channel_open":
        this.#channelOpen(socket, attachment, frame.handshake, came);
        return;
      case "channel_data":
        if (attachment.channel !== undefined) {
          this.#channelData(socket, attachment.channel, frame.data, came);
        }
        return;
      case "channel_close":
        if (attachment.channel !== undefined) {
          this.#endChannel(attachment.channel, socket);
        }
        return;
      case "mailbox_put":
        this.#mailboxPut(socket, frame);
        return;
      case "heads_get":
        // the account's chain is public: a browser checks every head against its own pin (the client protocol, rule 967)
        this.#toClient(socket, headsAnswer(this.#sides.keys.chainHeads(), frame.requestId, frame.from));
        return;
      default:
        // `ping`: the runtime answers the exact keepalive itself, and the codec's other spellings of it ask nothing of a relay.
        this.#toClient(socket, { type: "pong" });
    }
  }

  /** The relay's `welcome` (the client protocol, rule 947): the home, its state and the newest ticket; no activation key, no sync. */
  #welcome(socket: WebSocket, attachment: ClientAttachment, asked: number): void {
    const minor = Math.min(asked, RELAY_MINOR);
    socket.serializeAttachment({ ...attachment, phase: "open", minor } satisfies ClientAttachment);
    const home = this.#sides.keys.home();
    const binding = this.#binding();
    const { state, since } = this.state();
    const ticket = binding !== undefined && home !== null && binding.device === encodeBase64url(home) ? { ticket: binding.ticket } : {};
    this.#toClient(socket, {
      type: "welcome",
      minor,
      serverMinor: RELAY_MINOR,
      home: { device: encodeBase64url(home ?? new Uint8Array(16)), state, since, ...ticket },
    });
  }

  // The mailbox.

  /** `mailbox_put` (rule 21): checked only for what needs no key, kept in the order taken, answered `mailbox_held`. */
  #mailboxPut(socket: WebSocket, frame: MailboxPutFrame): void {
    const sql = this.#sides.ctx.storage.sql;
    const [held] = sql.exec("SELECT seq FROM relay_mailbox WHERE client_message_id = ?", frame.clientMessageId).toArray();
    if (held !== undefined) {
      this.#toClient(socket, { type: "mailbox_held", clientMessageId: frame.clientMessageId });
      return;
    }
    const size = byteLength(frame.item) + byteLength(frame.intent) + byteLength(frame.keys);
    const [totals] = sql.exec("SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS bytes FROM relay_mailbox").toArray();
    if (Number(totals?.count ?? 0) >= MAX_MAILBOX_ITEMS || Number(totals?.bytes ?? 0) + size > MAILBOX_BYTES) {
      this.#sides.log("home.mailbox", { step: "full", count: Number(totals?.count ?? 0) });
      this.#toClient(socket, { type: "mailbox_refused", clientMessageId: frame.clientMessageId, code: "mailbox_full" });
      return;
    }
    const now = this.#now();
    sql.exec(
      "INSERT INTO relay_mailbox (client_message_id, at, size, item, intent, keys) VALUES (?, ?, ?, ?, ?, ?)",
      frame.clientMessageId,
      now,
      size,
      frame.item,
      frame.intent,
      frame.keys,
    );
    this.#sides.log("home.mailbox", { step: "held", count: Number(totals?.count ?? 0) + 1 });
    this.#toClient(socket, { type: "mailbox_held", clientMessageId: frame.clientMessageId });
    const tunnel = this.#openTunnel();
    if (tunnel !== undefined) {
      this.#deliver(tunnel);
    }
    this.#schedule();
  }

  /**
   * Sends the runtime the items it holds in the order taken, at most 16 without an answer (rule 23). From 1.11 the items moved aside are a
   * second line with 16 of its own, sent with `aside`, so the first goes on with newer items; below it, one line holds them all.
   */
  #deliver(tunnel: WebSocket): void {
    const attachment = tunnelOf(tunnel);
    if (attachment?.phase !== "open") {
      return;
    }
    if ((attachment.minor ?? 0) < ASIDE_MINOR) {
      this.#deliverLine(tunnel, attachment.id, undefined);
      return;
    }
    this.#deliverLine(tunnel, attachment.id, false);
    this.#deliverLine(tunnel, attachment.id, true);
  }

  /** One line of the mailbox: the items aside, the others, or with `undefined` all of them. */
  #deliverLine(tunnel: WebSocket, id: string, aside: boolean | undefined): void {
    const sql = this.#sides.ctx.storage.sql;
    const line = aside === undefined ? "" : " AND aside = ?";
    const lineArgs = aside === undefined ? [] : [aside ? 1 : 0];
    const [flying] = sql.exec(`SELECT COUNT(*) AS count FROM relay_mailbox WHERE sent_to = ?${line}`, id, ...lineArgs).toArray();
    const room = MAILBOX_IN_FLIGHT - Number(flying?.count ?? 0);
    if (room <= 0) {
      return;
    }
    const rows = sql
      .exec(
        `SELECT client_message_id, at, item, intent, keys FROM relay_mailbox WHERE (sent_to IS NULL OR sent_to <> ?)${line} ORDER BY seq LIMIT ?`,
        id,
        ...lineArgs,
        room,
      )
      .toArray();
    for (const row of rows) {
      const clientMessageId = String(row.client_message_id);
      sql.exec("UPDATE relay_mailbox SET sent_to = ? WHERE client_message_id = ?", id, clientMessageId);
      this.#toHome(tunnel, {
        type: "mailbox_item",
        clientMessageId,
        at: Number(row.at),
        item: String(row.item),
        intent: String(row.intent),
        keys: String(row.keys),
        ...(aside === true ? { aside: true } : {}),
      });
    }
  }

  /**
   * `mailbox_ack` with `stale_intent` (rule 23, from 1.11): never a deletion. The item's one-turn intent is checked with the core against the
   * pinned chain and the binding's activation, and the item moves aside only when that check says it opens nothing there now; otherwise it
   * stays where it was, unanswered, so a runtime can't push aside an item it could answer.
   */
  async #stale(tunnel: WebSocket, attachment: TunnelAttachment, clientMessageId: string): Promise<void> {
    const sql = this.#sides.ctx.storage.sql;
    const [row] = sql.exec("SELECT intent, aside FROM relay_mailbox WHERE client_message_id = ? AND sent_to = ?", clientMessageId, attachment.id).toArray();
    if (row === undefined) {
      return;
    }
    const code = Number(row.aside) === 1 ? undefined : await this.#staleCode(String(row.intent));
    if (code === undefined) {
      this.#sides.log("home.mailbox", { step: "stale_kept", count: ++this.#staleKept });
      return;
    }
    sql.exec("UPDATE relay_mailbox SET aside = 1, sent_to = NULL WHERE client_message_id = ?", clientMessageId);
    this.#sides.log("home.mailbox", { step: "aside", code });
    this.#deliver(tunnel);
  }

  /** The core's refusal of a held one-turn intent for the binding's activation, when it is one that opens nothing there now; else undefined. */
  async #staleCode(text: string): Promise<string | undefined> {
    const binding = this.#binding();
    const keys = this.#sides.keys;
    const activation = binding === undefined ? undefined : keys.activationIdOf(decodeBase64url(binding.activation) ?? new Uint8Array());
    const intent = decodeBase64url(text);
    if (activation === undefined || intent === undefined || !(await keys.loadChain(this.#sides.heads))) {
      return undefined;
    }
    const verified = keys.verifyOneTurn({ intent, activation });
    return !verified.ok && STALE_CODES.includes(verified.code) ? verified.code : undefined;
  }

  /** `mailbox_ack` (rule 23): the item goes, and every connection is told `delivered`, or `mailbox_refused` with the runtime's code. */
  #acked(tunnel: WebSocket, attachment: TunnelAttachment, clientMessageId: string, refused: string | undefined): void {
    const sql = this.#sides.ctx.storage.sql;
    const deleted = sql.exec("DELETE FROM relay_mailbox WHERE client_message_id = ? AND sent_to = ?", clientMessageId, attachment.id).rowsWritten;
    if (deleted === 0) {
      return;
    }
    this.#sides.log("home.mailbox", { step: refused === undefined ? "delivered" : "refused", ...(refused === undefined ? {} : { code: refused }) });
    const told: ServerFrame =
      refused === undefined ? { type: "delivered", clientMessageId } : { type: "mailbox_refused", clientMessageId, code: refused.slice(0, 48) };
    for (const socket of this.#openClients()) {
      this.#toClient(socket, told);
    }
    this.#deliver(tunnel);
  }

  #mailboxCount(): number {
    const [row] = this.#sides.ctx.storage.sql.exec("SELECT COUNT(*) AS count FROM relay_mailbox").toArray();
    return Number(row?.count ?? 0);
  }

  // Packages and the move's tail.

  /** `package_ready` (rule 11): the manifest checked with the core, by the home device's background key for this account, and the newest of its purpose kept. */
  #packageReady(manifest: string): void {
    const checked = this.#sides.keys.checkHomeManifest({ manifest: bytesOf(manifest) });
    if (!checked.ok) {
      this.#sides.log("home.package", { step: "refused", code: checked.code });
      return;
    }
    const kept = this.#packages();
    const held = kept[checked.purpose];
    if (held !== undefined && held.seq >= checked.seq) {
      return;
    }
    this.#sides.ctx.storage.kv.put(PACKAGES_KEY, { ...kept, [checked.purpose]: { manifest, package: encodeBase64url(checked.package), seq: checked.seq } });
    this.#sides.log("home.package", { step: "kept", purpose: checked.purpose, parts: checked.parts });
  }

  /**
   * `move_ack` (rule 11): the tail taken, the cloud's copy goes; refused, everything stays and goes again on the next tunnel. With no tail held,
   * `no_tail` is the computer going on with the package it took in (rule 52): a copy the cloud kept whole for it stays, no longer whole.
   */
  async #moveAck(pkg: string, refused: string | undefined): Promise<void> {
    const kv = this.#sides.ctx.storage.kv;
    const tail = kv.get<HeldTail>(TAIL_KEY);
    if (tail === undefined && refused === "no_tail") {
      this.#sides.untailed();
      return;
    }
    if (tail === undefined || tail.package !== pkg) {
      return;
    }
    if (refused !== undefined) {
      this.#sides.log("home.tail", { step: "refused", code: refused });
      return;
    }
    await this.#sides.tailTaken(tail);
    dropTailParts(this.#sides.ctx.storage);
    kv.delete(TAIL_KEY);
    this.#sides.log("home.tail", { step: "taken" });
  }

  /** A piece of the tail's part `part` from `offset` (rule 52): `move_part` with its size and one data message, or `move_part` refused. */
  #movePiece(socket: WebSocket, id: number, part: number, offset: number): void {
    const piece = tailPiece(this.#sides.ctx.storage, this.#sides.ctx.storage.kv.get<HeldTail>(TAIL_KEY), part, offset);
    if (!piece.ok) {
      this.#toHome(socket, { type: "move_part", id, part, refused: piece.code });
      return;
    }
    this.#toHome(socket, { type: "move_part", id, part, size: piece.size });
    // A move's pieces count toward no limit of rule 33's, bounded instead by what the relay holds of the one move (rule 52).
    sendBytes(socket, dataMessage(DATA_MOVE, id, piece.bytes));
  }

  /** `box_home` (rule 54) once the tail is taken, on a tunnel whose minor has it, while the relay holds the move's box backup. */
  #offerBox(socket: WebSocket, minor: number): void {
    const box = this.#sides.ctx.storage.kv.get<HeldBox>(BOX_KEY);
    if (box !== undefined && minor >= MOVE_MINOR && this.#sides.ctx.storage.kv.get<HeldTail>(TAIL_KEY) === undefined) {
      this.#toHome(socket, { type: "box_home", backup: box.backup, size: box.size });
    }
  }

  /** A piece of the box backup (rule 54): only the move's, only while held, only up to its stored size. */
  async #boxPieceTo(socket: WebSocket, id: number, offset: number): Promise<void> {
    const kv = this.#sides.ctx.storage.kv;
    const box = kv.get<HeldTail>(TAIL_KEY) === undefined ? kv.get<HeldBox>(BOX_KEY) : undefined;
    const piece = await boxPiece(this.#sides.box, box, offset).catch(() => ({ ok: false as const, code: "no_box" }));
    if (!piece.ok) {
      this.#toHome(socket, { type: "box_part", id, refused: piece.code });
      return;
    }
    this.#toHome(socket, { type: "box_part", id, size: piece.size });
    sendBytes(socket, dataMessage(DATA_MOVE, id, piece.bytes));
  }

  /** `box_ack` (rule 54): the whole backup taken, it goes from the edge's store and the relay forgets it; a refusal keeps it for the next tunnel. */
  async #boxAck(backup: string, size: number | undefined, refused: string | undefined): Promise<void> {
    const kv = this.#sides.ctx.storage.kv;
    const box = kv.get<HeldBox>(BOX_KEY);
    if (box === undefined || box.backup !== backup) {
      return;
    }
    if (refused !== undefined || size !== box.size) {
      this.#sides.log("home.box", { step: "refused", code: refused ?? "wrong_size" });
      return;
    }
    await this.#sides.box?.delete(box.key);
    kv.delete(BOX_KEY);
    this.#sides.log("home.box", { step: "taken", bytes: box.size });
  }

  /** What the relay held of a move for the computer: its tail and its box backup's pointer (the backup stays the cloud's own). */
  forgetMove(): void {
    const kv = this.#sides.ctx.storage.kv;
    if (kv.get(TAIL_KEY) !== undefined || kv.get(BOX_KEY) !== undefined) {
      dropTailParts(this.#sides.ctx.storage);
      kv.delete(TAIL_KEY);
      kv.delete(BOX_KEY);
    }
  }

  #packages(): { readonly backup?: KeptManifest; readonly move?: KeptManifest } {
    return this.#sides.ctx.storage.kv.get<{ readonly backup?: KeptManifest; readonly move?: KeptManifest }>(PACKAGES_KEY) ?? {};
  }

  // Connect states (rule 32).

  /** `connect_register`: at most 8 pending, each lapsing within 10 minutes; past them `over_limit`. */
  #connectRegister(socket: WebSocket, frame: Extract<ToRelayFrame, { type: "connect_register" }>): void {
    const now = this.#now();
    const states = this.#connectStates(now);
    if (!Object.hasOwn(states, frame.nonce) && Object.keys(states).length >= MAX_CONNECT_STATES) {
      this.#sides.log("home.connect", { step: "over_limit", count: Object.keys(states).length });
      this.#toHome(socket, { type: "relay_error", code: "over_limit" });
      return;
    }
    const lapses = Math.min(frame.lapses, now + CONNECT_LAPSE_MS);
    const kept: ConnectState = {
      lapses,
      ...(frame.kind === undefined ? {} : { kind: frame.kind }),
      ...(frame.connect === undefined ? {} : { connect: frame.connect }),
    };
    this.#putConnectStates({ ...states, [frame.nonce]: kept });
    this.#sides.log("home.connect", { step: "registered", count: Object.keys(states).length + 1 });
    this.#schedule();
  }

  /**
   * `connect_ack`: the runtime took what came for a flow, which the relay then forgets; a code it hasn't exchanged yet stays good for one exchange,
   * kept as its HMAC alone (rule 72, ./issued.ts), as the runtime may wait for a person to connect before it exchanges it.
   */
  async #connectAck(nonce: string): Promise<void> {
    const code = this.#connectStates()[nonce]?.held?.code;
    // The state goes and the code's HMAC is kept together, with nothing awaited between: an exchange either found the state or finds the HMAC.
    const release = (): boolean => {
      const states = this.#connectStates();
      const state = states[nonce];
      if (state?.held === undefined) {
        return false;
      }
      const { [nonce]: _, ...rest } = states;
      this.#putConnectStates(rest);
      return state.exchanged !== true;
    };
    if (code === undefined || this.#issued === undefined) {
      release();
      return;
    }
    await this.#issued.holdCode(code, release);
  }

  /**
   * A code's exchange (rules 32 and 72): good only for a code the callback brought this relay for a flow the runtime registered, once. One the runtime
   * hasn't acknowledged yet is still among the connect states; one it has is held as its HMAC.
   */
  async #takeCode(issued: IssuedTokens, code: string): Promise<boolean> {
    const states = this.#connectStates();
    const encoder = new TextEncoder();
    const wanted = encoder.encode(code);
    for (const [nonce, state] of Object.entries(states)) {
      const held = state.held?.code === undefined ? undefined : encoder.encode(state.held.code);
      if (state.exchanged === true || held === undefined || held.length !== wanted.length || !crypto.subtle.timingSafeEqual(held, wanted)) {
        continue;
      }
      this.#putConnectStates({ ...states, [nonce]: { ...state, exchanged: true } });
      return true;
    }
    return issued.takeCode(code);
  }

  /** Sends the runtime every callback held for it, once each tunnel (rule 32). */
  #deliverConnects(tunnel: WebSocket): void {
    const minor = tunnelOf(tunnel)?.minor ?? 0;
    for (const [nonce, state] of Object.entries(this.#connectStates())) {
      const held = state.held;
      if (held === undefined || (held.status !== undefined && minor < GATEWAY_MINOR)) {
        continue;
      }
      this.#toHome(tunnel, { type: "connect_code", nonce, ...held });
    }
  }

  /** The pending states, those lapsed dropped with what they held. */
  #connectStates(now = this.#now()): Readonly<Record<string, ConnectState>> {
    const held = this.#sides.ctx.storage.kv.get<Record<string, ConnectState>>(CONNECT_KEY) ?? {};
    return Object.fromEntries(Object.entries(held).filter(([, state]) => state.lapses > now));
  }

  #putConnectStates(states: Readonly<Record<string, ConnectState>>): void {
    this.#sides.ctx.storage.kv.put(CONNECT_KEY, states);
  }

  /**
   * A part of a gateway answer, as a data message of kind 2, counted against the tunnel's limits (rules 30 and 33). `later` while this second's
   * messages are spent, so the gateway holds it and nothing is missed; `lost` past the day's bytes or with no tunnel, so it cuts the answer.
   */
  #gatewayData(id: number, payload: Uint8Array): GatewayPart {
    const tunnel = this.#openTunnel();
    if (tunnel === undefined) {
      return "lost";
    }
    const now = this.#now();
    const rate = this.#rates.out;
    if (rate.second === Math.floor(now / 1000) && rate.count >= MESSAGES_A_SECOND) {
      return "later";
    }
    const message = dataMessage(DATA_GATEWAY, id, payload);
    if (!this.#counted("out", now, message.length, tunnel)) {
      return "lost";
    }
    tunnel.send(message);
    return "sent";
  }

  // The state.

  #record(): StateRecord {
    return this.#sides.ctx.storage.kv.get<StateRecord>(STATE_KEY) ?? NEVER_SEEN;
  }

  #observe(event: StateEvent): StateRecord {
    const next = observe(this.#record(), event);
    this.#setRecord(next);
    return next;
  }

  /** Keeps the state, and tells every device a change (rule 20). */
  #setRecord(next: StateRecord): void {
    const before = this.#record();
    this.#sides.ctx.storage.kv.put(STATE_KEY, next);
    if (before.state !== next.state || before.since !== next.since) {
      this.#sides.log("home.tunnel", { step: "state", state: next.state });
      for (const socket of this.#openClients()) {
        this.#toClient(socket, { type: "home_state", state: next.state, since: next.since });
      }
    }
  }

  /** Sets the alarm for the earliest of: a hello's time, a tunnel's quiet, the state's next move by time, and a mailbox item's seven days. */
  #schedule(): void {
    if (!this.#sides.active) {
      return;
    }
    const due: number[] = [];
    for (const socket of this.#tunnels()) {
      const attachment = tunnelOf(socket);
      if (attachment?.phase === "hello") {
        due.push(attachment.helloBy);
      } else if (attachment?.phase === "open" && attachment.ended === undefined) {
        due.push(attachment.heard + QUIET_MS);
      }
    }
    const ends = endsAt(this.#record());
    if (ends !== undefined) {
      due.push(ends);
    }
    for (const state of Object.values(this.#connectStates())) {
      due.push(state.lapses);
    }
    const [oldest] = this.#sides.ctx.storage.sql.exec("SELECT MIN(at) AS at FROM relay_mailbox").toArray();
    if (oldest?.at !== null && oldest?.at !== undefined) {
      due.push(Number(oldest.at) + MAILBOX_KEEP_MS);
    }
    const calls = this.#sides.calls?.due();
    if (calls !== undefined) {
      due.push(calls);
    }
    const peers = this.#sides.peers?.due();
    if (peers !== undefined) {
      due.push(peers);
    }
    const chats = this.#sides.chats?.due();
    if (chats !== undefined) {
      due.push(chats);
    }
    if (due.length === 0) {
      void this.#sides.ctx.storage.deleteAlarm();
      return;
    }
    void this.#sides.ctx.storage.setAlarm(Math.max(this.#now() + 1, Math.min(...due)));
  }

  // What the relay keeps.

  #binding(): Binding | undefined {
    return this.#sides.ctx.storage.kv.get<Binding>(BINDING_KEY);
  }

  #lastTicket(): { readonly at: number; readonly id: Uint8Array } | null {
    const binding = this.#binding();
    return binding === undefined ? null : { at: binding.ticketAt, id: bytesOf(binding.ticketId) };
  }

  #lastProofAt(): number | null {
    return this.#sides.ctx.storage.kv.get<number>(PROOF_KEY) ?? null;
  }

  // Sockets.

  #tunnels(): WebSocket[] {
    return this.#sides.ctx.getWebSockets(HOME_TAG);
  }

  /** The one open, accepted tunnel, if any (rule 7). */
  #openTunnel(): WebSocket | undefined {
    return this.#tunnels().find((socket) => {
      const attachment = tunnelOf(socket);
      return attachment?.phase === "open" && attachment.ended === undefined;
    });
  }

  #clients(): WebSocket[] {
    return this.#sides.ctx.getWebSockets(RELAY_CLIENT_TAG);
  }

  #openClients(): WebSocket[] {
    return this.#clients().filter((socket) => clientOf(socket)?.phase === "open");
  }

  #holderOf(channel: number): WebSocket | undefined {
    return this.#clients().find((socket) => clientOf(socket)?.channel === channel);
  }

  #channelCount(): number {
    return this.#clients().filter((socket) => clientOf(socket)?.channel !== undefined).length;
  }

  #toHome(socket: WebSocket, frame: ToHomeFrame): void {
    trySend(socket, encodeRelayFrame("to_home", frame, tunnelOf(socket)?.minor ?? HOME_SPEC_MINOR));
  }

  /** The account's ledger to a tunnel whose minor takes it (rule 28). */
  #tellLedger(socket: WebSocket, minor: number): void {
    const ledger = this.#sides.ledger;
    if (ledger !== undefined && minor >= LEDGER_MINOR) {
      const told = ledger();
      // A tunnel below the minor that adds the plan is sent the ledger without it: the frame's tables hold none of those members there.
      const { start, used, by, day, daySparks, calls } = told;
      this.#toHome(socket, { type: "ledger", ...(minor >= LEDGER_PLAN_MINOR ? told : { start, used, by, day, daySparks, calls }) });
    }
  }

  #toClient(socket: WebSocket, frame: ServerFrame, minor = clientOf(socket)?.minor ?? HOME_MINOR): void {
    trySend(socket, encodeServerFrame(frame, minor));
  }
}

/** What a verified ticket tells the relay (crypto objects rule 269). */
interface VerifiedTicket {
  readonly id: Uint8Array;
  readonly device: Uint8Array;
  readonly activation: Uint8Array;
  readonly key: Uint8Array;
  readonly at: number;
}

/** A chain check's refusal as the relay tells it (rule 5): the home named by no head, or another device, apart from a bad ticket or proof. */
function chainRefusal(code: "ticket_refused" | "proof_refused", detail: string): { readonly code: string; readonly detail?: string } {
  if (detail === "not_home" || detail === "no_chain") {
    return { code: "not_home" };
  }
  return detail === "wrong_device" ? { code: "not_the_home" } : { code, detail };
}

/** A data message to the tunnel; one that can't go now is dropped, as the runtime asks for its piece again. */
function sendBytes(socket: WebSocket, bytes: Uint8Array): void {
  try {
    socket.send(bytes);
  } catch {
    // Closed already.
  }
}

function tunnelOf(socket: WebSocket): TunnelAttachment | undefined {
  const attachment = socket.deserializeAttachment() as TunnelAttachment | ClientAttachment | null;
  return attachment?.kind === "tunnel" ? attachment : undefined;
}

function clientOf(socket: WebSocket): ClientAttachment | undefined {
  try {
    const attachment = socket.deserializeAttachment() as TunnelAttachment | ClientAttachment | null;
    return attachment?.kind === "client" ? attachment : undefined;
  } catch {
    return undefined;
  }
}

function clientMessageIdOf(frame: object): { readonly clientMessageId?: string } {
  return "clientMessageId" in frame && typeof frame.clientMessageId === "string" ? { clientMessageId: frame.clientMessageId } : {};
}

/** A connection's attachment once its channel ended. */
function withoutChannel(attachment: ClientAttachment): ClientAttachment {
  const { channel: _, ...rest } = attachment;
  return rest;
}

/** An opaque member's bytes; text that encodes none reads as no bytes, which the core refuses. */
function bytesOf(text: string): Uint8Array {
  return decodeBase64url(text) ?? new Uint8Array();
}

function byteLength(text: string): number {
  return Math.floor((text.length * 3) / 4);
}

/** What the callback brought for a flow, as `connect_code` carries it: a code, an error, or Composio's status and account. */
function heldOf(query: CallbackQuery): NonNullable<ConnectState["held"]> {
  if (query.code !== undefined && query.error === undefined && query.status === undefined) {
    return [...query.code].length <= 4096 && query.code.length > 0 ? { code: query.code } : { error: "invalid_request" };
  }
  if (query.status !== undefined && query.code === undefined) {
    const status = VALUE_TOKEN.test(query.status) ? query.status : "failed";
    return query.account !== undefined && ID.test(query.account) ? { status, account: query.account } : { status };
  }
  return { error: query.error !== undefined && VALUE_TOKEN.test(query.error) && query.error.length <= 64 ? query.error : "failed" };
}

/** A relay's mailbox from before 1.11 gains the column that marks an item moved aside (rule 23). */
function addAsideColumn(sql: SqlStorage): void {
  const columns = sql
    .exec("PRAGMA table_info(relay_mailbox)")
    .toArray()
    .map((column) => String(column.name));
  if (!columns.includes("aside")) {
    sql.exec("ALTER TABLE relay_mailbox ADD COLUMN aside INTEGER NOT NULL DEFAULT 0");
  }
}

/** A frame of the route as a tunnel of `minor` reads it: before `PEER_BY_MINOR` the relay doesn't say which answers to a put are its own. */
function spokenAt(frame: PeerToHomeFrame, minor: number): PeerToHomeFrame {
  if (frame.type !== "peer_put_result" || minor >= PEER_BY_MINOR) {
    return frame;
  }
  const { by: _by, ...before } = frame;
  return before;
}
