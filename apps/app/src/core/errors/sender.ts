// One event as the envelope Sentry's SDKs write: a header line, an item line and the event, newline-separated, posted to the project's address
// in the DSN. GlitchTip reads this shape, so the transport an SDK would bring is not needed for it.
import type { ContentFreeEvent } from "@sylo/diagnostics/error-event";

/** What the envelope names as the sender, where Sentry's SDKs name theirs. */
const CLIENT = "sylo-app";

/** Where a DSN's events go: its project's envelope address, or undefined for a DSN out of shape (`reportingState` refuses those first). */
export function envelopeUrl(dsn: string): string | undefined {
  const url = URL.parse(dsn);
  if (url === null) {
    return undefined;
  }
  return `${url.origin}/api/${url.pathname.slice(1)}/envelope/?sentry_key=${encodeURIComponent(url.username)}&sentry_version=7&sentry_client=${CLIENT}`;
}

/** The envelope's body: the header, the event item's, and the event itself, one JSON document a line. */
export function envelopeBody(dsn: string, event: ContentFreeEvent, sentAt: number): string {
  const body = JSON.stringify(event);
  const header = { event_id: event.event_id, dsn, sent_at: new Date(sentAt).toISOString() };
  const item = { type: "event", content_type: "application/x-sentry-envelope", length: body.length };
  return `${JSON.stringify(header)}\n${JSON.stringify(item)}\n${body}`;
}

/**
 * Posts the envelope and forgets it: an event is sent once, and a send that fails changes nothing for the person. No timer of ours cuts it
 * short, since a sent-once event may wait out a hung connection, which the OS's own socket timeout ends (about 10s on Android, 60s on iOS).
 */
export function sendEnvelope(dsn: string, event: ContentFreeEvent, sentAt: number = Date.now()): void {
  const url = envelopeUrl(dsn);
  if (url === undefined) {
    return;
  }
  void fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope" },
    body: envelopeBody(dsn, event, sentAt),
  }).catch(() => undefined);
}
