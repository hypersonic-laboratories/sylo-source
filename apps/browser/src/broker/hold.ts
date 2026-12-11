// A payment's hold (the browser-box spec, rules 96, 100, 143 and 144): from the press that pays, Chrome's `Fetch` domain pauses, on the
// payment's tab and its frames' sessions, only the requests to the recogniser's exact address. The first of the recogniser's method is held
// back, never sent on, until the processor's answer fulfils it or the hold ends; any later one of that method fails at once, so the test card
// goes once. At a token recogniser the hold watches 10 seconds past the answer for the processor's second request, held the same way. Nothing
// else is paused, read or changed, and the pattern goes when the hold ends.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { isPaymentAddress, isTokenRecogniser, type Recogniser } from "@sylo/protocol/box/recognisers";
import type { CdpClient, CdpEvent } from "./cdp.ts";

/** How long a held request waits for the processor's answer before the hold ends (rule 96; provisional). */
export const HOLD_MS = 5 * 60_000;
/** How long a token recogniser's hold watches for the processor's second request after the first answer (rule 143; provisional). */
export const AGAIN_MS = 10_000;
/** The longest held body and kept header a payment request may have (rule 95). */
export const MAX_HELD_BODY = 32_768;
export const MAX_HELD_HEADER = 1024;

/** The held request as rule 95 writes it: its method, address, the headers the recogniser keeps, and its body. */
export interface HeldRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/** The processor's answer as the approving device sent it (rule 98). */
export interface PaymentAnswer {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: Uint8Array;
}

/** What came of the payment request: held, or one too large to hand on, which was failed. */
export type Held = { readonly kind: "held"; readonly request: HeldRequest } | { readonly kind: "too_large" };

interface PausedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly postData?: string;
  readonly postDataEntries?: readonly { readonly bytes?: string }[];
}

/** Armed for the first request; holding one; at a token recogniser, watching for the second after the first answer; ended. */
type HoldState = "armed" | "held" | "watching" | "ended";

export class PaymentHold {
  readonly #cdp: CdpClient;
  readonly #recogniser: Recogniser;
  readonly #sessions = new Set<string>();
  readonly #arrived = Promise.withResolvers<Held | undefined>();
  readonly #again = Promise.withResolvers<Held | undefined>();
  readonly #pattern: string;
  /** A token recogniser's hold holds one more request after the first answer (rule 143). */
  readonly #token: boolean;
  /** Whether the first held request was answered and the hold went on to watch for the second. */
  #watched: boolean = false;
  #state: HoldState = "armed";
  /** The held request's id and the session it was paused on. */
  #held: { readonly requestId: string; readonly session: string } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  readonly #ended: (() => void)[] = [];

  constructor(cdp: CdpClient, recogniser: Recogniser) {
    this.#cdp = cdp;
    this.#recogniser = recogniser;
    // Fetch's own glob, `*` for any run of characters: each `*` segment of the path stays one, a query (rule 144) any query, and the address
    // is checked again exactly.
    this.#pattern = `https://${recogniser.host}${recogniser.path}${recogniser.query === undefined ? "" : "?*"}`;
    this.#token = isTokenRecogniser(recogniser);
  }

  get state(): HoldState {
    return this.#state;
  }

  /** Whether the pattern is on `session`: a frame that starts in a process of its own under one of these sessions joins the hold. */
  covers(session: string): boolean {
    return this.#sessions.has(session);
  }

  /** Called once the hold ends, however it ends: each listener given, the box's and the payment's. */
  onEnd(ended: () => void): void {
    this.#ended.push(ended);
  }

