// Custom connectors on the edge (the connectors spec, "Custom connectors"; client protocol rules 1148 to 1155): the proposal a probe keeps, the tap that
// connects it, the sign-in, the records, and the tools a person's Sylo calls. `connect` below is the one writer of a `custom` record, and only a device's
// `custom_connect` reaches it; `tools/src/custom-door.test.ts` holds that. Nothing here is keyed by a host, an issuer or a server at module scope.
import type { ApiFetch } from "@sylo/connectors/connection";
import { callCustom } from "@sylo/connectors/custom/call";
import { endpointCaller } from "@sylo/connectors/custom/caller";
import { buildConsentUrl, checkCustomConsent } from "@sylo/connectors/custom/consent";
import { type OauthDiscovery, probe } from "@sylo/connectors/custom/discovery";
import { chooseClient, registerClient } from "@sylo/connectors/custom/register";
import { hashTools, listTools } from "@sylo/connectors/custom/tools";
import { checkPermissionsAction } from "@sylo/connectors/permissions";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ConnectorPermissionsFrame } from "@sylo/protocol/client/connector-permissions";
import type { CustomConnectFrame, CustomProbeFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { CustomPort, CustomProposal, CustomResult, CustomServerView, CustomToolView } from "@sylo/protocol/connectors/custom-port";
import { CUSTOM_SCOPE, type CustomRecord, type CustomToolEntry, type CustomToolsRecord } from "@sylo/protocol/connectors/custom-record";
import { numberedLabels } from "@sylo/protocol/connectors/record";
import type { LogEvent } from "../../log.ts";
import { schemeOfSocket } from "../../sockets.ts";
import type { LiveIntent } from "../../sylo-keys.ts";
import type { PermissionRaises } from "../connectors.ts";
import { accountOf, type CustomTokens, exchangeCode, renewTokens } from "./exchange.ts";
import { type CustomLimits, MAX_ACCOUNTS, MAX_SERVERS, PROPOSAL_MS } from "./limits.ts";
import { type CustomRecords, proposalContext } from "./records.ts";
import type { CustomFlow, CustomStore } from "./store.ts";

export const FLOW_MS = 10 * 60_000;
const RENEW_MARGIN_MS = 60_000;
const INTENT_WAIT_MS = 5_000;
const SCOPE = "connectors";

export interface CustomConnectorsHost {
  readonly store: CustomStore;
  readonly records: CustomRecords;
  readonly fetch: ApiFetch;
  /** Sylo's own hosts in this environment, which no custom URL may name. */
  readonly own: readonly string[];
  /** The edge's callback and its static client document, from configuration; none where the deployment sets none. */
  readonly callback: string | undefined;
  readonly clientDocument: string | undefined;
  readonly returnAddress: (kind: "web" | "native") => string | undefined;
  readonly offered: () => boolean;
  readonly route: () => string;
  /** What checks a raise of a connection's level (rule 90); absent, none can be raised. */
  readonly raises?: PermissionRaises | undefined;
  readonly liveIntent: () => LiveIntent | undefined;
  /** A live `connectors` sub-intent, waiting for the device's own to arrive when it has not yet. */
  readonly awaitIntent: (signal: AbortSignal) => Promise<LiveIntent>;
  /** Unread. */
  readonly limits?: CustomLimits;
  readonly now: () => number;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  readonly broadcast: (frame: ServerFrame) => void;
  readonly keepAlive: (work: Promise<unknown>) => void;
  readonly report: (error: unknown) => void;
  /** Content-free events: ids, counts and codes, never a URL, host, title, tool name or token. */
  readonly log: (event: LogEvent, fields: Record<string, number | string | boolean | undefined>) => void;
}

/** What a probe found, kept sealed under a proposal's id until the person taps, or under a flow until it ends. */
interface Definition {
  readonly v: 1;
  readonly endpoint: string;
  readonly title: string;
  readonly auth: { readonly kind: "none" } | ({ readonly kind: "oauth" } & OauthDiscovery);
  readonly tools: readonly CustomToolEntry[] | undefined;
  readonly by: "person" | "sylo";
  readonly source?: string;
  readonly forTask?: string;
  /** Set when the tap adds another account of a server the person has. */
  readonly server?: string;
  readonly clientId?: string | undefined;
  readonly registration?: "metadata" | "dynamic" | undefined;
}

const randomId = (): string => encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
/** What the error tracker is told of a failure: where it happened and the error's kind, never its message (a fetch failure names the URL, and a host names the service a person uses). */
const nameOnly = (where: string, error: unknown): Error => new Error(`${where}: ${error instanceof Error ? error.name : "unknown"}`);
/** The least time between two re-reads of one server's tools after a call it answered with a failure. */
const RELIST_MS = 10 * 60_000;

/** A proposal's id is 22 lower case letters and digits (110 bits), so a card can be named by it: a Connect card's name is lower case (client protocol, rule 291). */
const idLetter = (byte: number): string => String.fromCharCode(byte % 32 < 26 ? 97 + (byte % 32) : 24 + (byte % 32));
export const proposalIdOf = (): string => Array.from(crypto.getRandomValues(new Uint8Array(22)), idLetter).join("");
const randomNonce = (): string => encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));

function slugOf(title: string): string {
  const slug = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 29)
    .replace(/-+$/g, "");
  return slug.length === 0 ? "server" : slug;
}

