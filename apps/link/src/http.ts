// The headers every answer of the link Worker carries, and the one way it builds a response: HEAD gets GET's status and headers, no body.

// No answer needs a page that refers on: the stores and the download hosts learn nothing of where the person came from.
export const COMMON = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" } as const;
export const TEXT = { "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" } as const;
// A page may run nothing, load nothing and be framed by nothing: only its own inline style.
export const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function respond(request: Request, status: number, headers: Readonly<Record<string, string>>, body: BodyInit | null): Response {
  return new Response(request.method === "HEAD" ? null : body, { status, headers: { ...COMMON, ...headers } });
}
