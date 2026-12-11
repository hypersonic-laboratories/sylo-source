// What each provider answers with, shaped as its documentation and our own probes show. Wrong-key rows were recorded live on 2026-10-26 with a made-up key;
// the rest are written to the contract each provider documents, since no real keys were available. Every value is made up, none is a real key or request id.

export interface Answer {
  readonly status: number;
  readonly body: string;
}

/** OpenAI: `{"error": {"message", "type", "param", "code"}}`. */
export const OPENAI = {
  wrongKey: {
    status: 401,
    body: JSON.stringify({
      error: {
        message: "Incorrect API key provided: sk-inval************0000. You can find your API key at https://platform.openai.com/account/api-keys.",
        type: "invalid_request_error",
        param: null,
        code: "invalid_api_key",
      },
    }),
  },
  outOfCredit: {
    status: 429,
    body: JSON.stringify({
      error: {
        message: "You exceeded your current quota, please check your plan and billing details.",
        type: "insufficient_quota",
        param: null,
        code: "insufficient_quota",
      },
    }),
  },
  rateLimited: {
    status: 429,
    body: JSON.stringify({
      error: {
        message: "Rate limit reached for gpt-x in organization org-EXAMPLE on requests per min (RPM): Limit 3, Used 3, Requested 1. Please try again in 20s.",
        type: "requests",
        param: null,
        code: "rate_limit_exceeded",
      },
    }),
  },
  overloaded: {
    status: 503,
    body: JSON.stringify({ error: { message: "The engine is currently overloaded, please try again later", type: "server_error", param: null, code: null } }),
  },
  down: {
    status: 500,
    body: JSON.stringify({ error: { message: "The server had an error while processing your request.", type: "server_error", param: null, code: null } }),
  },
  noModel: {
    status: 404,
    body: JSON.stringify({
      error: {
        message: "The model `gpt-nope` does not exist or you do not have access to it.",
        type: "invalid_request_error",
        param: null,
        code: "model_not_found",
      },
    }),
  },
} as const;

/** Anthropic: `{"type": "error", "error": {"type", "message"}, "request_id"}`; 529 for overload, a 400 for an empty balance. */
export const ANTHROPIC = {
  wrongKey: {
    status: 401,
    body: JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" }, request_id: "req_EXAMPLE" }),
  },
  outOfCredit: {
    status: 400,
    body: JSON.stringify({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.",
      },
      request_id: "req_EXAMPLE",
    }),
  },
  billing: {
    status: 402,
    body: JSON.stringify({ type: "error", error: { type: "billing_error", message: "Payment is required to use this API." }, request_id: "req_EXAMPLE" }),
  },
  rateLimited: {
    status: 429,
    body: JSON.stringify({
      type: "error",
      error: { type: "rate_limit_error", message: "Number of request tokens has exceeded your per-minute rate limit" },
      request_id: "req_EXAMPLE",
    }),
  },
  overloaded: { status: 529, body: JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" }, request_id: "req_EXAMPLE" }) },
  down: { status: 500, body: JSON.stringify({ type: "error", error: { type: "api_error", message: "Internal server error" }, request_id: "req_EXAMPLE" }) },
  noModel: {
    status: 404,
    body: JSON.stringify({ type: "error", error: { type: "not_found_error", message: "model: claude-nope" }, request_id: "req_EXAMPLE" }),
  },
} as const;

/** Google's OpenAI-compatible endpoint answers `{"error": {"code", "message", "status"}}`; the native one adds `details`. */
export const GOOGLE = {
  wrongKey: { status: 400, body: JSON.stringify({ error: { code: 400, message: "Please pass a valid API key", status: "INVALID_ARGUMENT" } }) },
  wrongKeyNative: {
    status: 400,
    body: JSON.stringify({
      error: {
        code: 400,
        message: "API key not valid. Please pass a valid API key.",
        status: "INVALID_ARGUMENT",
        details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID", domain: "googleapis.com" }],
      },
    }),
  },
  outOfCredit: {
    status: 429,
    body: JSON.stringify({
      error: { code: 429, message: "You exceeded your current quota, please check your plan and billing details.", status: "RESOURCE_EXHAUSTED" },
    }),
  },
  rateLimited: {
    status: 429,
    body: JSON.stringify({
      error: {
        code: 429,
        message: "Resource has been exhausted (e.g. check quota).",
        status: "RESOURCE_EXHAUSTED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            violations: [
              { quotaMetric: "generativelanguage.googleapis.com/generate_content_requests", quotaId: "GenerateRequestsPerMinutePerProjectPerModel" },
            ],
          },
        ],
      },
    }),
  },
  overloaded: {
    status: 503,
    body: JSON.stringify({ error: { code: 503, message: "The model is overloaded. Please try again later.", status: "UNAVAILABLE" } }),
  },
  down: { status: 500, body: JSON.stringify({ error: { code: 500, message: "An internal error has occurred.", status: "INTERNAL" } }) },
  noModel: {
    status: 404,
    body: JSON.stringify({
      error: { code: 404, message: "models/gemini-nope is not found for API version v1beta, or is not supported for generateContent.", status: "NOT_FOUND" },
    }),
  },
} as const;

/** xAI answers a wrong key with a 400 and `{"code", "error"}`, and an empty account with a 403. */
export const XAI = {
  wrongKey: {
    status: 400,
    body: JSON.stringify({
      code: "invalid-argument",
      error: "Incorrect API key provided: xai-i*****0000. You can obtain an API key from https://console.x.ai.",
    }),
  },
  outOfCredit: {
    status: 403,
    body: JSON.stringify({
      code: "The caller does not have permission to execute the specified operation",
      error: "Your newly created teams doesn't have any credits or licenses yet. You can purchase credits on https://console.x.ai.",
    }),
  },
  rateLimited: { status: 429, body: JSON.stringify({ code: "Too many requests", error: "Rate limit exceeded. Please try again later." }) },
  overloaded: { status: 503, body: JSON.stringify({ code: "Service unavailable", error: "The service is temporarily overloaded. Please retry." }) },
  down: { status: 500, body: JSON.stringify({ code: "Internal error", error: "Internal server error." }) },
  noModel: {
    status: 404,
    body: JSON.stringify({ code: "Some requested entity was not found", error: "The model grok-nope does not exist or your team does not have access to it." }),
  },
} as const;

/** OpenRouter: `{"error": {"code", "message", "metadata"}}`. */
export const OPENROUTER = {
  wrongKey: { status: 401, body: JSON.stringify({ error: { message: "No auth credentials found", code: 401 } }) },
  outOfCredit: { status: 402, body: JSON.stringify({ error: { code: 402, message: "Insufficient credits. Add more using https://openrouter.ai/credits" } }) },
  rateLimited: { status: 429, body: JSON.stringify({ error: { code: 429, message: "Rate limit exceeded: free-models-per-min." } }) },
  overloaded: { status: 503, body: JSON.stringify({ error: { code: 503, message: "No available providers. The model is overloaded, try again." } }) },
  down: { status: 502, body: JSON.stringify({ error: { code: 502, message: "Provider returned error", metadata: { provider_name: "ExampleHost" } } }) },
  noModel: { status: 400, body: JSON.stringify({ error: { code: 400, message: "vendor/nope is not a valid model ID" } }) },
} as const;

/** The kinds each row above must be read as, in the order of the keys of a provider's fixtures. */
export const EXPECTED = {
  wrongKey: "refused",
  outOfCredit: "no_money",
  rateLimited: "rate_limited",
  overloaded: "overloaded",
  down: "down",
  noModel: "bad_model",
} as const;