const PROBE_CODES = ["invalid_flag_value", "not_mcp", "unavailable", "limit_reached", "not_available"] as const;
const probeCode = (code: string): (typeof PROBE_CODES)[number] => PROBE_CODES.find((known) => known === code) ?? "unavailable";

const hostOf = (url: string): string => new URL(url).host;

/** A server's accounts in the order they were first connected (rule 11's order), so "the first account" is always the same one. */
const byAge = (records: readonly CustomRecord[]): CustomRecord[] =>
  records.toSorted((a, b) => a.connectedAt - b.connectedAt || (a.connection < b.connection ? -1 : 1));

/** The account a held record is: the subject its sign-in named, or for a record written before records kept one, what its own access token says. */
function subjectOf(record: CustomRecord): string | undefined {
  const kept = record.ext?.subject;
  return typeof kept === "string" ? kept : accountOf(record.access)?.subject;
}

/**
 * The held record a new connection of `endpoint` is the same account as (rule 129: no two connections for one account), else undefined for a new one. A server
 * with no sign-in has one account. A record whose account can't be told (written before records kept a subject, or a server that names none) is the first
 * account: a lapsed one is taken by the next sign-in, as it holds no token to lose, and a live one by adding the address again, never by "another account".
 */
function sameAccount(
  existing: readonly CustomRecord[],
  endpoint: string,
  signedIn: { readonly subject: string | undefined } | undefined,
  another: boolean,
): CustomRecord | undefined {
  const peers = byAge(existing.filter((each) => each.endpoint === endpoint));
  if (signedIn === undefined) {
    return peers[0];
  }
  const same = signedIn.subject === undefined ? undefined : peers.find((each) => subjectOf(each) === signedIn.subject);
  const untold = peers.filter((each) => subjectOf(each) === undefined);
  return same ?? untold.find((each) => each.lapsed === true) ?? (another ? undefined : untold[0]);
}

/** The account a call goes through: the one `connection` names among the server's, else its first that serves the tool's class; a refusal's code when none can. */
function accountFor(
  mine: readonly CustomRecord[],
  connection: string | undefined,
  cls: "read" | "act",
): CustomRecord | "not_found" | "not_allowed" | "unavailable" {
  const named = connection === undefined ? undefined : mine.find((record) => record.connection === connection);
  if (connection !== undefined && named === undefined) {
    return "not_found";
  }
  const accounts = (named === undefined ? mine : [named]).filter((record) => record.lapsed !== true);
  const account = cls === "act" ? accounts.find((record) => record.level === "act") : accounts[0];
  return account ?? (accounts.length > 0 ? "not_allowed" : "unavailable");
}

function cut(text: string | undefined, max: number): string | undefined {
  const clean = text
    ?.replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return clean === undefined || clean.length === 0 ? undefined : [...clean].slice(0, max).join("");
}

export class CustomConnectors {
  readonly #host: CustomConnectorsHost;
  readonly #taking = new Set<string>();

  constructor(host: CustomConnectorsHost) {
    this.#host = host;
  }

  // The proposal ----------------------------------------------------------------------------------------------------------------------------------

  /** A device's `custom_probe` (rule 1148): answered to that connection alone with a proposal or a failure. */
  async probe(socket: WebSocket, frame: CustomProbeFrame): Promise<void> {
    const result = await this.propose({ url: frame.url, by: "person" }, AbortSignal.timeout(30_000));
    const answer: Extract<ServerFrame, { type: "custom_proposed" }> = result.ok
      ? { ...this.#proposedFrame(result.proposal, "person"), probeId: frame.probeId }
      : { type: "custom_proposed", probeId: frame.probeId, code: probeCode(result.code) };
    this.#host.sendTo(socket, answer);
  }

  /** Probes the address and keeps what it found for ten minutes; connects nothing (invariant 1). */
  async propose(
    input: { readonly url: string; readonly source?: string; readonly forTask?: string; readonly by: "person" | "sylo" },
    signal: AbortSignal,
  ): Promise<CustomResult<{ readonly proposal: CustomProposal }>> {
    const host = this.#host;
    if (!host.offered()) {
      return { ok: false, code: "not_available" };
    }
    // A source is a page the address was found on: a model's word for it that is not an https URL is refused before a proposal slot is spent.
    if (input.source !== undefined && URL.parse(input.source)?.protocol !== "https:") {
      return { ok: false, code: "invalid_flag_value" };
    }
    host.store.expire(host.now());
    const found = await probe(input.url, { fetch: host.fetch, own: host.own }, signal);
    if (!found.ok) {
      host.log("custom.probe", { code: found.code });
      return { ok: false, code: found.code };
    }
    const title = cut(found.serverInfo?.title ?? found.serverInfo?.name, 64) ?? hostOf(found.endpoint);
    const tools = found.tools?.tools;
    const definition: Definition = {
      v: 1,
      endpoint: found.endpoint,
      title,
      auth: found.auth,
      tools,
      by: input.by,
      ...(input.source === undefined ? {} : { source: input.source }),
      ...(input.forTask === undefined ? {} : { forTask: cut(input.forTask, 120) ?? "" }),
    };
    const id = proposalIdOf();
    const sealed = host.records.seal(proposalContext(id), JSON.stringify(definition));
    if (sealed === undefined) {
      return { ok: false, code: "unavailable" };
    }
    const expires = host.now() + PROPOSAL_MS;
    host.store.addProposal(id, expires, sealed);
    host.log("custom.proposed", { by: input.by, tools: tools?.length ?? 0, oauth: found.auth.kind === "oauth" });
    const proposal: CustomProposal = {
      proposalId: id,
      title,
      endpointHost: hostOf(found.endpoint),
      ...(found.auth.kind === "oauth" ? { authHost: hostOf(found.auth.authorize) } : {}),
      tools: tools?.length ?? 0,
      toolNames: (tools ?? []).slice(0, 8).map((tool) => tool.tool),
      expires,
    };
    this.#last = { definition, proposal };
    return { ok: true, proposal };
  }

  readonly #relisted = new Map<string, number>();
  #last: { readonly definition: Definition; readonly proposal: CustomProposal } | undefined;

  #proposedFrame(proposal: CustomProposal, by: "person" | "sylo"): Extract<ServerFrame, { type: "custom_proposed" }> {
    const kept = this.#last?.proposal === proposal ? this.#last.definition : undefined;
    return {
      type: "custom_proposed",
      proposalId: proposal.proposalId,
      title: proposal.title,
      endpointHost: proposal.endpointHost,
      ...(proposal.authHost === undefined ? {} : { authHost: proposal.authHost }),
      kind: "remote",
      runs: "sylo",
      tools: proposal.tools,
      toolNames: [...proposal.toolNames],
      by,
      ...(kept?.source === undefined ? {} : { source: cut(hostOf(kept.source), 512) ?? "" }),
      ...(kept?.forTask === undefined || kept.forTask === "" ? {} : { forTask: kept.forTask }),
      expires: proposal.expires,
    };
  }

