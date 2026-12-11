// The gateway (the home spec, rules 25 to 32 and 72): the part of the relay that makes the paid calls a Sylo on the person's computer asks for, since our
// keys and our money never live on the person's machine. The runtime names what it wants (a role, the messages, a query, a tool) and the
// authority it asks under; the gateway checks that authority with the crypto core, checks the body against its role's row, asks the account's
// day and Sparks, and then calls the same metered layer a Sylo in the cloud calls (`../model/`, the search, picture, clip and transcription layers,
// the Composio adapter, a provider's token endpoint), which chooses the model, the address and the privacy fields itself and books the cost
// under the category the runtime names, in the same ledger. A person's own model never comes here: it goes from the computer to its provider.
//
// Who may make the gateway pay (rule 26): a person connected (a channel open on the tunnel now), a routine they signed with a presence key (a
// home's release receipt for it, good for its run's window and only while the newest for its occurrence), or the one turn a device asked for
// while the computer slept (a one-turn intent, at most 15 minutes from its first call). Anything else is refused by name.
//
// What it logs: the role, the code and whether the answer was whole, and the Sparks booked; for a failure the layer's own code beside the gateway's,
// and for a call stopped before its end why it stopped. Never a body, an answer, a tool, a query, a token, a nonce or an account (rule 40). What it
// keeps: the receipts and one-turn intents it took (ids and times), and HMACs of the codes and refresh tokens our OAuth clients gave the account,
// which a code's exchange and a renewal must name (`./issued.ts`), in the relay's own storage.
import type { VideoStyle } from "@sylo/cli/context";
import { type ComposioAccount, isOwnedRead } from "@sylo/connectors/composio";
import { CallFailure } from "@sylo/connectors/connection";
import type { PermissionLevel } from "@sylo/connectors/definition";
import type { ComposioBinding, ConnectorEntry } from "@sylo/connectors/entry";
import { providerTokenCall } from "@sylo/connectors/oauth";
import { CONNECTORS, connectorFor, providerFor } from "@sylo/connectors/providers";
import { ENFORCED, grantProbe } from "@sylo/connectors/scopes";
import { errorCode } from "@sylo/diagnostics/error-event";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SparksCategory } from "@sylo/protocol/client/frames";
import { decodeUtf8 } from "@sylo/protocol/json";
import { dueCheck } from "@sylo/protocol/keyrelease/schedule";
import type { SpendLimit } from "../account-spend.ts";
import { coreCancelRecords } from "../cancels.ts";
import { composioUserFor, composioUserOf } from "../connectors/composio/accounts.ts";
import { type ComposioAccountState, type ComposioClient, type ComposioEnv, composioFromEnv } from "../connectors/composio/client.ts";
import { ComposioLimits } from "../connectors/composio/limits.ts";
import { ConnectSettings } from "../connectors/settings.ts";
import { errorName, type Log } from "../log.ts";
import { DayCap } from "../model/day-cap.ts";
import { type EmbedEnv, embedderFromEnv } from "../model/embed.ts";
import {
  type GatewayChatBody,
  GatewayChatRefused,
  type GatewayToolUse,
  gatewayChatFromEnv,
  POOL_DAILY_CAP,
  ROUTER_DAILY_CAP,
  type RouterModelEnv,
} from "../model/gateway-chat.ts";
import { type NewsEnv, newsFromEnv } from "../model/news-search.ts";
import { ESTIMATE_PICTURE_USD, type PictureEnv, type PictureShape, type PictureSource, pictureMakerFromEnv } from "../model/picture-make.ts";
import { PRESS_JUDGE_DAILY_CAP } from "../model/press-judge.ts";
import type { SpendGuard } from "../model/spend.ts";
import { type TranscribeEnv, transcriberFromEnv } from "../model/transcribe.ts";
import { ESTIMATE_VIDEO_USD, type VideoSource, videoMakerFromEnv } from "../model/video-make.ts";
import { type SearchEnv, searchFromEnv } from "../model/web-search.ts";
import { type NewsPool, poolReader } from "../news-pool.ts";
import { sparksOf } from "../sparks.ts";
import type { HeadSource, SyloKeys } from "../sylo-keys.ts";
import { DATA_HEADER_BYTES, MAX_DATA_MESSAGE_BYTES, type ToHomeFrame, type ToRelayFrame } from "./frames.ts";
import { checkGatewayBody, type GatewayRole, isGatewayRole } from "./gateway-body.ts";
import { type IssuedTokens, OAUTH_HOURLY_CAP, type TokenKeyEnv } from "./issued.ts";

/** The most requests in flight for an account (rule 30). */
export const GATEWAY_IN_FLIGHT = 16;
/** What became of a part of an answer: on the tunnel, to try again as the second's messages are spent (rule 33), or gone. */
export type GatewayPart = "sent" | "later" | "lost";
/** The most of an answer passed on (rule 30): past it the call stops and ends `ok` false. */
export const MAX_ANSWER_BYTES = 67_108_864;
/** How long a one-turn intent pays for its turn after its first call (rule 26). */
export const ONE_TURN_MS = 15 * 60_000;
/** How often Composio's list of the user's accounts is read at most (rule 31). */
export const ACCOUNTS_EVERY_MS = 60_000;
/**
 * How long an answer's bytes gather before they go on the tunnel, and how soon a part that had to wait tries again (rules 29 and 33). A provider
 * writes a fast answer in hundreds of chunks a second; at this, even every request in flight streaming at once stays under the tunnel's limit.
 */
export const GATHER_MS = 100;
/** How many stories a `news_pool` read takes when it names no number (rule 27). */
const POOL_MOST_STORIES = 200;
/** The longest payload of one data message (rule 9). */
const PART_BYTES = MAX_DATA_MESSAGE_BYTES - DATA_HEADER_BYTES;
/** The most receipts and one-turn intents kept: a person's routines run a few times a day, and each entry goes once its run's window ends. */
const MAX_KEPT = 512;

const RECEIPTS_KEY = "relay.gateway.receipts";
const TURNS_KEY = "relay.gateway.turns";

/**
 * The roles each authority pays for (rule 26). The role picks the model and the authority who pays, as for a Sylo in the cloud: a person
 * connected, a routine's run or a mailbox turn may each make a turn's call and a background call. An OAuth exchange of a code, a revocation,
 * a Connect Link and transcription need the person there; a routine's run and a mailbox turn only renew a token (`#refreshOnly`).
 */
