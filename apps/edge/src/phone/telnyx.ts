// The phone line: Telnyx's Call Control, its AI Assistant commands, number lookups and voice clones, and the reads ops needs (the calls up
// now, the app's numbers, whether an Integration Secret exists). This is the one place that names Telnyx's API, a paid one, so it sits beside
// the model layer in the paid-calls check: its callers ask the account's day before a lookup or a dial and book what the call cost after (the
// meter in @sylo/call/meter).
//
// Two privacy switches are ours to keep, and every request is checked for them before it leaves, so no caller can get them wrong:
// - recording: Telnyx records an assistant's calls unless told not to (`recording_settings.enabled`, on by default). We never send `record`
//   on a dial, never call a recording command, and every assistant request says recording off. Our own recording is sealed elsewhere.
// - retention: `privacy_settings.data_retention: false` keeps Telnyx from storing transcripts, messages, insights, its LLM logs and its TTS
//   cache. Every assistant request says it, on the assistant itself and again on each call's overrides.
// A request that would turn either on, or leave either out of an assistant, is refused here with a `TelnyxPrivacyError` and never sent.
//
// Shapes follow Telnyx's API reference (developers.telnyx.com, its OpenAPI spec of 2026-10-21). Where the reference is silent the choice is
// marked "spike": the first real key settles it.

import { CALL_MODEL } from "@sylo/call/completions";
import { LLM_SECRET_REF, PHONE_PATHS } from "./config.ts";

export const TELNYX_API = "https://api.telnyx.com/v2";

export type TelnyxFetch = (url: string, init: RequestInit) => Promise<Response>;

/** How long one request to Telnyx may take before it is given up: a command answers in well under a second. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Telnyx answered with an error: its status and its first error code, never its text (which can quote a number or a name). */
export class TelnyxError extends Error {
  override readonly name = "TelnyxError";
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code: string | undefined) {
    super(`Telnyx answered ${status}${code === undefined ? "" : ` (${code})`}`);
    this.status = status;
    this.code = code;
  }
}

