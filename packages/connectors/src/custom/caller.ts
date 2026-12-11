// How a custom server is reached: one POST or GET through the platform's fetch, with the access token only for the endpoint's own origin
// (connectors spec, rule 124), no redirect followed, and a body read to a cap. A token has no other way out of this file.
import { type ApiFetch, CALL_LIMITS, CallFailure, type ProviderRequest, type ProviderResponse, readCapped } from "../connection.ts";
import type { TokenCaller } from "../mcp.ts";
import { type ParsedUrl, parseUrl } from "./origin.ts";

const decoder = new TextDecoder();

/**
 * A caller for `endpoint`'s origin. With a `token` it sends `Authorization: Bearer` on a request to that origin and refuses (nothing sent) any
 * request to another; without one it sends none. `maxBytes` caps what is read of an answer.
 */
export function endpointCaller(input: {
  readonly fetch: ApiFetch;
  readonly endpoint: string;
  readonly token?: string;
  readonly maxBytes?: number;
}): TokenCaller {
  const origin = parseUrl(input.endpoint).origin;
  return {
    async call(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
      let target: ParsedUrl;
      try {
        target = parseUrl(request.url);
      } catch (error) {
        throw new CallFailure("internal_error", { unsent: true, cause: error });
      }
      if (input.token !== undefined && target.origin !== origin) {
        throw new CallFailure("internal_error", { unsent: true });
      }
      const headers: Record<string, string> = { ...request.headers, ...(input.token === undefined ? {} : { authorization: `Bearer ${input.token}` }) };
      let response: Awaited<ReturnType<ApiFetch>>;
      try {
        response = await input.fetch(request.url, {
          method: request.method,
          headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          redirect: "manual",
          signal,
        });
      } catch (error) {
        signal.throwIfAborted();
        throw new CallFailure("unavailable", { cause: error });
      }
      const seen: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        seen[name.toLowerCase()] = value;
      });
      const body = await readCapped(response.body, input.maxBytes ?? CALL_LIMITS.maxBytes).catch((error: unknown) => {
        signal.throwIfAborted();
        throw new CallFailure("unavailable", { cause: error });
      });
      return { status: response.status, headers: seen, text: decoder.decode(body.bytes), truncated: body.truncated };
    },
  };
}