export const CHANNEL_ROLES: readonly GatewayRole[] = Object.freeze([
  "turn",
  "background",
  "embedding",
  "transcription",
  "search",
  "picture",
  "router",
  "composio",
  "composio_proxy",
  "composio_link",
  "oauth_token",
  "oauth_revoke",
  "composio_accounts",
  "composio_delete",
  "news_pool",
  "video",
] as const);
export const RECEIPT_ROLES: readonly GatewayRole[] = Object.freeze([
  "turn",
  "background",
  "embedding",
  "search",
  "picture",
  "router",
  "composio",
  "composio_proxy",
  "oauth_token",
  "composio_accounts",
  "news_pool",
  "video",
] as const);
export const INTENT_ROLES: readonly GatewayRole[] = Object.freeze([
  "turn",
  "background",
  "embedding",
  "transcription",
  "search",
  "picture",
  "router",
  "composio",
  "composio_proxy",
  "oauth_token",
  "composio_accounts",
  "news_pool",
  "video",
] as const);
/**
 * Roles the account's day and Sparks don't hold back, as connecting and removing an account never is in the cloud: an OAuth exchange and a
 * revocation cost nothing at a provider, and a Connect Link and Composio's account calls are its management calls, booked but never capped.
 */
const UNMETERED: readonly GatewayRole[] = Object.freeze([
  "oauth_token",
  "oauth_revoke",
  "composio_link",
  "composio_accounts",
  "composio_delete",
  "news_pool",
] as const);

/** The bindings the gateway reads: the metered layers', and the connectors' settings (the callback, our clients, the auth configs). */
export type GatewayEnv = RouterModelEnv &
  SearchEnv &
  NewsEnv &
  EmbedEnv &
  TranscribeEnv &
  PictureEnv &
  ComposioEnv &
  TokenKeyEnv & { readonly NEWS_POOL?: DurableObjectNamespace<NewsPool> | undefined };

/** The account's day and Sparks as the gateway asks them, the same as for a Sylo in the cloud (rule 28). */
export interface GatewaySpend {
  /** `held` is the dollars and calls of pictures already on their way, which are not booked until they finish. */
  limit(held?: { readonly usd: number; readonly calls: number }): SpendLimit | undefined;
  as(category: SparksCategory): SpendGuard;
}

/** What the gateway needs of the relay and its object. */
export interface GatewaySides {
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
  readonly heads: HeadSource;
  readonly env: GatewayEnv;
  readonly spend: GatewaySpend;
  readonly log: Log;
  readonly now: () => number;
  /** The relay's route, which a flow's `state` begins with (connectors rule 14). */
  readonly route: string;
  /**
   * Whether channel `number` pays now (rule 26): open on the tunnel, or closed on it less than five minutes ago by the relay's own record of
   * when it saw it close, which nothing the runtime sends moves.
   */
  readonly channelPays: (number: number) => boolean;
  /** The activation key object the binding's ticket names, which receipts and one-turn intents must be for. */
  readonly activation: () => Uint8Array | undefined;
  /** Whether a nonce is registered with the relay and hasn't lapsed (rules 31 and 32). */
  readonly registered: (nonce: string) => boolean;
  /**
   * Takes a code the edge's callback brought this relay for a flow the runtime registered (rules 32 and 72), once: false for any other code,
   * one taken already, or one held past its ten minutes.
   */
  readonly takeCode: (code: string) => Promise<boolean>;
  /** What our OAuth clients issued to this account (rule 72): the refresh tokens a renewal may name, and the hour's count of token calls. */
  readonly issued: IssuedTokens;
  /** A frame to the runtime, and a part of an answer's body as a data message of kind 2: false when the part wasn't sent (rule 33). */
  readonly toHome: (frame: ToHomeFrame) => void;
  readonly toHomeData: (id: number, payload: Uint8Array) => GatewayPart;
}

type Request = Extract<ToRelayFrame, { type: "gateway_request" }>;
type Refusal = { readonly code: string; readonly detail?: string };

/**
 * Whether an `oauth_token` request is one only a person connected may make: a code's exchange under a receipt or a one-turn intent, which pay
 * for renewing a token alone (rule 26). Read once the body passed its row's checks, as the grant is the body's.
 */
function refreshOnly(request: Request, json: Readonly<Record<string, unknown>>): boolean {
  return request.role === "oauth_token" && request.authority.channel === undefined && json.grant !== "refresh_token";
}

/** A request taken, waiting for its body or answering. */
interface Flight {
  readonly id: number;
  readonly role: GatewayRole;
  readonly request: Request;
  readonly minor: number;
  readonly parts: Uint8Array[];
  received: number;
  readonly controller: AbortController;
  started: boolean;
  /** The runtime sent `gateway_cancel` for it (rule 29). */
  cancelled: boolean;
  /** The dollars booked for it so far. */
  usd: number;
}

/** A receipt or one-turn intent taken, by its key: its id or `at`, and until when it is kept. */
interface Kept {
  readonly at: number;
  readonly id: string;
  readonly until: number;
}

/**
 * The features of a background call whose own daily cap the cloud keeps in the paid layer (`../model/press-judge.ts`), by the `feature` a home's
 * request names: the same cap here. The account's day and Sparks hold every call whatever it names.
 */
const JUDGE_FEATURES: readonly string[] = Object.freeze(["press-judge", "question-judge", "assent-judge", "shown-judge", "send-judge"] as const);

export class Gateway {
  readonly #sides: GatewaySides;
  /** The picture and clip calls past the account's room check and not yet answered: counted against the room, since each maker books only when it is done. */
  #pictures = 0;
  #clips = 0;
  readonly #flights = new Map<number, Flight>();
  /**
   * Each feature's own cap in the day, as a cloud Sylo's object keeps it: the router's calls and each judge's, counted by the same code; the
   * Composio's count is the adapter's.
   */
  readonly #routerDay: DayCap;
  readonly #poolDay: DayCap;
  readonly #judgeDays: ReadonlyMap<string, DayCap>;
  readonly #composioLimits: ComposioLimits;
  #accounts: { readonly at: number; readonly list: readonly ComposioAccountState[] } | undefined;

  constructor(sides: GatewaySides) {
    this.#sides = sides;
    // Kept in the relay's storage, so a day's cap is the account's however often the object is evicted or restarted (rules 28 and 30).
    const kept = (name: string) => ({ store: sides.storage.kv, key: `home.day.${name}` });
    this.#routerDay = new DayCap(ROUTER_DAILY_CAP, sides.now, kept("router"));
    this.#poolDay = new DayCap(POOL_DAILY_CAP, sides.now, kept("pool"));
    this.#judgeDays = new Map(JUDGE_FEATURES.map((feature) => [feature, new DayCap(PRESS_JUDGE_DAILY_CAP, sides.now, kept(`judge.${feature}`))]));
    this.#composioLimits = new ComposioLimits(sides.storage.kv, sides.now);
  }