  /** Tells the person's devices of a proposal a command made, which the chat's Add card is built from (rule 1150): no `probeId`. */
  announce(proposal: CustomProposal, by: "person" | "sylo"): void {
    this.#host.broadcast(this.#proposedFrame(proposal, by));
  }

  // The tap: the one door --------------------------------------------------------------------------------------------------------------------------

  /** A device's `custom_connect` (rule 1149). The only writer of a `custom` record, past a proposal the person was shown. */
  async connect(socket: WebSocket, frame: CustomConnectFrame): Promise<void> {
    const host = this.#host;
    const fail = (code: string): void => host.broadcast({ type: "account_result", connectId: frame.connectId, outcome: "failed", code });
    if (!host.offered()) {
      fail("not_available");
      return;
    }
    if (this.#taking.has(frame.connectId)) {
      return;
    }
    this.#taking.add(frame.connectId);
    try {
      const intent = await this.#intent();
      if (intent === undefined) {
        fail("unavailable");
        return;
      }
      await host.records.list(intent);
      const definition = this.#take(frame);
      if (definition === undefined) {
        fail("not_found");
        return;
      }
      const verdict = this.#room(definition);
      if (verdict !== undefined) {
        fail(verdict);
        return;
      }
      if (definition.auth.kind === "none") {
        await this.#finish(frame.connectId, definition, undefined, intent);
        return;
      }
      await this.#startSignIn(socket, frame, definition, definition.auth);
    } catch (error) {
      host.report(nameOnly("custom.connect", error));
      fail("unavailable");
    } finally {
      this.#taking.delete(frame.connectId);
    }
  }

