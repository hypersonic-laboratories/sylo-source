// The person's connected accounts, inside their Durable Object (docs/specs/connectors/v1.md): connecting one (a flow's state and PKCE verifier,
// the callback, the code exchange, the sealed record), using one for a handler (`ctx.connectors`, with renewals and lapses), removing one, and the
// sub-intents naming `connectors` all of it waits for. Tokens are only ever opened for the call that needs them, and never logged or sent.
// A connection's calls go through the backend its record names: our own client's, or Composio's, which holds the grant itself, and which a
// connection through it is made at, checked with, lapsed by and removed from (connectors spec, rules 71 to 80).
import { CommandError } from "@sylo/cli/command";
import {
  type AppToolAnswer,
  type AppToolCall,
  CallNotSent,
  type CatalogAsk,
  type CatalogTool,
  type CatalogueApp,
  type ConnectedAccount,
  type ConnectedApp,
  type ConnectionChoice,
  type ConnectionLevel,
  type ConnectionWanted,
  type Connectors,
} from "@sylo/cli/context";
import { catalogueId, catalogueRow, searchRows } from "@sylo/connectors/catalogue";
import { type CatalogueMark, connectorOf, entryOfRecord, genericEntryFor, markOf } from "@sylo/connectors/catalogue-entry";
import { ComposioConnection, type ComposioService, NO_COMPOSIO } from "@sylo/connectors/composio";
import {
  type AccessTokens,
  type ApiFetch,
  CallFailure,
  type ConnectionHost,
  type ConnectionView,
  ProviderConnection,
  type ProviderRequest,
  type ProviderResponse,
  type Renewed,
} from "@sylo/connectors/connection";
import { consentUrl } from "@sylo/connectors/consent";
import { type ApiCall, grantedLevel, levelAllows, type ProviderDefinition } from "@sylo/connectors/definition";
import type { ConnectorEntry } from "@sylo/connectors/entry";
import { McpConnection } from "@sylo/connectors/mcp";
import { type ClientCredentials, exchangeCode, type IssuedTokens, type Renewal, renewTokens, revokeToken, type TokenFetch } from "@sylo/connectors/oauth";
import {
  type AllowedClasses,
  allowedClasses,
  changePermissions,
  checkPermissionsAction,
  coveredClasses,
  offeredClasses,
  permits,
} from "@sylo/connectors/permissions";
import { CONNECTORS, connectorFor, connectorsServing, providerFor } from "@sylo/connectors/providers";
import { ENFORCED } from "@sylo/connectors/scopes";
import type { OutcomeInbox } from "@sylo/loop/turns";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ConnectorPermissionsFrame, PermissionsResultFrame } from "@sylo/protocol/client/connector-permissions";
import {
  type ConnectAccountFrame,
  type DisconnectAccountFrame,
  type ListedConnector,
  MAX_HELD_CONNECTIONS,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import {
  type ComposioRecord,
  type ConnectionPermissions,
  type ConnectionRecord,
  catalogueMarkOf,
  decodeConnectionRecord,
  type GrantReach,
  isComposioRecord,
  type NativeRecord,
  type PermissionLevel,
  permissionLevels,
  permissionsOf,
  reachBeyond,
  reachOf,
  recordBackend,
  widerOf,
  widerReach,
  withCatalogueMark,
  withPermissions,
  withReach,
  withWider,
} from "@sylo/protocol/connectors/record";
import type { Booker } from "../account-spend.ts";
import { type Log, logEvent } from "../log.ts";
import { type FlowContext, type RecordContext, SealedStoreUnavailable } from "../sealed-store.ts";
import { schemeOfSocket } from "../sockets.ts";
import type { StickerSighting } from "../stickers.ts";
import type { RecordAnswer, SyloBackend } from "../sylo-backend.ts";
import type { HeadSource, Holder, LiveIntent, SyloKeys } from "../sylo-keys.ts";
import { cardAppOf, chooseHeld, type Held, LevelTooLow, numbered, tooLow } from "./choose.ts";
import {
  COMPOSIO_USER_KEY,
  checkGrant,
  composioUserFor,
  composioUserOf,
  hasEnded,
  isUsable,
  manageSignal,
  reconcile,
  type Verified,
  verifyAccount,
  wasAsked,
} from "./composio/accounts.ts";
import { type AuthConfigResult, authConfigFor } from "./composio/auth-configs.ts";
import type { ComposioAccountState, ComposioConfigs, ComposioLink, ComposioPort } from "./composio/client.ts";
import { GrantEvidence, type Pending } from "./composio/evidence.ts";
import { dayLimitError } from "./day-limit.ts";
import { LateAccess } from "./late.ts";
import { RefusedLevels, type RefusedWhere } from "./refused.ts";
import type { ConnectSettings, ReturnKind } from "./settings.ts";
import type { ComposioFlow, ConnectorStore, Ended, Flow, HeldApp, HeldRecord, NativeFlow } from "./store.ts";

/** How long a flow waits for the provider's answer and a sub-intent (connectors spec, rule 14, provisional). */
export const FLOW_MS = 10 * 60_000;
/** How long the sync tells of a flow or removal that ended (client protocol, rule 109, provisional). */
export const RESULT_SYNC_MS = 10 * 60_000;
/** How long a handler waits for a device's sub-intent (commands spec, rule 45, provisional). */
export const INTENT_WAIT_MS = 20_000;
/**
 * How long a command in a turn waits for a device's sub-intent, counted from when the devices were asked (provisional): the ask goes out when the
 * turn starts (`warm`), so by the time a command runs part of this has passed. Past it the command is answered at once that the phone is needed,
 * and the turn goes on; the ask stays open, and what the phone then opens is told to the conversation (`LateAccess`). A turn never waits out
 * `INTENT_WAIT_MS` for a device. Seven seconds, not two: a phone launched cold, or woken in the background on iOS, takes a few seconds to sign.
 */
export const INTENT_TURN_WAIT_MS = 7_000;
/**
 * A turn with no device connected waits as one with a device does when a device was connected this recently (provisional): it is reconnecting
 * or launching, and answers in a moment. A phone away for longer, or never seen by this object, is not waited for: the turn is answered at once.
 */
export const INTENT_RECONNECT_MS = 60_000;
/** Which grant started each browser flow, by `connectId`: kept beside the flows rather than in their table, whose layout is the saved storage's. */
const BROWSER_FLOWS_KEY = "connect_browser_flows";
/** What `BROWSER_FLOWS_KEY` keeps for a flow a full device started; a grant's id is 43 characters of base64url, so no grant is ever this. */
const DEVICE_ORIGIN = "device";

/** The browser grant a connection is started under (rule 1039): a flow it starts is held to what a browser may do and ends with the grant. */
export interface BrowserStart {
  readonly grant: string;
}
/** How long the ask for a sub-intent stays open after a command was answered that the phone is needed, for a phone that comes back (provisional). */
export const INTENT_LATE_MS = 5 * 60_000;
/** How much of a provider's grace for a refresh token that may go twice is kept back for the answer to come (rule 100, provisional). */
export const RETRY_MARGIN_MS = 5_000;
/** An exchange taking longer than this past its flow's end was cut off by a restart. */
const EXCHANGE_GRACE_MS = 60_000;
/** The most pages of connections read from the backend at once. */
const MAX_PAGES = 10;
/** Set once this storage has read the backend's connections: from then on it holds every one this object wrote. */
const LISTED_KEY = "connectionsListed";
/** When the person's accounts at Composio were last compared with their records (rule 78). */
const RECONCILED_KEY = "composioReconciledAt";
/** How often at most the reconcile runs, under a live sub-intent (provisional). */
export const RECONCILE_MS = 6 * 60 * 60_000;
/**
 * Where a connection's grant could not be asked about, by the Composio account its record holds (a connect makes a new account, so a grant just asked about
 * starts again): `{ since, misses }`, when the reconcile first could not ask and how many reconciles in a row since could not either. Content-free, never
 * logged. A grant nobody can ask about is kept only so long as Composio or the provider may be down (rule 78).
 */
const UNCHECKED_SINCE = "composioGrantUncheckedSince:";
/** How many reconciles in a row must fail to ask before a connection lapses unrevoked (provisional). */
export const UNCHECKED_MISSES = 4;
/** How long those reconciles must span at least, whoever opens Sylo and however often (provisional): a day. */
export const UNCHECKED_MAX_MS = 24 * 60 * 60_000;

/**
 * The most requests to Composio one turn or run may make in any minute (provisional), a share of the person's minute (`COMPOSIO_MINUTE_CAP`, 60):
 * a model that loops searches stops here with the rest of the minute left for the other turns and for what the person asks next, instead of
 * running the whole minute out and failing a request half way through a search.
 */
export const TURN_BURST_REQUESTS = 40;
const BURST_MS = 60_000;
/**
 * The longest a request waits for its place in the turn's share before it is turned away (provisional): a turn that fans out many one-request
 * reads reaches the share part way through a minute, and the place that frees next is usually seconds off. Any longer and the answer would
 * come later than the person would wait for the one request, so that one is refused and the model answers from what it has.
 */
export const BURST_WAIT_MS = 20_000;

/** Waits `ms` and says so, or says not (false) as soon as `signal` aborts: the turn was stopped, and a request after it is not wanted. */
function pause(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const aborted = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", aborted);
      resolve(true);
    }, ms);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

const KIND = "connection";
const SCOPE = "connectors";
/** The most rows a catalogue lookup by name returns (rule 272). */
const CATALOGUED_MAX = 6;
/** The most generic (catalogue) connections a person holds (rule 137). */
const GENERIC_CAP = 40;
const encoder = new TextEncoder();

/**
 * The requests one turn or run made in the last minute, to hold it to `TURN_BURST_REQUESTS`. The handlers of an emailed-code look-up share one for
 * as long as the Sylo lives, which is still only 40 in any minute: a look-up that polls is stopped by it, not left running.
 */
export class RequestBurst {
  readonly #now: () => number;
  readonly #wait: (ms: number, signal: AbortSignal) => Promise<boolean>;
  #made: number[] = [];

  constructor(now: () => number, wait: (ms: number, signal: AbortSignal) => Promise<boolean> = pause) {
    this.#now = now;
    this.#wait = wait;
  }

  /**
   * Counts a request that is about to leave and gives back how to uncount it. A minute that already holds the turn's share makes the request
   * wait for the place that frees next, when that is within `BURST_WAIT_MS` and the turn is still going; only a wait that cannot fit turns it
   * away (undefined). A request that then never left (one of our own caps refused it) is uncounted, so only requests that went out use a share.
   */
  async take(signal: AbortSignal): Promise<(() => void) | undefined> {
    const started = this.#now();
    for (;;) {
      const now = this.#now();
      this.#made = this.#made.filter((at) => now - at < BURST_MS);
      if (this.#made.length < TURN_BURST_REQUESTS) {
        this.#made.push(now);
        return () => {
          const at = this.#made.lastIndexOf(now);
          if (at >= 0) {
            this.#made.splice(at, 1);
          }
        };
      }
      // A waiter sleeps until the oldest request ages out and isn't woken when a request is given back. It is refused only when it looks again after
      // waking and another waiter took the place first and the next one frees later than it may still wait; a give-back never refuses anyone.
      const frees = (this.#made[0] ?? now) + BURST_MS - now;
      if (signal.aborted || now - started + frees > BURST_WAIT_MS || !(await this.#wait(frees, signal))) {
        return undefined;
      }
    }
  }
}

export type IntentReason = "connect" | "use" | "disconnect";

/**
 * What the edge's callback hands your Sylo (rules 17 and 73): the nonce of `state`, and the code or error, or Composio's `status` and
 * `connected_account_id`, each only when it appeared once.
 */
export interface CallbackQuery {
  readonly nonce: string;
  readonly code?: string;
  readonly error?: string;
  readonly status?: string;
  readonly account?: string;
  /** RFC 9207's `iss`, which a custom flow holds to its issuer. */
  readonly iss?: string;
}

/** A Connect Link the relay's gateway made (connectors rule 107): with the relay's Composio user and the auth config it chose for the flow. */
export interface HomeLink extends ComposioLink {
  readonly user: string;
  readonly auth: string;
}

/** What connecting accounts reaches through the relay where your Sylo lives on the person's computer (connectors spec, rules 105 to 107). */
export interface ConnectorsAtHome {
  /** Registers a flow's nonce with the relay (rule 105); false when it can't now (no tunnel, or as many pending as the relay keeps). */
  register(flow: { readonly nonce: string; readonly lapses: number; readonly kind: ReturnKind; readonly connect: string }): boolean;
  /** The flow no longer holds a place at the relay: its answer came, or it ended. */
  done(nonce: string): void;
  /** A Connect Link for a registered flow, made by the gateway (rule 107). */
  link(input: { readonly connector: string; readonly level: PermissionLevel; readonly nonce: string }, signal: AbortSignal): Promise<HomeLink>;
  /** The token endpoint's fetch for a provider (rule 106): a confidential client's through the gateway. */
  tokenFetch(definition: ProviderDefinition): TokenFetch;
  /** Whether a person is connected now, whom a code's exchange and a revocation wait for (rule 106). */
  personHere(): boolean;
}

/** What the cloud tells of the refresh tokens our client issued this account (`../home/issued.ts`). */
export interface IssuedRecord {
  took(provider: string, sent: string | undefined, text: string): Promise<void>;
  revoked(provider: string, token: string): Promise<void>;
}

/** The callback's answer: where the browser goes on to, or `unknown_state` (rule 18). */
export type CallbackAnswer = { readonly ok: true; readonly returnKind: ReturnKind; readonly connectId: string } | { readonly ok: false };

export interface ConnectorsHost {
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  /** Told when a call goes out to a connected account, with the connector's catalogue id: for the anonymous counts, nothing of the call. */
  readonly used?: (provider: string) => void;
  readonly store: ConnectorStore;
  readonly kv: DurableObjectStorage["kv"];
  readonly keys: SyloKeys;
  readonly backend: SyloBackend | undefined;
  readonly settings: ConnectSettings;
  /** This object's id: a flow's `state` names it, so the edge reaches it from the callback (rule 14). */
  readonly route: string;
  readonly heads: HeadSource;
  /** Registers an intent with the backend once, before anything is read or written under it. */
  readonly register: (intent: LiveIntent) => Promise<boolean>;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Sends to every connection that takes the frame's type. */
  readonly broadcast: (frame: ServerFrame) => void;
  /** Keeps the object at work that goes on after a frame's or request's answer. */
  readonly keepAlive: (work: Promise<unknown>) => void;
  readonly report: (error: unknown) => void;
  readonly now: () => number;
  /** The person's time zone by its IANA name, as a device last reported it; none when none has. A refusal for the day's cap says when it ends in it. */
  readonly zone?: () => string | undefined;
  /** Whether any of the person's devices is connected now to answer a request for a sub-intent. Absent, one is taken to be. */
  readonly online?: () => boolean;
  /**
   * When a full device was last connected: now while one's connection is open (its hello or sync still under way included), when the last one
   * closed otherwise, none when this object has seen none. Absent, none is known.
   */
  readonly lastOnline?: () => number | undefined;
  /** Wakes the turns to take an outcome that came: the phone answered what a command waited on (`LateAccess`). */
  readonly toTurns?: () => void;
  /**
   * The sticker desk, told once an account ended connected: its provider, and how many accounts are connected now, this one counted. It
   * queues, and never fails or holds up the flow.
   */
  readonly saw?: (seen: StickerSighting) => void;
  /**
   * The journal, told once an account ended connected or disconnected (client protocol, rule 316): the provider's name and, for a
   * connection, the level granted, never the account. It queues, and never fails or holds up the flow.
   */
  readonly journal?: { connection(kind: "connector.connected" | "connector.disconnected", provider: string, level?: string): void };
  /**
   * The Composio adapter `composio` connections are made at and call through. Absent, nothing connects through Composio, their calls fail
   * `unavailable` before anything is sent, and removing one fails `unavailable` and keeps its record.
   */
  readonly composio?: ComposioPort;
  /**
   * `composio`, booking what its calls cost through `books`, the work's guards, instead of the account's own: a task's connector calls are the work's, so a task a Hub app's call started books
   * them as the app's too (`handlers`). Absent, a call is booked as `composio` books it.
   */
  readonly composioFor?: (books: Booker) => ComposioPort | undefined;
  /** What finds or makes the auth config of a generic connect (rule 134): the cloud adapter. Absent at a home, and where no adapter is configured. */
  readonly configs?: ComposioConfigs;
  /**
   * Where your Sylo lives on the person's computer, what only our cloud holds, reached through its relay (connectors spec, rules 105 to 107):
   * each flow's nonce registered there before its consent URL or Connect Link goes out, the Connect Link the gateway makes, and each provider's
   * token calls, a confidential client's through the gateway. Absent in the cloud.
   */
  readonly home?: ConnectorsAtHome;
  /**
   * In the cloud, where our client's token calls leave from this object: told each refresh token our client issued this account, used or
   * revoked, kept as its HMAC (`../home/issued.ts`), so a renewal the account's relay's gateway makes once its Sylo moved home is one of ours
   * (the home spec, rule 72; connectors rule 108). Absent at home, and where the edge holds no key for it.
   */
  readonly issued?: IssuedRecord;
  /**
   * What checks a device's raise of a connection's permissions (connectors spec, rule 90): the crypto core's decoding of an action object, and
   * the account's chain verifying an approval of it. Absent, no class can be turned on (`approval_required`); turning classes off still works.
   */
  readonly raises?: PermissionRaises;
  /**
   * Told once a connection's permissions changed (rule 92): its id, its connector and the new version, which whatever rests on the old set (a
   * standing approval) listens for to end. It queues, and never fails or holds up the change.
   */
  readonly permissionsChanged?: (change: PermissionsChanged) => void;
  /** Told once a connection was removed (rule 27): its id, so what rests on it (a pre-approval) ends. It never fails or holds up the removal. */
  readonly removed?: (connection: string) => void;
  /** Told after the connections held changed, or the backend's list was read for the first time (client protocol, rule 1038): the browsers are told them again. */
  readonly held?: () => void;
  /**
   * Whether a browser's grant is live now: not ended, cancelled or removed, and not past its `exp` (client protocol, rule 255). A flow a browser started finishes only
   * while it is, whoever's keys are held and however the grant ended, so no timer has to have run; absent, none is, and such a flow ends `grant_ended`.
   */
  readonly grantLive?: (grant: string) => boolean;
}

/**
 * Where a connection stands for a pre-approval (the client protocol, rule 801; the commands spec, rule 159): its permissions version now,
 * and whether its `act` class is both allowed and covered (rules 86 and 87); or why it can't be read.
 */
export type Standing =
  | { readonly ok: true; readonly version: number; readonly act: boolean }
  | { readonly ok: false; readonly code: "not_found" | "not_connected" | "declined" | "unavailable" };

/** The crypto core's checks a raise of permissions needs, run in the person's own Durable Object (rule 90). */
export interface PermissionRaises {
  /** An action object decoded as the crypto objects spec's rule 48 says, checking no signature. */
  decodeAction(bytes: Uint8Array): { readonly ok: true; readonly object: Readonly<Record<string, unknown>> } | { readonly ok: false; readonly code: string };
  /**
   * A device's approval of `action` checked as the crypto objects spec's rule 78 says, for the kind `app`, this connection and the change's
   * request as its run: signed with a presence key of one of the person's devices, within its time.
   */
  verify(input: {
    readonly approval: Uint8Array;
    readonly action: Uint8Array;
    readonly connection: string;
    readonly run: string;
  }): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
}

/** A change of a connection's permissions that was written (rule 92). */
export interface PermissionsChanged {
  readonly connection: string;
  readonly provider: string;
  readonly allow: readonly PermissionLevel[];
  readonly version: number;
}

/** A connection's classes (rules 85 to 87): offered by its connector, allowed by the person, covered by its grant. */
interface Classes {
  readonly offered: readonly PermissionLevel[];
  readonly allowed: AllowedClasses;
  readonly covered: readonly PermissionLevel[];
}

/** What rule 89's checks make of a change: the record it is of, the classes on now, whether it raises any, and what to write, if anything. */
type CheckedChange =
  | {
      readonly ok: true;
      readonly record: ConnectionRecord;
      readonly allowed: AllowedClasses;
      readonly raised: boolean;
      readonly next: ConnectionPermissions | undefined;
    }
  | { readonly ok: false; readonly code: string };

/** A record read back from the backend: what it holds, its version, and the envelope it came in. */
interface Opened extends Held {
  readonly envelope: Uint8Array;
}

interface Waiter {
  resolve(intent: LiveIntent): void;
  reject(code: "declined" | "unavailable" | "away"): void;
}

/**
 * How long a handler may hold on for a device's sub-intent: `turn` for a handler in the person's conversation, which never waits long for a device
 * and is answered that the phone is needed when none has answered; `background` for any other, which waits the whole 20 seconds (rule 45).
 */
export type IntentWait = "turn" | "background";

export class SyloConnectors {
  readonly #host: ConnectorsHost;
  readonly #log: Log;
  /** The intent requests open now, by reason (client protocol, rule 102). */
  readonly #requests = new Map<IntentReason, string>();
  /** Handlers waiting for a sub-intent to use a connection with. */
  readonly #waiters = new Set<Waiter>();
  /** When the devices were asked for the sub-intent for `use` that is open now (`INTENT_TURN_WAIT_MS` counts from it). */
  #askedAt = 0;
  /** Whether the open ask for `use` is kept open past the handlers waiting on it, for a phone that comes back (`INTENT_LATE_MS`). */
  #kept: ReturnType<typeof setTimeout> | undefined;
  /** What commands answered that the phone is needed come back to when it answers. */
  readonly #late: LateAccess;
  /** What was refused `level_too_low`, told to its chat once the person turns the level on (client protocol, rules 291 and 798). */
  readonly #refused: RefusedLevels;
  /** Renewals under way, by connection: a call needing one already under way waits for it (rule 25). */
  readonly #renewals = new Map<string, Promise<Renewed>>();
  /** How many flows of each provider family are between their exchange and their record (rule 97). */
  readonly #familyFlows = new Map<string, number>();
  /** The flows this activation is exchanging: one marked so that isn't among them was cut off by a restart. */
  readonly #exchanging = new Set<string>();
  /** Writes of connection records, one at a time, so the versions this object keeps follow each other. */
  #writing: Promise<unknown> = Promise.resolve();
  #lapseTimer: ReturnType<typeof setTimeout> | undefined;
  /** The deletions at Composio under way: one run at a time. */
  #draining: Promise<void> | undefined;
  /** Whether a start under a browser grant is being made now: one at a time per grant, memory only. */
  readonly #browserStarting = new Set<string>();
  /** Connect Links being made: their accounts exist at Composio before their flows do here, so the reconcile takes none for an orphan. */
  #linking = 0;
  /** How wide Sylo got each person's grant, by connector and subject (`GrantEvidence`). */
  readonly #evidence: GrantEvidence;

  constructor(host: ConnectorsHost) {
    this.#host = host;
    host.store.watch(() => host.held?.());
    this.#evidence = new GrantEvidence(host.kv);
    this.#log = host.log ?? logEvent;
    this.#late = new LateAccess(host.now);
    this.#refused = new RefusedLevels(host.now);
  }

  /** What reaches the turns once the phone answers what a command was told it needed it for. */
  get outcomes(): OutcomeInbox {
    return this.#late.outcomes;
  }

  /** What reaches the turns once the person turns on a level a command was refused for. */
  get levelOutcomes(): OutcomeInbox {
    return this.#refused.outcomes;
  }

  /**
   * Asks the devices for a sub-intent naming `connectors` now, when a turn starts, instead of when one of its commands first needs it: the ask runs
   * beside the first model call, so a device that answers in a moment has answered before a command wants it. Nothing waits on it. Asked only for
   * a person who holds an account, which is the person a command would open a device for; not when a sub-intent is live already.
   */
  warm(): void {
    if (this.#host.keys.holds(SCOPE) || accountsHeld(this.#host.store.records()) === 0) {
      return;
    }
    // An ask kept open from earlier work is told again, and the turn's wait counts from now: a device that could not sign it then signs it now.
    if (this.#retell("use")) {
      this.#askedAt = this.#host.now();
    }
    this.#request("use");
    this.#keepOpen();
  }

  /** Whether the backend's list has been read and this object holds no account: nothing for a command to open a device for. */
  #nothingHeld(): boolean {
    return this.#host.kv.get(LISTED_KEY) === true && accountsHeld(this.#host.store.records()) === 0;
  }

  /**
   * A device connects an account (client protocol, rule 105; connectors spec, rule 14): the flow's state and verifier, the verifier sealed to
   * `connectors`, and the consent URL to the asking connection alone. A provider this Sylo can't connect is `unknown_provider`.
   *
   * A browser's companion may start one too (rule 1039), under its grant, which must name `connectors`: the flow is finished by the keys the server holds for
   * that grant, so no device is asked. What a browser may do is held narrow: `return` `web` and level `read` only, a record made from its flow allows `read` until
   * a device raises it, an account already connected keeps what the person allowed, and the flow ends with the grant. It starts one at a time per grant (a new one
   * ends the last, `superseded`). A browser's refusals go to its
   * connection alone and are kept nowhere.
   */
  async connect(socket: WebSocket, frame: ConnectAccountFrame, browser?: BrowserStart): Promise<void> {
    if (browser === undefined) {
      await this.#connect(socket, frame, undefined);
      return;
    }
    const now = this.#host.now();
    this.settle(now);
    if (this.#host.store.knows(frame.connectId)) {
      return;
    }
    const refuse = (code: string): void => this.#refuse(socket, frame, browser, code);
    if (frame.return !== "web") {
      refuse("unknown_provider");
      return;
    }
    if (frame.level !== "read") {
      refuse("level_not_offered");
      return;
    }
    if (this.#browserStarting.has(browser.grant)) {
      refuse("limit_reached");
      return;
    }
    this.#browserStarting.add(browser.grant);
    try {
      await this.#connect(socket, frame, browser);
    } finally {
      this.#browserStarting.delete(browser.grant);
    }
    this.#supersedeBrowserFlows(browser.grant, frame.connectId, now);
  }

  /**
   * A start that ends before it made a flow. A device's is told to every connection and kept for the sync of the next 10 minutes; a browser's goes to its own
   * connection alone and is kept nowhere, so a browser can't fill every connection's sync with refusals.
   */
  #refuse(socket: WebSocket, frame: ConnectAccountFrame, browser: BrowserStart | undefined, code: string): void {
    if (browser === undefined) {
      this.#end({ connectId: frame.connectId, at: this.#host.now(), outcome: "failed", code });
      return;
    }
    this.#host.sendTo(socket, { type: "account_result", connectId: frame.connectId, outcome: "failed", code });
  }

