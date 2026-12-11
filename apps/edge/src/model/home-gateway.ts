// The metered layer at home (docs/specs/home/v1.md, rules 25 to 30): where your Sylo runs on the person's own computer, no key of ours is there,
// so every paid call goes through the relay's gateway instead of to a provider. Each layer's factory hands out the same interface as in the
// cloud, built over `HomeGateway` when the env carries one: a chat call is made exactly as in the cloud, to a reserved address that never
// resolves, and translated here into the gateway's `turn`, `background` or `router` row (the messages, the tools, the reply's limits), with the
// model, the routing, the key and the privacy fields dropped, since the gateway chooses them itself; the other layers ask by role for what
// they want (texts to embed, a query, audio, a prompt). A person's own model never goes this way: it goes from the computer to the fixed
// address of its provider (`providers.ts`).

import type { SparksCategory } from "@sylo/protocol/client/frames";
import { FAILURE_SOURCE_HEADER } from "./errors.ts";
import type { FetchFn } from "./request.ts";
import type { SpendGuard } from "./spend.ts";

/** The roles a home asks the gateway for (the home spec, rule 27). */
export type HomeRole =
  | "turn"
  | "background"
  | "router"
  | "embedding"
  | "transcription"
  | "search"
  | "picture"
  | "composio"
  | "composio_proxy"
  | "composio_link"
  | "oauth_token"
  | "oauth_revoke"
  | "composio_accounts"
  | "composio_delete"
  | "news_pool"
  | "video";

/** One call through the gateway: the runtime's tunnel answers it as the provider's `Response` would come, or throws `HomeGatewayRefused`. */
export interface HomeGateway {
  call(input: {
    readonly role: HomeRole;
    readonly category: SparksCategory;
    readonly feature: string;
    readonly params?: Readonly<Record<string, unknown>>;
    readonly body: Uint8Array;
    readonly signal?: AbortSignal;
  }): Promise<Response>;
}

/** The env member a home sets: every layer's factory reads it. */
export interface HomeGatewayEnv {
  readonly HOME_GATEWAY?: HomeGateway;
}

/** A refusal from the gateway or the tunnel, by the home spec's code. */
export class HomeGatewayRefused extends Error {
  readonly code: string;
  readonly detail: string | undefined;

  constructor(code: string, detail?: string, options?: ErrorOptions) {
    super(`the gateway refused the call: ${code}`, options);
    this.name = "HomeGatewayRefused";
    this.code = code;
    this.detail = detail;
  }
}

/**
 * The address a home's chat calls are made to: reserved, so it never resolves, and only `homeChatSend` takes a request to it. The model ids
 * a home's env names stand for the gateway's roles, and the key is no key: the gateway sets all three itself.
 */
export const HOME_GATEWAY_ORIGIN = "https://gateway.home.invalid";
export const HOME_MODEL_ENV = Object.freeze({
  MODEL_BASE_URL: `${HOME_GATEWAY_ORIGIN}/api/v1`,
  MODEL_ID: "home/turn",
  BACKGROUND_MODEL_ID: "home/background",
  SKILL_ROUTER_MODEL_ID: "home/router",
  OPENROUTER_API_KEY: "home-gateway",
} as const);
const ROLE_OF_MODEL: Readonly<Record<string, "turn" | "background" | "router">> = Object.freeze({
  [HOME_MODEL_ENV.MODEL_ID]: "turn",
  [HOME_MODEL_ENV.BACKGROUND_MODEL_ID]: "background",
  [HOME_MODEL_ENV.SKILL_ROUTER_MODEL_ID]: "router",
});

/** The members of a chat call the gateway's `turn` and `background` rows take (rule 27); `router` takes them but the tools. */
const CHAT_MEMBERS = ["messages", "tools", "tool_choice", "max_tokens", "temperature", "stop", "response_format", "reasoning"] as const;
const ROUTER_MEMBERS = Object.freeze(["messages", "max_tokens", "temperature", "stop", "response_format", "reasoning"] as const);
const EFFORTS = ["low", "medium", "high"] as const;

/** The category a call is booked under: the guard's, which the account's ledger handed out for one kind of work, or the layer's own. */
export function categoryOf(guard: SpendGuard | undefined, fallback: SparksCategory): SparksCategory {
  return guard?.category ?? fallback;
}

const encoder = new TextEncoder();

export function jsonBody(value: unknown): Uint8Array {
  return encoder.encode(JSON.stringify(value));
}

/**
 * The fetch a home's chat calls go through: a request to `HOME_GATEWAY_ORIGIN` becomes one gateway call of the role its model id stands for,
 * with the row's members alone, and any other request (the person's own model at its provider's fixed address) goes out as it is.
 */
