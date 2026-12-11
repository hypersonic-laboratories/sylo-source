// Checking a key a person gives (client protocol, rules 904 and 905): the provider's own list of models, which also proves the key is live, and, on
// saving, one call of one token on the model chosen, which proves the account can pay and the model runs here, through the same path every call takes.
// Nothing a provider answers is kept: only what it means (a code), never its text, which can quote the key.
import type { ModelChoice, ModelCode, ModelProvider, ModelSource } from "@sylo/protocol/client/model";
import { ModelConfig } from "./config.ts";
import { classifyAnswer, codeOf, credentialHeaders, outputLimits, PROVIDERS, PUBLIC_CATALOGUE_URL, parseModels, parsePublicModels } from "./providers.ts";
import { assertPrivateRequest, type ChatRequestBody, DEFAULT_MAX_TOKENS, type FetchFn, PRIVACY_ROUTING, postChatRequest } from "./request.ts";

const CHECK_MS = 15_000;
/** The most a list is read: past this many bytes the read is cut off and the list is not taken (a provider's list is far smaller). */
const MAX_LIST_BYTES = 2_000_000;
/** The most of an error's body that is read; it is only classified. */
const MAX_ERROR_BYTES = 4_000;
/** OpenRouter's key answer is a few lines. */
const MAX_KEY_BYTES = 64_000;
// A model that refuses to run without thinking says so with a 400.
const NEEDS_THINKING = /reasoning[^.]*(mandatory|required|cannot be disabled|can't be disabled|not optional)/i;

export type KeyCheck =
  | {
      readonly ok: true;
      readonly models: readonly ModelChoice[];
      readonly source: ModelSource;
      readonly because?: ModelCode;
      /** The most each listed model writes in a reply, where the provider's own list said (rule 907). */
      readonly limits?: ReadonlyMap<string, number>;
    }
  | { readonly ok: false; readonly code: ModelCode };

// A list that failed in one of these ways says nothing of the key, so the public list stands in for it; a refused key, no money or a missing model never does.
const PUBLIC_WHEN: readonly ModelCode[] = ["provider_down", "overloaded", "rate_limited"] as const;

/**
 * The text of a response read as it streams in, never more than `limit` bytes of it held. Past the limit the read is cancelled: with `cut` what came before is
 * returned (an error's body, only classified), else the read fails (a list cut short is no list).
 */
export async function readCapped(response: Response, limit: number, cut = false): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return "";
  }
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return text + decoder.decode();
    }
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel().catch(() => undefined);
      if (cut) {
        return text;
      }
      throw new Error("The list is longer than a list is read");
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** A provider's answer to a request that was not a success, as the code a device is told. */
async function refusal(response: Response): Promise<ModelCode> {
  const body = await readCapped(response, MAX_ERROR_BYTES, true).catch(() => "");
  const kind = classifyAnswer(response.status, body);
  return kind === undefined ? "refused" : codeOf(kind);
}

async function get(send: FetchFn, url: string, provider: ModelProvider, apiKey: string | undefined): Promise<Response> {
  const headers = new Headers([...(apiKey === undefined ? [] : credentialHeaders(provider, apiKey)), ["accept", "application/json"]]);
  return send(url, { method: "GET", headers, signal: AbortSignal.timeout(CHECK_MS), redirect: "manual" });
}

/** OpenRouter's public list for `provider`, no key sent: the models, or nothing when it cannot be had. */
export async function publicList(send: FetchFn, provider: ModelProvider): Promise<readonly ModelChoice[]> {
  try {
    const response = await get(send, PUBLIC_CATALOGUE_URL, provider, undefined);
    return response.ok ? parsePublicModels(provider, JSON.parse(await readCapped(response, MAX_LIST_BYTES)) as unknown) : [];
  } catch {
    return [];
  }
}

async function orPublic(send: FetchFn, provider: ModelProvider, code: ModelCode): Promise<KeyCheck> {
  if (PUBLIC_WHEN.includes(code)) {
    const models = await publicList(send, provider);
    if (models.length > 0) {
      return { ok: true, models, source: "public", because: code };
    }
  }
  return { ok: false, code };
}