  /** A flow is under way: logged, and by whom, which ties the flow to that grant (a browser's) or to a device until it ends. */
  #started(connectId: string, browser: BrowserStart | undefined, more: { readonly backend?: "composio" }): void {
    this.#tie(connectId, browser === undefined ? DEVICE_ORIGIN : browser.grant);
    this.#log("connect.started", browser === undefined ? more : { ...more, from: "companion" });
  }

  /** The grant's other flows still waiting for the person or for keys end `superseded` once its new one has started: one is open at a time. */
  #supersedeBrowserFlows(grant: string, keep: string, now: number): void {
    const flows = this.#flowsOfGrant(grant);
    if (!flows.some((flow) => flow.connectId === keep)) {
      return;
    }
    for (const flow of flows) {
      if (flow.connectId !== keep) {
        this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "superseded" }, flow.nonce);
      }
    }
  }

  /** What each open flow was started by: a browser's grant, or `DEVICE_ORIGIN`. */
  #origins(): Record<string, string> {
    const kept = this.#host.kv.get(BROWSER_FLOWS_KEY);
    const found: Record<string, string> = {};
    if (typeof kept === "object" && kept !== null) {
      for (const [connectId, grant] of Object.entries(kept)) {
        if (typeof grant === "string") {
          found[connectId] = grant;
        }
      }
    }
    return found;
  }

  /**
   * Whether a browser may have started `flow`. A device's flow is the one kind that is noted as such: a flow with no note (storage lost it, or it began before
   * origins were kept) is taken for a browser's, which can only do less (read, never narrowing a held account, and only while a grant it cannot name lives).
   */
  #fromBrowser(flow: Flow): boolean {
    return this.#origins()[flow.connectId] !== DEVICE_ORIGIN;
  }

  /** The grant that started `flow`, when a browser did and the note of it is kept. */
  #grantOf(flow: Flow): string | undefined {
    const origin = this.#origins()[flow.connectId];
    return origin === DEVICE_ORIGIN ? undefined : origin;
  }

  /** `connectId`'s flow was started under `grant`, or (with none) is over: what is kept of it goes. */
  #tie(connectId: string, grant: string | undefined): void {
    const ties = this.#origins();
    if (grant === undefined ? !(connectId in ties) : ties[connectId] === grant) {
      return;
    }
    if (grant === undefined) {
      delete ties[connectId];
    } else {
      ties[connectId] = grant;
    }
    this.#host.kv.put(BROWSER_FLOWS_KEY, ties);
  }

  /** The flows `grant` started that have not been exchanged yet (waiting for the person, or matched), oldest first. */
  #flowsOfGrant(grant: string): Flow[] {
    const ties = this.#origins();
    return this.#host.store.flows().filter((flow) => (flow.state === "consent" || flow.state === "matched") && ties[flow.connectId] === grant);
  }

  /**
   * A person stops a connection they started (rule 1042): the flow ends `failed` with `cancelled` for every connection, so finishing at the provider afterwards
   * finds nothing waiting, and the account its link made is let go. A browser's (`browser`) is for its own grant's flows alone; a flow already being exchanged, over
   * or unknown is left as it is.
   */
  cancel(connectId: string, browser?: BrowserStart): void {
    const flow = this.#host.store.flows().find((open) => open.connectId === connectId);
    if (flow === undefined || flow.state === "exchanging" || (browser !== undefined && this.#grantOf(flow) !== browser.grant)) {
      return;
    }
    this.#end({ connectId, at: this.#host.now(), outcome: "failed", code: "cancelled" }, flow.nonce);
  }

  /** Whether a flow a browser started has lost its grant (ended, cancelled, removed or expired), or the grant is not known to live; a device's flow never has. */
  #grantGone(flow: Flow): boolean {
    if (!this.#fromBrowser(flow)) {
      return false;
    }
    const grant = this.#grantOf(flow);
    return grant === undefined || this.#host.grantLive?.(grant) !== true;
  }

  /** The grant ended or was removed (rule 255): what it started and that has not been exchanged ends with it, `failed` and `grant_ended`. */
  endGrantFlows(grant: string): void {
    const now = this.#host.now();
    for (const flow of this.#flowsOfGrant(grant)) {
      this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "grant_ended" }, flow.nonce);
    }
  }

  async #connect(socket: WebSocket, frame: ConnectAccountFrame, browser: BrowserStart | undefined): Promise<void> {
    const now = this.#host.now();
    this.settle(now);
    if (this.#host.store.knows(frame.connectId)) {
      return;
    }
    const entry = connectorFor(frame.provider) ?? this.#catalogueEntry(frame.provider);
    const backend = entry === undefined ? "off" : this.#host.settings.backend(entry);
    if (entry !== undefined && backend === "composio") {
      await this.#connectThroughComposio(socket, frame, entry, now, browser);
      return;
    }
    const definition = backend === "native" ? entry?.native : undefined;
    const client = definition === undefined ? undefined : this.#host.settings.client(definition);
    const callback = this.#host.settings.callback;
    if (definition === undefined || client === undefined || callback === undefined || this.#host.settings.returnAddress(frame.return) === undefined) {
      this.#refuse(socket, frame, browser, this.#unknownCode(frame.provider, entry));
      return;
    }
    if (definition.scopes[frame.level] === undefined) {
      this.#refuse(socket, frame, browser, "level_not_offered");
      return;
    }
    const nonce = randomText(32);
    const verifier = randomText(32);
    const sealed = await this.#sealToWait(flowContext(nonce, "verifier"), verifier);
    if (!sealed.ok) {
      this.#refuse(socket, frame, browser, sealed.code);
      return;
    }
    const state = `${this.#host.route}.${nonce}${schemePart(socket, frame)}`;
    const made = await consentUrl({ definition, clientId: client.clientId, callback, level: frame.level, state, verifier });
    if (!made.ok) {
      this.#refuse(socket, frame, browser, made.code);
      return;
    }
    const expires = now + FLOW_MS;
    if (this.#host.home !== undefined && !this.#host.home.register({ nonce, lapses: expires, kind: frame.return, connect: frame.connectId })) {
      this.#refuse(socket, frame, browser, "unavailable");
      return;
    }
    this.#host.store.addFlow({
      nonce,
      connectId: frame.connectId,
      provider: definition.id,
      level: frame.level,
      returnKind: frame.return,
      expires,
      state: "consent",
      backend: "native",
      verifier: sealed.envelope,
      code: undefined,
    });
    this.#started(frame.connectId, browser, {});
    this.#host.sendTo(socket, { type: "account_consent", connectId: frame.connectId, url: made.url, expires });
    this.#lapseAt(expires);
  }

  /** Why a connect that no backend serves is refused: a catalogue row that needs an OAuth app of ours, on a deployment that connects any of the catalogue, says so (rule 139). */
  #unknownCode(provider: string, entry: ConnectorEntry | undefined): "own_app_needed" | "unknown_provider" {
    const { access, off } = this.#host.settings.catalogue;
    const row = entry === undefined ? catalogueRow(provider) : undefined;
    return row?.access === "o" && access.length > 0 && !off.includes(provider) ? "own_app_needed" : "unknown_provider";
  }

  /** The auth config of a generic connect, found or made at Composio by name (rule 134), `unavailable` where this object has no adapter that can. */
  async #configFor(mark: CatalogueMark): Promise<AuthConfigResult> {
    const { configs } = this.#host;
    return configs === undefined ? { ok: false, code: "unavailable" } : authConfigFor(configs, mark.toolkit, mark.auth, manageSignal());
  }

  /**
   * The generic entry a device may connect (rules 133 and 137): the catalogue's row for `provider` where this deployment connects its sign-in kind and has not
   * switched it off. A row that needs an app of ours is none here, and a connect for it is refused as `own_app_needed` by the caller of `#ownApp`.
   */
  #catalogueEntry(provider: string): ConnectorEntry | undefined {
    const entry = genericEntryFor(provider);
    return entry !== undefined && this.#host.settings.catalogueOffers(entry) ? entry : undefined;
  }

  /** The auth config of a generic connect: refused at the cap of generic connections a person holds (rule 137), else found or made at Composio (rule 134). */
  async #genericAuth(generic: CatalogueMark, intent: LiveIntent | undefined): Promise<{ readonly auth: string } | { readonly code: string }> {
    if (intent !== undefined && (await this.#read(intent)).filter((held) => catalogueMarkOf(held.record) !== undefined).length >= GENERIC_CAP) {
      return { code: "limit_reached" };
    }
    const found = await this.#configFor(generic);
    return found.ok ? { auth: found.id } : { code: found.code };
  }

  /**
   * What a Composio flow is made with, or why it is refused: the level's auth config, or for a generic connector the one config found or made at Composio
   * (rule 134), after the checks of the person's own state.
   */
  async #linkAuth(entry: ConnectorEntry, frame: ConnectAccountFrame): Promise<{ readonly auth: string } | { readonly code: string }> {
    const { settings } = this.#host;
    if (entry.generic === true && this.#host.home !== undefined) {
      // At a home the gateway makes the link, and it has no catalogue yet (rule 140): the person connects this one from Sylo in the cloud.
      return { code: "unavailable" };
    }
    const generic = entry.generic === true ? markOf(entry) : undefined;
    const auth = generic === undefined ? settings.composioAuth(entry, frame.level) : "";
    if (auth === undefined || entry.composio?.levels.includes(frame.level) !== true) {
      return { code: "level_not_offered" };
    }
    if (settings.returnAddress(frame.return) === undefined) {
      return { code: "unknown_provider" };
    }
    // After a loss of storage the user id comes back from a record (rule 71), so a person keeps one user at Composio.
    const intent = this.#host.keys.liveFor(SCOPE);
    if (intent !== undefined && composioUserOf(this.#host.kv) === undefined) {
      await this.#read(intent);
    }
    return generic === undefined ? { auth } : this.#genericAuth(generic, intent);
  }

  /**
   * A flow through Composio (rule 71): a Connect Link for the person's Composio user, made on first use, with the level's auth config, sending
   * the browser back to the edge's callback with the flow's own `state`. The account the link made is kept with the flow; nothing is sealed.
   */
  async #connectThroughComposio(
    socket: WebSocket,
    frame: ConnectAccountFrame,
    entry: ConnectorEntry,
    now: number,
    browser: BrowserStart | undefined,
  ): Promise<void> {
    const end = (code: string): void => this.#refuse(socket, frame, browser, code);
    const { settings, composio } = this.#host;
    const binding = entry.composio;
    const callback = settings.callback;
    if (binding === undefined || composio === undefined || callback === undefined || settings.offer(entry, true) === undefined) {
      end("unknown_provider");
      return;
    }
    const configured = await this.#linkAuth(entry, frame);
    if ("code" in configured) {
      end(configured.code);
      return;
    }
    const nonce = randomText(32);
    let made: { readonly link: ComposioLink; readonly auth: string } | undefined;
    this.#linking += 1;
    try {
      made = await this.#makeLink({
        composio,
        entry,
        frame,
        auth: configured.auth,
        callback,
        toolkit: binding.toolkit,
        nonce,
        now,
        scheme: schemePart(socket, frame),
      });
    } catch (error) {
      if (!(error instanceof CallFailure)) {
        throw error;
      }
      end(error.code === "limit_reached" ? "limit_reached" : "unavailable");
      return;
    } finally {
      this.#linking -= 1;
    }
    if (made === undefined) {
      end("unavailable");
      return;
    }
    const { link } = made;
    const expires = Math.min(now + FLOW_MS, link.expires);
    const flow: ComposioFlow = {
      nonce,
      connectId: frame.connectId,
      provider: entry.id,
      level: frame.level,
      returnKind: frame.return,
      expires,
      state: "consent",
      backend: "composio",
      account: link.account,
      auth: made.auth,
      returned: undefined,
      status: undefined,
    };
    this.#host.store.addFlow(flow);
    this.#started(frame.connectId, browser, { backend: "composio" });
    this.#host.sendTo(socket, { type: "account_consent", connectId: frame.connectId, url: link.url, expires });
    this.#lapseAt(expires);
  }

  /**
   * A Connect Link for a flow, and the auth config the flow's account must be on. In the cloud the adapter makes it for the person's Composio
   * user, made on first use; at home the flow's nonce is registered with the relay first and the gateway makes it, under the relay's user and
   * with the auth config it chose, both of which the link names and this storage then keeps (rule 107): this computer never makes a user.
   * Undefined when the relay couldn't take the nonce now.
   */
  async #makeLink(input: {
    readonly composio: ComposioPort;
    readonly entry: ConnectorEntry;
    readonly frame: ConnectAccountFrame;
    readonly auth: string;
    readonly callback: string;
    readonly toolkit: string;
    readonly nonce: string;
    readonly now: number;
    /** What the flow's `state` ends in: `schemePart`. */
    readonly scheme: string;
  }): Promise<{ readonly link: ComposioLink; readonly auth: string } | undefined> {
    const { home } = this.#host;
    const { frame, nonce } = input;
    if (home === undefined) {
      const user = composioUserFor(this.#host.kv);
      const state = `${this.#host.route}.${nonce}${input.scheme}`;
      const link = await input.composio.link(
        { user, authConfig: input.auth, callback: `${input.callback}?state=${state}`, toolkit: input.toolkit },
        manageSignal(),
      );
      return { link, auth: input.auth };
    }
    if (!home.register({ nonce, lapses: input.now + FLOW_MS, kind: frame.return, connect: frame.connectId })) {
      return undefined;
    }
    let made: HomeLink;
    try {
      made = await home.link({ connector: input.entry.id, level: frame.level, nonce }, manageSignal());
    } catch (error) {
      // No flow comes of a link that wasn't made: its place at the relay goes when the relay forgets the nonce, and here at once.
      home.done(nonce);
      throw error;
    }
    this.#host.kv.put(COMPOSIO_USER_KEY, made.user);
    return { link: made, auth: made.auth };
  }

  /**
   * The edge's callback (rules 17 and 18): a nonce is taken once, matched in storage before anything else, its code kept sealed with the flow.
   * The browser then goes back, and the flow goes on without it: an exchange now when a sub-intent naming `connectors` is live, or once one comes.
   */
  callback(query: CallbackQuery): CallbackAnswer {
    const now = this.#host.now();
    this.settle(now);
    this.#host.home?.done(query.nonce);
    const flow = this.#host.store.flow(query.nonce);
    if (flow === undefined || flow.state !== "consent" || flow.expires <= now) {
      this.#log("connect.unknown_state", {});
      return { ok: false };
    }
    if (flow.backend === "composio") {
      return this.#callbackFromComposio(flow, query, now);
    }
    const code = query.error === undefined ? query.code : undefined;
    const sealed = code === undefined ? undefined : this.#sealedNow(flowContext(query.nonce, "code"), code);
    if (!this.#host.store.match(query.nonce, now, sealed)) {
      this.#log("connect.unknown_state", {});
      return { ok: false };
    }
    if (query.error === "access_denied") {
      this.#end({ connectId: flow.connectId, at: now, outcome: "declined" }, flow.nonce);
    } else if (query.error !== undefined || code === undefined) {
      this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "consent_failed" }, flow.nonce);
    } else if (sealed === undefined) {
      this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "unavailable" }, flow.nonce);
    } else {
      this.#host.keepAlive(this.#exchange(flow.nonce));
    }
    return { ok: true, returnKind: flow.returnKind, connectId: flow.connectId };
  }

  /**
   * Composio's callback (rule 73): the nonce taken once, keeping the `status` and account the query named, which prove nothing yet. `failed`, or
   * an account other than the one the flow's link made, ends the flow; otherwise the account is checked with Composio under a sub-intent.
   */
  #callbackFromComposio(flow: ComposioFlow, query: CallbackQuery, now: number): CallbackAnswer {
    if (!this.#host.store.matchComposio(flow.nonce, now, query.account, query.status)) {
      this.#log("connect.unknown_state", {});
      return { ok: false };
    }
    if (query.status === "failed") {
      this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "consent_failed" }, flow.nonce);
      this.#host.keepAlive(this.#drain());
    } else if (query.account !== flow.account) {
      this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "account_unknown" }, flow.nonce);
      this.#host.keepAlive(this.#drain());
    } else {
      this.#host.keepAlive(this.#exchange(flow.nonce));
    }
    return { ok: true, returnKind: flow.returnKind, connectId: flow.connectId };
  }

  /** A device removes a connection (client protocol, rule 108; connectors spec, rule 27), now or once a sub-intent comes. */
  async disconnect(frame: DisconnectAccountFrame): Promise<void> {
    const now = this.#host.now();
    this.settle(now);
    if (this.#host.store.knows(frame.connectId)) {
      return;
    }
    const intent = this.#host.keys.liveFor(SCOPE);
    if (intent === undefined) {
      this.#host.store.addRemoval({ connectId: frame.connectId, connection: frame.connection, expires: now + FLOW_MS });
      this.#request("disconnect");
      this.#lapseAt(now + FLOW_MS);
      return;
    }
    this.#host.keepAlive(this.#remove(frame.connectId, frame.connection, intent));
  }

  /**
   * A device changes a connection's permissions (client protocol, rule 797; connectors spec, rules 89 and 90), under a sub-intent naming
   * `connectors`, asked for as a call asks when none is live. Turning classes off needs nothing more; turning one on needs the grant to cover it
   * and an approval a device signed with a presence key over an action object naming the new set, checked here. The record is read again and
   * written in one step, so of two changes from one version only the first lands; every connection is told how it ended (rule 798).
   */
  async changePermissions(frame: ConnectorPermissionsFrame): Promise<void> {
    const { requestId, connection } = frame;
    const fail = (code: string): void => this.#permissionsResult({ type: "permissions_result", requestId, connection, outcome: "failed", code });
    let intent: LiveIntent;
    try {
      intent = await this.#awaitIntent(new AbortController().signal, "background", undefined, undefined);
    } catch (error) {
      if (!(error instanceof CommandError)) {
        throw error;
      }
      fail(error.error.code === "declined" ? "declined" : "unavailable");
      return;
    }
    try {
      const checked = this.#checkChange(frame, await this.#read(intent));
      if (!checked.ok) {
        fail(checked.code);
        return;
      }
      if (checked.raised && frame.action !== undefined && frame.approval !== undefined) {
        const refused = await this.#checkRaise(frame, checked.record, frame.action, frame.approval);
        if (refused !== undefined) {
          fail(refused);
          return;
        }
      }
      // Read again where writes go one at a time: another change, a renewal or a lapse may have landed while the approval was checked.
      const done = await this.#serially(async (): Promise<CheckedChange> => {
        const again = this.#checkChange(frame, await this.#read(intent));
        if (!again.ok || again.next === undefined) {
          return again;
        }
        if (again.raised && !checked.raised) {
          return { ok: false, code: "stale" };
        }
        const next = withPermissions({ ...again.record, generation: again.record.generation + 1 }, again.next);
        if (!decodeConnectionRecord(JSON.stringify(next), connection).ok) {
          return { ok: false, code: "not_found" };
        }
        await this.#writeNow(next, intent);
        return again;
      });
      if (!done.ok) {
        fail(done.code);
        return;
      }
      const now = done.next ?? done.allowed;
      this.#log("connection.permissions", { outcome: "changed", raised: done.raised, written: done.next !== undefined, version: now.version });
      this.#permissionsResult({ type: "permissions_result", requestId, connection, outcome: "changed", allow: [...now.allow], version: now.version });
      if (done.next !== undefined) {
        this.#changed(done.record, done.next, done.raised);
      }
    } catch (error) {
      this.#host.report(error);
      fail("unavailable");
    }
  }

  /**
   * A connection's permissions were written as `next`: what rests on the old set hears it, and a level turned on carries on the work its app was refused, whose
   * chat hears it as for the phone answering (rule 291).
   */
  #changed(record: ConnectionRecord, next: ConnectionPermissions, raised: boolean): void {
    this.#host.permissionsChanged?.({ connection: record.connection, provider: record.provider, allow: next.allow, version: next.version });
    if (!raised) {
      return;
    }
    const written = withPermissions(record, next);
    const app = cardAppOf(written);
    if (this.#refused.allowed(app, connectorFor(app)?.name ?? app, (level) => this.#allows(written, level))) {
      this.#log("connection.refused_told", {});
      this.#host.toTurns?.();
    }
  }

  /**
   * The task `runId` ended: a refusal of its own whose level an account of the app allows now (turned on while it ran) is told its chat as `#changed` tells
   * one (rule 291). The records are read only while this object holds the scope's key; without it, or with the level off, the refusal stays for `#changed`.
   * A task the person stopped (`how`) leaves its refusals untold: their stop says they don't want it carried on.
   */
  taskEnded(runId: string, how: "stopped" | "ended"): void {
    if (how === "stopped") {
      this.#refused.taskStopped(runId);
      return;
    }
    // Opened once, and only when the task left a refusal to look at.
    let held: readonly Held[] | undefined;
    // Any held account of the app that allows the level counts, where `#changed` judges only the record it just wrote: the level may have come on for
    // another account of the app than the one refused, and either serves the command run again.
    const on = (app: string, level: ConnectionLevel) => {
      held ??= this.#host.keys.holds(SCOPE) ? this.#heldNow() : [];
      return held.some(({ record }) => cardAppOf(record) === app && this.#allows(record, level));
    };
    if (this.#refused.taskEnded(runId, on, (app) => connectorFor(app)?.name ?? app)) {
      this.#log("connection.refused_told", {});
      this.#host.toTurns?.();
    }
  }

  /**
   * Where `connection` stands now, read from its record under a sub-intent naming `connectors`, asked for as a call asks when none is live:
   * its permissions version and whether its `act` class is allowed and covered. A pre-approval names the version and covers only that class.
   */
  async standing(connection: string, signal: AbortSignal): Promise<Standing> {
    let intent: LiveIntent;
    try {
      intent = await this.#awaitIntent(signal, "background", undefined, undefined);
    } catch (error) {
      if (!(error instanceof CommandError)) {
        throw error;
      }
      return { ok: false, code: error.error.code === "declined" ? "declined" : "unavailable" };
    }
    const record = (await this.#read(intent)).find((held) => held.record.connection === connection)?.record;
    const classes = record === undefined ? undefined : this.#classesOf(record);
    if (record === undefined || classes === undefined) {
      return { ok: false, code: "not_found" };
    }
    if (record.lapsed === true) {
      return { ok: false, code: "not_connected" };
    }
    return { ok: true, version: classes.allowed.version, act: permits(classes.allowed, classes.covered, "act") };
  }

  /** Rule 89's checks of a change against the connection as `opened` holds it: what it raises, and what to write. */
  #checkChange(frame: ConnectorPermissionsFrame, opened: readonly Held[]): CheckedChange {
    const record = opened.find((held) => held.record.connection === frame.connection)?.record;
    const classes = record === undefined ? undefined : this.#classesOf(record);
    if (record === undefined || classes === undefined) {
      return { ok: false, code: "not_found" };
    }
    if (record.lapsed === true) {
      return { ok: false, code: "not_connected" };
    }
    const change = changePermissions({ ...classes, wanted: frame.allow, from: frame.from, signed: frame.action !== undefined });
    if (!change.ok) {
      return change;
    }
    return { ok: true, record, allowed: classes.allowed, raised: change.raised.length > 0, next: change.next };
  }

  /**
   * Rule 90: the action object is the one this change names, and a device's approval of it checks against the account's chain. Undefined when
   * both pass; otherwise the code, `wrong_action` or the approval's own.
   */
  async #checkRaise(frame: ConnectorPermissionsFrame, record: ConnectionRecord, actionText: string, approvalText: string): Promise<string | undefined> {
    const raises = this.#host.raises;
    const classes = this.#classesOf(record);
    if (raises === undefined || classes === undefined) {
      return "approval_required";
    }
    const action = decodeBase64url(actionText);
    const approval = decodeBase64url(approvalText);
    const decoded = action === undefined ? undefined : raises.decodeAction(action);
    const request = { connector: record.provider, connection: record.connection, request: frame.requestId, offered: classes.offered };
    const named = decoded?.ok === true && checkPermissionsAction(decoded.object, { ...request, wanted: frame.allow, from: frame.from });
    if (!named || action === undefined || approval === undefined) {
      return "wrong_action";
    }
    const verified = await raises.verify({ approval, action, connection: record.connection, run: frame.requestId });
    return verified.ok ? undefined : verified.code;
  }

  #permissionsResult(frame: PermissionsResultFrame): void {
    if (frame.outcome === "failed") {
      this.#log("connection.permissions", { outcome: "failed", code: frame.code });
    }
    this.#host.broadcast(frame);
  }

  /**
   * A connection's classes (rules 85 to 87): those its connector offers through its backend, those the person allows, and those its grant
   * covers, a Composio grant covering a level whose configured auth config is the grant's own. None for a connector no longer in the table.
   */
  #classesOf(record: ConnectionRecord): Classes | undefined {
    const entry = entryOfRecord(record);
    if (entry === undefined) {
      return undefined;
    }
    const offered = offeredClasses(entry, recordBackend(record));
    // Where one auth config serves several levels, it covers them (rule 87), but not for a connector whose levels are held to a table: there a grant covers its own level's classes.
    const sameGrant =
      isComposioRecord(record) && !ENFORCED.has(entry.id)
        ? (cls: PermissionLevel) => entry.generic === true || this.#host.settings.composioAuth(entry, cls) === record.composio.auth
        : undefined;
    // Trust is a property of the grant, not of each class (rule 71, 1.31): a connector whose levels are held to a table trusts a grant made with its own level's
    // attested config, and it then covers what its level covers; one made before, on a wide config or another level's, covers nothing (the connection shows as
    // needing to be connected again), whatever level its record says.
    return {
      offered,
      allowed: allowedClasses(offered, record.level, permissionsOf(record)),
      covered: this.#grantTrusted(record) ? coveredClasses(offered, record.level, sameGrant) : [],
    };
  }

  /** Whether a connection's grant is trusted: always where the connector's levels are not held to a table, else when it was made with the auth config attested for its own level. */
  #grantTrusted(record: ConnectionRecord): boolean {
    const entry = entryOfRecord(record);
    if (entry === undefined || !ENFORCED.has(entry.id) || !isComposioRecord(record)) {
      return true;
    }
    const attested = this.#host.settings.composioAuth(entry, record.level);
    return attested !== undefined && attested === record.composio.auth;
  }

  /** The person said no on a device to a sub-intent asked for (client protocol, rule 104): the work that needed it fails. */
  declineIntent(requestId: string): void {
    const reason = [...this.#requests].find(([, id]) => id === requestId)?.[0];
    if (reason === undefined) {
      return;
    }
    this.#close(reason);
    const now = this.#host.now();
    if (reason === "use") {
      // The person said no: what was told it needs the phone is not told that it answered.
      this.#late.drop();
      for (const waiter of [...this.#waiters]) {
        waiter.reject("declined");
      }
    } else if (reason === "connect") {
      // Only what asked a device: a browser's flow finishes on its own keys and is not the device's to decline.
      for (const flow of this.#host.store.flows("matched")) {
        if (!this.#fromBrowser(flow)) {
          this.#end({ connectId: flow.connectId, at: now, outcome: "declined" }, flow.nonce);
        }
      }
    } else {
      for (const removal of this.#host.store.removals()) {
        this.#end({ connectId: removal.connectId, at: now, outcome: "failed", code: "declined" });
      }
    }
  }

  /** A device's sub-intent came: if it names `connectors`, the requests close and what waited for it goes on. */
  intentOpened(intent: LiveIntent): void {
    if (!intent.scopes.some((granted) => granted.scope === SCOPE)) {
      return;
    }
    for (const reason of [...this.#requests.keys()]) {
      this.#close(reason);
    }
    for (const waiter of [...this.#waiters]) {
      waiter.resolve(intent);
    }
    // A command answered that the phone is needed hears that it answered, as an outcome the turns take up.
    if (this.#late.opened()) {
      this.#log("intent.late", {});
      this.#host.toTurns?.();
    }
    this.#host.keepAlive(this.#resume(intent));
    // The backend's list, read now when it has not been: from then on the next turn knows at once that an account holding none holds none.
    if (this.#host.kv.get(LISTED_KEY) !== true) {
      this.#host.keepAlive(this.#read(intent));
    }
  }

  /** What the sync holds for a connection of minor 3 or more (client protocol, rule 39): the open requests, then how recent flows ended. */
  syncFrames(): ServerFrame[] {
    const now = this.#host.now();
    this.settle(now);
    if (!this.#host.keys.holds(SCOPE)) {
      // After a restart, what still waits asks again, and the sync says so.
      if (this.#host.store.flows("matched").length > 0) {
        this.#request("connect", false);
      }
      if (this.#host.store.removals().length > 0) {
        this.#request("disconnect", false);
      }
    }
    const requests: ServerFrame[] = [...this.#requests].map(([reason, requestId]) => ({
      type: "intent_request",
      requestId,
      state: "open",
      scope: SCOPE,
      reason,
    }));
    return [...requests, ...this.#host.store.endedSince(now - RESULT_SYNC_MS).map(resultFrame)];
  }

  /**
   * How many accounts are connected, as the records this object holds say: a count, read without keys and never from what a record seals,
   * for the facts your Sylo's greeting says (client protocol, rule 216). A deletion held for the backend is no account.
   */
  heldCount(): number {
    return accountsHeld(this.#host.store.records());
  }

  /** Whether a connection the emailed code's look can read is held (client protocol, rule 736), as `mailboxHeld` reads the records. */
  mailHeld(): boolean {
    return mailboxHeld(this.#host.store.records());
  }

  /**
   * The accounts held, as a browser's companion that holds no keys is told them (client protocol, rule 1038): each record's id and, from the app kept in the
   * clear beside it, its connector, backend and whether it lapsed; never its account, label or level, which the record seals. `listed` says whether the
   * backend's list has been read once, before which a person may hold more than this object does.
   */
  heldFrame(): ServerFrame {
    const connections = this.#host.store
      .records()
      .filter((held) => held.envelope !== undefined)
      .slice(0, MAX_HELD_CONNECTIONS)
      .map((held) => ({
        id: held.id,
        ...(held.app === undefined ? {} : { connector: held.app.connector, backend: held.app.backend, lapsed: held.app.lapsed }),
      }));
    return { type: "connections_held", listed: this.#host.kv.get(LISTED_KEY) === true, connections };
  }

  /**
   * A browser's companion is here and the backend's list has not been read: it is read now under the keys held for its grant, which names `connectors`. With
   * no such keys nothing is asked of a device, so a browser can't make the person's devices answer for it; the list is read when one connects. Nothing waits on it.
   */
  askListed(): void {
    if (this.#host.kv.get(LISTED_KEY) === true) {
      return;
    }
    const intent = this.#host.keys.liveFor(SCOPE);
    if (intent !== undefined) {
      this.#host.keepAlive(this.#read(intent));
    }
  }

  /**
   * The addresses of the mail accounts connected (the labels that are addresses), read only while a device's sub-intent is live and asking none: a sign-in task's
   * words leave without them, never waiting on a device (the sign-in re-spec, section D). None when no intent is live.
   */
  mailboxAddresses(): string[] {
    if (this.#host.keys.liveFor(SCOPE) === undefined) {
      return [];
    }
    const serving = new Set(connectorsServing("mail").map((served) => served.id));
    return this.#heldNow()
      .filter(({ record }) => serving.has(record.provider) && record.label.includes("@"))
      .map(({ record }) => record.label);
  }

  /** The names of the apps the person connected, for the line after their message: read without keys, from the app kept beside each record. */
  connectedApps(): string[] {
    return appsHeld(this.#host.store.records(), connectorsOn(this.#host.settings));
  }

  /** Ends what has lapsed: flows and removals past their time, and exchanges a restart cut off. */
  settle(now: number): void {
    this.#settleFlows(now);
    for (const removal of this.#host.store.removals()) {
      if (removal.expires <= now) {
        this.#end({ connectId: removal.connectId, at: now, outcome: "failed", code: "unavailable" });
      }
    }
    this.#dropStaleTies();
    for (const flow of this.#host.store.flows()) {
      if (flow.state !== "exchanging" && this.#grantGone(flow)) {
        this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "grant_ended" }, flow.nonce);
      }
    }
    if (this.#host.store.flows("matched").length === 0) {
      this.#close("connect");
    }
    if (this.#host.store.removals().length === 0) {
      this.#close("disconnect");
    }
  }

  /** A flow runs out of time, or its exchange was cut off by a restart. */
  #settleFlows(now: number): void {
    for (const flow of this.#host.store.flows()) {
      const isCutOff = flow.state === "exchanging" && !this.#exchanging.has(flow.nonce) && flow.expires + EXCHANGE_GRACE_MS <= now;
      if (flow.state !== "exchanging" && flow.expires <= now) {
        this.#end({ connectId: flow.connectId, at: now, outcome: "expired" }, flow.nonce);
      } else if (isCutOff) {
        this.#end({ connectId: flow.connectId, at: now, outcome: "failed", code: "exchange_failed" }, flow.nonce);
      }
    }
  }

  /** What is kept of a browser's flow that is gone (a restart cut it off before it ended) goes. */
  #dropStaleTies(): void {
    const open = new Set(this.#host.store.flows().map((flow) => flow.connectId));
    for (const connectId of Object.keys(this.#origins())) {
      if (!open.has(connectId)) {
        this.#tie(connectId, undefined);
      }
    }
  }

  /**
   * `ctx.connectors` for a turn or run (commands spec, rules 44 to 46): no token ever reaches a handler. `books` is the work's own guards, which
   * what its calls cost is booked through (a task a Hub app's call started books them as the app's). `toldIn` gives where the work runs (the chat it
   * is told in, and its task), which hears when a level it was refused is turned on; work without it (a routine's run) is not told.
   */
  handlers(
    wait: IntentWait = "background",
    as?: Holder,
    books?: Booker,
    takesDefault?: () => boolean,
    spends?: () => boolean,
    toldIn?: () => RefusedWhere,
  ): Connectors {
    const burst = new RequestBurst(this.#host.now);
    return Object.freeze({
      connection: (wanted: ConnectionWanted, signal: AbortSignal) => this.#connection(wanted, signal, burst, wait, as, books, takesDefault, spends, toldIn),
      connected: (namespace: string, signal: AbortSignal) => this.#connected(namespace, signal, wait, as),
      accounts: (namespace: string, level: ConnectionLevel, signal: AbortSignal) => this.#accounts(namespace, level, signal, wait, as),
      catalogued: (words: string) => this.#catalogued(words),
    });
  }

  /** The catalogue's rows the words name (rule 272), each with whether this deployment connects it: a row it offers, as a device's connect would find it. */
  #catalogued(words: string): readonly CatalogueApp[] {
    return searchRows(words)
      .slice(0, CATALOGUED_MAX)
      .map((row) => {
        const id = catalogueId(row.slug);
        const entry = this.#catalogueEntry(id);
        return { id, name: row.name, connectable: entry !== undefined };
      });
  }

  /**
   * The person's live connections serving `namespace` (commands spec, rule 146), their providers and levels: none without asking a device
   * once the backend's list has been read and no account is held, and otherwise read under a sub-intent as a call's connection is.
   */
  async #connected(namespace: string, signal: AbortSignal, wait: IntentWait, as: Holder | undefined): Promise<ConnectedApp[]> {
    if (this.#nothingHeld()) {
      return [];
    }
    const intent = await this.#awaitIntent(signal, wait, namespace, as);
    const serving = new Set(connectorsServing(namespace).map((served) => served.id));
    return (await this.#read(intent))
      .filter((held) => serving.has(held.record.provider) && held.record.lapsed !== true && permitted(this.#classesOf(held.record)).length > 0)
      .map((held) => ({
        provider: held.record.provider,
        level: held.record.level,
        backend: isComposioRecord(held.record) ? ("composio" as const) : ("native" as const),
        ...(entryOfRecord(held.record)?.name === undefined ? {} : { name: entryOfRecord(held.record)?.name as string }),
      }));
  }

  /**
   * The person's connections serving `namespace`, each with whether it can serve `level` now: what a handler needs to read every account at
   * once (a calendar over all of them) and to say which it could not.
   */
  async #accounts(namespace: string, level: ConnectionLevel, signal: AbortSignal, wait: IntentWait, as: Holder | undefined): Promise<ConnectionChoice[]> {
    // As `#connected` does: with nothing held there is nothing to list, and no device is asked for a sub-intent to say so.
    if (this.#nothingHeld()) {
      return [];
    }
    const intent = await this.#awaitIntent(signal, wait, namespace, as);
    const serving = new Set(connectorsServing(namespace).map((served) => served.id));
    const all = await this.#read(intent);
    return numbered(
      all,
      all.filter((held) => serving.has(held.record.provider)),
    ).map(({ record }) => {
      const classes = this.#classesOf(record);
      const allowed = classes !== undefined && permits(classes.allowed, classes.covered, level);
      return {
        id: record.connection,
        label: record.label,
        provider: record.provider,
        level: record.level,
        state: choiceState(record.lapsed === true, allowed),
      };
    });
  }

  async #connection(
    wanted: ConnectionWanted,
    signal: AbortSignal,
    burst: RequestBurst | undefined,
    wait: IntentWait,
    as: Holder | undefined,
    books: Booker | undefined,
    takesDefault: (() => boolean) | undefined,
    spends: (() => boolean) | undefined,
    toldIn: (() => RefusedWhere) | undefined,
  ): Promise<ConnectedAccount> {
    // With the backend's list read and no account held there is none to open, and no device is asked for a sub-intent to say so (as `#connected`).
    if (this.#nothingHeld()) {
      chooseHeld([], wanted, () => false);
    }
    const intent = await this.#awaitIntent(signal, wait, wanted.namespace, as);
    const serving = new Set(connectorsServing(wanted.namespace).map((served) => served.id));
    const opened = await this.#read(intent);
    this.#host.keepAlive(this.#reconcile(intent));
    // Labels are made distinct among all the accounts serving it first, so what `accounts()` and an error say names one account each.
    const candidates = numbered(
      opened,
      opened.filter((held) => serving.has(held.record.provider)),
    ).filter(
      (held) =>
        (wanted.provider === undefined || held.record.provider === wanted.provider) &&
        (wanted.connection === undefined || held.record.connection === wanted.connection),
    );
    const { record, classes } = this.#chosen(candidates, opened, wanted, takesDefault?.() === true, toldIn);
    const deps = {
      composio: (books === undefined ? undefined : this.#host.composioFor?.(books)) ?? this.#host.composio ?? NO_COMPOSIO,
      host: { fetch: apiFetch, now: this.#host.now, renew: (from: number) => this.#renew(record.connection, from) },
      // The work's own read where it gave one (no gates for it, never work that began from Slack's words); else the account's.
      ...(spends === undefined || spends() ? { spendingTools: true as const } : {}),
    };
    const connection = backendConnection(record, deps, permitted(classes));
    if (connection === undefined) {
      throw commandError("not_connected", "No connected account serves this; the person can connect one in the app.");
    }
    return handlerAccount(
      connection,
      isComposioRecord(record) ? () => this.#checkLapse(record.connection, intent) : undefined,
      {
        now: this.#host.now,
        ...(this.#host.zone === undefined ? {} : { zone: this.#host.zone }),
      },
      isComposioRecord(record) ? burst : undefined,
      this.#host.used,
    );
  }

  /**
   * The account an action goes through, and its classes, from `candidates` as `opened` holds them. A refusal for a level too low is kept for the chat
   * `toldIn` says it ran, which hears when the level is turned on; one that goes through ends what was kept for its app and level.
   */
  #chosen(
    candidates: readonly Held[],
    opened: readonly Held[],
    wanted: ConnectionWanted,
    takesDefault: boolean,
    toldIn: (() => RefusedWhere) | undefined,
  ): { readonly record: ConnectionRecord; readonly classes: Classes } {
    try {
      const named = chooseHeld(candidates, wanted, (held) => this.#allows(held.record, wanted.level), takesDefault);
      const { record } = opened.find((held) => held.record.connection === named.record.connection) ?? named;
      // The person's permissions and the grant both decide (connectors spec, rule 88), read from the record just opened, before every call.
      const classes = this.#classesOf(record);
      if (classes === undefined || !permits(classes.allowed, classes.covered, wanted.level)) {
        throw tooLow([named], wanted.level, wanted.namespace);
      }
      this.#refused.served(cardAppOf(record), wanted.level);
      return { record, classes };
    } catch (error) {
      if (error instanceof LevelTooLow && toldIn !== undefined) {
        this.#refused.refused(error.apps, error.level, error.namespace, toldIn());
      }
      throw error;
    }
  }

  #allows(record: ConnectionRecord, level: ConnectionLevel): boolean {
    const classes = this.#classesOf(record);
    return classes !== undefined && permits(classes.allowed, classes.covered, level);
  }

  /**
   * A live sub-intent naming `connectors`, asking the devices for one when none is live (rule 45). A `background` handler waits at most 20 seconds.
   * A `turn` handler waits only what is left of `INTENT_TURN_WAIT_MS` since the devices were asked, nothing when none is connected and none was in
   * the last `INTENT_RECONNECT_MS`, and past that is answered at once that the person's phone is needed: the ask stays open, and what the phone
   * then opens is told to the conversation.
   */
  /** A live `connectors` sub-intent for work that needs no namespace: now, or when a device's arrives (a custom connector's tap). */
  awaitIntent(signal: AbortSignal): Promise<LiveIntent> {
    return this.#awaitIntent(signal, "background", undefined, undefined);
  }

  #awaitIntent(signal: AbortSignal, wait: IntentWait, namespace: string | undefined, as: Holder | undefined): Promise<LiveIntent> {
    const live = this.#host.keys.liveFor(SCOPE, as);
    if (live !== undefined) {
      if (namespace !== undefined) {
        this.#late.served(namespace);
      }
      return Promise.resolve(live);
    }
    const inTurn = wait === "turn";
    // Work of its own waits the whole 20 seconds, so an ask still open from earlier is told again first (`#retell`); a turn's was told as it began (`warm`).
    if (!inTurn) {
      this.#retell("use");
    }
    this.#request("use");
    const now = this.#host.now();
    const away = inTurn && this.#host.online?.() === false;
    // A device connected a moment ago is on its way back, and is waited for as a connected one is.
    const seen = away ? this.#host.lastOnline?.() : undefined;
    const gone = away && (seen === undefined || now - seen > INTENT_RECONNECT_MS);
    let limit = INTENT_WAIT_MS;
    if (inTurn) {
      limit = gone ? 0 : Math.max(0, this.#askedAt + INTENT_TURN_WAIT_MS - now);
    }
    if (inTurn && limit === 0) {
      return Promise.reject(this.#needsPhone(namespace, away ? "away" : "silent"));
    }
    return new Promise<LiveIntent>((resolve, reject) => {
      const done = (): void => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        this.#waiters.delete(waiter);
        if (this.#waiters.size === 0 && this.#kept === undefined) {
          this.#close("use");
        }
      };
      const waiter: Waiter = {
        resolve: (intent) => {
          done();
          if (namespace !== undefined) {
            this.#late.served(namespace);
          }
          resolve(intent);
        },
        reject: (code) => {
          // Told first: it keeps the ask open, which the last waiter leaving would otherwise close.
          let failure: CommandError;
          if (code === "away") {
            failure = this.#needsPhone(namespace, this.#host.online?.() === false ? "away" : "silent");
          } else if (code === "declined") {
            failure = commandError("declined", "The person said no on their device to using their connected accounts now.");
          } else {
            failure = this.#needsPhoneLater();
          }
          done();
          reject(failure);
        },
      };
      const aborted = (): void => {
        done();
        reject(signal.reason);
      };
      const timer = setTimeout(() => waiter.reject(inTurn ? "away" : "unavailable"), limit);
      signal.addEventListener("abort", aborted, { once: true });
      this.#waiters.add(waiter);
    });
  }

  /**
   * The answer to a command in a turn that no device has opened the person's accounts for: it did nothing, the person's phone is needed, and the
   * ask is kept open so that the phone, when it answers, is heard (`LateAccess`). The model reads this, so it says what to do.
   */
  #needsPhone(namespace: string | undefined, why: "away" | "silent"): CommandError {
    this.#keepOpen();
    if (namespace !== undefined) {
      this.#late.waited(namespace);
    }
    this.#log("intent.needs_phone", { why });
    return new CommandError({
      code: "unavailable",
      message: "This needs the person's phone to open their connected accounts, and it has not answered. Nothing ran.",
      hint: "Tell them in a line that you need their phone for it, and carry on without it. You will hear when their phone answers, and can run it again then.",
    });
  }

  /**
   * The answer to a command of a task or a routine that waited the whole 20 seconds and no device answered. It says, as a turn's does, that the phone is needed
   * and nothing ran, so the model says so instead of trying again and guessing. The ask stays open for a phone that comes back, so the next work finds the accounts
   * open; the conversation is not told when it answers, as it did not see the command (`LateAccess` is a turn's).
   */
  #needsPhoneLater(): CommandError {
    this.#keepOpen();
    this.#log("intent.needs_phone", { why: "timeout" });
    return new CommandError({
      code: "unavailable",
      message: "This needs the person's phone to open their connected accounts, and it did not answer in 20 seconds. Nothing ran.",
      hint: "Running it again will wait the same. Say in a line that you need their phone for it, and carry on with the rest without it.",
    });
  }

  /** What waited for a sub-intent goes on: flows with a code, removals, and records the backend hasn't taken. */
  async #resume(intent: LiveIntent): Promise<void> {
    for (const flow of this.#host.store.flows("matched")) {
      await this.#exchange(flow.nonce);
    }
    for (const removal of this.#host.store.removals()) {
      await this.#remove(removal.connectId, removal.connection, intent);
    }
    for (const held of this.#host.store.records()) {
      if (held.pending) {
        await this.#serially(() => this.#flush(intent, held.id));
      }
    }
    await this.#drain();
    await this.#reconcile(intent);
  }

  /**
   * The exchange (rules 19 to 22): the verifier and code opened under the sub-intent, the code posted once, the level and account read from the
   * answer, and the record sealed, as the same account connected again when its provider and subject match one.
   */
  async #exchange(nonce: string): Promise<void> {
    const flow = this.#host.store.flow(nonce);
    if (flow === undefined || flow.state !== "matched" || (flow.backend === "native" && flow.code === undefined)) {
      return;
    }
    // A flow a browser started is read only (rule 1039); one that says otherwise is not exchanged, whatever stored it.
    if (flow.level !== "read" && this.#fromBrowser(flow)) {
      this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "failed", code: "level_not_offered" }, flow.nonce);
      return;
    }
    // ... and only while the grant that started it lives: one that ended or ran out ends it, whatever keys are held now (rule 1039 (3)).
    if (this.#grantGone(flow)) {
      this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "failed", code: "grant_ended" }, flow.nonce);
      return;
    }
    const intent = this.#host.keys.liveFor(SCOPE);
    if (intent === undefined) {
      this.#request("connect");
      return;
    }
    // At home a code's exchange is paid for only while a person is connected (the home spec, rule 26): with nobody connected the flow waits,
    // within its time, for the next channel's session, as it waits here for a sub-intent.
    if (this.#host.home !== undefined && !this.#host.home.personHere()) {
      this.#log("connect.waiting", {});
      return;
    }
    if (flow.backend === "composio") {
      await this.#exchangeStarted(flow, () => this.#verifyTaken(flow, intent));
      return;
    }
    if (flow.code === undefined) {
      return;
    }
    const verifier = this.#openFlowPart(flow.verifier, flow.nonce, "verifier");
    const code = this.#openFlowPart(flow.code, flow.nonce, "code");
    if (verifier === undefined || code === undefined) {
      this.#request("connect");
      return;
    }
    await this.#exchangeStarted(flow, () => this.#exchangeTaken(flow, intent, verifier, code));
  }

  /** Runs a matched flow's exchange once, marked so that a restart cutting it off ends the flow (rule 22); a throw ends it `exchange_failed`. */
  async #exchangeStarted(flow: Flow, exchange: () => Promise<void>): Promise<void> {
    if (!this.#host.store.startExchange(flow.nonce)) {
      return;
    }
    this.#exchanging.add(flow.nonce);
    try {
      await exchange();
    } catch (error) {
      this.#host.report(error);
      this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "failed", code: "exchange_failed" }, flow.nonce);
    } finally {
      this.#exchanging.delete(flow.nonce);
    }
  }

  /** The flow's account held as evidence while its checks run, and the tick it was asked at (none when the connector's reach is not tracked). */
  #holdFlow(entry: ConnectorEntry, flow: ComposioFlow): number {
    if (!this.#tracks(entry)) {
      return 0;
    }
    const asked = this.#evidence.tick();
    this.#evidence.hold(entry.id, { account: flow.account, auth: flow.auth, reach: flow.level, since: asked, sinceMs: this.#host.now() });
    return asked;
  }

  /** The account a browser's flow made is let go and the one the person already holds, which covers more, stays as it is (rule 1039). */
  async #keepHeld(flow: ComposioFlow, entry: ConnectorEntry, before: ConnectionRecord, intent: LiveIntent): Promise<void> {
    if (this.#tracks(entry)) {
      this.#evidence.release(entry.id, flow.account);
    }
    if (!isComposioRecord(before) || before.composio.account !== flow.account) {
      this.#host.store.addDeletion({ account: flow.account, revoke: false });
    }
    this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "connected", connection: before.connection, level: before.level }, flow.nonce);
    await this.#drain();
    await this.#settlePending(entry, intent);
    await this.#mirror(entry, intent);
  }

  /**
   * A Composio flow's account checked and sealed (rules 74 and 75): Composio, not the callback, says the account is the person's, connected,
   * on the flow's auth config and the connector's toolkit; the provider names it; and the record is sealed as rule 21 says, as the same account
   * connected again when its provider and subject match one, whose earlier grant then goes.
   */
  async #verifyTaken(flow: ComposioFlow, intent: LiveIntent): Promise<void> {
    // Read before the flow ends, which forgets who started it.
    const fromBrowser = this.#fromBrowser(flow);
    const fail = (failure: string): void => this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "failed", code: failure }, flow.nonce);
    const entry = connectorOf(flow.provider);
    const binding = entry?.composio;
    const { composio } = this.#host;
    const user = composioUserOf(this.#host.kv);
    if (entry === undefined || binding === undefined || composio === undefined || user === undefined) {
      fail("unknown_provider");
      await this.#drain();
      return;
    }
    const held = await this.#read(intent);
    const candidate = randomText(16);
    // Sylo started this flow and the person came back from the provider's page, so a grant at the level's scopes may stand whatever the checks below make of it:
    // the flow is held under its own account, nobody's note yet, and is settled by what the checks find (`#refuseTaken` and below). Concurrent flows hold their own.
    const asked = this.#holdFlow(entry, flow);
    const verified = await verifyAccount(
      composio,
      {
        user,
        account: flow.account,
        returned: flow.returned,
        status: flow.status,
        auth: flow.auth,
        binding,
        name: entry.name,
        connection: candidate,
        connector: entry.id,
        level: flow.level,
      },
      manageSignal(),
    );
    if (!verified.ok) {
      await this.#refuseTaken(flow, entry, verified, held, asked, intent);
      return;
    }
    const before = held.find((found) => found.record.provider === entry.id && found.record.subject === verified.subject)?.record;
    if (before !== undefined && !mayReplace(before, flow.level, fromBrowser)) {
      await this.#keepHeld(flow, entry, before, intent);
      return;
    }
    if (this.#tracks(entry)) {
      this.#evidence.release(entry.id, flow.account);
      await this.#noteGrant(entry, flow.level, verified, asked, held);
    }
    const reach = this.#tracks(entry) ? await this.#reach(entry, verified.subject, held) : undefined;
    const committed = await this.#commit(
      intent,
      { provider: entry.id, subject: verified.subject },
      { level: flow.level, fromBrowser, read: before },
      (current) => {
        const id = current?.connection ?? candidate;
        const sealed: ComposioRecord = keptPermissions(
          {
            v: 2,
            backend: "composio",
            provider: entry.id,
            connection: id,
            label: verified.label,
            subject: verified.subject,
            level: flow.level,
            connectedAt: current?.connectedAt ?? this.#host.now(),
            generation: current === undefined ? 1 : current.generation + 1,
            composio: { account: flow.account, user, auth: flow.auth },
          },
          current,
          fromBrowser,
        );
        const marked = markOf(entry);
        const catalogued = marked === undefined ? sealed : withCatalogueMark(sealed, marked);
        const reached = reach === undefined ? catalogued : withReach(catalogued, reach);
        const record = verified.wider === true ? withWider(reached, true) : reached;
        return decodeConnectionRecord(JSON.stringify(record), id).ok ? record : undefined;
      },
    );
    if ("kept" in committed) {
      await this.#keepHeld(flow, entry, committed.kept, intent);
      return;
    }
    const { written: record, before: replaced } = committed;
    if (record === undefined) {
      fail("account_unknown");
      await this.#drain();
      return;
    }
    this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "connected", connection: record.connection, level: flow.level }, flow.nonce);
    this.#host.saw?.({ fact: "connected", provider: entry.id, live: this.heldCount() });
    this.#host.journal?.connection("connector.connected", entry.name, flow.level);
    // A browser's flow replaces nothing: the earlier, maybe wider, grant is the person's to end on a device.
    if (replaced !== undefined && !fromBrowser) {
      await this.#endEarlierGrant(replaced, flow.account, intent);
    }
    await this.#settlePending(entry, intent);
    await this.#mirror(entry, intent);
  }

  /**
   * What the provider showed of a verified flow's grant, into the subject's note (`GrantEvidence`). Within the level's table, the note is the level (unless a flow
   * raised it after this was asked). Wider than the table: Sylo asked for no more than the level, and on a shared app the rest is as likely another product's, so
   * the note is raised to the level and never lowered by this reading (what Sylo itself made wide earlier stays in it): nothing here says Sylo made it wider.
   */
  async #noteGrant(
    entry: ConnectorEntry,
    level: PermissionLevel,
    verified: { readonly subject: string; readonly wider?: true },
    asked: number,
    held: readonly Held[],
  ): Promise<void> {
    if (verified.wider === true) {
      await this.#evidence.raise(entry.id, verified.subject, level, asked, () => this.#seedReach(entry, verified.subject, held));
    } else {
      await this.#evidence.show(entry.id, verified.subject, level, asked, "granted");
    }
  }

  /**
   * A flow whose account did not verify ends `failed`; what that leaves behind at Composio is deleted without revoking (rule 76).
   * Its evidence (`GrantEvidence`) is settled first: where Composio lists the account usable (`held`) the flow may have widened the grant, and where the provider
   * named whose it is, the flow is folded into that subject's note. Where it did not, the flow stays held under its own account, which is kept for the reconcile
   * and the next decision to ask again (`#settlePending`), and counts for no subject until then. Where Composio does not list the account usable, the flow left nothing.
   */
  async #refuseTaken(
    flow: ComposioFlow,
    entry: ConnectorEntry,
    verified: Extract<Verified, { ok: false }>,
    held: readonly Held[],
    asked: number,
    intent: LiveIntent,
  ): Promise<void> {
    const keeps = this.#tracks(entry) && verified.held === true && verified.subject === undefined;
    if (this.#tracks(entry) && !keeps) {
      const own = { account: flow.account, auth: flow.auth, reach: flow.level, since: asked, sinceMs: this.#host.now(), misses: 0 };
      if (verified.held === true && verified.subject !== undefined) {
        const { subject } = verified;
        await this.#evidence.fold(entry.id, subject, own, () => this.#seedReach(entry, subject, held));
      } else {
        this.#evidence.release(entry.id, flow.account);
      }
    }
    // An account Composio lists under someone else's user is left as it is: only the person's own accounts are theirs to delete.
    this.#end(
      { connectId: flow.connectId, at: this.#host.now(), outcome: "failed", code: verified.code },
      flow.nonce,
      verified.notOurs || keeps ? "account" : undefined,
    );
    await this.#settlePending(entry, intent, flow.account);
    await this.#mirror(entry, intent);
    await this.#drain();
  }

  /** Whether the connector's grant is followed by evidence of how wide Sylo got it: its levels are held to a table (`ENFORCED`). */
  #tracks(entry: ConnectorEntry): boolean {
    return ENFORCED.has(entry.id);
  }

  /**
   * Whether Sylo made the grant of this person's `subject` wider than `need`, the level the connections that remain want (the one check: asked at a connect with
   * the level the flow chose, at the reconcile with the record's own, and at a removal with the widest of the connections that remain, or the narrowest level
   * offered where none does). The provider keeps one grant per person and app and only ever adds scopes to it (Slack: a token's scopes cannot be narrowed), and on a
   * managed app all of Composio's customers share it, so what says Sylo made it wide is the evidence of how wide Sylo got it (`GrantEvidence`): the note, which
   * outlives a record, is raised by every flow Sylo started that left an account, lowered by what the provider shows of the grant, and spent by revoking. Without a
   * subject only the note of flows whose subject was never read is looked at. The live records of the subject (but `except`), which lose their grant with a
   * revocation, or `undefined` where Sylo did not make it wider than `need`.
   */
  async #madeWide(
    entry: ConnectorEntry,
    subject: string | undefined,
    need: PermissionLevel,
    held: readonly Held[],
    except?: string,
  ): Promise<readonly ComposioRecord[] | undefined> {
    if (!this.#tracks(entry) || !reachBeyond(await this.#reach(entry, subject, held), need)) {
      return undefined;
    }
    return this.#liveOf(entry, subject, held).filter((record) => record.connection !== except);
  }

  /** The person's live records of the connector for `subject`. */
  #liveOf(entry: ConnectorEntry, subject: string | undefined, held: readonly Held[]): ComposioRecord[] {
    return held.flatMap(({ record }) =>
      subject !== undefined && isComposioRecord(record) && record.provider === entry.id && record.subject === subject && record.lapsed !== true ? [record] : [],
    );
  }

  /**
   * How wide Sylo may have got the subject's grant (`GrantEvidence.reach`): a subject with no note yet starts from what its records say, and none is taken for
   * narrower than what the flows held without a subject may have made it (`#unattributed`: where Sylo cannot tell whose grant a flow left, it leans to revoking).
   */
  #reach(entry: ConnectorEntry, subject: string | undefined, held: readonly Held[]): Promise<GrantReach> {
    return this.#evidence.reach(entry.id, subject, () => this.#seedReach(entry, subject, held), this.#unattributed(entry));
  }

  /**
   * The one fallback where Sylo cannot tell whose grant a flow left: a flow held without a subject (`#settlePending` has not been able to read whose it is) counts
   * for every subject as far as it may have widened a grant, so that a removal revokes, a disconnect sheet says so, and the reach sealed on a record keeps it through a
   * loss of storage (`#mirror`). The flows still under way are not counted: their own verify settles them.
   */
  #unattributed(entry: ConnectorEntry): GrantReach {
    const underWay = new Set(this.#host.store.flows().flatMap((flow) => (flow.backend === "composio" ? [flow.account] : [])));
    return this.#evidence.unattributed(entry.id, underWay);
  }

  /**
   * A held flow Sylo lets go without ever having read whose grant it left (Composio no longer lists its account usable, or it could not be read for `UNCHECKED_MISSES`
   * reconciles across `UNCHECKED_MAX_MS`) is the same fallback made lasting: it is folded into the note of every subject the person has a record of, as widening
   * each of their grants, and its account deleted unrevoked as what follows revokes what is wide. With no live connection of theirs left (no record, or only lapsed ones) there is nothing
   * to judge it by, so the account is deleted with the grant revoked.
   */
  async #letGo(entry: ConnectorEntry, held: Pending, records: readonly Held[]): Promise<void> {
    const subjects = new Set(records.flatMap(({ record }) => (isComposioRecord(record) && record.provider === entry.id ? [record.subject] : [])));
    this.#evidence.release(entry.id, held.account);
    for (const subject of subjects) {
      await this.#evidence.fold(entry.id, subject, held, () => this.#seedReach(entry, subject, records));
    }
    // with no live connection of theirs left the reconcile has nothing to find wide, so the grant is ended here: revoking the held account ends only its own
    // identity's grant, and by the premise no live connection depends on it
    const live = records.some(({ record }) => isComposioRecord(record) && record.provider === entry.id && record.lapsed !== true);
    this.#host.store.addDeletion({ account: held.account, revoke: !live });
  }

  /**
   * What the records alone say of how wide Sylo got a grant, for a subject with no note (a connection from before the notes, or storage lost): the reach each record
   * has sealed on it (`ext.grant`, kept as the evidence had it when the record was last written, a lapsed record's included, which a revocation set to `none`), or for
   * a record from before that was sealed its level, where it was made with the auth config attested for that level now; and `beyond` for one that was not (a wide
   * config of Sylo's own from before the scopes were held to a table, which leans to revoking, as it did at a removal before).
   */
  #seedReach(entry: ConnectorEntry, subject: string | undefined, held: readonly Held[]): GrantReach {
    return held.reduce<GrantReach>(
      (widest, { record }) =>
        subject !== undefined && isComposioRecord(record) && record.provider === entry.id && record.subject === subject
          ? widerReach(widest, this.#grantTrusted(record) ? (reachOf(record) ?? record.level) : "beyond")
          : widest,
      "none",
    );
  }

  /**
   * Asks again whose grant the flows held without a subject left (`GrantEvidence.pending`): each one's account is read through Composio, and where the provider names
   * the subject the flow is folded into that subject's note and its account deleted, unrevoked. Run before the evidence is consulted (a connect that finds a wide
   * grant, a removal, the reconcile) so that a flow whose subject could not be read when it came back counts for that subject once it can, and for no other.
   * `except`: the account of the flow that is deciding. At the reconcile (`sweep`) a held flow whose account Composio no longer lists usable left nobody a way to
   * ask, and one that could not be read for `UNCHECKED_MISSES` reconciles in a row across `UNCHECKED_MAX_MS` is let go, as nothing says whose grant it is.
   */
  async #settlePending(entry: ConnectorEntry, intent: LiveIntent, except?: string, sweep?: { readonly usable: ReadonlySet<string> }): Promise<void> {
    const user = composioUserOf(this.#host.kv);
    if (!this.#tracks(entry) || this.#host.composio === undefined || user === undefined) {
      return;
    }
    const live = new Set(this.#host.store.flows().flatMap((flow) => (flow.backend === "composio" ? [flow.account] : [])));
    const pending = this.#evidence.pending(entry.id).filter((held) => held.account !== except && !live.has(held.account));
    if (pending.length === 0) {
      return;
    }
    const records = await this.#read(intent);
    for (const held of pending) {
      if (sweep !== undefined && !sweep.usable.has(held.account)) {
        await this.#letGo(entry, held, records);
        continue;
      }
      const asked = await this.#subjectOf(entry, held, user);
      if (asked.subject !== undefined) {
        const { subject } = asked;
        await this.#evidence.fold(entry.id, subject, held, () => this.#seedReach(entry, subject, records));
        this.#host.store.addDeletion({ account: held.account, revoke: false });
      } else if (sweep !== undefined && !asked.refused) {
        await this.#missed(entry, held, records);
      }
    }
    await this.#drain();
  }

  /** Whose grant a held flow's account is, as the provider says through Composio; `refused`: Sylo's own cap kept the ask from leaving, which says nothing. */
  async #subjectOf(entry: ConnectorEntry, held: Pending, user: string): Promise<{ readonly subject?: string; readonly refused?: true }> {
    const { composio } = this.#host;
    if (composio === undefined || entry.composio === undefined) {
      return {};
    }
    try {
      const found = await checkGrant(
        composio,
        {
          connector: entry.id,
          level: held.reach,
          account: { account: held.account, user, auth: held.auth },
          binding: entry.composio,
          connection: randomText(16),
        },
        manageSignal(),
      );
      return found?.subject === undefined ? {} : { subject: found.subject };
    } catch (error) {
      if (!(error instanceof CallFailure)) {
        throw error;
      }
      return wasAsked(error) ? {} : { refused: true };
    }
  }

  /** A reconcile that could not read whose a held flow is: one more miss, and after `UNCHECKED_MISSES` in a row across `UNCHECKED_MAX_MS` it is let go (`#letGo`). */
  async #missed(entry: ConnectorEntry, held: Pending, records: readonly Held[]): Promise<void> {
    if (held.misses + 1 >= UNCHECKED_MISSES && this.#host.now() - held.sinceMs >= UNCHECKED_MAX_MS) {
      await this.#letGo(entry, held, records);
      return;
    }
    this.#evidence.missed(entry.id, held);
  }

  /**
   * Keeps what each live record of the connector says of its grant's reach (`ext.grant`, which the device reads to say whether a disconnect asks the provider to
   * take the permission back) as the evidence has it now.
   */
  async #mirror(entry: ConnectorEntry, intent: LiveIntent): Promise<void> {
    if (!this.#tracks(entry)) {
      return;
    }
    const held = await this.#read(intent);
    for (const { record } of held) {
      if (!isComposioRecord(record) || record.provider !== entry.id || record.lapsed === true) {
        continue;
      }
      const reach = await this.#reach(entry, record.subject, held);
      if (reachOf(record) === reach) {
        continue;
      }
      await this.#serially(async () => {
        const current = this.#current(record.connection);
        if (current !== undefined && isComposioRecord(current) && current.lapsed !== true && reachOf(current) !== reach) {
          await this.#writeNow(withReach({ ...current, generation: current.generation + 1 }, reach), intent);
        }
      });
    }
  }

  /** A grant of the subject is being revoked at the provider: Sylo's evidence of it is spent, and the live records that lose their token with it lapse (`ext.grant` `none`). */
  async #revoked(entry: ConnectorEntry, subject: string | undefined, lapsing: readonly ComposioRecord[], intent: LiveIntent, at?: number): Promise<void> {
    await this.#evidence.spend(entry.id, subject, at);
    for (const record of lapsing) {
      await this.#lapse(record, intent, "none");
    }
  }

  /**
   * The earlier grant of an account connected again: a Composio one deleted there without revoking, as revoking a grant of the same OAuth app
   * for the same person can end the one just made; a native one revoked at the provider, as removing it does (rule 27).
   */
  async #endEarlierGrant(before: ConnectionRecord, account: string, intent: LiveIntent): Promise<void> {
    if (isComposioRecord(before)) {
      if (before.composio.account !== account) {
        this.#host.store.addDeletion({ account: before.composio.account, revoke: false });
        await this.#drain();
      }
      return;
    }
    await this.#revokeNative(before, intent);
  }

  /** Ends a removed connection's grant: deleted at Composio, which must succeed (false while it can't), or revoked at the provider, whatever it answers. */
  async #endGrant(record: ConnectionRecord, intent: LiveIntent): Promise<boolean> {
    if (isComposioRecord(record)) {
      const ending = await this.#removalEnds(record, intent);
      // The revocation is asked at a time taken before it is sent, so that a flow whose consent lands while it is in flight is not taken for part of it.
      const entry = entryOfRecord(record);
      const askedAt = ending.revoke && entry !== undefined && this.#tracks(entry) ? this.#evidence.tick() : undefined;
      if (!(await this.#deleteAtComposio(record, ending.revoke))) {
        return false;
      }
      // Spent only once Composio has revoked: with it out of reach the removal is tried again, and finds the evidence as it was.
      if (ending.revoke && entry !== undefined && this.#tracks(entry)) {
        await this.#revoked(entry, record.subject, ending.lapsing, intent, askedAt);
      }
      return true;
    }
    await this.#revokeNative(record, intent);
    return true;
  }

  /**
   * Revokes a native connection's grant where its provider takes that (rule 27): its refresh token, or else its access token. Not while the
   * person holds another live connection of the provider's family, as the provider ends the grant of the whole family at once (rule 97).
   */
  async #revokeNative(record: NativeRecord, intent: LiveIntent): Promise<void> {
    const definition = providerFor(record.provider);
    const client = definition === undefined ? undefined : this.#host.settings.client(definition);
    const token = record.refresh ?? record.access;
    if (
      definition === undefined ||
      client === undefined ||
      token === undefined ||
      (await this.#familyHolds(definition, record.connection, intent, record.label, false))
    ) {
      return;
    }
    const hint = record.refresh === undefined ? "access_token" : "refresh_token";
    await revokeToken({ definition, client, fetch: this.#tokenFetch(definition), now: this.#host.now, token, hint });
  }

  /**
   * A provider's token endpoint as this Sylo reaches it: the Worker's own fetch, its refresh tokens told to `issued` in the cloud, or at home
   * the relay's gateway for a confidential client.
   */
  #tokenFetch(definition: ProviderDefinition): TokenFetch {
    const home = this.#host.home?.tokenFetch(definition);
    if (home !== undefined) {
      return home;
    }
    const issued = this.#host.issued;
    return issued === undefined ? tokenFetch : recordedTokenFetch(definition, issued);
  }

  /**
   * Whether the person holds a live native connection other than `except` in `definition`'s family and of the same account (rule 97): the
   * provider ends a grant per account and client, so another account's connections hold nothing of this one. A lapsed connection holds no
   * token, and a Composio one is a grant of Composio's own OAuth app. Held, so that nothing is revoked, are: a connection the person's records
   * may hold that this object hasn't read (the backend's list not read whole), a flow of the family that has its tokens and no record yet, and
   * any connection when `label`, the account, isn't known.
   */
  async #familyHolds(definition: ProviderDefinition, except: string, intent: LiveIntent, label: string | undefined, ownFlow: boolean): Promise<boolean> {
    const family = familyOf(definition);
    if ((this.#familyFlows.get(family) ?? 0) > (ownFlow ? 1 : 0)) {
      return true;
    }
    try {
      const held = await this.#read(intent);
      if (this.#host.kv.get(LISTED_KEY) !== true) {
        return true;
      }
      return held.some(
        ({ record }) =>
          record.connection !== except &&
          !isComposioRecord(record) &&
          record.lapsed !== true &&
          familyOfProvider(record.provider) === family &&
          (label === undefined || record.label.toLowerCase() === label.toLowerCase()),
      );
    } catch {
      return true;
    }
  }

  /** Revokes the tokens of a flow that ended after its exchange (rule 20), unless the family has a live connection of the account, which the revocation would end too. */
  async #revokeIssued(definition: ProviderDefinition, client: ClientCredentials, tokens: IssuedTokens, intent: LiveIntent, label?: string): Promise<void> {
    if (!(await this.#familyHolds(definition, "", intent, label, true))) {
      await revokeIssued(definition, client, tokens, this.#tokenFetch(definition));
    }
  }

  /** Counts the flows of a family between their exchange and their record, which the revocation of a sibling would end (rule 97). */
  async #exchangeTaken(flow: NativeFlow, intent: LiveIntent, verifier: string, code: string): Promise<void> {
    const family = familyOfProvider(flow.provider);
    if (family !== undefined) {
      this.#familyFlows.set(family, (this.#familyFlows.get(family) ?? 0) + 1);
    }
    try {
      await this.#exchangeNative(flow, intent, verifier, code);
    } finally {
      if (family !== undefined) {
        const left = (this.#familyFlows.get(family) ?? 1) - 1;
        if (left > 0) {
          this.#familyFlows.set(family, left);
        } else {
          this.#familyFlows.delete(family);
        }
      }
    }
  }

  async #exchangeNative(flow: NativeFlow, intent: LiveIntent, verifier: string, code: string): Promise<void> {
    const fromBrowser = this.#fromBrowser(flow);
    const fail = (failure: string): void => this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "failed", code: failure }, flow.nonce);
    const definition = providerFor(flow.provider);
    const client = definition === undefined ? undefined : this.#host.settings.client(definition);
    const callback = this.#host.settings.callback;
    const asked = definition?.scopes[flow.level];
    if (definition === undefined || client === undefined || callback === undefined || asked === undefined) {
      fail("unknown_provider");
      return;
    }
    const exchanged = await exchangeCode({ definition, client, fetch: this.#tokenFetch(definition), now: this.#host.now, code, callback, verifier, asked });
    if (!exchanged.ok) {
      fail("exchange_failed");
      return;
    }
    const { tokens } = exchanged;
    const level = grantedLevel(definition.scopes, flow.level, tokens.scopes);
    const account = await definition.account(exchanged.answer, apiCall(definition, tokens.access)).catch(() => undefined);
    if (!level.ok) {
      await this.#revokeIssued(definition, client, tokens, intent, account?.label);
      fail(level.code);
      return;
    }
    if (account === undefined) {
      await this.#revokeIssued(definition, client, tokens, intent);
      fail("account_unknown");
      return;
    }
    // The backend's list is read whole before the record is decided, so that an account held there is seen (`#commit`).
    const snapshot = (await this.#read(intent)).find((held) => held.record.provider === definition.id && held.record.subject === account.subject)?.record;
    const committed = await this.#commit(
      intent,
      { provider: definition.id, subject: account.subject },
      { level: level.level, fromBrowser, read: snapshot },
      (current) => {
        const id = current?.connection ?? randomText(16);
        const record: ConnectionRecord = keptPermissions<ConnectionRecord>(
          {
            v: 1,
            provider: definition.id,
            connection: id,
            label: account.label,
            subject: account.subject,
            level: level.level,
            scopes: [...tokens.scopes],
            connectedAt: current?.connectedAt ?? this.#host.now(),
            generation: current === undefined ? 1 : current.generation + 1,
            access: tokens.access,
            accessExpires: tokens.accessExpires,
            ...(tokens.refresh === undefined ? {} : { refresh: tokens.refresh }),
          },
          current,
          fromBrowser,
        );
        return decodeConnectionRecord(JSON.stringify(record), id).ok ? record : undefined;
      },
    );
    if ("kept" in committed) {
      // The account the person already has covers more than this browser's flow does: its record and tokens stay, and the tokens just issued are let go
      // (not revoked where the account's family holds it, as the same grant at the provider is the one the record keeps, rule 97).
      await this.#revokeIssued(definition, client, tokens, intent, account.label);
      this.#end(
        { connectId: flow.connectId, at: this.#host.now(), outcome: "connected", connection: committed.kept.connection, level: committed.kept.level },
        flow.nonce,
      );
      return;
    }
    const { written: record, before: replaced } = committed;
    if (record === undefined) {
      await this.#revokeIssued(definition, client, tokens, intent, account.label);
      fail("account_unknown");
      return;
    }
    const id = record.connection;
    this.#end({ connectId: flow.connectId, at: this.#host.now(), outcome: "connected", connection: id, level: level.level }, flow.nonce);
    this.#host.saw?.({ fact: "connected", provider: definition.id, live: this.heldCount() });
    this.#host.journal?.connection("connector.connected", definition.name, level.level);
    // A native grant replacing another native one isn't revoked: revoking the older can end the newer at the same provider.
    if (replaced !== undefined && isComposioRecord(replaced) && !fromBrowser) {
      await this.#endEarlierGrant(replaced, "", intent);
    }
    await this.#retireComposio(definition.id, id, intent);
  }

  /**
   * A connector that supersedes its Composio connections (rule 115) ends the person's earlier ones once a native one is sealed, so a request
   * names one account and not two: each is deleted at Composio, and its record goes only when Composio says it is gone. One Composio can't
   * delete now stays, and the person removes it in the app.
   */
  async #retireComposio(provider: string, except: string, intent: LiveIntent): Promise<void> {
    if (connectorFor(provider)?.supersedes !== "composio") {
      return;
    }
    for (const held of await this.#read(intent)) {
      const { record } = held;
      if (record.provider !== provider || record.connection === except || !isComposioRecord(record)) {
        continue;
      }
      try {
        if (!(await this.#deleteAtComposio(record))) {
          continue;
        }
        await this.#serially(async () => {
          const kept = this.#host.store.record(record.connection);
          const version = kept === undefined ? held.version + 1 : nextVersion(kept);
          this.#host.store.keep(record.connection, version, undefined, true);
          await this.#flush(intent, record.connection);
        });
        this.#host.removed?.(record.connection);
      } catch (error) {
        this.#host.report(error);
      }
    }
  }

  /** Removes a connection (rule 27): its grant revoked where the provider takes it, whatever it answers, then its record deleted. */
  async #remove(connectId: string, connection: string, intent: LiveIntent): Promise<void> {
    try {
      const held = (await this.#read(intent)).find((read) => read.record.connection === connection);
      if (held === undefined) {
        this.#end({ connectId, at: this.#host.now(), outcome: "failed", code: "not_found" });
        return;
      }
      const { record } = held;
      // Only deleting the account at Composio stops a Composio grant, so the record stays until Composio says it is gone (rule 79).
      if (isComposioRecord(record) && !(await this.#endGrant(record, intent))) {
        this.#end({ connectId, at: this.#host.now(), outcome: "failed", code: "unavailable" });
        return;
      }
      await this.#serially(async () => {
        // A native grant is revoked here, where writes go one at a time, so that two connections of a family removed together can't each
        // find the other still held (rule 97).
        if (!isComposioRecord(record)) {
          await this.#revokeNative(record, intent);
        }
        const kept = this.#host.store.record(connection);
        const version = kept === undefined ? held.version + 1 : nextVersion(kept);
        this.#host.store.keep(connection, version, undefined, true);
        await this.#flush(intent, connection);
      });
      this.#end({ connectId, at: this.#host.now(), outcome: "disconnected", connection });
      this.#host.journal?.connection("connector.disconnected", connectorFor(record.provider)?.name ?? record.provider);
      this.#host.removed?.(connection);
    } catch (error) {
      this.#host.report(error);
      this.#end({ connectId, at: this.#host.now(), outcome: "failed", code: "unavailable" });
    }
  }

  /**
   * Whether removing a connection revokes its grant at the provider (rule 27): on Composio's own app, where no grant of ours shares its OAuth app, and for a connector
   * whose levels are held to a table, whose managed app other products share, only where Sylo made the grant wider than the connections that remain want
   * (`#madeWide`, the check a connect asks too): the widest level of the person's other live connections of the subject, or the narrowest level the connector offers
   * where there are none. The removed connection's own level is no answer to it: it is the evidence, not the need. The removal then ends Sylo's own access and
   * nobody else's, and the live connections of the subject that lose their token with it are the ones to lapse.
   */
  async #removalEnds(record: ComposioRecord, intent: LiveIntent): Promise<{ readonly revoke: boolean; readonly lapsing: readonly ComposioRecord[] }> {
    const entry = entryOfRecord(record);
    if (entry?.composio?.auth !== "managed" && entry?.composio?.auth !== "open") {
      return { revoke: false, lapsing: [] };
    }
    if (!this.#tracks(entry)) {
      return { revoke: true, lapsing: [] };
    }
    const held = await this.#read(intent);
    const others = this.#liveOf(entry, record.subject, held).filter((other) => other.connection !== record.connection);
    const need = others.reduce<PermissionLevel>(
      (widest, other) => (permissionLevels.indexOf(other.level) > permissionLevels.indexOf(widest) ? other.level : widest),
      permissionLevels.find((level) => entry.composio?.levels.includes(level)) ?? "read",
    );
    await this.#settlePending(entry, intent);
    const made = await this.#madeWide(entry, record.subject, need, held, record.connection);
    return { revoke: made !== undefined, lapsing: made ?? [] };
  }

  /**
   * Deletes a connection's account at Composio (rule 79), revoking its grant at the provider where `revoke` (by default on Composio's own app, where no grant of ours
   * shares its OAuth app): true once Composio says it is gone, false while it can't be reached or there is no adapter.
   */
  async #deleteAtComposio(record: ComposioRecord, revoke = revokesOnDelete(entryOfRecord(record))): Promise<boolean> {
    const { composio } = this.#host;
    if (composio === undefined) {
      return false;
    }
    try {
      await composio.delete(record.composio.account, { revoke }, manageSignal());
      return true;
    } catch (error) {
      if (error instanceof CallFailure) {
        return false;
      }
      throw error;
    }
  }

  /**
   * After a call through Composio failed `not_connected`, reads the connection's account once (rule 77): gone, disabled, or of an ended status,
   * the connection lapses. Composio unreachable, or the account still `ACTIVE`, changes nothing.
   */
  async #checkLapse(connection: string, intent: LiveIntent): Promise<void> {
    const { composio } = this.#host;
    const record = (await this.#read(intent)).find((held) => held.record.connection === connection)?.record;
    if (composio === undefined || record === undefined || !isComposioRecord(record) || record.lapsed === true) {
      return;
    }
    try {
      const state = await composio.account(record.composio.account, manageSignal());
      if (state === undefined || state.disabled || state.configDisabled || hasEnded(state.status)) {
        await this.#lapse(record, intent);
      }
    } catch (error) {
      if (!(error instanceof CallFailure)) {
        throw error;
      }
    }
  }

  /**
   * A Composio connection lapses (rule 77): its record written `lapsed` with the next generation, its account still named so it can go. Where its grant is revoked
   * with it, its record says so (`reach`, `none`).
   */
  async #lapse(record: ComposioRecord, intent: LiveIntent, reach?: GrantReach): Promise<void> {
    const lapsed: ComposioRecord = { ...record, generation: record.generation + 1, lapsed: true };
    await this.#write(reach === undefined ? lapsed : withReach(lapsed, reach), intent);
    this.#log("connection.lapsed", { backend: "composio" });
  }

  /**
   * The reconcile (rule 78), at most once in `RECONCILE_MS` and only under a live sub-intent, so never on a timer of its own: the person's
   * accounts at Composio are listed and compared with their records and the flows under way. Ended or missing accounts lapse their
   * connections; accounts nothing names are deleted. While a record can't be opened or a link is being made, nothing is taken for an orphan.
   */
  async #reconcile(intent: LiveIntent): Promise<void> {
    const { composio, kv } = this.#host;
    const user = composioUserOf(kv);
    const last = kv.get(RECONCILED_KEY);
    const now = this.#host.now();
    if (composio === undefined || user === undefined || (typeof last === "number" && now - last < RECONCILE_MS && now >= last)) {
      return;
    }
    kv.put(RECONCILED_KEY, now);
    try {
      const listed = await composio.list({ user }, manageSignal());
      const held = await this.#read(intent);
      const records = held.flatMap(({ record }) =>
        isComposioRecord(record) && record.composio.user === user
          ? [{ connection: record.connection, account: record.composio.account, lapsed: record.lapsed === true }]
          : [],
      );
      const found = reconcile(listed, records, this.#flowAccounts());
      for (const connection of found.lapsed) {
        const record = held.find((each) => each.record.connection === connection)?.record;
        if (record !== undefined && isComposioRecord(record)) {
          await this.#lapse(record, intent);
        }
      }
      const keepOrphans = this.#linking > 0 || this.#host.store.records().filter((kept) => kept.envelope !== undefined).length > held.length;
      for (const account of keepOrphans ? [] : found.orphans) {
        this.#host.store.addDeletion({ account, revoke: false });
      }
      await this.#settleAllPending(listed, intent);
      const grants = await this.#lapseUntrustedGrants(held, found.lapsed, user, intent);
      this.#log("connectors.reconciled", {
        listed: listed.length,
        lapsed: found.lapsed.length + grants.unread + grants.expired,
        orphans: keepOrphans ? 0 : found.orphans.length,
        wide: grants.wide,
        unread: grants.unread,
        unchecked: grants.unchecked,
        unattested: grants.unattested,
        expired: grants.expired,
      });
      await this.#drain();
    } catch (error) {
      if (!(error instanceof CallFailure)) {
        throw error;
      }
      this.#log("connectors.reconciled", { code: error.code });
    }
  }

  /**
   * The accounts the flows under way and the flows held without a subject (`#settlePending`) name: none of them is an orphan, whose evidence is held under it.
   */
  #flowAccounts(): string[] {
    return [
      ...this.#host.store.flows().flatMap((flow) => (flow.backend === "composio" ? [flow.account] : [])),
      ...[...ENFORCED].flatMap((id) => this.#evidence.pending(id).map((waiting) => waiting.account)),
    ];
  }

  /** Flows held without a subject are asked about first at the reconcile, so that the grants it judges next are judged by evidence that names whose it is. */
  async #settleAllPending(listed: readonly ComposioAccountState[], intent: LiveIntent): Promise<void> {
    const usable = new Set(listed.filter(isUsable).map((state) => state.id));
    for (const id of ENFORCED) {
      const entry = connectorFor(id);
      if (entry !== undefined) {
        await this.#settlePending(entry, intent, undefined, { usable });
      }
    }
  }

  /**
   * The grant check at the reconcile (rule 71, 1.31), for a connection of a connector whose levels are held to a table. Only what the provider says of the
   * grant is evidence about it: the grant is asked about, and one the provider says is wider than its level lapses its connection and has its account deleted,
   * with the grant revoked only where Sylo made it wide (`#madeWide`, which a connect asks too; any other may be another product's on a shared app); one the provider answered about but states no scopes for lapses, as a connect would refuse it. A connection not made with its
   * level's attested auth config covers nothing (`#classesOf`), but is neither lapsed nor revoked for that alone: the attestation says which configs new connections
   * are made on, not what an existing grant holds. One that could not be asked about (Composio or the provider unreachable, an answer that is not a 200) changes
   * nothing for now, but only for so long: the first such reconcile starts a clock (in storage, by the Composio account), each further one in a row is a miss, a
   * grant asked about, or a new connect, ends it, and `UNCHECKED_MISSES` misses spanning `UNCHECKED_MAX_MS` lapse the connection, not revoked. A refusal by
   * Sylo's own cap made no ask, so it is no miss.
   * Counts only, never ids.
   */
  async #lapseUntrustedGrants(
    held: readonly Held[],
    lapsedAlready: readonly string[],
    user: string,
    intent: LiveIntent,
  ): Promise<{ readonly wide: number; readonly unread: number; readonly unchecked: number; readonly unattested: number; readonly expired: number }> {
    const live = held.flatMap(({ record }) =>
      isComposioRecord(record) && record.lapsed !== true && record.composio.user === user && !lapsedAlready.includes(record.connection) ? [record] : [],
    );
    const counts = { wide: 0, unread: 0, unchecked: 0, unattested: 0, expired: 0 };
    // The connections lapsed in this pass, which a revocation in it took the token of: not asked about again.
    const lapsedNow = new Set<string>(lapsedAlready);
    for (const record of live) {
      if (lapsedNow.has(record.connection)) {
        continue;
      }
      const standing = await this.#settle(record, lapsedNow, intent);
      if (standing !== "fine") {
        counts[standing] += 1;
      }
    }
    for (const id of ENFORCED) {
      const entry = connectorFor(id);
      if (entry !== undefined) {
        await this.#mirror(entry, intent);
      }
    }
    this.#forgetClocks(live);
    return counts;
  }

  /**
   * What the reconcile makes of one connection's grant: asked about, then kept (`fine`, `wide`, `unchecked`, `unattested`; a refusal by Sylo's own cap made no ask, so the
   * clock stays as it is and it is counted `unchecked`) or lapsed (`unread`, `expired`). A grant the provider shows within the connection's level, made with its attested
   * config, brings Sylo's evidence of it down to that level (`GrantEvidence.observed`). A grant wider than the level is kept and counted `wide`: the level is held by what
   * Sylo calls, the evidence is not lowered by it, and the record says what the provider showed (`#showWider`). Nothing is revoked here.
   */
  async #settle(
    record: ComposioRecord,
    lapsedNow: Set<string>,
    intent: LiveIntent,
  ): Promise<"fine" | "wide" | "unread" | "unchecked" | "unattested" | "expired"> {
    const readAt = this.#evidence.tick();
    const asked = await this.#grantStanding(record);
    if (asked === "refused") {
      return "unchecked";
    }
    const entry = entryOfRecord(record);
    // Only a grant made with the level's attested config is brought down to its level: one made on another may have had a wider config's scopes, as a loss of
    // the notes cannot be told from (`#seedReach`), whatever the provider says of it now.
    if (asked === "fine" && entry !== undefined && this.#tracks(entry)) {
      await this.#evidence.show(entry.id, record.subject, record.level, readAt, "observed");
    }
    // A bot's token is no person's grant and no tool of the connector can use it: the connection lapses as one that states no scopes does, and its account is
    // deleted at Composio without revoking (a strong credential is not left there, and ending it at the provider may be another product's), as a connect does.
    if (asked === "bot") {
      lapsedNow.add(record.connection);
      this.#host.store.addDeletion({ account: record.composio.account, revoke: false });
      await this.#lapse(record, intent);
      return "unread";
    }
    const standing = asked === "unchecked" ? this.#unasked(record) : asked;
    if (standing !== "unchecked") {
      this.#host.kv.delete(UNCHECKED_SINCE + record.composio.account);
    }
    // A grant wider than the level is kept: what the connection may do is held by its level, not by the token, and the evidence is not lowered by it. The record
    // says what the provider showed, which the device tells in words.
    if (standing === "wide" || standing === "fine") {
      await this.#showWider(record, standing === "wide", intent);
    }
    if (standing === "fine" || standing === "wide" || standing === "unchecked" || standing === "unattested") {
      return standing;
    }
    lapsedNow.add(record.connection);
    await this.#lapse(record, intent);
    return standing;
  }

  /** Keeps what the provider last showed of a connection's grant, whether it is wider than its level (`ext.wider`), on its record. */
  async #showWider(record: ComposioRecord, wider: boolean, intent: LiveIntent): Promise<void> {
    if (widerOf(record) === wider) {
      return;
    }
    await this.#serially(async () => {
      const current = this.#current(record.connection);
      if (current !== undefined && isComposioRecord(current) && current.lapsed !== true && widerOf(current) !== wider) {
        await this.#writeNow(withWider({ ...current, generation: current.generation + 1 }, wider), intent);
      }
    });
  }

  /**
   * A grant that could not be asked about, once more: `unchecked` until `UNCHECKED_MISSES` reconciles in a row have failed to ask across at least
   * `UNCHECKED_MAX_MS` (the first starts the clock), then `expired`, which lapses the connection without revoking it, as nothing says its grant is wide.
   */
  #unasked(record: ComposioRecord): "unchecked" | "expired" {
    const { kv } = this.#host;
    const key = UNCHECKED_SINCE + record.composio.account;
    const now = this.#host.now();
    const kept = kv.get(key);
    const clock = typeof kept === "object" && kept !== null && "since" in kept && "misses" in kept ? kept : undefined;
    const since = clock !== undefined && typeof clock.since === "number" && clock.since <= now ? clock.since : undefined;
    const misses = since !== undefined && typeof clock?.misses === "number" ? clock.misses + 1 : 1;
    kv.put(key, { since: since ?? now, misses });
    return since !== undefined && misses >= UNCHECKED_MISSES && now - since >= UNCHECKED_MAX_MS ? "expired" : "unchecked";
  }

  /** A connection that is gone or lapsed keeps no clock. */
  #forgetClocks(live: readonly ComposioRecord[]): void {
    const kept = new Set(live.map((record) => UNCHECKED_SINCE + record.composio.account));
    for (const [key] of [...this.#host.kv.list({ prefix: UNCHECKED_SINCE })]) {
      if (!kept.has(key)) {
        this.#host.kv.delete(key);
      }
    }
  }

  /**
   * How a Composio connection's grant stands, by what the provider says of it: `fine`, `wide`, `unread` (answered, states no scopes), `unchecked` (no usable
   * answer), or `unattested` (within its level's table, but not made with the config attested for the level now).
   */
  async #grantStanding(record: ComposioRecord): Promise<"fine" | "wide" | "bot" | "unread" | "unchecked" | "unattested" | "refused"> {
    const { composio } = this.#host;
    const entry = entryOfRecord(record);
    if (composio === undefined || entry?.composio === undefined || !ENFORCED.has(entry.id)) {
      return "fine";
    }
    try {
      const { account, user, auth } = record.composio;
      const found = await checkGrant(
        composio,
        { connector: entry.id, level: record.level, account: { account, user, auth }, binding: entry.composio, connection: record.connection },
        manageSignal(),
      );
      if (found === undefined) {
        return "fine";
      }
      if (found.grant === "unasked") {
        return "unchecked";
      }
      if (found.grant === "within") {
        return this.#grantTrusted(record) ? "fine" : "unattested";
      }
      return found.grant;
    } catch (error) {
      if (error instanceof CallFailure) {
        return wasAsked(error) ? "unchecked" : "refused";
      }
      throw error;
    }
  }

  /** Deletes the accounts waiting for deletion at Composio (rule 76), one at a time, stopping at the first Composio can't take now. */
  #drain(): Promise<void> {
    this.#draining ??= this.#drainOnce().finally(() => {
      this.#draining = undefined;
    });
    return this.#draining;
  }

  async #drainOnce(): Promise<void> {
    const { composio } = this.#host;
    if (composio === undefined) {
      return;
    }
    for (const waiting of this.#host.store.deletions()) {
      try {
        await composio.delete(waiting.account, { revoke: waiting.revoke }, manageSignal());
        this.#host.store.deleted(waiting.account);
      } catch (error) {
        if (!(error instanceof CallFailure)) {
          throw error;
        }
        this.#log("composio.deletion_held", { code: error.code });
        return;
      }
    }
  }

  /** Renews a connection's tokens, one renewal at a time: a call that needs one already under way waits for it (rule 25). */
  #renew(connection: string, from: number): Promise<Renewed> {
    const running = this.#renewals.get(connection);
    if (running !== undefined) {
      return running;
    }
    const renewal = this.#renewOnce(connection, from)
      .catch((error: unknown): Renewed => {
        this.#host.report(error);
        return { ok: false, code: "unavailable" };
      })
      .finally(() => this.#renewals.delete(connection));
    this.#renewals.set(connection, renewal);
    return renewal;
  }

  /**
   * One renewal (rules 25 and 26): newer tokens another call got are taken as they are; the provider refusing the refresh token lapses the
   * record; any other failure changes nothing. The new tokens are sealed, kept here until the backend has them, before they're used.
   */
  async #renewOnce(connection: string, from: number): Promise<Renewed> {
    const intent = this.#host.keys.liveFor(SCOPE);
    if (intent === undefined) {
      return { ok: false, code: "unavailable" };
    }
    const record = (await this.#read(intent)).find((held) => held.record.connection === connection)?.record;
    if (record === undefined || isComposioRecord(record) || record.lapsed === true || record.access === undefined || record.accessExpires === undefined) {
      return { ok: false, code: "not_connected" };
    }
    if (record.generation > from) {
      return { ok: true, tokens: { generation: record.generation, access: record.access, accessExpires: record.accessExpires } };
    }
    const definition = providerFor(record.provider);
    const client = definition === undefined ? undefined : this.#host.settings.client(definition);
    if (definition === undefined || client === undefined || record.refresh === undefined) {
      return { ok: false, code: "unavailable" };
    }
    const renewed = await this.#askRenewal(definition, {
      definition,
      client,
      fetch: this.#tokenFetch(definition),
      now: this.#host.now,
      refresh: record.refresh,
      scopes: record.scopes,
    });
    if (!renewed.ok) {
      if (renewed.code === "invalid_client") {
        // Nothing a person can mend: the client itself was refused (a secret that expired, a client deleted), so nothing lapses.
        this.#log("connection.client_refused", {});
      }
      if (renewed.code !== "invalid_grant") {
        return { ok: false, code: "unavailable" };
      }
      await this.#lapseRefused(connection, record.refresh, intent);
      return { ok: false, code: "not_connected" };
    }
    return this.#takeTokens(connection, record.generation, record.refresh, renewed.tokens, intent);
  }

  /**
   * Asks the provider to renew. An answer that was lost may have rotated the refresh token: the same one goes again only inside the provider's
   * grace, and with none the next call finds out (a token still good renews, a spent one lapses), as sending it blind could end the whole
   * grant (rule 100).
   */
  async #askRenewal(definition: ProviderDefinition, request: Parameters<typeof renewTokens>[0]): Promise<Renewal> {
    const began = this.#host.now();
    const renewed = await renewTokens(request);
    const { refreshGraceMs } = definition;
    if (!renewed.ok && renewed.lost === true && refreshGraceMs !== undefined && this.#host.now() - began < refreshGraceMs - RETRY_MARGIN_MS) {
      return renewTokens(request);
    }
    return renewed;
  }

  /** Lapses a connection the provider refused (rule 26), from its record as it is now: a change or a removal may have landed while the provider was asked (rule 12). */
  #lapseRefused(connection: string, used: string, intent: LiveIntent): Promise<void> {
    return this.#serially(async () => {
      const current = this.#current(connection);
      // Not a record connected again meanwhile, which holds another grant's refresh token: the refusal was of the one that was sent.
      if (current === undefined || isComposioRecord(current) || current.lapsed === true || current.refresh !== used) {
        return;
      }
      const { access: _, accessExpires: __, refresh: ___, ...rest } = current;
      await this.#writeNow({ ...rest, generation: current.generation + 1, lapsed: true }, intent);
      this.#log("connection.lapsed", {});
    });
  }

  /**
   * Keeps the tokens of a renewal. Only the tokens are taken from the answer: everything else is the record as it is now, as a permission change or
   * a removal may have landed while the provider was asked, and neither is undone by a renewal (rule 12). A record removed or lapsed meanwhile
   * gets no tokens.
   */
  async #takeTokens(connection: string, from: number, used: string, tokens: IssuedTokens, intent: LiveIntent): Promise<Renewed> {
    const current = this.#current(connection);
    if (current === undefined || isComposioRecord(current) || current.lapsed === true) {
      return { ok: false, code: "not_connected" };
    }
    // A record connected again meanwhile holds another grant's tokens, which these are not the successors of: the call tries again with those.
    if (current.refresh !== used) {
      return { ok: false, code: "unavailable" };
    }
    const next: ConnectionRecord = {
      ...current,
      generation: Math.max(current.generation, from) + 1,
      access: tokens.access,
      accessExpires: tokens.accessExpires,
      ...(tokens.refresh === undefined ? {} : { refresh: tokens.refresh }),
    };
    // The new tokens are kept sealed here at once, before the queue of writes and anything else that waits: a provider that rotates refresh
    // tokens has spent the old one, and a restart before the write would leave only that (rule 99). What the queue sends then is whatever the
    // record is by the time it comes round, which a change written in between has already built on these tokens.
    if (this.#keepAhead(next)) {
      await this.#serially(() => this.#flush(intent, connection));
    } else {
      await this.#write(next, intent);
    }
    this.#log("connection.renewed", {});
    return { ok: true, tokens: { generation: next.generation, access: tokens.access, accessExpires: tokens.accessExpires } };
  }

  /**
   * The person's connections as this object reads them (rule 23): the backend's, the first time this storage asks, merged with its own copies by
   * generation (rule 12); then its own, as only your Sylo writes them. Opened for the caller alone, tokens and all.
   */
  async #read(intent: LiveIntent): Promise<Held[]> {
    if (this.#host.kv.get(LISTED_KEY) !== true && (await this.#listBackend(intent))) {
      this.#host.kv.put(LISTED_KEY, true);
      this.#host.held?.();
    }
    const opened = this.#heldNow();
    // Storage lost before a purge (crypto objects spec, rule 100) took the plain copy of the Composio user id: every record keeps it too.
    const user = opened.flatMap(({ record }) => (isComposioRecord(record) ? [record.composio.user] : []))[0];
    if (user !== undefined && composioUserOf(this.#host.kv) === undefined) {
      this.#host.kv.put(COMPOSIO_USER_KEY, user);
    }
    return opened;
  }

  /** The records this storage holds now, opened: what `#read` returns once the backend's list has been read, with nothing awaited. */
  #heldNow(): Held[] {
    return this.#host.store.records().flatMap((held) => {
      const record = held.envelope === undefined ? undefined : this.#open(held.id, held.version, held.envelope);
      if (record === undefined) {
        return [];
      }
      // An envelope kept before apps were gets its app now, under the sub-intent it was opened with.
      const app = appOf(record);
      if (!sameApp(held.app, app)) {
        this.#host.store.describe(held.id, held.version, app);
      }
      return [{ record, version: held.version }];
    });
  }

  /**
   * The one place a finished flow's record is decided and written (rule 1039 (2)): inside the write queue, so no other write comes between, the account's record as stored
   * *now* is looked up and `mayReplace` asked of it, and then `make` builds the new one from it and it is written, with nothing awaited in between. What a flow read before its
   * network calls (the provider's answer, Composio's list) is only a guess at this, and a phone that connected the same account meanwhile is seen here. `kept` is the record
   * that stays as it is, when the flow may not replace it; `written` is the new one, with the one it replaced, and is none when `make` has nothing valid to write.
   * A device's flow (the person's own word, which replaces whatever it finds) builds on the record it read first, as it always has: two device connects that finish
   * together stay two records, which the removal of either handles (connectors spec, rule 97), where a browser's never starts a second one beside a held account.
   */
  #commit(
    intent: LiveIntent,
    account: { readonly provider: string; readonly subject: string },
    written: { readonly level: PermissionLevel; readonly fromBrowser: boolean; readonly read: ConnectionRecord | undefined },
    make: (before: ConnectionRecord | undefined) => ConnectionRecord | undefined,
  ): Promise<{ readonly kept: ConnectionRecord } | { readonly written: ConnectionRecord | undefined; readonly before: ConnectionRecord | undefined }> {
    return this.#serially(async () => {
      const before = this.#heldNow().find((held) => held.record.provider === account.provider && held.record.subject === account.subject)?.record;
      if (before !== undefined && !mayReplace(before, written.level, written.fromBrowser)) {
        return { kept: before };
      }
      const base = written.fromBrowser ? before : written.read;
      const record = make(base);
      if (record !== undefined) {
        await this.#writeNow(record, intent);
      }
      return { written: record, before: base };
    });
  }

  async #listBackend(intent: LiveIntent): Promise<boolean> {
    const backend = this.#host.backend;
    if (backend === undefined || !(await this.#host.register(intent))) {
      return false;
    }
    let after: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const answer = await backend.listRecords(intent, SCOPE, KIND, after);
      if (!answer.ok) {
        return false;
      }
      for (const found of answer.body.records) {
        this.#adopt(found);
      }
      after = answer.body.next;
      if (after === undefined) {
        return true;
      }
    }
    return false;
  }

  /** Keeps the backend's copy of a record unless this object holds one of a higher generation, or a newer version it sent (rule 12). */
  #adopt(found: RecordAnswer): void {
    const theirs = this.#opened(found);
    if (theirs === undefined) {
      return;
    }
    const held = this.#host.store.record(found.id);
    const ours = held?.envelope === undefined ? undefined : this.#open(found.id, held.version, held.envelope);
    if (held === undefined || ours === undefined || theirs.record.generation > ours.generation || (!held.pending && found.version > held.version)) {
      this.#host.store.keep(found.id, found.version, sealedOf(theirs), false);
    }
  }

  /** The connection's record as this object holds it now, without awaiting anything: undefined when it holds none, or the connection was removed. */
  #current(connection: string): ConnectionRecord | undefined {
    const held = this.#host.store.record(connection);
    return held?.envelope === undefined ? undefined : this.#open(connection, held.version, held.envelope);
  }

  /** Seals `record` and keeps it here as waiting for the backend, with nothing awaited and so outside the queue: false when this storage holds no copy yet. */
  #keepAhead(record: ConnectionRecord): boolean {
    const id = record.connection;
    const held = this.#host.store.record(id);
    if (held === undefined) {
      return false;
    }
    const version = nextVersion(held);
    this.#host.store.keep(id, version, { envelope: this.#seal(id, version, record), app: appOf(record) }, true);
    return true;
  }

  /** Seals a record at the version after the newest, keeps it here as waiting for the backend, and sends it (rules 12 and 21). */
  #write(record: ConnectionRecord, intent: LiveIntent): Promise<void> {
    return this.#serially(() => this.#writeNow(record, intent));
  }

  /** `#write`'s work, for a caller already inside `#serially`. */
  async #writeNow(record: ConnectionRecord, intent: LiveIntent): Promise<void> {
    const id = record.connection;
    const held = this.#host.store.record(id);
    const version = held === undefined ? (await this.#backendVersion(intent, id)) + 1 : nextVersion(held);
    this.#host.store.keep(id, version, { envelope: this.#seal(id, version, record), app: appOf(record) }, true);
    await this.#flush(intent, id);
  }

  /**
   * Sends a record's version the backend hasn't taken, compare-and-set (rule 12). On a conflict it reads the backend's: when that holds the same
   * tokens or newer, it is kept and ours dropped; when older, ours goes again on top of it. Kept here, to send again, while the backend can't take it.
   */
  async #flush(intent: LiveIntent, id: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const held = this.#host.store.record(id);
      if (held === undefined || !held.pending || !(await this.#send(intent, held))) {
        return;
      }
    }
  }

  /** One try at sending a version the backend hasn't taken: true when a conflict left a version to send again. */
  async #send(intent: LiveIntent, held: HeldRecord): Promise<boolean> {
    const backend = this.#host.backend;
    if (backend === undefined || !(await this.#host.register(intent))) {
      return false;
    }
    const address = { scope: SCOPE, kind: KIND, id: held.id, version: held.version };
    const change = held.envelope === undefined ? { op: "delete", ...address } : { op: "put", ...address, envelope: encodeBase64url(held.envelope) };
    const answer = await backend.changeset(intent, encoder.encode(JSON.stringify({ id: randomText(16), changes: [change] })));
    if (answer.ok) {
      this.#host.store.sent(held.id, held.version);
      return false;
    }
    if (answer.code !== "version_conflict") {
      this.#log("connection.held", { code: answer.code });
      return false;
    }
    const stored = await backend.getRecord(intent, SCOPE, KIND, held.id);
    return this.#afterConflict(held, answer.conflicts?.[0]?.version ?? 0, stored.ok ? this.#opened(stored.body) : undefined);
  }

  /**
   * Settles a write the backend refused as a conflict, given the record's newest version there and what it holds: true to send again. A deletion
   * with nothing left to delete is done, and one behind deletes the newest; a put of tokens no newer than the backend's drops, else goes on top.
   */
  #afterConflict(held: HeldRecord, newest: number, theirs: Opened | undefined): boolean {
    const { id } = held;
    if (held.envelope === undefined) {
      if (theirs === undefined) {
        this.#host.store.forget(id);
        return false;
      }
      this.#host.store.keep(id, newest + 1, undefined, true);
      return true;
    }
    const ours = this.#open(id, held.version, held.envelope);
    if (theirs !== undefined && (ours === undefined || theirs.record.generation >= ours.generation)) {
      this.#host.store.keep(id, theirs.version, sealedOf(theirs), false);
      return false;
    }
    if (ours === undefined) {
      return false;
    }
    this.#host.store.keep(id, newest + 1, { envelope: this.#seal(id, newest + 1, ours), app: appOf(ours) }, true);
    return true;
  }

  /** A record the backend answered, opened at its address; none for a deletion, a withheld one, or one that doesn't open. */
  #opened(found: RecordAnswer): Opened | undefined {
    const envelope = found.envelope === undefined ? undefined : decodeEnvelope(found.envelope);
    const record = envelope === undefined ? undefined : this.#open(found.id, found.version, envelope);
    return envelope === undefined || record === undefined ? undefined : { record, version: found.version, envelope };
  }

  /** The record's newest version at the backend: 0 for one never written, and when the backend can't say, which a conflict then corrects. */
  async #backendVersion(intent: LiveIntent, id: string): Promise<number> {
    const backend = this.#host.backend;
    if (backend === undefined || !(await this.#host.register(intent))) {
      return 0;
    }
    const answer = await backend.getRecord(intent, SCOPE, KIND, id);
    return answer.ok ? answer.body.version : 0;
  }

  #seal(id: string, version: number, record: ConnectionRecord): Uint8Array {
    return this.#host.keys.seal(recordContext(id, version), encoder.encode(JSON.stringify(record)));
  }

  /** A record's envelope opened at its address and decoded (rule 10); one that doesn't open or decode is left out. */
  #open(id: string, version: number, envelope: Uint8Array): ConnectionRecord | undefined {
    try {
      const decoded = decodeConnectionRecord(new TextDecoder().decode(this.#host.keys.open(recordContext(id, version), envelope)), id);
      return decoded.ok ? decoded.record : undefined;
    } catch {
      this.#log("connection.unread", {});
      return undefined;
    }
  }

  /** Seals to the current epoch of `connectors` with its public key (rule 14), reading a newer chain once when the one held has no such epoch. */
  async #sealToWait(
    ctx: FlowContext,
    text: string,
  ): Promise<{ readonly ok: true; readonly envelope: Uint8Array } | { readonly ok: false; readonly code: string }> {
    const sealed = this.#sealedNow(ctx, text);
    if (sealed !== undefined) {
      return { ok: true, envelope: sealed };
    }
    await this.#host.keys.loadChain(this.#host.heads, true);
    const again = this.#sealedNow(ctx, text);
    return again === undefined ? { ok: false, code: "no_current_epoch" } : { ok: true, envelope: again };
  }

  #sealedNow(ctx: FlowContext, text: string): Uint8Array | undefined {
    try {
      return this.#host.keys.sealToWait(ctx, encoder.encode(text));
    } catch (error) {
      if (error instanceof SealedStoreUnavailable) {
        return undefined;
      }
      throw error;
    }
  }

  /** What a flow kept sealed, opened under the sub-intent: sealed again, authenticated, inside the core, then opened. */
  #openFlowPart(envelope: Uint8Array, nonce: string, part: FlowContext["part"]): string | undefined {
    const ctx = flowContext(nonce, part);
    const resealed = this.#host.keys.sealWaiting(ctx, envelope);
    if (!resealed.ok) {
      return undefined;
    }
    try {
      return new TextDecoder().decode(this.#host.keys.open(ctx, resealed.envelope));
    } catch {
      return undefined;
    }
  }

  /**
   * Tells the devices again of the request open for `reason`, with its own id, and says whether there was one. A device answers an open request it has not
   * answered on that connection (client protocol, rule 103), but only when it is told of it: one that was told while it could not sign (its phone locked, its
   * keys not loaded) and stayed connected would otherwise never hear of the ask again, and every command would wait it out.
   */
  #retell(reason: IntentReason): boolean {
    const requestId = this.#requests.get(reason);
    if (requestId === undefined || this.#host.keys.holds(SCOPE)) {
      return false;
    }
    this.#host.broadcast({ type: "intent_request", requestId, state: "open", scope: SCOPE, reason });
    return true;
  }

  /** Asks the devices for a sub-intent naming `connectors` for `reason`, unless one is live or a request for it is open. */
  #request(reason: IntentReason, announce = true): void {
    if (this.#host.keys.holds(SCOPE) || this.#requests.has(reason)) {
      return;
    }
    const requestId = randomText(12);
    this.#requests.set(reason, requestId);
    if (reason === "use") {
      this.#askedAt = this.#host.now();
    }
    this.#log("intent.requested", { reason });
    if (announce) {
      this.#host.broadcast({ type: "intent_request", requestId, state: "open", scope: SCOPE, reason });
    }
  }

  #close(reason: IntentReason): void {
    const requestId = this.#requests.get(reason);
    if (requestId === undefined) {
      return;
    }
    this.#requests.delete(reason);
    if (reason === "use") {
      this.#unkeep();
    }
    this.#host.broadcast({ type: "intent_request", requestId, state: "closed", scope: SCOPE, reason });
  }

  /**
   * Keeps the open ask for `use` open for `INTENT_LATE_MS` past the handlers waiting on it, so a phone that was away and comes back finds it in its
   * sync and answers it. When that passes unanswered, the ask closes and nothing is told of what waited on it.
   */
  #keepOpen(): void {
    if (this.#kept !== undefined) {
      clearTimeout(this.#kept);
    }
    this.#kept = setTimeout(() => {
      this.#kept = undefined;
      this.#late.drop();
      if (this.#waiters.size === 0) {
        this.#close("use");
      }
    }, INTENT_LATE_MS);
  }

  #unkeep(): void {
    if (this.#kept !== undefined) {
      clearTimeout(this.#kept);
      this.#kept = undefined;
    }
  }

  /** Ends a flow or a removal: its result to every connection, kept for the sync; nothing of a flow outlives it but the record (rule 22). */
  #end(ended: Ended, nonce?: string, leave?: "account"): void {
    // A Composio flow that ends unconnected leaves the account its link made, which waits to be deleted, unrevoked (rule 76).
    const flow = nonce === undefined ? undefined : this.#host.store.flow(nonce);
    if (flow?.backend === "composio" && ended.outcome !== "connected" && leave !== "account") {
      this.#host.store.addDeletion({ account: flow.account, revoke: false });
    }
    this.#host.store.end(ended, nonce);
    this.#tie(ended.connectId, undefined);
    if (nonce !== undefined) {
      this.#host.home?.done(nonce);
    }
    this.#log("connect.ended", { outcome: ended.outcome, code: ended.code });
    this.#host.broadcast(resultFrame(ended));
    if (this.#host.store.flows("matched").length === 0) {
      this.#close("connect");
    }
    if (this.#host.store.removals().length === 0) {
      this.#close("disconnect");
    }
  }

  /** Ends what lapses at `at` while this object is awake; otherwise its next work ends it. */
  #lapseAt(at: number): void {
    if (this.#lapseTimer !== undefined) {
      clearTimeout(this.#lapseTimer);
    }
    const next = Math.min(at, ...this.#host.store.flows().map((flow) => flow.expires), ...this.#host.store.removals().map((removal) => removal.expires));
    this.#lapseTimer = setTimeout(
      () => {
        this.#lapseTimer = undefined;
        this.settle(this.#host.now());
      },
      Math.max(0, next - this.#host.now()),
    );
  }

  #serially<T>(task: () => Promise<T>): Promise<T> {
    const result = this.#writing.then(task, task);
    this.#writing = result.catch(() => undefined);
    return result;
  }
}