/** A request that would have turned on Telnyx's recording or retention, or left either out of an assistant. Never sent. */
export class TelnyxPrivacyError extends Error {
  override readonly name = "TelnyxPrivacyError";
  readonly problem: string;
  constructor(problem: string) {
    super(`refused a Telnyx request: ${problem}`);
    this.problem = problem;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Why an assistant object (a definition, or a call's overrides) doesn't hold both switches off. */
function assistantProblem(assistant: unknown, where: string): string | undefined {
  if (!isRecord(assistant)) {
    return `${where} is not an object`;
  }
  const privacy = assistant.privacy_settings;
  if (!isRecord(privacy) || privacy.data_retention !== false) {
    return `${where} does not set privacy_settings.data_retention to false`;
  }
  const telephony = assistant.telephony_settings;
  const recording = isRecord(telephony) ? telephony.recording_settings : undefined;
  if (!isRecord(recording) || recording.enabled !== false) {
    return `${where} does not set telephony_settings.recording_settings.enabled to false`;
  }
  return undefined;
}

/** Why one field would turn something on: a `record` field, recording enabled, retention on, or observability sent elsewhere. */
function fieldProblem(key: string, item: unknown, here: string): string | undefined {
  if (key === "record" || key.startsWith("record_")) {
    return `${here} is a recording field`;
  }
  if (key === "recording_settings" && !(isRecord(item) && item.enabled === false)) {
    return `${here} does not turn recording off`;
  }
  if (key === "privacy_settings" && !(isRecord(item) && item.data_retention === false)) {
    return `${here} does not turn retention off`;
  }
  if (key === "observability_settings" && !(isRecord(item) && item.status === "disabled")) {
    return `${here} would send the conversation to an observability host`;
  }
  return undefined;
}

/** A value's children, each with how a path names it: `[i]` for an array's items, `.key` (and the key) for an object's fields. */
function children(value: unknown): readonly (readonly [string, string | undefined, unknown])[] {
  if (Array.isArray(value)) {
    return value.map((item, index) => [`[${index}]`, undefined, item] as const);
  }
  return isRecord(value) ? Object.entries(value).map(([key, item]) => [`.${key}`, key, item] as const) : [];
}

/** The first field anywhere in a body that would turn something on. */
function deepProblem(value: unknown, path: string): string | undefined {
  for (const [label, key, item] of children(value)) {
    const here = `${path}${label}`;
    const found = (key === undefined ? undefined : fieldProblem(key, item, here)) ?? deepProblem(item, here);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** Paths that make or change an assistant: their whole body is the assistant. */
const ASSISTANT_PATH = /^\/ai\/assistants(?:\/[^/]+)?$/u;

/**
 * Why a request to Telnyx must not be sent, or undefined when it may. Checked on every request before it leaves: a path that records,
 * anything in the body that would turn recording or retention on, and an assistant (made, changed, or started on a call) without both off.
 */
export function privacyProblem(method: string, path: string, body: unknown): string | undefined {
  if (/record/iu.test(path)) {
    return "a recording command";
  }
  const deep = deepProblem(body, "body");
  if (deep !== undefined) {
    return deep;
  }
  if (method === "POST" && ASSISTANT_PATH.test(path)) {
    return assistantProblem(body, "the assistant");
  }
  if (path.endsWith("/actions/ai_assistant_start")) {
    return assistantProblem(isRecord(body) ? body.assistant : undefined, "the call's assistant");
  }
  if (path === "/calls" && isRecord(body) && body.assistant !== undefined) {
    return assistantProblem(body.assistant, "the dial's assistant");
  }
  return undefined;
}

/** The two switches as every assistant request carries them. */
export const PRIVATE_ASSISTANT = Object.freeze({
  privacy_settings: Object.freeze({ data_retention: false }),
  recording_settings: Object.freeze({ enabled: false }),
});

/** The custom model as the line is told to reach it: our route, our model name, the bearer Telnyx holds, and the call's variables forwarded. */
export function externalLlm(edgeOrigin: string, fallback: boolean): Record<string, unknown> {
  return {
    model: CALL_MODEL,
    base_url: `${edgeOrigin}${fallback ? PHONE_PATHS.fallback : PHONE_PATHS.llm}`,
    llm_api_key_ref: LLM_SECRET_REF,
    authentication_method: "token",
    forward_metadata: true,
  };
}

/** What a dial takes. Answering-machine detection is always premium; `record` is never sent. */
export interface DialInput {
  readonly to: string;
  readonly from: string;
  /** The routing tag (`client-state.ts`). */
  readonly clientState: string;
  /** Telnyx's hard cap on the call, seconds: our 15 minutes and a margin (@sylo/call/meter, `LINE_TIME_LIMIT_SECONDS`). */
  readonly timeLimitSecs: number;
  /** How long it rings before it counts as unanswered, seconds. */
  readonly timeoutSecs: number;
  /** Ours, so a retried dial is ignored by Telnyx rather than placed twice. */
  readonly commandId: string;
}

export interface DialResult {
  readonly callControlId: string;
  readonly callLegId: string;
  readonly callSessionId: string;
}

/** What a call's voicemail does: leave our fixed message and stop, or just stop. */
export type VoicemailAction = { readonly leave: string } | { readonly leave?: undefined };

/** A call's overrides when its assistant starts on the answered call. */
export interface AssistantStartInput {
  readonly assistantId: string;
  readonly edgeOrigin: string;
  /** The fixed opening (@sylo/call/lines), spoken first, never the model's. */
  readonly greeting: string;
  /** The voice id, `Telnyx.<model>.<voice>` or a clone's `Telnyx.Ultra.<id>`. */
  readonly voice: string;
  /** The call's id, its token and its checkpoint key, forwarded in every turn's `extra_metadata`. */
  readonly variables: { readonly sylo_call: string; readonly sylo_token: string; readonly sylo_k: string };
  readonly voicemail: VoicemailAction;
  readonly timeLimitSecs: number;
  readonly clientState: string;
  readonly commandId: string;
}

/**
 * The body of `ai_assistant_start`. The reference lists `external_llm`, `fallback_config`, `voice_settings` and `dynamic_variables` as a
 * call's overrides; `privacy_settings` and `telephony_settings` (voicemail, time limit, recording) are the assistant's own fields, repeated
 * here so a call never depends on the stored assistant alone. Whether Telnyx takes them per call is for the spike.
 */
export function assistantStartBody(input: AssistantStartInput): Record<string, unknown> {
  const onVoicemail =
    input.voicemail.leave === undefined
      ? { action: "stop_assistant" }
      : { action: "leave_message_and_stop_assistant", voicemail_message: { type: "message", message: input.voicemail.leave } };
  return {
    assistant: {
      id: input.assistantId,
      external_llm: externalLlm(input.edgeOrigin, false),
      fallback_config: { external_llm: externalLlm(input.edgeOrigin, true) },
      voice_settings: { voice: input.voice },
      dynamic_variables: { ...input.variables },
      privacy_settings: { ...PRIVATE_ASSISTANT.privacy_settings },
      telephony_settings: {
        time_limit_secs: input.timeLimitSecs,
        voicemail_detection: { on_voicemail_detected: onVoicemail },
        recording_settings: { ...PRIVATE_ASSISTANT.recording_settings },
      },
    },
    greeting: input.greeting,
    interruption_settings: { enable: true },
    client_state: input.clientState,
    command_id: input.commandId,
  };
}

/** A message added to a call's conversation, as the line takes it. */
export interface AddedMessage {
  readonly role: "developer" | "system" | "user" | "assistant";
  readonly content: string;
}

/** A command's routing tag and its own id, so a retry is ignored by Telnyx. */
export interface CommandOptions {
  readonly clientState: string;
  readonly commandId: string;
}

/** A call as Telnyx reports it: alive, how long it has lasted, and its routing tag. Telnyx keeps it for 10 minutes after the end. */
export interface CallStatus {
  readonly alive: boolean;
  readonly durationSeconds?: number;
  readonly clientState?: string;
}

/** The calls up on our Call Control app: how many, and each one's routing tag as Telnyx echoes it (undefined for a call without one). */
export interface ActiveCalls {
  readonly total: number;
  readonly clientStates: readonly (string | undefined)[];
}

/** A number's line type as Telnyx's carrier lookup names it, and the owner's name in the caller-name database (none in Canada). */
export interface LookupResult {
  readonly valid: boolean;
  readonly countryCode?: string;
  readonly lineType?: string;
  readonly callerName?: string;
}

export type VoiceCloneStatus = "pending" | "active" | "failed" | "expired";

export interface VoiceClone {
  readonly id: string;
  readonly status: VoiceCloneStatus;
  /** The voice id an assistant speaks with: `Telnyx.Ultra.<provider voice id, or the clone's id>` (spike: which of the two). */
  readonly voice: string;
}

export interface VoiceCloneInput {
  /** The take, as recorded: WAV, MP3, FLAC, OGG or M4A, at most 20 MB. */
  readonly audio: Uint8Array;
  readonly contentType: string;
  /** Ours and random (`sylo-<id>`), never the person's name: it is also how a clone is found again while it is made. */
  readonly name: string;
  readonly gender: "male" | "female" | "neutral";
}

const CLONE_STATUSES: readonly string[] = Object.freeze(["pending", "active", "failed", "expired"]);

function readClone(value: unknown): VoiceClone | undefined {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.status !== "string" || !CLONE_STATUSES.includes(value.status)) {
    return undefined;
  }
  const voiceId = typeof value.provider_voice_id === "string" && value.provider_voice_id !== "" ? value.provider_voice_id : value.id;
  return { id: value.id, status: value.status as VoiceCloneStatus, voice: `Telnyx.Ultra.${voiceId}` };
}

function dataOf(body: unknown): Record<string, unknown> {
  return isRecord(body) && isRecord(body.data) ? body.data : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** The line's client: one API key, one fetch. Every method sends one request (a clone's poll may page) and throws `TelnyxError` on a refusal. */
export class TelnyxLine {
  readonly #apiKey: string;
  readonly #fetch: TelnyxFetch;

  constructor(apiKey: string, send: TelnyxFetch) {
    this.#apiKey = apiKey;
    this.#fetch = send;
  }

  /** Sends one request after the privacy check; answers the parsed JSON body, or undefined for an empty one. */
  async #request(method: "GET" | "POST" | "DELETE", path: string, body?: Record<string, unknown> | FormData): Promise<unknown> {
    const json = body instanceof FormData ? undefined : body;
    const problem = privacyProblem(method, path, body instanceof FormData ? undefined : json);
    if (problem !== undefined) {
      throw new TelnyxPrivacyError(problem);
    }
    const headers: Record<string, string> = { authorization: `Bearer ${this.#apiKey}`, accept: "application/json" };
    let payload: string | FormData | undefined;
    if (body instanceof FormData) {
      payload = body;
    } else if (json !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(json);
    }
    // A timer of the request's own, cleared once it is answered: a timer left running holds the object that sent it from being evicted.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new DOMException("Telnyx took too long", "TimeoutError")), REQUEST_TIMEOUT_MS);
    try {
      const response = await this.#fetch(`${TELNYX_API}${path}`, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: payload }),
        signal: abort.signal,
      });
      if (!response.ok) {
        throw new TelnyxError(response.status, await errorCode(response));
      }
      const raw = await response.text();
      return raw === "" ? undefined : (JSON.parse(raw) as unknown);
    } finally {
      clearTimeout(timer);
    }
  }

  /** `POST /calls`: places the call. Dialing is asynchronous: the answer, a machine or no answer arrive as webhooks. */
  async dial(connectionId: string, input: DialInput): Promise<DialResult> {
    const data = dataOf(
      await this.#request("POST", "/calls", {
        connection_id: connectionId,
        to: input.to,
        from: input.from,
        timeout_secs: input.timeoutSecs,
        time_limit_secs: input.timeLimitSecs,
        answering_machine_detection: "premium",
        client_state: input.clientState,
        command_id: input.commandId,
      }),
    );
    const callControlId = text(data.call_control_id);
    const callLegId = text(data.call_leg_id);
    const callSessionId = text(data.call_session_id);
    if (callControlId === undefined || callLegId === undefined || callSessionId === undefined) {
      throw new TelnyxError(200, "dial_unreadable");
    }
    return { callControlId, callLegId, callSessionId };
  }

  /** `ai_assistant_start` on the answered call, with the call's overrides; answers the conversation's id. */
  async startAssistant(callControlId: string, input: AssistantStartInput): Promise<{ readonly conversationId?: string }> {
    const data = dataOf(await this.#request("POST", `/calls/${encodeURIComponent(callControlId)}/actions/ai_assistant_start`, assistantStartBody(input)));
    const conversationId = text(data.conversation_id);
    return conversationId === undefined ? {} : { conversationId };
  }

  /** `ai_assistant_add_messages`: tells the assistant something mid-call; with `triggerResponse`, it takes a turn now instead of waiting. */
  async addMessages(callControlId: string, messages: readonly AddedMessage[], options: CommandOptions & { readonly triggerResponse: boolean }): Promise<void> {
    await this.#request("POST", `/calls/${encodeURIComponent(callControlId)}/actions/ai_assistant_add_messages`, {
      messages: messages.map((message) => ({ role: message.role, content: message.content })),
      trigger_response: options.triggerResponse,
      client_state: options.clientState,
      command_id: options.commandId,
    });
  }

  /** `streaming_start`: both tracks, µ-law, one way to our stream address. Telnyx allows one stream per call. */
  async startStreaming(callControlId: string, streamUrl: string, options: CommandOptions): Promise<void> {
    await this.#request("POST", `/calls/${encodeURIComponent(callControlId)}/actions/streaming_start`, {
      stream_url: streamUrl,
      stream_track: "both_tracks",
      stream_codec: "PCMU",
      client_state: options.clientState,
      command_id: options.commandId,
    });
  }

  /** `hangup`. A call already gone answers 422 (90018), which is what was asked for. */
  async hangup(callControlId: string, options: CommandOptions): Promise<void> {
    try {
      await this.#request("POST", `/calls/${encodeURIComponent(callControlId)}/actions/hangup`, {
        client_state: options.clientState,
        command_id: options.commandId,
      });
    } catch (error) {
      if (!(error instanceof TelnyxError && error.status === 422 && error.code === "90018")) {
        throw error;
      }
    }
  }

  /** `GET /calls/{id}`: whether the call is up, how long it lasted and its routing tag. */
  async callStatus(callControlId: string): Promise<CallStatus> {
    const data = dataOf(await this.#request("GET", `/calls/${encodeURIComponent(callControlId)}`));
    const duration = typeof data.call_duration === "number" && Number.isFinite(data.call_duration) ? data.call_duration : undefined;
    const clientState = text(data.client_state);
    return {
      alive: data.is_alive === true,
      ...(duration === undefined ? {} : { durationSeconds: duration }),
      ...(clientState === undefined ? {} : { clientState }),
    };
  }

  /**
   * `GET /connections/{id}/active_calls`: the calls up on our Call Control app right now, each with its routing tag, for a deploy that waits
   * for calls to end. One page of the most the reference allows; `total` is Telnyx's count when it gives one (spike: the page's parameter).
   */
  async activeCalls(connectionId: string): Promise<ActiveCalls> {
    const body = await this.#request("GET", `/connections/${encodeURIComponent(connectionId)}/active_calls?page[size]=250`);
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    const meta = isRecord(body) && isRecord(body.meta) ? body.meta : {};
    const counted = typeof meta.total_results === "number" && Number.isInteger(meta.total_results) ? meta.total_results : 0;
    return { total: Math.max(counted, list.length), clientStates: list.map((call) => (isRecord(call) ? text(call.client_state) : undefined)) };
  }

  /** `GET /phone_numbers` on our Call Control app: the active numbers assigned to it, E.164, for the pool the setup writes (`CALL_NUMBERS`). */
  async numbers(connectionId: string): Promise<readonly string[]> {
    const query = `filter[connection_id]=${encodeURIComponent(connectionId)}&page[size]=250`;
    const body = await this.#request("GET", `/phone_numbers?${query}`);
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    return list.flatMap((number) => (isRecord(number) && number.status === "active" && typeof number.phone_number === "string" ? [number.phone_number] : []));
  }

  /** Whether Telnyx holds a bearer Integration Secret under `identifier`, by its list: names only, never a value. */
  async hasIntegrationSecret(identifier: string): Promise<boolean> {
    // biome-ignore lint/security/noSecrets: a request's path and query, not a secret
    const body = await this.#request("GET", "/integration_secrets?filter[type]=bearer&page[size]=250");
    const list = isRecord(body) && Array.isArray(body.data) ? body.data : [];
    return list.some((secret) => isRecord(secret) && secret.identifier === identifier);
  }

  /** `GET /number_lookup/{number}` for the carrier's line type and the caller name. Paid per lookup: the caller books it. */
  async lookup(e164: string): Promise<LookupResult> {
    const data = dataOf(await this.#request("GET", `/number_lookup/${encodeURIComponent(e164)}?type=carrier&type=caller-name`));
    const carrier = isRecord(data.carrier) ? data.carrier : {};
    const callerName = isRecord(data.caller_name) ? text(data.caller_name.caller_name) : undefined;
    const lineType = text(carrier.type);
    const countryCode = text(data.country_code);
    return {
      valid: data.valid_number === true,
      ...(countryCode === undefined ? {} : { countryCode }),
      ...(lineType === undefined ? {} : { lineType }),
      ...(callerName === undefined ? {} : { callerName }),
    };
  }

  /** `POST /voice_clones/from_upload` with Telnyx's own Ultra model, English. Ultra answers `pending`; poll until `active`. */
  async createVoiceClone(input: VoiceCloneInput): Promise<VoiceClone> {
    const form = new FormData();
    form.set("audio_file", new Blob([input.audio.slice()], { type: input.contentType }), "take");
    form.set("name", input.name);
    form.set("gender", input.gender);
    form.set("language", "en");
    form.set("provider", "telnyx");
    form.set("model_id", "Ultra");
    const clone = readClone(dataOf(await this.#request("POST", "/voice_clones/from_upload", form)));
    if (clone === undefined) {
      throw new TelnyxError(200, "clone_unreadable");
    }
    return clone;
  }

  /**
   * A clone's state, or undefined once it is gone. The reference has no read of one clone (Ultra's `202` says to poll one, the paths list
   * none), so this pages its list filtered by the clone's name, which is ours and random.
   */
  async voiceClone(id: string, name: string): Promise<VoiceClone | undefined> {
    return (await this.#clonesListed(name)).map(readClone).find((clone) => clone?.id === id);
  }

  /** The ids of the clones that have exactly this name: the list's filter takes a part of a name too, and others' clones are never ours to touch. */
  async voiceClonesNamed(name: string): Promise<string[]> {
    return (await this.#clonesListed(name)).flatMap((each) => (isRecord(each) && each.name === name && typeof each.id === "string" ? [each.id] : []));
  }

  async #clonesListed(name: string): Promise<readonly unknown[]> {
    const query = `filter[name]=${encodeURIComponent(name)}&filter[provider]=telnyx&page[size]=250`;
    const body = await this.#request("GET", `/voice_clones?${query}`);
    return isRecord(body) && Array.isArray(body.data) ? body.data : [];
  }

  /** `DELETE /voice_clones/{id}`: permanent. A clone already gone (404) counts as deleted, so a retried purge finishes. */
  async deleteVoiceClone(id: string): Promise<void> {
    try {
      await this.#request("DELETE", `/voice_clones/${encodeURIComponent(id)}`);
    } catch (error) {
      if (!(error instanceof TelnyxError && error.status === 404)) {
        throw error;
      }
    }
  }

  /** `POST /ai/assistants`: makes our assistant (`assistant.ts`); answers it as stored. */
  async createAssistant(definition: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = await this.#request("POST", "/ai/assistants", definition);
    return isRecord(body) ? body : {};
  }

  /** `POST /ai/assistants/{id}`: puts our definition over the stored one. */
  async updateAssistant(id: string, definition: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = await this.#request("POST", `/ai/assistants/${encodeURIComponent(id)}`, definition);
    return isRecord(body) ? body : {};
  }

  /** `GET /ai/assistants/{id}`: the stored assistant, to check what Telnyx kept. */
  async getAssistant(id: string): Promise<Record<string, unknown>> {
    const body = await this.#request("GET", `/ai/assistants/${encodeURIComponent(id)}`);
    return isRecord(body) ? body : {};
  }
}

/** The first error code Telnyx answered with, if its body has one. */
async function errorCode(response: Response): Promise<string | undefined> {
  try {
    const body = (await response.json()) as unknown;
    const first = isRecord(body) && Array.isArray(body.errors) ? body.errors[0] : undefined;
    const code = isRecord(first) ? first.code : undefined;
    return typeof code === "string" || typeof code === "number" ? String(code).slice(0, 16) : undefined;
  } catch {
    return undefined;
  }
}
