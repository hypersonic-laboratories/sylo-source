// The vault's audit events on this device (client protocol, rule 654): what the person did to a saved login or a never-fill site, as metadata
// only. The vault emits through `vaultAudit`; whatever keeps the trail plugs in with `setVaultAudit`, and until then an event is dropped.
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { type AuditSink, NO_AUDIT } from "@sylo/protocol/client/audit-sink";

let target: AuditSink = NO_AUDIT;

/** Where this device's vault events go from now on; `NO_AUDIT` takes the sink out. */
export function setVaultAudit(sink: AuditSink): void {
  target = sink;
}

/** The vault's sink: it forwards to the one plugged in. */
export const vaultAudit: AuditSink = Object.freeze({
  emit(event: AuditEvent): void {
    target.emit(event);
  },
});
