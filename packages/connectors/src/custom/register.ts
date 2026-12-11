// Getting a client for one person at one authorization server (connectors spec, rule 122): the environment's client-metadata document when
// the server takes one, else dynamic registration (RFC 7591) of a public client, else nothing. Answers are untrusted and read member by member.
import { CallFailure } from "../connection.ts";
import { endpointCaller } from "./caller.ts";
import type { CustomDeps, OauthDiscovery } from "./discovery.ts";
import { customOrigin } from "./origin.ts";

export const REGISTRATION_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 65_536;
const CLIENT_NAME = "Sylo";

export type ClientChoice =
  | { readonly kind: "metadata"; readonly clientId: string }
  | { readonly kind: "dynamic"; readonly registration: string }
  | { readonly kind: "none" };

/** Which way a client is had (rule 122): the metadata document's own URL as the client id when the server takes one, else its registration endpoint, else neither. */
export function chooseClient(oauth: Pick<OauthDiscovery, "clientIdMetadata" | "registration">, clientDocument: string): ClientChoice {
  if (oauth.clientIdMetadata && clientDocument.startsWith("https://")) {
    return { kind: "metadata", clientId: clientDocument };
  }
  return oauth.registration === undefined ? { kind: "none" } : { kind: "dynamic", registration: oauth.registration };
}

export type Registered =
  | {
      readonly ok: true;
      readonly clientId: string;
      /** For deleting the registration when the connector is removed; its token is a secret of the person's record. */
      readonly clientUri?: string;
      readonly accessToken?: string;
    }
  | { readonly ok: false; readonly code: "registration_unavailable" | "unavailable" };

/** RFC 7591 for a public client: `token_endpoint_auth_method` `none`, the code and refresh grants, the callback as its one redirect URI, the name `Sylo`, nothing of the person. */
export async function registerClient(registration: string, callback: string, deps: CustomDeps, signal: AbortSignal): Promise<Registered> {
  const checked = customOrigin(registration, deps.own);
  if (!checked.ok) {
    return { ok: false, code: "registration_unavailable" };
  }
  const caller = endpointCaller({ fetch: deps.fetch, endpoint: checked.url.href, maxBytes: MAX_ANSWER_BYTES });
  let answer: Awaited<ReturnType<typeof caller.call>>;
  try {
    answer = await caller.call(
      {
        method: "POST",
        url: checked.url.href,
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          client_name: CLIENT_NAME,
          redirect_uris: [callback],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        }),
      },
      AbortSignal.any([signal, AbortSignal.timeout(REGISTRATION_TIMEOUT_MS)]),
    );
  } catch (error) {
    signal.throwIfAborted();
    return { ok: false, code: error instanceof CallFailure ? "unavailable" : "registration_unavailable" };
  }
  return registeredFrom(answer, deps.own);
}

type Answer = Awaited<ReturnType<ReturnType<typeof endpointCaller>["call"]>>;

function registeredFrom(answer: Answer, own: readonly string[]): Registered {
  if (answer.status >= 500 || answer.status === 0) {
    return { ok: false, code: "unavailable" };
  }
  const made = answer.truncated ? undefined : parseObject(answer.text);
  const clientId = made?.client_id;
  // A server that answers a secret or another auth method gave a client we can't hold as public.
  const method = made?.token_endpoint_auth_method;
  const refused =
    made === undefined ||
    (answer.status !== 200 && answer.status !== 201) ||
    typeof made.client_secret === "string" ||
    (method !== undefined && method !== "none");
  if (refused || typeof clientId !== "string" || !/^[\x21-\x7e]{1,2048}$/.test(clientId)) {
    return { ok: false, code: "registration_unavailable" };
  }
  const uri = typeof made.registration_client_uri === "string" ? customOrigin(made.registration_client_uri, own) : undefined;
  const token = made.registration_access_token;
  return {
    ok: true,
    clientId,
    ...(uri?.ok === true ? { clientUri: uri.url.href } : {}),
    ...(typeof token === "string" && /^[\x21-\x7e]{1,8192}$/.test(token) ? { accessToken: token } : {}),
  };
}

function parseObject(body: string): Readonly<Record<string, unknown>> | undefined {
  try {
    const value: unknown = JSON.parse(body);
    if (Array.isArray(value) || typeof value !== "object" || value === null) {
      return undefined;
    }
    return value as Readonly<Record<string, unknown>>;
  } catch {
    return undefined;
  }
}