  /** `gateway_request` (rule 25): the role and the authority checked before the body is read, then the body awaited. */
  async request(request: Request, minor: number): Promise<void> {
    if (this.#flights.has(request.id)) {
      // Rule 25: an id the runtime gives no other request in flight. A second is dropped; the first goes on.
      this.#sides.log("home.gateway", { step: "refused", code: "id_in_flight" });
      return;
    }
    if (this.#flights.size >= GATEWAY_IN_FLIGHT) {
      this.#refuse(request.id, { code: "gateway_busy" });
      return;
    }
    if (!isGatewayRole(request.role) || !knownAt(request.role, minor)) {
      this.#refuse(request.id, { code: "unknown_role" });
      return;
    }
    // The relay handles the tunnel's messages in order, so the body's parts come only after this check, however long it waits for the backend.
    const refused = await this.#authority(request.role, request);
    if (refused !== undefined) {
      this.#refuse(request.id, { code: "authority_refused", detail: refused });
      return;
    }
    const flight: Flight = {
      id: request.id,
      role: request.role,
      request,
      minor,
      parts: [],
      received: 0,
      controller: new AbortController(),
      started: false,
      cancelled: false,
      usd: 0,
    };
    this.#flights.set(request.id, flight);
    if (request.size === 0) {
      this.#start(flight);
    }
  }

  /** A part of a request's body (rule 25): kept in order until the parts make `size`; past it, `invalid_body`. */
  data(id: number, payload: Uint8Array): void {
    const flight = this.#flights.get(id);
    if (flight === undefined || flight.started) {
      return;
    }
    flight.received += payload.length;
    if (flight.received > flight.request.size) {
      this.#flights.delete(id);
      this.#refuse(id, { code: "invalid_body" });
      return;
    }
    flight.parts.push(payload.slice());
    if (flight.received === flight.request.size) {
      this.#start(flight);
    }
  }

  /**
   * `gateway_cancel` (rule 29): the call stops, booked as far as it went, and ends `ok` false at once with what was booked by then, whatever its layer
   * does with the abort; no longer the tunnel's, nothing more of it goes there and its place is free. A cancel of an id it holds no request for (one
   * answered, refused or never asked) gets the same end, which the runtime ignores, so a runtime waiting on it never waits for good.
   */
  cancel(id: number): void {
    const flight = this.#flights.get(id);
    if (flight !== undefined) {
      flight.cancelled = true;
      flight.controller.abort("cancelled");
      this.#flights.delete(id);
    }
    this.#sides.toHome({ type: "gateway_end", id, sparks: sparksOf(flight?.usd ?? 0), ok: false });
  }

  /** The tunnel closed (rule 10): every call in flight on it stops and is booked as far as it went. */
  closed(): void {
    for (const flight of this.#flights.values()) {
      flight.controller.abort("tunnel closed");
    }
    this.#flights.clear();
  }

  // The authority (rule 26).