export function homeChatSend(gateway: HomeGateway, guard: SpendGuard | undefined, feature?: string): FetchFn {
  return async (url, init) => {
    if (!url.startsWith(`${HOME_GATEWAY_ORIGIN}/`)) {
      return fetch(url, init);
    }
    const role = chatRole(init.body);
    if (role === undefined) {
      return Response.json({ error: { message: "not a chat call a home makes" } }, { status: 400 });
    }
    const body = chatBody(JSON.parse(String(init.body)) as Readonly<Record<string, unknown>>, role);
    try {
      return await gateway.call({
        role,
        category: categoryOf(guard, role === "turn" ? "chat" : "other"),
        feature: feature ?? role,
        body: jsonBody(body),
        ...(init.signal === undefined || init.signal === null ? {} : { signal: init.signal }),
      });
    } catch (error) {
      return refusedAnswer(error);
    }
  };
}

/** The role a chat request's model id stands for, or undefined for a body no home makes. */
function chatRole(body: RequestInit["body"]): "turn" | "background" | "router" | undefined {
  if (typeof body !== "string") {
    return undefined;
  }
  try {
    const model = (JSON.parse(body) as { readonly model?: unknown }).model;
    return typeof model === "string" ? ROLE_OF_MODEL[model] : undefined;
  } catch {
    return undefined;
  }
}

/** A chat body as the gateway's row takes it: its members and nothing else, and a reasoning effort only where the row lists one. */
export function chatBody(body: Readonly<Record<string, unknown>>, role: "turn" | "background" | "router"): Record<string, unknown> {
  const members: readonly string[] = role === "router" ? ROUTER_MEMBERS : CHAT_MEMBERS;
  const out: Record<string, unknown> = {};
  for (const name of members) {
    if (!Object.hasOwn(body, name) || body[name] === undefined) {
      continue;
    }
    if (name === "reasoning") {
      const asked = (body.reasoning as { readonly effort?: unknown } | undefined)?.effort;
      // The gateway's row tops out at high: a call asked to think longer (a lab hard task's max) is sent at high, never with no effort at all.
      const effort = asked === "max" || asked === "xhigh" ? "high" : asked;
      if ((EFFORTS as readonly unknown[]).includes(effort)) {
        out.reasoning = { effort };
      }
      continue;
    }
    out[name] = body[name];
  }
  return out;
}

/**
 * A gateway refusal as the answer a provider gives when it can't serve: a status the chat layer reads as busy (429) for the account's limits,
 * and as down (503) for the rest, never a body that names more than the code.
 */
function refusedAnswer(error: unknown): Response {
  const code = error instanceof HomeGatewayRefused ? error.code : "provider_failed";
  const status = code === "limit_reached" || code === "no_sparks" || code === "gateway_busy" ? 429 : 503;
  // Whose account the refusal is about: the person's standing (Sparks, the day's limit, authority) is final, and the rest is Sylo's provider and passes.
  const headers = PERSON_REFUSALS.includes(code) ? { [FAILURE_SOURCE_HEADER]: "person" } : undefined;
  return Response.json({ error: { message: `gateway: ${code}` } }, { status, ...(headers === undefined ? {} : { headers }) });
}

/** The gateway's refusals that are about the person's own standing, which no wait changes. */
const PERSON_REFUSALS: readonly string[] = Object.freeze(["limit_reached", "no_sparks", "authority_refused"]);

/** Reads an answer the gateway gave as JSON, or throws what the layer's caller reads as unreachable. */
export async function answerJson(response: Response): Promise<Readonly<Record<string, unknown>>> {
  if (!response.ok) {
    await response.body?.cancel();
    throw new HomeGatewayRefused("provider_failed", `status_${response.status}`);
  }
  const json: unknown = await response.json();
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new HomeGatewayRefused("provider_failed", "not_json");
  }
  return json as Readonly<Record<string, unknown>>;
}

/** Whether a refusal is the account's limits, which each layer says as its own day's limit. */
export function limited(error: unknown): boolean {
  return error instanceof HomeGatewayRefused && (error.code === "limit_reached" || error.code === "no_sparks");
}

/** One gateway call whose answer is JSON: made, then its body read as an object. */
export async function askJson(gateway: HomeGateway, input: Parameters<HomeGateway["call"]>[0]): Promise<Readonly<Record<string, unknown>>> {
  return answerJson(await gateway.call(input));
}

/** A call's signal, as an optional member. */
export function signalOf(signal: AbortSignal | undefined): { readonly signal?: AbortSignal } {
  return signal === undefined ? {} : { signal };
}
