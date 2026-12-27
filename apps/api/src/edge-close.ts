// The backend's call to the edge's `edge_close` (docs/specs/backend-api/v1.md, rule 242): once a reviewer closed a group, it asks the edge to have the
// group's object set its `closed` mark (the chats spec, rule 46), with a close token its session-token key signs, which the edge checks with the public
// keys it already holds, as it does a purge token (`edge-purge.ts`). The token goes in a header and nowhere else; only the answer's status and its
// error code are read.
import { closeTarget } from "@sylo/protocol/api/routes";
import type { SessionTokens } from "./auth/tokens.ts";
import type { FetchFn } from "./edge-purge.ts";

/** How long the edge has to set the mark before this try gives up; the next try asks again. Short, as the first try holds the reviewer's answer. */
const CLOSE_TIMEOUT_MS = 10_000;
/** The longest error body read for its code: `{"error":"not_available"}` and a little room. */
const ERROR_BODY_MAX = 512;

/**
 * How the edge answered: `closed` once the group's object set its mark (or had), `not_available` where chats aren't open, so nothing is there to
 * close (the chats spec, rule 4), both of which end the asking; otherwise the status it answered, 0 for none, and the backend asks again.
 */
export type Closed = { readonly ok: true; readonly answer: "closed" | "not_available" } | { readonly ok: false; readonly status: number };

/** Asks the edge's `edge_close` to close the group `chat`, a `g.` name, with a close token naming it. */
export type EdgeClose = (chat: string) => Promise<Closed>;

export function edgeClose(origin: string, tokens: SessionTokens, now: () => number, fetchFn: FetchFn = (url, init) => fetch(url, init)): EdgeClose {
  return async (chat) => {
    const target = closeTarget(chat);
    const token = tokens.closeToken(chat, now());
    try {
      const response = await fetchFn(`${origin}${target}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        // A redirect is no answer of the edge's: it is not followed, and the next try asks again.
        redirect: "manual",
        signal: AbortSignal.timeout(CLOSE_TIMEOUT_MS),
      });
      if (response.status === 200) {
        await response.body?.cancel();
        return { ok: true, answer: "closed" };
      }
      const refused = await errorCode(response);
      return response.status === 403 && refused === "not_available" ? { ok: true, answer: "not_available" } : { ok: false, status: response.status };
    } catch {
      return { ok: false, status: 0 };
    }
  };
}

// The error code of a refusal, read from a short JSON body; undefined for any other body. At most `ERROR_BODY_MAX` bytes are read, and the rest is left.
async function errorCode(response: Response): Promise<string | undefined> {
  const text = await shortBody(response).catch(() => undefined);
  if (text === undefined) {
    return undefined;
  }
  try {
    const body: unknown = JSON.parse(text);
    const code = typeof body === "object" && body !== null ? Reflect.get(body, "error") : undefined;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

// The body as text when it is at most `ERROR_BODY_MAX` bytes; undefined for a longer one, of which no more than one byte past the limit is read.
async function shortBody(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (reader === undefined) {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    length += value.length;
    if (length > ERROR_BODY_MAX) {
      await reader.cancel();
      return undefined;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