  /** The authority's refusal as `detail`, or undefined when it pays for this role. */
  async #authority(role: GatewayRole, request: Request): Promise<string | undefined> {
    const { authority } = request;
    if (authority.channel !== undefined) {
      if (!CHANNEL_ROLES.includes(role)) {
        return "wrong_role";
      }
      return this.#sides.channelPays(authority.channel) ? undefined : "no_channel";
    }
    if (authority.intent !== undefined) {
      return INTENT_ROLES.includes(role) ? this.#oneTurn(authority.intent) : "wrong_role";
    }
    if (authority.receipt !== undefined) {
      return RECEIPT_ROLES.includes(role) ? await this.#receipt(authority.receipt, authority.routine, authority.parent) : "wrong_role";
    }
    return "no_channel";
  }

  /** The binding's activation's id: what a receipt's and a one-turn intent's audience must be. */
  #activationId(): Uint8Array | undefined {
    const activation = this.#sides.activation();
    return activation === undefined ? undefined : this.#sides.keys.activationIdOf(activation);
  }

  /** A one-turn intent: verified with the core for the binding's activation, then good for 15 minutes from its first call (`spent` after). */
  #oneTurn(text: string): string | undefined {
    const activation = this.#activationId();
    const intent = decodeBase64url(text);
    if (activation === undefined || intent === undefined) {
      return activation === undefined ? "wrong_audience" : "invalid_object";
    }
    const verified = this.#sides.keys.verifyOneTurn({ intent, activation });
    if (!verified.ok) {
      return verified.code;
    }
    const now = this.#sides.now();
    const turns = this.#kept(TURNS_KEY, now);
    const key = encodeBase64url(verified.id);
    const first = turns[key];
    if (first === undefined) {
      this.#keep(TURNS_KEY, { ...turns, [key]: { at: now, id: key, until: verified.exp } });
      return undefined;
    }
    return now - first.at > ONE_TURN_MS ? "spent" : undefined;
  }

  /**
   * A home's release receipt with the intent it names (and a renewal's parent): the intent in the background role against the pinned chain and
   * its cancel records, the receipt against that intent and the binding's activation, the run's window, and the newest for its occurrence.
   */
  async #receipt(receiptText: string, routineText: string | undefined, parentText: string | undefined): Promise<string | undefined> {
    const receipt = decodeBase64url(receiptText);
    const routine = routineText === undefined ? undefined : decodeBase64url(routineText);
    const parent = parentText === undefined ? undefined : decodeBase64url(parentText);
    if (receipt === undefined || routine === undefined || (parentText !== undefined && parent === undefined)) {
      // Before 1.3 a receipt came alone, and a receipt alone can't be checked: refused as an object that isn't whole.
      return "invalid_object";
    }
    const { keys, heads, storage } = this.#sides;
    const intent = await keys.verifyBackground({ intent: routine, cancelled: coreCancelRecords(storage), ...(parent === undefined ? {} : { parent }) }, heads);
    if (!intent.ok) {
      return intent.code;
    }
    const activation = this.#activationId();
    if (activation === undefined) {
      return "wrong_audience";
    }
    const verified = await keys.verifyHomeReceipt({ receipt, intent: routine, activation }, heads);
    if (!verified.ok) {
      return verified.code;
    }
    const now = this.#sides.now();
    const until = this.#runEnds(parent ?? routine, verified.due, intent.exp, now);
    if (typeof until === "string") {
      return until;
    }
    return this.#newest(encodeBase64url(intent.id), verified.due, receipt, until, now);
  }

  /** When a run's window ends: a routine's occurrence's end by the due check, a task's intent's `exp`; or the due check's code. */
  #runEnds(root: Uint8Array, due: number, exp: number, now: number): number | string {
    const decoded = this.#sides.keys.intentMembers(root);
    if (!decoded.ok) {
      return decoded.code;
    }
    const { kind, schedule, nbf } = decoded.object;
    if (kind !== "routine") {
      return now < exp ? exp : "expired";
    }
    const checked = dueCheck({ schedule, nbf: typeof nbf === "number" ? nbf : Number.POSITIVE_INFINITY, since: 0, occurrence: due, now });
    return checked.ok ? checked.until : checked.code;
  }

  /** A receipt is good while it is the newest the gateway took for its intent and occurrence, by its `at`: an older one is `old_receipt`. */
  #newest(intent: string, due: number, receipt: Uint8Array, until: number, now: number): string | undefined {
    const decoded = this.#sides.keys.decodeObject("home-receipt", receipt);
    if (!decoded.ok) {
      return decoded.code;
    }
    const at = typeof decoded.object.at === "number" ? decoded.object.at : 0;
    const id = encodeBase64url(decoded.id);
    const receipts = this.#kept(RECEIPTS_KEY, now);
    const key = `${intent}.${due}`;
    const held = receipts[key];
    if (held !== undefined && held.id !== id && held.at >= at) {
      return "old_receipt";
    }
    if (held?.id !== id) {
      this.#keep(RECEIPTS_KEY, { ...receipts, [key]: { at, id, until } });
    }
    return undefined;
  }

  #kept(key: string, now: number): Record<string, Kept> {
    const held = this.#sides.storage.kv.get<Record<string, Kept>>(key) ?? {};
    return Object.fromEntries(Object.entries(held).filter(([, entry]) => entry.until > now));
  }

  #keep(key: string, entries: Record<string, Kept>): void {
    const kept = Object.entries(entries)
      .sort(([, a], [, b]) => b.until - a.until)
      .slice(0, MAX_KEPT);
    this.#sides.storage.kv.put(key, Object.fromEntries(kept));
  }

  // The call.

  /**
   * The body is whole: the authority asked again (rule 26), since the body may have come long after its request (a channel's tail over, a run's window
   * ended), then the body checked against its row (rule 27), the day and Sparks asked (rule 28), and the call made apart from the relay's queue.
   */
  #start(flight: Flight): void {
    flight.started = true;
    void this.#begin(flight).finally(() => {
      if (this.#current(flight)) {
        this.#flights.delete(flight.id);
      }
    });
  }

  async #begin(flight: Flight): Promise<void> {
    const again = flight.request.size === 0 ? undefined : await this.#authority(flight.role, flight.request);
    // Its tunnel closed, or a cancel answered it while its authority was asked again: nothing is called (rule 29).
    if (!this.#current(flight)) {
      return;
    }
    if (again !== undefined) {
      this.#refuse(flight.id, { code: "authority_refused", detail: again });
      return;
    }
    const body = joined(flight.parts, flight.received);
    const text = flight.role === "transcription" ? undefined : decodeUtf8(body);
    const checked = checkGatewayBody(flight.role, flight.request.params, text, flight.minor);
    if (!checked.ok) {
      this.#refuse(flight.id, { code: checked.code });
      return;
    }
    const json = "json" in checked ? checked.json : {};
    if (refreshOnly(flight.request, json)) {
      this.#refuse(flight.id, { code: "authority_refused", detail: "wrong_role" });
      return;
    }
    if (!UNMETERED.includes(flight.role) && !this.#hasRoom(flight)) {
      return;
    }
    await this.#counted(flight, json, body);
  }

  /**
   * Whether the account has room for this call, else it is refused. Pictures and clips on their way are counted as spent at their estimate, so those asked
   * for together cannot all pass the same room.
   */
  #hasRoom(flight: Flight): boolean {
    const waiting = this.#pictures + this.#clips;
    const held = (flight.role === "picture" || flight.role === "video") && waiting > 0;
    const limit = this.#sides.spend.limit(held ? { usd: this.#pictures * ESTIMATE_PICTURE_USD + this.#clips * ESTIMATE_VIDEO_USD, calls: waiting } : undefined);
    if (limit === undefined) {
      return true;
    }
    this.#refuse(flight.id, { code: limit === "week" ? "no_sparks" : "limit_reached" });
    return false;
  }

  /** The call, with a picture or a clip held against the room from the moment it passes the check until it is answered (nothing is awaited between the two). */
  async #counted(flight: Flight, json: Readonly<Record<string, unknown>>, body: Uint8Array): Promise<void> {
    if (flight.role === "picture") {
      this.#pictures += 1;
    } else if (flight.role === "video") {
      this.#clips += 1;
    }
    try {
      await this.#answer(flight, json, body);
    } finally {
      if (flight.role === "picture") {
        this.#pictures -= 1;
      } else if (flight.role === "video") {
        this.#clips -= 1;
      }
    }
  }

  /**
   * Whether `flight` is still this tunnel's: a tunnel that closed ended its calls (rule 10), and the next tunnel, which may give the same id to a
   * request of its own, hears nothing of them.
   */
  #current(flight: Flight): boolean {
    return this.#flights.get(flight.id) === flight;
  }

  /** Makes the call and answers it: `gateway_head`, the body in parts, `gateway_end` with the Sparks booked; or `gateway_error` before a head. */
  async #answer(flight: Flight, json: Readonly<Record<string, unknown>>, body: Uint8Array): Promise<void> {
    const base = this.#sides.spend.as(flight.request.category);
    const guard: SpendGuard = {
      allows: () => base.allows(),
      record: (usd, calls) => {
        flight.usd += Number.isFinite(usd) && usd > 0 ? usd : 0;
        base.record(usd, calls);
      },
    };
    const answer = new Answer(flight, this.#sides, () => this.#current(flight));
    try {
      await this.#call(flight, json, body, guard, answer);
      await answer.sent();
      answer.end(sparksOf(flight.usd), !flight.controller.signal.aborted && !answer.cut);
    } catch (error) {
      if (flight.controller.signal.aborted) {
        // Stopped on purpose (the runtime's cancel, a cut answer, its tunnel's close), which the layer saw only as its call ending: no failure of the
        // layer's, and it ends `ok` false, booked as far as it went (rule 29).
        answer.end(sparksOf(flight.usd), false);
        const reason = stopOf(flight, answer, this.#current(flight));
        this.#sides.log("home.gateway", { step: "stopped", role: flight.role, reason, sparks: sparksOf(flight.usd) });
        return;
      }
      const code = codeOf(error);
      if (answer.headed) {
        answer.end(sparksOf(flight.usd), false);
      } else if (this.#current(flight)) {
        this.#refuse(flight.id, { code });
      }
      const cause = causeOf(error);
      this.#sides.log("home.gateway", { step: "failed", role: flight.role, code, ...(cause === undefined ? {} : { cause }) });
      return;
    }
    this.#sides.log("home.gateway", {
      step: "answered",
      role: flight.role,
      sparks: sparksOf(flight.usd),
      ok: answer.whole,
      ...(answer.lost ? { code: "over_limit" } : {}),
      ...(answer.waits > 0 ? { waits: answer.waits } : {}),
    });
  }

  /** What a reply did with the tools its request offered, counted as a cloud turn's is: an endpoint that types commands where it should call one shows by `upstream`. */
  #toolUse(role: string, used: GatewayToolUse): void {
    this.#sides.log("home.gateway", {
      step: "tools",
      role,
      upstream: used.upstream,
      tools_offered: used.toolsOffered,
      tool_calls: used.toolCalls,
      typed_commands: used.typedCommands,
    });
    if (used.typedCommands > 0) {
      this.#sides.log("model.typed_commands", {
        purpose: role,
        upstream: used.upstream,
        commands: used.typedCommands,
        tools_offered: used.toolsOffered,
        retried: false,
      });
    }
  }

  async #call(flight: Flight, json: Readonly<Record<string, unknown>>, body: Uint8Array, guard: SpendGuard, answer: Answer): Promise<void> {
    const { env } = this.#sides;
    const signal = flight.controller.signal;
    const params = flight.request.params;
    switch (flight.role) {
      case "turn":
      case "background":
      case "router": {
        if (!this.#featureRoom(flight)) {
          throw new GatewayFailure("limit_reached");
        }
        const chat = gatewayChatFromEnv(env, undefined, flight.role, guard, (used) => this.#toolUse(flight.role, used));
        if (chat === undefined) {
          throw new GatewayFailure("provider_failed");
        }
        const called = await chat.call(json as unknown as GatewayChatBody, signal);
        answer.head(called.status);
        await called.relay((chunk) => answer.part(chunk));
        return;
      }
      case "embedding": {
        const embedder = embedderFromEnv(env, undefined, undefined, guard);
        if (embedder === undefined) {
          throw new GatewayFailure("provider_failed");
        }
        const embedded = await embedder.embed(json.input as string[], signal);
        answer.json(200, { vectors: embedded.vectors.map((vector) => [...vector]) });
        return;
      }
      case "transcription": {
        const transcriber = transcriberFromEnv(env, undefined, undefined, guard);
        if (transcriber === undefined) {
          throw new GatewayFailure("provider_failed");
        }
        const request = {
          format: params.format as "m4a" | "webm" | "ogg" | "mp3" | "wav",
          ...(typeof params.language === "string" ? { language: params.language } : {}),
          ...(typeof params.terms === "string" ? { terms: params.terms } : {}),
        };
        const heard = await transcriber.transcribe(body, request, signal);
        answer.json(200, { text: heard.text, seconds: heard.seconds });
        return;
      }
      case "search":
        await this.#search(json, guard, signal, answer);
        return;
      case "picture":
        await this.#picture(json, guard, signal, answer);
        return;
      case "video":
        await this.#video(json, guard, signal, answer);
        return;
      case "composio":
      case "composio_proxy":
        await this.#composio(flight.role, json, guard, signal, answer);
        return;
      case "composio_link":
        await this.#link(json, guard, signal, answer);
        return;
      case "composio_accounts":
        await this.#listAccounts(json, guard, signal, answer);
        return;
      case "composio_delete":
        await this.#deleteAccount(json, guard, signal, answer);
        return;
      case "oauth_token":
      case "oauth_revoke":
        await this.#oauth(flight.role, params, json, answer);
        return;
      case "news_pool":
        await this.#newsPool(json, answer);
        return;
    }
  }

  /** The shared news pool (rule 27): it hears a time and a number, never whose Feed asks, and your Sylo chooses on the person's computer. Nothing is booked. */
  async #newsPool(json: Readonly<Record<string, unknown>>, answer: Answer): Promise<void> {
    const reader = poolReader(this.#sides.env.NEWS_POOL);
    if (reader === undefined) {
      throw new GatewayFailure("provider_failed");
    }
    if (!this.#poolDay.take()) {
      throw new GatewayFailure("limit_reached");
    }
    const since = json.since as number;
    if (json.op === "count") {
      answer.json(200, { count: await reader.count(since) });
    } else {
      // The pool is always asked for the same number, whatever a home names, so every home shares its one cached list and none can make the pool rebuild it on each read by
      // alternating numbers; the home's number only cuts what comes back.
      const listed = await reader.candidates(since, POOL_MOST_STORIES);
      answer.json(200, { candidates: listed.slice(0, (json.limit as number | undefined) ?? POOL_MOST_STORIES) });
    }
  }

  /** A feature's own cap in the day (rule 28): the router's, and a judge's for a background call naming it; a turn has none of its own. */
  #featureRoom(flight: Flight): boolean {
    if (flight.role === "router") {
      return this.#routerDay.take();
    }
    const judge = flight.role === "background" ? this.#judgeDays.get(flight.request.feature) : undefined;
    return judge === undefined || judge.take();
  }

  async #search(json: Readonly<Record<string, unknown>>, guard: SpendGuard, signal: AbortSignal, answer: Answer): Promise<void> {
    const query = json.query as string;
    const limit = typeof json.count === "number" ? json.count : 5;
    if (json.kind === "news") {
      const news = newsFromEnv(this.#sides.env);
      if (news === undefined || !guard.allows()) {
        throw new GatewayFailure(news === undefined ? "provider_failed" : "limit_reached");
      }
      const found = await news.search(query, limit, signal);
      const fees = found.fees ?? Array.from({ length: found.calls }, () => news.feeUsd);
      guard.record(
        fees.reduce((sum, fee) => sum + fee, 0),
        found.calls,
      );
      answer.json(200, { results: found.items });
      return;
    }
    const sites = Array.isArray(json.sites) ? (json.sites as string[]) : [];
    const results = await searchFromEnv(this.#sides.env, undefined, undefined, guard).search({ query, limit, sites }, signal);
    answer.json(200, { results });
  }

  async #picture(json: Readonly<Record<string, unknown>>, guard: SpendGuard, signal: AbortSignal, answer: Answer): Promise<void> {
    const maker = pictureMakerFromEnv(this.#sides.env, undefined, undefined, guard);
    if (maker === undefined) {
      throw new GatewayFailure("provider_failed");
    }
    const sources: PictureSource[] = [];
    for (const input of Array.isArray(json.inputs) ? (json.inputs as string[]) : []) {
      const bytes = decodeBase64url(input);
      const mimeType = bytes === undefined ? undefined : mediaOf(bytes);
      if (bytes === undefined || mimeType === undefined) {
        throw new GatewayFailure("invalid_body");
      }
      sources.push({ bytes, mimeType });
    }
    const made = await maker.make({ prompt: json.prompt as string, shape: SHAPES[json.shape as keyof typeof SHAPES], sources }, signal);
    const media = mediaOf(made.bytes);
    if (media === undefined) {
      throw new GatewayFailure("provider_failed");
    }
    answer.head(200, media);
    answer.part(made.bytes);
  }

  /** A clip (rule 27), made by the cloud's own clip maker: the words, the shape and the look, and the picture it starts from, if any. */
  async #video(json: Readonly<Record<string, unknown>>, guard: SpendGuard, signal: AbortSignal, answer: Answer): Promise<void> {
    const maker = videoMakerFromEnv(this.#sides.env, undefined, undefined, guard);
    if (maker === undefined) {
      throw new GatewayFailure("provider_failed");
    }
    let source: VideoSource | undefined;
    if (typeof json.input === "string") {
      const bytes = decodeBase64url(json.input);
      const mimeType = bytes === undefined ? undefined : mediaOf(bytes);
      if (bytes === undefined || mimeType === undefined) {
        throw new GatewayFailure("invalid_body");
      }
      source = { bytes, mimeType };
    }
    const shape = SHAPES[json.shape as keyof typeof SHAPES];
    const style = typeof json.style === "string" ? { style: json.style as VideoStyle } : {};
    const made = await maker.make({ prompt: json.prompt as string, shape, ...style, ...(source === undefined ? {} : { source }) }, signal);
    answer.head(200, "video/mp4");
    answer.part(made.bytes);
  }

  // Composio (rule 31).

  #composioClient(guard: SpendGuard): ComposioClient {
    const host = { log: this.#sides.log, kv: this.#sides.storage.kv, now: this.#sides.now, limits: this.#composioLimits };
    const client = composioFromEnv(this.#sides.env, host, guard);
    if (client === undefined) {
      throw new GatewayFailure("provider_failed");
    }
    return client;
  }

  /** The account a call names, as Composio lists it under the relay's user, read at most once a minute; `account_not_yours` for any other. */
  async #accountOf(client: ComposioClient, user: string, account: string, signal: AbortSignal): Promise<ComposioAccountState> {
    const now = this.#sides.now();
    let found = this.#accounts?.list.find((each) => each.id === account);
    if (found === undefined && (this.#accounts === undefined || now - this.#accounts.at >= ACCOUNTS_EVERY_MS)) {
      this.#accounts = { at: now, list: await client.list({ user }, signal) };
      found = this.#accounts.list.find((each) => each.id === account);
    }
    if (found === undefined) {
      throw new GatewayFailure("account_not_yours");
    }
    return found;
  }

  /**
   * Whether an account is held to reads: its connector's levels are held to a table (`ENFORCED`), and its auth config is the narrowest level's (or none this edge
   * offers now, which is taken for the narrowest: an account whose level is not known is never trusted with more). The gateway classes an account by its auth
   * config, not by a home record's level: a home Read record on an act-config account is held by the home runtime alone, as before 1.34.
   */
  #heldToReads(entry: ConnectorEntry, authConfig: string): boolean {
    const levels = entry.composio?.levels ?? [];
    if (!ENFORCED.has(entry.id) || levels.length === 0) {
      return false;
    }
    const settings = new ConnectSettings(this.#sides.env);
    // the narrowest level that names this config, so two levels set to one config fail closed; a config no level names is the narrowest's
    const named = levels.find((level) => settings.composioAuth(entry, level) === authConfig);
    return (named ?? levels[0]) === levels[0];
  }

  /**
   * An account on a Read auth config of a connector whose token can hold more than its level (Slack, on Composio's managed app, from 1.34) is held to Sylo's own
   * reads here as it is in a cloud Sylo: the token no longer bounds it, so what the home's own gate let through is checked again at the edge. Its tools must be on
   * the owned list, and its one raw request is the grant probe's own GET. The gateway has no code of its own for a level: a call a Read account may not make is
   * as good as an invalid one.
   */
  #boundReads(
    role: "composio" | "composio_proxy",
    json: Readonly<Record<string, unknown>>,
    entry: ConnectorEntry,
    binding: ComposioBinding,
    authConfig: string,
  ): void {
    if (!this.#heldToReads(entry, authConfig)) {
      return;
    }
    const probe = grantProbe(entry.id);
    const allowed = role === "composio" ? isOwnedRead(binding, json.tool as string) : json.method === "GET" && json.url === probe?.url;
    if (!allowed) {
      throw new GatewayFailure("invalid_body");
    }
  }

  async #composio(
    role: "composio" | "composio_proxy",
    json: Readonly<Record<string, unknown>>,
    guard: SpendGuard,
    signal: AbortSignal,
    answer: Answer,
  ): Promise<void> {
    // The relay's own user, never one the runtime names: a home without one holds no account at Composio.
    const user = composioUserOf(this.#sides.storage.kv);
    if (user === undefined) {
      throw new GatewayFailure("account_not_yours");
    }
    const client = this.#composioClient(guard);
    const state = await this.#accountOf(client, user, json.account as string, signal);
    const entry = [...CONNECTORS.values()].find((each) => each.composio?.toolkit === state.toolkit);
    const binding = entry?.composio;
    if (entry === undefined || binding === undefined) {
      throw new GatewayFailure("account_not_yours");
    }
    const account: ComposioAccount = { account: state.id, user, auth: state.authConfig };
    const common = { account, connection: "home", toolkit: binding.toolkit, version: binding.version };
    this.#boundReads(role, json, entry, binding, state.authConfig);
    if (role === "composio") {
      const ran = await client.execute({ ...common, tool: json.tool as string, arguments: json.arguments as Record<string, unknown> }, signal);
      answer.json(200, { successful: ran.successful, data: ran.data, ...(ran.error === undefined ? {} : { error: ran.error }) });
      return;
    }
    let sent: Awaited<ReturnType<ComposioClient["proxy"]>>;
    try {
      sent = await client.proxy(
        {
          ...common,
          method: json.method as string,
          url: json.url as string,
          headers: json.headers as Record<string, string>,
          ...(typeof json.body === "string" ? { body: json.body } : {}),
        },
        signal,
      );
    } catch (error) {
      // The provider refused Composio's credential (the adapter's `not_connected`): passed back as the provider's 401 it was (rule 29), so
      // the computer lapses the connection as a cloud Sylo does. Nothing of the provider's answer is kept or passed on with it.
      if (error instanceof CallFailure && error.code === "not_connected") {
        answer.json(401, { status: 401, headers: {}, text: "" });
        return;
      }
      throw error;
    }
    answer.json(sent.status, { status: sent.status, headers: sent.headers, text: sent.text, ...(sent.truncated ? { truncated: true } : {}) });
  }

  /** A Connect Link for a registered nonce, with the relay's user, our auth config for the connector's level and the edge's callback. */
  async #link(json: Readonly<Record<string, unknown>>, guard: SpendGuard, signal: AbortSignal, answer: Answer): Promise<void> {
    const nonce = json.nonce as string;
    if (!this.#sides.registered(nonce)) {
      throw new GatewayFailure("unknown_state");
    }
    const settings = new ConnectSettings(this.#sides.env);
    const entry = connectorFor(json.connector as string);
    const binding = entry?.composio;
    const auth = entry === undefined ? undefined : settings.composioAuth(entry, json.level as PermissionLevel);
    if (binding === undefined || auth === undefined) {
      throw new GatewayFailure("invalid_body");
    }
    const callback = settings.callback;
    if (callback === undefined) {
      throw new GatewayFailure("provider_failed");
    }
    const user = composioUserFor(this.#sides.storage.kv);
    const link = await this.#composioClient(guard).link(
      { user, authConfig: auth, callback: `${callback}?state=${this.#sides.route}.${nonce}`, toolkit: binding.toolkit },
      signal,
    );
    answer.json(200, { account: link.account, url: link.url, expires: link.expires, user, auth });
  }

  /**
   * The relay's user's accounts at Composio (rule 31, from 1.7), all of them or those `accounts` names: what checking a new account, a lapse
   * and the reconcile read, and nothing else of Composio's answer (an id, the toolkit, the status, the auth config and whether it is
   * disabled), never an account's name, alias, state or a credential.
   */
  async #listAccounts(json: Readonly<Record<string, unknown>>, guard: SpendGuard, signal: AbortSignal, answer: Answer): Promise<void> {
    const user = composioUserOf(this.#sides.storage.kv);
    if (user === undefined) {
      answer.json(200, { accounts: [] });
      return;
    }
    const accounts = Array.isArray(json.accounts) ? (json.accounts as string[]) : undefined;
    const listed = await this.#composioClient(guard).list({ user, ...(accounts === undefined ? {} : { accounts }) }, signal);
    if (accounts === undefined) {
      this.#accounts = { at: this.#sides.now(), list: listed };
    }
    answer.json(200, {
      accounts: listed.map((state) => ({
        id: state.id,
        status: state.status,
        toolkit: state.toolkit,
        auth: state.authConfig,
        disabled: state.disabled,
        config_disabled: state.configDisabled,
      })),
    });
  }

  /**
   * Deletes one of the relay's user's accounts at Composio (rule 31, from 1.7), revoking its grant at the provider when `revoke` says so: an
   * account the user doesn't hold is `account_not_yours`. `gone` when Composio had none, which is as good as deleted.
   */
  async #deleteAccount(json: Readonly<Record<string, unknown>>, guard: SpendGuard, signal: AbortSignal, answer: Answer): Promise<void> {
    const user = composioUserOf(this.#sides.storage.kv);
    if (user === undefined) {
      throw new GatewayFailure("account_not_yours");
    }
    const client = this.#composioClient(guard);
    const account = json.account as string;
    await this.#accountOf(client, user, account, signal);
    const deleted = await client.delete(account, { revoke: json.revoke === true }, signal);
    // The list read before holds the account no more: the next call that names one it lacks reads Composio's list again.
    this.#accounts = this.#accounts === undefined ? undefined : { at: 0, list: this.#accounts.list.filter((each) => each.id !== account) };
    answer.json(200, { deleted });
  }

  // OAuth (connectors rule 106; rule 72).

  /**
   * A code's exchange, a renewal or a revocation with our client's secret, held to what our client gave this account: at most the hour's count
   * of them (`limit_reached`), a code only once and only one the edge's callback brought this relay (`unknown_state`), a refresh token only one
   * our client issued to this account (`account_not_yours`). What the provider answers is kept as it issues: its refresh token, by its HMAC.
   */
  async #oauth(
    role: "oauth_token" | "oauth_revoke",
    params: Readonly<Record<string, unknown>>,
    json: Readonly<Record<string, unknown>>,
    answer: Answer,
  ): Promise<void> {
    const definition = providerFor(params.provider as string);
    if (definition === undefined) {
      throw new GatewayFailure("invalid_body");
    }
    if (definition.client !== "confidential") {
      throw new GatewayFailure("public_client");
    }
    const settings = new ConnectSettings(this.#sides.env);
    const client = settings.client(definition);
    const callback = settings.callback;
    const { issued } = this.#sides;
    if (client === undefined || callback === undefined || !issued.keyed) {
      throw new GatewayFailure("provider_failed");
    }
    if (!issued.takeCall(OAUTH_HOURLY_CAP)) {
      throw new GatewayFailure("limit_reached");
    }
    const request = { definition, client, fetch: tokenFetch, now: this.#sides.now };
    const { grant, sent } = await this.#grant(role, json, request, callback);
    const answered = await providerTokenCall(grant);
    if (answered.status === 0) {
      throw new GatewayFailure("provider_failed");
    }
    if (answered.status >= 200 && answered.status < 300) {
      await (role === "oauth_revoke" ? issued.revoked(definition.id, json.token as string) : issued.took(definition.id, sent, answered.text));
    }
    answer.head(answered.status);
    answer.part(new TextEncoder().encode(answered.text));
  }

  /**
   * The provider's call for a token request's body, once what it names is checked: a refresh token our client issued this account
   * (`account_not_yours`), or a code the callback brought this relay, taken now (`unknown_state`); a revocation as it came. `sent` is the
   * refresh token a renewal sends.
   */
  async #grant(
    role: "oauth_token" | "oauth_revoke",
    json: Readonly<Record<string, unknown>>,
    request: Omit<Parameters<typeof providerTokenCall>[0], "grant">,
    callback: string,
  ): Promise<{ readonly grant: Parameters<typeof providerTokenCall>[0]; readonly sent?: string }> {
    if (role === "oauth_revoke") {
      const hint: { readonly hint?: "access_token" | "refresh_token" } =
        json.hint === "access_token" || json.hint === "refresh_token" ? { hint: json.hint } : {};
      return { grant: { ...request, grant: "revoke", token: json.token as string, ...hint } };
    }
    if (json.grant === "refresh_token") {
      const sent = json.refresh_token as string;
      if (!(await this.#sides.issued.refreshIssued(request.definition.id, sent))) {
        throw new GatewayFailure("account_not_yours");
      }
      return { grant: { ...request, grant: "refresh_token", refresh: sent }, sent };
    }
    if (!(await this.#sides.takeCode(json.code as string))) {
      throw new GatewayFailure("unknown_state");
    }
    const verifier = typeof json.code_verifier === "string" ? { verifier: json.code_verifier } : {};
    return { grant: { ...request, grant: "authorization_code", code: json.code as string, callback, ...verifier } };
  }

  #refuse(id: number, refusal: Refusal): void {
    this.#sides.log("home.gateway", { step: "refused", code: refusal.code, ...(refusal.detail === undefined ? {} : { detail: refusal.detail }) });
    this.#sides.toHome({ type: "gateway_error", id, code: refusal.code, ...(refusal.detail === undefined ? {} : { detail: refusal.detail }) });
  }
}

/**
 * One answer on its way to the runtime: the head once, the body in parts of a data message's size, the end once (rule 29). A part the relay
 * couldn't send past the tunnel's limits (rule 33) cuts the answer: the call stops, and its end says `ok` false, so the runtime never takes what
 * came as the whole. Nothing goes once the flight is no longer its tunnel's.
 */
class Answer {
  readonly #flight: Flight;
  readonly #sides: GatewaySides;
  readonly #current: () => boolean;
  #bytes = 0;
  headed: boolean = false;
  cut: boolean = false;
  /** A part was dropped at the tunnel's limits. */
  lost: boolean = false;
  whole: boolean = false;
  /** How many times a part waited for the tunnel's next second. */
  waits: number = 0;
  /** The bytes not yet on the tunnel, in order. */
  #held: Uint8Array[] = [];
  #sentAt: number | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #onSent: (() => void) | undefined;

  constructor(flight: Flight, sides: GatewaySides, current: () => boolean) {
    this.#flight = flight;
    this.#sides = sides;
    this.#current = current;
  }

  head(status: number, media?: "image/webp" | "image/jpeg" | "image/png" | "video/mp4"): void {
    this.headed = true;
    if (this.#current()) {
      this.#sides.toHome({
        type: "gateway_head",
        id: this.#flight.id,
        status: Math.min(599, Math.max(100, status)),
        ...(media === undefined ? {} : { media }),
      });
    }
  }

  part(bytes: Uint8Array): void {
    if (this.#stopped()) {
      return;
    }
    if (this.#bytes + bytes.length > MAX_ANSWER_BYTES) {
      this.cut = true;
      this.#flight.controller.abort("answer past its limit");
      return;
    }
    this.#bytes += bytes.length;
    this.#held.push(bytes);
    if (this.#timer !== undefined) {
      return;
    }
    const wait = this.#sentAt === undefined ? 0 : this.#sentAt + GATHER_MS - this.#sides.now();
    if (wait > 0) {
      this.#sendIn(wait);
    } else {
      this.#send();
    }
  }

  /** The body is over: what gathered goes now. Settles once all of it went, or it never will. */
  sent(): Promise<void> {
    this.#stopTimer();
    this.#send();
    if (this.#held.length === 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.#onSent = resolve;
    });
  }

  #stopTimer(): void {
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }

  #sendIn(ms: number): void {
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      this.#send();
    }, ms);
  }

  /** What is held, as one message or as few as its size allows; a second with no messages left keeps the rest for the next (rule 33). */
  #send(): void {
    const bytes = joined(
      this.#held,
      this.#held.reduce((size, piece) => size + piece.length, 0),
    );
    this.#held = [];
    for (let at = 0; at < bytes.length && !this.#stopped(); at += PART_BYTES) {
      if (this.#offer(bytes.subarray(at, at + PART_BYTES)) === "later") {
        this.waits += 1;
        this.#held = [bytes.subarray(at)];
        this.#sendIn(GATHER_MS);
        return;
      }
    }
    this.#sentAt = this.#sides.now();
    this.#onSent?.();
  }

  /** One part to the tunnel; one that can never go cuts the answer and stops the call. */
  #offer(part: Uint8Array): GatewayPart {
    const current = this.#current();
    const went = current ? this.#sides.toHomeData(this.#flight.id, part) : "lost";
    if (went === "lost") {
      this.cut = true;
      this.lost = current;
      this.#flight.controller.abort(current ? "answer lost a part" : "tunnel closed");
    }
    return went;
  }

  #stopped(): boolean {
    return this.cut || this.#flight.controller.signal.aborted;
  }

  json(status: number, value: unknown): void {
    this.head(status);
    this.part(new TextEncoder().encode(JSON.stringify(value)));
  }

  end(sparks: number, ok: boolean): void {
    this.#stopTimer();
    this.whole = ok;
    if (this.#current()) {
      this.#sides.toHome({ type: "gateway_end", id: this.#flight.id, sparks, ok });
    }
  }
}

