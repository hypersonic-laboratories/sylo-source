import type { ModelProblemKind, SpendLimitKind } from "@sylo/protocol/client/model";

/** Why a model call failed. Content-free, so it can be logged and counted. */
export type ModelErrorCode =
  | "aborted"
  | "connect_timeout"
  | "first_token_timeout"
  | "idle_timeout"
  | "slow_stream"
  | "total_timeout"
  | "network"
  | "http"
  | "stream_error"
  | "bad_stream"
  | "finish_reason"
  | "request"
  | "day_limit";

/** A failed model call. `message` may quote the provider's error text, so it goes on the reply's `errorMessage`, never into a log. */
export class ModelCallError extends Error {
  readonly code: ModelErrorCode;
  /** Safe to send again: nothing was streamed and the failure may be transient (rate limit, server error, network, timeout). */
  readonly retryable: boolean;
  readonly status: number | undefined;
  readonly retryAfterMs: number | undefined;
  /** The provider refused the replayed reasoning; worth one retry without it. */
  readonly replayRejected: boolean;
  /** For a call made with the person's own key: why their provider did not answer, so the call can fall back to Sylo's model (rule 903). */
  readonly problem: ModelProblemKind | undefined;
  /** For a call made with the person's own key: the model refused to run without thinking (400); worth one retry at low effort. */
  readonly needsThinking: boolean;
  /** No endpoint could take the request's response schema (OpenRouter: HTTP 404 "no endpoints found that can handle the requested parameters", or a 400 naming it); worth one retry without it. */
  readonly schemaRefused: boolean;
  /** The gateway ended the reply with finish reason `error`: the upstream provider dropped it mid-stream. Asked again once, only where the loop mode has no gates (lab). */
  readonly upstreamDropped: boolean;
  /** For a `day_limit`: which of the account's limits refused the call, the week's Sparks or the day's ceiling, so the run that ends on it says the right one. */
  readonly limit: SpendLimitKind | undefined;

  constructor(
    code: ModelErrorCode,
    message: string,
    details: {
      retryable?: boolean;
      status?: number;
      retryAfterMs?: number;
      replayRejected?: boolean;
      problem?: ModelProblemKind;
      needsThinking?: boolean;
      schemaRefused?: boolean;
      upstreamDropped?: boolean;
      limit?: SpendLimitKind;
      cause?: unknown;
    } = {},
  ) {
    super(message, { cause: details.cause });
    this.name = "ModelCallError";
    this.code = code;
    this.retryable = details.retryable === true;
    this.status = details.status;
    this.retryAfterMs = details.retryAfterMs;
    this.replayRejected = details.replayRejected === true;
    this.problem = details.problem;
    this.needsThinking = details.needsThinking === true;
    this.schemaRefused = details.schemaRefused === true;
    this.upstreamDropped = details.upstreamDropped === true;
    this.limit = details.limit;
  }
}

// DeepSeek's refusal when a tool-loop follow-up lacks the reasoning it sent, e.g. "The `reasoning_content` in the thinking mode must be passed
// back to the API." Matched loosely, as the wording differs between its chat and responses APIs and OpenRouter's relaying.
const REPLAY_REJECTED = /reasoning[_ -]?(?:text|content|item|details?)s?\b.{0,60}\bpass(?:ed)?\b.{0,20}\bback\b/i;

export function isReplayRejection(message: string): boolean {
  return REPLAY_REJECTED.test(message);
}

/** HTTP statuses that can pass by themselves: timeout, rate limit, server errors. Never 402 (out of credit) or other 4xx. Whose account refused decides the rest (`isPassing`). */
export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Whose account an answer is about, which decides whether it can pass by itself:
 * - `sylo`: Sylo's own provider account. Briefly unavailable or out of credit (it tops itself up) is passing.
 * - `own`: the person's own provider key. A busy or down provider passes; no credit left does not.
 * - `person`: the person's own standing with Sylo (Sparks, the day's limit, an authority that said no). Final whatever the status says, and told at once.
 */
export type FailureSource = "sylo" | "own" | "person";

/** The header a refusal about the person's account carries when a layer stands in for the provider (the home gateway), since its status is a provider's. */
export const FAILURE_SOURCE_HEADER = "x-sylo-failure-source";

/** Whether an answer can be tried again, read from whose account it is about and what kind of trouble it is, not from the status alone. */
export function isPassing(source: FailureSource, status: number, kind: ModelProblemKind | undefined): boolean {
  switch (source) {
    case "person":
      return false;
    case "own":
      return isRetryableStatus(status) && kind !== "no_money";
    case "sylo":
      return isRetryableStatus(status) || status === 402;
  }
}