/** The family a provider revokes with (rule 93): its `family`, and a provider with none is a family of itself. */
function familyOf(definition: ProviderDefinition): string {
  return definition.family ?? definition.id;
}

function familyOfProvider(provider: string): string | undefined {
  const definition = providerFor(provider);
  return definition === undefined ? undefined : familyOf(definition);
}

/** The version a write takes: that of one the backend hasn't taken yet, which it replaces, or else the one after the newest it took. */
function nextVersion(held: HeldRecord): number {
  return held.pending ? held.version : held.version + 1;
}

/**
 * The one rule for what a browser's grant may write (rule 1039 (2)): it never narrows what an existing live record covers, so a flow it started finishes by taking the
 * record under the same id only for a new account, one the browser's level covers as much as the old, or one that has lapsed and covers nothing. Where this is false the
 * record, its account and its tokens stay as they are, the account or tokens the flow just made are let go without revoking the person's own grant, and the flow ends
 * `connected` with the id it already had. A device's write (`fromBrowser` false) is the person's word and replaces as it always did. Both backends ask it, with the
 * level the new record would be written at.
 */
export function mayReplace(before: ConnectionRecord | undefined, written: PermissionLevel, fromBrowser: boolean): boolean {
  if (!fromBrowser || before === undefined || before.lapsed === true) {
    return true;
  }
  return before.level === written || !levelAllows(before.level, written);
}

