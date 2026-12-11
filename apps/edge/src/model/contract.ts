// A structural copy of the stream contract of pi (`@earendil-works/pi-agent-core` 1.0.4 and `@earendil-works/pi-ai` 1.0.4): `StreamFn`, the
// transcript messages it reads and the events it emits. Field names and optionality match pi's exactly, so values pass both ways.

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export type ThinkingLevel = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export type ToolChoice = "auto" | "none";
export type StopReason = "pending" | "stop" | "length" | "toolUse" | "error" | "aborted" | "deferred";

export interface TextContent {
  type: "text";
  text: string;
  textSignature?: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  /** OpenAI-compatible replay data, as pi's own adapter stores it: `reasoning_details` as JSON, or the name of the plaintext field. */
  thinkingSignature?: string;
  redacted?: boolean;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ToolCall {
  type: "toolCall";
  id: string;
  name: string;
  arguments: JsonObject;
  thoughtSignature?: string;
  namespace?: string;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  /** A subset of `output`. */
  reasoning?: number;
  totalTokens: number;
  cost: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number };
}

/** A tool declaration. `parameters` is a JSON Schema (pi builds it with TypeBox). */
export interface Tool {
  name: string;
  description: string;
  parameters: unknown;
}

export interface SystemMessage {
  role: "system";
  content: string | TextContent[];
  sections?: Record<string, string | null>;
  toolsAdded?: Tool[];
  toolsRemoved?: { name: string }[];
  timestamp: number;
}

export interface UserMessage {
  role: "user";
  content: string | (TextContent | ImageContent)[];
  timestamp: number;
}

export interface AssistantMessage {
  role: "assistant";
  content: (TextContent | ThinkingContent | ToolCall)[];
  api: string;
  provider: string;
  model: string;
  responseModel?: string;
  responseId?: string;
  usage: Usage;
  stopReason: StopReason;
  errorMessage?: string;
  rawStopReason?: string;
  timestamp: number;
}

export interface ToolResultMessage {
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: (TextContent | ImageContent)[];
  isError: boolean;
  timestamp: number;
}

export type Message = SystemMessage | UserMessage | AssistantMessage | ToolResultMessage;

/** pi's `TranscriptContext`: the system prompt and tool declarations ride in the transcript's system messages. */
export interface Transcript {
  readonly messages: readonly Message[];
}

/** The part of pi's `SimpleStreamOptions` this module honours. pi passes more (session id, headers, metadata, a key); all of it is ignored. */
export interface ModelStreamOptions {
  readonly signal?: AbortSignal;
  readonly maxTokens?: number;
  readonly temperature?: number;
  /** Unset means thinking is off, as in pi. */
  readonly reasoning?: ThinkingLevel;
  readonly toolChoice?: ToolChoice;
  /**
   * Provider slugs to skip from the first attempt, as OpenRouter names them: the endpoint that already failed or typed commands instead of calling a tool.
   * A background call and a turn that carries tools honour them (alongside the endpoints measured to drop tool calls); a turn without tools is routed as before.
   */
  readonly avoid?: readonly string[];
  /** A background call's JSON answer is held to this schema by the provider (`response_format`); a turn's request never carries one. */
  readonly schema?: { readonly name: string; readonly schema: Readonly<Record<string, unknown>> };
  /**
   * A background call holds its events back until it is settled, so a failed attempt can be retried unseen. This is told the attempt's text so
   * far as it grows, outside those events; a retried attempt starts its text over, and the caller treats what it heard as a hint, never as the reply.
   */
  readonly onText?: (text: string) => void;
  /**
   * When the caller stops waiting, in ms since the epoch (a judge's budget is its caller's, not the model's own). The model layer fits its attempts inside
   * it: no attempt waits longer than the share of what is left that lets a second one run, a retry follows a stalled endpoint at once, and none begins
   * with less than `MIN_ATTEMPT_MS` left. The caller still aborts `signal` at the deadline; this is what lets the call answer before that.
   */
  readonly deadline?: number;
  /** pi's own extension point; the loop declares a call's place in its cache series here (`callSeries` in `@sylo/loop/agent-run`). */
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type AssistantMessageEvent =
  | { type: "start"; partial: AssistantMessage }
  | { type: "text_start"; contentIndex: number; partial: AssistantMessage }
  | { type: "text_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: "text_end"; contentIndex: number; content: string; partial: AssistantMessage }
  | { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
  | { type: "thinking_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: "thinking_end"; contentIndex: number; content: string; partial: AssistantMessage }
  | { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
  | { type: "toolcall_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
  | { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall; partial: AssistantMessage }
  | { type: "done"; reason: Extract<StopReason, "stop" | "length" | "toolUse" | "deferred">; message: AssistantMessage }
  | { type: "error"; reason: Extract<StopReason, "aborted" | "error">; error: AssistantMessage };

/**
 * Where the stream function writes its events. pi's `AssistantMessageEventStream` is a class with private members, so TypeScript compares it
 * by name: the stream function takes a factory for it (pi's `createAssistantMessageEventStream`) instead of building its own.
 */
export interface AssistantEventSink {
  push(event: AssistantMessageEvent): void;
  end(result?: AssistantMessage): void;
}

/**
 * pi's `StreamFn`, generic in the stream type. pi's `model` argument is ignored: there is one model, configured by env. Failures never throw;
 * they end the stream with an `error` event whose message has stop reason `error` or `aborted`.
 */
export type ModelStreamFn<S extends AssistantEventSink> = (model: unknown, context: Transcript, options?: ModelStreamOptions) => S;
