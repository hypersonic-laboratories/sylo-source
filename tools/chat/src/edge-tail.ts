// `pnpm edge:tail`: the edge Worker's log as our events alone. Raw `wrangler tail` output carries each request as Cloudflare received
// it, headers included, and tail hides a header's value only when its name looks secret: a device's session token rides in
// `sec-websocket-protocol` (/connect, /view) and shows in full. This prints the console lines that are our JSON events
// (apps/edge/src/log.ts) and nothing else of the tail: no request, header, address or exception text. Each event's fields pass the edge's own
// redaction again here, so a line from a version deployed before it, or one a log site built wrongly, still prints no credential.

export const EDGE_TAIL_HELP = `Usage:
  pnpm edge:tail <worker>          e.g. pnpm edge:tail sylo-edge-dev
  pnpm edge:tail --env staging     staging's Worker, as apps/edge/wrangler.jsonc names it

Prints the edge's own events, one JSON line each, while it runs (Ctrl-C ends it). Every other part of the
tail (the request, its headers, its address, exceptions) is dropped unread: a raw tail holds the session
token of each device that connects while it runs. wrangler signs in as it always does (wrangler login, or
CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID). Extra wrangler tail filters (--status, --search, --method)
pass through; --format is always json.`;

/** The arguments wrangler tail is run with: the caller's, with `--format json` forced; or what to say and the exit code. */
export function tailArgsOf(args: readonly string[]): readonly string[] | { readonly exit: number; readonly text: string } {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    return { exit: args.length === 0 ? 2 : 0, text: EDGE_TAIL_HELP };
  }
  const kept: string[] = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] ?? "";
    if (arg === "--format") {
      at += 1;
      continue;
    }
    if (!arg.startsWith("--format=")) {
      kept.push(arg);
    }
  }
  return ["tail", ...kept, "--format", "json"];
}

/** What a field shaped like a credential is printed as: the edge's `REDACTED`. */
export const REDACTED = "redacted";

/**
 * The edge's `CREDENTIAL_SHAPES` (apps/edge/src/log.ts), the same patterns: a connection's offered token, a chat socket's offered pass or proof, an
 * Authorization value, a session token or any JWT. tools/src/edge-log-content-free.test.ts keeps the two lists the same.
 */
const CREDENTIAL_SHAPES: readonly RegExp[] = Object.freeze([
  /sylo\.bearer\./iu,
  /sylo\.(?:pass|proof)\./iu,
  /\bbearer\s+\S/iu,
  /[A-Za-z0-9_-]{2,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{40,}/u,
]);

function credentialShaped(value: string): boolean {
  return CREDENTIAL_SHAPES.some((shape) => shape.test(value));
}

/** An event's fields as printed: a string shaped like a credential, and anything nested (no event of ours nests one), as `REDACTED`. */
function contentFree(event: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(event).map(([name, value]) => [
      name,
      (typeof value === "string" && credentialShaped(value)) || (typeof value === "object" && value !== null) ? REDACTED : value,
    ]),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Our events in one `wrangler tail --format json` event, each as the line the edge wrote with any field shaped like a credential put as
 * `REDACTED`; any other console line, and an event whose name is shaped like one, is dropped.
 */
export function eventLinesOf(tailEvent: unknown): string[] {
  const logs = isRecord(tailEvent) && Array.isArray(tailEvent.logs) ? tailEvent.logs : [];
  return logs.flatMap((log): string[] => {
    const message: unknown = isRecord(log) && Array.isArray(log.message) && log.message.length === 1 ? log.message[0] : undefined;
    if (typeof message !== "string") {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(message);
      return isRecord(parsed) && typeof parsed.event === "string" && !credentialShaped(parsed.event) ? [JSON.stringify(contentFree(parsed))] : [];
    } catch {
      return [];
    }
  });
}