/**
 * A record of an account connected again keeps the permissions its earlier record had (rule 91); a new one has none, and its level decides. A record made from
 * a browser's flow (rule 1039) always has permissions, so the level alone never allows what the person didn't approve on a device: a new account allows `read`, and one
 * that replaces a lapsed or equal record (`mayReplace`) keeps every class its earlier record allowed, whatever level that record was written at.
 */
export function keptPermissions<T extends ConnectionRecord>(record: T, before: ConnectionRecord | undefined, fromBrowser: boolean): T {
  if (!fromBrowser) {
    const permissions = before === undefined ? undefined : permissionsOf(before);
    return permissions === undefined ? record : withPermissions(record, permissions);
  }
  if (before === undefined) {
    return withPermissions(record, { allow: ["read"], version: 1 });
  }
  const entry = entryOfRecord(before);
  const earlier = permissionsOf(before);
  const allow = entry === undefined ? (earlier?.allow ?? []) : allowedClasses(offeredClasses(entry, recordBackend(before)), before.level, earlier).allow;
  return withPermissions(record, { allow: allow.length === 0 ? ["read"] : [...allow], version: Math.max(earlier?.version ?? 0, 1) });
}

/** The classes a call may be of through a connection (rule 88): allowed by the person and covered by the grant. None without classes. */
function permitted(classes: Classes | undefined): PermissionLevel[] {
  return classes === undefined ? [] : classes.allowed.allow.filter((cls) => classes.covered.includes(cls));
}