/** A failure with the gateway's own code (rule 29). */
class GatewayFailure extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = "GatewayFailure";
    this.code = code;
  }
}

/** The gateway's code for a layer's failure: its own, the day's, or `provider_failed`. Layers' codes otherwise stay in the layer. */
function codeOf(error: unknown): string {
  if (error instanceof GatewayFailure) {
    return error.code;
  }
  if (error instanceof GatewayChatRefused) {
    return "limit_reached";
  }
  const code = error instanceof CallFailure || (error instanceof Error && "code" in error) ? (error as { code?: unknown }).code : undefined;
  return code === "day_limit" || code === "limit_reached" ? "limit_reached" : "provider_failed";
}

/**
 * The layer's own code for a failure the gateway answers with its own (an embedder's `busy` or `too_large`, a clip's `refused` or `lost`), else the
 * error's class name: for the failure's log line alone, as the runtime is told only the gateway's code (rule 29). Never a message (rule 40).
 */
function causeOf(error: unknown): string | undefined {
  return error instanceof GatewayFailure ? undefined : (errorCode(error) ?? errorName(error));
}

/**
 * Why a call stopped before its layer was done: its tunnel closed (rule 10), a part was dropped at the tunnel's limits (rule 33), the runtime cancelled
 * it (rule 29), or its answer passed its limit (rule 30).
 */
