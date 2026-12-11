// Test support: a sealed store's notes as they were before sources existed, to try the backfill on. Not used by the Worker.
import type { SyloKeys } from "./sylo-keys.ts";

/** The members a note gained with sources and sensitive facts, and the one a removed note's remains gained. */
const NEW_MEMBERS = ["sources", "sensitive", "refs", "importance", "importanceBy", "confidence", "seen", "lastSeen"] as const;

/**
 * Seals every note again without what sources added (here and in the outbox), forgets every source and the backfill's marker. The caller
 * opens a new store on the storage after, as a restart does.
 */
export function unsourceNotes(storage: DurableObjectStorage, keys: SyloKeys): void {
  const without = (record: string, version: number, envelope: Uint8Array): Uint8Array => {
    const ctx = { use: "record", scope: "core", kind: "note", id: record, version } as const;
    const payload = JSON.parse(new TextDecoder().decode(keys.open(ctx, envelope))) as Record<string, unknown>;
    for (const member of NEW_MEMBERS) {
      delete payload[member];
    }
    return keys.seal(ctx, new TextEncoder().encode(JSON.stringify(payload)));
  };
  for (const row of storage.sql.exec("SELECT id, record, version, sealed FROM notes").toArray()) {
    storage.sql.exec(
      "UPDATE notes SET sealed = ? WHERE id = ?",
      without(String(row.record), Number(row.version), new Uint8Array(row.sealed as ArrayBuffer)),
      row.id,
    );
  }
  for (const row of storage.sql.exec("SELECT id, record, version, envelope FROM outbox WHERE kind = 'note' AND op = 'put'").toArray()) {
    storage.sql.exec(
      "UPDATE outbox SET envelope = ? WHERE id = ?",
      without(String(row.record), Number(row.version), new Uint8Array(row.envelope as ArrayBuffer)),
      row.id,
    );
  }
  storage.sql.exec("DELETE FROM outbox WHERE kind = 'source'");
  storage.sql.exec("DELETE FROM sources");
  storage.kv.delete("sourcesBackfilled");
}