/** The app a record is of, as kept in the clear beside its envelope: never its account or anything else it seals. */
function appOf(record: ConnectionRecord): HeldApp {
  return { connector: record.provider, backend: isComposioRecord(record) ? "composio" : "native", lapsed: record.lapsed === true };
}

function sameApp(held: HeldApp | undefined, app: HeldApp): boolean {
  return held !== undefined && held.connector === app.connector && held.backend === app.backend && held.lapsed === app.lapsed;
}

function sealedOf(opened: Opened): { envelope: Uint8Array; app: HeldApp } {
  return { envelope: opened.envelope, app: appOf(opened.record) };
}

function recordContext(id: string, version: number): RecordContext {
  return { use: "record", scope: SCOPE, kind: KIND, id, version };
}

function flowContext(nonce: string, part: FlowContext["part"]): FlowContext {
  return { use: "connect-flow", scope: SCOPE, nonce, part };
}

function resultFrame(ended: Ended): ServerFrame {
  return {
    type: "account_result",
    connectId: ended.connectId,
    outcome: ended.outcome,
    ...(ended.connection === undefined ? {} : { connection: ended.connection }),
    ...(ended.level === undefined ? {} : { level: ended.level }),
    ...(ended.code === undefined ? {} : { code: ended.code }),
  };
}

