// The route a server a person runs by themselves proves its identity on (crypto objects spec, rule 370). Anyone may ask, before any credential exists,
// so a request is bounded before it is read: a body of 256 bytes at most, one nonce in it, one proof made by the core in an instance dropped before the
// answer goes, nothing of the request kept but its source's count where the place keeps one (`Services.sourceLimits`, which refuses a source past its
// limit before the core is asked), and a log line with the status alone. Where the place has no identity there is no route (main.ts, `openRoute`).
import type { CompiledModule } from "@sylo/crypto";
import { readServerProofRequest, SERVER_PROOF_REQUEST_BYTES, serverProofAnswer } from "@sylo/protocol/server-proof";
import { type Log, logEvent } from "./log.ts";
import type { ServerIdentity, SourceLimits } from "./services/services.ts";

/** On every answer: nothing in one is a person's, so any page may read it, and nothing may keep it. */
const OPEN: Readonly<Record<string, string>> = Object.freeze({ "access-control-allow-origin": "*", "cache-control": "no-store" });

/** A browser's preflight for the cross-origin POST a desktop window sends with a JSON body. */
const PREFLIGHT: Readonly<Record<string, string>> = Object.freeze({
  ...OPEN,
  "access-control-allow-methods": "POST",
  "access-control-allow-headers": "content-type",
  "access-control-max-age": "600",
});

function json(status: number, body: string): Response {
  return new Response(body, { status, headers: { ...OPEN, "content-type": "application/json" } });
}

function refused(status: number, code: string): Response {
  return json(status, JSON.stringify({ error: code }));
}

/**
 * The answer to a source past its limit: `Retry-After` is the whole seconds until its count starts afresh, one at least and one window at most, and is
 * exposed, as a browser shows a page of another origin no `Retry-After` unless the answer names it.
 */
function pastLimit(waitMs: number): Response {
  const headers = { ...OPEN, "content-type": "application/json", "retry-after": String(Math.max(1, Math.ceil(waitMs / 1000))) };
  return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers: { ...headers, "access-control-expose-headers": "retry-after" } });
}

export interface ServerProofOptions {
  /** This place's count per source, where it keeps one: a source past its limit is refused before the core is asked. */
  readonly limits?: SourceLimits | undefined;
  readonly now?: number;
  readonly log?: Log;
}

/** `POST /.well-known/sylo-server`, answered with a proof for the request's nonce; the log names the status alone, never the nonce or an address. */
export async function serverProofRoute(
  request: Request,
  identity: ServerIdentity,
  module: CompiledModule,
  options: ServerProofOptions = {},
): Promise<Response> {
  const response = await answer(request, identity, module, options.limits, options.now ?? Date.now());
  (options.log ?? logEvent)("server_proof.answered", { status: response.status });
  return response;
}

async function answer(request: Request, identity: ServerIdentity, module: CompiledModule, limits: SourceLimits | undefined, now: number): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: PREFLIGHT });
  }
  if (request.method !== "POST") {
    return refused(404, "not_found");
  }
  const body = await boundedText(request, SERVER_PROOF_REQUEST_BYTES);
  if (body === "too_large") {
    return refused(413, "too_large");
  }
  const asked = body === "malformed" ? body : readServerProofRequest(body);
  if (asked === "malformed" || !asked.ok) {
    return refused(400, asked === "malformed" ? asked : asked.code);
  }
  // Only a request the core would be asked about is counted: every refusal above costs no signature, and is answered the same whatever the count.
  if (limits?.admit("proof", request, now) === false) {
    return pastLimit(limits.waitMs("proof", now));
  }
  const made = identity.prove(module, asked.nonce);
  return made.ok ? json(200, serverProofAnswer(made.proof)) : refused(503, "unavailable");
}

/**
 * The body as text, read no further than `limit` bytes: a declared length past it is refused before a byte is read, and a body that runs past it is
 * cancelled there. Bytes that aren't UTF-8 are no JSON.
 */
async function boundedText(request: Request, limit: number): Promise<string | "too_large" | "malformed"> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(/^\d{1,9}$/.test(declared) && Number(declared) <= limit)) {
    await request.body?.cancel();
    return "too_large";
  }
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const read = reader === undefined ? { done: true as const } : await reader.read();
    if (read.done) {
      break;
    }
    length += read.value.byteLength;
    if (length > limit) {
      await reader?.cancel();
      return "too_large";
    }
    chunks.push(read.value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  try {
    // biome-ignore lint/style/useNamingConvention: the Encoding standard's own name for the option, which keeps a BOM as the character JSON refuses.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return "malformed";
  }
}
