// The vault's sink on this device: events go to the sink plugged in, and to none until one is.
import type { AuditEvent } from "@sylo/protocol/client/audit";
import { NO_AUDIT } from "@sylo/protocol/client/audit-sink";
import { afterEach, describe, expect, it } from "vitest";
import { setVaultAudit, vaultAudit } from "./audit.ts";

const EVENT: AuditEvent = { at: 1, actor: "person", action: "vault.add", kind: "login", outcome: "done" };

afterEach(() => setVaultAudit(NO_AUDIT));

describe("the vault's audit sink", () => {
  it("drops an event until a sink is plugged in, then hands it every event, and drops again once it is taken out", () => {
    const events: AuditEvent[] = [];
    vaultAudit.emit(EVENT);
    setVaultAudit({ emit: (event) => events.push(event) });
    vaultAudit.emit(EVENT);
    setVaultAudit(NO_AUDIT);
    vaultAudit.emit(EVENT);
    expect(events).toEqual([EVENT]);
  });
});
