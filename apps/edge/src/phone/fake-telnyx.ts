// A fake Telnyx for the tests, in workerd: Call Control and assistant commands, number lookups, voice clones and assistants answered in the
// shapes of Telnyx's reference, webhooks signed with a key of its own, and turns posted to our model route as its assistant would. Test-only:
// nothing in the Worker imports it.
//
// It also keeps its own watch over privacy, separate from the line's check (`privacyProblem` in telnyx.ts), so a gap in that check still fails
// a test: every request whose path records, or whose body turns recording or retention on (or starts an assistant without both off), lands in
// `violations`, and every suite that uses the fake expects that list empty.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { mintClientState } from "./client-state.ts";
import type { PhoneEnv } from "./config.ts";
import type { TelnyxFetch } from "./telnyx.ts";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER } from "./webhooks.ts";

export const FAKE_ORIGIN = "https://edge.example.com";
export const FAKE_API_KEY = "KEY-fake-telnyx-0000";
export const FAKE_CONNECTION = "fake-connection";
export const FAKE_ASSISTANT = "assistant-fake-0001";
/** The pool numbers calls go out from in the tests (`CALL_NUMBERS`). */
export const FAKE_POOL = Object.freeze({ US: Object.freeze(["+14155550100", "+14155550101"]), CA: Object.freeze(["+16045550100"]) });
/** The bearer the fake's assistant sends, as `TELNYX_LLM_SECRET` holds it. */
export const FAKE_LLM_SECRET = "fake-llm-secret-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
/** `CALL_TOKEN_KEY` in the tests: 32 bytes of threes, a fresh copy each time. */
export function fakeTokenKey(): Uint8Array {
  return new Uint8Array(32).fill(3);
}

/**
 * The edge's env with calls on against a fake line, its webhook key `publicKey`: what the routes check webhooks with. A person's Sylo checks no
 * webhook, so the tests' object that places calls takes any well-formed key here (vitest.main.ts, `CallsSylo`).
 */
export function fakePhoneEnv(publicKey: string): PhoneEnv & Required<Pick<PhoneEnv, "CALLS" | "TELNYX_LLM_SECRET" | "CALL_TOKEN_KEY">> {
  return {
    CALLS: "on",
    TELNYX_API_KEY: FAKE_API_KEY,
    TELNYX_PUBLIC_KEY: publicKey,
    TELNYX_CONNECTION_ID: FAKE_CONNECTION,
    TELNYX_ASSISTANT_ID: FAKE_ASSISTANT,
    TELNYX_LLM_SECRET: FAKE_LLM_SECRET,
    CALL_TOKEN_KEY: encodeBase64url(fakeTokenKey()),
    CALL_EDGE_ORIGIN: FAKE_ORIGIN,
    CALL_NUMBERS: `US=${FAKE_POOL.US.join(",")};CA=${FAKE_POOL.CA.join(",")}`,
    CALL_VOICES: "aster=Telnyx.KokoroTTS.af_heart,rowan=Telnyx.KokoroTTS.am_adam,hazel=Telnyx.Ultra.v-hazel",
  };
}