/**
 * Lists what `apiKey` can run at `provider` from the provider's own list, called with the key: a key the provider refuses, or an OpenRouter key with no credit
 * left, is not accepted. When the provider cannot say (unreachable, overloaded, rate limited) the public list stands in, marked `public`. Keeps nothing.
 */
export async function listModels(send: FetchFn, provider: ModelProvider, apiKey: string): Promise<KeyCheck> {
  const spec = PROVIDERS[provider];
  try {
    if (spec.keyPath !== undefined) {
      const key = await get(send, `${spec.baseUrl}${spec.keyPath}`, provider, apiKey);
      if (!key.ok) {
        return orPublic(send, provider, await refusal(key));
      }
      const left = await readCapped(key, MAX_KEY_BYTES).then(
        (text) => creditLeft(JSON.parse(text)),
        () => undefined,
      );
      if (left !== undefined && left <= 0) {
        return { ok: false, code: "no_money" };
      }
    }
    const list = await get(send, `${spec.baseUrl}${spec.modelsPath}`, provider, apiKey);
    if (!list.ok) {
      return orPublic(send, provider, await refusal(list));
    }
    const body = JSON.parse(await readCapped(list, MAX_LIST_BYTES)) as unknown;
    const models = parseModels(provider, body);
    return models.length === 0 ? { ok: false, code: "bad_model" } : { ok: true, models, source: "live", limits: outputLimits(provider, body) };
  } catch {
    return orPublic(send, provider, "provider_down");
  }
}

// OpenRouter's key endpoint: `data.limit_remaining` is the dollars left under the key's own cap, or null when it has none.
function creditLeft(body: unknown): number | undefined {
  const data = typeof body === "object" && body !== null && "data" in body ? body.data : undefined;
  const left = typeof data === "object" && data !== null && "limit_remaining" in data ? data.limit_remaining : undefined;
  return typeof left === "number" && Number.isFinite(left) ? left : undefined;
}

/**
 * One call on `model` that asks for no more than a turn does, through the path every call takes (the fixed address, the privacy routing, the provider's shape,
 * the same cap on the reply that `limit` and the provider set): the key is live, the account can pay, and the model runs at the size a turn asks for. The
 * reply is not read; the call is cut off once the provider has taken it.
 */
export async function tryModel(
  send: FetchFn,
  provider: ModelProvider,
  apiKey: string,
  model: string,
  limit?: number,
): Promise<"ok" | { readonly ok: false; readonly code: ModelCode }> {
  try {
    const config = new ModelConfig({
      model,
      baseUrl: PROVIDERS[provider].baseUrl,
      apiKey,
      own: { provider, fallback: undefined, reply: false, maxOutput: limit },
    });
    const attempt = async (effort: "none" | "low"): Promise<Response> => {
      // A turn's own cap on the reply, so a model that cannot write that much is told at connect (`bad_model`), not at the first turn. A model that thinks first
      // is asked at low effort, and the cap leaves room for it.
      const body: ChatRequestBody = {
        model,
        messages: [{ role: "user", content: "Reply with the word OK." }],
        stream: true,
        stream_options: { include_usage: true },
        provider: PRIVACY_ROUTING,
        reasoning: { effort },
        max_tokens: DEFAULT_MAX_TOKENS,
      };
      assertPrivateRequest(body);
      return postChatRequest(send, config, body, AbortSignal.timeout(CHECK_MS));
    };
    let response = await attempt("none");
    if (response.status === 400) {
      const said = await readCapped(response, MAX_ERROR_BYTES, true).catch(() => "");
      if (NEEDS_THINKING.test(said)) {
        response = await attempt("low");
      } else {
        // At connect a model that cannot take a one-line request is not one that runs here, whatever shape the refusal has.
        return { ok: false, code: codeOf(classifyAnswer(400, said) ?? "bad_model") };
      }
    }
    if (!response.ok) {
      return { ok: false, code: await refusal(response) };
    }
    await response.body?.cancel().catch(() => undefined);
    return "ok";
  } catch {
    return { ok: false, code: "provider_down" };
  }
}
