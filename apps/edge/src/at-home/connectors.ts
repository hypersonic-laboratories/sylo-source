// Connecting the person's accounts where your Sylo lives on their computer (docs/specs/connectors/v1.md, rules 105 to 109; the home spec, rules
// 26 to 32): the same flows a Sylo in the cloud runs, with what only our cloud holds reached through the relay. A flow's nonce is registered
// with the relay before the device sees its consent URL or Connect Link, so the edge's callback finds it; a confidential client's exchange,
// renewal and revocation go to the gateway's `oauth_token` and `oauth_revoke`, which add the client's id, secret and redirect themselves; and
// every call to Composio goes to the gateway's Composio roles, under the relay's own Composio user, which this computer never makes. A public
// client's token calls and every call to a provider's API with an access token go from this computer itself.
//
// The tokens stay here: the gateway carries one only for the call it is in, and keeps and logs none. Nothing here logs but roles and codes.

import type { ProxyRequest, ToolAnswer, ToolRequest } from "@sylo/connectors/composio";
import { CallFailure, type ProviderResponse } from "@sylo/connectors/connection";
import { DEFAULT_DEAD_GRANT, type ProviderDefinition } from "@sylo/connectors/definition";
import type { TokenFetch } from "@sylo/connectors/oauth";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import type { ComposioAccountState, ComposioPort } from "../connectors/composio/client.ts";
import type { ConnectorsAtHome, HomeLink } from "../connectors/connectors.ts";
import type { ReturnKind } from "../connectors/settings.ts";
import type { Log } from "../log.ts";
import { type HomeGateway, HomeGatewayRefused, type HomeRole, jsonBody } from "../model/home-gateway.ts";

/** The most flows a home has registered with its relay at once (the home spec, rule 32): one more would be refused there. */
export const MAX_REGISTERED = 8;

/** A gateway refusal made before anything reached a provider or Composio: the tunnel's own, or no call made at all. */
const UNSENT_DETAILS: readonly string[] = Object.freeze(["no_tunnel", "no_runtime", "cancelled"]);

/** What the runtime gives connecting accounts at home. */
export interface HomeConnectSides {
  readonly gateway: HomeGateway;
  readonly log: Log;
  readonly now: () => number;
  /** Sends `connect_register` on the open tunnel; false when none is open. */
  readonly register: (flow: { readonly nonce: string; readonly lapses: number; readonly kind: ReturnKind; readonly connect: string }) => boolean;
  /** Whether a person is connected now: a channel the gateway pays for a code's exchange, a revocation and a Connect Link with (rule 26). */
  readonly personHere: () => boolean;
}

/**
 * The connectors' hooks at home (`ConnectorsAtHome`): the relay's registration of each flow, the Connect Link the gateway makes, and the token
 * calls of each provider, through the gateway for a confidential client and straight from this computer for a public one.
 */
export class HomeConnect implements ConnectorsAtHome {
  readonly #sides: HomeConnectSides;
  /** The flows registered with the relay that haven't lapsed, by nonce: when each lapses. */
  readonly #registered = new Map<string, number>();
  readonly composio: HomeComposio;

  constructor(sides: HomeConnectSides) {
    this.#sides = sides;
    this.composio = new HomeComposio(sides.gateway);
  }

  register(flow: { readonly nonce: string; readonly lapses: number; readonly kind: ReturnKind; readonly connect: string }): boolean {
    const now = this.#sides.now();
    for (const [nonce, lapses] of this.#registered) {
      if (lapses <= now) {
        this.#registered.delete(nonce);
      }
    }
    if (this.#registered.size >= MAX_REGISTERED) {
      this.#sides.log("home.connect", { step: "over_limit", count: this.#registered.size });
      return false;
    }
    if (!this.#sides.register(flow)) {
      return false;
    }
    this.#registered.set(flow.nonce, flow.lapses);
    return true;
  }