/** A request the fake took: its method, path (without the API's base), query, and its JSON body or form fields. */
export interface SentRequest {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly body: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What one field would turn on, if anything. */
function fieldWatch(key: string, item: unknown, where: string): string | undefined {
  if (key === "record" || key.startsWith("record_")) {
    return `${where}.${key} sent`;
  }
  if (key === "recording_settings" && (!isRecord(item) || item.enabled !== false)) {
    return `${where}.${key} records`;
  }
  if (key === "privacy_settings" && (!isRecord(item) || item.data_retention !== false)) {
    return `${where}.${key} retains`;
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

/** Every field anywhere in a body that would turn recording or retention on. */
function bodyWatch(value: unknown, where: string, found: string[]): void {
  for (const [label, key, item] of children(value)) {
    const flagged = key === undefined ? undefined : fieldWatch(key, item, where);
    if (flagged !== undefined) {
      found.push(flagged);
    }
    bodyWatch(item, `${where}${label}`, found);
  }
}

/** The assistant a request makes or starts, if it carries one. */
function carriedAssistant(method: string, path: string, body: unknown): { readonly assistant: unknown } | undefined {
  if (method === "POST" && /^\/ai\/assistants(\/[^/]+)?$/u.test(path)) {
    return { assistant: body };
  }
  const nested = isRecord(body) ? body.assistant : undefined;
  if (path.endsWith("/actions/ai_assistant_start") || (path === "/calls" && nested !== undefined)) {
    return { assistant: nested };
  }
  return undefined;
}

/** The fake's own reading of a request: why it would record or retain anything. Written apart from the line's check on purpose. */
function violation(method: string, path: string, body: unknown): string | undefined {
  if (path.toLowerCase().includes("record")) {
    return `${method} ${path}: a recording command`;
  }
  const found: string[] = [];
  bodyWatch(body, "body", found);
  const carried = carriedAssistant(method, path, body);
  if (carried !== undefined) {
    const assistant = isRecord(carried.assistant) ? carried.assistant : {};
    const privacy = isRecord(assistant.privacy_settings) ? assistant.privacy_settings : {};
    const telephony = isRecord(assistant.telephony_settings) ? assistant.telephony_settings : {};
    const recording = isRecord(telephony.recording_settings) ? telephony.recording_settings : {};
    if (privacy.data_retention !== false) {
      found.push("the assistant leaves retention unset");
    }
    if (recording.enabled !== false) {
      found.push("the assistant leaves recording unset");
    }
  }
  return found.length === 0 ? undefined : `${method} ${path}: ${found.join("; ")}`;
}

function answer(status: number, body?: unknown): Response {
  return body === undefined ? new Response(null, { status }) : Response.json(body, { status });
}

function refusal(status: number, code: string): Response {
  return Response.json({ errors: [{ code, title: "refused", detail: "the fake refused" }] }, { status });
}

interface FakeCall {
  readonly clientState: string;
  alive: boolean;
}

interface FakeClone {
  readonly id: string;
  readonly name: string;
  status: "pending" | "active" | "failed" | "expired";
}

export class FakeTelnyx {
  readonly sent: SentRequest[] = [];
  readonly violations: string[] = [];
  /** Numbers the lookup knows: line type and caller name. */
  readonly lookups = new Map<string, { readonly lineType: string; readonly callerName?: string }>();
  readonly calls = new Map<string, FakeCall>();
  readonly clones = new Map<string, FakeClone>();
  readonly assistants = new Map<string, Record<string, unknown>>();
  /** The numbers bought on the account: each on an app, or none, and its status. */
  readonly numbers: { readonly phone_number: string; readonly connection_id: string; readonly status: string }[] = [];
  /** The Integration Secrets' identifiers, as the portal lists them (never a value). */
  readonly integrationSecrets: string[] = [];
  /** What Telnyx would store over our definition, to play an assistant kept differently from what was sent. */
  storedOverride: Record<string, unknown> = {};
  /** A refusal the next request gets, once. */
  #refuseNext: { readonly status: number; readonly code: string } | undefined;
  #count = 0;
  readonly #keys: CryptoKeyPair;
  /** The webhook public key, base64, as `TELNYX_PUBLIC_KEY` takes it. */
  readonly publicKey: string;

  private constructor(keys: CryptoKeyPair, publicKey: string) {
    this.#keys = keys;
    this.publicKey = publicKey;
  }

  static async create(): Promise<FakeTelnyx> {
    const keys = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);
    return new FakeTelnyx(keys, btoa(String.fromCharCode(...raw)));
  }

  /** The edge's env with calls on against this fake. */
  env(): PhoneEnv & Required<Pick<PhoneEnv, "CALLS" | "TELNYX_LLM_SECRET" | "CALL_TOKEN_KEY">> {
    return fakePhoneEnv(this.publicKey);
  }

  refuseNext(status: number, code: string): void {
    this.#refuseNext = { status, code };
  }

  /** Telnyx's API as the line's fetch reaches it. */
  readonly fetch: TelnyxFetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.origin !== "https://api.telnyx.com" || !parsed.pathname.startsWith("/v2/")) {
      return answer(404);
    }
    const method = init.method ?? "GET";
    const path = parsed.pathname.slice("/v2".length);
    const body = await readBody(init.body);
    this.sent.push({ method, path, query: parsed.searchParams, body });
    const problem = violation(method, path, body);
    if (problem !== undefined) {
      this.violations.push(problem);
    }
    if (new Headers(init.headers).get("authorization") !== `Bearer ${FAKE_API_KEY}`) {
      return refusal(401, "10009");
    }
    const refused = this.#refuseNext;
    if (refused !== undefined) {
      this.#refuseNext = undefined;
      return refusal(refused.status, refused.code);
    }
    return this.#route(method, path, parsed.searchParams, body);
  };

