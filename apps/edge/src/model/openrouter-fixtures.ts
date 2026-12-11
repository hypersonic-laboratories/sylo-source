// Recorded-style OpenRouter chat completion streams, hand-built from OpenRouter's documented format: keep-alive comments, one JSON chunk per
// `data:` line, a finish chunk, a final usage chunk and `[DONE]`. Tests only.

const HEAD = '"provider":"ExampleHost","model":"deepseek/deepseek-v4.1-flash","object":"chat.completion.chunk","created":1790000000';

export const TEXT_REPLY = `: OPENROUTER PROCESSING

: OPENROUTER PROCESSING

data: {"id":"gen-text-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null,"native_finish_reason":null,"logprobs":null}]}

data: {"id":"gen-text-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"Your dentist"},"finish_reason":null,"native_finish_reason":null,"logprobs":null}]}

data: {"id":"gen-text-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":" moved to Thursday."},"finish_reason":null,"native_finish_reason":null,"logprobs":null}]}

data: {"id":"gen-text-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":"stop","native_finish_reason":"stop","logprobs":null}]}

data: {"id":"gen-text-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":"stop","native_finish_reason":"stop","logprobs":null}],"usage":{"prompt_tokens":1200,"completion_tokens":9,"total_tokens":1209,"cost":0.000367,"is_byok":false,"prompt_tokens_details":{"cached_tokens":1024,"cache_write_tokens":0,"audio_tokens":0},"cost_details":{"upstream_inference_cost":null},"completion_tokens_details":{"reasoning_tokens":0,"image_tokens":0}}}

data: [DONE]

`;

// Thinking first, then two tool calls whose ids, names and arguments arrive in pieces; CRLF line ends, as some proxies send.
export const REASONING_AND_TOOL_CALLS = `: OPENROUTER PROCESSING\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":"The person asked","reasoning_details":[{"type":"reasoning.text","text":"The person asked","format":"unknown","index":0}]},"finish_reason":null}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":" about Thursday.","reasoning_details":[{"type":"reasoning.text","text":" about Thursday.","format":"unknown","index":0}]},"finish_reason":null}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"id":"call_cal_1","type":"function","function":{"name":"sylo","arguments":""}}]},"finish_reason":null}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"function":{"arguments":"{\\"command\\":\\"calendar list"}}]},"finish_reason":null}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":0,"function":{"arguments":" --day thu\\"}"}}]},"finish_reason":null}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":null,"tool_calls":[{"index":1,"id":"call_mail_2","type":"function","function":{"name":"sylo","arguments":"{\\"command\\":\\"mail search dentist\\"}"}}]},"finish_reason":null}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":"tool_calls","native_finish_reason":"tool_calls"}]}\r
\r
data: {"id":"gen-tools-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":"tool_calls","native_finish_reason":"tool_calls"}],"usage":{"prompt_tokens":2400,"completion_tokens":61,"total_tokens":2461,"cost":0.00079,"is_byok":false,"prompt_tokens_details":{"cached_tokens":0,"cache_write_tokens":0,"audio_tokens":0},"cost_details":{"upstream_inference_cost":null},"completion_tokens_details":{"reasoning_tokens":12,"image_tokens":0}}}\r
\r
data: [DONE]\r
\r
`;

// After headers are committed, OpenRouter reports a failure as a chunk with a top-level error and finish reason "error", under HTTP 200.
export const ERROR_AFTER_CONTENT = `data: {"id":"gen-cut-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"Let me check"},"finish_reason":null}]}

data: {"id":"gen-cut-1",${HEAD},"error":{"code":"server_error","message":"Provider disconnected"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}

data: [DONE]

`;

export const ERROR_BEFORE_CONTENT = `: OPENROUTER PROCESSING

data: {"id":"gen-cut-2",${HEAD},"error":{"code":"server_error","message":"Provider disconnected"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}

data: [DONE]

`;

// The model began to think, and the provider failed before one word was written: nothing of it was ever the person's to see.
export const THINKING_THEN_ERROR = `data: {"id":"gen-cut-4",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":"The person asked about eggs","reasoning_details":[{"type":"reasoning.text","text":"The person asked about eggs","format":"unknown","index":0}]},"finish_reason":null}]}

data: {"id":"gen-cut-4",${HEAD},"error":{"code":"server_error","message":"Provider disconnected"},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}

data: [DONE]

`;

// The same, and the body ends: a dropped connection while the model thought.
export const THINKING_THEN_CUT = `data: {"id":"gen-cut-5",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":"The person asked about eggs","reasoning_details":[{"type":"reasoning.text","text":"The person asked about eggs","format":"unknown","index":0}]},"finish_reason":null}]}

`;

// The body ends after some text with no finish chunk: a dropped connection.
export const CUT_OFF = `data: {"id":"gen-cut-3",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"Half a"},"finish_reason":null}]}

`;

export const FIRST_TEXT_CHUNK = `data: {"id":"gen-slow-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"Working on"},"finish_reason":null}]}

`;

export const RATE_LIMITED = JSON.stringify({
  error: { code: 429, message: "Rate limit exceeded: too many requests", metadata: { provider_name: "ExampleHost" } },
});

export const OUT_OF_CREDIT = JSON.stringify({ error: { code: 402, message: "Insufficient credits", metadata: {} } });

export const BAD_GATEWAY = JSON.stringify({ error: { code: 502, message: "Provider returned error", metadata: { provider_name: "ExampleHost" } } });

// A provider's refusal of a replayed transcript arrives wrapped: OpenRouter's own message, the upstream's in `metadata.raw`.
export const REPLAY_REJECTED = JSON.stringify({
  error: {
    code: 400,
    message: "Provider returned error",
    metadata: {
      provider_name: "ExampleHost",
      raw: JSON.stringify({
        error: { message: "The `reasoning_content` in the thinking mode must be passed back to the API.", type: "invalid_request_error" },
      }),
    },
  },
});

// A gateway that tells the upstream provider dropped the reply by a finish reason alone, with no error object.
export const FINISH_REASON_ERROR_AFTER_THINKING = `data: {"id":"gen-cut-9",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":"Thinking it over"},"finish_reason":null}]}

data: {"id":"gen-cut-9",${HEAD},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}

data: [DONE]

`;

// A reply that stops to call a tool and carries no call: the provider lost the call on the way (8 tokens billed, nothing delivered but the thinking).
export const TOOL_CALLS_WITHOUT_CALL = `data: {"id":"gen-cut-11",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"","reasoning":"Checking the card"},"finish_reason":null}]}

data: {"id":"gen-cut-11",${HEAD},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"tool_calls","native_finish_reason":"tool_calls"}],"usage":{"prompt_tokens":1200,"completion_tokens":8,"total_tokens":1208,"cost":0.0003,"completion_tokens_details":{"reasoning_tokens":4}}}

data: [DONE]

`;

// A reply that stops with nothing in it: the model's own silence.
export const EMPTY_STOP = `data: {"id":"gen-quiet-1",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}

data: {"id":"gen-quiet-1",${HEAD},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"stop","native_finish_reason":"stop"}],"usage":{"prompt_tokens":1200,"completion_tokens":1,"total_tokens":1201,"cost":0.0003}}

data: [DONE]

`;

export const FINISH_REASON_ERROR_AFTER_CONTENT = `data: {"id":"gen-cut-10",${HEAD},"choices":[{"index":0,"delta":{"role":"assistant","content":"Let me check"},"finish_reason":null}]}

data: {"id":"gen-cut-10",${HEAD},"choices":[{"index":0,"delta":{"content":""},"finish_reason":"error"}]}

data: [DONE]

`;