function stopOf(flight: Flight, answer: Answer, current: boolean): "tunnel_closed" | "over_limit" | "cancelled" | "answer_limit" {
  if (answer.lost) {
    return "over_limit";
  }
  // Before the tunnel: a cancelled call is no longer the tunnel's either.
  if (flight.cancelled) {
    return "cancelled";
  }
  return current ? "answer_limit" : "tunnel_closed";
}

/** Whether a role is known on a tunnel of `minor`: the body checker says `unknown_role` for any other. */
function knownAt(role: string, minor: number): boolean {
  const checked = checkGatewayBody(role, {}, "{}", minor);
  return checked.ok || checked.code !== "unknown_role";
}

/** The body's parts joined. */
function joined(parts: readonly Uint8Array[], size: number): Uint8Array {
  const body = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    body.set(part, at);
    at += part.length;
  }
  return body;
}

/** A picture's media type by its first bytes; undefined for anything but WebP, JPEG and PNG. */
function mediaOf(bytes: Uint8Array): "image/webp" | "image/jpeg" | "image/png" | undefined {
  const starts = (...prefix: number[]) => prefix.every((byte, index) => bytes[index] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47)) {
    return "image/png";
  }
  if (starts(0xff, 0xd8, 0xff)) {
    return "image/jpeg";
  }
  const riff = starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return riff ? "image/webp" : undefined;
}

/** The spec's shapes as the picture layer names them. */
const SHAPES: Readonly<Record<"square" | "portrait" | "landscape", PictureShape>> = Object.freeze({ square: "square", portrait: "tall", landscape: "wide" });

/** The Worker's fetch for a provider's token endpoint. */
const tokenFetch: Parameters<typeof providerTokenCall>[0]["fetch"] = async (url, init) => {
  const response = await fetch(url, init);
  return { status: response.status, text: () => response.text() };
};
