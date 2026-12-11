// Gmail's batch endpoint as `sylo mail` uses it: many reads in one request. Every part is a GET of a path under the mailbox and nothing else, so a
// batch reads and never writes; its answer is outside content like any other, cut into parts here and read by the caller's schema.
import type { ConnectedAccount, ProviderResponse } from "../context.ts";

/** Gmail's batch endpoint, on its one `api` origin (connectors spec, rule 28). */
export const GMAIL_BATCH_API = "https://gmail.googleapis.com/batch/gmail/v1";
/** The path every part's request begins with. */
const PART_ROOT = "/gmail/v1/users/me/";

/** One part of a batch's answer, as the single request would have answered it. */
export type BatchPart = ProviderResponse;

/**
 * Whether an answer of Gmail's is it limiting requests: a 429, or a 403 that names a rate or quota reason (Gmail says a user's per-second or per-day share
 * has run out either way). The words are only matched, never shown.
 */
export function isLimited(answer: Pick<ProviderResponse, "status" | "text">): boolean {
  return (
    answer.status === 429 ||
    (answer.status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded|RESOURCE_EXHAUSTED/i.test(answer.text))
  );
}

/** What a batch came to: its parts, or none when it was not answered in a form that can be read, and whether that was Gmail limiting requests. */
export interface BatchOutcome {
  readonly parts: (BatchPart | undefined)[] | undefined;
  readonly limited: boolean;
}

/**
 * The answers to `paths` (each `messages/<id>?...` or `threads/<id>?...`, under the person's mailbox), in order and at most as many as one batch
 * takes, or undefined when the batch as a whole was not answered in a form that can be read (not a success, cut off, not multipart, or a part
 * missing): the caller then reads each path on its own, as it always did. A part that failed is a part with its own status.
 */
export async function batchGet(account: ConnectedAccount, paths: readonly string[], signal: AbortSignal): Promise<(BatchPart | undefined)[] | undefined> {
  return (await batchOutcome(account, paths, signal)).parts;
}

/** `batchGet`, and whether the batch as a whole was refused because Gmail is limiting requests, which a caller that cares about its budget stops on. */
export async function batchOutcome(account: ConnectedAccount, paths: readonly string[], signal: AbortSignal): Promise<BatchOutcome> {
  if (paths.length === 0 || !paths.every((path) => /^(messages|threads)\/[A-Za-z0-9_-]{1,128}(\?[A-Za-z0-9_=&%,()/-]*)?$/.test(path))) {
    return { parts: undefined, limited: false };
  }
  const boundary = `sylo_${Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
  const body = `${paths
    .map((path, at) => `--${boundary}\r\nContent-Type: application/http\r\nContent-ID: <item${at}>\r\n\r\nGET ${PART_ROOT}${path}\r\n\r\n`)
    .join("")}--${boundary}--\r\n`;
  const answer = await account.call(
    { method: "POST", url: GMAIL_BATCH_API, headers: { "content-type": `multipart/mixed; boundary=${boundary}` }, body },
    signal,
  );
  if (answer.status !== 200 || answer.truncated) {
    return { parts: undefined, limited: isLimited(answer) };
  }
  const parts = partsOf(answer, paths.length);
  // Parts that all came back 400 are a batch Gmail did not understand, not that many messages gone: the caller reads on its own.
  const read = parts.filter((part) => part !== undefined);
  return { parts: read.length === 0 || read.every((part) => part.status === 400) ? undefined : parts, limited: false };
}

/** The answer's parts by the index their `Content-ID` echoes; one that can't be read is left undefined. */
function partsOf(answer: ProviderResponse, count: number): (BatchPart | undefined)[] {
  const type = new Map(Object.entries(answer.headers)).get("content-type") ?? "";
  // The boundary is the content type's, or else what the body opens with.
  const boundary = group(/boundary="?([^";\s]{1,200})"?/i, type) ?? group(/^\s*--([^\s-]\S{0,199})[ \t]*\r?\n/, answer.text);
  const parts: (BatchPart | undefined)[] = Array.from({ length: count }, () => undefined);
  if (boundary === undefined || !/^multipart\/mixed/i.test(type || "multipart/mixed")) {
    return parts;
  }
  for (const section of answer.text.split(`--${boundary}`).slice(1)) {
    const found = partOf(section);
    if (found !== undefined && found.index < count) {
      parts[found.index] = found.part;
    }
  }
  return parts;
}

/** One section of the answer: the item its `Content-ID` echoes, and the status and body of the HTTP response inside it. */
function partOf(section: string): { readonly index: number; readonly part: BatchPart } | undefined {
  const split = section.search(/\r?\n\r?\n/);
  const at = group(/^content-id:\s*<response-item(\d{1,3})>/im, split < 0 ? section : section.slice(0, split));
  const inner = section.slice(Math.max(split, 0)).replace(/^\r?\n\r?\n/, "");
  const status = group(/^HTTP\/[\d.]+\s+(\d{3})/, inner);
  const cut = inner.search(/\r?\n\r?\n/);
  if (split < 0 || at === undefined || status === undefined || cut < 0) {
    return undefined;
  }
  const text = inner
    .slice(cut)
    .replace(/^\r?\n\r?\n/, "")
    .replace(/\r?\n$/, "");
  return { index: Number(at), part: { status: Number(status), headers: {}, text, truncated: false } };
}

/** The first group `pattern` captures in `text`, or none. */
function group(pattern: RegExp, text: string): string | undefined {
  const found: RegExpExecArray | null = pattern.exec(text);
  return found?.[1];
}