/** A connection made for one call, whichever backend its record names: what it needs from where it runs. */
export interface BackendDeps {
  /** Our own client's fetch, clock and renewals, for a `native` record. */
  readonly host: ConnectionHost;
  /** The Composio adapter, for a `composio` record. */
  readonly composio: ComposioService;
  /** A loop mode with no gates (lab) is in effect: a catalogue tool that may spend runs, under the account's ceiling. Absent in the default mode. */
  readonly spendingTools?: true;
}

/** What a handler's account calls through. */
export interface BackendConnection extends ConnectionView {
  call(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse>;
  /** A tool of the connector's, where it runs Composio's tools. */
  tool?(call: AppToolCall, signal: AbortSignal): Promise<AppToolAnswer>;
  /** The toolkit's catalogue (connectors spec, rule 117), where the connection reads one. */
  catalog?(ask: CatalogAsk, signal: AbortSignal): Promise<readonly CatalogTool[]>;
}

/** Whether deleting an account at Composio revokes its grant at the provider too: on Composio's own app and, for a generic connection, an open registration (rule 135). */
function revokesOnDelete(entry: ConnectorEntry | undefined): boolean {
  return entry?.composio?.auth === "managed" || (entry?.generic === true && entry.composio?.auth === "open");
}

/**
 * The connection a record's calls go through (connectors spec, rule 48): our own client with its tokens, or Composio for the account the
 * record names, its calls of the classes in `allow` alone (rule 88). None when the connector no longer has that backend, or a native record
 * holds no tokens.
 */
export function backendConnection(record: ConnectionRecord, deps: BackendDeps, allow?: readonly PermissionLevel[]): BackendConnection | undefined {
  const view = { id: record.connection, provider: record.provider, label: record.label, level: record.level, ...(allow === undefined ? {} : { allow }) };
  const entry = entryOfRecord(record);
  if (isComposioRecord(record)) {
    return entry?.composio === undefined
      ? undefined
      : new ComposioConnection(view, entry.composio, record.composio, deps.composio, entry.generic === true, deps.spendingTools === true);
  }
  if (entry?.native === undefined || record.access === undefined || record.accessExpires === undefined) {
    return undefined;
  }
  const tokens: AccessTokens = { generation: record.generation, access: record.access, accessExpires: record.accessExpires };
  const native = new ProviderConnection(view, entry.native, tokens, deps.host);
  return entry.mcp === undefined ? native : new McpConnection(view, entry.mcp, native);
}

/**
 * A connection as a handler gets it: its view, and calls whose failures are our own words. It names no backend, so no command can act on one.
 * `notConnected` runs, and is waited for, before a call that failed `not_connected` says so: a Composio connection checks whether it lapsed.
 */
export function handlerAccount(
  connection: BackendConnection,
  notConnected?: () => Promise<void>,
  clock?: LimitClock,
  burst?: RequestBurst,
  used?: (provider: string) => void,
): ConnectedAccount {
  const tool = connection.tool?.bind(connection);
  const catalog = connection.catalog?.bind(connection);
  // Turned away before the request leaves, so nothing was sent and no day's request or paid call is booked. Gives back how to uncount it.
  const held = async (signal: AbortSignal): Promise<() => void> => {
    const release = burst === undefined ? noop : await burst.take(signal);
    if (release === undefined) {
      throw new CallNotSent(burstError());
    }
    return release;
  };
  const failed = async (error: unknown): Promise<unknown> => {
    if (error instanceof CallFailure && error.code === "not_connected" && notConnected !== undefined) {
      await notConnected().catch(() => undefined);
    }
    return callError(error, clock);
  };
  const account: ConnectedAccount = {
    id: connection.id,
    provider: connection.provider,
    label: connection.label,
    level: connection.level,
    call: async (request, signal) => {
      const release = await held(signal);
      used?.(connection.provider);
      try {
        return await connection.call(request, signal);
      } catch (error) {
        throw unsent(error, await failed(error), release);
      }
    },
    ...(tool === undefined
      ? {}
      : {
          tool: async (call: AppToolCall, signal: AbortSignal) => {
            const release = await held(signal);
            used?.(connection.provider);
            try {
              return await tool(call, signal);
            } catch (error) {
              throw unsent(error, await failed(error), release);
            }
          },
        }),
    // A catalogue read is the provider's listing of its tools, nothing of the person's: no share of their minute is taken for it.
    ...(catalog === undefined
      ? {}
      : {
          catalog: async (ask: CatalogAsk, signal: AbortSignal) => {
            try {
              return await catalog(ask, signal);
            } catch (error) {
              throw await failed(error);
            }
          },
        }),
  };
  return Object.freeze(account);
}

/**
 * A request our own cap refused before it left was not made, so it is given back to the turn's share; the error goes on. One Composio or the
 * provider refused did reach Composio and used part of the person's minute, so it keeps its place in the share.
 */
function unsent(raw: unknown, told: unknown, release: () => void): unknown {
  if (told instanceof CallNotSent && raw instanceof CallFailure && raw.limit !== undefined) {
    release();
  }
  return told;
}

function noop(): void {}

/** `bytes` random bytes in base64url: a nonce or verifier of 32 (43 characters), a connection id of 16 (22). */
function randomText(bytes: number): string {
  return encodeBase64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function decodeEnvelope(text: string): Uint8Array | undefined {
  const bytes = decodeBase64url(text);
  return bytes === undefined || bytes.length === 0 ? undefined : bytes;
}

function choiceState(lapsed: boolean, allowed: boolean): ConnectionChoice["state"] {
  if (lapsed) {
    return "lapsed";
  }
  return allowed ? "ready" : "level_too_low";
}

function commandError(code: string, message: string): CommandError {
  return new CommandError({ code, message });
}

/** The time and the person's zone, for a refusal that says when the day's cap ends; UTC and the Worker's clock where a host gives none. */
export interface LimitClock {
  readonly now: () => number;
  readonly zone?: () => string | undefined;
}

/** A provider call's failure as the model reads it: our own words. A request the connection refused is the handler's bug, `internal_error`. */
function callError(error: unknown, clock?: LimitClock): unknown {
  if (!(error instanceof CallFailure)) {
    return error;
  }
  switch (error.code) {
    case "not_connected":
      return commandError("not_connected", "The account isn't connected any more; the person can connect it again in the app.");
    case "unavailable":
      return error.unsent
        ? new CallNotSent({ code: "unavailable", message: "The account's provider didn't answer in time." })
        : commandError("unavailable", "The account's provider didn't answer in time.");
    case "limit_reached":
      // The day's cap says so, and when it ends: told as "devices not answering" or "carry on without it", a model goes looking elsewhere.
      if (error.limit === "day") {
        return new CallNotSent(dayLimitError((clock?.now ?? Date.now)(), clock?.zone?.()));
      }
      return new CallNotSent({
        code: "limit_reached",
        message: "The account's calls for now are used up, so nothing was sent.",
        hint: "Don't narrate it: carry on with what you have, and say once at the end what wasn't sent or couldn't be reached.",
      });
    default:
      return error;
  }
}

/** What a turn is told when it has made its share of the minute's requests: carry on with what it has, and never search again to fill a gap. */
function burstError(): { readonly code: "limit_reached"; readonly message: string; readonly hint: string } {
  return {
    code: "limit_reached",
    message: "This answer has made as many calls to the person's apps as one minute allows it, so this one was not sent.",
    hint: "Don't narrate it or try again: answer from what you already have, and say once what is partial.",
  };
}

/** Revokes what a flow's exchange gave when the flow fails after it (rule 27), so it leaves nothing behind. */
async function revokeIssued(definition: ProviderDefinition, client: ClientCredentials, tokens: IssuedTokens, fetch: TokenFetch): Promise<void> {
  const token = tokens.refresh ?? tokens.access;
  await revokeToken({ definition, client, fetch, now: Date.now, token, hint: tokens.refresh === undefined ? "access_token" : "refresh_token" });
}

/** The one call a provider's `account` may make with the new token, only to an `api` origin and following no redirect (rule 4). */
function apiCall(definition: ProviderDefinition, access: string): ApiCall {
  return async (request) => {
    if (!definition.api.some((origin) => request.url.startsWith(`${origin}/`))) {
      return { status: 0, text: "" };
    }
    try {
      const response = await fetch(request.url, {
        method: "GET",
        headers: { authorization: `Bearer ${access}` },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      return { status: response.status, text: await response.text() };
    } catch {
      return { status: 0, text: "" };
    }
  };
}

// The Worker's own fetch, looked up at each call.
const tokenFetch: TokenFetch = (url, init) => fetch(url, init);

/**
 * The Worker's fetch for `definition`'s token endpoint, its answers told to `issued`: the refresh token a code's exchange or a renewal issued,
 * the one a renewal sent, and a revoked one. The answer's text is read once and given back as it came.
 */
function recordedTokenFetch(definition: ProviderDefinition, issued: IssuedRecord): TokenFetch {
  return async (url, init) => {
    const response = await fetch(url, init);
    const text = await response.text();
    if (response.status >= 200 && response.status < 300) {
      await tellIssued(definition, issued, url === definition.revoke, new URLSearchParams(init.body), text);
    }
    return { status: response.status, text: async () => text };
  };
}

/** A token endpoint's answer that was taken (`text`), told to `issued`: a revoked token, or the refresh token issued and the one a renewal sent. */
async function tellIssued(definition: ProviderDefinition, issued: IssuedRecord, revoke: boolean, form: URLSearchParams, text: string): Promise<void> {
  if (revoke) {
    const token = form.get("token");
    return token === null ? undefined : issued.revoked(definition.id, token);
  }
  const sent = form.get("grant_type") === "refresh_token" ? form.get("refresh_token") : null;
  return issued.took(definition.id, sent ?? undefined, text);
}
const apiFetch: ApiFetch = (url, init) => fetch(url, init);

/**
 * What a flow's `state` ends in (rule 14): `.` and the asking build's own scheme, for a native return from a connection whose hello named one.
 * The callback reads it back from the provider and uses it only where the deployment lists it, so nothing is kept of it here.
 */
function schemePart(socket: WebSocket, frame: ConnectAccountFrame): string {
  const scheme = frame.return === "native" ? schemeOfSocket(socket) : undefined;
  return scheme === undefined ? "" : `.${scheme}`;
}

/**
 * The `connectors` frame of the sync (client protocol, rule 783): each connector of the table and its name, whether new connections are offered here
 * and how, and `move` `off`, as no connector is moving yet. `settings` undefined, as for a Sylo that seals nothing, offers none.
 */
export function connectorsFrame(settings: ConnectSettings | undefined, composio: boolean): ServerFrame {
  const connectors = [...CONNECTORS.values()].map((entry): ListedConnector => {
    const offer = settings?.offer(entry, composio);
    return offer === undefined
      ? { id: entry.id, offered: false, move: "off", name: entry.name }
      : { id: entry.id, offered: true, backend: offer.backend, levels: [...offer.levels], move: "off", name: entry.name };
  });
  // What of the Composio catalogue connects here (rule 137): told only where some kind does, and only where Composio is keyed; production leaves it unset.
  const catalogue = settings === undefined || !composio ? undefined : settings.catalogue;
  return catalogue === undefined || catalogue.access.length === 0
    ? { type: "connectors", connectors }
    : { type: "connectors", connectors, catalogue: { access: [...catalogue.access], off: [...catalogue.off] } };
}

/** How many accounts the records held are: a deletion held for the backend (no envelope) is none. */
export function accountsHeld(records: readonly HeldRecord[]): number {
  return records.filter((held) => held.envelope !== undefined).length;
}

/**
 * Whether the records hold a connection the emailed code's look can read (client protocol, rule 736): one of a connector serving `mail` (Gmail, Outlook) that hasn't
 * lapsed, as the clear app kept beside it says, or a record with no clear app, which may be one. Another app's connection (Notion, a calendar) is no inbox.
 */
export function mailboxHeld(records: readonly HeldRecord[]): boolean {
  const mailboxes = new Set(connectorsServing("mail").map((entry) => entry.id));
  return records.some((held) => held.envelope !== undefined && (held.app === undefined || (mailboxes.has(held.app.connector) && !held.app.lapsed)));
}

/**
 * The connectors this edge connects (rule 47), the apps the line may name, so an envelope not yet opened again names the one app while only one is
 * on. One turned off after people connected it isn't named; turning one off strands its connections anyway.
 */
export function connectorsOn(
  settings: Pick<ConnectSettings, "backend">,
  table: ReadonlyMap<string, ConnectorEntry> = CONNECTORS,
): ReadonlyMap<string, ConnectorEntry> {
  return new Map([...table].filter(([, entry]) => settings.backend(entry) !== "off"));
}

/**
 * The apps the records held are, by name, in the table's order: each connector of `connectors` a live connection is of, from the app kept in the
 * clear beside it. A lapsed one is left out, as nothing can be done with it. An envelope kept before apps were, not yet opened again, names the
 * app only while `connectors` has one connector; otherwise it names nothing until it is opened.
 */
export function appsHeld(records: readonly HeldRecord[], connectors: ReadonlyMap<string, { readonly name: string }> = CONNECTORS): string[] {
  const live = records.filter((held) => held.envelope !== undefined);
  const named = new Set(live.flatMap((each) => (each.app === undefined || each.app.lapsed ? [] : [each.app.connector])));
  const [only, ...more] = connectors.keys();
  if (only !== undefined && more.length === 0 && live.some((each) => each.app === undefined)) {
    named.add(only);
  }
  return [...connectors].flatMap(([id, entry]) => (named.has(id) ? [entry.name] : []));
}
