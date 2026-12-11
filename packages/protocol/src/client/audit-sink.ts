// Where an audit event goes (client protocol, rule 654). The vault's code and the Sylo's box emit through this and know no more of the trail:
// whoever keeps the trail gives a sink that writes the event, and until then `NO_AUDIT` drops it. An event is metadata only, never a secret.
import { type AuditEvent, auditEventSchema } from "./audit.ts";

export interface AuditSink {
  /** Takes one event; it should neither throw nor wait, but `emitSafely` is how an action emits, so one that does harms no action. */
  emit(event: AuditEvent): void;
}

/** The sink that keeps nothing. */
export const NO_AUDIT: AuditSink = Object.freeze({
  emit: (): void => undefined,
});

/**
 * Hands `event` to `sink` if it is a valid event, and swallows whatever the sink does: a throw, or a promise it rejects. An action is never
 * held up, refused or undone for the trail, and no error of the sink (which may echo the event) is reported anywhere.
 */
export function emitSafely(sink: AuditSink, event: AuditEvent): void {
  if (!auditEventSchema.safeParse(event).success) {
    return;
  }
  try {
    Promise.resolve(sink.emit(event)).catch(() => undefined);
  } catch {
    // Dropped: the trail is never a reason to refuse or undo what the person did.
  }
}