  /** A flow's code or Composio's answer came, or the flow ended: it holds a place at the relay no more. */
  done(nonce: string): void {
    this.#registered.delete(nonce);
  }

  personHere(): boolean {
    return this.#sides.personHere();
  }

  /**
   * A Connect Link for a registered nonce (the gateway's `composio_link`): the account Composio made for it, the link and its expiry, and the
   * relay's Composio user and the auth config the gateway chose, which the flow's record keeps (connectors rule 107).
   */
  async link(input: { readonly connector: string; readonly level: PermissionLevel; readonly nonce: string }, signal: AbortSignal): Promise<HomeLink> {
    const json = await callJson(
      this.#sides.gateway,
      "composio_link",
      "composio-link",
      { connector: input.connector, level: input.level, nonce: input.nonce },
      signal,
    );
    const link = linkOf(json);
    if (link === undefined) {
      throw new CallFailure("unavailable");
    }
    return link;
  }

  /**
   * The token endpoint's fetch for `definition` (connectors rule 106): a confidential client's form becomes the gateway's `oauth_token` or
   * `oauth_revoke` with its grant alone, the client's id and redirect dropped, as the gateway adds its own; a public client posts itself.
   */
  tokenFetch(definition: ProviderDefinition): TokenFetch {
    if (definition.client !== "confidential") {
      return (url, init) => fetch(url, init);
    }
    return (url, init) => this.#tokenCall(definition, url, init);
  }

  async #tokenCall(definition: ProviderDefinition, url: string, init: Parameters<TokenFetch>[1]): ReturnType<TokenFetch> {
    const revoke = definition.revoke !== undefined && url === definition.revoke;
    const form = new URLSearchParams(init.body);
    const body = revoke ? revokeBody(form) : grantBody(form);
    if (body === undefined) {
      return answered(REFUSED, "");
    }
    const role = revoke ? "oauth_revoke" : "oauth_token";
    try {
      const params = { provider: definition.id };
      const response = await this.#sides.gateway.call({ role, category: "connectors", feature: role, params, body: jsonBody(body), signal: init.signal });
      return answered(response.status, await response.text());
    } catch (error) {
      const code = error instanceof HomeGatewayRefused ? error.code : "unknown";
      this.#sides.log("home.connect", { step: "token_refused", code });
      return refusedAnswer(definition, error, revoke);
    }
  }
}

/** What the token fetch answers for a gateway's refusal of a token call (`error`), as the connections read a provider's answer. */
function refusedAnswer(definition: ProviderDefinition, error: unknown, revoke: boolean): ReturnType<typeof answered> {
  const code = error instanceof HomeGatewayRefused ? error.code : "unknown";
  if (!revoke && code === "account_not_yours") {
    // The gateway renews only a refresh token our client issued this account (the home spec, rule 72; connectors rule 106): here the grant is dead, so the
    // connection lapses and the person connects it again, as after the provider's own refusal (connectors rule 96).
    const dead = definition.deadGrant ?? DEFAULT_DEAD_GRANT;
    return answered(dead.statuses[0] ?? 400, JSON.stringify({ error: dead.errors[0] ?? "invalid_grant" }));
  }
  // A call that may have reached the provider answers as one that got no answer, which a rotating renewal reads as perhaps spent
  // (connectors rule 100); one refused before it left answers as a refusal, which changes nothing.
  return answered(code === "provider_failed" && !unsent(error) ? 0 : REFUSED, "");
}

/** A `composio_link` answer (the home spec, rule 29): every member text but `expires`, a time, and the link on https; else undefined. */
function linkOf(json: Readonly<Record<string, unknown>>): HomeLink | undefined {
  const { account, url, expires, user, auth } = json;
  const texts = [account, url, user, auth].every((value) => typeof value === "string");
  if (!texts || typeof expires !== "number" || !(url as string).startsWith("https://")) {
    return undefined;
  }
  return { account: account as string, url: url as string, expires, user: user as string, auth: auth as string };
}