  async #intent(): Promise<LiveIntent | undefined> {
    const live = this.#host.liveIntent();
    if (live !== undefined) {
      return live;
    }
    return this.#host.awaitIntent(AbortSignal.timeout(INTENT_WAIT_MS)).catch(() => undefined);
  }

  /** The definition a tap names: a proposal taken once, or the one an existing server's record holds, for another account. */
  #take(frame: CustomConnectFrame): Definition | undefined {
    const host = this.#host;
    if (frame.proposalId !== undefined) {
      const sealed = host.store.takeProposal(frame.proposalId, host.now());
      const text = sealed === undefined ? undefined : host.records.openSealed(sealed, proposalContext(frame.proposalId));
      return text === undefined ? undefined : (JSON.parse(text) as Definition);
    }
    const mine = host.records.connections().filter((record) => record.server === frame.server);
    const first = mine[0];
    if (first === undefined) {
      return undefined;
    }
    return {
      v: 1,
      endpoint: first.endpoint,
      title: first.title,
      auth:
        first.auth.kind === "none"
          ? { kind: "none" }
          : {
              kind: "oauth",
              issuer: first.auth.issuer,
              authorize: first.auth.authorize,
              token: first.auth.token,
              ...(first.auth.revoke === undefined ? {} : { revoke: first.auth.revoke }),
              clientIdMetadata: first.auth.registration === "metadata",
              scopes: first.auth.scopes,
              resource: first.auth.resource,
            },
      tools: undefined,
      by: first.added.by,
      server: first.server,
      clientId: first.auth.kind === "oauth" ? first.auth.clientId : undefined,
      ...(first.auth.kind === "oauth" ? { registration: first.auth.registration } : {}),
    };
  }

  /** Whether the person has room for this definition: 20 servers, 5 accounts a server. */
  #room(definition: Definition): "limit_reached" | undefined {
    const all = this.#host.records.connections();
    const servers = new Set(all.map((record) => record.server));
    const known = all.find((record) => record.endpoint === definition.endpoint);
    const server = definition.server ?? known?.server;
    if (server === undefined) {
      return servers.size >= MAX_SERVERS ? "limit_reached" : undefined;
    }
    return all.filter((record) => record.server === server).length >= MAX_ACCOUNTS ? "limit_reached" : undefined;
  }

  // Sign-in ---------------------------------------------------------------------------------------------------------------------------------------

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one sign-in start: client choice, sealing and the consent URL read in order
  async #startSignIn(
    socket: WebSocket,
    frame: CustomConnectFrame,
    definition: Definition,
    oauth: Definition["auth"] & { readonly kind: "oauth" },
  ): Promise<void> {
    const host = this.#host;
    const fail = (code: string): void => host.broadcast({ type: "account_result", connectId: frame.connectId, outcome: "failed", code });
    const callback = host.callback;
    if (callback === undefined || host.clientDocument === undefined || host.returnAddress(frame.return) === undefined) {
      fail("unavailable");
      return;
    }
    const signal = AbortSignal.timeout(30_000);
    // One client per person per issuer: a later account of the same server reuses the id their records hold (invariant 5 keeps it in this object).
    const held = host.records.connections().find((record) => record.auth.kind === "oauth" && record.auth.issuer === oauth.issuer);
    let clientId = held?.auth.kind === "oauth" ? held.auth.clientId : definition.clientId;
    let registration: "metadata" | "dynamic" = held?.auth.kind === "oauth" ? held.auth.registration : (definition.registration ?? "dynamic");
    if (clientId === undefined) {
      const choice = chooseClient(oauth, host.clientDocument);
      if (choice.kind === "none") {
        fail("registration_unavailable");
        return;
      }
      if (choice.kind === "metadata") {
        clientId = choice.clientId;
        registration = "metadata";
      } else {
        const registered = await registerClient(choice.registration, callback, { fetch: host.fetch, own: host.own }, signal);
        if (!registered.ok) {
          fail(registered.code);
          return;
        }
        clientId = registered.clientId;
        registration = "dynamic";
      }
    }
    const nonce = randomNonce();
    const verifier = randomNonce();
    const sealedVerifier = host.records.seal({ use: "connect-flow", scope: SCOPE, nonce, part: "verifier" }, verifier);
    const sealedDefinition = host.records.seal(
      { use: "connect-flow", scope: SCOPE, nonce, part: "code" },
      JSON.stringify({ ...definition, clientId, registration }),
    );
    if (sealedVerifier === undefined || sealedDefinition === undefined) {
      fail("no_current_epoch");
      return;
    }
    const scheme = frame.return === "native" ? schemeOfSocket(socket) : undefined;
    const state = `${host.route()}.${nonce}${scheme === undefined ? "" : `.${scheme}`}`;
    const made = await buildConsentUrl({ authorize: oauth.authorize, clientId, callback, scopes: oauth.scopes, state, verifier, resource: oauth.resource });
    // The device runs this same check before it opens anything; failing it here saves a flow that could only be refused there.
    if (!checkCustomConsent(made.url, { authOrigin: new URL(oauth.authorize).origin, callback }).ok) {
      fail("unavailable");
      return;
    }
    const expires = host.now() + FLOW_MS;
    host.store.addFlow({
      nonce,
      connectId: frame.connectId,
      returnKind: frame.return,
      expires,
      issuer: oauth.issuer,
      verifier: sealedVerifier,
      definition: sealedDefinition,
    });
    host.sendTo(socket, { type: "custom_consent", connectId: frame.connectId, url: made.url, expires });
    host.log("custom.consent", { registration });
  }

  /** The edge's callback for a flow of this object (rules 17 to 19): the nonce taken once, `iss` held to the issuer, the code kept sealed. Undefined for a nonce that is not ours. */
  callback(query: {
    readonly nonce: string;
    readonly code?: string;
    readonly error?: string;
    readonly iss?: string;
  }): { readonly ok: boolean; readonly returnKind?: "web" | "native"; readonly connectId?: string } | undefined {
    const host = this.#host;
    const now = host.now();
    const flow = host.store.flow(query.nonce);
    if (flow === undefined) {
      return undefined;
    }
    if (flow.state !== "consent" || flow.expires <= now) {
      return { ok: false };
    }
    const code = query.error === undefined && (query.iss === undefined || query.iss === flow.issuer) ? query.code : undefined;
    const sealed = code === undefined ? undefined : host.records.seal({ use: "connect-flow", scope: SCOPE, nonce: query.nonce, part: "code" }, code);
    if (!host.store.match(query.nonce, now, sealed)) {
      return { ok: false };
    }
    const end = (outcome: "declined" | "failed", failure?: string): void => {
      host.store.endFlow(flow.nonce);
      host.broadcast({ type: "account_result", connectId: flow.connectId, outcome, ...(failure === undefined ? {} : { code: failure }) });
    };
    if (query.error === "access_denied") {
      end("declined");
    } else if (query.iss !== undefined && query.iss !== flow.issuer) {
      end("failed", "consent_failed");
    } else if (code === undefined) {
      end("failed", "consent_failed");
    } else if (sealed === undefined) {
      end("failed", "unavailable");
    } else {
      host.keepAlive(this.#exchange(flow.nonce));
    }
    return { ok: true, returnKind: flow.returnKind, connectId: flow.connectId };
  }

  /** A sub-intent opened: matched flows go on, and records waiting for the backend are sent. */
  intentOpened(intent: LiveIntent): void {
    // Any session intent comes here; only one that names `connectors` may send these records, and the backend refuses the rest as an invalid request.
    if (!intent.scopes.some((granted) => granted.scope === CUSTOM_SCOPE)) {
      return;
    }
    this.#host.keepAlive(
      (async () => {
        for (const flow of this.#host.store.flows("matched")) {
          await this.#exchange(flow.nonce);
        }
        await this.#host.records.resume(intent);
      })(),
    );
  }

  /** Ends the flows whose time ran out, and the proposals. */
  settle(now: number): void {
    this.#host.store.expire(now);
    for (const flow of this.#host.store.flows()) {
      if (flow.expires <= now && flow.state !== "exchanging") {
        this.#host.store.endFlow(flow.nonce);
        this.#host.broadcast({ type: "account_result", connectId: flow.connectId, outcome: "expired" });
      }
    }
  }

  async #exchange(nonce: string): Promise<void> {
    const host = this.#host;
    const flow = host.store.flow(nonce);
    if (flow === undefined || flow.state !== "matched" || flow.code === undefined) {
      return;
    }
    const intent = host.liveIntent();
    if (intent === undefined) {
      return;
    }
    const verifier = host.records.openSealed(flow.verifier, { use: "connect-flow", scope: SCOPE, nonce, part: "verifier" });
    const code = host.records.openSealed(flow.code, { use: "connect-flow", scope: SCOPE, nonce, part: "code" });
    const text = host.records.openSealed(flow.definition, { use: "connect-flow", scope: SCOPE, nonce, part: "code" });
    if (verifier === undefined || code === undefined || text === undefined || !host.store.startExchange(nonce)) {
      return;
    }
    const end = (failure: string): void => {
      host.store.endFlow(nonce);
      host.broadcast({ type: "account_result", connectId: flow.connectId, outcome: "failed", code: failure });
    };
    try {
      const definition = JSON.parse(text) as Definition;
      if (definition.auth.kind !== "oauth" || definition.clientId === undefined || host.callback === undefined) {
        end("exchange_failed");
        return;
      }
      const exchanged = await exchangeCode({
        fetch: host.fetch,
        own: host.own,
        token: definition.auth.token,
        clientId: definition.clientId,
        resource: definition.auth.resource,
        now: host.now,
        signal: AbortSignal.timeout(30_000),
        code,
        verifier,
        callback: host.callback,
      });
      if (!exchanged.ok) {
        end("exchange_failed");
        return;
      }
      host.store.endFlow(nonce);
      await this.#finish(flow.connectId, definition, exchanged.tokens, intent);
    } catch (error) {
      host.report(nameOnly("custom.exchange", error));
      end("exchange_failed");
    }
  }

  // The records ------------------------------------------------------------------------------------------------------------------------------------

  /** Writes the connection and the server's tool snapshot, and tells the devices. Reached only from `connect` and the callback's exchange it started. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one write path: listing, record building and the two writes read in order
  async #finish(connectId: string, definition: Definition, tokens: CustomTokens | undefined, intent: LiveIntent): Promise<void> {
    const host = this.#host;
    const fail = (code: string): void => host.broadcast({ type: "account_result", connectId, outcome: "failed", code });
    const existing = host.records.connections();
    const same = existing.find((each) => each.server === definition.server) ?? existing.find((each) => each.endpoint === definition.endpoint);
    const server = same?.server ?? this.#freshSlug(definition.title, existing);
    const listed =
      definition.tools !== undefined && tokens === undefined
        ? { ok: true as const, tools: definition.tools, hash: await hashOf(definition.tools) }
        : await listTools(
            definition.endpoint,
            endpointCaller({ fetch: host.fetch, endpoint: definition.endpoint, ...(tokens === undefined ? {} : { token: tokens.access }) }),
            AbortSignal.timeout(30_000),
          );
    if (!listed.ok) {
      fail(listed.code === "not_connected" ? "unavailable" : listed.code);
      return;
    }
    // One account is one connection: the same account signing in again refreshes its record (new tokens, new tool list) and keeps its id, level and the
    // time it was first connected, which numbers accounts that share a label (rule 11); another account of the server is a record of its own.
    const subject = tokens?.account?.subject;
    const heldRecord = sameAccount(existing, definition.endpoint, tokens === undefined ? undefined : { subject }, definition.server !== undefined);
    const id = heldRecord?.connection ?? randomId();
    const ext = subject === undefined ? heldRecord?.ext : { ...heldRecord?.ext, subject };
    const record: CustomRecord = {
      v: 1,
      connection: id,
      server,
      title: definition.title,
      kind: "remote",
      runs: "sylo",
      endpoint: definition.endpoint,
      auth:
        definition.auth.kind === "none" || definition.clientId === undefined
          ? { kind: "none" }
          : {
              kind: "oauth",
              issuer: definition.auth.issuer,
              authorize: definition.auth.authorize,
              token: definition.auth.token,
              ...(definition.auth.revoke === undefined ? {} : { revoke: definition.auth.revoke }),
              clientId: definition.clientId,
              registration: definition.registration ?? "dynamic",
              scopes: [...definition.auth.scopes],
              resource: definition.auth.resource,
            },
      label: tokens?.account?.name ?? heldRecord?.label ?? definition.title,
      connectedAt: heldRecord?.connectedAt ?? host.now(),
      generation: heldRecord?.generation ?? 1,
      level: heldRecord?.level ?? "act",
      added: heldRecord?.added ?? { by: definition.by, at: host.now(), ...(definition.source === undefined ? {} : { source: definition.source }) },
      ...(tokens === undefined
        ? {}
        : { access: tokens.access, accessExpires: tokens.accessExpires, ...(tokens.refresh === undefined ? {} : { refresh: tokens.refresh }) }),
      ...(ext === undefined ? {} : { ext }),
    };
    const snapshot: CustomToolsRecord = { v: 1, server, listedAt: host.now(), hash: listed.hash, tools: [...listed.tools] };
    const snapshotId = host.records.snapshots().find((held) => held.record.server === server)?.id ?? id;
    await host.records.put("custom_tools", snapshotId, snapshot, intent);
    await host.records.put("custom", id, record, intent);
    host.log("custom.connected", { tools: listed.tools.length, oauth: record.auth.kind === "oauth" });
    host.broadcast({ type: "account_result", connectId, outcome: "connected", connection: id, level: record.level });
  }

  #freshSlug(title: string, existing: readonly CustomRecord[]): string {
    const taken = new Set(existing.map((record) => record.server));
    const base = slugOf(title);
    for (let n = 1; ; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      // The core refuses a name ending in a hyphen, so the cut of a long title drops the one it may leave.
      const candidate = `x-${base.slice(0, 27 - suffix.length).replace(/-+$/g, "")}${suffix}`;
      if (!taken.has(candidate)) {
        return candidate;
      }
    }
  }

  // Leaving ---------------------------------------------------------------------------------------------------------------------------------------

  owns(connection: string): boolean {
    return this.#host.records.has(connection);
  }

  /** `disconnect_account` of a custom connection (rule 27): revoke where the server lets us, delete the record, and the server's snapshot with its last one. */
  async disconnect(frame: { readonly connectId: string; readonly connection: string }): Promise<void> {
    const host = this.#host;
    const intent = await this.#intent();
    if (intent === undefined) {
      host.broadcast({ type: "account_result", connectId: frame.connectId, outcome: "failed", code: "unavailable" });
      return;
    }
    await host.records.list(intent);
    const record = host.records.connections().find((held) => held.connection === frame.connection);
    if (record === undefined) {
      host.broadcast({ type: "account_result", connectId: frame.connectId, outcome: "failed", code: "not_found" });
      return;
    }
    await this.#drop(record, intent);
    host.broadcast({ type: "account_result", connectId: frame.connectId, outcome: "disconnected", connection: frame.connection });
  }

  /**
   * `connector_permissions` for a custom connection: its level lowered from `act` to `read`, which needs no approval (connectors spec, rule 90); raising it again is
   * refused `approval_required`, as for any connection. Answered with `permissions_result`; `version` is the record's generation.
   */
  async setLevel(frame: ConnectorPermissionsFrame): Promise<void> {
    const host = this.#host;
    const fail = (code: string): void =>
      host.broadcast({ type: "permissions_result", requestId: frame.requestId, connection: frame.connection, outcome: "failed", code });
    const intent = await this.#intent();
    if (intent === undefined) {
      fail("unavailable");
      return;
    }
    await host.records.list(intent);
    const record = host.records.connections().find((held) => held.connection === frame.connection);
    if (record === undefined) {
      fail("not_found");
      return;
    }
    const level: CustomRecord["level"] = frame.allow.at(-1) === "act" ? "act" : "read";
    if (level === "act" && record.level === "read") {
      const refused = await this.#checkRaise(frame, record);
      if (refused !== undefined) {
        fail(refused);
        return;
      }
    }
    const next = level === record.level ? record : { ...record, level, generation: record.generation + 1 };
    if (next !== record) {
      await host.records.put("custom", record.connection, next, intent);
    }
    host.broadcast({
      type: "permissions_result",
      requestId: frame.requestId,
      connection: frame.connection,
      outcome: "changed",
      allow: next.level === "act" ? ["read", "act"] : ["read"],
      version: next.generation,
    });
  }

  /**
   * Rule 90 for a custom connection: the action object is this change's (the server's name as its connector, `read` and `act` offered, the record's generation as the
   * version replaced) and a device's approval of it checks against the account's chain. Undefined when both pass; else `approval_required`, `stale`, `wrong_action` or the approval's code.
   */
  async #checkRaise(frame: ConnectorPermissionsFrame, record: CustomRecord): Promise<string | undefined> {
    const raises = this.#host.raises;
    if (raises === undefined || frame.action === undefined || frame.approval === undefined) {
      return "approval_required";
    }
    if (frame.from !== record.generation) {
      return "stale";
    }
    const action = decodeBase64url(frame.action);
    const approval = decodeBase64url(frame.approval);
    const decoded = action === undefined ? undefined : raises.decodeAction(action);
    const request = {
      connector: record.server,
      connection: record.connection,
      request: frame.requestId,
      offered: ["read", "act"] as const,
      wanted: frame.allow,
      from: frame.from,
    };
    if (action === undefined || approval === undefined || decoded?.ok !== true || !checkPermissionsAction(decoded.object, request)) {
      return "wrong_action";
    }
    const verified = await raises.verify({ approval, action, connection: record.connection, run: frame.requestId });
    return verified.ok ? undefined : verified.code;
  }

  async #drop(record: CustomRecord, intent: LiveIntent): Promise<void> {
    const host = this.#host;
    if (record.auth.kind === "oauth" && record.auth.revoke !== undefined && (record.refresh ?? record.access) !== undefined) {
      await this.#revoke(record).catch(() => undefined);
    }
    await host.records.remove("custom", record.connection, intent);
    const last = host.records.connections().every((other) => other.server !== record.server);
    if (last) {
      for (const held of host.records.snapshots()) {
        if (held.record.server === record.server) {
          await host.records.remove("custom_tools", held.id, intent);
        }
      }
    }
  }

  /** Best effort, 10 s: the token goes only to the address the sign-in named for revocation. */
  async #revoke(record: CustomRecord): Promise<void> {
    if (record.auth.kind !== "oauth" || record.auth.revoke === undefined) {
      return;
    }
    const token = record.refresh ?? record.access;
    if (token === undefined) {
      return;
    }
    const caller = endpointCaller({ fetch: this.#host.fetch, endpoint: record.auth.revoke, maxBytes: 4096 });
    await caller.call(
      {
        method: "POST",
        url: record.auth.revoke,
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams([
          ["token", token],
          ["client_id", record.auth.clientId],
        ]).toString(),
      },
      AbortSignal.timeout(10_000),
    );
  }

  // The port the command line calls ------------------------------------------------------------------------------------------------------------------

  port(): CustomPort {
    return {
      propose: async (input, signal: AbortSignal) => {
        const result = await this.propose(input, signal);
        if (result.ok) {
          this.announce(result.proposal, input.by);
        }
        return result;
      },
      servers: () => this.#servers(),
      search: (query, refresh, signal: AbortSignal) => this.#search(query, refresh, signal),
      help: (name, signal: AbortSignal) => this.#help(name, signal),
      call: (name, args, signal: AbortSignal, connection?: string) => this.#call(name, args, signal, connection),
      remove: (server, signal: AbortSignal, connection?: string) => this.#remove(server, signal, connection),
    };
  }

  #servers(): readonly CustomServerView[] {
    const all = this.#host.records.connections();
    const snapshots = this.#host.records.snapshots();
    // Accounts of one server that share a label are named as the apps name them (rule 11), so the model picks one by the name the person sees.
    const labels = numberedLabels(
      all.map((record) => ({ connection: record.connection, provider: record.server, label: record.label, connectedAt: record.connectedAt })),
    );
    return [...new Set(all.map((record) => record.server))].map((server) => {
      const mine = byAge(all.filter((record) => record.server === server));
      const first = mine[0] as CustomRecord;
      return {
        server,
        title: first.title,
        host: hostOf(first.endpoint),
        tools: snapshots.find((held) => held.record.server === server)?.record.tools.length ?? 0,
        accounts: mine.map((record) => ({
          connection: record.connection,
          label: labels.get(record.connection) ?? record.label,
          level: record.level,
          lapsed: record.lapsed === true,
        })),
      };
    });
  }

  async #search(query: string | undefined, refresh: boolean, signal: AbortSignal): Promise<CustomResult<{ readonly tools: readonly CustomToolView[] }>> {
    if (!this.#host.offered()) {
      return { ok: false, code: "not_available" };
    }
    if (refresh) {
      for (const server of new Set(this.#host.records.connections().map((record) => record.server))) {
        await this.#relist(server, signal);
      }
    }
    const words = (query ?? "")
      .toLowerCase()
      .split(/\s+/)
      .filter((word) => word.length > 0);
    const rows: { readonly view: CustomToolView; readonly score: number }[] = [];
    for (const { record } of this.#host.records.snapshots()) {
      for (const tool of record.tools) {
        const name = `${record.server}.${tool.tool}`;
        const hay = `${name} ${tool.title ?? ""} ${tool.description}`.toLowerCase();
        const score = words.filter((word) => hay.includes(word)).length;
        if (words.length === 0 || score > 0) {
          rows.push({ view: { name, class: tool.class, summary: cut(tool.description, 160) ?? "" }, score });
        }
      }
    }
    rows.sort((left, right) => right.score - left.score);
    return { ok: true, tools: rows.slice(0, 10).map((row) => row.view) };
  }

  async #help(
    name: string,
    _signal: AbortSignal,
  ): Promise<CustomResult<{ readonly description: string; readonly schema: string; readonly class: "read" | "act" }>> {
    const found = this.#find(name);
    if (found === undefined) {
      return { ok: false, code: "not_found" };
    }
    return { ok: true, description: found.tool.description, schema: JSON.stringify(found.tool.schema), class: found.tool.class };
  }

  #find(name: string): { readonly server: string; readonly tool: CustomToolEntry } | undefined {
    const dot = name.indexOf(".");
    const server = name.slice(0, dot);
    const tool = name.slice(dot + 1);
    if (dot < 1 || !server.startsWith("x-")) {
      return undefined;
    }
    const found = this.#host.records
      .snapshots()
      .find((held) => held.record.server === server)
      ?.record.tools.find((each) => each.tool === tool);
    return found === undefined ? undefined : { server, tool: found };
  }

  async #call(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal: AbortSignal,
    connection?: string,
  ): Promise<CustomResult<{ readonly text: string; readonly truncated: boolean }>> {
    const host = this.#host;
    if (!host.offered()) {
      return { ok: false, code: "not_available" };
    }
    // A name not in the snapshot is refused with nothing sent (invariant: the snapshot moves only when asked).
    const found = this.#find(name);
    if (found === undefined) {
      return { ok: false, code: "internal_error" };
    }
    const account = accountFor(byAge(host.records.connections().filter((record) => record.server === found.server)), connection, found.tool.class);
    if (typeof account === "string") {
      return { ok: false, code: account };
    }
    const token = await this.#tokenOf(account, signal);
    if (token === "lapsed") {
      return { ok: false, code: "unavailable" };
    }
    const call = await callCustom({
      call: endpointCaller({ fetch: host.fetch, endpoint: account.endpoint, ...(token === undefined ? {} : { token }) }),
      endpoint: account.endpoint,
      tool: found.tool.tool,
      args,
      secrets: token === undefined ? [] : [token],
      signal,
    });
    if (!call.ok) {
      host.log("custom.call", { code: call.code });
      // A failure of a tool the snapshot lists may mean the server moved on (an unknown tool): its tools are read again, at most once in ten minutes.
      await this.#relistAfterFailure(call.code, found.server, signal);
      return { ok: false, code: call.code === "failed" || call.code === "not_connected" ? "unavailable" : call.code };
    }
    return { ok: true, text: call.text, truncated: call.truncated };
  }

  /** The access token for a call: the held one, or a renewed one when it is about to end; `lapsed` when the server refused the refresh token. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one renewal: expiry, refresh and the lapse read in order
  async #tokenOf(record: CustomRecord, signal: AbortSignal): Promise<string | undefined | "lapsed"> {
    const host = this.#host;
    if (record.auth.kind === "none" || record.access === undefined) {
      return undefined;
    }
    if ((record.accessExpires ?? 0) - RENEW_MARGIN_MS > host.now()) {
      return record.access;
    }
    const intent = host.liveIntent();
    if (record.refresh === undefined || intent === undefined) {
      return (record.accessExpires ?? 0) > host.now() ? record.access : "lapsed";
    }
    const renewed = await renewTokens({
      fetch: host.fetch,
      own: host.own,
      token: record.auth.token,
      clientId: record.auth.clientId,
      resource: record.auth.resource,
      now: host.now,
      signal,
      refresh: record.refresh,
    });
    if (!renewed.ok) {
      if (renewed.code === "invalid_grant") {
        const { access: _a, accessExpires: _e, refresh: _r, ...rest } = record;
        await host.records.put("custom", record.connection, { ...rest, lapsed: true, generation: record.generation + 1 }, intent);
        return "lapsed";
      }
      return (record.accessExpires ?? 0) > host.now() ? record.access : "lapsed";
    }
    await host.records.put(
      "custom",
      record.connection,
      {
        ...record,
        generation: record.generation + 1,
        access: renewed.tokens.access,
        accessExpires: renewed.tokens.accessExpires,
        refresh: renewed.tokens.refresh ?? record.refresh,
      },
      intent,
    );
    return renewed.tokens.access;
  }

  /** Reads `tools/list` again and keeps the snapshot when it changed; the person's own refresh, never a timer. */
  async #relistAfterFailure(code: string, server: string, signal: AbortSignal): Promise<void> {
    if (code === "failed" && this.#host.now() - (this.#relisted.get(server) ?? 0) >= RELIST_MS) {
      this.#relisted.set(server, this.#host.now());
      await this.#relist(server, signal).catch(() => undefined);
    }
  }

  async #relist(server: string, signal: AbortSignal): Promise<void> {
    const host = this.#host;
    const intent = host.liveIntent();
    const account = host.records.connections().find((record) => record.server === server && record.lapsed !== true);
    if (intent === undefined || account === undefined) {
      return;
    }
    const token = await this.#tokenOf(account, signal);
    if (token === "lapsed") {
      return;
    }
    const listed = await listTools(
      account.endpoint,
      endpointCaller({ fetch: host.fetch, endpoint: account.endpoint, ...(token === undefined ? {} : { token }) }),
      signal,
    );
    const held = host.records.snapshots().find((snapshot) => snapshot.record.server === server);
    if (listed.ok && held !== undefined && held.record.hash !== listed.hash) {
      await host.records.put("custom_tools", held.id, { ...held.record, listedAt: host.now(), hash: listed.hash, tools: [...listed.tools] }, intent);
    }
  }

  async #remove(server: string, _signal: AbortSignal, connection?: string): Promise<CustomResult<Record<never, never>>> {
    const host = this.#host;
    const mine = host.records.connections().filter((record) => record.server === server && (connection === undefined || record.connection === connection));
    if (mine.length === 0) {
      return { ok: false, code: "not_found" };
    }
    const intent = host.liveIntent();
    if (intent === undefined) {
      return { ok: false, code: "unavailable" };
    }
    for (const record of mine) {
      await this.#drop(record, intent);
      host.broadcast({ type: "account_result", connectId: randomId(), outcome: "disconnected", connection: record.connection });
    }
    return { ok: true };
  }

  /** Decoded for tests: the flows this object holds. */
  flows(): CustomFlow[] {
    return this.#host.store.flows();
  }
}

async function hashOf(tools: readonly CustomToolEntry[]): Promise<string> {
  return hashTools(tools);
}