  #route(method: string, path: string, query: URLSearchParams, body: unknown): Response {
    const record = isRecord(body) ? body : {};
    return (
      this.#dial(method, path, record) ??
      this.#command(method, path) ??
      this.#status(method, path) ??
      this.#lookup(method, path, query) ??
      this.#clones(method, path, query, record) ??
      this.#assistants(method, path, record) ??
      this.#reads(method, path, query) ??
      refusal(404, "10005")
    );
  }

  #dial(method: string, path: string, record: Record<string, unknown>): Response | undefined {
    if (method !== "POST" || path !== "/calls") {
      return undefined;
    }
    this.#count += 1;
    const id = `v3:fake-call-${this.#count}`;
    this.calls.set(id, { clientState: String(record.client_state ?? ""), alive: true });
    const n = this.#count;
    return answer(200, { data: { call_control_id: id, call_leg_id: `leg-${n}`, call_session_id: `session-${n}`, is_alive: false, record_type: "call" } });
  }

  #command(method: string, path: string): Response | undefined {
    const [, id = "", action = ""] = path.match(/^\/calls\/([^/]+)\/actions\/([a-z_]+)$/u) ?? [];
    if (method !== "POST" || action === "") {
      return undefined;
    }
    const call = this.calls.get(decodeURIComponent(id));
    if (call === undefined || !call.alive) {
      return refusal(422, "90018");
    }
    if (action === "hangup") {
      call.alive = false;
    }
    const data = action === "ai_assistant_start" ? { result: "ok", conversation_id: "conversation-fake" } : { result: "ok" };
    return answer(200, { data });
  }

  #status(method: string, path: string): Response | undefined {
    const [, encoded] = path.match(/^\/calls\/([^/]+)$/u) ?? [];
    if (method !== "GET" || encoded === undefined) {
      return undefined;
    }
    const id = decodeURIComponent(encoded);
    const call = this.calls.get(id);
    if (call === undefined) {
      return refusal(404, "90015");
    }
    const data = { record_type: "call", call_control_id: id, call_leg_id: "leg", call_session_id: "session", is_alive: call.alive, call_duration: 42 };
    return answer(200, { data: { ...data, client_state: call.clientState } });
  }

  #lookup(method: string, path: string, query: URLSearchParams): Response | undefined {
    const [, encoded] = path.match(/^\/number_lookup\/(.+)$/u) ?? [];
    if (method !== "GET" || encoded === undefined) {
      return undefined;
    }
    const number = decodeURIComponent(encoded);
    const known = this.lookups.get(number);
    const types = query.getAll("type");
    const carrier = { type: known?.lineType ?? "unknown", name: "Fake Carrier", error_code: null };
    const callerName = { caller_name: known?.callerName ?? "", error_code: null };
    return answer(200, {
      data: {
        phone_number: number,
        country_code: "US",
        valid_number: known !== undefined,
        ...(types.includes("carrier") ? { carrier } : {}),
        ...(types.includes("caller-name") ? { caller_name: callerName } : {}),
      },
    });
  }

  #clones(method: string, path: string, query: URLSearchParams, record: Record<string, unknown>): Response | undefined {
    if (method === "POST" && path === "/voice_clones/from_upload") {
      this.#count += 1;
      const made: FakeClone = { id: `00000000-0000-4000-8000-${String(this.#count).padStart(12, "0")}`, name: String(record.name ?? ""), status: "pending" };
      this.clones.set(made.id, made);
      return answer(202, { data: cloneBody(made) });
    }
    if (method === "GET" && path === "/voice_clones") {
      const name = (query.get("filter[name]") ?? "").toLowerCase();
      return answer(200, { data: [...this.clones.values()].filter((held) => held.name.toLowerCase().includes(name)).map(cloneBody) });
    }
    const [, encoded] = path.match(/^\/voice_clones\/([^/]+)$/u) ?? [];
    if (method === "DELETE" && encoded !== undefined) {
      return this.clones.delete(decodeURIComponent(encoded)) ? answer(204) : refusal(404, "10005");
    }
    return undefined;
  }

  #assistants(method: string, path: string, record: Record<string, unknown>): Response | undefined {
    if (method === "POST" && path === "/ai/assistants") {
      this.#count += 1;
      const id = `assistant-fake-${this.#count}`;
      this.assistants.set(id, { ...record, ...this.storedOverride, id });
      return answer(200, this.assistants.get(id));
    }
    const [, encoded] = path.match(/^\/ai\/assistants\/([^/]+)$/u) ?? [];
    if (encoded === undefined) {
      return undefined;
    }
    const id = decodeURIComponent(encoded);
    if (method === "POST") {
      this.assistants.set(id, { ...this.assistants.get(id), ...record, ...this.storedOverride, id });
    }
    const stored = this.assistants.get(id);
    return stored === undefined ? refusal(404, "10005") : answer(200, stored);
  }

  /** What ops reads: the calls up on an app, the numbers on it, and the Integration Secrets by name. */
  #reads(method: string, path: string, query: URLSearchParams): Response | undefined {
    if (method !== "GET") {
      return undefined;
    }
    const [, app] = path.match(/^\/connections\/([^/]+)\/active_calls$/u) ?? [];
    if (app !== undefined) {
      if (decodeURIComponent(app) !== FAKE_CONNECTION) {
        return refusal(404, "10005");
      }
      const up = [...this.calls.entries()].filter(([, call]) => call.alive);
      const data = up.map(([id, call]) => ({
        record_type: "call",
        call_control_id: id,
        call_duration: 42,
        ...(call.clientState === "" ? {} : { client_state: call.clientState }),
      }));
      return answer(200, { data, meta: { total_results: data.length, total_pages: 1, page_number: 1, page_size: 250 } });
    }
    if (path === "/phone_numbers") {
      const on = query.get("filter[connection_id]");
      return answer(200, { data: this.numbers.filter((number) => number.connection_id === on).map((number) => ({ record_type: "phone_number", ...number })) });
    }
    if (path === "/integration_secrets") {
      return answer(200, {
        data: this.integrationSecrets.map((identifier, index) => ({ id: `secret-${index}`, identifier, type: query.get("filter[type]") ?? "bearer" })),
      });
    }
    return undefined;
  }

  /** A webhook as Telnyx posts it, signed at `timestamp` (seconds; now by default) with the fake's key, or with `signer`'s. */
  async webhook(envelope: unknown, options: { readonly timestamp?: number; readonly signer?: FakeTelnyx; readonly body?: string } = {}): Promise<Request> {
    const raw = JSON.stringify(envelope);
    const timestamp = String(options.timestamp ?? Math.floor(Date.now() / 1000));
    const keys = (options.signer ?? this).#keys;
    const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, keys.privateKey, new TextEncoder().encode(`${timestamp}|${raw}`)));
    return new Request(`${FAKE_ORIGIN}/phone/events`, {
      method: "POST",
      headers: { "content-type": "application/json", [SIGNATURE_HEADER]: btoa(String.fromCharCode(...signature)), [TIMESTAMP_HEADER]: timestamp },
      body: options.body ?? raw,
    });
  }

  /** A Call Control event's envelope for a call routed by `clientState`. */
  static event(type: string, callControlId: string, clientState: string | undefined, extra: Record<string, unknown> = {}): unknown {
    return {
      data: {
        record_type: "event",
        id: crypto.randomUUID(),
        event_type: type,
        occurred_at: new Date().toISOString(),
        payload: {
          call_control_id: callControlId,
          call_leg_id: "leg",
          call_session_id: "session",
          connection_id: FAKE_CONNECTION,
          ...(clientState === undefined ? {} : { client_state: clientState }),
          ...extra,
        },
      },
      meta: { attempt: 1, delivered_to: `${FAKE_ORIGIN}/phone/events` },
    };
  }

  /** The routing tag for a call, under the tests' key. */
  static clientState(call: string, slot: string): Promise<string> {
    return mintClientState(fakeTokenKey(), { call, slot });
  }

  /** A turn as the fake's assistant posts it: OpenAI-shape, with the call's variables in `extra_metadata` (spike: headers, `stream`, `tools`). */
  static turn(options: {
    readonly token?: string;
    readonly call?: string;
    readonly bearer?: string;
    readonly fallback?: boolean;
    readonly body?: string;
  }): Request {
    const base = options.fallback === true ? "/phone/llm-fallback/v1" : "/phone/llm/v1";
    const metadata = {
      ...(options.call === undefined ? {} : { sylo_call: options.call }),
      ...(options.token === undefined ? {} : { sylo_token: options.token }),
    };
    const body = {
      model: "sylo-call",
      stream: true,
      messages: [
        { role: "system", content: "Every turn is answered by the custom model." },
        { role: "assistant", content: "Hi, this is Sylo, an AI calling for Carla. This call is recorded and transcribed." },
        { role: "user", content: "Thanks for calling, how can I help?" },
      ],
      extra_metadata: { ...metadata, telnyx_agent_target: "+15555550100", telnyx_end_user_target: "+15555550123" },
    };
    return new Request(`${FAKE_ORIGIN}${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(options.bearer === undefined ? {} : { authorization: `Bearer ${options.bearer}` }) },
      body: options.body ?? JSON.stringify(body),
    });
  }
}

function cloneBody(clone: FakeClone): Record<string, unknown> {
  return {
    record_type: "voice_clone",
    id: clone.id,
    name: clone.name,
    status: clone.status,
    provider: "telnyx",
    model_id: "Ultra",
    language: "en",
    provider_voice_id: null,
  };
}

/** A request body as the fake reads it: JSON, a form's fields (a file as its size), or nothing. */
async function readBody(body: BodyInit | null | undefined): Promise<unknown> {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (body instanceof FormData) {
    const fields: Record<string, unknown> = {};
    for (const [key, value] of body.entries()) {
      fields[key] = typeof value === "string" ? value : { file: (value as Blob).size, type: (value as Blob).type };
    }
    return fields;
  }
  return JSON.parse(typeof body === "string" ? body : await new Response(body).text()) as unknown;
}