/** What the token fetch answers for a call the gateway refused before it reached the provider: a refusal that is no provider's word. */
const REFUSED = 403;

function answered(status: number, text: string): { readonly status: number; text(): Promise<string> } {
  return { status, text: async () => text };
}

/** A code's exchange or a renewal, as the gateway's row takes it (the home spec, rule 27). */
function grantBody(form: URLSearchParams): Record<string, string> | undefined {
  const grant = form.get("grant_type");
  if (grant === "authorization_code") {
    const code = form.get("code");
    const verifier = form.get("code_verifier");
    return code === null ? undefined : { grant, code, ...(verifier === null ? {} : { code_verifier: verifier }) };
  }
  const refresh = form.get("refresh_token");
  return grant === "refresh_token" && refresh !== null ? { grant, refresh_token: refresh } : undefined;
}

function revokeBody(form: URLSearchParams): Record<string, string> | undefined {
  const token = form.get("token");
  const hint = form.get("token_type_hint");
  if (token === null) {
    return undefined;
  }
  return hint === "access_token" || hint === "refresh_token" ? { token, hint } : { token };
}

/**
 * Composio at home (connectors rule 107): every call the cloud's adapter makes, made by the gateway's Composio roles under the relay's user,
 * which the gateway adds itself. Its failures are the adapter's own codes, so the connections above read them as they read the cloud's.
 */
export class HomeComposio implements ComposioPort {
  readonly #gateway: HomeGateway;

  constructor(gateway: HomeGateway) {
    this.#gateway = gateway;
  }

  proxy(request: ProxyRequest, signal: AbortSignal): Promise<ProviderResponse> {
    return this.#proxy(request, signal, "composio-proxy");
  }

  /** The proxy call that names a just-connected account (connectors rule 74), counted as the gateway counts any proxied call. */
  identify(request: ProxyRequest, signal: AbortSignal): Promise<ProviderResponse> {
    return this.#proxy(request, signal, "composio-identity");
  }

  async #proxy(request: ProxyRequest, signal: AbortSignal, feature: string): Promise<ProviderResponse> {
    const body = {
      account: request.account.account,
      method: request.method,
      url: request.url,
      headers: request.headers,
      ...(request.body === undefined ? {} : { body: request.body }),
    };
    const json = await callJson(this.#gateway, "composio_proxy", feature, body, signal);
    const { status, headers, text, truncated } = json;
    if (typeof status !== "number" || typeof text !== "string" || typeof headers !== "object" || headers === null) {
      throw new CallFailure("unavailable");
    }
    // The provider refused Composio's credential: its grant is dead, and nothing was done (connectors rule 57).
    if (status === 401) {
      throw new CallFailure("not_connected", { unsent: true });
    }
    return { status, headers: headers as Record<string, string>, text, truncated: truncated === true };
  }

  async execute(request: ToolRequest, signal: AbortSignal): Promise<ToolAnswer> {
    const json = await callJson(
      this.#gateway,
      "composio",
      "composio-tool",
      { tool: request.tool, account: request.account.account, arguments: request.arguments },
      signal,
    );
    if (typeof json.successful !== "boolean") {
      throw new CallFailure("unavailable");
    }
    return { successful: json.successful, data: json.data, error: typeof json.error === "string" ? json.error : undefined };
  }

  /** Made by the gateway for a registered flow alone (`HomeConnect.link`): never here, where the flow's nonce isn't known. */
  async link(): Promise<never> {
    throw new CallFailure("unavailable", { unsent: true });
  }

  async account(id: string, signal: AbortSignal): Promise<ComposioAccountState | undefined> {
    return (await this.list({ user: "", accounts: [id] }, signal)).find((state) => state.id === id);
  }

