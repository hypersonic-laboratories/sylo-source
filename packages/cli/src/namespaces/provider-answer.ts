// Reading a provider's answers for the mail and calendar clients: every answer is outside content, read by a schema into the person's data, and
// every failure is our own words naming the provider, never its text. A write that may have reached the provider is never sent again; a read
// the provider was too busy for is asked once more.
import type * as z from "zod";
import { CommandError } from "../command.ts";
import { CallNotSent, type ConnectedAccount, type ProviderRequest, type ProviderResponse } from "../context.ts";
import type { ModelError } from "../output.ts";

export const JSON_TYPE = { "content-type": "application/json" } as const;

/**
 * Sends `request` and reads a success by `schema`; a 400 or 404 fails with `missing` (the caller's own words for it: no such id, a search the
 * provider refused, a write it refused as written), and any other failure with `provider`'s plain words. A GET is asked again once (`readAgain`).
 */
export async function requestJson<T>(
  account: ConnectedAccount,
  provider: string,
  request: ProviderRequest,
  schema: z.ZodType<T>,
  signal: AbortSignal,
  missing: ModelError,
): Promise<T> {
  const answer = await readAgain(account, request, signal);
  refuseFailure(answer, provider, missing);
  return parseAnswer(answer, provider, schema);
}

/** How long a read waits before its one second try, and the longest wait a provider may ask for that is still worth it inside a reply. */
export const RETRY_WAIT_MS = 400;
const RETRY_WAIT_MOST_MS = 2000;

/**
 * Calls the provider and, for a GET it answered 429 or with a server error, once more after a short wait: a read changes nothing, so asking twice is
 * safe. Never a write (rule 40: one that may have reached the provider is not sent again), and not when the provider asks for a longer wait than a
 * reply can hold. The second answer stands, whatever it is.
 */
export async function readAgain(account: ConnectedAccount, request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
  const first = await account.call(request, signal);
  const wait = request.method === "GET" && (first.status === 429 || first.status >= 500) ? retryWait(first) : undefined;
  if (wait === undefined) {
    return first;
  }
  await pause(wait, signal);
  return signal.aborted ? first : account.call(request, signal);
}

/** The wait before the second try: the provider's `retry-after` in seconds when it gives one, undefined when that is longer than a reply can hold. */
function retryWait(answer: ProviderResponse): number | undefined {
  const asked = Number(answer.headers["retry-after"]);
  if (!Number.isFinite(asked) || asked <= 0) {
    return RETRY_WAIT_MS;
  }
  return asked * 1000 <= RETRY_WAIT_MOST_MS ? asked * 1000 : undefined;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** Whether a 403 is the provider limiting requests, by the reason Google's APIs name: read only to choose between two of our own sentences, never shown. */
function limitedBy403(answer: ProviderResponse): boolean {
  return /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded|RESOURCE_EXHAUSTED/i.test(answer.text);
}

/**
 * Whether a 403 is the account's grant lacking the scope the request needs, by the reason code Google's APIs put in the error's fields for it (its details'
 * `ACCESS_TOKEN_SCOPE_INSUFFICIENT`, its errors' `insufficientPermissions`): read only to choose between two of our own sentences, never shown. Graph's
 * `ErrorAccessDenied` answers any refusal, so it is a generic 403, as is a message's wording.
 */
export function scopeLackedBy403(answer: ProviderResponse): boolean {
  if (answer.status !== 403) {
    return false;
  }
  let body: unknown;
  try {
    body = JSON.parse(answer.text);
  } catch {
    return false;
  }
  const error = fieldOf(body, "error");
  const reasons = [...listOf(fieldOf(error, "details")), ...listOf(fieldOf(error, "errors"))].map((each) => fieldOf(each, "reason"));
  return reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || reasons.includes("insufficientPermissions");
}

function fieldOf(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>)[name] : undefined;
}

function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The refusal for a request the account's grant at `provider` doesn't cover: connecting it again, with more allowed, is what gives it. */
export function scopeLacked(provider: string): ModelError {
  return {
    code: "not_allowed",
    message: `${provider} says the account's connection doesn't cover this (403).`,
    hint: "Tell the person the account was connected with less than this needs: connecting it again in Settings, Connectors, from their phone or computer, with more allowed, gives it.",
  };
}

const LIMITED_HINT = "Don't narrate it: carry on with what you have, and say once at the end what couldn't be reached.";

/** Fails with our own words for an answer that isn't a success, `missing` for a 400 or 404: never the provider's text, which is outside content. */
export function refuseFailure(answer: ProviderResponse, provider: string, missing: ModelError): void {
  const { status } = answer;
  if (status >= 200 && status < 300) {
    return;
  }
  if (status === 400 || status === 404 || status === 410) {
    throw new CommandError(missing);
  }
  if (status === 401) {
    throw new CommandError({ code: "not_connected", message: `${provider} refused the account's access; the person can connect it again in the app.` });
  }
  if (status === 403 && limitedBy403(answer)) {
    throw new CommandError({ code: "limit_reached", message: `${provider} is limiting requests (quota).`, hint: LIMITED_HINT });
  }
  if (scopeLackedBy403(answer)) {
    throw new CommandError(scopeLacked(provider));
  }
  if (status === 403) {
    throw new CommandError({ code: "not_allowed", message: `${provider} doesn't allow this with the account's access (403).` });
  }
  if (status === 429) {
    throw new CommandError({ code: "limit_reached", message: `${provider} is limiting requests (429).`, hint: LIMITED_HINT });
  }
  throw new CommandError({ code: "unavailable", message: `${provider} answered with status ${status}.` });
}

export function parseAnswer<T>(answer: ProviderResponse, provider: string, schema: z.ZodType<T>): T {
  if (answer.truncated) {
    throw new CommandError({ code: "limit_reached", message: `${provider}'s answer is larger than your Sylo reads.` });
  }
  const parsed = schema.safeParse(parseJson(answer.text));
  if (!parsed.success) {
    throw new CommandError({ code: "unavailable", message: `${provider}'s answer couldn't be read.` });
  }
  return parsed.data;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Sends a write that takes no idempotency key, once (commands spec, rule 40): whatever may have reached the provider (no answer, an answer cut off,
 * a server error) fails with `cut`, `interrupted`, and is never sent again. A refusal that never reached it fails as it says.
 */
export async function writeOnce(account: ConnectedAccount, request: ProviderRequest, signal: AbortSignal, cut: ModelError): Promise<ProviderResponse> {
  let answer: ProviderResponse;
  try {
    answer = await account.call(request, signal);
  } catch (error) {
    // A lapsed account, a refused request or access that couldn't be renewed never reached the provider; anything else may have.
    if (signal.aborted || !(error instanceof CommandError) || error instanceof CallNotSent || error.error.code === "not_connected") {
      throw error;
    }
    throw new CommandError(cut, { cause: error });
  }
  if (answer.status >= 500) {
    throw new CommandError(cut);
  }
  return answer;
}