  /** The pattern on one more session of the payment's tab: the tab's own, or a frame's that runs in a process of its own. */
  async add(session: string): Promise<void> {
    if (this.#state === "ended" || this.#sessions.has(session)) {
      return;
    }
    this.#sessions.add(session);
    const patterns = [{ urlPattern: this.#pattern, requestStage: "Request" }];
    await this.#cdp.send("Fetch.enable", { patterns, handleAuthRequests: false }, { sessionId: session }).catch(() => undefined);
  }

  /** Whether a paused request is this hold's; if it is, it is held, let go on unchanged, or failed (rule 96). */
  paused(event: CdpEvent): boolean {
    const session = event.sessionId;
    if (event.method !== "Fetch.requestPaused" || session === undefined || !this.#sessions.has(session)) {
      return false;
    }
    const requestId = String(event.params.requestId);
    const request = event.params.request as PausedRequest | undefined;
    const send = (method: string, params: Record<string, unknown> = {}) =>
      void this.#cdp.send(method, { requestId, ...params }, { sessionId: session }).catch(() => undefined);
    if (request === undefined || request.method !== this.#recogniser.method || !isPaymentAddress(this.#recogniser, request.url)) {
      send("Fetch.continueRequest");
      return true;
    }
    if (this.#state !== "armed" && this.#state !== "watching") {
      send("Fetch.failRequest", { errorReason: "Failed" });
      return true;
    }
    const arrived = this.#state === "armed" ? this.#arrived : this.#again;
    const held = this.#read(request);
    clearTimeout(this.#timer);
    if (held === undefined) {
      send("Fetch.failRequest", { errorReason: "Failed" });
      arrived.resolve({ kind: "too_large" });
      void this.end();
      return true;
    }
    this.#state = "held";
    this.#held = { requestId, session };
    this.#timer = setTimeout(() => void this.end(), HOLD_MS);
    this.#timer.unref?.();
    arrived.resolve({ kind: "held", request: held });
    return true;
  }

  /** The payment request once one is held; undefined after `ms`, once `signal` aborts or once the hold ended, whichever comes first. */
  arrival(ms: number, signal: AbortSignal): Promise<Held | undefined> {
    return raced(this.#arrived.promise, ms, signal);
  }

  /** Whether the hold watches for, or holds, the processor's second request (rule 143): a token recogniser's, once its first was answered. */
  get again(): boolean {
    return this.#watched && (this.#state === "watching" || this.#state === "held");
  }

  /** The processor's second request once one is held (rule 143); undefined after `ms`, once `signal` aborts, or once the watch or hold ended. */
  arrivalAgain(ms: number, signal: AbortSignal): Promise<Held | undefined> {
    return raced(this.#again.promise, ms, signal);
  }

  /** Gives the held request the answer as its response, and ends the hold; false when there was none to give it to. */
  async fulfil(answer: PaymentAnswer): Promise<boolean> {
    const held = this.#held;
    if (this.#state !== "held" || held === undefined) {
      return false;
    }
    this.#held = undefined;
    // A token recogniser's processor may ask for the card once more: the pattern stays, for that one request alone. The watch starts before
    // Chrome is told, not after its reply: the page asks again as soon as it has the answer, and that request can reach this hold in the same
    // read as the reply, ahead of anything that runs once the reply is handled.
    const watch = this.#token && !this.#watched;
    if (watch) {
      this.#watched = true;
      this.#state = "watching";
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => void this.end(), AGAIN_MS);
      this.#timer.unref?.();
    }
    const responseHeaders = answer.headers.map(([name, value]) => ({ name, value }));
    const params = { requestId: held.requestId, responseCode: answer.status, responseHeaders, body: toBase64(answer.body) };
    const given = await this.#cdp.send("Fetch.fulfillRequest", params, { sessionId: held.session }).then(
      () => true,
      () => false,
    );
    if (given && watch) {
      return given;
    }
    await this.end();
    return given;
  }

  /** Ends the hold: a request still held fails as a network error the page sees, and the pattern goes from every session. */
  async end(): Promise<void> {
    if (this.#state === "ended") {
      return;
    }
    this.#state = "ended";
    clearTimeout(this.#timer);
    this.#arrived.resolve(undefined);
    this.#again.resolve(undefined);
    const held = this.#held;
    this.#held = undefined;
    if (held !== undefined) {
      await this.#cdp.send("Fetch.failRequest", { requestId: held.requestId, errorReason: "Failed" }, { sessionId: held.session }).catch(() => undefined);
    }
    for (const session of this.#sessions) {
      await this.#cdp.send("Fetch.disable", {}, { sessionId: session }).catch(() => undefined);
    }
    for (const ended of this.#ended) {
      ended();
    }
  }

  // The request as rule 95 writes it, of its headers only those the recogniser keeps (never a cookie); undefined for one too large.
  #read(request: PausedRequest): HeldRequest | undefined {
    const kept = new Set(this.#recogniser.headers);
    const headers = Object.entries(request.headers ?? {}).flatMap(([name, value]): [string, string][] =>
      kept.has(name.toLowerCase()) ? [[name.toLowerCase(), String(value)]] : [],
    );
    const body = bodyOf(request);
    if (body.length > MAX_HELD_BODY || headers.some(([, value]) => value.length > MAX_HELD_HEADER)) {
      return undefined;
    }
    return { method: request.method, url: request.url, headers, body };
  }
}

// What `promise` gives, or undefined after `ms` or once `signal` aborts, whichever comes first.
async function raced<T>(promise: Promise<T>, ms: number, signal: AbortSignal): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    signal.addEventListener("abort", () => resolve(undefined), { once: true });
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

// The request's body: Chrome gives it in entries of base64 bytes, or, from older versions, as text.
function bodyOf(request: PausedRequest): Uint8Array {
  if (request.postDataEntries !== undefined) {
    return concatBytes(request.postDataEntries.map((entry) => fromBase64(entry.bytes ?? "")));
  }
  return new TextEncoder().encode(request.postData ?? "");
}

// Standard base64 without `Buffer`, so that the box's broker and the extension's service worker run this one file.
function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return new Uint8Array();
  }
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** The held request as one JSON object of exactly `method`, `url`, `headers` and `body`, absent when empty, in UTF-8 (rule 95). */
export function heldText(request: HeldRequest): Uint8Array {
  const body = request.body.length === 0 ? {} : { body: encodeBase64url(request.body) };
  return new TextEncoder().encode(JSON.stringify({ method: request.method, url: request.url, headers: request.headers, ...body }));
}