  /**
   * The relay's user's accounts (the gateway's `composio_accounts`), those the filter names: the user is always the relay's, whatever the filter
   * says, and the rest of the filter is read here from what the gateway gives.
   */
  async list(
    filter: {
      readonly user: string;
      readonly accounts?: readonly string[];
      readonly toolkits?: readonly string[];
      readonly authConfigs?: readonly string[];
      readonly statuses?: readonly string[];
    },
    signal: AbortSignal,
  ): Promise<ComposioAccountState[]> {
    const accounts = filter.accounts === undefined || filter.accounts.length === 0 ? {} : { accounts: [...filter.accounts] };
    const json = await callJson(this.#gateway, "composio_accounts", "composio-accounts", accounts, signal);
    if (!Array.isArray(json.accounts)) {
      throw new CallFailure("unavailable");
    }
    const listed = (json.accounts as unknown[]).map(stateOf);
    if (listed.some((state) => state === undefined)) {
      throw new CallFailure("unavailable");
    }
    const within = (values: readonly string[] | undefined, value: string): boolean => values === undefined || values.length === 0 || values.includes(value);
    return (listed as ComposioAccountState[]).filter(
      (state) => within(filter.toolkits, state.toolkit) && within(filter.authConfigs, state.authConfig) && within(filter.statuses, state.status),
    );
  }

  /** Deletes an account (the gateway's `composio_delete`); one the relay's user doesn't hold is nobody's to delete here, as good as gone. */
  async delete(id: string, options: { readonly revoke: boolean }, signal: AbortSignal): Promise<"deleted" | "gone"> {
    try {
      const json = await callJson(this.#gateway, "composio_delete", "composio-delete", { account: id, revoke: options.revoke }, signal);
      return json.deleted === "deleted" ? "deleted" : "gone";
    } catch (error) {
      if (error instanceof CallFailure && error.cause instanceof HomeGatewayRefused && error.cause.code === "account_not_yours") {
        return "gone";
      }
      throw error;
    }
  }
}

/** One account of the gateway's answer, as the adapter describes one; undefined for one out of its form. */
function stateOf(value: unknown): ComposioAccountState | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { id, status, toolkit, auth, disabled, config_disabled: configDisabled } = value as Readonly<Record<string, unknown>>;
  if (typeof id !== "string" || typeof status !== "string" || typeof toolkit !== "string" || typeof auth !== "string") {
    return undefined;
  }
  return { id, status, toolkit, authConfig: auth, managed: false, disabled: disabled === true, configDisabled: configDisabled === true };
}

/** A Composio role's call through the gateway, answered as JSON: a refusal as the adapter's `CallFailure`, by whether anything left. */
async function callJson(
  gateway: HomeGateway,
  role: HomeRole,
  feature: string,
  body: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<Readonly<Record<string, unknown>>> {
  let response: Response;
  try {
    response = await gateway.call({ role, category: "connectors", feature, body: jsonBody(body), signal });
  } catch (error) {
    signal.throwIfAborted();
    throw failureOf(error);
  }
  let json: unknown;
  try {
    json = await response.json();
  } catch (error) {
    signal.throwIfAborted();
    throw new CallFailure("unavailable", { cause: error });
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new CallFailure("unavailable");
  }
  return json as Readonly<Record<string, unknown>>;
}

/** The adapter's failure for a gateway's refusal: the day's and the caps' as `limit_reached`, the rest `unavailable`, unsent unless it may have left. */
function failureOf(error: unknown): CallFailure {
  if (!(error instanceof HomeGatewayRefused)) {
    return new CallFailure("unavailable", { cause: error });
  }
  if (error.code === "limit_reached" || error.code === "no_sparks") {
    return new CallFailure("limit_reached", { unsent: true, cause: error });
  }
  return new CallFailure("unavailable", { cause: error, ...(unsent(error) ? { unsent: true } : {}) });
}

/** Whether a refusal came before anything left this computer's relay for a provider or Composio. */
function unsent(error: unknown): boolean {
  return !(error instanceof HomeGatewayRefused) || error.code !== "provider_failed" || UNSENT_DETAILS.includes(error.detail ?? "");
}
