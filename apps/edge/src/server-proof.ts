// The route a server a person runs by themselves proves its identity on (crypto objects spec, rule 370). Anyone may ask, before any credential exists,
// so a request is bounded before it is read: a body of 256 bytes at most, one nonce in it, one proof made by the core in an instance dropped before the
// answer goes, nothing kept, and a log line with the status alone. Where the place has no identity there is no route (main.ts, `openRoute`).
import type { CompiledModule } from "@sylo/crypto";
import { readServerProofRequest, SERVER_PROOF_REQUEST_BYTES, serverProofAnswer } from "@sylo/protocol/server-proof";
import { type Log, logEvent } from "./log.ts";
import type { ServerIdentity } from "./services/services.ts";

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

/** `POST /.well-known/sylo-server`, answered with a proof for the request's nonce; the log names the status alone, never the nonce or an address. */
export async function serverProofRoute(request: Request, identity: ServerIdentity, module: CompiledModule, log: Log = logEvent): Promise<Response> {
  const response = await answer(request, identity, module);
  log("server_proof.answered", { status: response.status });
  return response;
}

async function answer(request: Request, identity: ServerIdentity, module: CompiledModule): Promise<Response> {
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
